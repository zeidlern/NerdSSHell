import XCTest
@testable import NerdSSHell

final class TmuxTests: XCTestCase {
    private let token = "11111111-2222-4333-8444-555555555555"
    private let second = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
    private let third = "67c42cd8-2247-4746-abc4-61920db582cb"

    private func assertNoJobs(_ command: String, file: StaticString = #filePath, line: UInt = #line) {
        for forbidden in ["new-session", "new-window", "send-keys", "run-shell", "kill-", "set-option -g", "set-option -s"] {
            XCTAssertFalse(command.contains(forbidden), command, file: file, line: line)
        }
    }

    private func expectFailure<T>(_ operation: () async throws -> T,
                                  file: StaticString = #filePath, line: UInt = #line) async {
        do {
            _ = try await operation()
            XCTFail("Expected rejection", file: file, line: line)
        } catch {}
    }

    func testDiscoveryPreservesDesktopMarkers() async throws {
        var calls = 0
        let service = TmuxService { command in
            calls += 1
            self.assertNoJobs(command)
            if command.hasPrefix("tmux -V") { return "tmux 3.2a\n" }
            XCTAssertTrue(command.contains("tmux -N list-sessions"))
            XCTAssertTrue(command.contains("#{q:session_name}"))
            XCTAssertTrue(command.contains("#{q:@nerdsshell-id}|#{q:@betterssh-id}"))
            return """
            $0 | Build\\ \\|\\ ssh\\;\\ \\$\\(example\\)\\ 東京 | \(self.token)|
            $9 | Old | |\(self.second)
            $15 | Both | \(self.third)|\(self.third)
            """
        }
        let sessions = try await service.discover()
        XCTAssertEqual(calls, 2)
        XCTAssertEqual(sessions.map(\.id), [token, second, third])
        XCTAssertEqual(sessions.map(\.sessionID), ["$0", "$9", "$15"])
        XCTAssertEqual(sessions[0].name, "Build | ssh; $(example) 東京")
    }

    func testStoppedServerIsEmptyWithoutStartingIt() async throws {
        for message in ["", "no server running on /tmp/socket", "no sessions",
                        "error connecting to /tmp/socket (No such file or directory)"] {
            let service = TmuxService { command in
                self.assertNoJobs(command)
                if command.hasPrefix("tmux -V") { return "tmux 3.8a" }
                XCTAssertTrue(command.hasPrefix("tmux -N list-sessions"))
                return message.isEmpty ? "" : message + "\nNERDSSHELL_LIST_FAILED"
            }
            let sessions = try await service.discover()
            XCTAssertTrue(sessions.isEmpty)
        }
    }

    func testUnsupportedVersionCannotCreateOrDiscover() async {
        for version in ["unsupported", "tmux 2.9", "tmux 3.1c", "tmux 3."] {
            let service = TmuxService { command in
                XCTAssertTrue(command.hasPrefix("tmux -V"))
                return version
            }
            await expectFailure { try await service.create() }
            await expectFailure { try await service.discover() }
        }
    }

    func testInvalidDiscoveryCannotTriggerMetadataWrites() async {
        let first = "$0 | Empty | |\n$1 | Known | \(token)|\n"
        let invalid = [
            "$2 | Conflict | \(token)|\(second)", "$2 | Invalid | |bad",
            "$2 | Inject | \(second)|\(second);", "$2 | Duplicate | |\(token)",
            "$1 | Reused | \(third)|", "$3;exit | Unsafe | |",
            "$2 | Pretend\u{1b} | |", "$2 | Direction\u{202e} | |",
            "$2 | Incomplete | \(token)", "$2 | Split | field | |",
            "permission denied\nNERDSSHELL_LIST_FAILED",
            String(repeating: "a", count: 256 * 1024),
            (2...1024).map { "$\($0) | TooMany | |" }.joined(separator: "\n")
        ]
        for suffix in invalid {
            let service = TmuxService { command in
                if command.hasPrefix("tmux -V") { return "tmux 3.8" }
                XCTAssertTrue(command.hasPrefix("tmux -N list-sessions"))
                return first + suffix
            }
            await expectFailure { try await service.discover() }
        }
    }

    func testUntaggedDiscoveryAssignsLegacyFirstAndAcceptsConcurrentWinner() async throws {
        var listings = 0, attempts = 0
        let service = TmuxService { command in
            self.assertNoJobs(command)
            if command.hasPrefix("tmux -V") { return "tmux 3.10" }
            if command.contains("list-sessions") {
                listings += 1
                return listings == 1 ? "$7 | Existing | |" : "$7 | Existing | |\(self.token)"
            }
            attempts += 1
            XCTAssertTrue(command.contains("if-shell -F -t '$7'"))
            XCTAssertTrue(command.contains("#{&&:#{==:#{@nerdsshell-id},},#{==:#{@betterssh-id},}}"))
            let parts = command.components(separatedBy: "set-option -o -t $7 ")
            XCTAssertEqual(parts.count, 3)
            guard parts.count == 3 else { return "" }
            let assigned = String(parts[1].dropFirst("@betterssh-id ".count).prefix(36))
            XCTAssertNotNil(UUID(uuidString: assigned))
            XCTAssertTrue(parts[1].hasPrefix("@betterssh-id \(assigned)"))
            XCTAssertTrue(parts[1].contains("#{==:#{@betterssh-id},\(assigned)}"))
            XCTAssertTrue(parts[2].hasPrefix("@nerdsshell-id \(assigned)"))
            return ""
        }
        let sessions = try await service.discover()
        XCTAssertEqual(sessions.map(\.id), [token])
        XCTAssertEqual(listings, 2)
        XCTAssertEqual(attempts, 1)
    }

