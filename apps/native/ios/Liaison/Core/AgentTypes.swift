// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// The Swift side of agent turns, approvals and the agent's request cards (P3 T3.2), as the
/// screens see them. The live client (`LiveAgentClient`) maps the core's values into these;
/// the UI-test build uses `StubAgentClient`. Decisions themselves go through the core's
/// `DecisionQueue` (`DecisionHost`): the Undo window, the stored resend and its 15 minute cap
/// are the core's, never re-implemented here.

// ---- JSON ------------------------------------------------------------------------------

/// Server JSON as Swift reads it (tool arguments and results, approval payloads, cards).
/// Content only: nothing here is ever evaluated or rendered as markup.
indirect enum JSONValue: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    /// JSON text to a value; nil for no text or text that is not JSON.
    static func parse(_ text: String?) -> JSONValue? {
        guard let text, let data = text.data(using: .utf8),
              let any = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        else { return nil }
        return JSONValue(any: any)
    }

    init(any: Any) {
        switch any {
        case let n as NSNumber:
            if CFGetTypeID(n) == CFBooleanGetTypeID() { self = .bool(n.boolValue) } else { self = .number(n.doubleValue) }
        case let s as String: self = .string(s)
        case let a as [Any]: self = .array(a.map(JSONValue.init(any:)))
        case let o as [String: Any]: self = .object(o.mapValues(JSONValue.init(any:)))
        default: self = .null
        }
    }

    var any: Any {
        switch self {
        case .null: NSNull()
        case .bool(let b): b
        case .number(let n): n
        case .string(let s): s
        case .array(let a): a.map(\.any)
        case .object(let o): o.mapValues(\.any)
        }
    }

    subscript(key: String) -> JSONValue? {
        if case .object(let o) = self { return o[key] }
        return nil
    }

    var string: String? { if case .string(let s) = self { return s }; return nil }
    var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
    var object: [String: JSONValue]? { if case .object(let o) = self { return o }; return nil }
    var array: [JSONValue]? { if case .array(let a) = self { return a }; return nil }

    /// A non-empty string field.
    func text(_ key: String) -> String? {
        guard let s = self[key]?.string, !s.isEmpty else { return nil }
        return s
    }

    /// Indented JSON with sorted keys (the "Exact payload" and a tool's input and result).
    var pretty: String {
        if case .string(let s) = self { return s }
        guard let data = try? JSONSerialization.data(
                withJSONObject: any, options: [.prettyPrinted, .sortedKeys, .fragmentsAllowed, .withoutEscapingSlashes]),
              let text = String(data: data, encoding: .utf8)
        else { return "" }
        return text
    }

    /// One line for a payload row: a string as it is, a list joined, anything else as JSON.
    var display: String {
        switch self {
        case .null: ""
        case .bool(let b): b ? "✓" : "–"
        case .number(let n): n.rounded() == n && abs(n) < 1e15 ? String(Int64(n)) : String(n)
        case .string(let s): s
        case .array(let a) where a.allSatisfy({ $0.string != nil || $0.number != nil }): a.map(\.display).joined(separator: ", ")
        default: pretty
        }
    }

    var number: Double? { if case .number(let n) = self { return n }; return nil }
}

// ---- agent turns -----------------------------------------------------------------------

enum AgentTurnPhase: Equatable, Sendable { case idle, streaming, complete, error }

enum AgentToolStatus: Equatable, Sendable { case pending, running, completed, error }

/// One tool call of a turn, with the cards it raised (read from its result as the web does,
/// apps/web/src/modules/agent/ToolCallRow.tsx).
struct AgentToolCall: Identifiable, Equatable, Sendable {
    let id: String
    let name: String
    var args: JSONValue?
    var result: JSONValue?
    var status: AgentToolStatus
    var summary: String?
    var readOnly: Bool?
    var appLabel: String?
    var runningLabel: String?
    /// The result's card, resolved by the server (drawn read-only).
    var card: JSONValue?

    /// `kernel__x` whatever separator the server used.
    var normalizedName: String { name.replacingOccurrences(of: "kernel:", with: "kernel__") }

    private var blocked: JSONValue? {
        guard let result else { return nil }
        if result["blocked"]?.bool == true { return result }
        if case .object = result["blocked"] { return result["blocked"] }
        return nil
    }

    /// A dispatch to the person's computer waiting for approval: its card is drawn at the turn's end.
    var dispatchApprovalId: String? {
        guard normalizedName == "kernel__run_on_my_computer" else { return nil }
        return blocked?.text("approvalRequestId")
    }

