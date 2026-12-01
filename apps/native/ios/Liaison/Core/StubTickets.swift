// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation

/// Tickets on the stand-in core (UI tests, previews, screenshots): a support team's inbox
/// with SLA, waiting and draft pills, a ticket whose stream holds a customer message with an
/// attachment, an agent reply approved by a person, an internal note and an agent draft
/// waiting for approval. Offline, reads answer from the "cache" and writes are refused.
@MainActor
final class StubTicketsClient: TicketsClient {
    var offline = false
    var granted = TicketsAbilities.all
    /// Tests: the next call of a name fails once with this failure (`fetchPage`, `reply`, ...).
    var failures: [String: CoreFailure] = [:]
    /// Tests: the list answers pages of this size, with a cursor, instead of one page.
    var pageSize: Int?
    /// Every write the screens made (tests read it): tool name and idempotency key.
    private(set) var writes: [(tool: String, key: String?)] = []
    var meId: String? { "u-me" }
    var serverOrigin: String? { "https://stub.liaison.test" }
    private var subscribers: [UUID: AsyncStream<TicketsEvent>.Continuation] = [:]
    /// The fixtures' clock: launch time, so relative times read the same on every run
    /// (screenshots pin the time zone to UTC).
    static let now = Date()

    private(set) var tickets: [TicketRow]
    private var details: [String: TicketDetail]

    /// Tests: `extra` more open tickets in the Support inbox (paging).
    init(extra: Int = 0) {
        let now = Self.now
        func ago(_ minutes: Double) -> Date { now.addingTimeInterval(-minutes * 60) }
        tickets = [
            TicketRow(
                id: "t-1", handle: "ticket-B2B-41", subject: "Pedal board arrived with a cracked footswitch", status: "open", priority: "high",
                party: "Jonas Weber", inboxId: "in-1", lastActivity: ago(12), unread: true, waitingOnUs: true, sla: .atRisk,
                draftReady: true, replied: false, assignedTo: "u-me", assigneeName: "Elodie Vasseur", categoryName: "Shipping"),
            TicketRow(
                id: "t-2", handle: "ticket-B2C-40", subject: "Firmware 2.4 update stuck at 80%", status: "open", priority: "urgent",
                party: "Amina Haddad", inboxId: "in-1", lastActivity: ago(55), unread: false, waitingOnUs: true, sla: .breached,
                draftReady: false, replied: false, assignedTo: nil, assigneeName: nil, categoryName: "Firmware"),
            TicketRow(
                id: "t-3", handle: "ticket-B2B-39", subject: "Invoice copy for order 1187", status: "awaiting_customer", priority: "normal",
                party: "Lucas Pereira", inboxId: "in-2", lastActivity: ago(180), unread: false, waitingOnUs: false, sla: .none,
                draftReady: false, replied: true, assignedTo: "u-2", assigneeName: "Amina Cherif", categoryName: nil),
            TicketRow(
                id: "t-4", handle: "ticket-B2C-38", subject: "Can I use the expander with the older model?", status: "awaiting_followup",
                priority: "low", party: nil, inboxId: "in-1", lastActivity: ago(60 * 26), unread: false, waitingOnUs: false, sla: .none,
                draftReady: false, replied: true, assignedTo: "u-me", assigneeName: "Elodie Vasseur", categoryName: nil),
        ]
        for i in 0..<extra {
            tickets.append(TicketRow(
                id: "t-x\(i)", handle: "ticket-B2C-\(100 + i)", subject: "Question \(i)", status: "open", priority: "normal",
                party: "Customer \(i)", inboxId: "in-1", lastActivity: ago(Double(300 + i)), unread: false, waitingOnUs: false,
                sla: .none, draftReady: false, replied: false, assignedTo: nil, assigneeName: nil, categoryName: nil))
        }
        details = [:]
        for row in tickets {
            details[row.id] = TicketDetail(
                info: TicketInfo(
                    row: row, categoryId: nil, team: "Support", followupAt: nil, contactId: row.party == nil ? nil : "c-\(row.id)",
                    contactEmail: nil, closedReason: nil, summaryText: nil, summaryStatus: nil, readByCount: 0, readers: [],
                    mergedIntoTicketId: nil),
                messages: [
                    TicketMessageItem(
                        id: "\(row.id)-m1", kind: .inbound, author: .customer(name: row.party, email: "customer@example.com"),
                        approverName: nil, createdBy: nil, at: ago(90), to: [], cc: [], body: row.subject, quoted: nil,
                        attachments: [], senderAuth: "pass"),
                ],
                olderCursor: nil, pendingDrafts: [], signature: nil)
        }
        details["t-1"] = TicketDetail(
            info: TicketInfo(
                row: tickets[0], categoryId: "cat-ship", team: "Support", followupAt: nil, contactId: "c-1",
                contactEmail: "jonas@example.com", closedReason: nil,
                summaryText: "The customer's pedal board arrived with a cracked footswitch. A replacement was offered; they asked whether a refund is possible instead.",
                summaryStatus: "ready", readByCount: 2,
                readers: [TicketReader(name: "Amina Cherif", readAt: ago(30)), TicketReader(name: "Lucas Pereira", readAt: ago(20))],
                mergedIntoTicketId: nil),
            messages: [
                TicketMessageItem(
                    id: "m-1", kind: .inbound, author: .customer(name: "Jonas Weber", email: "jonas@example.com"), approverName: nil,
                    createdBy: nil, at: ago(240), to: [], cc: [],
                    body: "Hello, the pedal board arrived today but the second footswitch is cracked. Photo attached. What can you do?",
                    quoted: nil,
                    attachments: [TicketFile(id: "f-1", filename: "footswitch.jpg", mimeType: "image/jpeg", sizeBytes: 482_113)],
                    senderAuth: "pass"),
                TicketMessageItem(
                    id: "m-2", kind: .outbound, author: .agent(name: "Elodie's agent"), approverName: "Elodie Vasseur", createdBy: "u-me",
                    at: ago(200), to: ["jonas@example.com"], cc: [],
                    body: "Hi Jonas, sorry about that. We can ship a replacement footswitch today. Could you confirm your address?",
                    quoted: "On Mon, Jonas Weber wrote:\n> Hello, the pedal board arrived today", attachments: [], senderAuth: nil),
                TicketMessageItem(
                    id: "m-3", kind: .note, author: .person(name: "Elodie Vasseur"), approverName: nil, createdBy: "u-me", at: ago(150),
                    to: [], cc: [], body: "Carrier claim opened, reference DPD-55102.", quoted: nil, attachments: [], senderAuth: nil),
                TicketMessageItem(
                    id: "m-4", kind: .inbound, author: .customer(name: "Jonas Weber", email: "jonas@example.com"), approverName: nil,
                    createdBy: nil, at: ago(12), to: [], cc: [], body: "Thanks. Could I get a refund instead of a replacement?",
                    quoted: nil, attachments: [], senderAuth: "none"),
            ],
            olderCursor: "older-1",
            pendingDrafts: [
                TicketPendingDraft(
                    approvalId: "ap-1",
                    text: "Hi Jonas, of course. We have started a full refund to your card; it shows within 5 working days.",
                    requestedBy: "Elodie Vasseur", agentName: "Elodie's agent", createdAt: ago(5)),
            ],
            signature: "Elodie Vasseur, Resonant Audio Labs support")
    }

