import Foundation
import Observation
import Citadel
import Crypto
import SwiftUI

enum SessionPhase: Equatable {
    case connecting
    case verify(String)
    case changed(expected: String, received: String)
    case discovering
    case choose([TmuxSession])
    case opening
    case active
    case stopped(String)

    var title: String {
        switch self {
        case .connecting: "Connecting"
        case .verify: "Verify host"
        case .changed: "Key changed"
        case .discovering: "Finding sessions"
        case .choose: "Select session"
        case .opening: "Opening terminal"
        case .active: "Connected"
        case .stopped: "Offline"
        }
    }

    var isStopped: Bool {
        if case .stopped = self { return true }
        if case .changed = self { return true }
        return false
    }
}

/// One terminal, one transport and one immutable destination for the entire lifetime of this view.
/// Reconnecting creates another view so late output, approvals and keyboard callbacks cannot cross.
@MainActor @Observable
final class Session: Identifiable {
    let id = UUID()
    let connection: Connection
    let number: Int
    @ObservationIgnored let surface = TerminalSurface()
    @ObservationIgnored private let transport = SSHTransport()
    @ObservationIgnored private var operation: Task<Void, Never>?
    @ObservationIgnored private var expiry: Task<Void, Never>?
    @ObservationIgnored private var pending: SSHCredential?
    @ObservationIgnored private let library: SecureLibrary
    @ObservationIgnored private var closed = false
    private(set) var client: SSHClient?
    private(set) var phase = SessionPhase.connecting
    private(set) var remote: TmuxSession?
    private(set) var hadTerminal = false
    private(set) var verifiedFingerprint: String?
    var notice: String?
    var hasUnread = false
    var control = false
    var alt = false

    var title: String { remote?.name ?? connection.name }
    var persistent: Bool { connection.mode == .persistent }
    var isLive: Bool { !closed && phase == .active && client?.isConnected == true }
    var needsConfirmation: Bool { !persistent && (phase == .opening || phase == .active) }
    var label: String { "\(title) · \(number) — \(connection.destination)" }

    init(_ connection: Connection, number: Int, library: SecureLibrary, reattach: TmuxSession? = nil) {
        self.connection = connection
        self.number = number
        self.library = library
        self.remote = reattach
    }

    func start(credential: SSHCredential, workspace: Workspace) {
        guard !closed, operation == nil else { return }
        library.register(id, connection: connection)
        pending = credential
        surface.onFocus = { [weak workspace, weak self] in
            if let self { workspace?.focus(self) }
        }
        surface.onInput = { [weak self] bytes in self?.send(bytes) }
        surface.onReply = { [weak self] bytes in self?.transmit(bytes) }
        surface.onResize = { [weak self] cols, rows in
            guard let self, self.isLive else { return }
            self.transport.resize(columns: cols, rows: rows)
        }
        surface.onPaste = { [weak workspace, weak self] value in
            if let self { workspace?.reviewPaste(value, into: self) }
        }
        transport.onInputStall = { [weak self] in
            self?.notice = "Input stalled. Some bytes may have arrived. Unsent input was discarded."
        }
        connect()
    }

