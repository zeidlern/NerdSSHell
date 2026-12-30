import SwiftUI

struct Preferences: View {
    @Bindable var workspace: Workspace
    @Environment(\.dismiss) private var dismiss
    @State private var showKeys = false
    @State private var forget: HostPin?
    @State private var remove: Connection?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                #if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
                Section {
                    NavigationLink { StoreOfferView(store: workspace.store) } label: {
                        LabeledContent("NerdSSHell Pro", value: workspace.store.summary)
                    }
                } header: {
                    #if NERD_APP_STORE
                    Text("Access")
                    #else
                    Text("Simulator preview")
                    #endif
                }
                #else
                Section("Full access") {
                    Text("This build includes all features. Open multiple terminals, use split panes, transfer files with SFTP and take notes in Scratchpad.")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                #endif
                Section("Terminal") {
                    Stepper("Type size   \(Int(workspace.typeSize)) pt", value: $workspace.typeSize, in: 10...26, step: 1)
                    Button("Reset type size") { workspace.typeSize = 14 }
                    NavigationLink("Keyboard shortcuts") { ShortcutGuide() }
                }
                Section("Sign-in") {
                    Button("SSH keys", systemImage: "key") { showKeys = true }
                    if let issue = workspace.library.unavailable {
                        Text(issue.localizedDescription).foregroundStyle(.orange)
                        Button("Retry Keychain") { workspace.library.reload() }
                    }
                    if let error { Text(error).foregroundStyle(.orange) }
                }
                if !workspace.library.connections.isEmpty {
                    Section("Saved connections") {
                        ForEach(workspace.library.connections) { connection in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(connection.name)
                                    Text(connection.destination).font(.caption.monospaced()).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button("Remove", role: .destructive) { remove = connection }.buttonStyle(.borderless)
                            }
                        }
                    }
                }
                Section {
                    if workspace.library.pins.isEmpty {
                        Text("No hosts approved yet.").foregroundStyle(.secondary)
                    }
                    ForEach(workspace.library.pins) { pin in
                        DisclosureGroup(pin.endpoint.id) {
                            FingerprintText(fingerprint: pin.fingerprint)
                            Button("Forget fingerprint", role: .destructive) { forget = pin }
                                .disabled(workspace.library.using(pin.endpoint))
                        }
                    }
                } header: { Text("Verified hosts") } footer: {
                    Text("Verify a replacement fingerprint independently. Close all connections to the host before forgetting a pin. Removing a saved connection keeps the pin.")
                }
                Section {
                    LabeledContent("NerdSSHell", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")
                    LabeledContent("Publisher", value: "ZeidlerLabs LLC")
                    NavigationLink("Privacy and security") { PrivacyView() }
                    Link("NerdSSHell support", destination: URL(string: "https://zeidlerlabs.com/support/")!)
                    Link("Website and desktop privacy policy", destination: URL(string: "https://zeidlerlabs.com/privacy/")!)
                    NavigationLink("Licenses and notices") { NoticesView() }
                    Text("Tux was created by Larry Ewing (lewing@isc.tamu.edu) using GIMP. The adapted artwork implies no endorsement.").font(.footnote).foregroundStyle(.secondary)
                    Link("Source code on GitHub", destination: URL(string: "https://github.com/zeidlern/NerdSSHell")!)
                }
            }
            .workspaceForm().navigationTitle("Settings")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .sheet(isPresented: $showKeys) { KeysView(library: workspace.library) }
            .alert("Forget host fingerprint?", isPresented: Binding(get: { forget != nil }, set: { if !$0 { forget = nil } }),
                   presenting: forget) { pin in
                Button("Forget", role: .destructive) {
                    do { try workspace.library.forget(pin) } catch { self.error = error.localizedDescription }
                }
                Button("Cancel", role: .cancel) {}
            } message: { pin in
                Text("You will need to independently verify \(pin.endpoint.id) before trusting a new key.")
            }
            .alert("Remove connection?", isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }),
                   presenting: remove) { connection in
                Button("Remove", role: .destructive) {
                    do { try workspace.library.removeConnection(connection.id) }
                    catch { self.error = error.localizedDescription }
                }
                Button("Cancel", role: .cancel) {}
            } message: { connection in Text("Existing sessions, SSH keys and the host fingerprint for \(connection.name) will stay in place.") }
        }
    }
}

