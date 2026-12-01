// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// The inbox's smart views (charter `app-tab:tickets:inbox`), in chip order. The params each
/// one sends are the core's (`TicketQuery`), the same the web's `paramsForSmartFilter` sends.
enum TicketView: String, CaseIterable, Codable, Sendable, Hashable {
    case needsAttention = "needs-attention"
    case awaitingCustomer = "awaiting-customer"
    case followUps = "follow-ups"
    case closed
    case allOpen = "all-open"

    var titleKey: String {
        switch self {
        case .needsAttention: "tickets.smart.needsAttention"
        case .awaitingCustomer: "tickets.smart.awaitingCustomer"
        case .followUps: "tickets.smart.followUps"
        case .closed: "tickets.smart.closed"
        case .allOpen: "tickets.smart.allOpen"
        }
    }
}

/// What the inbox list shows: a view, an inbox or a category from the navigator, or a search
/// (across every ticket, closed ones included).
struct TicketQuery: Hashable, Codable, Sendable {
    var view: TicketView = .allOpen
    var inboxId: String?
    var categoryId: String?
    var text = ""

    var isSearch: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// The offline cache key of this list (searches are never cached).
    var cacheKey: String { "v:\(view.rawValue):\(inboxId ?? ""):\(categoryId ?? "")" }
}

/// SLA state of a ticket: a calm pill, never an alarm (charter mustNever).
enum TicketSla: String, Codable, Sendable {
    case none, atRisk, breached
}

/// One inbox row.
struct TicketRow: Identifiable, Hashable, Codable, Sendable {
    let id: String
    /// The ticket's handle with the organization's ID prefix: the only id ever shown.
    var handle: String
    var subject: String
    var status: String
    var priority: String
    /// The contact's name or email; nil reads "No contact".
    var party: String?
    var inboxId: String?
    var lastActivity: Date?
    var unread: Bool
    var waitingOnUs: Bool
    var sla: TicketSla
    /// A reply drafted by an agent waits for approval ("Draft ready", never "sent").
    var draftReady: Bool
    /// The last message on the ticket is ours.
    var replied: Bool
    var assignedTo: String?
    var assigneeName: String?
    var categoryName: String?
}

struct TicketPage: Codable, Sendable, Equatable {
    var rows: [TicketRow]
    var nextCursor: String?
    var total: Int?
}

struct TicketInboxRef: Identifiable, Hashable, Codable, Sendable {
    let id: String
    var name: String
    var unread: Int
    /// A mail inbox connected to an account (convert to mail needs one).
    var connectedAccountId: String?
    var isDefaultForCreate = false
}

struct TicketCategoryRef: Identifiable, Hashable, Codable, Sendable {
    let id: String
    var name: String
    var parentId: String?
}

struct TicketTemplate: Identifiable, Hashable, Codable, Sendable {
    let id: String
    var name: String
    var body: String
}

struct TicketMember: Identifiable, Hashable, Codable, Sendable {
    let id: String
    var name: String
}

/// A file attached to a ticket message (kernel file id).
struct TicketFile: Identifiable, Hashable, Codable, Sendable {
    let id: String
    var filename: String
    var mimeType: String
    var sizeBytes: Int64
    var isImage: Bool { mimeType.hasPrefix("image/") }
}

/// Who wrote a message, already resolved for display (charter: an agent reads with its
/// own name, localized; a routine "Routine: {name}"; a person their name).
enum TicketAuthor: Hashable, Codable, Sendable {
    case customer(name: String?, email: String?)
    case person(name: String)
    case agent(name: String)
    case routine(name: String?)
    case unknown

    var display: String {
        switch self {
        case .customer(let name, let email): name ?? email ?? String(localized: "native.tickets.customer")
        case .person(let name): name
        case .agent(let name): DisplayName.of(name)
        case .routine(let name):
            name.map { String(format: String(localized: "native.tickets.routine"), $0) }
                ?? String(localized: "native.tickets.routineUnnamed")
        case .unknown: String(localized: "kernel.deletedUser")
        }
    }