    private func connect() {
        guard !closed else { return }
        phase = .connecting
        operation = Task { [weak self] in
            guard let self, let credential = self.pending else { return }
            do {
                let pin = try library.fingerprint(for: connection.endpoint)
                let opened = try await transport.connect(host: connection.endpoint.host, port: connection.endpoint.port,
                    username: connection.username, credential: credential, expectedFingerprint: pin)
                try Task.checkCancellation()
                guard !closed, let pin, try library.fingerprint(for: connection.endpoint) == pin else {
                    throw ConnectionError.changed
                }
                pending = nil
                verifiedFingerprint = pin
                client = opened
                opened.onDisconnect { [weak self] in
                    Task { @MainActor in
                        guard let self, !self.closed else { return }
                        if case .choose = self.phase { self.stop("Connection lost. Open a new connection to refresh.") }
                    }
                }
                // Exit this task's scope before starting a long-lived PTY. No credential is
                // captured by the PTY task, the connection list, or the terminal surface.
                if persistent, let remote { open(remote, create: false) }
                else if persistent { discover() }
                else { open(nil, create: false) }
            } catch SSHTrustError.unknown(let fingerprint) {
                guard !closed, HostPin.isValid(fingerprint) else { return stop("Invalid host key.") }
                phase = .verify(fingerprint)
                expiry = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(120)) } catch { return }
                    guard let self, case .verify = self.phase else { return }
                    self.stop("Host verification expired. No password or key was sent.")
                }
            } catch SSHTrustError.changed(let received) {
                let expected = (try? library.fingerprint(for: connection.endpoint)) ?? "Unavailable"
                stop("Host key changed.")
                phase = .changed(expected: expected, received: received)
            } catch {
                fail(error, fallback: "SSH sign-in failed. Check the address, authentication method and network.")
            }
        }
    }

    func approve(_ fingerprint: String) {
        guard !closed, phase == .verify(fingerprint), pending != nil else { return }
        expiry?.cancel()
        do {
            try library.approve(fingerprint, for: connection.endpoint)
            connect()
        } catch {
            fail(error, fallback: "The fingerprint could not be saved. No authentication was attempted.")
        }
    }

    private func tmux() -> TmuxService {
        TmuxService { [weak self] command in
            guard let self, !self.closed else { throw CancellationError() }
            return try await self.transport.execute(command)
        }
    }

    private func discover() {
        phase = .discovering
        operation = Task { [weak self] in
            guard let self, !closed else { return }
            do {
                let sessions = try await tmux().discover()
                try Task.checkCancellation()
                guard client?.isConnected == true else { throw SSHTransportError.invalidConnection }
                phase = .choose(sessions)
            } catch {
                fail(error, fallback: "Couldn’t list tmux sessions. Check that the server has tmux 3.2 or newer.")
            }
        }
    }

    func select(_ selected: TmuxSession?) {
        guard !closed, persistent, case .choose(let options) = phase,
              selected == nil || options.contains(where: { $0 == selected }) else { return }
        open(selected, create: selected == nil)
    }

    private func open(_ selection: TmuxSession?, create: Bool) {
        phase = .opening
        operation = Task { [weak self] in
            guard let self, !closed else { return }
            do {
                var command: String?
                if persistent {
                    let service = tmux()
                    let target: TmuxSession
                    if create { target = try await service.create() }
                    else if let selection { target = selection }
                    else { throw ConnectionError.changed }
                    remote = target
                    command = try await service.attachCommand(for: target)
                }
                try Task.checkCancellation()
                let cols = surface.columns > 1 ? surface.columns : 80
                let rows = surface.rows > 1 ? surface.rows : 24
                try await transport.runPTY(command: command, columns: cols, rows: rows) { [weak self] in
                    guard let self, !self.closed else { return }
                    self.hadTerminal = true
                    self.phase = .active
                    self.transport.resize(columns: self.surface.columns, rows: self.surface.rows)
                } onOutput: { [weak self] data in
                    guard let self, !self.closed else { return }
                    self.surface.feed(data)
                    if self.surface.view.window == nil { self.hasUnread = true }
                }
                stop(persistent ? "Detached. Reattach to continue if the session still exists."
                                : "This SSH shell ended. Open a new shell to continue.")
            } catch {
                fail(error, fallback: persistent
                     ? "The tmux connection ended. Check the session list before starting any new work."
                     : "The SSH connection ended. Unsent input was discarded.")
            }
        }
    }

    func clearModifiers() { control = false; alt = false }

    func send(_ bytes: Data) {
        guard isLive, !bytes.isEmpty else { return }
        var input = bytes
        if control, bytes.count == 1, let char = bytes.first, (64...127).contains(char) {
            input = Data([char == 127 ? 127 : char & 31])
        }
        if alt { input.insert(27, at: input.startIndex) }
        clearModifiers()
        transmit(input)
    }

    private func transmit(_ input: Data) {
        guard isLive, !input.isEmpty else { return }
        if !transport.send(input) { notice = "Input wasn’t sent. The connection is busy or offline." }
    }

    func stop(_ message: String) {
        guard !closed else { return }
        closed = true
        operation?.cancel()
        expiry?.cancel()
        operation = nil
        expiry = nil
        pending = nil
        client = nil
        surface.blur()
        clearModifiers()
        transport.close()
        library.release(id)
        phase = .stopped(message)
    }

    private func fail(_ error: Error, fallback: String) {
        guard !closed else { return }
        if error is SSHTrustError { stop("Host verification failed. Connection blocked.") }
        else if let known = error as? ConnectionError { stop(known.localizedDescription) }
        else if let known = error as? SSHTransportError { stop(known.localizedDescription) }
        else if let known = error as? TmuxService.Failure { stop(known.localizedDescription) }
        else { stop(fallback) }
    }
}
