// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import SwiftUI

/// Mail (charter `app-tab:mail:inbox`): the folders, the list with paging and search, the
/// private mailbox's line, and Compose.
struct MailScreen: View {
    let app: AppModel
    @State private var model: MailListModel?

    var body: some View {
        Group {
            if let model {
                MailListView(app: app, model: model)
            } else {
                ProgressView().accessibilityIdentifier("mail.loading")
            }
        }
        .task {
            guard model == nil, let mail = app.mail else { return }
            let made = MailListModel(service: mail.service, mailbox: mail.mailbox, isOffline: { [weak app] in app?.isOffline ?? false })
            model = made
            await made.start()
        }
    }
}

/// What the list shows over itself.
enum MailSheet: Identifiable {
    case unlock
    case alarm
    case compose(ComposeStart)

    var id: String {
        switch self {
        case .unlock: "unlock"
        case .alarm: "alarm"
        case .compose(let start): "compose-\(start.mode.rawValue)-\(start.replyToMessageId ?? "")"
        }
    }
}

private struct MailListView: View {
    let app: AppModel
    @Bindable var model: MailListModel
    @State private var sheet: MailSheet?
    @State private var query = ""

    private var mailbox: MailboxModel { model.mailbox }

    var body: some View {
        List {
            if mailbox.status == .locked || mailbox.status == .unlocked || !mailbox.snapshot.findings.isEmpty {
                Section {
                    MailboxBanner(
                        mailbox: mailbox, jobs: model.jobs, onUnlock: { sheet = .unlock }, onAlarm: { sheet = .alarm })
                }
            }
            content
        }
        .listStyle(.insetGrouped)
        .navigationTitle(Text(verbatim: folderTitle(model.folder)))
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: Text("mail.searchConversations"))
        .onChange(of: query) { _, text in model.search(text) }
        .refreshable {
            // The mailbox's mode can change elsewhere (made transparent or private on the web):
            // the unlock banner follows it (P8-F40).
            await model.mailbox.load()
            await model.reload()
            await model.loadJobs()
        }
        .toolbar {
            ToolbarItem(placement: .principal) { folderMenu }
            if model.abilities.write {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        sheet = .compose(ComposeStart(mode: .new))
                    } label: {
                        Label("mail.compose", systemImage: "square.and.pencil")
                    }
                    .accessibilityIdentifier("mail.compose")
                }
            }
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                await model.refreshRunningJobs()
            }
        }
        .onChange(of: mailbox.epoch) { _, _ in Task { await model.mailboxChanged() } }
        .onChange(of: mailbox.status) { _, _ in Task { await model.mailboxChanged() } }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .unlock: MailboxUnlockSheet(mailbox: mailbox)
            case .alarm: MailboxAlarmSheet(mailbox: mailbox)
            case .compose(let start):
                MailComposeSheet(service: model.service, mailbox: mailbox, start: start, isOffline: { [weak app] in app?.isOffline ?? false }) { conversationId in
                    Task { await model.reload() }
                    _ = conversationId
                }
            }
        }
        .overlay(alignment: .bottom) {
            if let notice = model.notice {
                ToastView(message: ToastMessage(text: notice.text, systemImage: "exclamationmark.circle"), id: "mail.notice") {
                    model.notice = nil
                }
                .padding(.bottom, 8)
                .task {
                    try? await Task.sleep(for: .seconds(4))
                    model.notice = nil
                }
            }
        }
        .mailPrivacy(model.showsPlaintext)
        .accessibilityIdentifier("mail.list")
    }

    @ViewBuilder
    private var content: some View {
        if let rows = model.shown {
            if rows.isEmpty {
                if model.isSearch && model.searchFailed {
                    Section { Text("native.mail.searchFailed").foregroundStyle(.secondary).accessibilityIdentifier("mail.searchFailed") }
                } else if model.failure == nil {
                    EmptyState(
                        title: model.isSearch ? "mail.noMatchingConversations" : "mail.noConversations", systemImage: "tray",
                        id: "mail.empty")
                        .listRowBackground(Color.clear)
                }
            } else {
                Section {
                    ForEach(rows) { row in
                        rowLink(row)
                            .onAppear {
                                if row.id == rows.last?.id { Task { await model.loadMore() } }
                            }
                    }
                    if model.loadingMore {
                        ProgressView().frame(maxWidth: .infinity).accessibilityIdentifier("mail.loadingMore")
                    } else if model.loadMoreFailed {
                        Button("native.mail.retry") { Task { await model.loadMore() } }
                            .accessibilityIdentifier("mail.loadMore.retry")
                    }
                }
                .accessibilityIdentifier("mail.rows")
            }
            if model.failure != nil && model.fromCache {
                Section {
                    Text("native.mail.loadFailed").font(.footnote).foregroundStyle(.secondary)
                }
            }
        } else if model.failure != nil {
            // A load that failed is never an empty folder.
            ErrorState(title: "native.mail.loadFailed", id: "mail.failed") { Task { await model.reload() } }
                .listRowBackground(Color.clear)
        } else {
            ProgressView().frame(maxWidth: .infinity).listRowBackground(Color.clear)
        }
    }

    private func rowLink(_ row: MailRowItem) -> some View {
        Button {
            app.select(.mailConversation(id: row.id), in: .mail, on: app.selectedTab)
        } label: {
            MailRowView(row: row, subject: model.subject(row), snippet: model.snippet(row), unlocked: mailbox.isUnlocked)
                .accessibilityIdentifier("mail.row.\(row.id)")
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            if model.abilities.write {
                if row.status == "trashed" {
                    Button("native.mail.restore", systemImage: "tray.and.arrow.up") { Task { await model.restore(row.id) } }
                } else {
                    Button("mail.archive", systemImage: "archivebox") { Task { await model.archive(row.id) } }
                        .tint(.indigo)
                    Button("native.mail.moveToTrash", systemImage: "trash", role: .destructive) { Task { await model.trash(row.id) } }
                }
            }
        }
        .swipeActions(edge: .leading) {
            if model.abilities.write {
                Button(row.isStarred ? "mail.unstar" : "mail.star", systemImage: row.isStarred ? "star.slash" : "star") {
                    Task { await model.star(row.id, !row.isStarred) }
                }
                .tint(.yellow)
                Button(row.isRead ? "mail.markUnread" : "mail.markRead", systemImage: row.isRead ? "envelope.badge" : "envelope.open") {
                    Task { await model.markRead(row.id, !row.isRead) }
                }
                .tint(.blue)
            }
        }
    }

    private var folderMenu: some View {
        Menu {
            Picker("native.mail.folders", selection: Binding(get: { model.folder }, set: { f in Task { await model.select(f) } })) {
                ForEach(MailFolderKey.fixed, id: \.self) { folder in
                    Label(folderTitle(folder), systemImage: folder.systemImage).tag(folder)
                }
                ForEach(model.accounts) { account in
                    Label(account.title, systemImage: account.isPrivate ? "lock" : "at").tag(MailFolderKey.account(account.id))
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(verbatim: folderTitle(model.folder)).font(.headline).lineLimit(1)
                Image(systemName: "chevron.down").font(.caption.weight(.semibold))
            }
            .foregroundStyle(.primary)
        }
        .accessibilityLabel(Text("native.mail.folders"))
        .accessibilityIdentifier("mail.folders")
    }

    private func folderTitle(_ folder: MailFolderKey) -> String {
        switch folder {
        case .inbox: String(localized: "mail.inbox")
        case .assignedToMe: String(localized: "mail.assignedToMe")
        case .starred: String(localized: "mail.starred")
        case .sent: String(localized: "mail.sent")
        case .trash: String(localized: "mail.trash")
        case .account(let id): model.accounts.first { $0.id == id }?.title ?? String(localized: "mail.inbox")
        }
    }
}

