import SwiftUI

enum PaneAxis: Equatable {
    case single, horizontal, vertical

    static func resolve(_ size: CGSize, split: Bool) -> PaneAxis {
        guard split else { return .single }
        if size.width >= 720, size.width >= size.height * 0.9 { return .horizontal }
        if size.height >= 520 { return .vertical }
        return .single
    }
}

struct PaneLayout: View {
    let workspace: Workspace
    @State private var origin: Double?

    var body: some View {
        GeometryReader { area in
            let direction = PaneAxis.resolve(area.size, split: workspace.split)
            if let left = workspace.primary, let right = workspace.secondary, direction != .single {
                let sideBySide = direction == .horizontal
                let layout = sideBySide ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
                let span = (sideBySide ? area.size.width : area.size.height) - 18
                let minFraction = min(0.5, (sideBySide ? 300 : 200) / max(1, span))
                let fraction = max(minFraction, min(1 - minFraction, workspace.splitPosition))
                layout {
                    TerminalPane(workspace: workspace, owner: left)
                        .frame(width: sideBySide ? span * fraction : nil, height: sideBySide ? nil : span * fraction)
                    ZStack {
                        Color.clear
                        Capsule().fill(Palette.muted.opacity(0.52))
                            .frame(width: sideBySide ? 4 : 42, height: sideBySide ? 42 : 4)
                    }
                    .frame(width: sideBySide ? 18 : nil, height: sideBySide ? nil : 18)
                    .contentShape(Rectangle().inset(by: -8))
                    .gesture(DragGesture(minimumDistance: 3, coordinateSpace: .global).onChanged { value in
                        if origin == nil { origin = fraction }
                        let delta = sideBySide ? value.translation.width : value.translation.height
                        workspace.splitPosition = min(1 - minFraction, max(minFraction, (origin ?? 0.5) + delta / span))
                    }.onEnded { _ in origin = nil })
                    .accessibilityElement().accessibilityLabel("Resize panes")
                    .accessibilityAdjustableAction { change in
                        workspace.splitPosition = min(1 - minFraction, max(minFraction, fraction + (change == .increment ? 0.05 : -0.05)))
                    }
                    TerminalPane(workspace: workspace, owner: right)
                }
            } else if let active = workspace.active {
                TerminalPane(workspace: workspace, owner: active)
            }
        }
        .padding(.horizontal, 10).padding(.bottom, 8)
    }
}

