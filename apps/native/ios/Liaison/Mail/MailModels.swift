// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// A short line after an action: never "done" for a write that did not happen.
enum MailNotice: Equatable {
    case offline
    case failed

    var text: String {
        switch self {
        case .offline: String(localized: "native.mail.offlineWrite")
        case .failed: String(localized: "native.mail.actionFailed")
        }
    }
}

/// The mail list (charter app-tab:mail:inbox): a folder from the device cache first, then page
/// after page from the server as the person scrolls; search over the folder's accounts; star,
/// read, archive and trash with the row moving at once and coming back if the server refuses.
/// Sealed rows open in memory while the mailbox is unlocked and their text is dropped on lock.
@Observable
@MainActor
final class MailListModel {
    private(set) var folder: MailFolderKey = .inbox
    private(set) var accounts: [MailAccountItem] = []
    /// Nil until something (cache or server) is known.
    private(set) var rows: [MailRowItem]?
    private(set) var fromCache = false
    private(set) var loading = false
    /// The first page failed (never shown as "No conversations").
    private(set) var failure: CoreFailure?
    private(set) var nextCursor: String?
    private(set) var loadingMore = false
    private(set) var loadMoreFailed = false
    private(set) var searchText = ""
    private(set) var searchRows: [MailRowItem]?
    private(set) var searchFailed = false
    /// Subjects and snippets of sealed rows, opened in memory while unlocked. Never cached.
    private(set) var opened: [String: OpenedText] = [:]
    private(set) var abilities = MailAbilities.none
    private(set) var jobs = MailJobsItem.none
    var notice: MailNotice?

    @ObservationIgnored let service: MailService
    @ObservationIgnored let mailbox: MailboxModel
    @ObservationIgnored private let isOffline: () -> Bool
    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private var reloadTask: Task<Void, Never>?
    @ObservationIgnored private var generation = 0

    init(service: MailService, mailbox: MailboxModel, isOffline: @escaping () -> Bool = { false }) {
        self.service = service
        self.mailbox = mailbox
        self.isOffline = isOffline
    }

    var isSearch: Bool { !searchText.trimmingCharacters(in: .whitespaces).isEmpty }
    var shown: [MailRowItem]? { isSearch ? searchRows : rows }
    /// The list's cover (MSEC3-3, Android's rule): on while the mailbox is unlocked and while any
    /// opened subject or snippet is still held, so a Lock never uncovers text before it goes.
    var showsPlaintext: Bool { !opened.isEmpty || mailbox.showsPlaintext }
    var hasPrivateMailbox: Bool { accounts.contains { $0.personal && $0.isPrivate } || (rows ?? []).contains(where: \.isSealed) }
    var meId: String? { service.meId }

    func subject(_ row: MailRowItem) -> String? { row.isSealed ? opened[row.id]?.subject : row.subject }
    func snippet(_ row: MailRowItem) -> String? { row.isSealed ? opened[row.id]?.snippet : row.snippet }

    func start() async {
        abilities = await service.abilities()
        async let accountsLoad: Void = loadAccounts()
        async let list: Void = reload()
        await mailbox.load()
        await loadJobs()
        _ = await (accountsLoad, list)
    }

    func loadAccounts() async {
        if let fresh = try? await service.accounts() { accounts = fresh }
    }

    /// A private mailbox's client jobs (the banner says what waits and what failed).
    func loadJobs() async {
        guard mailbox.status == .locked || mailbox.status == .unlocked else { return }
        // Unknown is not "none": the last known count stays.
        if let fresh = try? await service.jobs() { jobs = fresh }
    }

    /// This phone's own runtime, read often while the list shows (no server call): the row
    /// follows the work as it runs, and falls back to the server's list once it stops.
    func refreshRunningJobs() async {
        if let here = mailbox.backend.runningJobs(), here.runningHere {
            jobs = here
        } else if jobs.runningHere {
            jobs = MailJobsItem(waiting: jobs.waiting, needsAttention: jobs.needsAttention)
            await loadJobs()
        }
    }

