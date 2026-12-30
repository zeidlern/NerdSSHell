import UIKit
import XCTest
@testable import NerdSSHell

final class TerminalTests: XCTestCase {
    func testPasteRejectsControlCharactersAndBracketEscapes() throws {
        let accepted = "printf hello\r\n🌎\t世界\r"
        XCTAssertEqual(try TerminalPaste.validate(accepted), accepted)
        for byte in 0...159 where byte < 9 || (11...12).contains(byte)
            || (14...31).contains(byte) || byte >= 127 {
            let text = "a" + String(UnicodeScalar(byte)!) + "b"
            XCTAssertThrowsError(try TerminalPaste.validate(text))
        }
        XCTAssertThrowsError(try TerminalPaste.encode("a\u{1b}[201~b", bracketed: true))
        XCTAssertThrowsError(try TerminalPaste.encode("\u{9b}201~", bracketed: false))
    }

    func testReplacementGatePreservesTerminalKeysAndStopsUnsafeText() {
        for input in ["\r", "\u{3}", "\u{7f}", "\u{1b}[A", "\u{1b}OD", "\u{1b}a", "café"] {
            XCTAssertNil(TerminalPaste.replacementForReview(Array(input.utf8)[...]))
        }
        for text in ["a\rb", "\u{1b}[200~", "\u{1b}[201~", "a\u{7f}b", "a\u{9b}b"] {
            XCTAssertEqual(TerminalPaste.replacementForReview(Array(text.utf8)[...]), text)
        }
    }

    func testPasteByteBudgetIncludesUnicode() throws {
        let limit = String(repeating: "😀", count: 262_144)
        XCTAssertEqual(try TerminalPaste.validate(limit), limit)
        XCTAssertThrowsError(try TerminalPaste.validate(limit + "a"))
    }

    @MainActor
    func testNativePasteCapturesOnceAndWaitsForReview() async {
        var clipboard = "first\r\nsecond\n"
        let surface = TerminalSurface(readClipboard: { clipboard })
        var requests = [String]()
        var input = [Data]()
        surface.onPaste = { requests.append($0) }
        surface.onInput = { input.append($0) }
        surface.view.paste(nil)
        clipboard = "other"
        XCTAssertEqual(requests, ["first\r\nsecond\n"])
        XCTAssertTrue(input.isEmpty)

        surface.pasteApproved(requests.first ?? "")
        XCTAssertEqual(input, [Data("first\rsecond\r".utf8)])
        surface.pasteApproved("\u{1b}[201~")
        surface.pasteApproved("")
        XCTAssertEqual(input.count, 1)
    }

    @MainActor
    func testKeyboardSnippetsCannotSubmitWithoutReview() async {
        let surface = TerminalSurface()
        var requests = [String]()
        var input = [Data]()
        surface.onPaste = { requests.append($0) }
        surface.onInput = { input.append($0) }
        surface.view.insertText("two\nlines")
        surface.view.insertText("\u{3}")
        surface.view.insertText("a\u{9b}b")
        XCTAssertEqual(requests, ["two\nlines", "\u{3}", "a\u{9b}b"])
        XCTAssertTrue(input.isEmpty)
        surface.view.insertText("a")
        surface.view.insertText("\n")
        XCTAssertEqual(input, [Data("a".utf8), Data([13])])
    }

    @MainActor
    func testKeyboardReplacementsAreAlsoReviewed() async throws {
        let surface = TerminalSurface()
        var requests = [String]()
        surface.onPaste = { requests.append($0) }
        surface.onInput = { _ in XCTFail("Unsafe replacement was sent") }
        let range = try XCTUnwrap(surface.view.selectedTextRange)
        surface.view.replace(range, withText: "first\r\nsecond")
        XCTAssertEqual(requests, ["first\r\nsecond"])
        XCTAssertTrue(surface.view.keyCommands?.contains { command in
            command.input == "v" && command.modifierFlags == .command &&
                command.action == #selector(UIResponderStandardEditActions.paste(_:))
        } == true)
    }

    @MainActor
    func testNegotiatedModesSurviveLocalClearAndAreSessionScoped() async {
        let one = TerminalSurface()
        let two = TerminalSurface()
        var input = [Data]()
        one.onInput = { input.append($0) }
        two.onInput = { input.append($0) }
        one.feed(Data("visible\u{1b}[?2004h\u{1b}[?1h".utf8))
        one.clear()
        XCTAssertTrue(input.isEmpty)
        XCTAssertEqual(one.view.visibleRowsText(0..<1), [""])
        one.sendArrow(.up)
        two.sendArrow(.up)
        one.pasteApproved("a\nb")
        two.pasteApproved("a\nb")
        XCTAssertEqual(input, [
            Data("\u{1b}OA".utf8), Data("\u{1b}[A".utf8),
            Data("\u{1b}[200~a\nb\u{1b}[201~".utf8), Data("a\rb".utf8)
        ])
    }