    var isAgent: Bool {
        switch self {
        case .agent, .routine: true
        default: false
        }
    }
}

/// One entry of a ticket's conversation stream.
struct TicketMessageItem: Identifiable, Hashable, Codable, Sendable {
    enum Kind: String, Codable, Sendable { case inbound, outbound, pending, note }

    let id: String
    var kind: Kind
    var author: TicketAuthor
    /// The person who approved an agent's or a gated send, when not the author.
    var approverName: String?
    var createdBy: String?
    var at: Date?
    var to: [String]
    var cc: [String]
    /// The body as plain text, the quoted part split off (shown collapsed).
    var body: String
    var quoted: String?
    var attachments: [TicketFile]
    /// `verified`, `failed` or nil (inbound mail only).
    var senderAuth: String?

    var isNote: Bool { kind == .note }
}

/// A reply an agent drafted, waiting for a person's approval: the shared approval card.
struct TicketPendingDraft: Identifiable, Hashable, Codable, Sendable {
    var id: String { approvalId }
    let approvalId: String
    var text: String
    var requestedBy: String?
    var agentName: String?
    var createdAt: Date?
}

struct TicketReader: Hashable, Codable, Sendable {
    var name: String
    var readAt: Date?
}

/// A ticket's header, actions and summary.
struct TicketInfo: Hashable, Codable, Sendable {
    var row: TicketRow
    var categoryId: String?
    var team: String?
    var followupAt: Date?
    var contactId: String?
    var contactEmail: String?
    var closedReason: String?
    var summaryText: String?
    var summaryStatus: String?
    var readByCount: Int
    var readers: [TicketReader]
    var mergedIntoTicketId: String?
}

/// The ticket screen's read: the ticket, one page of its stream (oldest first), and the
/// agent drafts waiting for approval.
struct TicketDetail: Codable, Sendable, Equatable {
    var info: TicketInfo
    var messages: [TicketMessageItem]
    /// Older messages exist: "Load more" asks with this cursor.
    var olderCursor: String?
    var pendingDrafts: [TicketPendingDraft]
    var signature: String?
}

/// What a write answered: done, or parked for approval (never shown as sent).
enum TicketWriteOutcome: Equatable, Sendable {
    case done
    case pending(approvalId: String?)
}

/// What approving an agent's draft did (the core's DraftDecision).
enum DraftOutcome: Equatable, Sendable {
    case approved
    /// Approved by this person; a second approver is required before it is sent.
    case awaitingSecond
    /// The draft changed since the card showed it: nothing was approved.
    case changed
    /// Already decided, withdrawn or expired.
    case gone
}

/// Realtime changes the tickets screens fold in.
enum TicketsEvent: Equatable, Sendable {
    /// A ticket changed (status, assignee, SLA, read state) or was created, merged, moved.
    case ticketChanged(id: String)
    /// A message or note was added, edited or deleted on the ticket.
    case conversation(ticketId: String)
    /// Inboxes, categories or teams changed.
    case lists
    /// The socket missed events: reload what is shown.
    case resync
}

/// What the signed-in person may do with tickets, read from the session's scopes (the core's
/// `TicketPermissions`), to show only what they may do; the server decides every call. A scope
/// covers itself and everything under it (`tickets` covers `tickets:tickets:reply`).
struct TicketsAbilities: Equatable, Sendable {
    var canWrite: Bool
    var canReply: Bool
    var canClose: Bool

    static let none = TicketsAbilities(canWrite: false, canReply: false, canClose: false)
    static let all = TicketsAbilities(canWrite: true, canReply: true, canClose: true)

    init(canWrite: Bool, canReply: Bool, canClose: Bool) {
        self.canWrite = canWrite
        self.canReply = canReply
        self.canClose = canClose
    }

    init(scopes: [String]) {
        canWrite = Self.covers(scopes, "tickets:tickets:write")
        canReply = Self.covers(scopes, "tickets:tickets:reply")
        canClose = Self.covers(scopes, "tickets:tickets:close")
    }