    func select(_ folder: MailFolderKey) async {
        guard folder != self.folder else { return }
        self.folder = folder
        rows = nil
        nextCursor = nil
        searchText = ""
        searchRows = nil
        await reload()
    }

    func reload() async {
        generation += 1
        let mine = generation
        let folder = folder
        if rows == nil, let cached = service.cachedRows(folder) {
            rows = cached
            fromCache = true
        }
        loading = true
        failure = nil
        defer { if mine == generation { loading = false } }
        do {
            let page = try await service.page(folder, cursor: nil)
            guard mine == generation else { return }
            rows = page.rows
            fromCache = false
            nextCursor = page.nextCursor
            loadMoreFailed = false
            await openSealed()
        } catch {
            guard mine == generation else { return }
            failure = error
        }
    }

    var hasMore: Bool { nextCursor != nil && !isSearch }

    /// The next page (followed to the end as the person scrolls).
    func loadMore() async {
        guard let cursor = nextCursor, !loadingMore, !isSearch else { return }
        let mine = generation
        loadingMore = true
        loadMoreFailed = false
        defer { loadingMore = false }
        do {
            let page = try await service.page(folder, cursor: cursor)
            guard mine == generation else { return }
            let known = Set((rows ?? []).map(\.id))
            rows = (rows ?? []) + page.rows.filter { !known.contains($0.id) }
            nextCursor = page.nextCursor
            await openSealed()
        } catch {
            loadMoreFailed = true
        }
    }

    /// A realtime mail event: one reload a moment later, however many arrive.
    func mailChanged() {
        reloadTask?.cancel()
        reloadTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            await self?.reload()
        }
    }

    func search(_ text: String) {
        searchText = text
        searchFailed = false
        searchTask?.cancel()
        guard isSearch else {
            searchRows = nil
            return
        }
        searchTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard let self, !Task.isCancelled else { return }
            do {
                let found = try await self.service.search(text, folder: self.folder, accounts: self.accounts)
                guard !Task.isCancelled, text == self.searchText else { return }
                self.searchRows = found
                await self.openSealed()
            } catch {
                guard text == self.searchText else { return }
                self.searchFailed = true
                if self.searchRows == nil { self.searchRows = [] }
            }
        }
    }

    /// The mailbox locked, unlocked or was wiped: text goes on lock, rows open on unlock.
    func mailboxChanged() async {
        if mailbox.isUnlocked {
            await openSealed()
        } else {
            opened = [:]
        }
    }

    private func openSealed() async {
        guard mailbox.isUnlocked else { return }
        let pending = ((rows ?? []) + (searchRows ?? [])).filter { $0.isSealed && opened[$0.id] == nil }
        for row in pending {
            // nil when locked meanwhile: nothing opened before a Lock lands after it.
            guard let text = await mailbox.openRow(row.id) else { continue }
            guard mailbox.isUnlocked else { return }
            opened[row.id] = text
        }
    }

    private func patch(_ id: String, _ change: (inout MailRowItem) -> Void) {
        if let i = rows?.firstIndex(where: { $0.id == id }) { change(&rows![i]) }
        if let i = searchRows?.firstIndex(where: { $0.id == id }) { change(&searchRows![i]) }
    }

    /// Whether a row stays in the open folder (the core's `MailFolder.holds`).
    func holds(_ row: MailRowItem) -> Bool {
        switch folder {
        case .inbox: return row.status == "open"
        case .account(let id): return row.accountId == id && row.status == "open"
        case .assignedToMe: return row.assignedTo == meId && row.status == "open"
        case .starred: return row.isStarred && row.status != "trashed"
        case .sent: return row.status != "trashed"
        case .trash: return row.status == "trashed"
        }
    }

    /// The conversation screen changed this row: kept in its folder only if it still belongs.
    func rowChanged(_ row: MailRowItem) {
        if holds(row) {
            patch(row.id) { $0 = row }
        } else {
            rows?.removeAll { $0.id == row.id }
        }
    }

    private func write(_ id: String, _ change: MailRowChange, _ apply: (inout MailRowItem) -> Void) async {
        guard !isOffline() else {
            notice = .offline
            return
        }
        guard var row = shown?.first(where: { $0.id == id }) else { return }
        let before = (rows, searchRows)
        apply(&row)
        if holds(row) {
            patch(id) { $0 = row }
        } else {
            rows?.removeAll { $0.id == id }
            if let i = searchRows?.firstIndex(where: { $0.id == id }) { searchRows![i] = row }
        }
        do {
            try await service.update(id, change)
        } catch {
            (rows, searchRows) = before
            notice = error == .offline ? .offline : .failed
        }
    }

    func star(_ id: String, _ starred: Bool) async { await write(id, .starred(starred)) { $0.isStarred = starred } }
    func markRead(_ id: String, _ read: Bool) async { await write(id, .read(read)) { $0.isRead = read } }
    func archive(_ id: String) async { await write(id, .status("archived")) { $0.status = "archived" } }
    func trash(_ id: String) async { await write(id, .status("trashed")) { $0.status = "trashed" } }
    func restore(_ id: String) async { await write(id, .status("open")) { $0.status = "open" } }
}

