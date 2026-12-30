import Crypto
import Citadel
import Foundation
import Security
import XCTest
@testable import NerdSSHell

/// Runs only on a simulator with the independent, ephemeral ssh2 fixture.
/// The app has no test connection, alternate trust path or fixture credentials.
@MainActor
final class LoopbackTests: XCTestCase {
    private var env: [String: String] { ProcessInfo.processInfo.environment }

    private func fixture() throws -> (Int, String) {
        #if targetEnvironment(simulator)
        guard let raw = env["NERD_TEST_PORT"], let port = Int(raw), (1024...65535).contains(port),
              let pin = env["NERD_TEST_PIN"], HostPin.isValid(pin) else {
            throw XCTSkip("Use iPad/Tools/acceptance.py with a disposable iPad simulator.")
        }
        return (port, pin)
        #else
        throw XCTSkip("Simulator fixture only.")
        #endif
    }

    private func eventually(_ label: String, condition: () -> Bool) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(12))
        while clock.now < deadline {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(40))
        }
        XCTFail("Timed out waiting for \(label)")
        throw CancellationError()
    }

    private func visible(_ session: Session, contains text: String) -> Bool {
        let lines = session.surface.view.visibleRowsText(0..<max(1, session.surface.rows))
        return lines.joined().contains(text)
    }

    private func clean(_ service: String) {
        SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
    }

    func testTrustAndPendingKeyProtectedAcrossWindowsUntilLastSessionEnds() async throws {
        let (port, pin) = try fixture()
        let service = "app.nerdsshell.ipad.loopback." + UUID().uuidString
        let library = SecureLibrary(service: service)
        let first = Workspace(library: library), other = Workspace(library: library)
        defer {
            for tab in first.sessions + other.sessions { tab.stop("Done") }
            clean(service)
        }
        let key = try library.add(Curve25519.Signing.PrivateKey(), name: "Disposable")
        let destination = try Connection(name: "Review", host: "127.0.0.1", port: port, username: "fixture", keyID: key.id)
        let pending = try first.launch(destination, password: "", save: false, split: false)
        try await eventually("first-contact prompt") { pending.phase == .verify(pin) }
        XCTAssertThrowsError(try other.library.removeKey(key)) { XCTAssertEqual($0 as? ConnectionError, .keyInUse) }
        let standard = try Connection(name: "Verify", host: "127.0.0.1", port: port, username: "fixture")
        let second = try other.launch(standard, password: "fixture-only", save: false, split: false)
        try await eventually("second prompt") { second.phase == .verify(pin) }
        second.approve(pin)
        try await eventually("verified login") { second.isLive }
        let saved = try XCTUnwrap(library.pins.first)
        XCTAssertThrowsError(try first.library.forget(saved)) { XCTAssertEqual($0 as? ConnectionError, .busy) }
        other.requestClose(second)
        other.confirmClose(second)
        XCTAssertThrowsError(try other.library.forget(saved)) { XCTAssertEqual($0 as? ConnectionError, .busy) }
        first.requestClose(pending)
        try library.removeKey(key)
        try library.forget(saved)
        pending.approve(pin)
        XCTAssertFalse(pending.isLive)
        XCTAssertFalse(library.using(standard.endpoint))
        XCTAssertNil(try library.fingerprint(for: standard.endpoint))
    }

    func testFinalSceneDisposalClosesTransportAndReleasesPin() async throws {
        let (port, pin) = try fixture()
        let service = "app.nerdsshell.ipad.loopback." + UUID().uuidString
        let library = SecureLibrary(service: service)
        defer { clean(service) }
        var first: Workspace? = Workspace(library: library)
        let config = try Connection(name: "Isolated", host: "127.0.0.1", port: port, username: "fixture")
        try library.approve(pin, for: config.endpoint)
        let tab = try XCTUnwrap(first).launch(config, password: "fixture-only", save: false, split: false)
        defer { tab.stop("Done") }
        try await eventually("active channel") { tab.isLive }
        XCTAssertTrue(library.using(config.endpoint))
        first = nil
        try await eventually("workspace disposal") { tab.phase.isStopped }
        XCTAssertNil(tab.client)
        XCTAssertFalse(library.using(config.endpoint))
        try library.forget(XCTUnwrap(library.pins.first))
    }

    func testWorkspaceApprovalTwoShellsPasteAndCloseIdentity() async throws {
        let (port, pin) = try fixture()
        let service = "app.nerdsshell.ipad.loopback." + UUID().uuidString
        let model = Workspace(library: SecureLibrary(service: service))
        defer { model.sessions.forEach { $0.stop("Done") }; clean(service) }
        let config = try Connection(name: "Loopback", host: "127.0.0.1", port: port, username: "fixture")
        let first = try model.launch(config, password: "fixture-only", save: true, split: false)
        try await eventually("untrusted server challenge") { first.phase == .verify(pin) }
        XCTAssertFalse(first.isLive)
        XCTAssertNil(first.client)
        first.send(Data("OFFLINE_KEYSTROKES".utf8))
        first.approve(pin)
        try await eventually("shell and output") { first.isLive && visible(first, contains: "NERDSSHELL_READY") }
        XCTAssertFalse(visible(first, contains: "OFFLINE_KEYSTROKES"))
        let reopened = SecureLibrary(service: service)
        XCTAssertEqual(try reopened.fingerprint(for: config.endpoint), pin)
        XCTAssertEqual(reopened.connections, [config])
        let second = try model.launch(config, password: "fixture-only", save: false, split: true)
        try await eventually("second verified session") { second.isLive && visible(second, contains: "NERDSSHELL_READY") }
        XCTAssertTrue(model.primary === first && model.secondary === second && model.active === second)
        first.send(Data("PANE_ONE".utf8))
        second.send(Data("PANE_TWO".utf8))
        try await eventually("isolated PTY echoes") {
            visible(first, contains: "PANE_ONE") && visible(second, contains: "PANE_TWO")
        }
        XCTAssertFalse(visible(first, contains: "PANE_TWO"))
        XCTAssertFalse(visible(second, contains: "PANE_ONE"))
        model.reviewPaste("FIRST\nSECOND", into: second)
        let review = try XCTUnwrap(model.paste)
        model.focus(first)
        model.acceptPaste(review)
        XCTAssertNil(model.paste)
        XCTAssertNotNil(model.notification)
        model.reviewPaste("X\nPasted", into: first)
        model.acceptPaste(try XCTUnwrap(model.paste))
        try await eventually("approved paste") { visible(first, contains: "Pasted") }
        XCTAssertFalse(visible(second, contains: "SECOND"))
        model.requestClose(first)
        XCTAssertTrue(first.isLive)
        model.confirmClose(second)
        XCTAssertTrue(first.isLive && second.isLive)
        model.confirmClose(first)
        XCTAssertFalse(first.isLive)
        XCTAssertTrue(second.isLive)
        XCTAssertTrue(model.active === second)
        XCTAssertFalse(model.split)
    }

    func testChangedHostNeverOpensTerminalOrReplacesSavedPin() async throws {
        let (port, pin) = try fixture()
        let service = "app.nerdsshell.ipad.loopback." + UUID().uuidString
        let library = SecureLibrary(service: service)
        let model = Workspace(library: library)
        defer { model.sessions.forEach { $0.stop("Done") }; clean(service) }
        let config = try Connection(name: "", host: "127.0.0.1", port: port, username: "fixture")
        let previous = "SHA256:" + Data(repeating: 3, count: 32).base64EncodedString().dropLast()
        try library.approve(previous, for: config.endpoint)
        let session = try model.launch(config, password: "fixture-only", save: false, split: false)
        try await eventually("blocked replacement") { session.phase == .changed(expected: previous, received: pin) }
        session.approve(pin)
        XCTAssertFalse(session.hadTerminal)
        XCTAssertNil(session.client)
        XCTAssertEqual(try library.fingerprint(for: config.endpoint), previous)
    }

    func testPersistentDiscoveryCreationAndSameIdentityReattachment() async throws {
        let (port, pin) = try fixture()
        let service = "app.nerdsshell.ipad.loopback." + UUID().uuidString
        let model = Workspace(library: SecureLibrary(service: service))
        defer { model.sessions.forEach { $0.stop("Done") }; clean(service) }
        let config = try Connection(name: "Lab", host: "127.0.0.1", port: port, username: "fixture", mode: .persistent)
        try model.library.approve(pin, for: config.endpoint)
        let tab = try model.launch(config, password: "fixture-only", save: false, split: false)
        try await eventually("tmux discovery") {
            if case .choose(let options) = tab.phase { return options.contains { $0.name == "workspace" } }
            return false
        }
        tab.select(nil)
        try await eventually("explicit creation and attach") { tab.isLive }
        let original = try XCTUnwrap(tab.remote)
        tab.send(Data("STILL_RUNNING\r".utf8))
        try await eventually("tmux echo") { visible(tab, contains: "STILL_RUNNING") }
        model.requestClose(tab)
        XCTAssertTrue(model.sessions.isEmpty)
        tab.send(Data("NEVER_REPLAY\r".utf8))
        let next = try model.launch(config, password: "fixture-only", save: false, split: false, reattach: original)
        try await eventually("same terminal content after reconnect") {
            next.isLive && visible(next, contains: "STILL_RUNNING")
        }
        XCTAssertEqual(next.remote, original)
        XCTAssertFalse(visible(next, contains: "NEVER_REPLAY"))
        model.requestClose(next)
        XCTAssertNil(model.closeRequest)
    }

    func testVerifiedKeychainLoginUsingOnlyPublicRegistration() async throws {
        let (port, pin) = try fixture()
        let service = "app.nerdsshell.ipad.loopback." + UUID().uuidString
        defer { clean(service) }
        let endpoint = try Endpoint(host: "127.0.0.1", port: port)
        let original = SecureLibrary(service: service)
        try original.approve(pin, for: endpoint)
        let identity = try original.add(Curve25519.Signing.PrivateKey(), name: "Simulator")
        let setup = SSHTransport()
        defer { setup.close() }
        let client = try await setup.connect(host: endpoint.host, port: port, username: "fixture",
                                             credential: .password("fixture-only"), expectedFingerprint: pin)
        let sftp = try await client.openSFTP()
        let transfer = SFTPExchange(channel: sftp, isCurrent: { client.isConnected }, progress: { _, _ in })
        let root = try await transfer.list(nil)
        let publicKey = try StagedFile(name: "fixture-key.pub", bytes: Data(identity.publicKey.utf8))
        try await transfer.upload(publicKey, to: root)
        try await sftp.close()
        setup.close()

        let reopened = SecureLibrary(service: service)
        let workspace = Workspace(library: reopened)
        defer { workspace.sessions.forEach { $0.stop("Done") } }
        let config = try Connection(name: "Key sign-in", host: endpoint.host, port: port,
                                    username: "fixture", keyID: identity.id)
        let tab = try workspace.launch(config, password: "", save: false, split: false)
        try await eventually("key-only PTY after reopening Keychain") {
            tab.isLive && visible(tab, contains: "NERDSSHELL_READY")
        }
        XCTAssertEqual(tab.verifiedFingerprint, pin)
        let other = try reopened.add(Curve25519.Signing.PrivateKey(), name: "Unregistered")
        let wrong = try Connection(name: "Wrong key", host: endpoint.host, port: port,
                                   username: "fixture", keyID: other.id)
        let refused = try workspace.launch(wrong, password: "", save: false, split: false)
        try await eventually("unregistered key refused") { refused.phase.isStopped }
        XCTAssertFalse(refused.hadTerminal)
        XCTAssertTrue(tab.isLive)
    }

    func testSFTPTransfersAndCollisionOnVerifiedConnection() async throws {
        let (port, pin) = try fixture()
        let ssh = SSHTransport()
        defer { ssh.close() }
        let client = try await ssh.connect(host: "127.0.0.1", port: port, username: "fixture",
                                           credential: .password("fixture-only"), expectedFingerprint: pin)
        let channel = try await client.openSFTP()
        let transfer = SFTPExchange(channel: channel, isCurrent: { client.isConnected }, progress: { _, _ in })
        let root = try await transfer.list(nil)
        XCTAssertTrue(root.entries.contains { $0.name == "workspace" && $0.kind == .folder })
        let folder = try await transfer.list(root.path.child("workspace"))
        let entry = try XCTUnwrap(folder.entries.first { $0.name == "README.md" })
        let sample = try await transfer.download(entry, in: folder)
        XCTAssertEqual(sample.bytes, Data("NerdSSHell loopback workspace\n".utf8))
        let source = try StagedFile(name: "proof-\(UUID().uuidString).bin",
                                    bytes: Data((0..<96001).map { UInt8(truncatingIfNeeded: $0) }))
        try await transfer.upload(source, to: folder)
        do {
            try await transfer.upload(source, to: folder)
            XCTFail("Stale listing must not permit replacement")
        } catch {}
        let fresh = try await transfer.list(folder.path)
        let created = try XCTUnwrap(fresh.entries.first { $0.name == source.name })
        let copy = try await transfer.download(created, in: fresh)
        XCTAssertEqual(copy.bytes, source.bytes)
        try await channel.close()
    }
}