    /// The approval this call raised (a gated call) or edited: its card is drawn under the row.
    var approvalId: String? {
        if dispatchApprovalId != nil { return nil }
        if let id = blocked?.text("approvalRequestId") { return id }
        guard normalizedName == "kernel__approval_update_payload", status != .error else { return nil }
        return result?.text("id")
    }

    /// An access request the agent filed in this step (kernel request_scope).
    var scopeRequestId: String? {
        guard normalizedName == "kernel__request_scope", status != .error else { return nil }
        return result?.text("requestId")
    }

    /// A secret the agent asked for in this step (kernel request_secret); not a repeat of a posted card.
    var secretRequestId: String? {
        guard normalizedName == "kernel__request_secret", status != .error else { return nil }
        if result?["card"]?.string == "already_posted" { return nil }
        return result?.text("requestId")
    }

    /// A bug report the agent prepared for the Liaison team (kernel report_bug), awaiting the reporter's Send.
    var bugDraftId: String? {
        guard normalizedName == "kernel__report_bug", status != .error,
              result?["awaitingConfirmation"]?.bool == true
        else { return nil }
        return result?.text("draftId")
    }

    /// Draws a card the person acts on: it always stands as its own row, never rolled up.
    var drawsCard: Bool {
        approvalId != nil || scopeRequestId != nil || secretRequestId != nil || bugDraftId != nil || card != nil
    }

    /// A read of an app that draws nothing of its own: consecutive ones roll up into one line.
    var isRolledUpRead: Bool { readOnly == true && !drawsCard && dispatchApprovalId == nil }

    /// "Request Scope" for `kernel__request_scope`: the tool's own words when the server has none.
    var displayName: String {
        var tail = normalizedName
        if let range = tail.range(of: "__") { tail = String(tail[range.upperBound...]) }
        if let range = tail.range(of: ":") { tail = String(tail[range.upperBound...]) }
        return tail.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: ".", with: " ")
            .split(separator: " ").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }
}

/// One entry of a turn's chronological timeline.
enum AgentTimelineItem: Identifiable, Equatable, Sendable {
    case reasoning(id: String, text: String)
    case text(id: String, text: String)
    case tool(id: String, toolCallId: String)

    var id: String {
        switch self {
        case .reasoning(let id, _), .text(let id, _), .tool(let id, _): id
        }
    }
}

/// One agent's turn in a conversation: live (from the core AgentStream reducer) or ended
/// (a persisted agent message, drawn with the same block so it lands in place).
struct AgentTurn: Identifiable, Equatable, Sendable {
    /// Stable per block: the agent, and the turn a newer one replaced.
    let id: String
    let agentId: String?
    var replaced = false
    var phase: AgentTurnPhase
    var content: String
    var reasoning: String
    var reasoningStreaming: Bool
    var toolCalls: [AgentToolCall]
    var timeline: [AgentTimelineItem]
    var errorMessage: String?
    var errorCode: String?
    var turnId: String?
    var askId: String?
    var replyRootId: String?

    var isLive: Bool { phase == .streaming }

    func toolCall(_ id: String) -> AgentToolCall? { toolCalls.first { $0.id == id } }

    /// The approvals of dispatches to the person's computer: drawn after the turn's closing words.
    var turnEndApprovalIds: [String] { toolCalls.compactMap(\.dispatchApprovalId) }
}

/// A persisted message as far as the live turns care (it ends the block of its turn).
struct LandedAgentMessage: Equatable, Sendable {
    let id: String
    let authorType: String
    let authorAgentId: String?
    let turnId: String?
    let content: String?
    let carriesTimeline: Bool
}

// ---- approvals -------------------------------------------------------------------------

struct ApprovalField: Identifiable, Equatable, Sendable {
    var id: String { key }
    let key: String
    let value: JSONValue
}

struct ApprovalEditableField: Identifiable, Equatable, Sendable {
    var id: String { field }
    let field: String
    let label: String
    /// `text`, `textarea`, `email-list`, `number`, `date`... (the server's widget name).
    let widget: String
}

