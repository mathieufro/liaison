// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation

/// Mail for previews, UI tests and the stub launch: two accounts (a private personal mailbox and
/// a shared support one), sealed and plain conversations, and a private mailbox that unlocks with
/// the passphrase `correct horse` (or the passkey). Launch arguments: `-LiaisonStubMailAlarm`
/// (the downgrade alarm shows), `-LiaisonStubMailEmpty` (no conversations),
/// `-LiaisonStubMailNotPrivate` (no keyring).
@MainActor
final class StubMailService: MailService {
    var offline = false
    var granted = MailAbilities(read: true, write: true)
    /// Tests: the next call of a name fails once with this failure (`page`, `send`, `update`, ...).
    var failures: [String: CoreFailure] = [:]
    /// Tests: pages of this size, with a cursor.
    var pageSize: Int?
    /// Every write (tests read it): what and its idempotency key.
    private(set) var writes: [(what: String, key: String?)] = []
    private(set) var sentDrafts: [String] = []
    /// Tests: the send answers this instead of `.sent`.
    var sendAnswer: MailSendOutcome?
    let stubMailbox: StubMailboxBackend
    var mailbox: MailboxBackend { stubMailbox }
    var meId: String? { "u-me" }
    static let now = Date()

    private(set) var accountList: [MailAccountItem]
    private(set) var allRows: [MailRowItem]
    private var threads: [String: [MailMessageItem]]
    private var drafts = 0