/// One conversation (charter app-tab:mail:conversation): the messages oldest first, older pages
/// on demand; a sealed message opens in memory once unlocked (and is dropped on lock); the
/// downgrade checks run over a private mailbox's messages, always, whatever opened the screen
/// (a push tap included: the accounts are read first when not known yet); read on open, star,
/// archive, trash, restore; remote images only through the server's proxy.
@Observable
@MainActor
final class MailConversationModel {
    let conversationId: String
    private(set) var row: MailRowItem?
    private(set) var account: MailAccountItem?
    private(set) var contactName: String?
    private(set) var messages: [MailMessageItem]?
    private(set) var loading = false
    private(set) var failure: CoreFailure?
    private(set) var olderCursor: String?
    private(set) var loadingOlder = false
    private(set) var opened: [String: OpenedText] = [:]
    private(set) var unopenable: Set<String> = []
    private(set) var imagesShown: Set<String> = []
    private(set) var busyAttachment: String?
    private(set) var attachmentFailed = false
    /// Archived or trashed from here: the screen goes back to the list.
    private(set) var closed = false
    private(set) var abilities = MailAbilities.none
    var notice: MailNotice?

    @ObservationIgnored let service: MailService
    @ObservationIgnored let mailbox: MailboxModel
    @ObservationIgnored private let isOffline: () -> Bool
    @ObservationIgnored private let knownAccounts: () -> [MailAccountItem]
    @ObservationIgnored private let onRowChanged: (MailRowItem) -> Void

    init(
        conversationId: String, service: MailService, mailbox: MailboxModel, isOffline: @escaping () -> Bool = { false },
        accounts: @escaping () -> [MailAccountItem] = { [] }, onRowChanged: @escaping (MailRowItem) -> Void = { _ in }
    ) {
        self.conversationId = conversationId
        self.service = service
        self.mailbox = mailbox
        self.isOffline = isOffline
        knownAccounts = accounts
        self.onRowChanged = onRowChanged
    }

    var forbidden: Bool {
        if case .rejected(let status, _) = failure { return status == 403 || status == 404 }
        return false
    }

    /// The subject as the person reads it: the opened one for a private mailbox.
    var subject: String? {
        let last = messages?.last
        if let last, last.isSealed { return opened[last.id]?.subject }
        return row?.isSealed == true ? nil : (row?.subject ?? last?.subject)
    }

    func text(_ m: MailMessageItem) -> String? { m.isSealed ? opened[m.id]?.textBody : m.textBody }
    func html(_ m: MailMessageItem) -> String? { m.isSealed ? opened[m.id]?.htmlBody : m.htmlBody }

