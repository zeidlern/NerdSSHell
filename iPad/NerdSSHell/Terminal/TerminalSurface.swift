import SwiftTerm
import UIKit

enum TerminalArrow {
    case left, right, up, down, home, end
}

/// One emulator per session. Tab switches and split layout changes only
/// reparent the view, so they preserve scrollback and terminal modes.
@MainActor
final class TerminalSurface: TerminalViewDelegate {
    var onInput: (Data) -> Void = { _ in }
    var onReply: (Data) -> Void = { _ in }
    var onResize: (Int, Int) -> Void = { _, _ in }
    var onPaste: (String) -> Void = { _ in }
    var onFocus: () -> Void = {}

    private let emulator: SessionTerminalView
    var view: TerminalView { emulator }
    var columns: Int { emulator.terminalDimensions.cols }
    var rows: Int { emulator.terminalDimensions.rows }
    private var resizePending = false
    private var lastSize: TerminalDimensions?

    private let readClipboard: @MainActor () -> String?

    init(readClipboard: @escaping @MainActor () -> String? = { UIPasteboard.general.string }) {
        self.readClipboard = readClipboard
        // SwiftTerm's paleColors is the same Tango palette as desktop Classic.
        let options = TerminalOptions(
            cols: 80, rows: 24, cursorStyle: .steadyBlock, scrollback: 2_000,
            enableSixelReported: false,
            kittyGraphics: .init(storageLimitBytesPerScreen: 0),
            inlineImages: .init(maximumPixelDimension: 0, maximumDecodedBytes: 0),
            ansi256PaletteStrategy: .xterm,
            maximumOscBytes: 64 * 1024,
            kittyClipboardPolicy: [],
            enableOsc8Hyperlinks: false,
            enableRectangularAreaChecksum: false
        )
        emulator = SessionTerminalView(
            frame: .zero, font: .monospacedSystemFont(ofSize: 14, weight: .regular), options: options
        )
        emulator.terminalDelegate = self
        emulator.surface = self
        emulator.inputAccessoryView = nil
        emulator.keyboardAppearance = .dark
        emulator.contentInsetAdjustmentBehavior = .never
        emulator.copyOnSelect = .off
        emulator.semanticPromptClickBehavior = .disabled
        emulator.linkReporting = .none
        emulator.bellStyle = .none
        emulator.installColors(SwiftTerm.Color.paleColors)
        emulator.collapseBrightColorsToBase = false
        emulator.nativeBackgroundColor = .black
        emulator.nativeForegroundColor = UIColor(white: 245 / 255, alpha: 1)
        emulator.caretColor = UIColor(red: 0, green: 170 / 255, blue: 240 / 255, alpha: 1)
        emulator.caretTextColor = .black
        emulator.selectionHandleColor = emulator.caretColor
        emulator.selectedTextBackgroundColor = UIColor(red: 0, green: 65 / 255, blue: 91 / 255, alpha: 1)
        emulator.selectedTextForegroundColor = .white
    }

    deinit {
        // The default Core Graphics renderer has no pending Metal frames.
        Task { @MainActor [emulator] in emulator.updateUiClosed() }
    }

    func feed(_ bytes: Data) {
        guard !bytes.isEmpty else { return }
        emulator.feed(byteArray: Array(bytes)[...])
    }

    func focus() {
        guard emulator.window != nil, !emulator.isFirstResponder else { return }
        _ = emulator.becomeFirstResponder()
    }

    func blur() {
        if emulator.isFirstResponder { _ = emulator.resignFirstResponder() }
    }

    fileprivate func requestPaste() {
        if let text = readClipboard() { onPaste(text) }
    }

    func pasteApproved(_ text: String) {
        guard let state = emulator.terminalInputStateSnapshot(),
              let payload = try? TerminalPaste.encode(text, bracketed: state.bracketedPasteMode),
              !payload.isEmpty else { return }
        emulator.clearSelection()
        emulator.scroll(toPosition: 1)
        onInput(payload)
    }

    func sendArrow(_ direction: TerminalArrow) {
        // SwiftTerm selects CSI or SS3 from the application's cursor mode.
        switch direction {
        case .left: emulator.sendKeyLeft()
        case .right: emulator.sendKeyRight()
        case .up: emulator.sendKeyUp()
        case .down: emulator.sendKeyDown()
        case .home: emulator.sendKeyHome()
        case .end: emulator.sendKeyEnd()
        }
    }

