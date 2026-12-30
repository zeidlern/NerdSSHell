import Citadel
import SwiftUI
import UniformTypeIdentifiers

extension StagedFile: Transferable {
    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .data) { $0.bytes }
    }
}

@MainActor
struct SFTPBrowser: View {
    @Environment(\.dismiss) private var dismiss
    @State private var model: SFTPBrowserModel
    @State private var showHidden = false
    @State private var query = ""
    private let navy = Color(red: 0.04, green: 0.075, blue: 0.12)

    init(client: SSHClient, destination: String, canStartTransfer: @escaping @MainActor () -> Bool,
         isCurrent: @escaping @MainActor () -> Bool) {
        _model = State(initialValue: SFTPBrowserModel(client: client, destination: destination,
                                                     canStartTransfer: canStartTransfer, isCurrent: isCurrent))
    }

    var body: some View {
        @Bindable var browser = model
        NavigationStack {
            VStack(spacing: 0) {
                if !model.canStartTransfer && !model.working {
                    Text("Pro is required to start another file transfer.")
                        .font(.callout).foregroundStyle(.secondary).padding()
                }
                if let review = model.review {
                    confirmation(review)
                } else {
                    header
                    Divider()
                    if let directory = model.directory {
                        listing(directory)
                    } else if model.working {
                        Spacer()
                    } else {
                        ContentUnavailableView(
                            model.closed ? "Session unavailable" : "Folder unavailable",
                            systemImage: "folder.badge.questionmark"
                        )
                    }
                    status
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(navy)
            .navigationTitle("Files")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }.disabled(model.working)
                }
                ToolbarItem(placement: .primaryAction) {
                    Button("Upload", systemImage: "square.and.arrow.up") { model.pick() }
                        .disabled(model.locked || !model.canStartTransfer || model.directory == nil)
                }
            }
        }
        .tint(.cyan)
        .preferredColorScheme(.dark)
        .interactiveDismissDisabled(model.working)
        .task { await model.monitor() }
        .onDisappear {
            if !model.importing && !model.exporting { model.finish() }
        }
        .onChange(of: model.directory?.id) { query = "" }
        .fileImporter(isPresented: $browser.importing, allowedContentTypes: [.data], allowsMultipleSelection: false) {
            model.picked($0)
        } onCancellation: { model.picked(nil) }
        .fileExporter(isPresented: $browser.exporting, item: model.exportFile,
                      contentTypes: [.data], defaultFilename: model.exportFile?.name) {
            model.exported($0)
        } onCancellation: { model.exported(nil) }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(model.destination, systemImage: "server.rack")
                .font(.subheadline.weight(.medium))
                .lineLimit(2)
                .truncationMode(.middle)
            HStack {
                Text(verbatim: model.directory?.path.value ?? "Remote folder")
                    .font(.system(.callout, design: .monospaced))
                    .lineLimit(2)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button("Home", systemImage: "house") { model.browse(nil) }
                Button("Parent folder", systemImage: "arrow.up") { model.browse(model.directory?.path.parent) }
                    .disabled(model.directory?.path.parent == nil)
                Button("Refresh", systemImage: "arrow.clockwise") { model.browse(model.directory?.path) }
                Toggle("Show hidden files", systemImage: showHidden ? "eye.fill" : "eye.slash", isOn: $showHidden)
                    .toggleStyle(.button)
            }
            .labelStyle(.iconOnly)
            .buttonStyle(.bordered)
            .disabled(model.locked)
        }
        .padding()
    }

    private func listing(_ directory: RemoteDirectory) -> some View {
        let entries = directory.entries.filter {
            (showHidden || !$0.name.hasPrefix(".")) && (query.isEmpty || $0.name.localizedCaseInsensitiveContains(query))
        }
        return List {
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Filter this folder", text: $query)
                    .autocorrectionDisabled()
                if !query.isEmpty {
                    Button("Clear", systemImage: "xmark.circle.fill") { query = "" }
                        .labelStyle(.iconOnly)
                }
            }
            Section {
                if entries.isEmpty {
                    Text(directory.entries.isEmpty ? "No files to display" : "No files match this filter")
                        .foregroundStyle(.secondary)
                }
                ForEach(entries) { entry in
                    Button { model.select(entry, from: directory.id) } label: { row(entry) }
                        .disabled(entry.kind != .folder && (!entry.transferable || !model.canStartTransfer))
                }
            } header: {
                Text(entries.count == 1 ? "1 item" : "\(entries.count) items")
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    if directory.incomplete {
                        Text("Only the first 1,000 safe, unique names can be shown. Some items were omitted.")
                            .foregroundStyle(.orange)
                    }
                    Text("SFTP • Regular files up to 32 MiB. Links and special files are unavailable.")
                }
            }
        }
        .listStyle(.sidebar)
        .scrollContentBackground(.hidden)
        .disabled(model.locked)
    }

    private func row(_ entry: RemoteEntry) -> some View {
        HStack(spacing: 12) {
            Image(systemName: entry.kind == .folder ? "folder.fill" : entry.kind == .file ? "doc" : "nosign")
                .foregroundStyle(entry.kind == .folder ? Color.cyan : .secondary)
                .frame(width: 24)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: entry.name).foregroundStyle(.primary).lineLimit(2).truncationMode(.middle)
                HStack {
                    if entry.kind == .file {
                        if let size = entry.size {
                            Text(entry.transferable ? ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)
                                 : "Over 32 MiB")
                        } else {
                            Text("Size unknown")
                        }
                    }
                    if let date = entry.modified {
                        Text(date, format: .dateTime.month().day().year().hour().minute())
                    }
                }.font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if entry.kind == .folder {
                Image(systemName: "chevron.right").foregroundStyle(.secondary)
            } else if entry.transferable {
                Image(systemName: "arrow.down.circle").foregroundStyle(.cyan)
            }
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }

    @ViewBuilder private var status: some View {
        if model.working {
            HStack {
                if let progress = model.progress { ProgressView(value: progress) }
                else { ProgressView() }
                Text(model.activity)
                Spacer()
                Button("Cancel", role: .cancel) { model.cancel() }
            }.padding()
        } else if let notice = model.notice {
            HStack {
                Text(verbatim: notice).font(.callout)
                Spacer()
                if !model.closed {
                    Button("Dismiss", systemImage: "xmark.circle") { model.notice = nil }.labelStyle(.iconOnly)
                }
            }.padding()
        }
    }

    private func confirmation(_ review: FileReview) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Label(review.uploading ? "Upload to server?" : "Download to Files?",
                      systemImage: review.uploading ? "arrow.up.circle.fill" : "arrow.down.circle.fill")
                    .font(.title2.bold())
                    .foregroundStyle(.cyan)
                Text("SSH session").foregroundStyle(.secondary)
                Text(verbatim: model.destination)
                Text(review.uploading ? "New remote file" : "Remote source").foregroundStyle(.secondary)
                Text(verbatim: review.path.value).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                Text("\(review.size) bytes").font(.callout.monospacedDigit())
                Divider()
                if review.uploading {
                    Text("Uploads the selected copy as a new file. Existing names are refused. Interrupting an upload can leave a partial file on the server.")
                } else {
                    Text("Choose where to save the file after the download finishes. Files manages the local destination.")
                }
                HStack {
                    Button("Cancel", role: .cancel) { model.review = nil }
                        .buttonStyle(.bordered)
                        .keyboardShortcut(.cancelAction)
                    Spacer()
                    Button(review.uploading ? "Upload" : "Download") { model.approve(review) }
                        .disabled(!model.canStartTransfer)
                        .buttonStyle(.borderedProminent)
                        .foregroundStyle(navy)
                }
                .controlSize(.large)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(24)
        }
    }
}
