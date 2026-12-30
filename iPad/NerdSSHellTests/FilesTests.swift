import Citadel
import NIOCore
import XCTest
@testable import NerdSSHell

final class FilesTests: XCTestCase {
    func testPathsUseExactPOSIXComponentsAndRejectDeceptiveNames() throws {
        let root = try SFTPPath("/")
        let home = try root.child("用户")
        XCTAssertNil(root.parent)
        XCTAssertEqual(try home.child("ملف.txt").parent, home)
        XCTAssertNotEqual(try home.child("é"), try home.child("e\u{301}"))
        XCTAssertNoThrow(try home.child(".config"))
        XCTAssertNoThrow(try home.child(String(repeating: "x", count: 255)))
        for name in ["", ".", "..", " x", "a.", "a/b", "a\\b", "a:\u{301}b", "x\nz", "x\0z",
                     "x\u{202e}exe", "x\u{2066}pdf", "x\u{fffd}", String(repeating: "é", count: 128)] {
            XCTAssertThrowsError(try home.child(name))
        }
        for path in ["relative", "/home/../x", "/a//b", "/a/", "/a/\u{2028}b",
                     String(repeating: "/\(String(repeating: "x", count: 255))", count: 5)] {
            XCTAssertThrowsError(try SFTPPath(path))
        }
    }

    func testListingBoundsAndTypeChecks() throws {
        let path = try SFTPPath("/home")
        let directory = RemoteDirectory(path, entries: [
            component("b.txt"), component("."), component(".."), component("../escape"),
            component("link", mode: 0o120777), component("folder", mode: 0o040755),
            component("b.txt"), component("device", mode: 0o020600), component("huge", size: .max)
        ])
        XCTAssertEqual(directory.entries.first?.name, "folder")
        XCTAssertEqual(directory.entries.filter(\.transferable).map(\.name), ["b.txt"])
        XCTAssertTrue(directory.incomplete)
        for entry in directory.entries where !entry.transferable {
            XCTAssertThrowsError(try FileReview(.download(entry), directory: directory))
        }
        let large = RemoteDirectory(path, entries: (0..<1100).lazy.map { component("\($0)") })
        XCTAssertEqual(large.entries.count, 1000)
        XCTAssertTrue(large.incomplete)
    }

    func testReviewBindsDirectoryGenerationAndImmutableCopy() throws {
        let path = try SFTPPath("/home")
        let directory = RemoteDirectory(path, entries: [component("exists")])
        let refreshed = RemoteDirectory(path, entries: [component("exists")])
        let file = try StagedFile(name: "new", bytes: Data([0, 2, 255]))
        let review = try FileReview(.upload(file), directory: directory)
        XCTAssertEqual(review.path.value, "/home/new")
        XCTAssertEqual(review.size, 3)
        XCTAssertNotEqual(review.directoryID, refreshed.id)
        XCTAssertNotEqual(review.id, try FileReview(.upload(file), directory: directory).id)
        let absent = RemoteEntry("absent", attributes: component("absent").attributes)
        XCTAssertThrowsError(try FileReview(.download(absent), directory: directory))
        let duplicate = try StagedFile(name: "exists", bytes: Data())
        XCTAssertThrowsError(try FileReview(.upload(duplicate), directory: directory))
    }

