import Foundation
import Darwin

enum ConnectionError: LocalizedError, Equatable {
    case invalidHost, invalidPort, invalidUsername, invalidName, invalidSecret
    case keychain, corrupt, changed, invalidKey, keyInUse, capacity, busy

    var errorDescription: String? {
        switch self {
        case .invalidHost: "Enter a DNS name or IP address without a username or port."
        case .invalidPort: "Use a port from 1 to 65535."
        case .invalidUsername: "Enter a valid SSH username, up to 128 bytes."
        case .invalidName: "Choose a name without control characters, up to 72 characters."
        case .invalidSecret: "Enter a password or choose an SSH key."
        case .keychain: "Keychain is unavailable. Unlock this iPad and try again."
        case .corrupt: "The saved connections or pins could not be verified. No data was changed."
        case .changed: "This server’s saved fingerprint changed. Connection blocked."
        case .invalidKey: "Couldn’t read this Ed25519 OpenSSH key. Check the file and passphrase."
        case .keyInUse: "Close sessions that use this key and remove it from saved connections before deleting it."
        case .capacity: "The local storage limit has been reached."
        case .busy: "Close sessions for this destination before changing its trust settings."
        }
    }
}

func validDisplayName(_ name: String) -> Bool {
    !name.isEmpty && name.count <= 72 && name.utf8.count <= 288 &&
        name.unicodeScalars.allSatisfy { !$0.properties.isBidiControl && !CharacterSet.controlCharacters.contains($0)
            && !CharacterSet.newlines.contains($0) }
}

struct Endpoint: Hashable, Codable, Identifiable, Sendable {
    let host: String
    let port: Int
    var id: String { "\(host.contains(":") ? "[\(host)]" : host):\(port)" }

    static func parsePort(_ input: String) throws -> Int {
        if input.isEmpty { return 22 }
        guard input.utf8.count <= 5, input.utf8.allSatisfy({ (48...57).contains($0) }),
              let value = Int(input), (1...65535).contains(value) else { throw ConnectionError.invalidPort }
        return value
    }

    init(host: String, port: Int) throws {
        guard (1...65535).contains(port) else { throw ConnectionError.invalidPort }
        let text = host.trimmingCharacters(in: .whitespaces)
        guard text.utf8.count <= 255, !text.utf8.contains(0),
              text.utf8.allSatisfy({ $0 < 128 }) else { throw ConnectionError.invalidHost }
        var name = text.lowercased()
        if name.contains(":") {
            if name.hasPrefix("["), name.hasSuffix("]") { name = String(name.dropFirst().dropLast()) }
            var address = in6_addr()
            var buffer = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
            guard inet_pton(AF_INET6, name, &address) == 1,
                  inet_ntop(AF_INET6, &address, &buffer, socklen_t(buffer.count)) != nil else {
                throw ConnectionError.invalidHost
            }
            name = String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)
        } else {
            if name.hasSuffix(".") { name.removeLast() }
            let parts = name.split(separator: ".", omittingEmptySubsequences: false)
            guard !name.isEmpty, name.utf8.count <= 253, parts.allSatisfy({ label in
                (1...63).contains(label.count) && label.first != "-" && label.last != "-" &&
                    label.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" }
            }) else { throw ConnectionError.invalidHost }
            var address = in_addr()
            if name.allSatisfy({ $0.isNumber || $0 == "." }) || inet_aton(name, &address) == 1 {
                // Darwin accepts leading zeros in inet_pton. Other resolvers may read them as octal.
                guard parts.count == 4, parts.allSatisfy({ part in
                    guard let byte = UInt8(part) else { return false }
                    return String(byte) == part
                }) else { throw ConnectionError.invalidHost }
            }
        }
        self.host = name
        self.port = port
    }
}

enum ShellMode: String, Codable, CaseIterable, Sendable {
    case standard = "Standard SSH"
    case persistent = "Persistent"
}

struct Connection: Identifiable, Codable, Equatable, Sendable {
    let id: UUID
    let name: String
    let endpoint: Endpoint
    let username: String
    let mode: ShellMode
    let keyID: UUID?
    var destination: String { "\(username)@\(endpoint.id)" }

    init(id: UUID = UUID(), name: String, host: String, port: Int, username: String,
         mode: ShellMode = .standard, keyID: UUID? = nil) throws {
        self.id = id
        self.endpoint = try Endpoint(host: host, port: port)
        let label = name.trimmingCharacters(in: .whitespaces)
        self.name = label.isEmpty ? endpoint.host : label
        guard validDisplayName(self.name) else { throw ConnectionError.invalidName }
        guard (1...128).contains(username.utf8.count),
              username.unicodeScalars.allSatisfy({ !$0.properties.isBidiControl &&
                  !CharacterSet.whitespacesAndNewlines.contains($0) &&
                  !CharacterSet.controlCharacters.contains($0) && $0 != "@" }) else {
            throw ConnectionError.invalidUsername
        }
        self.username = username
        self.mode = mode
        self.keyID = keyID
    }
}

struct HostPin: Identifiable, Codable, Equatable {
    let endpoint: Endpoint
    let fingerprint: String
    var id: String { endpoint.id }

    static func isValid(_ value: String) -> Bool {
        guard value.hasPrefix("SHA256:"), value.utf8.count == 50,
              let bytes = Data(base64Encoded: String(value.dropFirst(7)) + "="), bytes.count == 32
        else { return false }
        return value == "SHA256:" + bytes.base64EncodedString().dropLast()
    }
}
