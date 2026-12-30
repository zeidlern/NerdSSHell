import XCTest
import Crypto
import Security
@testable import NerdSSHell

final class LibraryTests: XCTestCase {
    private var service = "app.nerdsshell.ipad.tests." + UUID().uuidString
    private let pin = "SHA256:" + Data(repeating: 1, count: 32).base64EncodedString().dropLast()
    private let other = "SHA256:" + Data(repeating: 2, count: 32).base64EncodedString().dropLast()

    override func tearDown() {
        SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
        super.tearDown()
    }

    func testEquivalentNamesShareOneHostBoundary() throws {
        XCTAssertEqual(try Endpoint(host: "Example.Com.", port: 22), try Endpoint(host: "example.com", port: 22))
        XCTAssertEqual(try Endpoint(host: "[::1]", port: 22), try Endpoint(host: "0:0:0:0:0:0:0:1", port: 22))
        XCTAssertEqual(try Endpoint(host: "[2001:0db8::1]", port: 2222).id, "[2001:db8::1]:2222")
        XCTAssertNotEqual(try Endpoint(host: "lab", port: 22), try Endpoint(host: "lab", port: 2022))
    }

    func testPortEditorDefaultsOnlyWhenEmptyAndRejectsAmbiguousInput() throws {
        XCTAssertEqual(try Endpoint.parsePort(""), 22)
        XCTAssertEqual(try Endpoint.parsePort("1"), 1)
        XCTAssertEqual(try Endpoint.parsePort("65535"), 65535)
        for text in ["0", "65536", "+22", "-22", "22\n", " 22", "２２", "22.5", "000022"] {
            XCTAssertThrowsError(try Endpoint.parsePort(text))
        }
    }

    func testMalformedDestinationsAreRejected() {
        for host in ["", "localhost:22", "u@server", "bad host", "line\nfake", "bad\u{0}end", ".",
                     "127.1", "0x7f000001", "127.0.000.1", "::1;idle", "foo..bar", "x/-z", "0.0.0.300", "\u{202e}lab"] {
            XCTAssertThrowsError(try Endpoint(host: host, port: 22), host)
        }
        for port in [-1, 0, 65536] { XCTAssertThrowsError(try Endpoint(host: "lab", port: port)) }
        XCTAssertThrowsError(try Connection(name: "fake\ntrusted", host: "lab", port: 22, username: "a"))
        XCTAssertThrowsError(try Connection(name: "", host: "lab", port: 22, username: "a@b"))
        XCTAssertThrowsError(try Connection(name: "", host: "lab", port: 22, username: "a\u{202e}b"))
    }

    @MainActor
    func testPinSurvivesProfileRemovalAndBlocksReplacement() async throws {
        let store = SecureLibrary(service: service)
        let connection = try Connection(name: "Fixture", host: "lab", port: 22, username: "fixture")
        try store.save(connection)
        try store.approve(pin, for: connection.endpoint)
        try store.removeConnection(connection.id)
        let reopened = SecureLibrary(service: service)
        XCTAssertEqual(try reopened.fingerprint(for: connection.endpoint), pin)
        XCTAssertTrue(reopened.connections.isEmpty)
        XCTAssertThrowsError(try reopened.approve(other, for: connection.endpoint))
        XCTAssertThrowsError(try reopened.approve("SHA256:abcdef", for: connection.endpoint))
        XCTAssertThrowsError(try reopened.forget(.init(endpoint: connection.endpoint, fingerprint: other)))
        try reopened.forget(try XCTUnwrap(reopened.pins.first))
        XCTAssertThrowsError(try store.approve(other, for: connection.endpoint))
        XCTAssertNil(try reopened.fingerprint(for: connection.endpoint))
    }

    @MainActor
    func testKeychainIsDeviceBoundAndKeyIsSeparateFromMetadata() async throws {
        let library = SecureLibrary(service: service)
        let privateKey = Curve25519.Signing.PrivateKey()
        let record = try library.add(privateKey, name: "Test key")
        let connection = try Connection(name: "", host: "localhost", port: 22, username: "test", keyID: record.id)
        try library.save(connection)
        XCTAssertThrowsError(try library.removeKey(record))
        var item: CFTypeRef?
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: record.id.uuidString,
            kSecReturnAttributes: true, kSecMatchLimit: kSecMatchLimitOne
        ]
        XCTAssertEqual(SecItemCopyMatching(query as CFDictionary, &item), errSecSuccess)
        let values = try XCTUnwrap(item as? [CFString: Any])
        XCTAssertEqual(values[kSecAttrAccessible] as? String, kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
        XCTAssertNotEqual(values[kSecAttrSynchronizable] as? Bool, true)
        let bytes = try XCTUnwrap(PrivateStore(service: service).read("connections-v1"))
        XCTAssertNil(bytes.range(of: Data(privateKey.rawRepresentation.base64EncodedString().utf8)))
        let reopened = SecureLibrary(service: service)
        guard case .ed25519(let loaded) = try reopened.credential(for: record.id) else { return XCTFail() }
        XCTAssertEqual(loaded.publicKey.rawRepresentation, privateKey.publicKey.rawRepresentation)
        try reopened.removeConnection(connection.id)
        try reopened.removeKey(record)
        XCTAssertThrowsError(try reopened.credential(for: record.id))
    }

    @MainActor
    func testDamagedKeychainIndexDoesNotBecomeAnEmptyTrustStore() async throws {
        let privateStore = PrivateStore(service: service)
        let value = Data("invalid".utf8)
        try privateStore.put(value, account: "connections-v1", replacing: false)
        let library = SecureLibrary(service: service)
        XCTAssertNotNil(library.unavailable)
        XCTAssertThrowsError(try library.fingerprint(for: Endpoint(host: "lab", port: 22)))
        XCTAssertThrowsError(try library.approve(pin, for: Endpoint(host: "lab", port: 22)))
        XCTAssertEqual(try privateStore.read("connections-v1"), value)
    }

    func testAdaptivePaneBreakpointsPreserveUsableGrid() {
        XCTAssertEqual(PaneAxis.resolve(CGSize(width: 1200, height: 760), split: true), .horizontal)
        XCTAssertEqual(PaneAxis.resolve(CGSize(width: 765, height: 1050), split: true), .vertical)
        XCTAssertEqual(PaneAxis.resolve(CGSize(width: 550, height: 900), split: true), .vertical)
        XCTAssertEqual(PaneAxis.resolve(CGSize(width: 360, height: 480), split: true), .single)
        XCTAssertEqual(PaneAxis.resolve(CGSize(width: 1200, height: 760), split: false), .single)
    }
}