    @MainActor func testTransferAccessAtApprovalAndExpiryDuringUpload() async throws {
        // This fixture models a single open handle. A newly created upload
        // must have zero bytes at the first post-open metadata check.
        let peer = FilePeer()
        let folder = peer.folder
        let file = try StagedFile(name: "new", bytes: Data(repeating: 3, count: 65_001))
        let upload = try FileReview(.upload(file), directory: folder)
        let download = try FileReview(.download(peer.entry), directory: folder)
        XCTAssertNil(upload.approvedAction(current: download, canStart: true))
        XCTAssertNil(download.approvedAction(current: nil, canStart: true))
        XCTAssertNil(upload.approvedAction(current: upload, canStart: false))
        XCTAssertNil(download.approvedAction(current: download, canStart: false))
        XCTAssertNotNil(download.approvedAction(current: download, canStart: true))
        XCTAssertEqual(peer.opens, 0)

        var access = true
        let exchange = SFTPExchange(channel: peer, isCurrent: { peer.live },
                                    progress: { _, _ in access = false })
        guard case .upload(let approved) = upload.approvedAction(current: upload, canStart: access) else {
            return XCTFail("The current review was not approved.")
        }
        try await exchange.upload(approved, to: folder)
        XCTAssertFalse(access)
        XCTAssertEqual(peer.writeOffsets, [0, 32_000, 64_000])
        XCTAssertEqual(peer.bytes, file.bytes)
        XCTAssertTrue(peer.closed)
        XCTAssertNil(download.approvedAction(current: download, canStart: access))
    }

    @MainActor func testNonemptyExclusiveCreateIsRejectedBeforeFirstWrite() async throws {
        let peer = FilePeer(Data([1]))
        let file = try StagedFile(name: "new", bytes: Data([0xFF]))
        do {
            try await peer.exchange.upload(file, to: peer.folder)
            XCTFail("The server returned a nonempty file for an exclusive create.")
        } catch { XCTAssertEqual(error as? FileIssue, .changed) }
        XCTAssertTrue(peer.closed)
        XCTAssertTrue(peer.writeOffsets.isEmpty)
        XCTAssertEqual(peer.bytes, Data([1]))
    }

    @MainActor func testApprovedDownloadFinishesAfterAccessExpires() async throws {
        let original = Data(repeating: 7, count: 65_001)
        let peer = FilePeer(original)
        let folder = peer.folder
        let review = try FileReview(.download(peer.entry), directory: folder)
        var access = true
        let exchange = SFTPExchange(channel: peer, isCurrent: { peer.live },
                                    progress: { _, _ in access = false })
        guard case .download(let entry) = review.approvedAction(current: review, canStart: access) else {
            return XCTFail("The current download was not approved.")
        }
        let result = try await exchange.download(entry, in: folder)
        XCTAssertEqual(result.bytes, original)
        XCTAssertEqual(peer.readOffsets, [0, 32_000, 64_000, 65_001])
        XCTAssertTrue(peer.closed)
        XCTAssertFalse(access)
        XCTAssertNil(review.approvedAction(current: review, canStart: access))
    }

