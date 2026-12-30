import Crypto
import Darwin
import Foundation
import NIOCore
import NIOPosix
import NIOSSH
import XCTest
@testable import NerdSSHell

final class TransportTests: XCTestCase {
    func testTCPFailureMessagesUseTypedErrorsAndOmitRawDetails() {
        let cases: [(CInt, SSHTransportError)] = [
            (EPERM, .networkUnavailable), (EACCES, .networkUnavailable),
            (ENETDOWN, .networkUnavailable), (ENETUNREACH, .networkUnavailable),
            (EHOSTDOWN, .networkUnavailable), (EHOSTUNREACH, .networkUnavailable),
            (EADDRNOTAVAIL, .networkUnavailable), (ECONNREFUSED, .connectionRefused),
            (ETIMEDOUT, .connectionTimedOut), (EINVAL, .connectionFailed)
        ]
        for (code, expected) in cases {
            let mapped = SSHTransportError.tcpFailure(IOError(errnoCode: code, reason: "private-detail"))
            XCTAssertEqual(mapped, expected)
            XCTAssertFalse(mapped.localizedDescription.contains("private-detail"))
        }
        XCTAssertEqual(SSHTransportError.tcpFailure(ChannelError.connectTimeout(.seconds(15))), .connectionTimedOut)
        let guidance = SSHTransportError.networkUnavailable.localizedDescription
        XCTAssertTrue(guidance.contains("Settings → Privacy & Security → Local Network"))
        XCTAssertTrue(guidance.contains("try again"))
    }

    func testTCPFailureDistinguishesDNSFromResolvedSocketFailure() async throws {
        // NIOConnectionError has no public initializer. Produce it through NIO
        // without system DNS or TCP traffic by failing before channel registration.
        struct ResolverStub: Resolver, Sendable {
            let loop: EventLoop
            let addresses: [SocketAddress]

            func initiateAQuery(host: String, port: Int) -> EventLoopFuture<[SocketAddress]> {
                loop.makeSucceededFuture(addresses)
            }

            func initiateAAAAQuery(host: String, port: Int) -> EventLoopFuture<[SocketAddress]> {
                loop.makeFailedFuture(SocketAddressError.unsupported)
            }

            func cancelQueries() {}
        }
        let loop = MultiThreadedEventLoopGroup.singleton.next()
        let address = try SocketAddress(ipAddress: "127.0.0.1", port: 22)
        let cases: [([SocketAddress], CInt, SSHTransportError)] = [
            ([], EINVAL, .nameResolutionFailed),
            ([address], EPERM, .networkUnavailable),
            ([address], ECONNREFUSED, .connectionRefused),
            ([address], ETIMEDOUT, .connectionTimedOut)
        ]
        for (addresses, code, expected) in cases {
            let bootstrap = ClientBootstrap(group: loop)
                .resolver(ResolverStub(loop: loop, addresses: addresses))
                .channelInitializer { channel in
                    channel.eventLoop.makeFailedFuture(IOError(errnoCode: code, reason: "private-detail"))
                }
            do {
                let channel = try await bootstrap.connect(host: "private-detail.invalid", port: 22).get()
                channel.close(promise: nil)
                XCTFail("Failed initialization should never connect")
            } catch let error as NIOConnectionError {
                XCTAssertNotNil(error.dnsAAAAError)
                XCTAssertEqual(error.connectionErrors.count, addresses.count)
                let mapped = SSHTransportError.tcpFailure(error)
                XCTAssertEqual(mapped, expected)
                XCTAssertFalse(mapped.localizedDescription.contains("private-detail"))
            }
        }
    }

    func testOpenSSHWireFingerprint() throws {
        let key = try NIOSSHPublicKey(openSSHPublicKey:
            "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINdamAGCsQq31Uv+08lkBzoO4XLz2qYjJa8CGmj3B1Ea")
        XCTAssertEqual(try SSHAuthentication.fingerprint(key), "SHA256:bbXpuKG6zhzdmnxq256TlqzFBzRl2f6OOg722cYNbU8")
    }

    func testOfferBeforeVerificationAndAfterCancellationFails() async throws {
        let loop = MultiThreadedEventLoopGroup.singleton.next()
        let key = NIOSSHPrivateKey(ed25519Key: .init()).publicKey
        let pin = try SSHAuthentication.fingerprint(key)
        for cancel in [false, true] {
            let login = SSHAuthentication(username: "fixture", credential: .password("test"),
                                           expectedFingerprint: pin, reject: {})
            if cancel {
                let trust = loop.makePromise(of: Void.self)
                login.validateHostKey(hostKey: key, validationCompletePromise: trust)
                try await trust.futureResult.get()
                login.cancel()
            }
            let challenge = loop.makePromise(of: NIOSSHUserAuthenticationOffer?.self)
            login.nextAuthenticationType(availableMethods: [.password], nextChallengePromise: challenge)
            do {
                _ = try await challenge.futureResult.get()
                XCTFail("A credential escaped the host verification or cancellation check")
            } catch {}
            XCTAssertThrowsError(try login.checkAuthenticated())
        }
    }

