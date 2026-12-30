import Foundation
import NIOCore
import NIOSSH
import Security
import XCTest
@testable import NerdSSHell

/// Runs entirely inside the test bundle, including on a physical iPad.
/// Each test has a fresh loopback port, host identity and Keychain namespace.
@MainActor
final class WorkspaceLocalTests: XCTestCase {
    private func withPeer(_ test: (Workspace, Connection, String, LoopbackPeer, LocalShells) async throws -> Void) async throws {
        let peer = LoopbackPeer()
        let shells = LocalShells()
        let listener = try await peer.start { child in
            child.eventLoop.makeCompletedFuture {
                try child.pipeline.syncOperations.addHandler(LocalShellHandler(shells))
            }
        }
        let service = "app.nerdsshell.ipad.workspace-test." + UUID().uuidString
        let workspace = Workspace(library: SecureLibrary(service: service))
        defer {
            workspace.sessions.forEach { $0.stop("Test complete") }
            listener.close(promise: nil)
            let status = SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
            XCTAssertTrue(status == errSecSuccess || status == errSecItemNotFound)
        }
        let connection = try Connection(name: "Local", host: "127.0.0.1",
                                        port: XCTUnwrap(listener.localAddress?.port), username: "fixture")
        let pin = try SSHAuthentication.fingerprint(peer.host.publicKey)
        try await test(workspace, connection, pin, peer, shells)
    }