    @MainActor
    func testFindIsLocalLiteralAndSessionScoped() async throws {
        let surface = TerminalSurface()
        let other = TerminalSurface()
        surface.onInput = { _ in XCTFail("Local search emitted keyboard input.") }
        surface.onReply = { _ in XCTFail("Local search emitted a terminal reply.") }
        surface.feed(Data("first [ok]\r\nsecond [OK]\r\nnope".utf8))
        let first = try XCTUnwrap(surface.find("[ok]", previous: false))
        XCTAssertEqual(first.total, 2)
        let second = try XCTUnwrap(surface.find("[ok]", previous: false))
        XCTAssertNotEqual(first.index, second.index)
        XCTAssertEqual(surface.find("[ok]", previous: true)?.index, first.index)
        XCTAssertEqual(other.find("[ok]", previous: true)?.total, 0)
        XCTAssertNil(surface.find(String(repeating: "x", count: 257), previous: false))
        surface.endFind()
        XCTAssertFalse(surface.view.hasActiveSelection)
    }

    @MainActor
    func testStatusReplyCannotConsumeTouchKeyboardModifiers() async {
        let surface = TerminalSurface()
        var replies: [Data] = []
        var input: [Data] = []
        surface.onReply = { replies.append($0) }
        surface.onInput = { input.append($0) }
        surface.feed(Data("\u{1b}[5n".utf8))
        await drainMainQueue()
        XCTAssertEqual(replies, [Data("\u{1b}[0n".utf8)])
        XCTAssertTrue(input.isEmpty)
        surface.sendArrow(.up)
        XCTAssertEqual(input, [Data("\u{1b}[A".utf8)])
    }

    @MainActor
    func testClipboardAndHyperlinksStayLocal() async {
        let surface = TerminalSurface(readClipboard: {
            XCTFail("Remote output must not read the clipboard")
            return "private"
        })
        var input = [Data]()
        surface.onInput = { input.append($0) }
        surface.onPaste = { _ in XCTFail("Remote output requested a user paste") }
        let output = "\u{1b}]52;c;?\u{7}\u{1b}]52;c;YWJj\u{7}" +
                     "\u{1b}]8;;https://example.invalid\u{7}label\u{1b}]8;;\u{7}"
        for byte in output.utf8 { surface.feed(Data([byte])) }
        await drainMainQueue()
        XCTAssertNil(surface.clipboardRead(source: surface.view))
        XCTAssertTrue(surface.kittyClipboardCapabilities(source: surface.view).isEmpty)
        XCTAssertFalse(surface.view.enableOsc8Hyperlinks)
        XCTAssertFalse(surface.view.enableRectangularAreaChecksum)
        XCTAssertNil(surface.view.inputAccessoryView)
        XCTAssertTrue(input.isEmpty)
        XCTAssertEqual(surface.view.visibleRowsText(0..<1), ["label"])
    }

    @MainActor
    func testSplitViewReparentingKeepsOutputAndReportsFittedGrid() async throws {
        let surface = TerminalSurface()
        var sizes = [CGSize]()
        surface.onResize = { sizes.append(CGSize(width: $0, height: $1)) }
        let large = TerminalCanvas.Host(frame: CGRect(x: 0, y: 0, width: 800, height: 400))
        let small = TerminalCanvas.Host(frame: CGRect(x: 0, y: 0, width: 320, height: 160))
        large.mount(surface.view)
        large.layoutIfNeeded()
        surface.view.layoutIfNeeded()
        await drainMainQueue()
        let original = try XCTUnwrap(sizes.last)
        for byte in "café".utf8 { surface.feed(Data([byte])) }

        small.mount(surface.view)
        large.mount(nil)
        small.layoutIfNeeded()
        surface.view.layoutIfNeeded()
        await drainMainQueue()
        XCTAssertTrue(surface.view.superview === small)
        XCTAssertEqual(surface.view.frame.size, small.bounds.size)
        XCTAssertLessThan(CGFloat(surface.columns), original.width)
        XCTAssertLessThan(CGFloat(surface.rows), original.height)
        XCTAssertEqual(sizes.last, CGSize(width: surface.columns, height: surface.rows))
        XCTAssertTrue(surface.view.visibleRowsText(0..<surface.rows).contains("café"))
        small.mount(nil)
        XCTAssertNil(surface.view.superview)
    }

    @MainActor
    func testHistoryIsBoundedAndClearEmptiesIt() async throws {
        let surface = TerminalSurface()
        surface.feed(Data(("discarded\r\n" + String(repeating: "line\r\n", count: 2_100) + "last").utf8))
        let snapshot = try XCTUnwrap(surface.view.terminalContentSnapshot(region: .all))
        XCTAssertLessThanOrEqual(snapshot.rows.count, surface.rows + 2_000)
        XCTAssertEqual(snapshot.rows.last?.text, "last")
        XCTAssertFalse(snapshot.rows.contains { $0.text.contains("discarded") })
        surface.clear()
        XCTAssertFalse(surface.view.canScroll)
        XCTAssertTrue(surface.view.visibleRowsText(0..<surface.rows).allSatisfy(\.isEmpty))
    }

    @MainActor
    private func drainMainQueue() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
    }
}