    func testRekeyCannotChangeAnApprovedHost() async throws {
        let loop = MultiThreadedEventLoopGroup.singleton.next()
        let key = NIOSSHPrivateKey(ed25519Key: .init()).publicKey
        let changed = NIOSSHPrivateKey(ed25519Key: .init()).publicKey
        let pin = try SSHAuthentication.fingerprint(key)
        let rejection = loop.makePromise(of: Void.self)
        let login = SSHAuthentication(username: "fixture", credential: .password("test"),
                                      expectedFingerprint: pin, reject: { rejection.succeed(()) })
        for _ in 0..<2 {
            let trust = loop.makePromise(of: Void.self)
            login.validateHostKey(hostKey: key, validationCompletePromise: trust)
            try await trust.futureResult.get()
        }
        let challenge = loop.makePromise(of: NIOSSHUserAuthenticationOffer?.self)
        login.nextAuthenticationType(availableMethods: [.password], nextChallengePromise: challenge)
        let offer = try await challenge.futureResult.get()
        XCTAssertNotNil(offer)
        try login.checkAuthenticated()

        let trust = loop.makePromise(of: Void.self)
        login.validateHostKey(hostKey: changed, validationCompletePromise: trust)
        do {
            try await trust.futureResult.get()
            XCTFail("Changed key accepted during rekey")
        } catch let error as SSHTrustError {
            XCTAssertEqual(error, .changed(try SSHAuthentication.fingerprint(changed)))
        }
        try await rejection.futureResult.get()
        XCTAssertThrowsError(try login.checkAuthenticated())
    }

    func testPasteIsAtomicBoundedAndNeverReplayedAfterStall() {
        var input = PTYInput()
        var paste = Data("\u{1b}[200~".utf8)
        paste.append(Data(repeating: 65, count: 1 << 20))
        paste.append(Data("\u{1b}[201~".utf8))
        XCTAssertTrue(input.enqueue(paste))
        XCTAssertTrue(input.enqueue(Data([13])))
        XCTAssertFalse(input.enqueue(Data(repeating: 0, count: 1 << 20)))
        var result = Data()
        while let chunk = input.beginWrite() {
            XCTAssertLessThanOrEqual(chunk.count, 32 * 1024)
            XCTAssertNil(input.beginWrite())
            result.append(chunk)
            input.completeWrite()
        }
        XCTAssertEqual(result, paste + Data([13]))
        for _ in 0..<PTYInput.eventLimit { XCTAssertTrue(input.enqueue(Data([65]))) }
        XCTAssertNotNil(input.beginWrite())
        XCTAssertFalse(input.enqueue(Data([13])))
        input.stall()
        XCTAssertFalse(input.enqueue(Data([13])))
        input.completeWrite()
        XCTAssertNil(input.beginWrite())
        XCTAssertTrue(input.enqueue(Data([3])))
        XCTAssertEqual(input.beginWrite(), Data([3]))
    }

    @MainActor
    func testHostPinsBeforePasswordAndVerifiedPTY() async throws {
        let peer = LoopbackPeer()
        let listener = try await peer.start()
        let transport = SSHTransport()
        defer { transport.close(); listener.close(promise: nil) }
        let port = try XCTUnwrap(listener.localAddress?.port)
        let fingerprint = try SSHAuthentication.fingerprint(peer.host.publicKey)
        XCTAssertFalse(transport.send(Data([13])))
        for pin in [nil, fingerprint + "=", fingerprint.lowercased()] {
            do {
                _ = try await transport.connect(host: "127.0.0.1", port: port, username: "fixture",
                                                credential: .password("test"), expectedFingerprint: pin)
                XCTFail("An untrusted server received a connection")
            } catch let error as SSHTrustError {
                XCTAssertEqual(error, pin == nil ? .unknown(fingerprint) : .changed(fingerprint))
            }
        }
        XCTAssertEqual(peer.attempts, 0)
        _ = try await transport.connect(host: "127.0.0.1", port: port, username: "fixture",
                                        credential: .password("test"), expectedFingerprint: fingerprint)
        XCTAssertEqual(peer.attempts, 1)
        XCTAssertFalse(transport.send(Data([13])))
        try await assertPTY(transport, command: nil)
    }

    @MainActor
    func testEd25519VerifiedExecAndAttach() async throws {
        let peer = LoopbackPeer()
        let listener = try await peer.start()
        let transport = SSHTransport()
        defer { transport.close(); listener.close(promise: nil) }
        try await peer.connect(transport, listener)
        let reply = try await transport.execute("discover")
        XCTAssertEqual(reply, "discovered")
        try await assertPTY(transport, command: "attach")
        XCTAssertEqual(peer.attempts, 1)
    }

