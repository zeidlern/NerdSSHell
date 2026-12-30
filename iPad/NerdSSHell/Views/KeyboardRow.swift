import SwiftUI

struct KeyboardRow: View {
    let owner: Session
    let workspace: Workspace
    let compact: Bool

    var body: some View {
        // Leave Esc, Tab, Ctrl and Alt visible before the horizontal scroll
        // in narrow windows, while preserving the two fixed touch controls.
        HStack(spacing: compact ? 6 : 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: compact ? 4 : 6) {
                    key("Esc") { owner.send(Data([27])) }
                    key("Tab") { owner.send(Data([9])) }
                    key("Ctrl", down: owner.control) { owner.control.toggle(); owner.surface.focus() }
                    key("Alt", down: owner.alt) { owner.alt.toggle(); owner.surface.focus() }
                    Divider().frame(height: 26)
                    arrow("Left", "arrow.left", .left)
                    arrow("Up", "arrow.up", .up)
                    arrow("Down", "arrow.down", .down)
                    arrow("Right", "arrow.right", .right)
                    Divider().frame(height: 26)
                    key("⌃C", help: "Interrupt") { owner.clearModifiers(); owner.send(Data([3])) }
                    key("⌃R", help: "Search history") { owner.clearModifiers(); owner.send(Data([18])) }
                    key("Home") { owner.surface.sendArrow(.home) }
                    key("End") { owner.surface.sendArrow(.end) }
                    ForEach(["/", "-", "_", "|", "~"], id: \.self) { symbol in
                        key(symbol) { owner.send(Data(symbol.utf8)) }
                    }
                }
            }
            PasteButton(payloadType: String.self) { values in
                if let value = values.first { workspace.reviewPaste(value, into: owner) }
            }
            .labelStyle(.iconOnly).buttonBorderShape(.roundedRectangle(radius: 10)).tint(Palette.selection)
            .frame(width: 44, height: 44)
            ToolButton(title: "Toggle keyboard", system: "keyboard") {
                if owner.surface.view.isFirstResponder { owner.surface.blur() } else { owner.surface.focus() }
            }
        }
        .padding(.horizontal, compact ? 6 : 10).padding(.vertical, 6)
        .background(Palette.sidebar.ignoresSafeArea(edges: .bottom))
    }

    private func key(_ title: String, down: Bool = false, help: String? = nil,
                     action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.system(.subheadline, design: .monospaced).weight(.medium))
                .padding(.horizontal, compact ? 6 : 9).frame(minWidth: compact ? 44 : 46, minHeight: 44)
                .background(down ? Palette.accent : Palette.raised, in: RoundedRectangle(cornerRadius: 10))
                .foregroundStyle(down ? Palette.background : .white)
        }
        .buttonStyle(.plain).accessibilityLabel(help ?? title).accessibilityValue(down ? "Selected" : "")
    }

    private func arrow(_ name: String, _ system: String, _ arrow: TerminalArrow) -> some View {
        Button { owner.surface.sendArrow(arrow) } label: {
            Image(systemName: system).font(.body.weight(.medium))
                .frame(width: 46, height: 44).background(Palette.raised, in: RoundedRectangle(cornerRadius: 10))
        }.buttonStyle(.plain).accessibilityLabel(name)
    }
}