    init(extra: Int = 0) {
        let args = ProcessInfo.processInfo.arguments
        let notPrivate = args.contains("-LiaisonStubMailNotPrivate")
        stubMailbox = StubMailboxBackend(enrolled: !notPrivate, alarm: args.contains("-LiaisonStubMailAlarm"))
        let now = Self.now
        func ago(_ minutes: Double) -> Date { now.addingTimeInterval(-minutes * 60) }
        accountList = [
            MailAccountItem(
                id: "a-me", email: "elodie@resonantaudiolabs.example", displayName: "Elodie Vasseur", personal: true, unread: 2,
                syncStatus: "idle", lastSyncError: nil, needsReconnect: false, encryptionState: notPrivate ? nil : "ready",
                allowedImageDomains: []),
            MailAccountItem(
                id: "a-support", email: "support@resonantaudiolabs.example", displayName: "Support", personal: false, unread: 1,
                syncStatus: "idle", lastSyncError: nil, needsReconnect: false, encryptionState: nil, allowedImageDomains: []),
        ]
        let sealed = !notPrivate
        allRows = [
            MailRowItem(
                id: "c-1", accountId: "a-me", subject: sealed ? nil : "Quarterly figures", snippet: sealed ? nil : "The figures are attached.",
                senderName: "Jonas Weber", senderEmail: "jonas@weber-music.example", lastMessageAt: ago(9), isRead: false, isStarred: false,
                labels: ["Finance"], status: "open", messageCount: 2, assignedTo: "u-me", isSealed: sealed),
            MailRowItem(
                id: "c-2", accountId: "a-support", subject: "Footswitch replacement", snippet: "Could you send a new footswitch?",
                senderName: "Amina Haddad", senderEmail: "amina@haddad.example", lastMessageAt: ago(60), isRead: false, isStarred: true,
                labels: [], status: "open", messageCount: 1, assignedTo: nil, isSealed: false),
            MailRowItem(
                id: "c-3", accountId: "a-me", subject: sealed ? nil : "Dinner on Friday", snippet: sealed ? nil : "Shall we say 8?",
                senderName: "Lucas Pereira", senderEmail: "lucas@pereira.example", lastMessageAt: ago(60 * 26), isRead: true, isStarred: false,
                labels: [], status: "open", messageCount: 1, assignedTo: nil, isSealed: sealed),
        ]
        for i in 0..<extra {
            allRows.append(MailRowItem(
                id: "c-x\(i)", accountId: "a-support", subject: "Order question \(i)", snippet: "Hello", senderName: "Customer \(i)",
                senderEmail: "c\(i)@example.com", lastMessageAt: ago(Double(120 + i)), isRead: true, isStarred: false, labels: [],
                status: "open", messageCount: 1, assignedTo: nil, isSealed: false))
        }
        if args.contains("-LiaisonStubMailEmpty") { allRows = [] }
        let me = MailAddressItem(email: "elodie@resonantaudiolabs.example", name: "Elodie Vasseur")
        threads = [
            "c-1": [
                MailMessageItem(
                    id: "m-1", accountId: "a-me", direction: "inbound", from: MailAddressItem(email: "jonas@weber-music.example", name: "Jonas Weber"),
                    to: [me], cc: [], sentAt: ago(30), subject: sealed ? nil : "Quarterly figures", textBody: sealed ? nil : "Hello, the figures are attached.",
                    htmlBody: sealed ? nil : "<p>Hello, the figures are <b>attached</b>.</p><img src=\"https://images.example/logo.png\">",
                    attachments: [MailAttachmentItem(id: "f-1", filename: "figures-q4.pdf", mimeType: "application/pdf", sizeBytes: 48_000, contentId: nil, inline: false)],
                    isRead: false, sentBy: nil, isSealed: sealed),
                MailMessageItem(
                    id: "m-2", accountId: "a-me", direction: "outbound", from: me, to: [MailAddressItem(email: "jonas@weber-music.example", name: "Jonas Weber")],
                    cc: [], sentAt: ago(9), subject: sealed ? nil : "Re: Quarterly figures", textBody: sealed ? nil : "Thanks, I'll read them today.",
                    htmlBody: nil, attachments: [], isRead: true, sentBy: "Elodie Vasseur's agent", isSealed: sealed),
            ],
            "c-2": [
                MailMessageItem(
                    id: "m-3", accountId: "a-support", direction: "inbound", from: MailAddressItem(email: "amina@haddad.example", name: "Amina Haddad"),
                    to: [MailAddressItem(email: "support@resonantaudiolabs.example", name: nil)], cc: [], sentAt: ago(60),
                    subject: "Footswitch replacement", textBody: "Could you send a new footswitch? The old one cracked.",
                    htmlBody: "<p>Could you send a new footswitch? The old one cracked.</p><img src=\"https://images.example/photo.jpg\">",
                    attachments: [], isRead: false, sentBy: nil, isSealed: false),
            ],
            "c-3": [
                MailMessageItem(
                    id: "m-4", accountId: "a-me", direction: "inbound", from: MailAddressItem(email: "lucas@pereira.example", name: "Lucas Pereira"),
                    to: [me], cc: [], sentAt: ago(60 * 26), subject: sealed ? nil : "Dinner on Friday", textBody: sealed ? nil : "Shall we say 8?",
                    htmlBody: nil, attachments: [], isRead: true, sentBy: nil, isSealed: sealed),
            ],
        ]
        stubMailbox.plaintext = [
            "c-1": OpenedText(subject: "Quarterly figures", snippet: "The figures are attached."),
            "c-3": OpenedText(subject: "Dinner on Friday", snippet: "Shall we say 8?"),
            "m-1": OpenedText(
                subject: "Quarterly figures", snippet: nil, textBody: "Hello, the figures are attached.",
                htmlBody: "<p>Hello, the figures are <b>attached</b>.</p><img src=\"https://images.example/logo.png\">"),
            "m-2": OpenedText(subject: "Re: Quarterly figures", snippet: nil, textBody: "Thanks, I'll read them today.", htmlBody: nil),
            "m-4": OpenedText(subject: "Dinner on Friday", snippet: nil, textBody: "Shall we say 8?", htmlBody: nil),
        ]
    }

    private func check(_ name: String) throws(CoreFailure) {
        if offline { throw .offline }
        if let failure = failures.removeValue(forKey: name) { throw failure }
    }

    private func pause() async { try? await Task.sleep(for: .milliseconds(60)) }

    func abilities() async -> MailAbilities { granted }

    func accounts() async throws(CoreFailure) -> [MailAccountItem] {
        try check("accounts")
        return accountList
    }

    func holds(_ row: MailRowItem, _ folder: MailFolderKey) -> Bool {
        switch folder {
        case .inbox: row.status == "open"
        case .account(let id): row.accountId == id && row.status == "open"
        case .assignedToMe: row.assignedTo == meId && row.status == "open"
        case .starred: row.isStarred && row.status != "trashed"
        case .sent: row.status != "trashed" && threads[row.id]?.contains { $0.direction == "outbound" } == true
        case .trash: row.status == "trashed"
        }
    }

    func cachedRows(_ folder: MailFolderKey) -> [MailRowItem]? {
        // Offline the cache answers what the last read saw: metadata only for sealed rows.
        offline ? allRows.filter { holds($0, folder) } : nil
    }

