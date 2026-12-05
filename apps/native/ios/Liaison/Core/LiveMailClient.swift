// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Mail on the Kotlin core (`MailClient`: the web's `/api/mail/...` routes, the person's scopes),
/// the folder lists in the session's offline cache (metadata only: a private mailbox's subjects
/// and snippets are stripped by `MailRow.forCache`), files through the server's own origin.
/// The private mailbox is `LiveMailboxBackend`, the core's `MailboxController` on the Swift
/// primitives; the sealed payloads of what the screens read stay here, in memory, for it.
@MainActor
final class LiveMailService: MailService {
    private let connection: ServerConnection
    private let chat: LiveChatClient
    private let core: LiaisonCore.MailClient
    private let transport: ByteTransport
    let live: LiveMailboxBackend
    var mailbox: MailboxBackend { live }

    init(connection: ServerConnection, chat: LiveChatClient, store: SecureStore, transport: ByteTransport = URLSessionTransport()) {
        self.connection = connection
        self.chat = chat
        self.transport = transport
        core = LiaisonCore.MailClient(api: connection.api)
        live = LiveMailboxBackend(api: connection.api, store: store, userId: connection.sessionScope.value?.userId ?? "")
    }

    private var scope: SessionScope? { connection.sessionScope.value }
    var meId: String? { scope?.userId }

    private func call<T>(_ body: () async throws -> T) async throws(CoreFailure) -> T {
        do { return try await body() } catch { throw CoreFailure.from(error) }
    }

    // ---- mapping -------------------------------------------------------------------

    nonisolated static func folder(_ key: MailFolderKey) -> LiaisonCore.MailFolder {
        switch key {
        case .inbox: MailFolderInbox.shared
        case .account(let id): MailFolderAccount(accountId: id)
        case .assignedToMe: MailFolderAssignedToMe.shared
        case .starred: MailFolderStarred.shared
        case .sent: MailFolderSent.shared
        case .trash: MailFolderTrash.shared
        }
    }

    static func address(_ a: MailAddress?) -> MailAddressItem? { a.map { MailAddressItem(email: $0.email, name: $0.name) } }

    static func row(_ r: MailRow) -> MailRowItem {
        MailRowItem(
            id: r.id, accountId: r.accountId, subject: r.isSealed ? nil : r.subject, snippet: r.isSealed ? nil : r.snippet,
            senderName: r.senderName, senderEmail: r.senderEmail, lastMessageAt: r.lastMessageAt.flatMap(ISO8601.parse),
            isRead: r.isRead, isStarred: r.isStarred, labels: r.labels, status: r.status, messageCount: Int(r.messageCount),
            assignedTo: r.assignedTo, isSealed: r.isSealed)
    }

    static func message(_ m: LiaisonCore.MailMessage) -> MailMessageItem {
        MailMessageItem(
            id: m.id, accountId: m.accountId, direction: m.direction, from: address(m.from),
            to: m.to.compactMap(address), cc: m.cc.compactMap(address), sentAt: m.sentAt.flatMap(ISO8601.parse),
            subject: m.isSealed ? nil : m.subject, textBody: m.isSealed ? nil : m.textBody, htmlBody: m.isSealed ? nil : m.htmlBody,
            attachments: m.attachments.map {
                MailAttachmentItem(id: $0.id, filename: $0.filename, mimeType: $0.mimeType, sizeBytes: $0.sizeBytes, contentId: $0.contentId, inline: $0.inline)
            },
            isRead: m.isRead, sentBy: m.sentBy, isSealed: m.isSealed)
    }

    static func account(_ a: MailAccount) -> MailAccountItem {
        MailAccountItem(
            id: a.id, email: a.emailAddress, displayName: a.displayName, personal: a.personal, unread: Int(a.unreadCount),
            syncStatus: a.syncStatus, lastSyncError: a.lastSyncError, needsReconnect: a.needsReconnect,
            encryptionState: a.encryptionState, allowedImageDomains: a.allowedImageSenderDomains)
    }