    func testPickedFileSnapshotRejectsLinksDirectoriesAndOversize() throws {
        let fm = FileManager.default
        let folder = fm.temporaryDirectory.appendingPathComponent("files-test-\(UUID())", isDirectory: true)
        try fm.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: folder) }
        let url = folder.appendingPathComponent("file")
        let link = folder.appendingPathComponent("link")
        try Data([1, 2, 3]).write(to: url)
        try fm.createSymbolicLink(at: link, withDestinationURL: url)
        let copy = try StagedFile.read(url, name: "file")
        try Data([4]).write(to: url)
        XCTAssertEqual(copy.bytes, Data([1, 2, 3]))
        XCTAssertThrowsError(try StagedFile.read(link, name: "link"))
        XCTAssertThrowsError(try StagedFile.read(folder, name: "folder"))
        let handle = try FileHandle(forWritingTo: url)
        defer { try? handle.close() }
        try handle.truncate(atOffset: UInt64(StagedFile.limit + 1))
        XCTAssertThrowsError(try StagedFile.read(url, name: "file"))
    }

    @MainActor func testChunkedUploadRequiresExclusiveCreationAndPrivateMode() async throws {
        let peer = FilePeer()
        let bytes = Data(repeating: 0x95, count: 65_002).dropFirst()
        try await peer.exchange.upload(try StagedFile(name: "new", bytes: bytes), to: peer.folder)
        XCTAssertEqual(peer.openedPath, "/workspace/new")
        XCTAssertEqual(peer.flags, [.write, .create, .forceCreate])
        XCTAssertEqual(peer.requestedMode, 0o600)
        XCTAssertEqual(peer.writeOffsets, [0, 32_000, 64_000])
        XCTAssertEqual(peer.bytes, bytes)
        XCTAssertTrue(peer.closed)
    }

    @MainActor func testNoRetryOnCreationRaceAndNoWriteToSwappedFolder() async throws {
        let file = try StagedFile(name: "new", bytes: Data([0xFF]))
        let race = FilePeer()
        race.refuseCreate = true
        do {
            try await race.exchange.upload(file, to: race.folder)
            XCTFail("Accepted a concurrent file")
        } catch { XCTAssertEqual(error as? FileIssue, .collision) }
        XCTAssertEqual(race.opens, 1)
        XCTAssertTrue(race.writeOffsets.isEmpty)
        let swapped = FilePeer()
        swapped.redirect = true
        do {
            try await swapped.exchange.upload(file, to: swapped.folder)
            XCTFail("Followed a redirected parent")
        } catch { XCTAssertEqual(error as? FileIssue, .changed) }
        XCTAssertEqual(swapped.opens, 0)
    }

    @MainActor func testStaleSessionStopsAnApprovedUpload() async throws {
        let peer = FilePeer()
        peer.expireOnProgress = true
        let file = try StagedFile(name: "new", bytes: Data(repeating: 3, count: 64_000))
        do {
            try await peer.exchange.upload(file, to: peer.folder)
            XCTFail("Continued after session replacement")
        } catch { XCTAssertEqual(error as? FileIssue, .disconnected) }
        XCTAssertEqual(peer.writeOffsets, [0])
        XCTAssertTrue(peer.closed)

        let stale = FilePeer()
        stale.live = false
        do {
            try await stale.exchange.upload(file, to: stale.folder)
            XCTFail("Started a stale transfer")
        } catch { XCTAssertEqual(error as? FileIssue, .disconnected) }
        XCTAssertEqual(stale.opens, 0)
    }

    @MainActor func testExactDownloadsIncludeZeroLengthAndShortReads() async throws {
        for bytes in [Data(), Data([0, 255, 5, 12, 240]), Data(repeating: 0xAF, count: 65_001)] {
            let peer = FilePeer(bytes)
            peer.maxRead = 12_000
            let result = try await peer.exchange.download(peer.entry, in: peer.folder)
            XCTAssertEqual(result.bytes, bytes)
            XCTAssertEqual(peer.flags, .read)
            XCTAssertTrue(peer.closed)
            XCTAssertEqual(peer.readOffsets.last, UInt64(bytes.count))
        }
    }

    @MainActor func testTruncatedExtendedAndChangedFilesCannotBeExported() async throws {
        for actual in [2, 4] {
            let peer = FilePeer(Data(repeating: 65, count: actual))
            peer.reportedLength = 3
            do {
                _ = try await peer.exchange.download(peer.entry, in: peer.folder)
                XCTFail("Accepted bytes beyond or below the expected length")
            } catch { XCTAssertEqual(error as? FileIssue, .changed) }
            XCTAssertTrue(peer.closed)
        }
        let peer = FilePeer(Data([1]))
        let selection = peer.entry
        let listing = peer.folder
        peer.reportedLength = 2
        do {
            _ = try await peer.exchange.download(selection, in: listing)
            XCTFail("Ignored listing change")
        } catch { XCTAssertEqual(error as? FileIssue, .changed) }
        XCTAssertEqual(peer.opens, 0)
    }

    @MainActor func testEmptyUploadAndRejectedFinalSize() async throws {
        let empty = FilePeer()
        let file = try StagedFile(name: "empty", bytes: Data())
        try await empty.exchange.upload(file, to: empty.folder)
        XCTAssertTrue(empty.closed)
        XCTAssertTrue(empty.writeOffsets.isEmpty)
        let truncated = FilePeer()
        truncated.reportedLength = 0
        do {
            try await truncated.exchange.upload(try StagedFile(name: "new", bytes: Data([3])), to: truncated.folder)
            XCTFail("Accepted a truncated upload")
        } catch { XCTAssertEqual(error as? FileIssue, .changed) }
        XCTAssertTrue(truncated.closed)
    }

    @MainActor func testCancellationBeforeOpenDoesNotCreateRemoteFile() async throws {
        let peer = FilePeer()
        let source = try StagedFile(name: "new", bytes: Data([1]))
        let operation = Task { try await peer.exchange.upload(source, to: peer.folder) }
        operation.cancel()
        do {
            try await operation.value
            XCTFail("Continued after cancellation")
        } catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(peer.opens, 0)
    }

    @MainActor func testPostOpenSymlinkSwapStopsBeforeFirstRead() async throws {
        let peer = FilePeer(Data([1]))
        peer.redirectAfterOpen = true
        do {
            _ = try await peer.exchange.download(peer.entry, in: peer.folder)
            XCTFail("Accepted a substituted path")
        } catch { XCTAssertEqual(error as? FileIssue, .changed) }
        XCTAssertTrue(peer.readOffsets.isEmpty)
        XCTAssertTrue(peer.closed)
    }
}

