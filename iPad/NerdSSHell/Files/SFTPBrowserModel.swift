import Citadel
import Foundation
import Observation

struct FileReview: Identifiable {
    enum Action { case upload(StagedFile), download(RemoteEntry) }
    let id = UUID()
    let directoryID: UUID
    let action: Action
    let path: SFTPPath
    let size: Int
    var uploading: Bool {
        if case .upload = action { return true }
        return false
    }

    // Access is required at confirmation. An approved transfer keeps its
    // immutable action, but the exchange still checks the live SSH identity.
    func approvedAction(current: FileReview?, canStart: Bool) -> Action? {
        guard canStart, current?.id == id else { return nil }
        return action
    }

    init(_ action: Action, directory: RemoteDirectory) throws {
        self.action = action
        directoryID = directory.id
        switch action {
        case .upload(let file):
            guard !directory.entries.contains(where: { $0.name == file.name }) else { throw FileIssue.collision }
            path = try directory.path.child(file.name)
            size = file.bytes.count
        case .download(let entry):
            guard let length = entry.size else { throw FileIssue.tooLarge }
            path = try directory.downloadPath(for: entry)
            size = Int(length)
        }
    }
}

@MainActor @Observable
final class SFTPBrowserModel {
    @MainActor private final class Request {
        let uploading: Bool
        var task: Task<Void, Never>?
        var channel: SFTPClient?
        private var closing: Task<Void, Never>?
        var lastActivity = ContinuousClock.now

        init(uploading: Bool) { self.uploading = uploading }

        func close() async {
            if let channel {
                self.channel = nil
                closing = Task { try? await channel.close() }
            }
            await closing?.value
        }
    }

    private static var outstanding = 0
    private let client: SSHClient
    private let isCurrent: @MainActor () -> Bool
    private let transferAccess: @MainActor () -> Bool
    private var request: Request?
    private var pickerDirectory: UUID?
    private(set) var directory: RemoteDirectory?
    private(set) var activity = ""
    private(set) var progress: Double?
    private(set) var closed = false
    private(set) var exportFile: StagedFile?
    let destination: String
    var notice: String?
    var review: FileReview?
    var importing = false
    var exporting = false
    var working: Bool { request != nil }
    var canStartTransfer: Bool { transferAccess() }
    var locked: Bool { closed || working || review != nil || pickerDirectory != nil || exportFile != nil }

    init(client: SSHClient, destination: String, canStartTransfer: @escaping @MainActor () -> Bool,
         isCurrent: @escaping @MainActor () -> Bool) {
        self.client = client
        self.destination = destination
        self.transferAccess = canStartTransfer
        self.isCurrent = isCurrent
    }

    private var live: Bool { !closed && isCurrent() && client.isConnected }

    func monitor() async {
        if directory == nil { browse(nil) }
        while !Task.isCancelled && !closed {
            guard live else { finish(); return }
            if let request, request.lastActivity.duration(to: .now) >= .seconds(30) {
                cancel(.timedOut)
            }
            try? await Task.sleep(for: .seconds(1))
        }
    }

    func finish() {
        cancel(.disconnected)
        closed = true
        importing = false
        exporting = false
        pickerDirectory = nil
        exportFile = nil
        directory = nil
        review = nil
    }

    func cancel(_ reason: FileIssue = .cancelled) {
        let pending = request
        request = nil
        pending?.task?.cancel()
        if let pending { Task { await pending.close() } }
        notice = reason.rawValue + Self.warning(pending?.uploading == true)
    }

    private static func warning(_ uploading: Bool) -> String {
        uploading ? " A partial remote file may remain. Refresh before retrying." : ""
    }

    func browse(_ path: SFTPPath?, afterUpload: Bool = false) {
        remote(afterUpload ? "Uploaded. Refreshing folder…" : "Opening folder…") { exchange in
            do { return try await exchange.list(path) }
            catch {
                if afterUpload { throw FileIssue.refreshFailed }
                throw error
            }
        } completion: { folder in
            self.directory = folder
            if afterUpload { self.notice = "Upload complete." }
        }
    }

