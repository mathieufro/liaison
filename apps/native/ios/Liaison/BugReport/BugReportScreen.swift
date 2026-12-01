// SPDX-License-Identifier: FSL-1.1-ALv2
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// "Report a bug" (charter ui:bug-report-dialog) as a full-height sheet: the report, its
/// attachments, and everything else it sends shown before Send (this server's recent log
/// lines and the device details); when the server forwards reports, the exact preview the
/// Liaison team receives. A stray swipe never drops a typed report without asking.
struct BugReportSheet: View {
    let app: AppModel
    @State private var model: BugReportModel?

    var body: some View {
        Group {
            if let model {
                BugReportForm(model: model)
            } else {
                ProgressView()
            }
        }
        .task {
            if model == nil {
                model = app.makeBugReport()
                await model?.open()
            }
        }
    }
}

private struct BugReportForm: View {
    @Bindable var model: BugReportModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirmDiscard = false
    @State private var showAttached = false
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var showPhotos = false
    @State private var showFiles = false
    @State private var showCamera = false

    var body: some View {
        NavigationStack {
            Group {
                if let outcome = model.outcome, outcome.isSent {
                    ContentUnavailableView {
                        Label("kernel.bugReport.title", systemImage: "checkmark.circle")
                    } description: {
                        Text(verbatim: outcome.message)
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("bug-report-sent")
                } else {
                    form
                }
            }
            .navigationTitle("kernel.bugReport.title")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(model.outcome?.isSent == true ? "native.kit.done" : "kernel.bugReport.cancel") {
                        if model.hasWork && model.outcome?.isSent != true { confirmDiscard = true } else { dismiss() }
                    }
                    .accessibilityIdentifier("bug-report-cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    if model.outcome?.isSent != true {
                        Button {
                            Task { await model.send() }
                        } label: {
                            if model.sending { ProgressView() } else { Text("kernel.bugReport.send") }
                        }
                        .disabled(!model.canSend)
                        .accessibilityIdentifier("bug-report-send")
                    }
                }
            }
            .confirmationDialog("native.bugReport.discardTitle", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("kernel.bugReport.draftDiscard", role: .destructive) { dismiss() }
                Button("kernel.unsavedWork.keep", role: .cancel) {}
            } message: {
                Text("native.bugReport.discardBody")
            }
        }
        .interactiveDismissDisabled(model.hasWork && model.outcome?.isSent != true)
        .photosPicker(isPresented: $showPhotos, selection: $photoItems, maxSelectionCount: 5, matching: .images)
        .onChange(of: photoItems) { _, items in
            guard !items.isEmpty else { return }
            photoItems = []
            Task {
                for (i, item) in items.enumerated() {
                    if let data = try? await item.loadTransferable(type: Data.self) {
                        model.attach(ReportAttachment(name: "screenshot-\(i + 1).png", mimeType: "image/png", bytes: data))
                    }
                }
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { image in
                if let data = image.jpegData(compressionQuality: 0.85) {
                    model.attach(ReportAttachment(name: "photo-\(model.attachments.count + 1).jpg", mimeType: "image/jpeg", bytes: data))
                }
            }
            .ignoresSafeArea()
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            for url in urls {
                let scoped = url.startAccessingSecurityScopedResource()
                defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                guard let data = try? Data(contentsOf: url) else { continue }
                let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                model.attach(ReportAttachment(name: url.lastPathComponent, mimeType: type, bytes: data))
            }
        }
        .accessibilityIdentifier("bug-report")
    }

