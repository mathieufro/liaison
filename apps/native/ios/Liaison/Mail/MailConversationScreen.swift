// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import UniformTypeIdentifiers
@preconcurrency import LiaisonCore

/// One conversation (charter `app-tab:mail:conversation`), opened from the list, a link or a
/// notification: the messages, older ones on demand, reply / reply all / forward, star,
/// archive, trash, mark unread; remote images only through the server's proxy.
struct MailConversationScreen: View {
    let app: AppModel
    let conversationId: String
    @State private var model: MailConversationModel?

    var body: some View {
        Group {
            if let model {
                MailConversationView(app: app, model: model)
            } else {
                ProgressView().accessibilityIdentifier("mail.conversation.loading")
            }
        }
        .task {
            guard model == nil, let mail = app.mail else { return }
            let made = MailConversationModel(
                conversationId: conversationId, service: mail.service, mailbox: mail.mailbox,
                isOffline: { [weak app] in app?.isOffline ?? false })
            model = made
            // The mailbox state is read before the messages: the downgrade check runs on them.
            await mail.mailbox.load()
            await made.open()
        }
    }
}

/// A file the save dialog writes where the person chose (never into the app's own storage). It
/// holds its own buffer, which the screen wipes once the dialog closes or the mailbox locks.
private struct ExportedFile: FileDocument {
    static let readableContentTypes: [UTType] = [.data]
    let bytes: SecretBytes

    init(bytes: SecretBytes) { self.bytes = bytes }
    init(configuration: ReadConfiguration) throws { bytes = SecretBytes(copying: configuration.file.regularFileContents ?? Data()) }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: bytes.data) }
}

