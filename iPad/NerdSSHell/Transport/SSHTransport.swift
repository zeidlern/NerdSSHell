import Citadel
import Darwin
import Foundation
import NIOCore
import NIOPosix
import NIOSSH

/// Citadel 0.12.1 installs its initial handlers with pipeline.syncOperations.
/// Run the nonisolated async connect call on the socket's event loop.
private final class SSHEventLoopExecutor: TaskExecutor {
    let loop: EventLoop

    init(_ loop: EventLoop) { self.loop = loop }

    func enqueue(_ job: consuming ExecutorJob) {
        let job = UnownedJob(job)
        loop.execute { job.runSynchronously(on: self.asUnownedTaskExecutor()) }
    }
}

/// Citadel's handshake handler consumes errors even after its login promise has
/// resolved. Close on subsequent protocol failures so a dead shell cannot accept input.
private final class SSHWireErrors: ChannelInboundHandler {
    typealias InboundIn = Never

    func errorCaught(context: ChannelHandlerContext, error: Error) {
        context.fireErrorCaught(error)
        let channel = context.channel
        channel.eventLoop.execute { channel.close(promise: nil) }
    }
}

@MainActor
final class SSHTransport {
    private var socket: Channel?
    private var authentication: SSHAuthentication?
    private var client: SSHClient?
    private var terminal: Channel?
    private var connecting = false
    private var executing = false
    private var started = false
    private var closed = false
    private var input = PTYInput()
    private var inputTimeout: Task<Void, Never>?
    var onInputStall: (() -> Void)?

    deinit { socket?.close(promise: nil) }

    func connect(host: String, port: Int, username: String, credential: SSHCredential,
                 expectedFingerprint: String?) async throws -> SSHClient {
        guard !closed, !connecting, socket == nil, !host.isEmpty, !username.isEmpty,
              (1...65535).contains(port), !host.utf8.contains(0), !username.utf8.contains(0)
        else { throw SSHTransportError.invalidConnection }
        connecting = true
        defer { connecting = false }
        try Task.checkCancellation()

        // Hold server banners in the kernel until the SSH parser is installed.
        let tcp: Channel
        do {
            tcp = try await ClientBootstrap(group: MultiThreadedEventLoopGroup.singleton)
                .connectTimeout(.seconds(15))
                .channelOption(ChannelOptions.autoRead, value: false)
                .channelOption(ChannelOptions.socketOption(.so_keepalive), value: 1)
                .connect(host: host, port: port).get()
        } catch {
            if closed || Task.isCancelled || error is CancellationError { throw CancellationError() }
            throw SSHTransportError.tcpFailure(error)
        }
        guard !closed, !Task.isCancelled else {
            tcp.close(promise: nil)
            throw CancellationError()
        }
        socket = tcp
        let login = SSHAuthentication(username: username, credential: credential,
                                      expectedFingerprint: expectedFingerprint) { [weak tcp] in
            tcp?.eventLoop.execute { [weak tcp] in tcp?.close(promise: nil) }
        }
        authentication = login

        do {
            let connection = try await withTaskCancellationHandler {
                try await Self.authenticate(tcp, host: host, port: port, login: login)
            } onCancel: {
                login.cancel()
                tcp.close(promise: nil)
            }
            guard !closed, !Task.isCancelled else { throw CancellationError() }
            guard tcp.isActive else { throw ChannelError.ioOnClosedChannel }
            try login.checkAuthenticated()
            client = connection
            return connection
        } catch {
            login.cancel()
            tcp.close(promise: nil)
            socket = nil
            authentication = nil
            if closed || Task.isCancelled { throw CancellationError() }
            throw login.trustFailure ?? error
        }
    }

    private nonisolated static func authenticate(_ tcp: Channel, host: String, port: Int,
                                                 login: SSHAuthentication) async throws -> SSHClient {
        let settings = SSHClientSettings(host: host, port: port, authenticationMethod: {
            // Citadel calls this factory synchronously while installing the handlers.
            // Queue reads for the next loop turn, after addHandlers has returned.
            tcp.eventLoop.execute {
                do {
                    let pipeline = tcp.pipeline.syncOperations
                    let ssh = try pipeline.handler(type: NIOSSHHandler.self)
                    try pipeline.addHandler(SSHWireErrors(), position: .after(ssh))
                    tcp.setOption(ChannelOptions.autoRead, value: true).whenFailure { _ in tcp.close(promise: nil) }
                } catch {
                    tcp.close(promise: nil)
                }
            }
            return .custom(login)
        }, hostKeyValidator: .custom(login))
        return try await withTaskExecutorPreference(SSHEventLoopExecutor(tcp.eventLoop)) {
            try await SSHClient.connect(on: tcp, settings: settings)
        }
    }

    /// Only the tmux service uses these short, noninteractive requests, before attachment.
    func execute(_ command: String) async throws -> String {
        guard !closed, !started, !executing, !command.isEmpty, !command.utf8.contains(0),
              client != nil, let socket, socket.isActive else { throw SSHTransportError.invalidConnection }
        executing = true
        defer { executing = false }
        try Task.checkCancellation()
        let response = socket.eventLoop.makePromise(of: String.self)
        SSHSession.open(on: socket, autoRead: true, fail: { response.fail($0) }) { deadline in
            SSHExecHandler(command: command, response: response, deadline: deadline)
        }
        do {
            let reply = try await withTaskCancellationHandler {
                try await response.futureResult.get()
            } onCancel: {
                socket.close(promise: nil)
            }
            guard !closed, !Task.isCancelled else { throw CancellationError() }
            return reply
        } catch {
            let failure = authentication?.trustFailure
            close()
            throw failure ?? error
        }
    }