    private func waitFor(_ label: String, until condition: () -> Bool) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(10))
        while !condition() {
            guard ContinuousClock.now < deadline else {
                XCTFail("Timed out waiting for \(label)")
                throw CancellationError()
            }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    private func visible(_ tab: Session, _ text: String) -> Bool {
        tab.surface.view.visibleRowsText(0..<max(1, tab.surface.rows)).joined().contains(text)
    }

    private func open(_ workspace: Workspace, _ connection: Connection, split: Bool = false) async throws -> Session {
        let tab = try workspace.launch(connection, password: "test", save: false, split: split)
        try await waitFor("verified PTY banner") { tab.isLive && visible(tab, "READY") }
        return tab
    }

    func testCancelledTrustAndChangedKeyNeverOfferCredentials() async throws {
        try await withPeer { workspace, connection, pin, peer, shells in
            let pending = try workspace.launch(connection, password: "test", save: false, split: false)
            try await waitFor("first contact") { pending.phase == .verify(pin) }
            workspace.requestClose(pending)
            pending.approve(pin)
            XCTAssertFalse(workspace.owns(pending))
            XCTAssertNil(try workspace.library.fingerprint(for: connection.endpoint))

            let other = try SSHAuthentication.fingerprint(NIOSSHPrivateKey(p256Key: .init()).publicKey)
            try workspace.library.approve(other, for: connection.endpoint)
            let blocked = try workspace.launch(connection, password: "test", save: false, split: false)
            try await waitFor("changed key") { blocked.phase == .changed(expected: other, received: pin) }
            blocked.approve(pin)
            XCTAssertEqual(try workspace.library.fingerprint(for: connection.endpoint), other)
            XCTAssertFalse(blocked.hadTerminal)
            XCTAssertEqual(peer.attempts, 0)
            XCTAssertEqual(shells.count, 0)
        }
    }

    func testRejectedPasswordIsOfferedOnceAndCannotStartAShell() async throws {
        try await withPeer { workspace, connection, pin, peer, shells in
            try workspace.library.approve(pin, for: connection.endpoint)
            let refused = try workspace.launch(connection, password: "rejected", save: false, split: false)
            try await waitFor("authentication refusal") { refused.phase.isStopped }
            refused.approve(pin)
            XCTAssertEqual(peer.attempts, 1)
            XCTAssertEqual(shells.count, 0)
            XCTAssertFalse(refused.hadTerminal)
            XCTAssertNil(refused.client)
            XCTAssertFalse(workspace.library.using(connection.endpoint))
            XCTAssertEqual(try workspace.library.fingerprint(for: connection.endpoint), pin)
        }
    }

    func testOneShotModifiersAndTerminalReplyOverSSH() async throws {
        try await withPeer { workspace, connection, pin, _, shells in
            try workspace.library.approve(pin, for: connection.endpoint)
            let tab = try await open(workspace, connection)
            tab.control = true
            tab.surface.view.insertText("c")
            tab.surface.view.insertText("c")
            tab.alt = true
            tab.surface.view.insertText("b")
            tab.surface.view.insertText("b")
            tab.control = true
            tab.alt = true
            tab.surface.feed(Data("\u{1b}[5n".utf8))
            try await waitFor("VT reply") { shells.input(0).suffix(4) == Data("\u{1b}[0n".utf8) }
            XCTAssertTrue(tab.control && tab.alt)
            tab.surface.view.insertText("d")
            tab.surface.view.insertText("d")
            let expected = Data([3, 99, 27, 98, 98, 27, 91, 48, 110, 27, 4, 100])
            try await waitFor("keyboard input") { shells.input(0).count >= expected.count }
            XCTAssertEqual(shells.input(0), expected)
            XCTAssertFalse(tab.control || tab.alt)
        }
    }

    #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
    func testFreeLaunchRechecksOtherWindowsBeforeSavingOrOfferingCredentials() async throws {
        try await withPeer { workspace, connection, pin, peer, shells in
            let other = Workspace(library: workspace.library, store: workspace.store)
            defer { other.sessions.forEach { $0.stop("Test complete") } }
            other.newSession()
            guard case .editor = other.sheet else { return XCTFail("Free access must allow the first session.") }
            let pending = try workspace.launch(connection, password: "test", save: false, split: false)
            try await waitFor("first contact") { pending.phase == .verify(pin) }
            XCTAssertThrowsError(try other.launch(connection, password: "test", save: true, split: false))
            XCTAssertTrue(other.sessions.isEmpty && workspace.library.connections.isEmpty)
            XCTAssertEqual(peer.attempts, 0)
            other.sheet = nil
            pending.approve(pin)
            try await waitFor("first shell") { pending.isLive && visible(pending, "READY") }
            other.newSession()
            guard case .offer = other.sheet else { return XCTFail("A second window bypassed the limit.") }
            XCTAssertTrue(pending.isLive)
            XCTAssertEqual(shells.count, 1)
            workspace.requestClose(pending)
            workspace.confirmClose(pending)
            other.sheet = nil
            _ = try await open(other, connection)
            XCTAssertEqual(shells.count, 2)
        }
    }

    func testOfflineTabCannotAuthorizeSplitOrRemoveNotes() async throws {
        try await withPeer { workspace, connection, pin, peer, shells in
            try workspace.library.approve(pin, for: connection.endpoint)
            let old = try await open(workspace, connection)
            try await XCTUnwrap(shells.socket(0)).close().get()
            try await waitFor("offline tab") { old.phase.isStopped }
            workspace.newSession(EditorRequest(connection, split: true))
            guard case .offer = workspace.sheet else { return XCTFail("Split editor bypassed Pro.") }
            workspace.sheet = nil
            XCTAssertThrowsError(try workspace.launch(connection, password: "test", save: false, split: true))
            XCTAssertEqual(peer.attempts, 1)
            let fresh = try await open(workspace, connection)
            workspace.showAlongside(old)
            guard case .offer = workspace.sheet else { return XCTFail("An offline split bypassed Pro.") }
            XCTAssertFalse(workspace.split)
            workspace.sheet = nil
            workspace.present(.files(fresh))
            guard case .offer = workspace.sheet else { return XCTFail("Files bypassed Pro.") }
            workspace.sheet = nil
            workspace.scratchpad = "Keep existing notes"
            workspace.present(.notes)
            guard case .notes = workspace.sheet else { return XCTFail("Notes unavailable.") }
            XCTAssertEqual(workspace.scratchpad, "Keep existing notes")
            XCTAssertTrue(fresh.isLive && workspace.owns(old))
            XCTAssertEqual(peer.attempts, 2)
        }
    }
    #else
    func testSplitFindIsLiteralAndFocusDoesNotRedirectInput() async throws {
        try await withPeer { workspace, connection, pin, _, shells in
            try workspace.library.approve(pin, for: connection.endpoint)
            let left = try await open(workspace, connection)
            let right = try await open(workspace, connection, split: true)
            XCTAssertTrue(workspace.primary === left && workspace.secondary === right && workspace.active === right)
            right.alt = true
            workspace.beginFind(left)
            XCTAssertTrue(workspace.findTarget === left && workspace.active === left)
            XCTAssertFalse(right.alt)
            let first = try XCTUnwrap(left.surface.find("[ok]", previous: false))
            XCTAssertEqual(first.total, 2)
            XCTAssertNotEqual(left.surface.find("[ok]", previous: true)?.index, first.index)
            workspace.focus(right)
            XCTAssertNil(workspace.findTarget)
            XCTAssertFalse(left.surface.view.hasActiveSelection)
            workspace.beginFind(right)
            XCTAssertEqual(right.surface.find("[ok]", previous: false)?.total, 0)
            workspace.endFind()
            right.surface.view.insertText("R")
            right.control = true
            workspace.focus(left)
            XCTAssertFalse(right.control)
            left.surface.view.insertText("L")
            try await waitFor("both echoes") { visible(left, "READYL") && visible(right, "READYR") }
            XCTAssertEqual(shells.input(0), Data("L".utf8))
            XCTAssertEqual(shells.input(1), Data("R".utf8))
        }
    }

    func testSplitCloseCancellationAndConfirmationAreBoundToOriginalShell() async throws {
        try await withPeer { workspace, connection, pin, _, shells in
            try workspace.library.approve(pin, for: connection.endpoint)
            let left = try await open(workspace, connection)
            let right = try await open(workspace, connection, split: true)
            workspace.requestClose(left)
            XCTAssertTrue(workspace.closeRequest === left)
            workspace.closeRequest = nil // Dismissal uses the same binding as Cancel.
            workspace.confirmClose(left)
            XCTAssertTrue(left.isLive && right.isLive && workspace.split)
            left.send(Data("A".utf8))
            try await waitFor("cancelled shell echo") { visible(left, "READYA") }
            workspace.requestClose(left)
            workspace.confirmClose(right)
            XCTAssertTrue(workspace.closeRequest === left && right.isLive)
            workspace.confirmClose(left)
            XCTAssertFalse(workspace.owns(left) || left.isLive || workspace.split)
            XCTAssertTrue(workspace.primary === right && workspace.active === right)
            left.send(Data("stale".utf8))
            right.send(Data("B".utf8))
            try await waitFor("surviving shell echo") { visible(right, "READYB") }
            XCTAssertEqual(shells.input(0), Data("A".utf8))
            XCTAssertEqual(shells.input(1), Data("B".utf8))
        }
    }
    #endif

    func testTransportLossDiscardsOfflineInputAndRequiresFreshShell() async throws {
        try await withPeer { workspace, connection, pin, peer, shells in
            try workspace.library.approve(pin, for: connection.endpoint)
            let old = try await open(workspace, connection)
            old.send(Data("A".utf8))
            try await waitFor("original shell echo") { visible(old, "READYA") }
            let delayed = old.surface.onInput
            old.control = true
            try await XCTUnwrap(shells.socket(0)).close().get()
            try await waitFor("transport loss") { old.phase.isStopped }
            XCTAssertFalse(old.control || old.isLive)
            XCTAssertNil(old.client)
            old.send(Data("offline".utf8))
            XCTAssertEqual(peer.attempts, 1)
            XCTAssertEqual(shells.count, 1)
            let fresh = try await open(workspace, connection)
            XCTAssertFalse(fresh === old)
            delayed(Data("late".utf8))
            fresh.send(Data("B".utf8))
            try await waitFor("fresh shell echo") { visible(fresh, "READYB") }
            XCTAssertEqual(shells.count, 2)
            XCTAssertEqual(peer.attempts, 2)
            XCTAssertEqual(shells.input(0), Data("A".utf8))
            XCTAssertEqual(shells.input(1), Data("B".utf8))
        }
    }
}