    // ---- reads ---------------------------------------------------------------------

    func abilities() async -> MailAbilities {
        guard let p = try? await core.permissions() else { return .none }
        return MailAbilities(read: p.read, write: p.write)
    }

    func accounts() async throws(CoreFailure) -> [MailAccountItem] {
        let core = core
        return try await call { try await core.accounts() }.map(Self.account)
    }

    private static let cacheKind = "mail.conversation"

    func cachedRows(_ folder: MailFolderKey) -> [MailRowItem]? {
        guard let scope, let cache = connection.cache else { return nil }
        let cached = cache.entityList(scope: scope, kind: Self.cacheKind, listKey: Self.folder(folder).key, serializer: MailRow.companion.serializer())
        guard cached.fetchedAtMillis != nil else { return nil }
        let rows = ((cached.value as? [Any]) ?? []).compactMap { $0 as? MailRow }
        return rows.isEmpty ? nil : rows.map(Self.row)
    }

    private func putCache(_ folder: MailFolderKey, _ rows: [MailRow]) {
        guard let scope, let cache = connection.cache else { return }
        // Metadata only: a sealed row keeps no subject or snippet, opened or not.
        cache.putEntityList(
            scope: scope, kind: Self.cacheKind, listKey: Self.folder(folder).key, rows: rows.map { $0.forCache() },
            serializer: MailRow.companion.serializer()
        ) { ($0 as? MailRow)?.id ?? "" }
    }

    func page(_ folder: MailFolderKey, cursor: String?) async throws(CoreFailure) -> MailPageItem {
        let core = core
        let user = meId ?? ""
        let page = try await call {
            try await core.list(folder: Self.folder(folder), currentUserId: user, cursor: cursor, limit: LiaisonCore.MailClient.companion.PAGE)
        }
        live.register(rows: page.rows)
        if cursor == nil { putCache(folder, page.rows) }
        return MailPageItem(rows: page.rows.map(Self.row), nextCursor: page.nextCursor)
    }

    nonisolated private static func coreAccounts(_ accounts: [MailAccountItem]) -> [MailAccount] {
        accounts.map {
            MailAccount(
                id: $0.id, emailAddress: $0.email, displayName: $0.displayName, personal: $0.personal, unreadCount: Int64($0.unread),
                syncStatus: $0.syncStatus, lastSyncError: $0.lastSyncError, needsReconnect: $0.needsReconnect,
                encryptionState: $0.encryptionState, allowedImageSenderDomains: $0.allowedImageDomains)
        }
    }

    func search(_ text: String, folder: MailFolderKey, accounts: [MailAccountItem]) async throws(CoreFailure) -> [MailRowItem] {
        // A search is never cached: its terms stay off the device.
        let rows: [MailRow]
        do {
            rows = try await core.search(
                text: text, folder: Self.folder(folder), accounts: Self.coreAccounts(accounts), currentUserId: meId ?? "")
        } catch {
            throw CoreFailure.from(error)
        }
        live.register(rows: rows)
        return rows.map(Self.row)
    }

    func conversation(_ id: String, olderCursor: String?) async throws(CoreFailure) -> MailThreadItem {
        let core = core
        let c = try await call { try await core.conversation(id: id, olderCursor: olderCursor) }
        live.register(rows: [c.row])
        live.register(messages: c.messages)
        return MailThreadItem(row: Self.row(c.row), messages: c.messages.map(Self.message), olderCursor: c.olderCursor, contactName: c.contactName)
    }

    // ---- writes --------------------------------------------------------------------