/// An approval request as a card shows it.
struct ApprovalItem: Identifiable, Equatable, Sendable {
    let id: String
    let handle: String
    let toolName: String
    var status: String
    let title: String
    let subtitle: String?
    let lines: [String]
    /// The requester as the server names it: "{User}'s agent", a role agent, a routine.
    let requesterName: String
    let requesterKind: String
    let createdAt: Date?
    let expiresAt: Date?
    var payloadHash: String
    var payload: [ApprovalField]
    let editableFields: [ApprovalEditableField]
    let threadId: String
    let bundleId: String?
    let bundlePosition: Int?
    let approveScope: String?
    let resourceOwnerId: String?
    let lastFailureMessage: String?

    var isPending: Bool { status == "pending" }
    /// Waiting on a decision: pending, or `approving` (a decide that wedged; deciding again heals it).
    var isAwaitingDecision: Bool {
        isPending || status == "approving"
    }
    /// Who asks, in the person's language ("Elodie's agent" localised, as the conversations show it).
    var requesterDisplayName: String {
        DisplayName.of(requesterName)
    }

    /// The value of a payload field.
    func value(_ key: String) -> JSONValue? { payload.first { $0.key == key }?.value }

    /// Minutes left when it expires within the hour (the muted expiry line).
    func minutesLeft(now: Date) -> Int? {
        guard let expiresAt else { return nil }
        let left = expiresAt.timeIntervalSince(now)
        guard left > 0, left < 3600 else { return nil }
        return max(1, Int((left / 60).rounded(.up)))
    }
}

/// An access (scope) request as its card and the Approvals list show it.
struct ScopeRequestItem: Identifiable, Equatable, Sendable {
    let id: String
    var status: String
    /// Who asks: the agent when an agent filed it (never the human it acts for).
    let requesterName: String
    let appName: String?
    let access: [String]
    let reason: String?
    let createdAt: Date?

    var isPending: Bool { status == "pending" }
}

struct SecretField: Identifiable, Equatable, Sendable {
    var id: String { name }
    let name: String
    let label: String?
    let secret: Bool
    let required: Bool
}

/// A secret the agent asked the person to type (secret-request card). It holds no secret:
/// typed values live only in the card's own state until saved.
struct SecretRequestItem: Identifiable, Equatable, Sendable {
    let id: String
    let kind: String
    let target: [String: JSONValue]
    var status: String
    let hint: String?
    let canSubmit: Bool
    let canCancel: Bool
    let fields: [SecretField]
    let destination: [(name: String, value: String)]
    let fixed: [String: String]
    let agentName: String?
    let requesterName: String?
    let connectProvider: String?
    let expiresAt: Date?

    static func == (a: Self, b: Self) -> Bool {
        a.id == b.id && a.kind == b.kind && a.status == b.status && a.hint == b.hint && a.canSubmit == b.canSubmit
            && a.canCancel == b.canCancel && a.fields == b.fields && a.agentName == b.agentName
            && a.requesterName == b.requesterName && a.connectProvider == b.connectProvider
            && a.destination.map(\.name) == b.destination.map(\.name) && a.destination.map(\.value) == b.destination.map(\.value)
    }

    func target(_ key: String) -> String? { target[key]?.string }
}

/// A bug report the agent prepared for the Liaison team: exactly what would be sent.
struct BugDraftItem: Identifiable, Equatable, Sendable {
    var id: String { draftId }
    let draftId: String
    let digest: String
    let description: String
    let page: String
    let userAgent: String
    let reporterEmail: String?
    let attachments: [String]
    let attachmentsNotSent: [String]
    let serverErrors: [String]
    let logs: [String]
    let logsTruncated: Bool
    let sentMessageId: String?
}

/// What the agent client hears from the socket that a card or list cares about.
enum AgentEvent: Equatable, Sendable {
    case approvalChanged(id: String)
    case scopeRequestChanged(id: String)
    case secretRequestChanged(id: String)
    /// The socket came back or the server asked for a resync: re-read what is on screen.
    case resync
}

/// Agent turns, approvals and request cards of one server (main actor).
@MainActor
protocol AgentClient: AnyObject {
    /// The live blocks of a thread, every time they change (several agents at once).
    func liveTurns(threadId: String) -> AsyncStream<[AgentTurn]>
    /// Seeds a thread that may have a turn running (opening a conversation mid-turn).
    func seedTurns(threadId: String) async
    /// The conversation loaded or received messages: their replies end the live blocks of their turns.
    func messagesLoaded(threadId: String, _ messages: [LandedAgentMessage])
    func messageCreated(threadId: String, _ message: LandedAgentMessage)
    /// A persisted agent message as an ended turn.
    func persistedTurn(id: String, agentId: String?, content: String?, metadataJSON: String?) -> AgentTurn