private struct MailConversationView: View {
    let app: AppModel
    @Bindable var model: MailConversationModel
    @State private var sheet: MailSheet?
    @State private var export: (file: ExportedFile, name: String, type: UTType)?
    @State private var exporting = false
    /// Whether the subject heading is on screen: the bar shows the subject only once it is not.
    @State private var headingVisible = true
    /// The messages whose full recipient list is shown ("To:" is one line until tapped).
    @State private var recipientsShown: Set<String> = []
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    private var mailbox: MailboxModel { model.mailbox }
    init(app: AppModel, model: MailConversationModel) {
        self.app = app
        self.model = model
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                content
            }
            .padding(16)
        }
        .addOnSlot("mail:conversation:banner")
        // As in Mail: the subject is the page's heading; the bar repeats it only once the
        // heading has scrolled away.
        .navigationTitle(Text(verbatim: headingVisible ? "" : (model.subject ?? "")))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .onChange(of: mailbox.epoch) { _, _ in
            dropExport()
            Task { await model.mailboxChanged() }
        }
        .onChange(of: mailbox.status) { _, status in
            if status != .unlocked { dropExport() }
            Task { await model.mailboxChanged() }
        }
        .onChange(of: model.closed) { _, closed in if closed { dismiss() } }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .unlock: MailboxUnlockSheet(mailbox: mailbox)
            case .alarm: MailboxAlarmSheet(mailbox: mailbox)
            case .compose(let start):
                MailComposeSheet(service: model.service, mailbox: mailbox, start: start, isOffline: { [weak app] in app?.isOffline ?? false }) { _ in
                    Task { await model.open() }
                }
            }
        }
        .fileExporter(
            isPresented: $exporting, document: export?.file, contentType: export?.type ?? .data, defaultFilename: export?.name
        ) { _ in
            // The bytes leave memory once written (or the dialog is dismissed).
            dropExport()
        }
        .overlay(alignment: .bottom) {
            if let text = model.notice?.text ?? (model.attachmentFailed ? String(localized: "native.mail.attachmentFailed") : nil) {
                ToastView(message: ToastMessage(text: text, systemImage: "exclamationmark.circle"), id: "mail.notice") { model.clearNotice() }
                    .padding(.bottom, 8)
                    .task {
                        try? await Task.sleep(for: .seconds(4))
                        model.clearNotice()
                    }
            }
        }
        // Covered whatever the mailbox's state, as on Android: opened text, a decrypted file in
        // the save dialog, or a plain message all stay out of the app switcher and recordings.
        .mailPrivacy(true)
        .accessibilityIdentifier("mail.conversation")
    }

    /// The decrypted file waiting in the save dialog: zeroed and gone (a Lock, the dialog closing).
    private func dropExport() {
        export?.file.bytes.wipe()
        export = nil
        exporting = false
    }

    @ViewBuilder
    private var content: some View {
        if let messages = model.messages {
            if !mailbox.snapshot.findings.isEmpty || mailbox.status == .locked && messages.contains(where: \.isSealed) {
                VStack(alignment: .leading, spacing: 12) {
                    MailboxBanner(mailbox: mailbox, jobs: .none, onUnlock: { sheet = .unlock }, onAlarm: { sheet = .alarm })
                }
                .padding(12)
                .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 16))
            }
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: model.subject ?? (model.row?.isSealed == true ? String(localized: "native.mail.lockedRow") : String(localized: "mail.noSubject")))
                    .font(.title3.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("mail.conversation.subject")
                    .onScrollVisibilityChange(threshold: 0.01) { headingVisible = $0 }
                let labels = MailLabels.shared.visible(labels: model.row?.labels ?? [])
                if !labels.isEmpty {
                    FlowLayout(spacing: 6) {
                        ForEach(labels, id: \.self) { Pill(text: $0) }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("mail.conversation.labels")
                }
            }
            // The apps' panels, folded into one row under the header (D35 #12).
            AddOnSlotCards(slot: "mail:conversation:banner", entityId: model.conversationId, hostKey: "mailConversationId", collapsed: true, boxed: true)
            if model.olderCursor != nil {
                Button("native.mail.olderMessages") { Task { await model.loadOlder() } }
                    .disabled(model.loadingOlder)
                    .accessibilityIdentifier("mail.conversation.older")
            }
            ForEach(messages) { message in
                messageCard(message)
            }
        } else if model.failure != nil {
            if model.forbidden {
                EmptyState(title: "mail.conversationUnavailable", systemImage: "lock", id: "mail.conversation.forbidden")
            } else {
                ErrorState(title: "mail.conversationLoadFailed", id: "mail.conversation.failed") { Task { await model.open() } }
            }
        } else {
            ProgressView().frame(maxWidth: .infinity)
        }
    }

    private func messageCard(_ m: MailMessageItem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            senderRow(m)
            if let sentBy = m.sentBy, !sentBy.isEmpty {
                Text(String(format: String(localized: "native.mail.sentBy"), sentBy))
                    .font(.caption).foregroundStyle(.secondary)
                    .accessibilityIdentifier("mail.message.sentBy")
            }
            body(of: m)
            if !m.attachments.filter({ !$0.inline }).isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(m.attachments.filter { !$0.inline }) { file in
                        Button {
                            Task { await save(file) }
                        } label: {
                            HStack {
                                Image(systemName: "paperclip")
                                Text(verbatim: file.filename).lineLimit(1)
                                Spacer()
                                if model.busyAttachment == file.id { ProgressView() }
                                Text(ByteCountFormatter.string(fromByteCount: file.sizeBytes, countStyle: .file))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .buttonStyle(.glass)
                        .disabled(model.busyAttachment != nil || (m.isSealed && !mailbox.isUnlocked))
                        .accessibilityIdentifier("mail.attachment.\(file.id)")
                    }
                }
            }
        }
        .padding(14)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 18))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mail.message.\(m.id)")
    }

    /// The sender as Mail shows it: avatar, name, time; "To:" folded to the first recipient
    /// until tapped. Nothing is cut: at accessibility sizes the time goes under the name.
    private func senderRow(_ m: MailMessageItem) -> some View {
        let name = m.from?.display ?? String(localized: "mail.unknownSender")
        return HStack(alignment: .top, spacing: 10) {
            Avatar(name: name, seed: m.from?.email ?? name, baseSize: 36)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
                    : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
                layout {
                    Text(verbatim: name)
                        .font(.headline)
                        .fixedSize(horizontal: false, vertical: true)
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                    if let at = m.sentAt {
                        Text(verbatim: ShortTime.string(at))
                            .font(.subheadline)
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                            .accessibilityLabel(Text(at, format: .dateTime.day().month().hour().minute()))
                    }
                }
                if !m.to.isEmpty { recipients(m) }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("mail.message.sender")
    }

    @ViewBuilder
    private func recipients(_ m: MailMessageItem) -> some View {
        let all = m.to + m.cc
        let shown = recipientsShown.contains(m.id)
        let line: String = {
            if shown || all.count == 1 { return all.map(\.display).joined(separator: ", ") }
            let more = String.localizedStringWithFormat(NSLocalizedString("native.mail.moreRecipients", comment: ""), all.count - 1)
            return (all.first?.display ?? "") + ", " + more
        }()
        let text = Text(verbatim: String(localized: "mail.to2") + " " + line)
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        if all.count > 1 {
            Button {
                if shown { recipientsShown.remove(m.id) } else { recipientsShown.insert(m.id) }
            } label: {
                text.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text(LocalizedStringKey(shown ? "native.mail.hideRecipients" : "native.mail.showRecipients")))
            .accessibilityIdentifier("mail.message.recipients")
        } else {
            text.accessibilityIdentifier("mail.message.recipients")
        }
    }

    @ViewBuilder
    private func body(of m: MailMessageItem) -> some View {
        if m.isSealed && model.opened[m.id] == nil {
            if model.unopenable.contains(m.id) {
                Label("native.mail.unopenable", systemImage: "exclamationmark.lock")
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("mail.message.unopenable")
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    Label("native.mail.lockedBody", systemImage: "lock").foregroundStyle(.secondary)
                    if mailbox.status == .locked {
                        SecondaryButton(title: "kernel.mailboxEncryption.unlock.submit", systemImage: "lock.open", id: "mail.message.unlock") {
                            sheet = .unlock
                        }
                    }
                }
                .accessibilityIdentifier("mail.message.locked")
            }
        } else if let html = model.html(m), !html.isEmpty {
            let allowed = model.imagesAllowed(m)
            if !allowed && MailContent.shared.remoteImageCount(html: html) > 0 {
                VStack(alignment: .leading, spacing: 6) {
                    Text("mail.imagesFromThisSenderAreHidden").font(.footnote).foregroundStyle(.secondary)
                    HStack {
                        Button("mail.loadImages") { model.showImages(m.id) }
                            .accessibilityIdentifier("mail.message.showImages")
                        Button("mail.alwaysForThisSender") { Task { await model.alwaysShowImages(m) } }
                            .accessibilityIdentifier("mail.message.alwaysImages")
                    }
                    .buttonStyle(.glass)
                    .font(.footnote)
                }
            }
            MailWebView(html: html, imagesAllowed: allowed, attachments: m.attachments, service: model.service)
                .accessibilityLabel(Text("mail.emailMessageBody"))
        } else if let text = model.text(m), !text.isEmpty {
            Text(verbatim: text)
                .font(.body)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("mail.message.text")
        } else {
            Text("mail.noContent").foregroundStyle(.secondary)
        }
    }

    private func save(_ file: MailAttachmentItem) async {
        await model.attachment(file) { bytes in
            // The model wipes its buffer when this returns: the dialog keeps a copy of its own.
            export = (ExportedFile(bytes: bytes.copy()), file.filename, UTType(mimeType: file.mimeType) ?? .data)
            exporting = true
        }
    }

    private var lastMessage: MailMessageItem? { model.messages?.last }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if let row = model.row, model.abilities.write {
            ToolbarItemGroup(placement: .bottomBar) {
                Button {
                    if let start = composeStart(.reply) { sheet = .compose(start) }
                } label: { Label("mail.reply2", systemImage: "arrowshape.turn.up.left") }
                    .accessibilityIdentifier("mail.conversation.reply")
                Menu {
                    Button("mail.replyAll", systemImage: "arrowshape.turn.up.left.2") {
                        if let start = composeStart(.replyAll) { sheet = .compose(start) }
                    }
                    .accessibilityIdentifier("mail.conversation.replyAll")
                    Button("native.mail.forward", systemImage: "arrowshape.turn.up.right") {
                        if let start = composeStart(.forward) { sheet = .compose(start) }
                    }
                    .accessibilityIdentifier("mail.conversation.forward")
                } label: { Label("native.mail.forward", systemImage: "arrowshape.turn.up.right") }
                    .accessibilityIdentifier("mail.conversation.more")
                Spacer()
                Button {
                    Task { await model.star(!row.isStarred) }
                } label: { Label(row.isStarred ? "mail.unstar" : "mail.star", systemImage: row.isStarred ? "star.fill" : "star") }
                    .accessibilityIdentifier("mail.conversation.star")
                if row.status == "trashed" || row.status == "archived" {
                    Button { Task { await model.restore() } } label: { Label("native.mail.restore", systemImage: "tray.and.arrow.up") }
                        .accessibilityIdentifier("mail.conversation.restore")
                } else {
                    Button { Task { await model.archive() } } label: { Label("mail.archive", systemImage: "archivebox") }
                        .accessibilityIdentifier("mail.conversation.archive")
                }
                Menu {
                    Button("mail.markUnread", systemImage: "envelope.badge") { Task { await model.markRead(false) } }
                        .accessibilityIdentifier("mail.conversation.unread")
                    if row.status != "trashed" {
                        Button("native.mail.moveToTrash", systemImage: "trash", role: .destructive) { Task { await model.trash() } }
                            .accessibilityIdentifier("mail.conversation.trash")
                    }
                    if mailbox.isUnlocked {
                        Button("native.mail.lock", systemImage: "lock") { Task { await mailbox.lock() } }
                    }
                } label: { Label("native.mail.folders", systemImage: "ellipsis.circle") }
                    .accessibilityIdentifier("mail.conversation.menu")
            }
        }
    }

    /// The composer's start: recipients, subject, the quoted original (the text the screen shows).
    private func composeStart(_ mode: ComposeMode) -> ComposeStart? {
        guard let row = model.row else { return nil }
        let last = lastMessage
        let header = [last?.from?.display, last?.sentAt.map { $0.formatted(date: .abbreviated, time: .shortened) }]
            .compactMap { $0 }.joined(separator: ", ")
        let quoted = last.map { MailContent.shared.quote(header: header, text: model.text($0)) } ?? ""
        let me = model.account?.email.lowercased()
        let replyTo: [MailAddressItem] = {
            guard let last else { return [] }
            if last.direction == "outbound" { return last.to }
            return last.from.map { [$0] } ?? []
        }()
        switch mode {
        case .forward:
            return ComposeStart(
                mode: .forward, accountId: row.accountId, subject: LiaisonCore.MailClient.companion.forwardSubject(subject: model.subject),
                body: quoted)
        case .reply, .replyAll, .new:
            var cc: [MailAddressItem] = []
            if mode == .replyAll, let last {
                cc = (last.to + last.cc).filter { $0.email.lowercased() != me && !replyTo.contains($0) }
            }
            return ComposeStart(
                mode: mode, accountId: row.accountId, to: MailAddresses.line(replyTo), cc: MailAddresses.line(cc),
                subject: LiaisonCore.MailClient.companion.replySubject(subject: model.subject), body: quoted,
                conversationId: row.id, replyToMessageId: last?.id)
        }
    }
}
