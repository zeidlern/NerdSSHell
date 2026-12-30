#if NERD_APP_STORE || (NERD_STORE_PREVIEW && targetEnvironment(simulator))
import StoreKit
import SwiftUI

struct StoreOfferView: View {
    let store: StoreAccess
    @Environment(\.dismiss) private var dismiss
    @Environment(\.purchase) private var purchase

    var body: some View {
        Form {
            Section {
                LabeledContent("Your access", value: store.summary)
                #if !NERD_APP_STORE
                Label("Simulator preview · No real charges", systemImage: "testtube.2")
                    .font(.subheadline).foregroundStyle(.secondary)
                #endif
            }

            Section("Always free") {
                Text("Use one SSH session at a time across all windows, manage SSH keys, verify hosts and reattach to persistent sessions.")
            }

            Section("NerdSSHell Pro") {
                Label("Use multiple terminals at once", systemImage: "terminal")
                Label("Work in split panes", systemImage: "rectangle.split.2x1")
                Label("Transfer files with SFTP", systemImage: "folder")
                Label("Take notes in Scratchpad", systemImage: "note.text")
                if store.level != .full {
                    if store.canStartTrial {
                        Text("The free trial starts when you confirm it and lasts 14 days. It ends automatically with no charge.")
                    }
                    if store.canStartTrial || store.level != .free {
                        Text("After the trial, these features require Full Unlock. Active sessions and transfers can continue. You can still read and copy existing notes.")
                    }
                    if let price = store.price {
                        Text("Full Unlock costs \(price) once. No subscription.")
                        if store.canStartTrial {
                            Button("Start free 14-day trial") { buy(.trial) }
                                .accessibilityIdentifier("store.trial")
                        }
                        Button("Full Unlock · \(price)") { buy(.full) }
                            .disabled(store.verificationFailed)
                            .accessibilityIdentifier("store.full")
                    }
                }
            }
            Section {
                if store.busy {
                    ProgressView("Checking access…")
                } else if store.verificationFailed {
                    Text("Couldn’t verify your purchases. Try restoring them.").foregroundStyle(.orange)
                } else if let message = store.message {
                    Text(message).foregroundStyle(.secondary)
                }
                if store.price == nil {
                    Button("Retry") { Task { await store.start() } }
                }
                Button("Restore Purchases") { Task { await store.restore() } }
                    .disabled(!store.ready)
                    .accessibilityIdentifier("store.restore")
            }
        }
        .disabled(store.busy)
        .workspaceForm()
        .navigationTitle("NerdSSHell Pro")
        .toolbar {
            ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
        }
        .task { if !store.ready { await store.start() } }
    }

    private func buy(_ item: StoreItem) {
        Task { await store.buy(item) { try await purchase($0) } }
    }
}
#endif