    static func covers(_ granted: [String], _ required: String) -> Bool {
        granted.contains { $0 == "*" || $0 == required || required.hasPrefix($0 + ":") }
    }
}

/// Tickets on a server: the inbox, a ticket and its actions (P4 T4.2).
@MainActor
protocol TicketsClient: AnyObject {
    func abilities() async -> TicketsAbilities
    var meId: String? { get }
    /// The server's origin (`https://host`), for a ticket's share link.
    var serverOrigin: String? { get }

    func fetchPage(_ query: TicketQuery, cursor: String?) async throws(CoreFailure) -> TicketPage
    func cachedPage(_ query: TicketQuery) -> TicketPage?
    /// The count of a smart view (nil before it is counted: no number shown).
    func count(_ view: TicketView) async throws(CoreFailure) -> Int
    func fetchInboxes() async throws(CoreFailure) -> [TicketInboxRef]
    func fetchCategories() async throws(CoreFailure) -> [TicketCategoryRef]
    func fetchTemplates() async throws(CoreFailure) -> [TicketTemplate]
    func fetchMembers() async throws(CoreFailure) -> [TicketMember]
    /// The person's own mail accounts (Convert to Mail), as id and address.
    func fetchMailAccounts() async throws(CoreFailure) -> [TicketInboxRef]

    func fetchTicket(id: String) async throws(CoreFailure) -> TicketDetail
    func cachedTicket(id: String) -> TicketDetail?
    func fetchOlder(ticketId: String, cursor: String) async throws(CoreFailure) -> (messages: [TicketMessageItem], olderCursor: String?)
    func markRead(ticketId: String) async

