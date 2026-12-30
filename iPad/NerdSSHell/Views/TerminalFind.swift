import SwiftUI

/// Search only the selected emulator's local scrollback. No query enters the PTY.
struct TerminalFind: View {
    let workspace: Workspace
    let owner: Session
    @State private var query = ""
    @State private var summary = ""
    @FocusState private var editing: Bool

    var body: some View {
        HStack(spacing: 2) {
            TextField("Find in terminal", text: $query)
                .focused($editing).privateTextInput().submitLabel(.search)
                .accessibilityIdentifier("find.query")
                .onSubmit { move() }
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .background(Palette.raised, in: RoundedRectangle(cornerRadius: 10))
            if !summary.isEmpty {
                Text(verbatim: summary).font(.caption.monospacedDigit())
                    .padding(.horizontal, 4).foregroundStyle(Palette.muted)
                    .accessibilityIdentifier("find.result")
            }
            ToolButton(title: "Previous match", system: "chevron.up") { move(previous: true) }
                .keyboardShortcut("g", modifiers: [.command, .shift]).disabled(query.isEmpty)
            ToolButton(title: "Next match", system: "chevron.down") { move() }
                .keyboardShortcut("g").disabled(query.isEmpty)
            ToolButton(title: "Close find", system: "xmark") { workspace.endFind() }
                .keyboardShortcut(.cancelAction)
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background(Palette.sidebar.ignoresSafeArea(edges: .bottom))
        .onAppear { editing = true }
        .onChange(of: query) {
            owner.surface.endFind()
            summary = ""
        }
        .task(id: query) {
            guard !query.isEmpty else { return }
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
            guard !Task.isCancelled, summary.isEmpty else { return }
            move()
        }
    }

    private func move(previous: Bool = false) {
        guard workspace.findTarget === owner, workspace.active === owner else { return }
        guard !query.isEmpty else { return }
        guard let result = owner.surface.find(query, previous: previous) else {
            summary = "Too long"
            return
        }
        summary = result.total == 0 ? "0" : (result.total >= 1_000 ? "1,000+" : "\(result.index)/\(result.total)")
    }
}
