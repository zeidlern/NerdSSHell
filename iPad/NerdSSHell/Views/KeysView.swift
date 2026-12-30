import Crypto
import SwiftUI
import UniformTypeIdentifiers

struct KeysView: View {
    let library: SecureLibrary
    var choose: ((KeyIdentity) -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var passphrase = ""
    @State private var selectedFile = false
    @State private var working = false
    @State private var error: String?
    @State private var deletion: KeyIdentity?
    @State private var copied: UUID?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Key name", text: $name).accessibilityIdentifier("key.name")
                    Button("Generate Ed25519 key", systemImage: "key.fill") {
                        do { _ = try library.add(Curve25519.Signing.PrivateKey(), name: name); reset() }
                        catch { self.error = error.localizedDescription }
                    }.disabled(name.isEmpty || working)
                    SecureField("Import passphrase (if encrypted)", text: $passphrase)
                    Button("Import from Files", systemImage: "folder") { selectedFile = true }
                        .disabled(name.isEmpty || working)
                    if working { ProgressView("Reading key…") }
                    if let error { Text(error).foregroundStyle(.orange) }
                } header: { Text("New key") } footer: {
                    Text("Private keys are device-only. Add the public key to your server through a trusted channel. Keep another way to sign in if you lose this iPad. Import leaves the original file in place.")
                }
                ForEach(library.keys) { key in
                    Section {
                        Text(verbatim: key.publicKey).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                        Button(copied == key.id ? "Public key copied" : "Copy public key",
                               systemImage: copied == key.id ? "checkmark" : "doc.on.doc") {
                            UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: key.publicKey]],
                                                          options: [.localOnly: true])
                            copied = key.id
                        }
                        if let choose {
                            Button("Use this key", systemImage: "checkmark.circle") { choose(key); dismiss() }
                        }
                        Button("Delete key", systemImage: "trash", role: .destructive) { deletion = key }
                    } header: { Text(key.name) }
                }
            }
            .workspaceForm().privateTextInput().navigationTitle("SSH keys")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.disabled(working) }
            }
            .interactiveDismissDisabled(working)
            .fileImporter(isPresented: $selectedFile, allowedContentTypes: [.data], allowsMultipleSelection: false) { result in
                guard let url = try? result.get().first else { passphrase = ""; return }
                working = true
                let secret = passphrase
                let label = name
                passphrase = ""
                Task {
                    defer { working = false }
                    do {
                        let key = try await SecureLibrary.importedKey(from: url, passphrase: secret)
                        try library.add(key, name: label)
                        reset()
                    } catch { self.error = (error as? ConnectionError ?? .invalidKey).localizedDescription }
                }
            } onCancellation: { passphrase = "" }
            .alert("Delete this SSH key?", isPresented: Binding(get: { deletion != nil }, set: { if !$0 { deletion = nil } }),
                   presenting: deletion) { identity in
                Button("Delete", role: .destructive) {
                    do { try library.removeKey(identity) }
                    catch { self.error = error.localizedDescription }
                }
                Button("Cancel", role: .cancel) {}
            } message: { key in
                Text("You will lose the private key for \(key.name) on this iPad. The corresponding public key will stay on your servers.")
            }
        }
    }

    private func reset() {
        name = ""
        passphrase = ""
        error = nil
    }
}