private func component(_ name: String, mode: UInt32 = 0o100600, size: UInt64 = 1) -> SFTPPathComponent {
    var attributes = SFTPFileAttributes(size: size)
    attributes.permissions = mode
    return SFTPPathComponent(filename: name, longname: "", attributes: attributes)
}

@MainActor private final class FilePeer: RemoteFileChannel, RemoteFileIO {
    var bytes: Data
    var reportedLength: UInt64?
    var redirect = false
    var redirectAfterOpen = false
    var refuseCreate = false
    var expireOnProgress = false
    var live = true
    var openedPath: String?
    var flags: SFTPOpenFileFlags = []
    var requestedMode: UInt32?
    var opens = 0
    var readOffsets: [UInt64] = []
    var writeOffsets: [UInt64] = []
    var maxRead = 32_000
    var closed = false
    var size: UInt64 { reportedLength ?? UInt64(bytes.count) }
    var entry: RemoteEntry { RemoteEntry("source", attributes: component("source", size: size).attributes) }
    var folder: RemoteDirectory {
        RemoteDirectory(try! SFTPPath("/workspace"), entries: [component("source", size: size)])
    }
    var exchange: SFTPExchange<FilePeer> {
        SFTPExchange(channel: self, isCurrent: { self.live }, progress: { _, _ in
            if self.expireOnProgress { self.live = false }
        })
    }

    init(_ bytes: Data = Data()) { self.bytes = bytes }

    func getRealPath(atPath path: String) async throws -> String {
        redirect || (redirectAfterOpen && opens > 0) ? "/elsewhere" : path
    }

    func getAttributes(at filePath: String) async throws -> SFTPFileAttributes {
        component("", mode: filePath == "/workspace" ? 0o040700 : 0o100600, size: size).attributes
    }

    func openFile(filePath: String, flags: SFTPOpenFileFlags, attributes: SFTPFileAttributes) async throws -> FilePeer {
        opens += 1
        if refuseCreate { throw FileIssue.collision }
        self.flags = flags
        requestedMode = attributes.permissions
        openedPath = filePath
        return self
    }

    func read(from offset: UInt64, length: UInt32) async throws -> ByteBuffer {
        readOffsets.append(offset)
        return ByteBuffer(bytes: bytes.dropFirst(Int(offset)).prefix(min(maxRead, Int(length))))
    }

    func write(_ data: ByteBuffer, at offset: UInt64) async throws {
        writeOffsets.append(offset)
        bytes.append(contentsOf: data.readableBytesView)
    }

    func close() async throws { closed = true }
}