struct ShortcutGuide: View {
    var body: some View {
        List {
            Section("Workspace") {
                LabeledContent("New connection", value: "⌘ T")
                LabeledContent("Close tab", value: "⌘ W")
                LabeledContent("Split or focus one pane", value: "⌘ D")
                LabeledContent("Switch tabs", value: "⌘ [   ⌘ ]")
                LabeledContent("Select tab", value: "⌘ 1 … 9")
                LabeledContent("Show connections", value: "⌘ ⌥ S")
                LabeledContent("Files", value: "⌘ ⇧ F")
                LabeledContent("Scratchpad", value: "⌘ ⇧ N")
                LabeledContent("Settings", value: "⌘ ,")
            }
            Section("Terminal") {
                LabeledContent("Increase or decrease type", value: "⌘ +   ⌘ −")
                LabeledContent("Find in terminal", value: "⌘ F")
                LabeledContent("Next or previous match", value: "⌘ G   ⌘ ⇧ G")
                LabeledContent("Paste", value: "⌘ V")
                LabeledContent("Interrupt", value: "⌃ C")
                Text("Tap Ctrl or Alt in the key row to modify the next key. Hold Command to see available app shortcuts.")
                    .foregroundStyle(.secondary)
            }
        }
        .navigationTitle("Keyboard shortcuts").navigationBarTitleDisplayMode(.inline)
    }
}

private struct PrivacyView: View {
    var body: some View {
        List {
            Section("Connections") {
                Text("Only connect to systems you have permission to use. Check the destination before sending commands and keep independent backups.")
                Text("NerdSSHell sends authentication, terminal input and file data over SSH to the servers you select. Those servers can log activity. Verify host fingerprints with your administrator before trusting them.")
                Text("NerdSSHell for iPad does not send analytics, advertising identifiers, terminal output or files to the developer. Opening an external link contacts the linked site.")
            }
            Section("On this iPad") {
                Text("Saved connections, approved host fingerprints and imported or generated private keys use device-only Keychain items. Passwords and key-import passphrases are not saved. Imported key files remain where you chose them.")
                Text("Scrollback and Scratchpad text stay in app memory. The app hides the workspace when inactive. Files you save, copies on the clipboard and screenshots may remain or sync through services you use.")
                Text("Manage connections, fingerprints and keys in Settings. Remove items here before uninstalling if you want to delete them from Keychain.")
            }
            #if NERD_APP_STORE
            Section("Purchases") {
                Text("Apple handles purchases. NerdSSHell checks verified transaction history on this iPad to determine Pro access. Restore Purchases asks Apple to sync that history. ZeidlerLabs does not operate a billing server.")
            }
            #endif
            Section("Your controls") {
                Text("A persistent tmux session can keep working after you close the app. A Standard shell may stop if the network drops or iPadOS suspends the app. Remote terminal output cannot read or replace the system clipboard.")
            }
        }.navigationTitle("Privacy and security").navigationBarTitleDisplayMode(.inline)
    }
}

private struct NoticesView: View {
    @State private var notices = ""
    var body: some View {
        ScrollView {
            Text(verbatim: notices).font(.footnote).textSelection(.enabled).padding()
        }
        .task {
            notices = ["LICENSE", "ThirdParty.txt"].compactMap { name -> String? in
                guard let url = Bundle.main.url(forResource: name, withExtension: nil) else { return nil }
                return try? String(contentsOf: url, encoding: .utf8)
            }.joined(separator: "\n\n")
        }
        .navigationTitle("Licenses and notices").navigationBarTitleDisplayMode(.inline)
    }
}
