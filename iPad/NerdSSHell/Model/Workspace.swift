import Foundation
import Observation
import SwiftUI

struct EditorRequest: Identifiable {
    let id = UUID()
    let connection: Connection?
    let reattach: TmuxSession?
    let split: Bool
    let edit: Bool

    init(_ connection: Connection? = nil, reattach: TmuxSession? = nil, split: Bool = false, edit: Bool = false) {
        self.connection = connection
        self.reattach = reattach
        self.split = split
        self.edit = edit
    }
}

enum WorkspaceSheet: Identifiable {
    case editor(EditorRequest), preferences, notes, files(Session), connections
    #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
    case offer
    #endif
    var id: String {
        switch self {
        case .editor(let request): request.id.uuidString
        #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
        case .offer: "offer"
        #endif
        case .preferences: "preferences"
        case .notes: "notes"
        case .files(let owner): owner.id.uuidString
        case .connections: "connections"
        }
    }
}

struct PasteReview: Identifiable {
    let id = UUID()
    let owner: Session
    let text: String
}

@Observable @MainActor
final class Workspace {
    static let limit = 12
    let library: SecureLibrary
    private(set) var sessions = [Session]()
    private(set) var focused: UUID?
    private(set) var first: UUID?
    private(set) var second: UUID?
    private var serial = 0
    #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
    let store: StoreAccess
    init(library: SecureLibrary? = nil, store: StoreAccess? = nil) {
        self.library = library ?? SecureLibrary()
        self.store = store ?? StoreAccess()
    }
    var unlocked: Bool { store.unlocked }
    #else
    init(library: SecureLibrary? = nil) { self.library = library ?? SecureLibrary() }
    var unlocked: Bool { true }
    #endif
    private func canLaunch(split: Bool) -> Bool {
        // The shared library counts pending sign-ins as well as live sessions
        // across windows. An offline tab cannot authorize a new split.
        unlocked || (!split && !library.hasActiveConnections)
    }

    private struct AccessRequired: LocalizedError {
        var errorDescription: String? {
            "Free access includes one SSH session across all windows. Multiple sessions and split panes require Pro."
        }
    }

    @discardableResult
    private func allowPro() -> Bool {
        #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
        if !unlocked {
            present(.offer)
            return false
        }
        #endif
        return true
    }
    var sidebarVisible = true
    var scratchpad = ""
    var sheet: WorkspaceSheet?
    private(set) var findTarget: Session?
    var closeRequest: Session?
    var paste: PasteReview?
    var notification: String?
    var splitPosition = 0.5
    var typeSize: CGFloat = 14 {
        didSet { sessions.forEach { $0.surface.setFontSize(typeSize) } }
    }

    // Only final workspace disposal cancels a live PTY. Sheet transitions,
    // tab switches and ordinary backgrounding must leave it alone.
    isolated deinit {
        for session in sessions { session.stop("Window closed.") }
    }

    var active: Session? { session(focused) }
    var primary: Session? { session(first) }
    var secondary: Session? { session(second) }
    var split: Bool { secondary != nil }
    var hasSpace: Bool { sessions.count < Self.limit }
    private func session(_ id: UUID?) -> Session? { sessions.first { $0.id == id } }
    func owns(_ owner: Session) -> Bool { session(owner.id) === owner }

    func beginFind(_ owner: Session) {
        guard owns(owner), owner.hadTerminal, sheet == nil, paste == nil, closeRequest == nil else { return }
        focus(owner)
        owner.surface.blur()
        owner.clearModifiers()
        findTarget = owner
    }

    func endFind() {
        guard let owner = findTarget else { return }
        owner.surface.endFind()
        findTarget = nil
    }

    func present(_ item: WorkspaceSheet) {
        endFind()
        switch item {
        case .files: guard allowPro() else { return }
        case .notes: guard !scratchpad.isEmpty || allowPro() else { return }
        default: break
        }
        active?.surface.blur()
        active?.clearModifiers()
        sheet = item
    }

    func newSession(_ request: EditorRequest = EditorRequest()) {
        guard request.edit || canLaunch(split: request.split) || allowPro() else { return }
        guard hasSpace || request.edit else { notification = "Close a tab before opening another."; return }
        present(.editor(request))
    }