    func imagesAllowed(_ m: MailMessageItem) -> Bool {
        if imagesShown.contains(m.id) { return true }
        guard let domain = Self.senderDomain(m.from) else { return false }
        return account?.allowedImageDomains.contains { $0.caseInsensitiveCompare(domain) == .orderedSame } == true
    }

    static func senderDomain(_ from: MailAddressItem?) -> String? {
        guard let email = from?.email, let at = email.lastIndex(of: "@") else { return nil }
        let domain = email[email.index(after: at)...].lowercased()
        return domain.isEmpty ? nil : domain
    }

    func open() async {
        loading = true
        failure = nil
        defer { loading = false }
        abilities = await service.abilities()
        do {
            let thread = try await service.conversation(conversationId, olderCursor: nil)
            row = thread.row
            contactName = thread.contactName
            messages = thread.messages
            olderCursor = thread.olderCursor
            account = await accountOf(thread.row.accountId)
            await openSealed()
            await verify()
            if !thread.row.isRead && !isOffline() { await markRead(true, quiet: true) }
        } catch {
            failure = error
        }
    }

    /// The row's account: from the list when it knows it, else read now (a push tap or a link
    /// opens this screen before any list): the downgrade check never runs without it.
    private func accountOf(_ id: String) async -> MailAccountItem? {
        if let known = knownAccounts().first(where: { $0.id == id }) { return known }
        for attempt in 0..<3 {
            if let fresh = try? await service.accounts(), let found = fresh.first(where: { $0.id == id }) { return found }
            if attempt < 2 { try? await Task.sleep(for: .milliseconds(500)) }
        }
        return nil
    }

    func loadOlder() async {
        guard let cursor = olderCursor, !loadingOlder else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        do {
            let thread = try await service.conversation(conversationId, olderCursor: cursor)
            let known = Set((messages ?? []).map(\.id))
            messages = (thread.messages.filter { !known.contains($0.id) } + (messages ?? []))
                .sorted { ($0.sentAt ?? .distantPast) < ($1.sentAt ?? .distantPast) }
            olderCursor = thread.olderCursor
            await openSealed()
            await verify()
        } catch {
            notice = .failed
        }
    }

    /// The mailbox locked, unlocked or was wiped.
    func mailboxChanged() async {
        if mailbox.isUnlocked {
            await openSealed()
            await verify()
        } else {
            opened = [:]
            unopenable = []
        }
    }

    private func openSealed() async {
        guard mailbox.isUnlocked else { return }
        for m in messages ?? [] where m.isSealed && opened[m.id] == nil && !unopenable.contains(m.id) {
            switch await mailbox.openMessage(m.id) {
            case .opened(let text): opened[m.id] = text
            case .unopenable: unopenable.insert(m.id)
            case .locked: return
            }
        }
    }

    /// web `sealedRowsForDowngradeCheck`: only a personal mailbox that is private.
    private func verify() async {
        guard let account, account.personal, account.encryptionState == "ready" else { return }
        await mailbox.verify(messageIds: (messages ?? []).map(\.id))
    }

    private func write(_ change: MailRowChange, closes: Bool = false, quiet: Bool = false, _ apply: (inout MailRowItem) -> Void) async {
        guard let before = row else { return }
        guard !isOffline() else {
            if !quiet { notice = .offline }
            return
        }
        var after = before
        apply(&after)
        row = after
        do {
            try await service.update(conversationId, change)
            onRowChanged(after)
            if closes { closed = true }
        } catch {
            row = before
            if !quiet { notice = error == .offline ? .offline : .failed }
        }
    }

    func markRead(_ read: Bool, quiet: Bool = false) async { await write(.read(read), quiet: quiet) { $0.isRead = read } }
    func star(_ starred: Bool) async { await write(.starred(starred)) { $0.isStarred = starred } }
    func archive() async { await write(.status("archived"), closes: true) { $0.status = "archived" } }
    func trash() async { await write(.status("trashed"), closes: true) { $0.status = "trashed" } }
    func restore() async { await write(.status("open")) { $0.status = "open" } }