    func update(_ id: String, _ change: MailRowChange) async throws(CoreFailure) {
        let core = core
        try await call {
            switch change {
            case .read(let read): try await core.markRead(id: id, read: read)
            case .starred(let starred): try await core.star(id: id, starred: starred)
            case .status(let status):
                let wire: ListMailConversationsDataItemStatus = switch status {
                case "archived": .archived
                case "trashed": .trashed
                default: .open
                }
                try await core.setStatus(id: id, status: wire)
            }
        }
    }

    func allowImages(accountId: String, domain: String) async throws(CoreFailure) {
        let core = core
        try await call { try await core.allowImagesFrom(accountId: accountId, senderDomain: domain) }
    }

    func composeCheck(to: [MailAddressItem], cc: [MailAddressItem], bcc: [MailAddressItem]) async -> ComposeCheckItem? {
        guard let check = try? await core.composeCheck(to: MailAddresses.core(to), cc: MailAddresses.core(cc), bcc: MailAddresses.core(bcc))
        else { return nil }
        return ComposeCheckItem(commercial: check.commercial, footerLines: check.footerLines ?? [], line: check.line, refusal: check.refusal)
    }

    func createDraft(
        accountId: String, to: [MailAddressItem], cc: [MailAddressItem], conversationId: String?, replyToMessageId: String?,
        idempotencyKey: String
    ) async throws(CoreFailure) -> String {
        let core = core
        return try await call {
            try await core.createDraft(
                accountId: accountId, to: MailAddresses.core(to), cc: MailAddresses.core(cc), conversationId: conversationId,
                replyToMessageId: replyToMessageId, idempotencyKey: idempotencyKey)
        }
    }

    func send(
        draftId: String, subject: String, text: String, to: [MailAddressItem], cc: [MailAddressItem], bcc: [MailAddressItem],
        confirmResend: Bool, idempotencyKey: String
    ) async throws(CoreFailure) -> MailSendOutcome {
        let core = core
        let result = try await call {
            try await core.send(
                draftId: draftId, subject: subject, text: text, to: MailAddresses.core(to), cc: MailAddresses.core(cc),
                bcc: MailAddresses.core(bcc), confirmResend: confirmResend, idempotencyKey: idempotencyKey)
        }
        switch onEnum(of: result) {
        case .sent(let s): return .sent(conversationId: s.conversationId)
        case .maybeSent: return .maybeSent
        case .inProgress: return .inProgress
        }
    }

    func discardDraft(_ id: String) async {
        _ = try? await core.discardDraft(draftId: id)
    }

    func upload(_ file: MailPickedFile, toDraft draftId: String, ordinal: Int) async throws(CoreFailure) -> String {
        let api = connection.api
        let ticket = try await call {
            try await api.requestFileUpload(
                body: RequestFileUploadRequest(
                    app: "mail", entityId: draftId, entityType: "draft", filename: file.filename, mimeType: file.mimeType,
                    sizeBytes: Int64(file.data.count)),
                traceId: TraceId.shared.next())
        }
        var stored = false
        if ticket.uploadMode == .direct, let url = URL(string: ticket.uploadUrl) {
            let status = try? await transport.put(file.data, to: url, headers: ["Content-Type": file.mimeType], progress: { _ in })
            stored = status.map { (200..<300).contains($0) } ?? false
        }
        if !stored {
            guard let relay = chat.relayURL(fileToken: ticket.fileToken) else { throw .invalidAnswer }
            var headers = try await chat.relayHeaders(refreshing: false)
            headers["Content-Type"] = file.mimeType
            var status = (try? await transport.put(file.data, to: relay, headers: headers, progress: { _ in })) ?? 0
            if status == 401 {
                headers = try await chat.relayHeaders(refreshing: true)
                headers["Content-Type"] = file.mimeType
                status = (try? await transport.put(file.data, to: relay, headers: headers, progress: { _ in })) ?? 0
            }
            guard (200..<300).contains(status) else { throw status == 0 ? .offline : .rejected(status: status, code: nil) }
        }
        return try await chat.confirmUpload(fileToken: ticket.fileToken, ordinal: ordinal).id
    }

