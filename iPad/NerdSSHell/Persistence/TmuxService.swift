import Foundation

struct TmuxSession: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    let sessionID: String
    // A session observed with the current marker must never fall back to legacy-only.
    fileprivate let legacyOnly: Bool

    init(id: String, name: String, sessionID: String, legacyOnly: Bool = false) {
        self.id = id
        self.name = name
        self.sessionID = sessionID
        self.legacyOnly = legacyOnly
    }
}

struct TmuxService {
    enum Failure: LocalizedError {
        case unsupported, invalidListing, identityChanged, creationUncertain, unsafeAttachment

        var errorDescription: String? {
            switch self {
            case .unsupported: return "Persistent sessions require tmux 3.2 or newer on the server."
            case .invalidListing: return "The server returned an invalid or oversized tmux session list."
            case .identityChanged: return "Could not verify the persistent session. Refresh the session list."
            case .creationUncertain: return "The new session could not be verified. Refresh the list before creating another."
            case .unsafeAttachment:
                return "Could not safely attach. Refresh the session list and verify tmux has exit-unattached off and detach-on-destroy on."
            }
        }
    }

    private static let current = "@nerdsshell-id"
    private static let legacy = "@betterssh-id"
    private static let separator = " | "
    private static let listFormat = [
        "#{session_id}", "#{q:session_name}", "#{q:@nerdsshell-id}|#{q:@betterssh-id}"
    ].joined(separator: separator)

    // Bind this closure to a single verified transport. It must limit output while
    // reading, reject failed commands and never retry a command after disconnect.
    private let execute: (String) async throws -> String

    init(execute: @escaping (String) async throws -> String) {
        self.execute = execute
    }

    private func run(_ command: String) async throws -> String {
        try Task.checkCancellation()
        let response = try await execute(command)
        try Task.checkCancellation()
        guard response.utf8.count <= 256 * 1024 else { throw Failure.invalidListing }
        return response.hasSuffix("\n") ? String(response.dropLast()) : response
    }

    private func requireTmux() async throws {
        let reply = try await run("tmux -V 2>/dev/null || printf unsupported")
        let version = reply.dropFirst(5).split(separator: ".", maxSplits: 1)
        guard reply.hasPrefix("tmux "), version.count == 2,
              let major = Int(version[0]), let minor = Int(version[1].prefix(while: \.isNumber)),
              major > 3 || (major == 3 && minor >= 2) else { throw Failure.unsupported }
    }

    func discover() async throws -> [TmuxSession] {
        try await requireTmux()
        let listing = try await list()
        guard !listing.unmarked.isEmpty else { return listing.sessions }

        // As on desktop, only assign missing session metadata, after validating
        // the entire list. Batch small groups to bound both round trips and argv.
        for start in stride(from: 0, to: listing.unmarked.count, by: 16) {
            let commands = listing.unmarked[start...].prefix(16).map {
                Self.assignIdentity(target: $0, token: UUID().uuidString.lowercased())
            }
            let result = try await run("tmux -N " + commands.joined(separator: " \\; "))
            guard result.isEmpty else { throw Failure.identityChanged }
        }
        // Another client may have won the assignment. Read its UUID without retrying.
        let refreshed = try await list()
        guard refreshed.unmarked.isEmpty else { throw Failure.identityChanged }
        return refreshed.sessions
    }

    /// Only this explicit user action may start a shell. Never retry a lost response.
    func create() async throws -> TmuxSession {
        try await requireTmux()
        let token = UUID().uuidString.lowercased()
        let name = "iPad-\(token.prefix(8))"
        let target = "=\(name):"
        let command = [
            "tmux new-session -d -s \(name) -x 120 -y 36 -P -F '#{session_id}'",
            "set-option -t '\(target)' destroy-unattached off",
            Self.assignIdentity(target: target, token: token)
        ].joined(separator: " \\; ")
        let created = try await run(command)
        guard Self.validTarget(created),
              let session = try await list().sessions.first(where: { $0.id == token }),
              session.sessionID == created, session.name == name, !session.legacyOnly
        else { throw Failure.creationUncertain }
        return session
    }

    /// The PTY executes a second server-side check, so replacing a session after
    /// preparation cannot redirect input to a recycled numeric ID.
    func attachCommand(for session: TmuxSession) async throws -> String {
        let target = session.sessionID
        let token = session.id
        guard Self.validTarget(target), Self.validToken(token) else { throw Failure.identityChanged }
        let observed = session.legacyOnly ? Self.legacy : Self.current
        let other = session.legacyOnly ? Self.current : Self.legacy
        let matches = "#{&&:#{==:#{\(observed)},\(token)},#{||:#{==:#{\(other)},},#{==:#{\(other)},\(token)}}}"
        let identity = "#{&&:#{==:#{session_id},\(target)},\(matches)}"
        // A server exit on last detach loses work. Switching sessions on
        // destruction would send input to a different shell. Require both
        // effective policies before touching this session and again on attach.
        let keepServer = Self.option("exit-unattached", enabled: false)
        let detach = Self.option("detach-on-destroy", enabled: true)
        let safe = "#{&&:\(identity),#{&&:\(keepServer),\(detach)}}"
        let keepSession = Self.option("destroy-unattached", enabled: false)
        let ready = "#{&&:\(safe),\(keepSession)}"
        let protect = Self.guarded(target, safe, "set-option -t \(target) destroy-unattached off")
        let verify = Self.guarded(target, ready, "display-message -p NERDSSHELL_READY")
        let result = try await run("tmux -N \(protect) \\; \(verify)")
        guard result == "NERDSSHELL_READY" else { throw Failure.unsafeAttachment }
        let attach = Self.guarded(target, ready, "attach-session -E -t \(target)")
        return "exec tmux -N \(attach) 'display-message -p \"Session identity or tmux policy changed. Refresh sessions.\"'"
    }

