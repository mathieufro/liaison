// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Tickets on the Kotlin core (`TicketsClient`: the `/api/app-tools/tickets/*` routes, the
/// person's scopes and approvals): each screen's last answer kept in the core's offline cache
/// (entity rows, wiped with the session), the realtime `tickets` events, files through the
/// conversation client (bearer only to the server's own origin).
@MainActor
final class LiveTicketsClient: TicketsClient {
    private let connection: ServerConnection
    private let chat: ChatClient
    private let core: LiaisonCore.TicketsClient
    private var subscribers: [UUID: AsyncStream<TicketsEvent>.Continuation] = [:]
    private var eventsTask: Task<Void, Never>?

    init(connection: ServerConnection, chat: ChatClient) {
        self.connection = connection
        self.chat = chat
        core = LiaisonCore.TicketsClient(api: connection.api)
    }

    deinit { eventsTask?.cancel() }

    private var scope: SessionScope? { connection.sessionScope.value }
    var meId: String? { scope?.userId }
    var serverOrigin: String? { connection.origin.origin }

    // ---- realtime ------------------------------------------------------------------

    func attach(_ opened: RealtimeSession?) {
        eventsTask?.cancel()
        guard let opened else { return }
        eventsTask = Task { [weak self] in
            for await event in opened.events { self?.handle(event) }
        }
    }

    func detach() {
        eventsTask?.cancel()
        eventsTask = nil
    }