    /// `key` is the request's idempotency key: kept by the caller until an answer arrives, so
    /// a send whose answer was lost is applied once.
    func reply(ticketId: String, text: String, cc: [String], attachmentSessionId: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome
    func addNote(ticketId: String, text: String, attachmentSessionId: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome
    func editNote(ticketId: String, messageId: String, text: String) async throws(CoreFailure) -> TicketWriteOutcome
    func deleteNote(ticketId: String, messageId: String) async throws(CoreFailure) -> TicketWriteOutcome
    func create(subject: String, contactEmail: String?, contactName: String?, priority: String?, inboxId: String?, message: String?, key: String) async throws(CoreFailure) -> (TicketWriteOutcome, ticketId: String?)

    func assign(ticketId: String, to userId: String?) async throws(CoreFailure) -> TicketWriteOutcome
    func setStatus(ticketId: String, status: String) async throws(CoreFailure) -> TicketWriteOutcome
    func setPriority(ticketId: String, priority: String) async throws(CoreFailure) -> TicketWriteOutcome
    func setCategory(ticketId: String, categoryId: String?) async throws(CoreFailure) -> TicketWriteOutcome
    func setFollowup(ticketId: String, at: Date?) async throws(CoreFailure) -> TicketWriteOutcome
    func close(ticketId: String, reason: String, finalReply: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome
    func reopen(ticketId: String) async throws(CoreFailure) -> TicketWriteOutcome
    func nudge(ticketId: String, text: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome
    func convertToMail(ticketId: String, accountId: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome
    func merge(ticketId: String, into target: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome
    func move(ticketIds: [String], toInbox inboxId: String) async throws(CoreFailure) -> TicketWriteOutcome
    /// Which side wrote: "b2b", "b2c", or nil to clear (the bulk "Set B2B / B2C…").
    func setAudience(ticketId: String, audience: String?, key: String) async throws(CoreFailure) -> TicketWriteOutcome
    func summary(ticketId: String, regenerate: Bool) async throws(CoreFailure) -> TicketWriteOutcome

    /// The agent drafts' approval card.
    /// Approves the draft only if it still says `seenText` (what the card showed).
    func approveDraft(approvalId: String, seenText: String) async throws(CoreFailure) -> DraftOutcome
    func denyDraft(approvalId: String) async throws(CoreFailure)

    /// A local copy of an attachment for Quick Look, share and print (bearer only to the server).
    func download(_ file: TicketFile) async throws(CoreFailure) -> URL

    func events() -> AsyncStream<TicketsEvent>
}

/// Dates on the wire (ISO 8601, with or without fractions).
enum TicketDates {
    nonisolated(unsafe) private static let fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    nonisolated(unsafe) private static let plain = ISO8601DateFormatter()

    static func parse(_ text: String?) -> Date? {
        guard let text, !text.isEmpty else { return nil }
        return fractional.date(from: text) ?? plain.date(from: text)
    }

    static func iso(_ date: Date) -> String { fractional.string(from: date) }
}

/// Text helpers of the ticket stream.
enum TicketText {
    /// Splits the quoted history (lines starting with ">", or "On ... wrote:") off a plain body.
    static func splitQuoted(_ text: String) -> (body: String, quoted: String?) {
        let lines = text.components(separatedBy: "\n")
        var cut: Int?
        for (i, line) in lines.enumerated() {
            let t = line.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix(">") || (t.hasPrefix("On ") && t.hasSuffix("wrote:")) || (t.hasPrefix("Le ") && t.hasSuffix("a écrit :")) {
                cut = i
                break
            }
        }
        guard let cut, cut > 0 else { return (text.trimmingCharacters(in: .whitespacesAndNewlines), nil) }
        let body = lines[..<cut].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        let quoted = lines[cut...].joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return (body, quoted.isEmpty ? nil : quoted)
    }

    /// A plain-text rendering of an HTML body (no scripts run, nothing remote loads).
    static func plain(fromHTML html: String) -> String {
        var t = html
        for (pattern, replacement) in [
            ("(?is)<(script|style)[^>]*>.*?</\\1>", ""),
            ("(?i)<br\\s*/?>", "\n"),
            ("(?i)</p\\s*>", "\n\n"),
            ("(?i)</div\\s*>", "\n"),
            ("(?i)<blockquote[^>]*>", "\n> "),
            ("<[^>]+>", ""),
        ] {
            t = t.replacingOccurrences(of: pattern, with: replacement, options: .regularExpression)
        }
        for (entity, char) in [("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&amp;", "&")] {
            t = t.replacingOccurrences(of: entity, with: char)
        }
        return t.replacingOccurrences(of: "\n{3,}", with: "\n\n", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Localized labels of the ticket's fields.
enum TicketLabels {
    static func status(_ status: String) -> String {
        switch status {
        case "open": String(localized: "tickets.status.open")
        case "awaiting_customer": String(localized: "tickets.status.awaiting_customer")
        case "awaiting_followup": String(localized: "tickets.status.awaiting_followup")
        case "closed": String(localized: "tickets.status.closed")
        default: status
        }
    }

    static func priority(_ priority: String) -> String {
        switch priority {
        case "low": String(localized: "native.tickets.priorityLow")
        case "normal": String(localized: "native.tickets.priorityNormal")
        case "high": String(localized: "native.tickets.priorityHigh")
        case "urgent": String(localized: "tickets.urgent")
        default: priority
        }
    }

    static func closeReason(_ reason: String) -> String {
        switch reason {
        case "resolved": String(localized: "tickets.resolved")
        case "duplicate": String(localized: "tickets.duplicate")
        case "spam": String(localized: "tickets.spam")
        case "no_response": String(localized: "tickets.noResponse")
        default: reason
        }
    }

    static let statuses = ["open", "awaiting_customer", "awaiting_followup", "closed"]
    static let priorities = ["low", "normal", "high", "urgent"]
    static let closeReasons = ["resolved", "duplicate", "spam", "no_response"]
}

/// The tickets screens' offline cache keys (the core's per-session snapshot store).
enum TicketsCacheKey {
    static func list(_ query: TicketQuery) -> String { "tickets:list:\(query.cacheKey)" }
    static func ticket(_ id: String) -> String { "tickets:ticket:\(id)" }
}