private struct TerminalPane: View {
    let workspace: Workspace
    let owner: Session
    private var selected: Bool { workspace.active === owner }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button { workspace.focus(owner, keyboard: owner.isLive) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: owner.persistent ? "square.stack.3d.up" : "terminal")
                            .foregroundStyle(selected ? Palette.accent : Palette.muted)
                            .accessibilityLabel(owner.connection.mode.rawValue)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(verbatim: owner.title).font(.subheadline.weight(.semibold))
                                .lineLimit(1).truncationMode(.middle)
                            Text(verbatim: owner.connection.destination)
                                .font(.system(.caption, design: .monospaced)).foregroundStyle(Palette.muted)
                                .lineLimit(1).truncationMode(.middle)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle()).frame(minHeight: 52)
                }.buttonStyle(.plain)
                if owner.phase == .active {
                    Label(owner.persistent ? "tmux" : "SSH", systemImage: "lock.fill")
                        .font(.caption2.weight(.semibold)).foregroundStyle(Palette.active)
                }
                Menu {
                    if owner.hadTerminal {
                        Button("Find in terminal", systemImage: "magnifyingglass") { workspace.beginFind(owner) }
                    }
                    if owner.isLive {
                        Button("Files", systemImage: "folder") {
                            workspace.focus(owner)
                            workspace.present(.files(owner))
                        }
                        Button("Copy selection", systemImage: "doc.on.doc") { owner.surface.copySelection() }
                        Button("Clear display", systemImage: "eraser") { owner.surface.clear() }
                    }
                    Button("New session here", systemImage: "plus.rectangle") {
                        workspace.newSession(EditorRequest(owner.connection, split: true))
                    }
                    Button(owner.persistent ? "Detach" : "Close tab", systemImage: "xmark") {
                        workspace.requestClose(owner)
                    }
                } label: {
                    Image(systemName: "ellipsis.circle").frame(width: 44, height: 44)
                }.accessibilityLabel("Terminal options")
            }
            .padding(.leading, 12).background(selected ? Palette.raised : Palette.sidebar)
            if owner.hadTerminal {
                if let notice = owner.notice {
                    HStack {
                        Text(notice).font(.footnote).foregroundStyle(.orange)
                        Spacer()
                        Button { owner.notice = nil } label: { Image(systemName: "xmark.circle") }
                            .accessibilityLabel("Dismiss input notice")
                    }.padding(10).background(Palette.sidebar)
                }
                TerminalCanvas(surface: owner.surface)
                    .id(owner.id)
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .background(Color.black).clipped()
                    .accessibilityIdentifier("terminal.\(owner.number)")
                    .simultaneousGesture(TapGesture().onEnded {
                        workspace.focus(owner, keyboard: owner.isLive)
                    })
                if case .stopped(let message) = owner.phase {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(message).font(.footnote).foregroundStyle(Palette.muted)
                        reconnect
                    }.padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Palette.sidebar)
                }
            } else {
                GeometryReader { area in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 16) { status }
                            .frame(maxWidth: 500, alignment: .leading).padding(20)
                            .frame(maxWidth: .infinity, minHeight: area.size.height)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.sidebar.opacity(0.65), in: RoundedRectangle(cornerRadius: 14))
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14)
            .strokeBorder(selected ? Palette.accent.opacity(0.7) : Palette.line, lineWidth: 1)
            .allowsHitTesting(false))
    }

    @ViewBuilder private var status: some View {
        switch owner.phase {
        case .connecting, .discovering, .opening:
            HStack(spacing: 14) { ProgressView(); Text(owner.phase.title).font(.headline) }
            Text(owner.connection.destination).font(.subheadline.monospaced()).foregroundStyle(Palette.muted)
            Button("Cancel") { workspace.requestClose(owner) }
        case .verify(let fingerprint):
            Label("Verify host key", systemImage: "checkmark.shield").font(.title2.bold())
            Text(verbatim: owner.connection.endpoint.id).font(.body.monospaced()).foregroundStyle(Palette.accent)
            Text("Compare this SHA256 fingerprint with a trusted source before signing in.").foregroundStyle(Palette.muted)
            FingerprintText(fingerprint: fingerprint)
            Button("Trust and connect") { owner.approve(fingerprint) }.buttonStyle(PrimaryButton())
                .accessibilityIdentifier("trust.approve")
            Button("Cancel") { workspace.requestClose(owner) }.frame(minHeight: 44)
        case .changed(let expected, let received):
            Label("Host key changed", systemImage: "exclamationmark.shield").font(.title2.bold()).foregroundStyle(.orange)
            Text("Connection blocked. Verify the change with the server administrator.").foregroundStyle(Palette.muted)
            Text("Saved fingerprint").font(.caption)
            FingerprintText(fingerprint: expected)
            Text("Received fingerprint").font(.caption)
            FingerprintText(fingerprint: received)
            Button("Close tab") { workspace.requestClose(owner) }.buttonStyle(.bordered)
        case .choose(let options):
            Label("Persistent sessions", systemImage: "square.stack.3d.up").font(.title2.bold())
            Text("Attach to work on \(owner.connection.endpoint.host). Closing this tab leaves tmux running.")
                .foregroundStyle(Palette.muted)
            ForEach(options) { item in
                Button { owner.select(item) } label: {
                    HStack {
                        Image(systemName: "terminal").foregroundStyle(Palette.accent)
                        Text(verbatim: item.name).lineLimit(2).font(.headline)
                        Spacer()
                        Text("Attach").font(.subheadline).foregroundStyle(Palette.accent)
                    }
                    .padding(14).background(Palette.raised, in: RoundedRectangle(cornerRadius: 12))
                }.buttonStyle(.plain).accessibilityIdentifier("attach.\(item.name)")
            }
            Button("Create new session", systemImage: "plus") { owner.select(nil) }
                .buttonStyle(PrimaryButton()).accessibilityIdentifier("tmux.create")
        case .stopped(let message):
            Label("Session offline", systemImage: "network.slash").font(.title2.bold())
            Text(message).foregroundStyle(Palette.muted)
            reconnect
        case .active:
            ProgressView()
        }
    }

    private var reconnect: some View {
        Button(owner.remote == nil ? "Open new connection" : "Reattach in new tab") {
            workspace.newSession(EditorRequest(owner.connection, reattach: owner.remote))
        }.frame(minHeight: 44)
    }
}
