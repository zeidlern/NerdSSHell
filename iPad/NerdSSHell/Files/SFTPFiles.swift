import Citadel
import Darwin
import Foundation

// Paths are server-side POSIX names. Never interpret them as local URLs or normalize
// their bytes. Even Swift String equality treats some distinct remote names as equal.
struct SFTPPath: Equatable, Sendable {
    let value: String

    init(_ path: String) throws {
        guard path.utf8.first == 47, path.utf8.count <= 1024,
              path == "/" || path.utf8.dropFirst().split(separator: 47, omittingEmptySubsequences: false)
                .allSatisfy({ Self.safeName(String(decoding: $0, as: UTF8.self)) })
        else { throw FileIssue.unsafeName }
        value = path
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.value.utf8.elementsEqual(rhs.value.utf8)
    }

    static func safeName(_ name: String) -> Bool {
        guard !name.isEmpty, name != ".", name != "..", name.utf8.count <= 255,
              name.last != ".", name == name.trimmingCharacters(in: .whitespacesAndNewlines)
        else { return false }
        return name.unicodeScalars.allSatisfy {
            switch $0.properties.generalCategory {
            case .control, .format, .lineSeparator, .paragraphSeparator: return false
            default: return $0 != "/" && $0 != "\\" && $0 != ":" && $0 != "\u{fffd}"
            }
        }
    }

    var parent: SFTPPath? {
        guard value != "/", let index = value.utf8.lastIndex(of: 47) else { return nil }
        let prefix = value.utf8[..<index]
        return try? SFTPPath(prefix.isEmpty ? "/" : String(decoding: prefix, as: UTF8.self))
    }

    func child(_ name: String) throws -> SFTPPath {
        guard Self.safeName(name) else { throw FileIssue.unsafeName }
        return try SFTPPath((value == "/" ? "/" : value + "/") + name)
    }
}

enum FileIssue: String, Error {
    case unsafeName = "This path is too long or contains an unsafe name."
    case tooLarge = "Choose a regular file up to 32 MiB."
    case changed = "The file or folder changed, could not be verified, or is a link. Refresh and choose it again."
    case collision = "That name is already in use. Choose a different filename."
    case refreshFailed = "Upload complete. Refresh to see the new file."
    case localRead = "Couldn’t read that file. Make sure it’s available in Files and is a regular file."
    case localWrite = "Files couldn’t save the download. Check the destination and available space."
    case disconnected = "The session changed or disconnected. Reopen Files from a connected terminal."
    case busy = "Too many file requests are still running. Try again after one finishes."
    case timedOut = "The file request timed out. Check your connection and try again."
    case cancelled = "Cancelled."
    case unavailable = "Couldn’t complete the request. Check that this server supports SFTP and that you have permission."

    static func message(for error: Error) -> String {
        if let issue = error as? FileIssue { return issue.rawValue }
        if let status = error as? SFTPMessage.Status {
            switch status.errorCode {
            case .permissionDenied: return "Permission denied for this file or folder."
            case .noSuchFile: return "This file or folder no longer exists. Refresh the listing."
            default: break
            }
        }
        // Errors can contain server-supplied messages and private local paths.
        return unavailable.rawValue
    }
}

struct RemoteEntry: Identifiable {
    enum Kind { case folder, file, unsupported }
    let name: String
    let kind: Kind
    let size: UInt64?
    let modified: Date?
    var id: String { name }

    init(_ name: String, attributes: SFTPFileAttributes) {
        self.name = name
        switch (attributes.permissions ?? 0) & 0o170000 {
        case 0o040000: kind = .folder
        case 0o100000: kind = .file
        default: kind = .unsupported
        }
        size = attributes.size
        modified = attributes.accessModificationTime?.modificationTime
    }

    var transferable: Bool {
        kind == .file && (size ?? .max) <= UInt64(StagedFile.limit)
    }