    // tmux formats render flags numerically and choices by name. Reject
    // unknown values, including alternate session-switching policies.
    private static func option(_ name: String, enabled: Bool) -> String {
        let value = "#{\(name)}"
        return "#{||:#{==:\(value),\(enabled ? "on" : "off")},#{==:\(value),\(enabled ? 1 : 0)}}"
    }

    // -F evaluates a tmux format, never a shell. Only generated names and UUIDs,
    // validated numeric targets and fixed strings may enter command text.
    private static func guarded(_ target: String, _ condition: String, _ command: String) -> String {
        "if-shell -F -t '\(target)' '\(condition)' '\(command)'"
    }

    private static func assignIdentity(target: String, token: String) -> String {
        // Publish legacy first for downlevel clients. Recheck both options after
        // set-option hooks and never replace another client's nonempty value.
        let empty = "#{&&:#{==:#{\(current)},},#{==:#{\(legacy)},}}"
        let claimed = "#{&&:#{==:#{\(current)},},#{==:#{\(legacy)},\(token)}}"
        let first = guarded(target, empty, "set-option -o -t \(target) \(legacy) \(token)")
        let second = guarded(target, claimed, "set-option -o -t \(target) \(current) \(token)")
        return "\(first) \\; \(second)"
    }

    private static func validTarget(_ value: String) -> Bool {
        guard value.first == "$", let number = UInt32(value.dropFirst()) else { return false }
        return value == "$\(number)"
    }

    private static func validToken(_ value: String) -> Bool {
        value.utf8.count == 36 && UUID(uuidString: value)?.uuidString.lowercased() == value
    }

    private func list() async throws -> (sessions: [TmuxSession], unmarked: [String]) {
        // A stopped tmux server is a normal empty list. Preserve other failures.
        let command = "tmux -N list-sessions -F '\(Self.listFormat)' 2>&1 || printf NERDSSHELL_LIST_FAILED"
        let reply = try await run(command)
        if reply.isEmpty { return ([], []) } // A live server can have no sessions.
        if reply.hasSuffix("\nNERDSSHELL_LIST_FAILED") {
            let message = reply.dropLast("\nNERDSSHELL_LIST_FAILED".count)
            if !message.contains("\n") && (message.hasPrefix("no server running on ") || message == "no sessions"
                || (message.hasPrefix("error connecting") && message.hasSuffix("No such file or directory)"))) {
                return ([], [])
            }
            throw Failure.invalidListing
        }

        var sessions = [TmuxSession]()
        var unmarked = [String]()
        var targets = Set<String>()
        var tokens = Set<String>()
        for line in reply.split(separator: "\n", omittingEmptySubsequences: false) {
            let fields = line.components(separatedBy: Self.separator)
            guard targets.count < 1024, fields.count == 3,
                  Self.validTarget(fields[0]), targets.insert(fields[0]).inserted
            else { throw Failure.invalidListing }
            let name = try Self.decodeName(fields[1])
            let markers = fields[2].components(separatedBy: "|")
            guard markers.count == 2 else { throw Failure.invalidListing }
            let current = markers[0], legacy = markers[1]
            if current.isEmpty && legacy.isEmpty {
                unmarked.append(fields[0])
                continue
            }
            let token = current.isEmpty ? legacy : current
            guard Self.validToken(token), legacy.isEmpty || legacy == token, tokens.insert(token).inserted
            else { throw Failure.identityChanged }
            sessions.append(TmuxSession(id: token, name: name, sessionID: fields[0], legacyOnly: current.isEmpty))
        }
        return (sessions, unmarked)
    }

    // tmux q: escapes pipes and shell punctuation. Names remain display-only.
    private static func decodeName(_ value: String) throws -> String {
        guard !value.isEmpty, value.utf8.count <= 1024 else { throw Failure.invalidListing }
        var name = ""
        var escaped = false
        for scalar in value.unicodeScalars {
            guard !CharacterSet.controlCharacters.contains(scalar), !CharacterSet.newlines.contains(scalar)
            else { throw Failure.invalidListing }
            if !escaped && scalar == "\\" {
                escaped = true
            } else {
                name.unicodeScalars.append(scalar)
                escaped = false
            }
        }
        guard !escaped else { throw Failure.invalidListing }
        return name
    }
}
