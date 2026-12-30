import Citadel
import Foundation
import NIOCore

// A narrow boundary for exercising the real transfer logic with an in-memory peer.
@MainActor protocol RemoteFileIO {
    func read(from offset: UInt64, length: UInt32) async throws -> ByteBuffer
    func write(_ data: ByteBuffer, at offset: UInt64) async throws
    func close() async throws
}

@MainActor protocol RemoteFileChannel {
    associatedtype Handle: RemoteFileIO
    func getRealPath(atPath path: String) async throws -> String
    func getAttributes(at filePath: String) async throws -> SFTPFileAttributes
    func openFile(filePath: String, flags: SFTPOpenFileFlags, attributes: SFTPFileAttributes) async throws -> Handle
}

extension SFTPFile: RemoteFileIO {}
extension SFTPClient: RemoteFileChannel {}

@MainActor
struct SFTPExchange<Channel: RemoteFileChannel> {
    let channel: Channel
    let isCurrent: @MainActor () -> Bool
    let progress: @MainActor (Int, Int) -> Void

    private func check() throws {
        try Task.checkCancellation()
        guard isCurrent() else { throw FileIssue.disconnected }
    }

    // Citadel's stat follows links and readAttributes() is also path-based.
    // Check REALPATH before and after opening. SFTP v3 cannot prevent a swap
    // restored between checks or prove identity against a dishonest server.
    private func inspect(_ path: SFTPPath) async throws -> SFTPFileAttributes {
        try check()
        let actual = try await channel.getRealPath(atPath: path.value)
        try check()
        guard path.value.utf8.elementsEqual(actual.utf8) else { throw FileIssue.changed }
        let attributes = try await channel.getAttributes(at: path.value)
        try check()
        return attributes
    }

    private func requireDirectory(_ path: SFTPPath) async throws {
        let attributes = try await inspect(path)
        guard RemoteEntry("", attributes: attributes).kind == .folder else { throw FileIssue.changed }
    }

    func list(_ requested: SFTPPath?) async throws -> RemoteDirectory where Channel == SFTPClient {
        try check()
        let path: SFTPPath
        if let requested { path = requested }
        else { path = try SFTPPath(await channel.getRealPath(atPath: ".")) }
        try await requireDirectory(path)
        try check()
        let batches = try await channel.listDirectory(atPath: path.value)
        try await requireDirectory(path)
        return RemoteDirectory(path, entries: batches.lazy.flatMap(\.components))
    }

    func download(_ entry: RemoteEntry, in directory: RemoteDirectory) async throws -> StagedFile {
        let path = try directory.downloadPath(for: entry)
        guard let size = entry.size else { throw FileIssue.tooLarge }
        try entry.verify(await inspect(path))
        try check()
        let file = try await channel.openFile(filePath: path.value, flags: .read, attributes: .none)
        let count = Int(size)
        var bytes = Data()
        do {
            try entry.verify(await inspect(path))
            while bytes.count < count {
                try check()
                let length = min(count - bytes.count, 32_000)
                let part = try await file.read(from: UInt64(bytes.count), length: UInt32(length))
                try check()
                guard part.readableBytes > 0, part.readableBytes <= length else { throw FileIssue.changed }
                bytes.append(contentsOf: part.readableBytesView)
                progress(bytes.count, count)
            }
            try check()
            let tail = try await file.read(from: size, length: 1)
            guard tail.readableBytes == 0 else { throw FileIssue.changed }
        } catch {
            try? await file.close()
            throw error
        }
        try await file.close()
        try entry.verify(await inspect(path))
        return try StagedFile(name: entry.name, bytes: bytes)
    }

    func upload(_ source: StagedFile, to directory: RemoteDirectory) async throws {
        let path = try directory.path.child(source.name)
        guard !directory.entries.contains(where: { $0.name == source.name }) else { throw FileIssue.collision }
        try await requireDirectory(directory.path)
        try check()

        // The listing can be stale or incomplete. Only CREATE | EXCL authorizes
        // the write. Never retry with truncate, rename over, or unlink by path.
        var attributes = SFTPFileAttributes()
        attributes.permissions = 0o600
        let file = try await channel.openFile(
            filePath: path.value, flags: [.write, .create, .forceCreate], attributes: attributes
        )
        let count = source.bytes.count
        do {
            try await verifyUpload(path, count: 0)
            var offset = 0
            while offset < count {
                try check()
                let end = min(count, offset + 32_000)
                let base = source.bytes.startIndex
                let part = ByteBuffer(bytes: source.bytes[(base + offset)..<(base + end)])
                try await file.write(part, at: UInt64(offset))
                try check()
                offset = end
                progress(offset, count)
            }
        } catch {
            try? await file.close()
            throw error
        }
        try await file.close()
        try await verifyUpload(path, count: count)
    }

    private func verifyUpload(_ path: SFTPPath, count: Int) async throws {
        let result = try await inspect(path)
        guard let mode = result.permissions, mode & 0o170000 == 0o100000, mode & 0o077 == 0,
              result.size == UInt64(count)
        else { throw FileIssue.changed }
    }
}