    func setFontSize(_ size: CGFloat) {
        guard size.isFinite else { return }
        let points = min(max(size, 9), 32)
        guard emulator.font.pointSize != points else { return }
        emulator.font = .monospacedSystemFont(ofSize: points, weight: .regular)
    }

    func clear() {
        emulator.clearSelection()
        emulator.clearScrollback()
        // Erase display and home the local cursor without running a command
        // or resetting negotiated modes such as bracketed paste.
        emulator.feed(text: "\u{1b}[2J\u{1b}[H")
    }

    func find(_ query: String, previous: Bool) -> (index: Int, total: Int)? {
        guard !query.isEmpty, query.utf8.count <= 256 else { return nil }
        let options = SearchOptions(caseSensitive: false, regex: false)
        let found = previous ? emulator.findPrevious(query, options: options)
                             : emulator.findNext(query, options: options)
        if !found { emulator.clearSearch(); return (0, 0) }
        return emulator.searchMatchSummary(query, options: options, limit: 1_000)
    }

    func endFind() { emulator.clearSearch() }

    func copySelection() {
        if emulator.hasActiveSelection { emulator.copy(nil) }
    }

    func send(source: TerminalView, data: ArraySlice<UInt8>) {
        guard source === emulator, !data.isEmpty else { return }
        // SwiftTerm's non-overridable UITextInput.replace can emit a whole
        // replacement directly. Keep terminal key codes and VT replies intact.
        if let text = TerminalPaste.replacementForReview(data) {
            onPaste(text)
            return
        }
        onInput(Data(data))
    }

    func sizeChanged(source: TerminalView, newCols: Int, newRows: Int) {
        // Layout can report provisional zero counts or several sizes per pass.
        // Publish the final, clamped grid outside SwiftUI's view update.
        guard source === emulator, !resizePending else { return }
        resizePending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.resizePending = false
            let size = self.emulator.terminalDimensions
            guard size != self.lastSize else { return }
            self.lastSize = size
            self.onResize(size.cols, size.rows)
        }
    }

    // All host actions requested by remote output are untrusted.
    func clipboardCopy(source: TerminalView, content: Data) {}
    func clipboardRead(source: TerminalView) -> Data? { nil }
    func kittyClipboardCapabilities(source: TerminalView) -> KittyClipboardCapabilities { [] }
    func requestOpenLink(source: TerminalView, request: TerminalLinkRequest) {}
    func setTerminalTitle(source: TerminalView, title: String) {}
    func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    func notification(source: TerminalView, title: String, body: String) {}
    func iTermContent(source: TerminalView, content: ArraySlice<UInt8>) {}
    func scrolled(source: TerminalView, position: Double) {}
    func rangeChanged(source: TerminalView, startY: Int, endY: Int) {}
}

private final class SessionTerminalView: TerminalView {
    weak var surface: TerminalSurface?

    // Terminal protocol responses are separate from touches and typed text.
    // Never intercept a VT status reply with the one-shot Ctrl/Alt keys.
    nonisolated override func send(source: Terminal, data: ArraySlice<UInt8>) {
        guard !data.isEmpty else { return }
        let bytes = Data(data)
        if Thread.isMainThread {
            MainActor.assumeIsolated { surface?.onReply(bytes) }
        } else {
            DispatchQueue.main.async { [weak self] in self?.surface?.onReply(bytes) }
        }
    }

    nonisolated override func isProcessTrusted(source: Terminal) -> Bool { false }

    override func becomeFirstResponder() -> Bool {
        let wasFocused = isFirstResponder
        let focused = super.becomeFirstResponder()
        if focused && !wasFocused { surface?.onFocus() }
        return focused
    }

    // Keep Command-V on the native paste path even when an application
    // requests Kitty's enhanced keyboard reporting.
    override var keyCommands: [UIKeyCommand]? {
        let paste = UIKeyCommand(input: "v", modifierFlags: .command, action: #selector(paste(_:)))
        paste.wantsPriorityOverSystemBehavior = true
        return [paste] + (super.keyCommands ?? [])
    }

    override func paste(_ sender: Any?) {
        // The superclass sends immediately and can retry rejected content
        // with relaxed checks. The owner must first review the captured text.
        surface?.requestPaste()
    }

    override func insertText(_ text: String) {
        // Some keyboards inject clipboard snippets directly via UIKeyInput.
        // Preserve Return, Tab and marked-text composition on the normal path.
        if text != "\n" && text != "\r" && text != "\t",
           TerminalPaste.requiresReview(text) {
            surface?.onPaste(text)
            return
        }
        super.insertText(text)
    }
}