    func page(_ folder: MailFolderKey, cursor: String?) async throws(CoreFailure) -> MailPageItem {
        await pause()
        try check("page")
        let rows = allRows.filter { holds($0, folder) }
        guard let pageSize else { return MailPageItem(rows: rows, nextCursor: nil) }
        let start = Int(cursor ?? "0") ?? 0
        let end = min(start + pageSize, rows.count)
        return MailPageItem(rows: Array(rows[start..<end]), nextCursor: end < rows.count ? "\(end)" : nil)
    }

    func search(_ text: String, folder: MailFolderKey, accounts: [MailAccountItem]) async throws(CoreFailure) -> [MailRowItem] {
        await pause()
        try check("search")
        let q = text.lowercased()
        return allRows.filter { holds($0, folder) }.filter {
            ($0.subject ?? "").lowercased().contains(q) || ($0.sender ?? "").lowercased().contains(q)
        }
    }

    func conversation(_ id: String, olderCursor: String?) async throws(CoreFailure) -> MailThreadItem {
        await pause()
        try check("conversation")
        guard let row = allRows.first(where: { $0.id == id }), let messages = threads[id] else { throw .rejected(status: 404, code: nil) }
        return MailThreadItem(row: row, messages: messages, olderCursor: nil, contactName: row.senderName)
    }

    func update(_ id: String, _ change: MailRowChange) async throws(CoreFailure) {
        await pause()
        try check("update")
        guard let i = allRows.firstIndex(where: { $0.id == id }) else { throw .rejected(status: 404, code: nil) }
        switch change {
        case .read(let read): allRows[i].isRead = read
        case .starred(let starred): allRows[i].isStarred = starred
        case .status(let status): allRows[i].status = status
        }
        writes.append(("update:\(id):\(change)", nil))
    }

    func allowImages(accountId: String, domain: String) async throws(CoreFailure) {
        try check("allowImages")
        if let i = accountList.firstIndex(where: { $0.id == accountId }) { accountList[i].allowedImageDomains.append(domain) }
        writes.append(("allowImages:\(domain)", nil))
    }

    func composeCheck(to: [MailAddressItem], cc: [MailAddressItem], bcc: [MailAddressItem]) async -> ComposeCheckItem? {
        guard !offline else { return nil }
        let commercial = (to + cc + bcc).contains { !$0.email.hasSuffix("resonantaudiolabs.example") }
        return ComposeCheckItem(commercial: commercial, footerLines: commercial ? ["Resonant Audio Labs, 12 rue des Lilas, Lyon"] : [], line: nil, refusal: nil)
    }

    func createDraft(
        accountId: String, to: [MailAddressItem], cc: [MailAddressItem], conversationId: String?, replyToMessageId: String?,
        idempotencyKey: String
    ) async throws(CoreFailure) -> String {
        await pause()
        try check("createDraft")
        if let replay = writes.first(where: { $0.what.hasPrefix("draft:") && $0.key == idempotencyKey }) {
            return String(replay.what.dropFirst("draft:".count))
        }
        drafts += 1
        let id = "d-\(drafts)"
        writes.append(("draft:\(id)", idempotencyKey))
        return id
    }

    func send(
        draftId: String, subject: String, text: String, to: [MailAddressItem], cc: [MailAddressItem], bcc: [MailAddressItem],
        confirmResend: Bool, idempotencyKey: String
    ) async throws(CoreFailure) -> MailSendOutcome {
        await pause()
        try check("send")
        writes.append(("send:\(draftId)", idempotencyKey))
        if let sendAnswer {
            self.sendAnswer = nil
            return sendAnswer
        }
        if !sentDrafts.contains(draftId) { sentDrafts.append(draftId) }
        return .sent(conversationId: "c-1")
    }

    func discardDraft(_ id: String) async { writes.append(("discard:\(id)", nil)) }

    func upload(_ file: MailPickedFile, toDraft draftId: String, ordinal: Int) async throws(CoreFailure) -> String {
        await pause()
        try check("upload")
        writes.append(("upload:\(draftId):\(file.filename)", nil))
        return "f-up-\(file.filename)"
    }

    func removeFile(_ id: String) async throws(CoreFailure) {
        try check("removeFile")
        writes.append(("removeFile:\(id)", nil))
    }

    func attachment(_ id: String) async throws(CoreFailure) -> SecretBytes? {
        try check("attachment")
        let sealed = threads.values.joined().first { m in m.attachments.contains { $0.id == id } }?.isSealed ?? false
        if sealed && !stubMailbox.isUnlocked { return nil }
        return SecretBytes(copying: Data("%PDF-1.4 stub".utf8))
    }

