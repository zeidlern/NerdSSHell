import SwiftUI

/// Scene focus keeps a keyboard action in its originating window. Commands
/// disappear while a connection editor, alert or review owns the keyboard.
struct TerminalCommands: Commands {
    @FocusedValue(Workspace.self) private var workspace
    private var available: Workspace? {
        guard let workspace, workspace.sheet == nil, workspace.paste == nil,
              workspace.closeRequest == nil, workspace.notification == nil else { return nil }
        return workspace
    }

    var body: some Commands {
        CommandMenu("Terminal") {
            Button("Close tab") {
                if let available, let owner = available.active { available.requestClose(owner) }
            }.keyboardShortcut("w").disabled(available?.active == nil)
            Divider()
            Button("Find in terminal") {
                if let available, let owner = available.active { available.beginFind(owner) }
            }.keyboardShortcut("f").disabled(available?.active?.hadTerminal != true)
            Button("Previous tab") { available?.cycle(-1) }.keyboardShortcut("[")
            Button("Next tab") { available?.cycle(1) }.keyboardShortcut("]")
            Divider()
            Button("Larger type") {
                if let available { available.typeSize = min(26, available.typeSize + 1) }
            }.keyboardShortcut("=")
            Button("Smaller type") {
                if let available { available.typeSize = max(10, available.typeSize - 1) }
            }.keyboardShortcut("-")
            Divider()
            ForEach(0..<min(9, available?.sessions.count ?? 0), id: \.self) { index in
                Button("Tab \(index + 1)") {
                    guard let available, available.sessions.indices.contains(index) else { return }
                    available.focus(available.sessions[index], keyboard: true)
                }.keyboardShortcut(KeyEquivalent(Character(String(index + 1))))
            }
        }
    }
}