    func showImages(_ messageId: String) { imagesShown.insert(messageId) }

    /// "Always for this sender": the account's allow list, then this message's images.
    func alwaysShowImages(_ message: MailMessageItem) async {
        guard let domain = Self.senderDomain(message.from), let account else { return }
        showImages(message.id)
        guard !isOffline() else { return }
        do {
            try await service.allowImages(accountId: account.id, domain: domain)
            self.account?.allowedImageDomains.append(domain)
        } catch {
            notice = .failed
        }
    }

    /// An attachment's readable bytes, handed to `deliver` and zeroed here right after: a holder
    /// that keeps them longer (the save dialog) takes its own `copy()` and wipes it itself.
    func attachment(_ attachment: MailAttachmentItem, deliver: (SecretBytes) async -> Void) async {
        guard !isOffline() else {
            notice = .offline
            return
        }
        busyAttachment = attachment.id
        attachmentFailed = false
        defer { busyAttachment = nil }
        do {
            guard let bytes = try await service.attachment(attachment.id) else {
                attachmentFailed = true
                return
            }
            await deliver(bytes)
            bytes.wipe()
        } catch {
            attachmentFailed = true
        }
    }

    func clearNotice() {
        notice = nil
        attachmentFailed = false
    }
}

enum ComposeMode: String, Sendable { case new, reply, replyAll, forward }

enum ComposeError: Equatable {
    case noRecipient, badAddress, noAccount, offline, failed, inProgress, removeFailed, uploadFailed

    var text: String {
        switch self {
        case .noRecipient: String(localized: "native.mail.noRecipient")
        case .badAddress: String(localized: "native.mail.badAddress")
        case .noAccount: String(localized: "native.mail.noAccount")
        case .offline: String(localized: "native.mail.offlineWrite")
        case .failed: String(localized: "native.mail.sendFailed")
        case .inProgress: String(localized: "mail.sendInProgress")
        case .removeFailed: String(localized: "native.mail.removeFailed")
        case .uploadFailed: String(localized: "native.mail.uploadFailed")
        }
    }
}

/// One file on the draft: uploading, on the draft (`fileId`), failed, or being removed.
struct ComposeFile: Identifiable, Equatable {
    let id: String
    let name: String
    let sizeBytes: Int
    var fileId: String?
    var failed = false
    var removing = false
    var uploading: Bool { fileId == nil && !failed }
}

/// What the composer starts from (a reply's recipients and quote, a forward's subject).
struct ComposeStart: Equatable {
    var mode: ComposeMode = .new
    var accountId: String?
    var to = ""
    var cc = ""
    var subject = ""
    var body = ""
    var conversationId: String?
    var replyToMessageId: String?
}

/// The composer (new message, reply, reply all, forward). The text stays in this model's
/// memory: a private mailbox refuses plaintext drafts, so nothing is saved to the server before
/// the send, and nothing to the device.
///
/// Sending is idempotent: the draft (recipients only) is created once and kept; the send names
/// it, and the server sends a draft at most once. Both carry an Idempotency-Key (the core's
/// RequestKeys, one per content): a press after a lost answer gets the first draft and the first
/// send's answer back, never a second message; a 409 "may have been delivered" asks before
/// `sendAgain` confirms a resend. One send at a time. What is sent is what the screen shows: a
/// removed file is deleted from the draft before the send may go, and the send waits for uploads.
@Observable
@MainActor
final class MailComposeModel {
    let mode: ComposeMode
    private(set) var accounts: [MailAccountItem] = []
    var accountId: String?
    var to: String { didSet { edited(recheck: true) } }
    var cc: String { didSet { edited(recheck: true) } }
    var bcc = "" { didSet { edited(recheck: true) } }
    var subject: String { didSet { edited(recheck: false) } }
    var body: String { didSet { edited(recheck: false) } }
    private(set) var files: [ComposeFile] = []
    private(set) var sending = false
    private(set) var sent = false
    /// The provider did not confirm the last send: it may have been delivered.
    private(set) var maybeSent = false
    var error: ComposeError?
    private(set) var check: ComposeCheckItem?