    func abilities() async -> TicketsAbilities { granted }

    func events() -> AsyncStream<TicketsEvent> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<TicketsEvent>.makeStream(bufferingPolicy: .bufferingNewest(16))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { @MainActor in self?.subscribers[id] = nil } }
        return stream
    }

    func emit(_ event: TicketsEvent) {
        for c in subscribers.values { c.yield(event) }
    }

    /// Every keyed write the screens tried, failed ones included (tests read the keys sent).
    private(set) var attempts: [(tool: String, key: String)] = []

    private func attempt(_ tool: String, _ key: String) throws(CoreFailure) {
        attempts.append((tool, key))
        try online(tool)
    }

    private func online(_ name: String = "") throws(CoreFailure) {
        if offline { throw CoreFailure.offline }
        if let failure = failures.removeValue(forKey: name) { throw failure }
    }

    private func matches(_ row: TicketRow, _ query: TicketQuery) -> Bool {
        if query.isSearch { return row.subject.localizedCaseInsensitiveContains(query.text) || row.handle.contains(query.text) }
        if let inbox = query.inboxId, row.inboxId != inbox { return false }
        switch query.view {
        case .needsAttention: return row.waitingOnUs && row.status != "closed"
        case .awaitingCustomer: return row.status == "awaiting_customer"
        case .followUps: return row.status == "awaiting_followup"
        case .closed: return row.status == "closed"
        case .allOpen: return row.status != "closed"
        }
    }

    func fetchPage(_ query: TicketQuery, cursor: String?) async throws(CoreFailure) -> TicketPage {
        try online(query.isSearch ? "search" : "fetchPage")
        let rows = tickets.filter { matches($0, query) }
        guard let size = pageSize else { return TicketPage(rows: cursor == nil ? rows : [], nextCursor: nil, total: rows.count) }
        let start = cursor.flatMap(Int.init) ?? 0
        let slice = Array(rows.dropFirst(start).prefix(size))
        let next = start + size < rows.count ? String(start + size) : nil
        return TicketPage(rows: slice, nextCursor: next, total: rows.count)
    }

    func cachedPage(_ query: TicketQuery) -> TicketPage? {
        query.isSearch ? nil : TicketPage(rows: tickets.filter { matches($0, query) }, nextCursor: nil, total: nil)
    }

    func count(_ view: TicketView) async throws(CoreFailure) -> Int {
        try online()
        return tickets.filter { matches($0, TicketQuery(view: view)) }.count
    }

    func fetchInboxes() async throws(CoreFailure) -> [TicketInboxRef] {
        try online()
        return [
            TicketInboxRef(id: "in-1", name: "Support", unread: 1, connectedAccountId: "acc-1", isDefaultForCreate: true),
            TicketInboxRef(id: "in-2", name: "Billing", unread: 0, connectedAccountId: nil),
        ]
    }

    func fetchCategories() async throws(CoreFailure) -> [TicketCategoryRef] {
        try online()
        return [
            TicketCategoryRef(id: "cat-ship", name: "Shipping", parentId: nil),
            TicketCategoryRef(id: "cat-damage", name: "Damaged in transit", parentId: "cat-ship"),
            TicketCategoryRef(id: "cat-fw", name: "Firmware", parentId: nil),
        ]
    }

    func fetchTemplates() async throws(CoreFailure) -> [TicketTemplate] {
        try online()
        return [TicketTemplate(id: "tpl-1", name: "Replacement on its way", body: "A replacement is on its way; you will get the tracking link by email.")]
    }

    func fetchMembers() async throws(CoreFailure) -> [TicketMember] {
        try online()
        return [TicketMember(id: "u-me", name: "Elodie Vasseur"), TicketMember(id: "u-2", name: "Amina Cherif"), TicketMember(id: "u-3", name: "Lucas Pereira")]
    }

    func fetchMailAccounts() async throws(CoreFailure) -> [TicketInboxRef] {
        try online()
        return [TicketInboxRef(id: "acc-me", name: "elodie@resonantaudiolabs.example", unread: 0)]
    }

    func fetchTicket(id: String) async throws(CoreFailure) -> TicketDetail {
        try online("fetchTicket")
        guard let detail = details[id] ?? details.values.first(where: { $0.info.row.handle == id }) else {
            throw CoreFailure.rejected(status: 404, code: nil)
        }
        return detail
    }

    func cachedTicket(id: String) -> TicketDetail? { details[id] }

    func fetchOlder(ticketId: String, cursor: String) async throws(CoreFailure) -> (messages: [TicketMessageItem], olderCursor: String?) {
        try online()
        let first = TicketMessageItem(
            id: "\(ticketId)-older", kind: .inbound, author: .customer(name: "Jonas Weber", email: nil), approverName: nil, createdBy: nil,
            at: Self.now.addingTimeInterval(-86_400 * 3), to: [], cc: [], body: "Order placed, thanks!", quoted: nil, attachments: [],
            senderAuth: nil)
        return ([first], nil)
    }

    func markRead(ticketId: String) async {
        guard !offline, let i = tickets.firstIndex(where: { $0.id == ticketId }) else { return }
        tickets[i].unread = false
    }

    private func record(_ tool: String, _ key: String? = nil) throws(CoreFailure) -> TicketWriteOutcome {
        try online()
        writes.append((tool, key))
        return .done
    }

    private func update(_ id: String, _ change: (inout TicketRow) -> Void) {
        if let i = tickets.firstIndex(where: { $0.id == id }) { change(&tickets[i]) }
        if var d = details[id] {
            change(&d.info.row)
            details[id] = d
        }
    }

    func reply(ticketId: String, text: String, cc: [String], attachmentSessionId: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        try attempt("reply", key)
        writes.append(("reply", key))
        return .pending(approvalId: "ap-reply")
    }

    func addNote(ticketId: String, text: String, attachmentSessionId: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let outcome = try record("addNote", key)
        if var d = details[ticketId] {
            d.messages.append(TicketMessageItem(
                id: "note-\(key)", kind: .note, author: .person(name: "Elodie Vasseur"), approverName: nil, createdBy: "u-me",
                at: Self.now, to: [], cc: [], body: text, quoted: nil, attachments: [], senderAuth: nil))
            details[ticketId] = d
        }
        return outcome
    }

    func editNote(ticketId: String, messageId: String, text: String) async throws(CoreFailure) -> TicketWriteOutcome {
        try online()
        writes.append(("editNote", nil))
        return .pending(approvalId: "ap-edit")
    }

    func deleteNote(ticketId: String, messageId: String) async throws(CoreFailure) -> TicketWriteOutcome {
        try online()
        writes.append(("deleteNote", nil))
        return .pending(approvalId: "ap-delete")
    }

    func create(
        subject: String, contactEmail: String?, contactName: String?, priority: String?, inboxId: String?, message: String?, key: String
    ) async throws(CoreFailure) -> (TicketWriteOutcome, ticketId: String?) {
        try attempt("create", key)
        return (try record("create", key), "t-1")
    }

    func assign(ticketId: String, to userId: String?) async throws(CoreFailure) -> TicketWriteOutcome {
        let outcome = try record("assign")
        let name = try await fetchMembers().first { $0.id == userId }?.name
        update(ticketId) {
            $0.assignedTo = userId
            $0.assigneeName = name
        }
        return outcome
    }

    func setStatus(ticketId: String, status: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let outcome = try record("setStatus")
        update(ticketId) { $0.status = status }
        return outcome
    }

    func setPriority(ticketId: String, priority: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let outcome = try record("setPriority")
        update(ticketId) { $0.priority = priority }
        return outcome
    }

    func setCategory(ticketId: String, categoryId: String?) async throws(CoreFailure) -> TicketWriteOutcome { try record("setCategory") }
    func setFollowup(ticketId: String, at: Date?) async throws(CoreFailure) -> TicketWriteOutcome { try record(at == nil ? "clearFollowup" : "setFollowup") }

    func close(ticketId: String, reason: String, finalReply: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        try attempt("close", key)
        writes.append(("close", key))
        return .pending(approvalId: "ap-close")
    }

    func reopen(ticketId: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let outcome = try record("reopen")
        update(ticketId) { $0.status = "open" }
        return outcome
    }

    func nudge(ticketId: String, text: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        try attempt("nudge", key)
        writes.append(("nudge", key))
        return .pending(approvalId: "ap-nudge")
    }

    func convertToMail(ticketId: String, accountId: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome { try record("convertToMail", key) }
    /// Tests: the target of each merge that ran.
    private(set) var mergedInto: [String] = []

    func merge(ticketId: String, into target: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        try attempt("merge", key)
        mergedInto.append(target)
        return try record("merge", key)
    }
    func setAudience(ticketId: String, audience: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome {
        try record("setAudience", key)
    }

    func move(ticketIds: [String], toInbox inboxId: String) async throws(CoreFailure) -> TicketWriteOutcome {
        let outcome = try record("ticketsMove")
        for id in ticketIds { update(id) { $0.inboxId = inboxId } }
        return outcome
    }

    func summary(ticketId: String, regenerate: Bool) async throws(CoreFailure) -> TicketWriteOutcome {
        try record(regenerate ? "regenerateSummary" : "ensureSummary")
    }

    /// Tests: the drafts' text as the server holds it now (a rewrite in place), by approval id.
    var draftTextNow: [String: String] = [:]

    func approveDraft(approvalId: String, seenText: String) async throws(CoreFailure) -> DraftOutcome {
        if let now = draftTextNow[approvalId], now != seenText {
            try online()
            return .changed
        }
        _ = try record("approve")
        for (id, var d) in details where d.pendingDrafts.contains(where: { $0.approvalId == approvalId }) {
            d.pendingDrafts.removeAll { $0.approvalId == approvalId }
            details[id] = d
        }
        return .approved
    }

    func denyDraft(approvalId: String) async throws(CoreFailure) {
        _ = try record("deny")
        for (id, var d) in details where d.pendingDrafts.contains(where: { $0.approvalId == approvalId }) {
            d.pendingDrafts.removeAll { $0.approvalId == approvalId }
            details[id] = d
        }
    }

    func download(_ file: TicketFile) async throws(CoreFailure) -> URL {
        try online()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(file.filename)
        try? Data("stub".utf8).write(to: url)
        return url
    }
}
#endif