/// One conversation row: sender, time, subject and snippet (the opened ones for a private
/// mailbox), labels, star; "Encrypted message" while locked.
struct MailRowView: View {
    let row: MailRowItem
    let subject: String?
    let snippet: String?
    let unlocked: Bool

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            UnreadDot().opacity(row.isRead ? 0 : 1)
                .padding(.top, 7)
                .accessibilityHidden(row.isRead)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(verbatim: row.sender ?? String(localized: "mail.unknownSender"))
                        .font(.body.weight(row.isRead ? .regular : .semibold))
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    if row.isStarred {
                        Image(systemName: "star.fill").foregroundStyle(.yellow).font(.caption)
                            .accessibilityLabel(Text("mail.starred"))
                    }
                    if let at = row.lastMessageAt {
                        Text(at, format: .relative(presentation: .named)).font(.caption).foregroundStyle(.secondary)
                    }
                }
                if row.isSealed && subject == nil {
                    Label("native.mail.lockedRow", systemImage: "lock")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("mail.row.locked")
                } else {
                    Text(verbatim: subject?.isEmpty == false ? subject! : String(localized: "mail.noSubject"))
                        .font(.subheadline.weight(row.isRead ? .regular : .medium))
                        .lineLimit(1)
                    if let snippet, !snippet.isEmpty {
                        Text(verbatim: snippet).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                    }
                }
                let labels = MailLabels.shared.visible(labels: row.labels)
                if !labels.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(labels, id: \.self) { label in
                            Text(verbatim: label)
                                .font(.caption2.weight(.medium))
                                .padding(.horizontal, 6).padding(.vertical, 2)
                                .background(.quaternary, in: Capsule())
                        }
                    }
                    .accessibilityIdentifier("mail.conversation.labels")
                }
            }
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
