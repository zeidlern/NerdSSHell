import SwiftUI

struct ConnectionEditor: View {
    let workspace: Workspace
    let request: EditorRequest
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var host: String
    @State private var port: String
    @State private var username: String
    @State private var mode: ShellMode
    @State private var keyID: UUID?
    @State private var password = ""
    @State private var remember: Bool
    @State private var error: String?
    @State private var showKeys = false
    @FocusState private var focus: Field?
    private enum Field { case name, host, port, username, password }

    init(workspace: Workspace, request: EditorRequest) {
        self.workspace = workspace
        self.request = request
        let profile = request.connection
        _name = State(initialValue: profile?.name ?? "")
        _host = State(initialValue: profile?.endpoint.host ?? "")
        _port = State(initialValue: profile.map { String($0.endpoint.port) } ?? "")
        _username = State(initialValue: profile?.username ?? "")
        _mode = State(initialValue: profile?.mode ?? .standard)
        _keyID = State(initialValue: profile?.keyID)
        _remember = State(initialValue: request.edit || profile == nil)
    }

    private var reattaching: Bool { request.reattach != nil }
    private var locked: Bool { request.connection != nil && !request.edit }
    private var title: String {
        if reattaching { return "Reattach session" }
        if request.edit { return "Edit connection" }
        if request.split { return "Open alongside" }
        return locked ? "Connect" : "New connection"
    }
    private var submitTitle: String {
        if request.edit { return "Save" }
        if reattaching { return "Reattach" }
        return "Connect"
    }

    var body: some View {
        NavigationStack {
            Form {
                if locked, let profile = request.connection {
                    Section {
                        Label(profile.name, systemImage: "server.rack").font(.headline)
                        Text(verbatim: profile.destination).font(.system(.subheadline, design: .monospaced))
                            .foregroundStyle(Palette.muted)
                        if let target = request.reattach { LabeledContent("tmux", value: target.name) }
                    }
                } else {
                    Section("Server") {
                        TextField("Name (optional)", text: $name).focused($focus, equals: .name)
                            .accessibilityIdentifier("editor.name").submitLabel(.next).onSubmit { focus = .host }
                        TextField("Hostname or IP address", text: $host).keyboardType(.URL)
                            .focused($focus, equals: .host).accessibilityIdentifier("editor.host")
                            .submitLabel(.next).onSubmit { focus = .username }
                        HStack {
                            TextField("Username", text: $username).focused($focus, equals: .username)
                                .accessibilityIdentifier("editor.username")
                                .submitLabel(.next).onSubmit { focus = .port }
                            Divider()
                            Text("Port").foregroundStyle(.secondary)
                            // iPad's floating number pad can sit over the password
                            // row and intercept Next. Keep a full keyboard with digits.
                            TextField("22", text: $port).keyboardType(.numbersAndPunctuation)
                                .multilineTextAlignment(.trailing).frame(width: 72)
                                .focused($focus, equals: .port).accessibilityIdentifier("editor.port")
                                .submitLabel(.next).onSubmit { focus = keyID == nil && !request.edit ? .password : nil }
                        }
                    }
                }
                Section {
                    Picker("Sign in with", selection: $keyID) {
                        Text("Password").tag(UUID?.none)
                        ForEach(workspace.library.keys) { key in Text(key.name).tag(Optional(key.id)) }
                    }
                    .disabled(reattaching)
                    if keyID == nil, !request.edit {
                        SecureField("Password", text: $password).textContentType(.password)
                            .focused($focus, equals: .password).accessibilityIdentifier("editor.password")
                            .contentShape(Rectangle()).onTapGesture { focus = .password }
                            .onSubmit(submit)
                    }
                    if !reattaching {
                        Button("Manage SSH keys", systemImage: "key") { showKeys = true }
                    }
                } header: { Text("Authentication") } footer: {
                    Text(keyID == nil ? "Passwords are used once and never saved."
                         : "The private key stays in this iPad’s Keychain.")
                }
                if !reattaching {
                    Section {
                        Picker("Session", selection: $mode) {
                            ForEach(ShellMode.allCases, id: \.self) { type in Text(type.rawValue).tag(type) }
                        }
                        .pickerStyle(.segmented)
                    } header: { Text("Session") } footer: {
                        Text(mode == .standard
                             ? "Open a regular SSH shell. Its work may stop if you disconnect."
                             : "Choose an existing tmux session or create one after sign-in. Requires tmux 3.2 or newer.")
                    }
                }
                if !locked && !request.edit {
                    Section { Toggle("Save connection", isOn: $remember) }
                }
                if let error { Section { Text(error).foregroundStyle(.orange) } }
            }
            .workspaceForm().privateTextInput()
            .navigationTitle(title)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                if focus != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { focus = nil } label: { Image(systemName: "keyboard.chevron.compact.down") }
                            .accessibilityLabel("Dismiss keyboard").accessibilityIdentifier("editor.dismissKeyboard")
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(submitTitle, action: submit)
                        .keyboardShortcut(.return, modifiers: .command)
                        .accessibilityIdentifier("editor.submit")
                        .disabled(host.isEmpty || username.isEmpty || (!request.edit && keyID == nil && password.isEmpty))
                }
            }
            .sheet(isPresented: $showKeys) {
                KeysView(library: workspace.library) { key in keyID = key.id; password = "" }
            }
            .onChange(of: keyID) { password = "" }
            .onChange(of: showKeys) {
                if !showKeys, let id = keyID, !workspace.library.keys.contains(where: { $0.id == id }) {
                    keyID = nil
                }
            }
            .onAppear {
                if locked && keyID == nil { focus = .password }
            }
            .onDisappear { password = "" }
        }
    }

    private func submit() {
        do {
            let port = try Endpoint.parsePort(port)
            let profile = try Connection(id: request.connection?.id ?? UUID(), name: name, host: host, port: port,
                                         username: username, mode: mode, keyID: keyID)
            if request.edit { try workspace.library.save(profile) }
            else {
                try workspace.launch(profile, password: password, save: remember, split: request.split,
                                     reattach: request.reattach)
            }
            password = ""
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