    @ObservationIgnored private let service: MailService
    @ObservationIgnored private let isOffline: () -> Bool
    @ObservationIgnored private let conversationId: String?
    @ObservationIgnored private let replyToMessageId: String?
    @ObservationIgnored private let keys = RequestKeys()
    @ObservationIgnored private var draftId: String?
    @ObservationIgnored private var draftAccount: String?
    @ObservationIgnored private var draftTask: Task<Result<String, CoreFailure>, Never>?
    @ObservationIgnored private var checkTask: Task<Void, Never>?
    @ObservationIgnored private var counter = 0
    @ObservationIgnored var onSent: (String?) -> Void = { _ in }

    private static let draftAction = "mail.draft"
    private static let sendAction = "mail.send"

    init(service: MailService, start: ComposeStart, isOffline: @escaping () -> Bool = { false }) {
        self.service = service
        self.isOffline = isOffline
        mode = start.mode
        accountId = start.accountId
        to = start.to
        cc = start.cc
        subject = start.subject
        body = start.body
        conversationId = start.conversationId
        replyToMessageId = start.replyToMessageId
    }

    var busy: Bool { sending || files.contains { $0.uploading || $0.removing } }

    func loadAccounts() async {
        guard let fresh = try? await service.accounts() else { return }
        accounts = fresh
        if accountId == nil { accountId = fresh.first(where: \.personal)?.id ?? fresh.first?.id }
        if !to.isEmpty { scheduleCheck() }
    }

    /// A draft lives on one account: another account starts another draft (files go with the first).
    func setAccount(_ id: String) {
        if !files.isEmpty && id != draftAccount { return }
        accountId = id
    }

    private func edited(recheck: Bool) {
        error = nil
        maybeSent = false
        if recheck { scheduleCheck() }
    }