    func events() -> AsyncStream<AgentEvent>

    /// The approvals this user may decide, pending, in the server's order.
    func pendingApprovals() async throws(CoreFailure) -> [ApprovalItem]
    /// The scopes the session's token grants (an approval card's panels show their own actions by them).
    func viewerScopes() async -> [String]
    func approval(id: String) async throws(CoreFailure) -> ApprovalItem
    /// Every step of a sequence (later steps are `deferred`), by bundle id.
    func bundleSteps(bundleId: String) async throws(CoreFailure) -> [ApprovalItem]
    /// Saves edited fields over the version `baseHash` (the server refuses it when the request
    /// changed meanwhile); answers the request at its new version.
    func editApproval(id: String, baseHash: String, fields: [String: JSONValue]) async throws(CoreFailure) -> ApprovalItem

    /// Access requests this user may grant, pending.
    func pendingScopeRequests() async throws(CoreFailure) -> [ScopeRequestItem]
    func scopeRequest(id: String) async throws(CoreFailure) -> ScopeRequestItem

    func secretRequest(id: String) async throws(CoreFailure) -> SecretRequestItem
    /// Submits the card's typed values in one call (stored where the card names, then the card
    /// settles). `takeOver` replaces a member's personal account after the person confirmed it.
    func submitSecret(id: String, values: [String: String], takeOver: Bool) async -> SecretSubmitResult
    func cancelSecret(id: String) async throws(CoreFailure) -> SecretRequestItem
    /// The provider's consent address for a connect card (opened in the system browser session).
    func authorizeSecret(id: String, shop: String?) async throws(CoreFailure) -> URL

    func bugDraft(id: String) async throws(CoreFailure) -> BugDraftItem
    /// Sends the draft exactly as shown (its digest); answers the reference.
    func sendBugDraft(id: String, digest: String) async throws(CoreFailure) -> String
    func discardBugDraft(id: String) async throws(CoreFailure)

    /// The core's decision queue and seen-payload versions for this server.
    var decisions: DecisionHost { get }
}

/// A server client that carries agent turns and approvals.
@MainActor
protocol AgentClientProvider: AnyObject {
    /// The server's agent client, made on first use (one per signed-in session).
    var agent: AgentClient { get }
    /// The session ended: the agent client closes and goes (its live turns, its decision queue);
    /// the next session makes a new one.
    func releaseAgent()
}

/// How a secret card's submit ended.
enum SecretSubmitResult: Equatable, Sendable {
    /// Stored and the card settled; `reconnectToMove`: accounts still on a previous OAuth client.
    case saved(SecretRequestItem, reconnectToMove: Int)
    /// A member holds this account personally: the save replaces it once the person confirms.
    case takeover(member: String?)
    /// Refused: nothing was stored.
    case refused(SecretRefusal)
}

/// Why a secret card's submit was refused, as the card says it (nothing was stored, always).
enum SecretRefusal: Equatable, Sendable {
    /// Another submit holds the card right now (409 secret_request_busy).
    case busy
    /// The card is no longer pending: saved, cancelled or expired (409).
    case settled
    /// This person may not submit it (403).
    case noPermission
    /// Not visible any more (404).
    case gone
    /// A private or reserved server address (422 host_not_allowed).
    case hostNotAllowed
    /// The value was refused (400/422), with the server's own reason, worded without the value.
    case refused(reason: String?)
    /// The provider could not be reached (502).
    case unreachable
    case offline
    case failed

    /// The card shows its state again from the server (nothing typed is kept).
    var cardIsSettled: Bool { self == .settled || self == .gone }

    static func from(status: Int, code: String?, message: String?) -> SecretRefusal {
        let reason = message?.trimmingCharacters(in: .whitespacesAndNewlines)
        let worded = (reason?.isEmpty ?? true) || reason == code ? nil : reason
        switch (status, code) {
        case (409, "secret_request_busy"): return .busy
        case (409, _): return .settled
        case (403, _): return .noPermission
        case (404, _): return .gone
        case (422, "host_not_allowed"): return .hostNotAllowed
        case (400, _), (422, _): return .refused(reason: worded)
        case (502, _): return .unreachable
        default: return .failed
        }
    }
}

/// An approval edit's field that could not be read as the type it has (a number, a list).
enum EditField {
    static let invalidCode = "native_edit_invalid_field"
}

extension AgentClient {
    func viewerScopes() async -> [String] { [] }
}
