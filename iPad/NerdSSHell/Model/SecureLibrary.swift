import Foundation
import Security
import Observation
import Crypto
import NIOSSH
import Citadel

struct KeyIdentity: Codable, Identifiable, Equatable, Sendable {
    let id: UUID
    let name: String
    let publicKey: String
}

struct PrivateStore {
    let service: String

    private func query(_ account: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service,
         kSecAttrAccount: account, kSecAttrSynchronizable: false]
    }

    func read(_ account: String) throws -> Data? {
        var request = query(account)
        request[kSecMatchLimit] = kSecMatchLimitOne
        request[kSecReturnData] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let value = result as? Data else { throw ConnectionError.keychain }
        return value
    }

    func put(_ data: Data, account: String, replacing: Bool) throws {
        let request = query(account)
        let attributes: [CFString: Any] = [
            kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = replacing
            ? SecItemUpdate(request as CFDictionary, attributes as CFDictionary)
            : SecItemAdd(request.merging(attributes) { _, value in value } as CFDictionary, nil)
        guard status == errSecSuccess else { throw ConnectionError.keychain }
    }

    func remove(_ account: String) throws {
        let status = SecItemDelete(query(account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ConnectionError.keychain }
    }
}

private struct LibraryIndex: Codable, Equatable {
    var connections: [Connection] = []
    var pins: [HostPin] = []
    var keys: [KeyIdentity] = []

    func validate() throws {
        guard connections.count <= 128, pins.count <= 512, keys.count <= 48 else { throw ConnectionError.capacity }
        guard Set(connections.map(\.id)).count == connections.count,
              Set(pins.map(\.id)).count == pins.count,
              Set(keys.map(\.id)).count == keys.count else { throw ConnectionError.corrupt }
        for connection in connections {
            let checked = try Connection(id: connection.id, name: connection.name, host: connection.endpoint.host,
                                         port: connection.endpoint.port, username: connection.username,
                                         mode: connection.mode, keyID: connection.keyID)
            guard checked == connection,
                  connection.keyID == nil || keys.contains(where: { $0.id == connection.keyID }) else {
                throw ConnectionError.corrupt
            }
        }
        for pin in pins {
            guard try Endpoint(host: pin.endpoint.host, port: pin.endpoint.port) == pin.endpoint,
                  HostPin.isValid(pin.fingerprint) else { throw ConnectionError.corrupt }
        }
        for key in keys {
            guard validDisplayName(key.name), key.publicKey.hasPrefix("ssh-ed25519 "),
                  key.publicKey.utf8.count <= 128 else { throw ConnectionError.corrupt }
        }
    }
}

/// The index contains no private key bytes. SSH passwords never enter this store.
@Observable @MainActor
final class SecureLibrary {
    @ObservationIgnored private let store: PrivateStore
    private var index = LibraryIndex()
    private(set) var unavailable: ConnectionError?
    private static let account = "connections-v1"
    private var saved: Data?
    // Shared by every scene. Protect an endpoint and credential from the start
    // of sign-in, including the interval spent awaiting host approval.
    private var inUse = [UUID: Connection]()

    func register(_ owner: UUID, connection: Connection) { inUse[owner] = connection }
    func release(_ owner: UUID) { inUse.removeValue(forKey: owner) }
    var hasActiveConnections: Bool { !inUse.isEmpty }
    func using(_ endpoint: Endpoint) -> Bool { inUse.values.contains { $0.endpoint == endpoint } }
    func usingKey(_ key: UUID) -> Bool {
        inUse.values.contains { $0.keyID == key } || connections.contains { $0.keyID == key }
    }

    init(service: String = "app.nerdsshell.ipad.v1") {
        store = PrivateStore(service: service)
        reload()
    }

    var connections: [Connection] { index.connections }
    var pins: [HostPin] { index.pins }
    var keys: [KeyIdentity] { index.keys }

    func reload() {
        do {
            let bytes = try store.read(Self.account)
            let data = try bytes.map { try JSONDecoder().decode(LibraryIndex.self, from: $0) } ?? LibraryIndex()
            try data.validate()
            saved = bytes
            index = data
            unavailable = nil
        } catch {
            unavailable = (error as? ConnectionError) ?? .corrupt
        }
    }

    private func verifyIndex() throws {
        if let unavailable { throw unavailable }
        guard try store.read(Self.account) == saved else { throw ConnectionError.corrupt }
    }

    private func modify(_ change: (inout LibraryIndex) -> Void) throws {
        try verifyIndex()
        var updated = index
        change(&updated)
        try updated.validate()
        let data = try JSONEncoder().encode(updated)
        try store.put(data, account: Self.account, replacing: saved != nil)
        index = updated
        saved = data
    }

    func save(_ connection: Connection) throws {
        try modify { data in
            data.connections.removeAll { $0.id == connection.id }
            data.connections.insert(connection, at: 0)
        }
    }

    func removeConnection(_ id: UUID) throws {
        try modify { $0.connections.removeAll { $0.id == id } }
    }

    func fingerprint(for endpoint: Endpoint) throws -> String? {
        try verifyIndex()
        return pins.first { $0.endpoint == endpoint }?.fingerprint
    }

    func approve(_ fingerprint: String, for endpoint: Endpoint) throws {
        guard HostPin.isValid(fingerprint) else { throw ConnectionError.corrupt }
        if let previous = try self.fingerprint(for: endpoint) {
            guard previous == fingerprint else { throw ConnectionError.changed }
            return
        }
        try modify { $0.pins.append(HostPin(endpoint: endpoint, fingerprint: fingerprint)) }
    }

    func forget(_ pin: HostPin) throws {
        guard !using(pin.endpoint) else { throw ConnectionError.busy }
        guard try fingerprint(for: pin.endpoint) == pin.fingerprint else { throw ConnectionError.changed }
        try modify { $0.pins.removeAll { $0 == pin } }
    }

    private static func publicText(_ key: Curve25519.Signing.PrivateKey) -> String {
        String(openSSHPublicKey: NIOSSHPrivateKey(ed25519Key: key).publicKey)
    }

    @discardableResult
    func add(_ key: Curve25519.Signing.PrivateKey, name: String) throws -> KeyIdentity {
        try verifyIndex()
        let identity = KeyIdentity(id: UUID(), name: name.trimmingCharacters(in: .whitespaces),
                                   publicKey: Self.publicText(key))
        guard validDisplayName(identity.name) else { throw ConnectionError.invalidName }
        try store.put(key.rawRepresentation, account: identity.id.uuidString, replacing: false)
        do {
            try modify { $0.keys.append(identity) }
        } catch {
            try? store.remove(identity.id.uuidString)
            throw error
        }
        return identity
    }

    func credential(for id: UUID) throws -> SSHCredential {
        try verifyIndex()
        guard let identity = keys.first(where: { $0.id == id }),
              let bytes = try store.read(id.uuidString),
              let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: bytes),
              Self.publicText(key) == identity.publicKey else { throw ConnectionError.invalidKey }
        return .ed25519(key)
    }

    func removeKey(_ identity: KeyIdentity) throws {
        try verifyIndex()
        guard keys.contains(identity) else { throw ConnectionError.invalidKey }
        guard !usingKey(identity.id) else { throw ConnectionError.keyInUse }
        try store.remove(identity.id.uuidString)
        try modify { $0.keys.removeAll { $0.id == identity.id } }
    }

    nonisolated static func importedKey(from url: URL, passphrase: String) async throws -> Curve25519.Signing.PrivateKey {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              (1...32768).contains(values.fileSize ?? 0), passphrase.utf8.count <= 1024 else { throw ConnectionError.invalidKey }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        guard let source = try handle.read(upToCount: 32769), source.count <= 32768,
              let text = String(data: source, encoding: .utf8),
              text.hasPrefix("-----BEGIN OPENSSH PRIVATE KEY-----") else { throw ConnectionError.invalidKey }
        try Task.checkCancellation()
        return try Curve25519.Signing.PrivateKey(sshEd25519: text,
            decryptionKey: passphrase.isEmpty ? nil : Data(passphrase.utf8))
    }
}
