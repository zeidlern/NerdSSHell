import SwiftUI
import UIKit

struct Scratchpad: View {
    @Bindable var workspace: Workspace
    @Environment(\.dismiss) private var dismiss
    @State private var target: Session?
    @State private var excess = false

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Label("Shared between tabs while this workspace is open", systemImage: "rectangle.on.rectangle")
                    .font(.subheadline).foregroundStyle(Palette.muted)
                ZStack(alignment: .topLeading) {
                    if workspace.scratchpad.isEmpty {
                        Text("Draft a prompt, paste a log excerpt or jot down the next step…")
                            .padding(.horizontal, 8).padding(.vertical, 12).foregroundStyle(Palette.muted)
                    }
                    if !workspace.unlocked {
                        ReadOnlyScratchpad(text: workspace.scratchpad)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    } else {
                        TextEditor(text: $workspace.scratchpad)
                            .accessibilityIdentifier("scratchpad.text")
                            .font(.system(.body, design: .monospaced)).privateTextInput()
                            .scrollContentBackground(.hidden)
                            .onChange(of: workspace.scratchpad) { old, value in
                                if value.utf8.count > 1_048_576 { workspace.scratchpad = old; excess = true }
                            }
                    }
                }
                .padding(8).background(.black.opacity(0.6), in: RoundedRectangle(cornerRadius: 14))
                if excess { Text("Scratchpad is limited to 1 MiB.").foregroundStyle(.orange) }
                if !workspace.unlocked {
                    Text("Your notes are still available to copy.").foregroundStyle(Palette.muted)
                } else if let target {
                    Label(target.label, systemImage: "terminal").lineLimit(2)
                        .font(.footnote.monospaced()).foregroundStyle(Palette.muted)
                    Button {
                        let content = workspace.scratchpad
                        dismiss()
                        workspace.reviewPaste(content, into: target, alwaysReview: true)
                    } label: {
                        Label("Review paste", systemImage: "text.append").frame(maxWidth: .infinity)
                    }.buttonStyle(PrimaryButton())
                        .disabled(!target.isLive || workspace.scratchpad.isEmpty || target !== workspace.active)
                }
            }
            .padding(20).background(Palette.background)
            .navigationTitle("Scratchpad").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .onAppear { target = workspace.active }
        }
        .preferredColorScheme(.dark).tint(Palette.accent)
    }
}

// TextKit lays out the visible portion of long notes. The reader has no writable binding.
private struct ReadOnlyScratchpad: UIViewRepresentable {
    let text: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView(usingTextLayoutManager: true)
        view.accessibilityIdentifier = "scratchpad.reader"
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = true
        view.writingToolsBehavior = .none
        view.dataDetectorTypes = []
        view.backgroundColor = .clear
        view.textColor = .label
        view.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 17, weight: .regular))
        view.adjustsFontForContentSizeCategory = true
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        // Preserve selection and scroll position across unrelated workspace updates.
        if !view.text.utf8.elementsEqual(text.utf8) { view.text = text }
    }
}

struct ReviewPaste: View {
    let workspace: Workspace
    let request: PasteReview
    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Label(request.owner.label, systemImage: "terminal")
                    .font(.subheadline.monospaced()).foregroundStyle(Palette.accent)
                Text("Newlines can run commands immediately. Check the active program and any text already on the command line.")
                ScrollView([.horizontal, .vertical]) {
                    Text(verbatim: request.text).font(.system(.body, design: .monospaced))
                        .fixedSize().textSelection(.enabled).padding()
                }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .background(.black, in: RoundedRectangle(cornerRadius: 12))
                Text("\(request.text.utf8.count) bytes · No extra Return will be added.")
                    .font(.footnote).foregroundStyle(Palette.muted)
                Button {
                    workspace.acceptPaste(request)
                } label: {
                    Label("Paste into this terminal", systemImage: "doc.on.clipboard").frame(maxWidth: .infinity)
                }.buttonStyle(PrimaryButton())
                    .disabled(request.owner !== workspace.active || !request.owner.isLive)
            }
            .padding(20).background(Palette.background)
            .navigationTitle("Review paste").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { workspace.paste = nil } } }
        }
        .preferredColorScheme(.dark).tint(Palette.accent)
    }
}