    func removeFile(_ id: String) async throws(CoreFailure) {
        try await chat.deleteFile(id: id)
    }

    func attachment(_ id: String) async throws(CoreFailure) -> SecretBytes? {
        let core = core
        let metadata = try await call { try await core.fileMetadata(fileId: id) }
        let stored = try await call { try await core.fileBytes(fileId: id) }
        return await live.attachmentBytes(metadata: metadata, stored: stored)
    }

    func inlinePart(_ id: String) async -> (SecretBytes, String?)? {
        guard let metadata = try? await core.fileMetadata(fileId: id), let stored = try? await core.fileBytes(fileId: id),
            let data = await live.attachmentBytes(metadata: metadata, stored: stored)
        else { return nil }
        return (data, metadata.mimeType)
    }

    func proxiedImage(_ url: String) async -> (Data, String?)? {
        guard let pair = try? await core.proxiedImage(url: url), let bytes = pair.first else { return nil }
        return (SwiftMailbox.shared.data(bytes: bytes) as Data, pair.second as String?)
    }

    func jobs() async throws(CoreFailure) -> MailJobsItem {
        // While this phone runs them, its own runtime is the truth (the row shows progress).
        if let here = live.runningJobs(), here.runningHere { return here }
        let core = core
        let jobs = try await call { try await core.mailboxJobs() }
        return MailJobsItem(waiting: Int(jobs.waiting), needsAttention: Int(jobs.needsAttention))
    }
}

/// The core's `MailboxController` on `SwiftMailboxCrypto`: the keys in its session's memory
/// only, zeroed on lock and wipe. The passkey ceremony runs here (`MailboxPasskey`), its relying
/// party the server's host.
@MainActor
final class LiveMailboxBackend: MailboxBackend {
    private let controller: MailboxController
    /// This phone's client jobs (agent turns and re-encryption over the private mailbox).
    private let agent: SwiftMailboxAgent
    private let rpId: String
    private let userId: String
    /// A setup in progress (keys in memory only until it is saved or dropped).
    private var enrollment: MailboxEnrollmentDraft?
    private lazy var transparentMove = MailboxTransparentMove(api: api, session: controller.session)
    private let api: LiaisonApi
    private var rows: [String: MailRow] = [:]
    private var messages: [String: LiaisonCore.MailMessage] = [:]
    /// Wiped: an unlock that was running when the session ended locks again as it lands.
    private var wiped = false

    /// The clock the core reads on its own thread (pins, the ledger): a closure made in this
    /// main-actor class is main-actor isolated, and the core calling it off the main thread
    /// trapped the app on the first unlock (P8-F38). Nonisolated, like the device-id provider (P8-F9).
    nonisolated static func isoNow() -> String { ISO8601DateFormatter().string(from: Date()) }

    init(api: LiaisonApi, store: SecureStore, userId: String) {
        let crypto = SwiftMailboxCrypto()
        rpId = URL(string: api.server.origin)?.host() ?? ""
        self.userId = userId
        self.api = api
        controller = MailboxController(
            api: api, crypto: crypto, userId: userId, pins: store,
            nowIso: LiveMailboxBackend.isoNow,
            session: SwiftMailbox.shared.session(crypto: crypto))
        agent = SwiftMailboxAgent(api: api, controller: controller, store: store, userId: userId)
    }

    /// The socket the client jobs hear and answer on.
    func attach(_ session: RealtimeSession?) {
        guard !wiped else { return }
        agent.attach(session: session)
    }

    func setForeground(_ foreground: Bool) {
        guard !wiped else { return }
        agent.setForeground(foreground: foreground)
    }

    func runningJobs() -> MailJobsItem? {
        guard !wiped else { return nil }
        let jobs = agent.jobs()
        return MailJobsItem(waiting: Int(jobs.waiting), needsAttention: Int(jobs.needsAttention), runningHere: jobs.runningHere)
    }