    @discardableResult
    func launch(_ connection: Connection, password: String, save: Bool,
                split: Bool, reattach: TmuxSession? = nil) throws -> Session {
        // Another window may have connected or a trial may have expired
        // while this editor was open. Check before reading a key or saving.
        guard hasSpace else { throw ConnectionError.capacity }
        guard canLaunch(split: split) else { throw AccessRequired() }
        guard reattach == nil || connection.mode == .persistent else { throw ConnectionError.changed }
        let credential: SSHCredential
        if let id = connection.keyID { credential = try library.credential(for: id) }
        else {
            guard !password.isEmpty, password.utf8.count <= 4096 else { throw ConnectionError.invalidSecret }
            credential = .password(password)
        }
        if save { try library.save(connection) }
        serial += 1
        let owner = Session(connection, number: serial, library: library, reattach: reattach)
        owner.surface.setFontSize(typeSize)
        let previous = active
        sessions.append(owner)
        if !unlocked {
            // Any prior panes are offline. Keep their tabs and scrollback.
            first = owner.id
            second = nil
        } else if split, let previous {
            first = previous.id
            second = owner.id
        }
        focus(owner)
        owner.start(credential: credential, workspace: self)
        return owner
    }

    func focus(_ owner: Session, keyboard: Bool = false) {
        guard owns(owner) else { return }
        if focused != owner.id || keyboard { endFind() }
        if focused != owner.id {
            active?.clearModifiers()
            active?.surface.blur()
            if first != owner.id && second != owner.id {
                if let second, focused == second { self.second = owner.id }
                else { first = owner.id }
            }
            focused = owner.id
        }
        owner.hasUnread = false
        if keyboard, owner.isLive {
            Task { @MainActor [weak self, weak owner] in
                await Task.yield()
                guard let self, let owner, self.active === owner, self.sheet == nil else { return }
                owner.surface.focus()
            }
        }
    }

    func cycle(_ delta: Int) {
        guard let index = sessions.firstIndex(where: { $0.id == focused }) else { return }
        focus(sessions[(index + sessions.count + delta) % sessions.count], keyboard: true)
    }

    func toggleSplit() {
        guard let owner = active else { return }
        if split {
            first = owner.id
            second = nil
        } else if !allowPro() { return }
        else if let other = sessions.first(where: { $0 !== owner }) {
            first = owner.id
            second = other.id
            splitPosition = 0.5
        } else {
            newSession(EditorRequest(split: true))
        }
    }

    func showAlongside(_ other: Session) {
        guard owns(other), let active, active !== other, allowPro() else { return }
        first = active.id
        second = other.id
        splitPosition = 0.5
    }

    func requestClose(_ owner: Session) {
        guard owns(owner) else { return }
        if findTarget === owner { endFind() }
        if owner.needsConfirmation {
            owner.surface.blur()
            closeRequest = owner
        } else { remove(owner) }
    }

    func confirmClose(_ owner: Session) {
        guard closeRequest === owner else { return }
        closeRequest = nil
        remove(owner)
    }

    private func remove(_ owner: Session) {
        guard owns(owner) else { return }
        owner.stop("Closed.")
        if paste?.owner === owner { paste = nil }
        sessions.removeAll { $0 === owner }
        if first == owner.id { first = second; second = nil }
        else if second == owner.id { second = nil }
        if first == nil { first = sessions.last?.id }
        if focused == owner.id { focused = first }
        active?.hasUnread = false
    }

    func reviewPaste(_ text: String, into owner: Session, alwaysReview: Bool = false) {
        guard owner === active, owner.isLive, paste == nil, findTarget == nil else { return }
        do {
            let content = try TerminalPaste.validate(text)
            guard !content.isEmpty else { return }
            owner.clearModifiers()
            if alwaysReview || TerminalPaste.requiresReview(content) {
                owner.surface.blur()
                paste = PasteReview(owner: owner, text: content)
            } else {
                owner.surface.pasteApproved(content)
            }
        } catch { owner.notice = error.localizedDescription }
    }

    func acceptPaste(_ review: PasteReview) {
        guard paste?.id == review.id else { return }
        paste = nil
        guard active === review.owner, review.owner.isLive, owns(review.owner) else {
            notification = "The destination changed. Nothing was pasted."
            return
        }
        review.owner.clearModifiers()
        review.owner.surface.pasteApproved(review.text)
    }
}