    /// compose-check: the commercial footer, a refusal, an opted-out line (once typing stops).
    private func scheduleCheck() {
        checkTask?.cancel()
        checkTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(600))
            guard let self, !Task.isCancelled,
                let to = MailAddresses.parse(self.to), let cc = MailAddresses.parse(self.cc), let bcc = MailAddresses.parse(self.bcc),
                !to.isEmpty, !self.isOffline()
            else { return }
            let found = await self.service.composeCheck(to: to, cc: cc, bcc: bcc)
            guard !Task.isCancelled else { return }
            self.check = found
        }
    }

    /// One draft per composer, even when the first attach and Send race.
    private func ensureDraft() async throws(CoreFailure) -> String {
        if let draftId { return draftId }
        if let running = draftTask { return try await running.value.get() }
        guard let account = accountId else { throw .rejected(status: 400, code: "no_account") }
        let to = MailAddresses.parse(to) ?? []
        let cc = MailAddresses.parse(cc) ?? []
        let key = keys.key(
            action: Self.draftAction,
            payload: [account, MailAddresses.line(to), MailAddresses.line(cc), conversationId ?? "", replyToMessageId ?? ""].joined(separator: "\u{0}"))
        let service = service
        let conversationId = conversationId
        let replyTo = replyToMessageId
        let task = Task<Result<String, CoreFailure>, Never> { @MainActor in
            do throws(CoreFailure) {
                return .success(try await service.createDraft(
                    accountId: account, to: to, cc: cc, conversationId: conversationId, replyToMessageId: replyTo, idempotencyKey: key))
            } catch {
                return .failure(error)
            }
        }
        draftTask = task
        let result = await task.value
        draftTask = nil
        switch result {
        case .success(let id):
            keys.answered(action: Self.draftAction)
            draftId = id
            draftAccount = account
            return id
        case .failure(let failure):
            keys.failed(Self.draftAction, failure)
            throw failure
        }
    }

    func attach(_ file: MailPickedFile) {
        guard !isOffline() else {
            error = .offline
            return
        }
        counter += 1
        let local = "f\(counter)"
        files.append(ComposeFile(id: local, name: file.filename, sizeBytes: file.data.count))
        error = nil
        Task { await upload(local, file) }
    }

    private func upload(_ local: String, _ file: MailPickedFile) async {
        do {
            let draft = try await ensureDraft()
            let ordinal = files.firstIndex { $0.id == local } ?? 0
            let fileId = try await service.upload(file, toDraft: draft, ordinal: ordinal)
            guard let index = files.firstIndex(where: { $0.id == local }) else {
                // Removed while it uploaded: it goes from the draft too, never sent.
                try? await service.removeFile(fileId)
                return
            }
            files[index].fileId = fileId
        } catch {
            if let index = files.firstIndex(where: { $0.id == local }) { files[index].failed = true }
            self.error = .uploadFailed
        }
    }

    /// Removes a file: deleted from the draft before it leaves the screen, so it is never sent.
    func remove(_ localId: String) async {
        guard let index = files.firstIndex(where: { $0.id == localId }) else { return }
        guard let fileId = files[index].fileId else {
            files.remove(at: index)
            return
        }
        files[index].removing = true
        do {
            try await service.removeFile(fileId)
            files.removeAll { $0.id == localId }
        } catch {
            if let i = files.firstIndex(where: { $0.id == localId }) { files[i].removing = false }
            self.error = .removeFailed
        }
    }

    func send() async { await doSend(confirmResend: false) }

    /// After "may have been delivered": the person chose to send it again.
    func sendAgain() async { await doSend(confirmResend: true) }

    private func doSend(confirmResend: Bool) async {
        guard !busy, !sent else { return }
        let to = MailAddresses.parse(self.to)
        let cc = MailAddresses.parse(self.cc)
        let bcc = MailAddresses.parse(self.bcc)
        let refusal: ComposeError? =
            if accountId == nil { .noAccount }
            else if to == nil || cc == nil || bcc == nil { .badAddress }
            else if to!.isEmpty && cc!.isEmpty && bcc!.isEmpty { .noRecipient }
            else if isOffline() { .offline }
            else if files.contains(where: \.failed) { .uploadFailed }
            else { nil }
        if let refusal {
            error = refusal
            return
        }
        sending = true
        error = nil
        maybeSent = false
        defer { sending = false }
        let subject = subject
        let text = body
        do throws(CoreFailure) {
            let draft = try await ensureDraft()
            // One key per content: the same press after a lost answer reuses it.
            let key = keys.key(
                action: Self.sendAction,
                payload: [draft, subject, text, MailAddresses.line(to!), MailAddresses.line(cc!), MailAddresses.line(bcc!), "\(confirmResend)"]
                    .joined(separator: "\u{0}"))
            let outcome: MailSendOutcome
            do {
                outcome = try await service.send(
                    draftId: draft, subject: subject, text: text, to: to!, cc: cc!, bcc: bcc!, confirmResend: confirmResend, idempotencyKey: key)
            } catch {
                keys.failed(Self.sendAction, error)
                throw error
            }
            keys.answered(action: Self.sendAction)
            switch outcome {
            case .sent(let conversationId):
                sent = true
                Haptics.play(.sent)
                onSent(conversationId)
            case .maybeSent: maybeSent = true
            case .inProgress: error = .inProgress
            }
        } catch {
            // The draft id is kept: Send again sends this same draft, never a second one.
            Haptics.play(.error)
            self.error = error == .offline ? .offline : .failed
        }
    }

    /// Discard: the draft (and its files) go from the server; the text from memory.
    func discard() async {
        subject = ""
        body = ""
        guard let id = draftId else { return }
        draftId = nil
        await service.discardDraft(id)
    }
}