    /// Pass nil for a Standard shell, or the trusted tmux module's guarded attach command.
    /// An SSH exec request never falls back to writing the command to a shell.
    func runPTY(command: String?, columns: Int, rows: Int,
                onReady: @escaping @MainActor () -> Void,
                onOutput: @escaping @MainActor (Data) -> Void) async throws {
        guard !closed, !started, !executing, client != nil, let socket, socket.isActive else {
            throw SSHTransportError.invalidConnection
        }
        started = true
        defer { close() }
        try Task.checkCancellation()
        let events = PTYHandler.open(on: socket, command: command, columns: columns, rows: rows)
        do {
            for try await event in events {
                guard !closed, !Task.isCancelled else { throw CancellationError() }
                switch event {
                case .ready(let channel):
                    terminal = channel
                    onReady()
                case .output(let data):
                    onOutput(data)
                }
                // Only replenish the SSH receive window after the UI consumed the last batch.
                terminal?.read()
            }
            try Task.checkCancellation()
            guard terminal != nil || closed else { throw SSHTransportError.requestRejected }
        } catch {
            throw authentication?.trustFailure ?? error
        }
    }

    @discardableResult
    func send(_ bytes: Data) -> Bool {
        guard let terminal, terminal.isActive, socket?.isActive == true, input.enqueue(bytes) else {
            return false
        }
        writeNext(to: terminal)
        return true
    }

    private func writeNext(to channel: Channel) {
        guard terminal === channel, channel.isActive, socket?.isActive == true,
              let chunk = input.beginWrite() else { return }
        inputTimeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(15)) } catch { return }
            guard !Task.isCancelled, let self, self.terminal === channel else { return }
            self.input.stall()
            self.onInputStall?()
        }
        let message = SSHChannelData(type: .channel, data: .byteBuffer(ByteBuffer(bytes: chunk)))
        channel.writeAndFlush(message).whenComplete { [weak self] result in
            Task { @MainActor in
                guard let self, self.terminal === channel else { return }
                self.inputTimeout?.cancel()
                switch result {
                case .success:
                    self.input.completeWrite()
                    self.writeNext(to: channel)
                case .failure:
                    self.input = PTYInput()
                    self.onInputStall?()
                }
            }
        }
    }

    func resize(columns: Int, rows: Int) {
        guard let terminal, terminal.isActive, columns > 0, rows > 0 else { return }
        terminal.triggerUserOutboundEvent(SSHChannelRequestEvent.WindowChangeRequest(
            terminalCharacterWidth: min(columns, 1024), terminalRowHeight: min(rows, 1024),
            terminalPixelWidth: 0, terminalPixelHeight: 0
        ), promise: nil)
    }

    func close() {
        closed = true
        authentication?.cancel()
        authentication = nil
        inputTimeout?.cancel()
        onInputStall = nil
        input = PTYInput()
        terminal = nil
        client = nil
        socket?.close(promise: nil)
        socket = nil
    }
}

enum SSHTransportError: LocalizedError, Equatable {
    case networkUnavailable, connectionTimedOut, connectionRefused, nameResolutionFailed, connectionFailed
    case invalidConnection, requestRejected, requestTimeout, outputOverflow, invalidResponse, processFailed(Int)

    // NIO can report both a DNS failure for one address family and socket
    // failures for the other. Prefer evidence from an actual connection attempt.
    static func tcpFailure(_ error: Error) -> Self {
        guard let aggregate = error as? NIOConnectionError else { return socketFailure(error) }
        guard !aggregate.connectionErrors.isEmpty else { return .nameResolutionFailed }
        let failures = aggregate.connectionErrors.map { socketFailure($0.error) }
        for failure in [Self.connectionRefused, .connectionTimedOut, .networkUnavailable] {
            if failures.contains(failure) { return failure }
        }
        return .connectionFailed
    }

    private static func socketFailure(_ error: Error) -> Self {
        if case ChannelError.connectTimeout = error { return .connectionTimedOut }
        if error is SocketAddressError.UnknownHost { return .nameResolutionFailed }
        guard let io = error as? IOError else { return .connectionFailed }
        switch io.errnoCode {
        case ECONNREFUSED: return .connectionRefused
        case ETIMEDOUT: return .connectionTimedOut
        case EPERM, EACCES, ENETDOWN, ENETUNREACH, EHOSTDOWN, EHOSTUNREACH, EADDRNOTAVAIL:
            return .networkUnavailable
        default: return .connectionFailed
        }
    }

    var errorDescription: String? {
        switch self {
        case .networkUnavailable:
            return "Can’t reach the server. Check Wi-Fi or VPN. For a local server, allow NerdSSHell in Settings → Privacy & Security → Local Network, then try again."
        case .connectionTimedOut:
            return "Connection timed out. Check the server address, port and network. If you just allowed Local Network access, try again."
        case .connectionRefused:
            return "Connection refused. Check the address and port, and make sure the SSH service is running before trying again."
        case .nameResolutionFailed:
            return "Couldn’t resolve the hostname. Check the spelling, DNS and VPN, then try again."
        case .connectionFailed:
            return "Couldn’t open a connection. Check the address, port and network, then try again."
        case .invalidConnection: return "This connection is unavailable. Start a new connection."
        case .requestRejected: return "The server did not accept the terminal request."
        case .requestTimeout: return "The server did not answer the SSH request in time."
        case .invalidResponse: return "The server did not return a valid command response."
        case .outputOverflow: return "The terminal received more output than it could display safely."
        case .processFailed(let status): return "The remote process exited with status \(status)."
        }
    }
}