    func register(rows: [MailRow]) {
        for row in rows where row.isSealed { self.rows[row.id] = row }
    }

    func register(messages: [LiaisonCore.MailMessage]) {
        for message in messages { self.messages[message.id] = message }
    }

    var isUnlocked: Bool { controller.session.isUnlocked() && !wiped }

    func snapshot() -> MailboxSnapshot {
        let s = controller.state.value
        return MailboxSnapshot(
            status: wiped ? .unknown : Self.status(s.status), loadFailed: s.loadFailed,
            options: s.options.map {
                MailboxOptionItem(id: $0.wrapId, method: $0.method == .passkeyPrf ? .passkey : .passphrase, label: $0.label, createdAt: $0.createdAt)
            },
            lastError: s.lastError.map(Self.failure),
            findings: s.findings.map { MailboxFindingItem(kind: $0.kind, subject: $0.subject, detectedAt: $0.detectedAt) })
    }

    static func status(_ s: LiaisonCore.MailboxStatus) -> MailboxStatusItem {
        switch s {
        case .unknown: .unknown
        case .notEnrolled: .notEnrolled
        case .locked: .locked
        case .unlocked: .unlocked
        }
    }

    static func failure(_ code: MailboxErrorCode) -> MailboxFailure {
        switch code {
        case .mailboxLocked: .locked
        case .mailboxUnlockRefused: .refused
        case .mailboxDevicePrfMismatch: .devicePrfMismatch
        case .mailboxKeyringUnavailable: .keyringUnavailable
        case .mailboxPasskeyCeremonyFailed: .passkeyCeremonyFailed
        case .mailboxPasswordFormatUnsupported: .passwordFormatUnsupported
        case .mailboxRuntimeFailed: .runtimeFailed
        case .mailboxResetElsewhere: .resetElsewhere
        }
    }

    func load() async {
        guard !wiped else { return }
        try? await controller.load()
    }

    private func coreOption(_ option: MailboxOptionItem) -> MailboxUnlockOption {
        MailboxUnlockOption(wrapId: option.id, method: option.method == .passkey ? .passkeyPrf : .passphrase, label: option.label, createdAt: option.createdAt)
    }

    func unlock(_ option: MailboxOptionItem, secret: MailboxSecretInput) async -> Bool {
        let source = SecretSource(input: secret, rpId: rpId)
        let ok = (try? await SwiftMailbox.shared.unlock(controller: controller, option: coreOption(option), source: source).boolValue) ?? false
        if wiped {
            // The session ended while the key derived: the keys it installed go now (MSEC-3).
            controller.wipe()
            return false
        }
        return ok
    }

    func lock() async {
        try? await controller.lock()
        if wiped { controller.wipe() }
    }

    func wipe() {
        wiped = true
        enrollment?.discard()
        enrollment = nil
        agent.stop()
        controller.wipe()
        rows = [:]
        messages = [:]
    }

    func openRow(_ id: String) async -> OpenedText? {
        guard let row = rows[id], isUnlocked, let opened = try? await controller.open(row: row) else { return nil }
        return OpenedText(subject: opened.subject, snippet: opened.snippet)
    }

    func openMessage(_ id: String) async -> OpenedText? {
        guard let message = messages[id], isUnlocked, let opened = try? await controller.open(message: message) else { return nil }
        return OpenedText(subject: opened.subject, snippet: opened.snippet, textBody: opened.textBody, htmlBody: opened.htmlBody)
    }

