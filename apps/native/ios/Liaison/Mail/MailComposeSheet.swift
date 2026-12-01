// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UniformTypeIdentifiers

/// The composer (charter `app-tab:mail:compose`): new message, reply, reply all, forward, with
/// files. A Form, so the keyboard never hides the field being typed in; Send in the toolbar.
struct MailComposeSheet: View {
    @State private var model: MailComposeModel
    let mailbox: MailboxModel
    let onSent: (String?) -> Void
    @State private var showCc = false
    @State private var picking = false
    @State private var confirmDiscard = false
    @Environment(\.dismiss) private var dismiss

    init(service: MailService, mailbox: MailboxModel, start: ComposeStart, isOffline: @escaping () -> Bool, onSent: @escaping (String?) -> Void) {
        _model = State(initialValue: MailComposeModel(service: service, start: start, isOffline: isOffline))
        self.mailbox = mailbox
        self.onSent = onSent
        _showCc = State(initialValue: !start.cc.isEmpty)
    }

    private var hasText: Bool { !model.body.isEmpty || !model.subject.isEmpty || !model.files.isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                // What stopped the send shows where the eye is, above the message.
                if let error = model.error {
                    Section {
                        Text(verbatim: error.text).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("mail.composer.error")
                    }
                }
                if model.maybeSent {
                    Section {
                        Text("mail.sendOutcomeUnknown").fixedSize(horizontal: false, vertical: true)
                        Button("native.mail.sendAgain") { Task { await model.sendAgain() } }
                            .accessibilityIdentifier("mail.composer.sendAgain")
                    }
                    .accessibilityIdentifier("mail.composer.maybeSent")
                }
                if model.accounts.count > 1 {
                    Picker("mail.from", selection: Binding(get: { model.accountId ?? "" }, set: { model.setAccount($0) })) {
                        ForEach(model.accounts) { Text(verbatim: $0.email).tag($0.id) }
                    }
                    .accessibilityIdentifier("mail.composer.from")
                }
                Section {
                    field("mail.to", text: $model.to, id: "mail.composer.to")
                    if showCc {
                        field("mail.cc", text: $model.cc, id: "mail.composer.cc")
                        field("mail.bcc", text: $model.bcc, id: "mail.composer.bcc")
                    } else {
                        Button("mail.ccBcc") { showCc = true }.accessibilityIdentifier("mail.composer.showCc")
                    }
                    TextField("mail.subject", text: $model.subject)
                        .accessibilityIdentifier("mail.composer.subject")
                }
                if let check = model.check, check.commercial || check.refusal != nil || check.line != nil {
                    Section {
                        if let refusal = check.refusal {
                            Text(verbatim: refusal).foregroundStyle(.red)
                        }
                        if check.commercial {
                            Text("mail.commercialFooter.composerNote").font(.footnote)
                            ForEach(check.footerLines, id: \.self) { Text(verbatim: $0).font(.footnote).foregroundStyle(.secondary) }
                        }
                        if let line = check.line { Text(verbatim: line).font(.footnote).foregroundStyle(.secondary) }
                    }
                    .accessibilityIdentifier("mail.composer.commercial")
                }
                Section {
                    TextEditor(text: $model.body)
                        .frame(minHeight: 180)
                        .accessibilityLabel(Text("mail.emailMessageBody"))
                        .accessibilityIdentifier("mail.composer.body")
                }
                Section {
                    ForEach(model.files) { file in
                        HStack {
                            Image(systemName: file.failed ? "exclamationmark.triangle" : "doc")
                                .foregroundStyle(file.failed ? .red : .accentColor)
                            Text(verbatim: file.name).lineLimit(1)
                            Spacer()
                            if file.uploading || file.removing { ProgressView() }
                            Button {
                                Task { await model.remove(file.id) }
                            } label: {
                                Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                            .disabled(file.removing)
                            .accessibilityLabel(Text(String(format: String(localized: "native.mail.removeFile"), file.name)))
                            .accessibilityIdentifier("mail.composer.remove.\(file.id)")
                        }
                        .accessibilityIdentifier("mail.composer.file.\(file.id)")
                    }
                    Button("native.mail.attach", systemImage: "paperclip") { picking = true }
                        .accessibilityIdentifier("mail.composer.attach")
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("mail.discard") {
                        if hasText { confirmDiscard = true } else { close() }
                    }
                    .accessibilityIdentifier("mail.composer.discard")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await model.send() }
                    } label: {
                        if model.sending { ProgressView() } else { Label("native.mail.send", systemImage: "paperplane.fill") }
                    }
                    .disabled(model.busy || model.sent)
                    .accessibilityIdentifier("mail.composer.send")
                }
            }
            .confirmationDialog("mail.discard", isPresented: $confirmDiscard) {
                Button("mail.discard", role: .destructive) { close() }
                    .accessibilityIdentifier("mail.composer.discardConfirm")
            }
            .fileImporter(isPresented: $picking, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
                guard case .success(let urls) = result else { return }
                for url in urls { attach(url) }
            }
        }
        .task {
            model.onSent = { id in
                onSent(id)
                dismiss()
            }
            await model.loadAccounts()
        }
        .interactiveDismissDisabled(hasText && !model.sent)
        // Always covered, as on Android: a reply quotes opened text, and the quote stays in the
        // field after a Lock (the app lock locks the mailbox, not the draft).
        .mailPrivacy(true)
        .accessibilityIdentifier("mail.composer")
    }

    private var title: LocalizedStringKey {
        switch model.mode {
        case .new: "mail.newEmail"
        case .reply: "mail.reply2"
        case .replyAll: "mail.replyAll"
        case .forward: "native.mail.forward"
        }
    }

    private func field(_ label: LocalizedStringKey, text: Binding<String>, id: String) -> some View {
        TextField(label, text: text)
            .keyboardType(.emailAddress)
            .textContentType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .accessibilityIdentifier(id)
    }

    private func attach(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else {
            model.error = .uploadFailed
            return
        }
        let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        model.attach(MailPickedFile(filename: url.lastPathComponent, mimeType: type, data: data))
    }

    private func close() {
        Task { await model.discard() }
        dismiss()
    }
}