    func events() -> AsyncStream<TicketsEvent> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<TicketsEvent>.makeStream(bufferingPolicy: .bufferingNewest(64))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.subscribers[id] = nil }
        }
        return stream
    }

    private func send(_ event: TicketsEvent) {
        for continuation in subscribers.values { continuation.yield(event) }
    }

    private func handle(_ event: RealtimeEvent) {
        guard let change = TicketChangeCompanion.shared.of(event: event) else { return }
        switch onEnum(of: change) {
        case .ticketChanged(let c):
            if c.action == "merged" || c.action == "delete" { forget(TicketsCacheKey.ticket(c.ticketId)) }
            send(.ticketChanged(id: c.ticketId))
        case .conversation(let c): send(.conversation(ticketId: c.ticketId))
        case .sla(let s): send(.ticketChanged(id: s.ticketId))
        case .lists: send(.lists)
        case .resync: send(.resync)
        }
    }

    // ---- cache ---------------------------------------------------------------------

    private static let pageKind = "tickets-page"
    private static let ticketKind = "tickets-ticket"

    private func forget(_ id: String) {
        guard let scope, let cache = connection.cache else { return }
        cache.removeEntity(scope: scope, kind: Self.ticketKind, id: id)
    }

    /// Runs one core call, mapping its error.
    private func call<T>(_ body: () async throws -> T) async throws(CoreFailure) -> T {
        do { return try await body() } catch { throw CoreFailure.from(error) }
    }

    // ---- reads ---------------------------------------------------------------------

    func abilities() async -> TicketsAbilities {
        guard let permissions = try? await core.permissions() else { return .none }
        return TicketsAbilities(canWrite: permissions.write, canReply: permissions.reply, canClose: permissions.close)
    }

    private func coreQuery(_ query: TicketQuery) -> LiaisonCore.TicketQuery {
        let view = LiaisonCore.TicketView.companion.of(key: query.view.rawValue) ?? LiaisonCore.TicketView.companion.DEFAULT
        return LiaisonCore.TicketQuery(view: view, inboxId: query.inboxId, categoryId: query.categoryId, text: query.text)
    }

    /// Ticket ids an agent drafted a reply for (pending `tickets:reply` approvals): "Draft ready".
    private func draftTickets() async -> Set<String> {
        let api = connection.api
        guard let items = try? await api.listApprovals(
            // `app` scopes only the decidable feed: status + app alone is no valid query (400, no draft ever showed).
            query: ApprovalsQuery.companion.decidableByMe(app: "tickets"),
            traceId: TraceId.shared.next())
        else { return [] }
        return Set(items.filter { $0.toolName == "tickets:reply" }.compactMap { JSONValue.parse(SwiftJson.shared.approvalPayload(item: $0))?["ticketId"]?.string })
    }

    func fetchPage(_ query: TicketQuery, cursor: String?) async throws(CoreFailure) -> TicketPage {
        let core = core
        let asked = coreQuery(query)
        let page: LiaisonCore.TicketPage
        do {
            page = try await core.search(query: asked, cursor: cursor, limit: LiaisonCore.TicketsClient.companion.PAGE)
        } catch {
            // The search index is down (the core's isSearchUnavailable): said as such, so the
            // inbox tells it apart from any other failure of a search.
            if let api = (error as NSError).userInfo["KotlinException"] as? ApiError, api.isSearchUnavailable() {
                throw CoreFailure.rejected(status: 503, code: "SEARCH_UNAVAILABLE")
            }
            throw CoreFailure.from(error)
        }
        let drafts = await draftTickets()
        let now = Date()
        let result = TicketPage(
            rows: page.items.map { Self.row($0, drafts: drafts, now: now) },
            nextCursor: page.nextCursor,
            total: page.totalCount.map { Int(truncating: $0) })
        if cursor == nil, !query.isSearch, let scope, let cache = connection.cache {
            cache.putEntity(scope: scope, kind: Self.pageKind, id: query.cacheKey, value: page, serializer: LiaisonCore.TicketPage.companion.serializer())
        }
        return result
    }

    func cachedPage(_ query: TicketQuery) -> TicketPage? {
        guard !query.isSearch, let scope, let cache = connection.cache,
              let page = cache.entity(scope: scope, kind: Self.pageKind, id: query.cacheKey, serializer: LiaisonCore.TicketPage.companion.serializer())
                as? LiaisonCore.TicketPage
        else { return nil }
        return TicketPage(rows: page.items.map { Self.row($0, drafts: [], now: Date()) }, nextCursor: nil, total: nil)
    }

    func count(_ view: TicketView) async throws(CoreFailure) -> Int {
        let core = core
        let v = LiaisonCore.TicketView.companion.of(key: view.rawValue) ?? LiaisonCore.TicketView.companion.DEFAULT
        return Int(try await call { try await core.count(view: v) })
    }

    func fetchInboxes() async throws(CoreFailure) -> [TicketInboxRef] {
        let core = core
        let inboxes = try await call { try await core.inboxes() }
        let counts = (try? await core.inboxCounts())?.counts ?? []
        let unread = Dictionary(counts.map { ($0.inboxId, Int($0.unread)) }, uniquingKeysWith: { a, _ in a })
        return inboxes.filter { $0.archivedAt == nil }.map {
            TicketInboxRef(
                id: $0.id, name: $0.name.isEmpty ? ($0.emailAddress ?? "") : $0.name, unread: unread[$0.id] ?? 0,
                connectedAccountId: $0.connectedAccountId, isDefaultForCreate: $0.isDefaultForCreate)
        }
    }

    func fetchCategories() async throws(CoreFailure) -> [TicketCategoryRef] {
        let core = core
        let all = try await call { try await core.categories() }.filter { $0.archivedAt == nil }
        // Parents first, each followed by its children (two levels at most).
        let parents = all.filter { $0.parentId == nil }.sorted { $0.sortOrder < $1.sortOrder }
        var out: [TicketCategoryRef] = []
        for parent in parents {
            out.append(TicketCategoryRef(id: parent.id, name: parent.name, parentId: nil))
            for child in all.filter({ $0.parentId == parent.id }).sorted(by: { $0.sortOrder < $1.sortOrder }) {
                out.append(TicketCategoryRef(id: child.id, name: child.name, parentId: parent.id))
            }
        }
        return out
    }

    func fetchTemplates() async throws(CoreFailure) -> [TicketTemplate] {
        let core = core
        return try await call { try await core.templates() }.map { TicketTemplate(id: $0.id, name: $0.name, body: $0.bodyText) }
    }

    func fetchMembers() async throws(CoreFailure) -> [TicketMember] {
        try await chat.members(nil).filter { $0.kind == .user }.map { TicketMember(id: $0.id, name: $0.label) }
    }

    func fetchMailAccounts() async throws(CoreFailure) -> [TicketInboxRef] {
        let core = core
        return try await call { try await core.ownMailAccounts() }.map {
            TicketInboxRef(id: $0.id, name: $0.emailAddress ?? $0.displayName ?? "", unread: 0, connectedAccountId: $0.id)
        }
    }

    func fetchTicket(id: String) async throws(CoreFailure) -> TicketDetail {
        let core = core
        let answer = try await call {
            try await core.get(ticketId: id, messagesLimit: LiaisonCore.TicketsClient.companion.MESSAGES_PAGE, messagesCursor: nil)
        }
        guard let detail = Self.detail(answer) else { throw CoreFailure.rejected(status: 404, code: nil) }
        if let scope, let cache = connection.cache {
            cache.putEntity(scope: scope, kind: Self.ticketKind, id: id, value: answer, serializer: LiaisonCore.TicketDetail.companion.serializer())
        }
        return detail
    }

    func cachedTicket(id: String) -> TicketDetail? {
        guard let scope, let cache = connection.cache,
              let answer = cache.entity(scope: scope, kind: Self.ticketKind, id: id, serializer: LiaisonCore.TicketDetail.companion.serializer())
                as? LiaisonCore.TicketDetail
        else { return nil }
        return Self.detail(answer)
    }

    func fetchOlder(ticketId: String, cursor: String) async throws(CoreFailure) -> (messages: [TicketMessageItem], olderCursor: String?) {
        let core = core
        let answer = try await call {
            try await core.get(ticketId: ticketId, messagesLimit: LiaisonCore.TicketsClient.companion.MESSAGES_PAGE, messagesCursor: cursor)
        }
        return (answer.messages.items.reversed().map(Self.message), answer.messages.nextCursor)
    }

    func markRead(ticketId: String) async {
        try? await core.markRead(ticketId: ticketId)
    }

    // ---- writes --------------------------------------------------------------------

    private func outcome(_ write: TicketWrite) -> TicketWriteOutcome {
        switch onEnum(of: write) {
        case .done: .done
        case .pending(let p): .pending(approvalId: p.approvalRequestId)
        }
    }

    private func key() -> String { UUID().uuidString }

    func reply(ticketId: String, text: String, cc: [String], attachmentSessionId: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core
        return outcome(try await call {
            try await core.reply(ticketId: ticketId, text: text, key: key, cc: cc, attachmentSessionId: attachmentSessionId)
        })
    }

    func addNote(ticketId: String, text: String, attachmentSessionId: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core
        return outcome(try await call { try await core.addNote(ticketId: ticketId, text: text, key: key, attachmentSessionId: attachmentSessionId) })
    }

    func editNote(ticketId: String, messageId: String, text: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core, k = key()
        return outcome(try await call { try await core.editNote(ticketId: ticketId, messageId: messageId, text: text, key: k) })
    }

    func deleteNote(ticketId: String, messageId: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core, k = key()
        return outcome(try await call { try await core.deleteNote(ticketId: ticketId, messageId: messageId, key: k) })
    }

    func create(
        subject: String, contactEmail: String?, contactName: String?, priority: String?, inboxId: String?, message: String?, key: String
    ) async throws(CoreFailure) -> (TicketWriteOutcome, ticketId: String?) {
        let core = core
        let write = try await call {
            try await core.create(
                subject: subject, key: key, contactEmail: contactEmail, contactName: contactName, priority: priority,
                sourceInboxId: inboxId, initialMessage: message)
        }
        if case .done(let done) = onEnum(of: write) {
            return (.done, JsonFields.shared.string(element: done.data, key: "ticketId"))
        }
        return (outcome(write), nil)
    }

    func assign(ticketId: String, to userId: String?) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core, k = key()
        return outcome(try await call { try await core.assign(ticketId: ticketId, userId: userId, key: k) })
    }

    func setStatus(ticketId: String, status: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core, k = key()
        return outcome(try await call { try await core.setStatus(ticketId: ticketId, status: status, key: k) })
    }

    func setPriority(ticketId: String, priority: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core, k = key()
        return outcome(try await call { try await core.setPriority(ticketId: ticketId, priority: priority, key: k) })
    }

    func setCategory(ticketId: String, categoryId: String?) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core, k = key()
        return outcome(try await call { try await core.setCategory(ticketId: ticketId, categoryId: categoryId, key: k) })
    }

    func setFollowup(ticketId: String, at: Date?) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core, k = key()
        if let at {
            let iso = TicketDates.iso(at)
            return outcome(try await call { try await core.setFollowup(ticketId: ticketId, atIso: iso, key: k) })
        }
        return outcome(try await call { try await core.clearFollowup(ticketId: ticketId, key: k) })
    }

    func close(ticketId: String, reason: String, finalReply: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core
        return outcome(try await call { try await core.close(ticketId: ticketId, reason: reason, key: key, finalReply: finalReply) })
    }

    func reopen(ticketId: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core, k = key()
        return outcome(try await call { try await core.reopen(ticketId: ticketId, key: k) })
    }

    func nudge(ticketId: String, text: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core
        return outcome(try await call { try await core.nudge(ticketId: ticketId, text: text, key: key) })
    }

    func convertToMail(ticketId: String, accountId: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core
        return outcome(try await call { try await core.convertToMail(ticketId: ticketId, accountId: accountId, key: key, note: nil) })
    }

    func merge(ticketId: String, into target: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core
        return outcome(try await call { try await core.mergeInto(ticketId: ticketId, targetTicket: target, key: key, note: nil) })
    }

    func move(ticketIds: [String], toInbox inboxId: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core
        var pending: String??
        for id in ticketIds {
            let k = key()
            if case .pending(let a) = outcome(try await call { try await core.moveToInbox(ticketId: id, inboxId: inboxId, key: k) }) { pending = a }
        }
        if let pending { return .pending(approvalId: pending) }
        return .done
    }

    func summary(ticketId: String, regenerate: Bool) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core, k = key()
        return outcome(try await call { try await core.summary(ticketId: ticketId, regenerate: regenerate, key: k) })
    }

    // ---- agent drafts (the shared approval decide) ----------------------------------

    func approveDraft(approvalId: String, seenText: String) async throws(CoreFailure) -> DraftOutcome {
        let core = core
        let decision = try await call { try await core.approveDraft(approvalId: approvalId, seenText: seenText) }
        switch decision {
        case .approved: return .approved
        case .awaitingSecond: return .awaitingSecond
        case .changed: return .changed
        case .gone: return .gone
        }
    }

    func setAudience(ticketId: String, audience: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let core = core
        return outcome(try await call { try await core.setAudience(ticketId: ticketId, audience: audience, key: key) })
    }

    func denyDraft(approvalId: String) async throws(CoreFailure) {
        let api = connection.api
        try await call {
            _ = try await api.decideApproval(id: approvalId, body: DecideApprovalRequestDeny(reason: nil), traceId: TraceId.shared.next())
        }
    }

    func download(_ file: TicketFile) async throws(CoreFailure) -> URL {
        try await chat.downloadURL(fileId: file.id, thumbnail: false)
    }

    // ---- mapping -------------------------------------------------------------------

    /// The SLA risk window of the web (`SLA_RISK_WINDOW_MS`, one hour).
    static let slaRiskWindow: TimeInterval = 3600

    static func sla(_ t: LiaisonCore.Ticket, now: Date) -> TicketSla {
        if t.firstResponseAt != nil || t.isClosed { return .none }
        if t.slaBreachedAt != nil { return .breached }
        guard let deadline = TicketDates.parse(t.slaDeadline) else { return .none }
        if deadline <= now { return .breached }
        return deadline.timeIntervalSince(now) < slaRiskWindow ? .atRisk : .none
    }

    static func row(_ t: LiaisonCore.Ticket, drafts: Set<String>, now: Date) -> TicketRow {
        TicketRow(
            id: t.id, handle: t.handle, subject: t.subject, status: t.status, priority: t.priority, party: t.party,
            inboxId: t.sourceInboxId, lastActivity: TicketDates.parse(t.lastMessageAt ?? t.updatedAt),
            unread: t.unread, waitingOnUs: t.status == "open" && t.waitingOnUs, sla: sla(t, now: now),
            draftReady: drafts.contains(t.id), replied: t.status == "awaiting_customer",
            assignedTo: t.assignedTo, assigneeName: t.assigneeLabel, categoryName: t.categoryLabel)
    }

    static func author(_ m: LiaisonCore.TicketMessage) -> TicketAuthor {
        if m.isInbound { return .customer(name: m.fromName, email: m.fromEmail) }
        if let label = m.authorLabel, label.hasPrefix("Routine") {
            let name = label.split(separator: ":", maxSplits: 1).dropFirst().first.map { $0.trimmingCharacters(in: .whitespaces) }
            return .routine(name: name?.isEmpty == false ? name : nil)
        }
        guard let name = m.authorName, !name.isEmpty else {
            if let fromName = m.fromName { return .person(name: fromName) }
            return .unknown
        }
        // An agent's display name ("Elodie's agent", "Personal agent", a role agent): the
        // server writes it as the author of an agent's reply, never the approver's.
        if name.hasSuffix("'s agent") || name == "Personal agent" || (m.createdBy == nil && m.approvedBy != nil) {
            return .agent(name: name)
        }
        return .person(name: name)
    }

    static func message(_ m: LiaisonCore.TicketMessage) -> TicketMessageItem {
        let kind: TicketMessageItem.Kind =
            switch m.kind {
            case "note": .note
            case "outbound": .outbound
            case "outbound-pending": .pending
            default: .inbound
            }
        let text = m.textBody.flatMap { $0.isEmpty ? nil : $0 } ?? m.htmlBody.map(TicketText.plain(fromHTML:)) ?? m.snippet ?? ""
        let split = TicketText.splitQuoted(text)
        let author = author(m)
        return TicketMessageItem(
            id: m.id, kind: kind, author: author,
            approverName: m.approverName, createdBy: m.createdBy, at: TicketDates.parse(m.at),
            to: m.to, cc: m.cc, body: split.body, quoted: split.quoted,
            // Inline files too: the body is shown as text, so a screenshot pasted inline is
            // reachable only from this list (an inline image referenced by the HTML stays
            // listed, as on Android).
            attachments: m.attachments.map {
                TicketFile(id: $0.id, filename: $0.filename, mimeType: $0.mimeType, sizeBytes: $0.sizeBytes)
            },
            senderAuth: m.senderAuth)
    }

    static func detail(_ d: LiaisonCore.TicketDetail) -> TicketDetail? {
        guard let t = d.ticket else { return nil }
        let info = TicketInfo(
            row: row(t, drafts: d.pendingReplyDrafts.isEmpty ? [] : [t.id], now: Date()),
            categoryId: t.categoryId, team: t.team, followupAt: TicketDates.parse(t.followupAt), contactId: t.contactId,
            contactEmail: t.participantEmail ?? t.contact?.email, closedReason: t.closedReason,
            summaryText: t.summaryText, summaryStatus: t.summaryStatus, readByCount: Int(t.readByCount),
            readers: t.readByRecent.map { TicketReader(name: $0.name ?? "", readAt: TicketDates.parse($0.readAt)) },
            mergedIntoTicketId: t.mergedIntoTicketId)
        // The server answers newest first; the stream reads oldest first.
        return TicketDetail(
            info: info, messages: d.messages.items.reversed().map(message), olderCursor: d.messages.nextCursor,
            pendingDrafts: d.pendingReplyDrafts.map {
                TicketPendingDraft(
                    approvalId: $0.approvalId, text: $0.textBody, requestedBy: $0.requestedBy?.name, agentName: $0.agent?.name,
                    createdAt: TicketDates.parse($0.createdAt))
            },
            signature: d.composeSignatureText)
    }
}