    func verify(_ attributes: SFTPFileAttributes) throws {
        let current = RemoteEntry(name, attributes: attributes)
        guard current.kind == kind, current.size == size, current.modified == modified
        else { throw FileIssue.changed }
    }
}

struct RemoteDirectory: Identifiable {
    let id = UUID()
    let path: SFTPPath
    let entries: [RemoteEntry]
    let incomplete: Bool

    func downloadPath(for entry: RemoteEntry) throws -> SFTPPath {
        guard entry.transferable else { throw FileIssue.tooLarge }
        guard entries.contains(where: {
            $0.name.utf8.elementsEqual(entry.name.utf8) && $0.kind == entry.kind
                && $0.size == entry.size && $0.modified == entry.modified
        }) else { throw FileIssue.changed }
        return try path.child(entry.name)
    }

    init(_ path: SFTPPath, entries source: some Sequence<SFTPPathComponent>) {
        self.path = path
        var names = Set<String>()
        var items = [RemoteEntry]()
        var skipped = false
        // Citadel returns a complete directory in batches. Retain only bounded
        // display metadata, without server-provided longnames or extra attributes.
        for (index, component) in source.enumerated() {
            if index >= 1002 || items.count >= 1000 { skipped = true; break }
            let name = component.filename
            if name == "." || name == ".." { continue }
            guard (try? path.child(name)) != nil, names.insert(name).inserted else {
                skipped = true
                continue
            }
            items.append(RemoteEntry(name, attributes: component.attributes))
        }
        entries = items.sorted {
            if ($0.kind == .folder) != ($1.kind == .folder) { return $0.kind == .folder }
            return $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
        incomplete = skipped
    }
}

// Both directions stage a bounded, immutable snapshot. No app-owned plaintext
// cache, persistent file grant or remote-controlled local destination is needed.
struct StagedFile: Sendable {
    static let limit = 32 * 1024 * 1024
    let name: String
    let bytes: Data

    init(name: String, bytes: Data) throws {
        guard SFTPPath.safeName(name) else { throw FileIssue.unsafeName }
        guard bytes.count <= Self.limit else { throw FileIssue.tooLarge }
        self.name = name
        self.bytes = bytes
    }

    static func pick(_ url: URL) async throws -> Self {
        try Task.checkCancellation()
        guard url.isFileURL, url.startAccessingSecurityScopedResource() else { throw FileIssue.localRead }
        defer { url.stopAccessingSecurityScopedResource() }
        let name = url.lastPathComponent
        guard SFTPPath.safeName(name) else { throw FileIssue.unsafeName }
        guard try url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false
        else { throw FileIssue.localRead }
        var result: Result<Self, Error>?
        var coordinationError: NSError?
        NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &coordinationError) { source in
            result = Result { try read(source, name: name) }
        }
        guard coordinationError == nil, let result else { throw FileIssue.localRead }
        return try result.get()
    }

    static func read(_ url: URL, name: String) throws -> Self {
        try Task.checkCancellation()
        let fd = url.withUnsafeFileSystemRepresentation { path -> Int32 in
            guard let path else { return -1 }
            return Darwin.open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        }
        guard fd >= 0 else { throw FileIssue.localRead }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var before = stat()
        guard fstat(fd, &before) == 0, before.st_mode & S_IFMT == S_IFREG else { throw FileIssue.localRead }
        guard before.st_size >= 0, before.st_size <= Self.limit else { throw FileIssue.tooLarge }

        var bytes = Data()
        while let part = try handle.read(upToCount: 128 * 1024), !part.isEmpty {
            try Task.checkCancellation()
            guard bytes.count + part.count <= before.st_size else { throw FileIssue.changed }
            bytes.append(part)
        }
        var after = stat()
        guard fstat(fd, &after) == 0, before.st_size == after.st_size, bytes.count == before.st_size,
              before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec,
              before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec
        else { throw FileIssue.changed }
        return try Self(name: name, bytes: bytes)
    }
}