    private var form: some View {
        Form {
            // What happened to the last Send, where the user looks first.
            if let outcome = model.outcome {
                Section {
                    Text(verbatim: outcome.message)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("bug-report-outcome")
                }
            }
            Section {
                Text("kernel.bugReport.description")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                TextField(
                    "kernel.bugReport.placeholder", text: Binding(get: { model.description }, set: { model.describe($0) }),
                    axis: .vertical)
                    .lineLimit(5...12)
                    .accessibilityIdentifier("bug-report-text")
            }
            attachmentsSection
            logsSection
            if model.teamOnly {
                Section {
                    Text("kernel.bugReport.teamOnlyLine").font(.subheadline).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("bug-report-team-only")
                }
            } else if model.forwardingAvailable {
                Section {
                    Toggle("kernel.bugReport.forward", isOn: Binding(get: { model.forward }, set: { model.setForward($0) }))
                        .accessibilityIdentifier("bug-report-forward")
                }
            }
            if model.previewed { forwardSection }
            if model.teamOnly && !model.drafts.isEmpty { draftsSection }
        }
    }

    // ---- attachments -------------------------------------------------------------------

    private var attachmentsSection: some View {
        Section {
            ForEach(Array(model.attachments.enumerated()), id: \.element.id) { index, file in
                HStack {
                    Label { Text(verbatim: file.name).lineLimit(1) } icon: { Image(systemName: "doc") }
                    Spacer()
                    Text(verbatim: ByteCountFormatter.string(fromByteCount: Int64(file.bytes.count), countStyle: .file))
                        .font(.footnote).foregroundStyle(.secondary)
                    Button {
                        model.remove(at: index)
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary).frame(minWidth: 44, minHeight: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("kernel.bugReport.removeFile"))
                    .accessibilityIdentifier("bug-report-remove-\(index)")
                }
            }
            Menu {
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button { showCamera = true } label: { Label("native.conversation.camera", systemImage: "camera") }
                }
                Button { showPhotos = true } label: { Label("native.bugReport.attachPhoto", systemImage: "photo.on.rectangle") }
                Button { showFiles = true } label: { Label("native.bugReport.attachFile", systemImage: "folder") }
            } label: {
                Label("kernel.bugReport.attach", systemImage: "paperclip")
            }
            .accessibilityIdentifier("bug-report-attach")
            if let refusal = model.refusal {
                Text(verbatim: refusal.message).font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("bug-report-refusal")
            }
        } footer: {
            Text("kernel.bugReport.attachHint")
        }
    }

    // ---- what it sends -----------------------------------------------------------------

    private var logsSection: some View {
        Section {
            Text("kernel.bugReport.logsNotice")
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                withAnimation { showAttached.toggle() }
            } label: {
                HStack {
                    Text("native.bugReport.showAttached")
                    Spacer()
                    Image(systemName: showAttached ? "chevron.down" : "chevron.forward").foregroundStyle(.tertiary)
                }
                .contentShape(Rectangle())
            }
            .accessibilityIdentifier("bug-report-show-attached")
            if showAttached {
                VStack(alignment: .leading, spacing: 6) {
                    Text("native.bugReport.deviceTitle").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    deviceLine("native.bugReport.appVersion", model.device.appVersion)
                    deviceLine("native.bugReport.coreVersion", model.device.coreVersion)
                    deviceLine("native.bugReport.iosVersion", model.device.osVersion)
                    deviceLine("native.bugReport.deviceModel", model.device.deviceModel)
                    deviceLine("native.bugReport.server", model.device.serverHost)
                    Divider()
                    if model.clientLogs.isEmpty {
                        Text("native.bugReport.noLogs").font(.footnote).foregroundStyle(.secondary)
                    }
                    ForEach(Array(model.clientLogs.enumerated()), id: \.offset) { _, line in
                        Text(verbatim: line).font(.caption2.monospaced()).textSelection(.enabled)
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("bug-report-attached")
            }
        }
    }

    private func deviceLine(_ label: LocalizedStringKey, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label).font(.footnote).foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Text(verbatim: value).font(.footnote).multilineTextAlignment(.trailing)
        }
    }

    // ---- forward preview ---------------------------------------------------------------

    @ViewBuilder
    private var forwardSection: some View {
        Section {
            Toggle("kernel.bugReport.forwardEmail", isOn: Binding(get: { model.includeEmail }, set: { model.setIncludeEmail($0) }))
                .disabled(model.teamOnly)
                .accessibilityIdentifier("bug-report-email")
            ForEach(Array(model.attachments.enumerated()), id: \.element.id) { index, file in
                Toggle(isOn: Binding(get: { model.forwardIndexes.contains(index) }, set: { model.setForwardFile(index, $0) })) {
                    Text(verbatim: file.name).lineLimit(1)
                }
                .accessibilityIdentifier("bug-report-forward-file-\(index)")
            }
            if model.previewLoading {
                HStack { ProgressView(); Text("kernel.bugReport.forwardPreviewLoading").foregroundStyle(.secondary) }
                    .accessibilityIdentifier("bug-report-preview-loading")
            } else if model.previewFailed {
                HStack {
                    Text("kernel.bugReport.forwardPreviewFailed").font(.footnote).foregroundStyle(.secondary)
                    Spacer()
                    Button("native.kit.retry") { model.retryPreview() }
                }
                .accessibilityIdentifier("bug-report-preview-failed")
            } else if let preview = model.preview {
                ForwardContentView(content: preview.content)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("bug-report-preview")
                Text("kernel.bugReport.forwardEnvelopeNote").font(.footnote).foregroundStyle(.secondary)
            }
        } header: {
            Text("kernel.bugReport.forwardPreviewTitle")
        }
    }

    // ---- the agent's drafts ------------------------------------------------------------

    private var draftsSection: some View {
        Section {
            ForEach(model.drafts) { draft in
                VStack(alignment: .leading, spacing: 8) {
                    Text("kernel.bugReport.draftTitle").font(.subheadline.weight(.semibold))
                    Text("kernel.bugReport.draftHelp").font(.footnote).foregroundStyle(.secondary)
                    ForwardContentView(content: draft.content)
                    Button {
                        Task { await model.sendDraft(draft) }
                    } label: {
                        Text("kernel.bugReport.draftSend").frame(minHeight: 36)
                    }
                    .buttonStyle(.glassProminent)
                    .tint(LiaisonColor.accent)
                    .disabled(model.sendingDrafts.contains(draft.draftId))
                    .accessibilityIdentifier("bug-report-draft-send-\(draft.draftId)")
                }
                .padding(.vertical, 4)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("bug-report-draft-\(draft.draftId)")
            }
        } header: {
            Text("kernel.bugReport.draftsTitle")
        }
    }
}