/// Keep per-PTY observations independent of SSH packet boundaries. Weak
/// socket references allow tests to drop a transport without retaining it.
private final class LocalShells: @unchecked Sendable {
    private struct Shell {
        weak var socket: Channel?
        var bytes = Data()
    }
    private let lock = NSLock()
    private var shells = [Shell]()
    var count: Int { lock.withLock { shells.count } }

    func register(_ socket: Channel?) -> Int {
        lock.withLock {
            shells.append(Shell(socket: socket))
            return shells.count - 1
        }
    }

    func record(_ buffer: ByteBuffer, on index: Int) {
        lock.withLock { shells[index].bytes.append(contentsOf: buffer.readableBytesView) }
    }

    func socket(_ index: Int) -> Channel? { lock.withLock { shells[index].socket } }
    func input(_ index: Int) -> Data { lock.withLock { shells[index].bytes } }
}

private final class LocalShellHandler: ChannelInboundHandler {
    typealias InboundIn = SSHChannelData
    private let shells: LocalShells
    private var allocated = false
    private var index: Int?

    init(_ shells: LocalShells) { self.shells = shells }

    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        let channel = context.channel
        switch event {
        case let request as SSHChannelRequestEvent.PseudoTerminalRequest where request.wantReply && !allocated:
            allocated = true
            channel.triggerUserOutboundEvent(ChannelSuccessEvent(), promise: nil)
        case let request as SSHChannelRequestEvent.ShellRequest where request.wantReply && allocated && index == nil:
            index = shells.register(channel.parent)
            channel.triggerUserOutboundEvent(ChannelSuccessEvent(), promise: nil)
            let banner = index == 0 ? "first [ok]\r\nsecond [OK]\r\nREADY" : "ok\r\nREADY"
            channel.writeAndFlush(SSHChannelData(type: .channel, data: .byteBuffer(ByteBuffer(string: banner))), promise: nil)
        case is SSHChannelRequestEvent.WindowChangeRequest: break
        default: channel.triggerUserOutboundEvent(ChannelFailureEvent(), promise: nil)
        }
    }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        let input = unwrapInboundIn(data)
        guard let index, case let .byteBuffer(buffer) = input.data else { return }
        shells.record(buffer, on: index)
        // Never echo control sequences that may cause a terminal reply.
        if buffer.readableBytesView.allSatisfy({ (32...126).contains($0) }) {
            context.channel.writeAndFlush(input, promise: nil)
        }
    }
}
