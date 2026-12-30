import SwiftUI

struct StatusDot: View {
    let owner: Session
    var body: some View {
        let color = owner.phase == .active ? Palette.active : owner.phase.isStopped ? Palette.muted : .orange
        Circle().fill(color).frame(width: 8, height: 8)
            .accessibilityLabel(owner.phase.title)
    }
}

struct TabStrip: View {
    let workspace: Workspace
    var body: some View {
        ScrollViewReader { scroll in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(workspace.sessions) { owner in
                        let selected = workspace.focused == owner.id
                        HStack(spacing: 0) {
                            Button { workspace.focus(owner, keyboard: true) } label: {
                                HStack(spacing: 9) {
                                    StatusDot(owner: owner)
                                    Text(verbatim: owner.title)
                                        .font(.subheadline.weight(selected ? .semibold : .medium))
                                        .foregroundStyle(selected ? .white : Palette.muted)
                                        .lineLimit(1).truncationMode(.middle).frame(maxWidth: 180)
                                    if owner.hasUnread && !selected {
                                        Circle().fill(Palette.accent).frame(width: 6, height: 6)
                                    }
                                }
                                .padding(.leading, 14).frame(height: 44).contentShape(Rectangle())
                            }
                            .accessibilityIdentifier("tab.\(owner.number)")
                            .accessibilityAddTraits(selected ? [.isSelected] : [])
                            .contextMenu {
                                if !selected {
                                    Button("Show alongside", systemImage: "rectangle.split.2x1") {
                                        workspace.showAlongside(owner)
                                    }
                                }
                                Button("Open another session", systemImage: "plus") {
                                    workspace.newSession(EditorRequest(owner.connection))
                                }
                                Button(owner.persistent ? "Detach" : "Close tab", systemImage: "xmark") {
                                    workspace.requestClose(owner)
                                }
                            }
                            Button { workspace.requestClose(owner) } label: {
                                Image(systemName: "xmark").font(.footnote.weight(.medium))
                                    .foregroundStyle(Palette.muted).frame(width: 44, height: 44).contentShape(Rectangle())
                            }.accessibilityLabel("Close \(owner.title)").accessibilityIdentifier("close.\(owner.number)")
                        }
                        .buttonStyle(.plain)
                        .background(selected ? Palette.selection : Palette.raised.opacity(0.5),
                                    in: RoundedRectangle(cornerRadius: 11))
                        .id(owner.id)
                    }
                }.padding(.horizontal, 12).padding(.vertical, 8)
            }
            .frame(height: 60)
            .onChange(of: workspace.focused) { if let id = workspace.focused { scroll.scrollTo(id) } }
        }
    }
}