/// Every field a forwarded or prepared report carries: what the card shows is all it sends.
struct ForwardContentView: View {
    let content: ForwardContent

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            field("kernel.bugReport.draftFieldReport", content.description)
            field("kernel.bugReport.draftFieldPage", content.page)
            field("kernel.bugReport.draftFieldSentFrom", content.userAgent)
            if let email = content.reporterEmail { field("kernel.bugReport.draftFieldReporter", email) }
            if !content.files.isEmpty {
                field("kernel.bugReport.draftFieldAttachments", content.files.map { f in
                    "\(f.filename) (\(ByteCountFormatter.string(fromByteCount: Int64(f.sizeBytes), countStyle: .file)))"
                }.joined(separator: "\n"))
            }
            if !content.notSent.isEmpty { field("kernel.bugReport.draftFieldNotSent", content.notSent.joined(separator: "\n")) }
            if !content.serverErrors.isEmpty {
                field("kernel.bugReport.draftFieldServerErrors", content.serverErrors.map { e in
                    String(format: String(localized: "native.bugReport.serverErrorLine"), e.signature, "\(e.count)")
                }.joined(separator: "\n"))
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text("kernel.bugReport.draftFieldLogs").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    if content.logsTruncated {
                        Text("kernel.bugReport.draftLogsTruncated").font(.caption).foregroundStyle(.secondary)
                    }
                }
                if content.logs.isEmpty {
                    Text("native.bugReport.noLogs").font(.caption).foregroundStyle(.secondary)
                }
                ForEach(Array(content.logs.enumerated()), id: \.offset) { _, line in
                    Text(verbatim: line).font(.caption2.monospaced()).textSelection(.enabled)
                }
            }
        }
    }

    private func field(_ label: LocalizedStringKey, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            Text(verbatim: value).font(.footnote).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
    }
}