    func verify(messageIds: [String]) async {
        nonisolated(unsafe) let payloads: [SealedMessagePayload] = messageIds.compactMap { id in
            guard let m = messages[id] else { return nil }
            return m.sealed ?? SealedMessagePayload(
                id: m.id, encVersion: m.isSealed ? 1 : 0, encKeyId: 0, contentKeyWrapped: "", contentKeyEpk: "",
                subjectCiphertext: nil, textBodyCiphertext: nil, htmlBodyCiphertext: nil, snippetCiphertext: nil, rawHeadersCiphertext: nil)
        }
        nonisolated(unsafe) let meta: [String: LedgerMeta] = Dictionary(
            uniqueKeysWithValues: messageIds.compactMap { id in
                messages[id].map { (id, LedgerMeta(externalMessageId: $0.externalMessageId ?? "", receivedAt: $0.sentAt ?? "")) }
            })
        try? await controller.verify(rows: payloads, meta: meta)
    }

    func clearAlarm(_ option: MailboxOptionItem, secret: MailboxSecretInput) async -> AlarmClearResult {
        let source = SecretSource(input: secret, rpId: rpId)
        guard let outcome = try? await SwiftMailbox.shared.clearAlarm(controller: controller, option: coreOption(option), source: source)
        else { return .refused }
        switch outcome {
        case .cleared: return .cleared
        case .notRecorded: return .notRecorded
        default: return .refused
        }
    }

    /// An attachment's readable bytes: as stored when not sealed, else opened. The Kotlin copies
    /// are zeroed here; the caller zeroes the Data once shown or saved.
    /// The readable bytes in a buffer that is zeroed in place (the core's array is zeroed at once).
    func attachmentBytes(metadata: GetFileMetadataData, stored: KotlinByteArray) async -> SecretBytes? {
        guard let bytes = try? await controller.attachmentBytes(metadata: metadata, stored: stored) else { return nil }
        return SecretBytes(taking: bytes)
    }
}

// The keys of the private mailbox, made on this phone (setup, a new password, a passkey) and the
// move to transparent: the core does the crypto, this only carries the secrets across.
extension LiveMailboxBackend: MailboxKeysBackend {
    private static func result(_ c: MailboxKeyChange) -> MailboxKeyResult {
        switch c {
        case .done: .done
        case .currentWrong: .currentWrong
        case .empty: .empty
        case .tooShort: .tooShort
        case .tooCommon: .tooCommon
        case .passkeyCancelled: .passkeyCancelled
        case .passkeyNoPrf: .passkeyNoPrf
        default: .failed
        }
    }

    func beginEnrollment(password: String) async -> MailboxKeyResult {
        enrollment?.discard()
        enrollment = nil
        try? await controller.load()
        guard let start = try? await SwiftMailbox.shared.beginEnrollment(controller: controller, passphrase: password) else { return .failed }
        if let draft = start.draft {
            enrollment = draft
            return .done
        }
        switch start.problem {
        case .alreadySetUp: return .alreadySetUp
        case .empty: return .empty
        case .tooShort: return .tooShort
        case .tooCommon: return .tooCommon
        default: return .failed
        }
    }

    func enrollmentPasskey(userName: String) async -> MailboxKeyResult {
        guard let draft = enrollment else { return .failed }
        let salt = controller.freshPasskeySalt()
        let registered: (String, String)?
        do {
            registered = try await MailboxPasskey().register(rpId: rpId, userId: userId, userName: userName, saltBase64: salt)
        } catch {
            return .passkeyCancelled
        }
        guard let (credentialId, prf) = registered else { return .passkeyNoPrf }
        let added = (try? await controller.addPasskeyToDraft(draft: draft, prfSecretBase64: prf, credentialIdBase64: credentialId, saltBase64: salt).boolValue) ?? false
        return added ? .done : .passkeyNoPrf
    }

    func finishEnrollment() async -> MailboxKeyResult {
        guard let draft = enrollment else { return .failed }
        enrollment = nil
        let saved = (try? await controller.finishEnrollment(draft: draft).boolValue) ?? false
        return saved ? .done : .failed
    }

    func discardEnrollment() {
        enrollment?.discard()
        enrollment = nil
    }