    func select(_ entry: RemoteEntry, from listingID: UUID) {
        guard !locked, live, let directory, directory.id == listingID else { return }
        do {
            switch entry.kind {
            case .folder: browse(try directory.path.child(entry.name))
            case .file:
                guard canStartTransfer else { return }
                review = try FileReview(.download(entry), directory: directory)
            case .unsupported: break
            }
        } catch { notice = FileIssue.message(for: error) }
    }

    func pick() {
        guard !locked, live, canStartTransfer, let directory else { return }
        pickerDirectory = directory.id
        importing = true
    }

    func picked(_ result: Result<[URL], Error>?) {
        guard let captured = pickerDirectory else { return }
        pickerDirectory = nil
        guard canStartTransfer, let result else { return }
        guard live, let directory, directory.id == captured else { finish(); return }
        guard case .success(let urls) = result, urls.count == 1 else {
            notice = FileIssue.localRead.rawValue
            return
        }
        run("Reading from Files…") { _ in
            do {
                let file = try await StagedFile.pick(urls[0])
                return try FileReview(.upload(file), directory: directory)
            } catch let issue as FileIssue { throw issue }
            catch { throw FileIssue.localRead }
        } completion: { self.review = $0 }
    }

    func approve(_ captured: FileReview) {
        guard let action = captured.approvedAction(current: review, canStart: canStartTransfer) else { return }
        review = nil
        guard live, let directory, directory.id == captured.directoryID else { finish(); return }
        switch action {
        case .upload(let file):
            remote("Uploading…", uploading: true) {
                try await $0.upload(file, to: directory)
            } completion: {
                self.browse(directory.path, afterUpload: true)
            }
        case .download(let entry):
            remote("Downloading…") { try await $0.download(entry, in: directory) } completion: { file in
                self.exportFile = file
                self.exporting = true
            }
        }
    }

    func exported(_ result: Result<URL, Error>?) {
        exportFile = nil
        guard live, let result else { return }
        switch result {
        case .success: notice = "Saved to Files."
        case .failure: notice = FileIssue.localWrite.rawValue
        }
    }

    private func remote<T>(
        _ title: String, uploading: Bool = false,
        operation: @escaping @MainActor (SFTPExchange<SFTPClient>) async throws -> T,
        completion: @escaping @MainActor (T) -> Void
    ) {
        run(title, uploading: uploading) { [self] pending in
            // Citadel's default information log includes full private filenames.
            var logger = client.logger
            logger.logLevel = .critical
            let channel = try await client.openSFTP(logger: logger)
            pending.channel = channel
            let exchange = SFTPExchange(channel: channel, isCurrent: {
                self.request === pending && self.live
            }, progress: { done, total in
                pending.lastActivity = .now
                self.progress = Double(done) / Double(max(1, total))
            })
            return try await operation(exchange)
        } completion: { completion($0) }
    }

    private func run<T>(
        _ title: String, uploading: Bool = false,
        operation: @escaping @MainActor (Request) async throws -> T,
        completion: @escaping @MainActor (T) -> Void
    ) {
        guard !locked else { return }
        guard live else { finish(); return }
        guard Self.outstanding < 4 else { notice = FileIssue.busy.rawValue; return }
        Self.outstanding += 1
        let pending = Request(uploading: uploading)
        request = pending
        activity = title
        progress = nil
        notice = nil
        pending.task = Task { [self] in
            // Cancel may release the UI before a picker or channel-open returns.
            // Keep the slot charged until the outstanding work actually settles.
            defer { Self.outstanding -= 1 }
            do {
                guard request === pending, live else { throw FileIssue.disconnected }
                let output = try await operation(pending)
                guard request === pending, live else { throw FileIssue.disconnected }
                request = nil
                completion(output)
            } catch {
                if request === pending {
                    request = nil
                    notice = FileIssue.message(for: error) + Self.warning(uploading)
                }
            }
            await pending.close()
        }
    }
}