    @MainActor
    private func assertPTY(_ transport: SSHTransport, command: String?) async throws {
        var output = Data()
        var ready = 0
        let watchdog = Task {
            try await Task.sleep(for: .seconds(5))
            transport.close()
            XCTFail("PTY did not close")
        }
        defer { watchdog.cancel() }
        try await transport.runPTY(command: command, columns: 87, rows: 34) {
            ready += 1
            transport.resize(columns: 132, rows: 54)
            XCTAssertTrue(transport.send(Data([0, 3, 13, 255])))
        } onOutput: { output.append($0) }
        XCTAssertEqual(ready, 1)
        XCTAssertEqual(output, Data((command == nil ? "shell" : "exec").utf8) + Data([0, 3, 13, 255]))
        XCTAssertFalse(transport.send(Data([13])))
        do {
            try await transport.runPTY(command: nil, columns: 80, rows: 25, onReady: {}, onOutput: { _ in })
            XCTFail("A closed transport started a replacement shell")
        } catch SSHTransportError.invalidConnection {}
    }

    @MainActor
    func testPTYCancellationRetiresInput() async throws {
        let peer = LoopbackPeer()
        let listener = try await peer.start()
        let transport = SSHTransport()
        defer { transport.close(); listener.close(promise: nil) }
        try await peer.connect(transport, listener)
        let operation = Task {
            try await transport.runPTY(command: nil, columns: 87, rows: 34) {
                withUnsafeCurrentTask { $0?.cancel() }
            } onOutput: { _ in XCTFail("Cancelled terminal received output") }
        }
        do {
            try await operation.value
            XCTFail("Cancelled session succeeded")
        } catch is CancellationError {}
        XCTAssertFalse(transport.send(Data([13])))
        do {
            try await peer.connect(transport, listener)
            XCTFail("A retired transport reconnected")
        } catch SSHTransportError.invalidConnection {}
    }

    @MainActor
    func testReceiveWindowAndFinalStderrTail() async throws {
        let peer = LoopbackPeer()
        let listener = try await peer.start()
        let transport = SSHTransport()
        defer { transport.close(); listener.close(promise: nil) }
        try await peer.connect(transport, listener)
        var output = Data()
        let watchdog = Task {
            try await Task.sleep(for: .seconds(5))
            transport.close()
            XCTFail("Receive window stalled")
        }
        defer { watchdog.cancel() }
        try await transport.runPTY(command: "output", columns: 87, rows: 34, onReady: {}) {
            output.append($0)
        }
        XCTAssertEqual(output, Data(repeating: 65, count: 512 * 1024) + Data("tail".utf8))
    }

    @MainActor
    func testExecRejectsUntrustedResultsAndTerminalRefusal() async throws {
        let peer = LoopbackPeer()
        let listener = try await peer.start()
        defer { listener.close(promise: nil) }
        for command in ["no-status", "nonzero", "bad-text", "large-stderr", "refused"] {
            let transport = SSHTransport()
            defer { transport.close() }
            try await peer.connect(transport, listener)
            do {
                if command == "refused" {
                    try await transport.runPTY(command: command, columns: 87, rows: 34,
                                               onReady: { XCTFail("Refused exec became ready") }, onOutput: { _ in })
                } else {
                    _ = try await transport.execute(command)
                }
                XCTFail("Invalid result accepted for \(command)")
            } catch let error as SSHTransportError {
                switch (command, error) {
                case ("no-status", .invalidResponse), ("nonzero", .processFailed(7)),
                     ("bad-text", .invalidResponse), ("large-stderr", .outputOverflow),
                     ("refused", .requestRejected): break
                default: XCTFail("Unexpected error for \(command): \(error)")
                }
            }
        }
    }
}

/// Disposable in-process SSH server. No real shell, file access or stored credentials.
final class LoopbackPeer: NIOSSHServerUserAuthenticationDelegate, @unchecked Sendable {
    let host = NIOSSHPrivateKey(p256Key: .init())
    private let user = Curve25519.Signing.PrivateKey()
    private let lock = NSLock()
    private var count = 0
    var attempts: Int { lock.withLock { count } }

    var supportedAuthenticationMethods: NIOSSHAvailableUserAuthenticationMethods { [.password, .publicKey] }

    func requestReceived(request: NIOSSHUserAuthenticationRequest,
                         responsePromise: EventLoopPromise<NIOSSHUserAuthenticationOutcome>) {
        lock.withLock { count += 1 }
        guard request.username == "fixture" else { return responsePromise.succeed(.failure) }
        switch request.request {
        case .password(let offer) where offer.password == "test":
            responsePromise.succeed(.success)
        case .publicKey(let offer) where offer.publicKey == NIOSSHPrivateKey(ed25519Key: user).publicKey:
            responsePromise.succeed(.success)
        default:
            responsePromise.succeed(.failure)
        }
    }