    func changePassword(current: String, new: String) async -> MailboxKeyResult {
        guard let outcome = try? await controller.changePassword(current: current, next: new) else { return .failed }
        return Self.result(outcome)
    }

    func setPassword(_ new: String) async -> MailboxKeyResult {
        guard let outcome = try? await controller.setPassword(next: new) else { return .failed }
        return Self.result(outcome)
    }

    func endMinting() { controller.endMinting() }

    func addPasskey(currentPassword: String, userName: String) async -> MailboxKeyResult {
        guard let proof = controller.currentPasswordOption() else { return .failed }
        let ceremony = PasskeyCeremony(rpId: rpId, userId: userId, userName: userName)
        guard let outcome = try? await SwiftMailbox.shared.addPasskey(
            controller: controller, proof: proof, source: SecretSource(input: .passphrase(currentPassword), rpId: rpId), ceremony: ceremony)
        else { return .failed }
        return Self.result(outcome)
    }

    func removePasskey(_ id: String) async -> Bool {
        (try? await controller.removePasskey(wrapId: id).boolValue) ?? false
    }

    func requestTransparentCode() async -> MailboxCodeResult {
        guard let sent = try? await transparentMove.requestCode() else { return .notSent }
        return sent is MailResetCodeRateLimited ? .rateLimited : .sent
    }

    func makeTransparent(accountId: String, code: String?, progress: @escaping @MainActor (Int64) -> Void) async -> MailboxTransparentResult {
        do {
            // The core calls this from its own thread: the count hops to the main actor.
            nonisolated(unsafe) let report: (KotlinLong) -> Void = { n in
                let count = n.int64Value
                Task { @MainActor in progress(count) }
            }
            let outcome = try await transparentMove.run(accountId: accountId, stepUpCode: code, onProgress: report)
            switch onEnum(of: outcome) {
            case .moved(let m): return .moved(done: m.result.done, converted: m.result.converted, remaining: m.result.remaining)
            case .needsUnlock: return .needsUnlock
            case .refused(let r): return .refused(r.message)
            }
        } catch {
            return .refused("")
        }
    }
}

/// The new passkey's ceremonies, run for the core: register with PRF, then evaluate it under the core's salt.
private final class PasskeyCeremony: NSObject, MailboxPasskeyCeremony {
    private let rpId: String
    private let userId: String
    private let userName: String

    init(rpId: String, userId: String, userName: String) {
        self.rpId = rpId
        self.userId = userId
        self.userName = userName
    }

    func run(salt: String, reply: MailboxPasskeyCeremonyReply) {
        let (rpId, userId, userName) = (rpId, userId, userName)
        Task { @MainActor in
            do {
                if let (credentialId, prf) = try await MailboxPasskey().register(rpId: rpId, userId: userId, userName: userName, saltBase64: salt) {
                    reply.done(credentialIdBase64: credentialId, prfSecretBase64: prf)
                } else {
                    reply.noPrf()
                }
            } catch {
                reply.failed()
            }
        }
    }
}

/// The unlock prompt's answer, handed to the core: the typed passphrase, or the passkey's PRF.
private final class SecretSource: NSObject, MailboxSecretSource {
    private let input: MailboxSecretInput
    private let rpId: String

    init(input: MailboxSecretInput, rpId: String) {
        self.input = input
        self.rpId = rpId
    }

    func resolve(wrap: WrapBlobPayload, reply: MailboxSecretReply) {
        switch input {
        case .passphrase(let secret):
            reply.secret(value: secret)
        case .passkey:
            let rpId = rpId
            let credentialId = wrap.kdfParams?.credentialId
            let salt = wrap.kdfParams?.salt
            Task { @MainActor in
                do {
                    let prf = try await MailboxPasskey().prfSecret(rpId: rpId, credentialIdBase64: credentialId, saltBase64: salt)
                    reply.secret(value: prf)
                } catch {
                    reply.failed()
                }
            }
        }
    }
}