    /// Tests: inline parts answer these bytes (as PNG); every request is recorded.
    var inlineParts: [String: Data] = [:]

    func inlinePart(_ id: String) async -> (SecretBytes, String?)? {
        writes.append(("inline:\(id)", nil))
        return inlineParts[id].map { (SecretBytes(copying: $0), "image/png") }
    }

    func proxiedImage(_ url: String) async -> (Data, String?)? {
        writes.append(("proxy:\(url)", nil))
        return nil
    }

    func jobs() async throws(CoreFailure) -> MailJobsItem {
        if let here = stubMailbox.runningJobs(), here.runningHere { return here }
        try check("jobs")
        return MailJobsItem(waiting: 1, needsAttention: 0)
    }
}

/// The stub's private mailbox: no keys, just the states and their words.
@MainActor
final class StubMailboxBackend: MailboxBackend {
    static let passphrase = "correct horse"
    var plaintext: [String: OpenedText] = [:]
    private var state: MailboxSnapshot
    private var loaded = false
    private(set) var unlocked = false
    private(set) var wipes = 0
    /// Tests: the passkey answers nothing (a provider without PRF).
    var passkeyFails = false
    /// Tests: the passphrase wrap is a legacy row the phone cannot open.
    var legacyPassphrase = false
    /// Tests: how long an unlock takes (a race with lock).
    var unlockDelay: Duration = .milliseconds(80)
    /// The stand-in server keeps finding the alarm's row until the owner clears it.
    private var alarmPending: Bool
    private static let finding = MailboxFindingItem(kind: "unsealed-row", subject: "m-9", detectedAt: "2026-12-01T00:00:00.000Z")

    init(enrolled: Bool, alarm: Bool) {
        alarmPending = alarm
        state = MailboxSnapshot(
            status: enrolled ? .locked : .notEnrolled,
            options: enrolled
                ? [MailboxOptionItem(id: "w-pass", method: .passphrase, label: nil), MailboxOptionItem(id: "w-key", method: .passkey, label: "iPhone")]
                : [],
            findings: alarm ? [MailboxFindingItem(kind: "unsealed-row", subject: "m-9", detectedAt: "2026-12-01T00:00:00.000Z")] : [])
    }

    var isUnlocked: Bool { unlocked }

    func snapshot() -> MailboxSnapshot { loaded ? state : MailboxSnapshot(status: .unknown) }

    func load() async {
        loaded = true
        if alarmPending && state.findings.isEmpty { state.findings = [Self.finding] }
        if state.status != .notEnrolled { state.status = unlocked ? .unlocked : .locked }
    }

    func unlock(_ option: MailboxOptionItem, secret: MailboxSecretInput) async -> Bool {
        state.lastError = nil
        try? await Task.sleep(for: unlockDelay)
        switch secret {
        case .passphrase(let text):
            if legacyPassphrase {
                state.lastError = .passwordFormatUnsupported
                return false
            }
            guard text == Self.passphrase else {
                state.lastError = .refused
                return false
            }
        case .passkey:
            if passkeyFails {
                state.lastError = .passkeyCeremonyFailed
                return false
            }
        }
        unlocked = true
        state.status = .unlocked
        return true
    }

    func lock() async {
        unlocked = false
        if state.status == .unlocked { state.status = .locked }
    }

    func wipe() {
        unlocked = false
        wipes += 1
        loaded = false
        state.findings = []
        state.status = state.options.isEmpty ? .notEnrolled : .locked
    }

    func openRow(_ id: String) async -> OpenedText? {
        guard unlocked else { return nil }
        try? await Task.sleep(for: .milliseconds(5))
        return unlocked ? plaintext[id] : nil
    }

    func openMessage(_ id: String) async -> OpenedText? {
        guard unlocked else { return nil }
        try? await Task.sleep(for: .milliseconds(5))
        return unlocked ? plaintext[id] : nil
    }

    /// Tests: what the phone's own runtime reports (nil: it runs none).
    var agentJobs: MailJobsItem?
    private(set) var foreground = true

    func runningJobs() -> MailJobsItem? { unlocked ? agentJobs : nil }
    func setForeground(_ foreground: Bool) { self.foreground = foreground }

    private(set) var verified: [[String]] = []

    func verify(messageIds: [String]) async { verified.append(messageIds) }

    func clearAlarm(_ option: MailboxOptionItem, secret: MailboxSecretInput) async -> AlarmClearResult {
        guard await unlock(option, secret: secret) else { return .refused }
        alarmPending = false
        state.findings = []
        return .cleared
    }
}
#endif