    func start(session: @escaping @Sendable (Channel) -> EventLoopFuture<Void> = { child in
        child.eventLoop.makeCompletedFuture {
            try child.pipeline.syncOperations.addHandler(LoopbackSession())
        }
    }) async throws -> Channel {
        try await ServerBootstrap(group: MultiThreadedEventLoopGroup.singleton)
            .childChannelInitializer { channel in
                channel.eventLoop.makeCompletedFuture {
                    let config = SSHServerConfiguration(hostKeys: [self.host], userAuthDelegate: self)
                    let server = NIOSSHHandler(role: .server(config), allocator: channel.allocator) { child, _ in
                        session(child)
                    }
                    try channel.pipeline.syncOperations.addHandler(server)
                }
            }
            .bind(host: "127.0.0.1", port: 0).get()
    }

    @MainActor
    func connect(_ transport: SSHTransport, _ listener: Channel) async throws {
        _ = try await transport.connect(host: "127.0.0.1", port: XCTUnwrap(listener.localAddress?.port),
                                        username: "fixture", credential: .ed25519(user),
                                        expectedFingerprint: SSHAuthentication.fingerprint(host.publicKey))
    }
}

private final class LoopbackSession: ChannelInboundHandler {
    typealias InboundIn = SSHChannelData
    private var allocated = false
    private var resized = false

    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        let channel = context.channel
        switch event {
        case let pty as SSHChannelRequestEvent.PseudoTerminalRequest
            where pty.wantReply && pty.terminalCharacterWidth == 87 && pty.terminalRowHeight == 34:
            allocated = true
            channel.triggerUserOutboundEvent(ChannelSuccessEvent(), promise: nil)
        case let shell as SSHChannelRequestEvent.ShellRequest where allocated && shell.wantReply:
            channel.triggerUserOutboundEvent(ChannelSuccessEvent(), promise: nil)
            send(ByteBuffer(string: "shell"), to: channel)
        case let exec as SSHChannelRequestEvent.ExecRequest where allocated && exec.wantReply && exec.command == "attach":
            channel.triggerUserOutboundEvent(ChannelSuccessEvent(), promise: nil)
            send(ByteBuffer(string: "exec"), to: channel)
        case let exec as SSHChannelRequestEvent.ExecRequest where allocated && exec.command == "output":
            channel.triggerUserOutboundEvent(ChannelSuccessEvent(), promise: nil)
            for _ in 0..<16 {
                send(ByteBuffer(repeating: 65, count: 32 * 1024), to: channel)
            }
            let tail = SSHChannelData(type: .stdErr, data: .byteBuffer(ByteBuffer(string: "tail")))
            channel.writeAndFlush(tail).whenSuccess { channel.close(promise: nil) }
        case let resize as SSHChannelRequestEvent.WindowChangeRequest:
            resized = resize.terminalCharacterWidth == 132 && resize.terminalRowHeight == 54
        case let exec as SSHChannelRequestEvent.ExecRequest where !allocated && exec.wantReply:
            channel.triggerUserOutboundEvent(ChannelSuccessEvent(), promise: nil)
            let bytes = exec.command == "bad-text" ? ByteBuffer(bytes: [255]) : ByteBuffer(string: "discovered")
            send(bytes, to: channel)
            let command = exec.command
            if command == "large-stderr" {
                for _ in 0..<7 {
                    send(ByteBuffer(repeating: 65, count: 32 * 1024), to: channel, type: .stdErr)
                }
            }
            let tail = ByteBuffer(repeating: 65, count: command == "large-stderr" ? 32 * 1024 - 1 : 1)
            channel.writeAndFlush(SSHChannelData(type: .stdErr, data: .byteBuffer(tail))).whenSuccess {
                if command != "no-status" {
                    let status = SSHChannelRequestEvent.ExitStatus(exitStatus: command == "nonzero" ? 7 : 0)
                    channel.triggerUserOutboundEvent(status, promise: nil)
                }
                channel.close(promise: nil)
            }
        default:
            channel.triggerUserOutboundEvent(ChannelFailureEvent(), promise: nil)
        }
    }

    private func send(_ bytes: ByteBuffer, to channel: Channel, type: SSHChannelData.DataType = .channel) {
        channel.writeAndFlush(SSHChannelData(type: type, data: .byteBuffer(bytes)), promise: nil)
    }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        if resized { context.channel.writeAndFlush(unwrapInboundIn(data), promise: nil) }
        context.channel.close(promise: nil)
    }
}
