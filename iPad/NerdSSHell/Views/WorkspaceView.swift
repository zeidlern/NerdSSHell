import SwiftUI

struct WorkspaceView: View {
    @State private var model: Workspace
    @Environment(\.scenePhase) private var phase
    #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
    // All windows must see the same transaction history and expiration.
    private static let sharedStore = StoreAccess()
    init(library: SecureLibrary) {
        _model = State(initialValue: Workspace(library: library, store: Self.sharedStore))
    }
    #else
    init(library: SecureLibrary) {
        _model = State(initialValue: Workspace(library: library))
    }
    #endif

    #if DEBUG && !NERD_STORE_PREVIEW && !NERD_APP_STORE && targetEnvironment(simulator)
    fileprivate var onToolbarFrame: (@MainActor (String, CGRect) -> Void)?
    init(workspace: Workspace, onToolbarFrame: @escaping @MainActor (String, CGRect) -> Void = { _, _ in }) {
        _model = State(initialValue: workspace)
        self.onToolbarFrame = onToolbarFrame
    }
    #endif

    var body: some View {
        @Bindable var workspace = model
        GeometryReader { area in
            let wide = area.size.width >= 880
            let showSidebar = wide && model.sidebarVisible
            VStack(spacing: 0) {
                toolbar(wide: wide, sidebar: showSidebar, width: area.size.width)
                Divider()
                HStack(spacing: 0) {
                    if showSidebar {
                        ConnectionsPanel(workspace: model)
                            .frame(width: min(300, max(242, area.size.width * 0.225)))
                        Divider()
                    }
                    if model.sessions.isEmpty {
                        WelcomeView(workspace: model, showsConnections: !showSidebar)
                    } else {
                        VStack(spacing: 0) {
                            TabStrip(workspace: model)
                            PaneLayout(workspace: model)
                                .layoutPriority(1)
                            if let target = model.findTarget {
                                TerminalFind(workspace: model, owner: target).id(target.id)
                            } else if let active = model.active, active.phase == .active {
                                KeyboardRow(owner: active, workspace: model, compact: area.size.width < 380)
                            }
                        }.frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
            .background(Palette.background.ignoresSafeArea())
        }
        .focusedSceneValue(model)
        #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
        .task(id: phase) { if phase == .active { await model.store.start() } }
        #endif
        .sheet(item: $workspace.sheet) { item in
            sheet(item).modifier(PrivacyCover())
        }
        .sheet(item: $workspace.paste) { request in
            ReviewPaste(workspace: model, request: request).modifier(PrivacyCover())
        }
        .alert("Close Standard SSH?",
               isPresented: Binding(get: { model.closeRequest != nil }, set: { if !$0 { model.closeRequest = nil } }),
               presenting: model.closeRequest) { session in
            Button("Close shell", role: .destructive) { model.confirmClose(session) }
            Button("Cancel", role: .cancel) {}
        } message: { session in
            Text("\(session.label)\n\nDisconnecting may stop running work. This shell cannot be reattached.")
        }
        .alert("NerdSSHell", isPresented: Binding(get: { model.notification != nil },
                                              set: { if !$0 { model.notification = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(model.notification ?? "") }
        .onChange(of: phase) {
            if phase == .active, model.library.unavailable != nil { model.library.reload() }
            if phase != .active { model.active?.clearModifiers() }
        }
        .modifier(PrivacyCover())
    }

    @ViewBuilder
    private func sheet(_ item: WorkspaceSheet) -> some View {
        switch item {
        #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
        case .offer: NavigationStack { StoreOfferView(store: model.store) }
        #endif
        case .editor(let request): ConnectionEditor(workspace: model, request: request)
        case .preferences: Preferences(workspace: model)
        case .notes: Scratchpad(workspace: model)
        case .connections:
            NavigationStack {
                ConnectionsPanel(workspace: model)
                    .navigationTitle("Connections").navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { model.sheet = nil } } }
            }.preferredColorScheme(.dark).tint(Palette.accent)
        case .files(let owner):
            if let client = owner.client, owner.isLive {
                SFTPBrowser(client: client, destination: owner.label, canStartTransfer: { model.unlocked }) {
                    model.owns(owner) && model.active === owner && owner.isLive && owner.client === client
                }
            } else {
                ContentUnavailableView("Session offline", systemImage: "network.slash",
                                       description: Text("Close this sheet and connect again to browse files."))
            }
        }
    }

    @ViewBuilder
    private var accessButton: some View {
        #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
        let level = model.store.level
        switch level {
        case .trial(let end):
            // Align updates to the verified deadline. Only this label needs a timeline.
            TimelineView(.periodic(from: end.addingTimeInterval(-StoreHistory.duration), by: 60)) { context in
                if let remaining = level.trialRemaining(at: max(context.date, .now)) {
                    accessLabel("Trial \(remaining)", compact: remaining, symbol: "timer",
                                spoken: model.store.summary)
                } else {
                    accessLabel("Get Pro", symbol: "star")
                }
            }
        case .full: accessLabel("Pro", symbol: "checkmark.circle")
        case .free, .ended: accessLabel("Get Pro", symbol: "star")
        }
        #else
        accessLabel("Full access", symbol: "checkmark.circle")
        #endif
    }

    private func accessLabel(_ title: String, compact: String? = nil, symbol: String,
                             spoken: String? = nil) -> some View {
        Button {
            #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
            model.present(.offer)
            #else
            model.present(.preferences)
            #endif
        } label: {
            ViewThatFits(in: .horizontal) {
                Text(verbatim: title).fixedSize().padding(.horizontal, 6)
                if let compact { Text(verbatim: compact).fixedSize() }
                Image(systemName: symbol).font(.system(size: 17, weight: .medium))
            }
            .font(.footnote.weight(.medium)).monospacedDigit()
            .foregroundStyle(Palette.muted)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("access.button")
        .accessibilityLabel(spoken ?? title)
        .help(spoken ?? title)
    }

    private func toolbar(wide: Bool, sidebar: Bool, width: CGFloat) -> some View {
        HStack(spacing: width < 500 ? 0 : 8) {
            ToolButton(title: "Connections", system: "sidebar.left", highlighted: sidebar) {
                if wide { model.sidebarVisible.toggle() } else { model.present(.connections) }
            }.keyboardShortcut("s", modifiers: [.command, .option]).toolbarFrame("connections", in: self)
            if width >= 380 {
                ViewThatFits(in: .horizontal) {
                    if width >= 620 { Brand().fixedSize() }
                    Brand(compact: true)
                }
            }
            Spacer(minLength: 0)
            accessButton.toolbarFrame("access", in: self)
            if let active = model.active {
                ToolButton(title: "Files", system: "folder") { model.present(.files(active)) }
                    .keyboardShortcut("f", modifiers: [.command, .shift]).disabled(!active.isLive)
                    .toolbarFrame("files", in: self)
                ToolButton(title: model.split ? "Single pane" : "Split view", system: "rectangle.split.2x1",
                           highlighted: model.split) { model.toggleSplit() }
                    .keyboardShortcut("d")
                    .toolbarFrame("split", in: self)
            }
            ToolButton(title: "Scratchpad", system: "square.and.pencil") { model.present(.notes) }
                .keyboardShortcut("n", modifiers: [.command, .shift])
                .toolbarFrame("scratchpad", in: self)
            ToolButton(title: "Settings", system: "gearshape") { model.present(.preferences) }
                .keyboardShortcut(",")
                .toolbarFrame("settings", in: self)
            Group {
                if width < 380 {
                    Button { model.newSession() } label: {
                        Image(systemName: "plus").font(.system(size: 17, weight: .semibold))
                            .frame(width: 44, height: 44)
                            .background(Palette.accent, in: Circle())
                    }.buttonStyle(.plain)
                } else {
                    Button { model.newSession() } label: {
                        ViewThatFits(in: .horizontal) {
                            if width >= 710 { Label("New session", systemImage: "plus").fixedSize() }
                            Image(systemName: "plus")
                        }.font(.subheadline.weight(.semibold)).frame(minWidth: 24, minHeight: 32)
                    }.buttonStyle(.borderedProminent)
                }
            }
            .frame(minWidth: 44, minHeight: 44)
            .foregroundStyle(Palette.background)
            .accessibilityLabel("New session").accessibilityIdentifier("workspace.new")
            .keyboardShortcut("t")
            .toolbarFrame("new", in: self)
        }
        .padding(.horizontal, width < 500 ? 6 : 16)
        .frame(height: width < 600 ? 54 : 64)
        .background(Palette.sidebar)
        #if DEBUG && !NERD_STORE_PREVIEW && !NERD_APP_STORE && targetEnvironment(simulator)
        .coordinateSpace(name: "workspace.toolbar")
        .toolbarFrame("toolbar", in: self)
        #endif
    }
}

private extension View {
    @MainActor @ViewBuilder
    func toolbarFrame(_ name: String, in workspace: WorkspaceView) -> some View {
        #if DEBUG && !NERD_STORE_PREVIEW && !NERD_APP_STORE && targetEnvironment(simulator)
        if let report = workspace.onToolbarFrame {
            onGeometryChange(for: CGRect.self) { proxy in
                name == "toolbar" ? CGRect(origin: .zero, size: proxy.size)
                                  : proxy.frame(in: .named("workspace.toolbar"))
            } action: { frame in report(name, frame) }
        } else {
            self
        }
        #else
        self
        #endif
    }
}

struct ConnectionsPanel: View {
    let workspace: Workspace
    @State private var search = ""
    private var visible: [Connection] {
        workspace.library.connections.filter {
            search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) ||
            $0.destination.localizedCaseInsensitiveContains(search)
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Connections").font(.headline)
                Spacer()
                Image(systemName: "server.rack").foregroundStyle(Palette.muted)
            }.padding(.top, 20)
            if workspace.library.connections.count > 4 {
                HStack {
                    Image(systemName: "magnifyingglass")
                    TextField("Find a server", text: $search).privateTextInput()
                }
                .padding(10).background(Palette.raised, in: RoundedRectangle(cornerRadius: 10))
            }
            if let issue = workspace.library.unavailable {
                Text(issue.localizedDescription).foregroundStyle(.orange)
                Button("Retry Keychain") { workspace.library.reload() }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    if visible.isEmpty {
                        Text(search.isEmpty ? "Save a connection to reach your servers from here." : "No matching servers.")
                            .font(.subheadline).foregroundStyle(Palette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
                    }
                    ForEach(visible) { profile in
                        let connected = workspace.sessions.contains { $0.connection == profile && $0.isLive }
                        HStack(spacing: 2) {
                            Button {
                                workspace.newSession(EditorRequest(profile))
                            } label: {
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack(spacing: 7) {
                                        Image(systemName: profile.keyID == nil ? "network" : "key.fill")
                                            .font(.footnote).foregroundStyle(connected ? Palette.active : Palette.accent)
                                        Text(verbatim: profile.name).font(.subheadline.weight(.semibold))
                                    }
                                    Text(verbatim: profile.destination).font(.caption.monospaced()).foregroundStyle(Palette.muted)
                                }
                                .lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.leading, 12).padding(.vertical, 12).contentShape(Rectangle())
                            }.buttonStyle(.plain).accessibilityIdentifier("profile.\(profile.name)")
                            Menu {
                                Button("Connect", systemImage: "terminal") { workspace.newSession(EditorRequest(profile)) }
                                if workspace.active != nil {
                                    Button("Open alongside", systemImage: "rectangle.split.2x1") {
                                        workspace.newSession(EditorRequest(profile, split: true))
                                    }
                                }
                                Button("Edit connection", systemImage: "pencil") {
                                    workspace.newSession(EditorRequest(profile, edit: true))
                                }
                            } label: {
                                Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
                            }.accessibilityLabel("Options for \(profile.name)")
                        }.background(Palette.raised, in: RoundedRectangle(cornerRadius: 12))
                    }
                    if !workspace.sessions.isEmpty {
                        Text("Open tabs").font(.headline).padding(.top, 20).padding(.bottom, 4)
                        ForEach(workspace.sessions) { session in
                            Button {
                                if case .connections = workspace.sheet { workspace.sheet = nil }
                                workspace.focus(session)
                            } label: {
                                HStack(spacing: 10) {
                                    StatusDot(owner: session)
                                    Text(verbatim: session.title).lineLimit(1)
                                    Spacer()
                                    Text("\(session.number)").foregroundStyle(Palette.muted).font(.caption.monospaced())
                                }
                                .font(.subheadline).padding(.horizontal, 12).frame(minHeight: 44)
                                .background(workspace.active === session ? Palette.selection : .clear,
                                            in: RoundedRectangle(cornerRadius: 10)).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                        }
                    }
                }
            }
            Button {
                workspace.present(.preferences)
            } label: {
                Label("Keys and host trust", systemImage: "lock.shield")
                    .font(.subheadline.weight(.medium)).frame(minHeight: 44)
            }
            .padding(.bottom, 6)
        }
        .padding(.horizontal, 16).background(Palette.sidebar.ignoresSafeArea())
    }
}

private struct WelcomeView: View {
    let workspace: Workspace
    let showsConnections: Bool
    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(spacing: 18) {
                    Brand.mark.resizable().scaledToFit().frame(width: 88, height: 88)
                        .accessibilityHidden(true)
                    Text("Open a terminal").font(.largeTitle.bold())
                    Text("Connect over SSH or pick up an existing tmux session. Open a second pane to follow logs while you work.")
                        .font(.body).foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center).lineSpacing(4).frame(maxWidth: 410)
                    Button { workspace.newSession() } label: {
                        Label("New connection", systemImage: "plus")
                    }.buttonStyle(PrimaryButton()).padding(.top, 8)
                    if showsConnections && !workspace.library.connections.isEmpty {
                        Button("Saved connections") { workspace.present(.connections) }
                    }
                    if let issue = workspace.library.unavailable {
                        Text(issue.localizedDescription).foregroundStyle(.orange)
                    }
                }
                .padding(24).frame(maxWidth: .infinity, minHeight: geometry.size.height)
            }
        }
    }
}