    func testBatchAssignmentRejectsUnmarkedReadbackWithoutRetry() async {
        var batches = 0, listings = 0
        let service = TmuxService { command in
            self.assertNoJobs(command)
            if command.hasPrefix("tmux -V") { return "tmux 3.8" }
            if command.contains("list-sessions") {
                listings += 1
                return (0...16).map { "$\($0) | Missing | |" }.joined(separator: "\n")
            }
            batches += 1
            XCTAssertLessThan(command.utf8.count, 8 * 1024)
            return ""
        }
        await expectFailure { try await service.discover() }
        XCTAssertEqual(batches, 2)
        XCTAssertEqual(listings, 2)
    }

    func testCancelledDiscoveryNeverAssignsMetadata() async {
        let service = TmuxService { command in
            if command.hasPrefix("tmux -V") { return "tmux 3.8" }
            XCTAssertTrue(command.contains("list-sessions"))
            withUnsafeCurrentTask { $0?.cancel() }
            return "$7 | Existing | |"
        }
        let task = Task { try await service.discover() }
        do {
            _ = try await task.value
            XCTFail("Cancelled discovery published a session list.")
        } catch is CancellationError {
            XCTAssertTrue(task.isCancelled)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testExplicitCreation() async throws {
        var token = ""
        var creates = 0
        let service = TmuxService { command in
            if command.hasPrefix("tmux -V") { return "tmux 3.8a" }
            if command.contains("list-sessions") {
                return "$4 | iPad-\(token.prefix(8)) | \(token)|\(token)"
            }
            creates += 1
            XCTAssertTrue(command.hasPrefix("tmux new-session -d -s iPad-"))
            XCTAssertFalse(command.contains("kill-"))
            XCTAssertFalse(command.contains(" -g "))
            XCTAssertTrue(command.contains("destroy-unattached off"))
            let tail = try XCTUnwrap(command.components(separatedBy: "@betterssh-id ").last)
            token = String(tail.prefix(36))
            XCTAssertNotNil(UUID(uuidString: token))
            XCTAssertTrue(command.contains("@nerdsshell-id \(token)"))
            return "$4\n"
        }
        let session = try await service.create()
        XCTAssertEqual(session.id, token)
        XCTAssertEqual(session.sessionID, "$4")
        XCTAssertEqual(creates, 1)
    }

    func testCreationDoesNotRetryOrAdoptReusedID() async {
        for receipt in ["$1", "unexpected"] {
            var creates = 0
            let service = TmuxService { command in
                if command.hasPrefix("tmux -V") { return "tmux 3.8" }
                if command.contains("new-session") { creates += 1; return receipt }
                return "$1 | Unrelated | \(self.token)|"
            }
            await expectFailure { try await service.create() }
            XCTAssertEqual(creates, 1)
        }
    }

    func testGuardedReattachment() async throws {
        for legacyOnly in [true, false] {
            let observed = legacyOnly ? "@betterssh-id" : "@nerdsshell-id"
            let other = legacyOnly ? "@nerdsshell-id" : "@betterssh-id"
            let pair = legacyOnly ? "|\(token)" : "\(token)|\(token)"
            var prepared = ""
            let service = TmuxService { command in
                if command.hasPrefix("tmux -V") { return "tmux 3.2" }
                if command.contains("list-sessions") { return "$17 | untrusted | \(pair)" }
                prepared = command
                return "NERDSSHELL_READY\n"
            }
            let sessions = try await service.discover()
            let attach = try await service.attachCommand(for: XCTUnwrap(sessions.first))
            for command in [prepared, attach] {
                assertNoJobs(command)
                XCTAssertFalse(command.contains("untrusted"))
                XCTAssertTrue(command.contains("tmux -N if-shell -F -t '$17'"))
                XCTAssertTrue(command.contains("#{==:#{session_id},$17}"))
                XCTAssertTrue(command.contains("#{==:#{\(observed)},\(token)}"))
                XCTAssertTrue(command.contains("#{||:#{==:#{\(other)},},#{==:#{\(other)},\(token)}}"))
                XCTAssertTrue(command.contains("#{==:#{destroy-unattached},off}"))
            }
            XCTAssertTrue(prepared.contains("set-option -t $17 destroy-unattached off"))
            let preparation = prepared.components(separatedBy: " \\; ")
            XCTAssertEqual(preparation.count, 2)
            for command in preparation + [attach] {
                XCTAssertTrue(command.contains("#{||:#{==:#{exit-unattached},off},#{==:#{exit-unattached},0}}"))
                XCTAssertTrue(command.contains("#{||:#{==:#{detach-on-destroy},on},#{==:#{detach-on-destroy},1}}"))
                XCTAssertFalse(command.contains("set-option -t $17 detach-on-destroy"))
            }
            XCTAssertTrue(attach.hasPrefix("exec tmux -N "))
            XCTAssertTrue(attach.contains("'attach-session -E -t $17'"))
        }
    }

    func testAttachFailsClosedOnInvalidIdentityOrFailedVerification() async {
        let service = TmuxService { _ in XCTFail("Invalid target reached the server"); return "" }
        for target in ["0", "$-2", "$2\n", "$7; true", "$07", "$4294967296"] {
            let session = TmuxSession(id: token, name: "", sessionID: target)
            await expectFailure { try await service.attachCommand(for: session) }
        }
        let bad = TmuxSession(id: token + "'", name: "", sessionID: "$2")
        await expectFailure { try await service.attachCommand(for: bad) }

        let valid = TmuxSession(id: token, name: "", sessionID: "$2")
        for reply in ["", "NERDSSHELL_READY\nextra", "identity changed"] {
            let rejected = TmuxService { _ in reply }
            await expectFailure { try await rejected.attachCommand(for: valid) }
        }
    }
}
