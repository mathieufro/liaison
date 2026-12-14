// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
import Observation
import SwiftUI
@preconcurrency import LiaisonCore

/// The agent side of the stand-in core (UI tests, screenshots). It drives scripted
/// `agent_stream` frames through the core's real AgentStream reducer and decides through the
/// core's real DecisionQueue, so the UI tests exercise the same logic the live app runs.
///
/// Conversation `t-agent`: two agents answer at once. Personal agent "Elodie's agent" thinks,
/// reads tickets (rolled up), files a gated reply (approval `a-1`), asks for access (`s-1`),
/// asks for a secret (`sec-1`) and prepares a bug report (`d-1`); role agent "Support" streams
/// its own answer beside it. Launch arguments: `-LiaisonStubAgentGap` loses one frame on the
/// wire (the reducer reseeds from the stream-state snapshot), `-LiaisonStubApprovalChanged`
/// edits `a-1` after it was first shown, `-LiaisonStubNoGrant` makes the user one who cannot
/// grant access, `-LiaisonStubDecideFails` refuses the first decision as decided elsewhere,
/// `-LiaisonStubApprovalsFail` makes the decidable list unreachable, `-LiaisonStubSecretTakeover`
/// answers the first secret save with a member's personal account, `-LiaisonStubSecretRefused`
/// refuses it with the provider's reason, and `-LiaisonStubStreamLong` streams a long answer
/// into the 500-message thread. Support's turn also raises `a-3`, an approval this user may see
/// but not decide (it is not in their decidable list).
@MainActor
final class StubAgentClient: AgentClient {
    nonisolated static let agentThread = "t-agent"
    nonisolated static let personalAgent = "a1"
    nonisolated static let roleAgent = "a2"
    nonisolated static let streamLongArg = "-LiaisonStubStreamLong"

    let decisions: DecisionHost
    /// Every decision the stub server took, `kind:id:verb:hash` (shown to UI tests in a hidden label).
    private(set) var sentLog: [String] = []

    private let args: [String]
    private var reducer: AgentStreamReducer!
    let hub = AgentStreamHub()
    private var inputs: AsyncStream<AgentFeedInput>.Continuation?
    private var played = false
    private var approvals: [String: ApprovalItem]
    private var scopeRequests: [String: ScopeRequestItem]
    private var secrets: [String: SecretRequestItem]
    private var drafts: [String: BugDraftItem]
    private var failNext: Bool
    private var playedLong = false
    /// Approvals this user may see (a conversation card) but not decide.
    private let notDecidable: Set<String> = ["a-3"]
    /// What the snapshot route answers for the agent thread (the run so far, as the server holds it).
    private var snapshot: [String: Any] = [:]

    init(args: [String] = ProcessInfo.processInfo.arguments) {
        self.args = args
        failNext = args.contains("-LiaisonStubDecideFails")
        approvals = Self.seedApprovals()
        scopeRequests = ["s-1": ScopeRequestItem(
            id: "s-1", status: "pending", requesterName: "Elodie's agent", appName: "Tickets",
            access: ["Read and reply to tickets"], reason: "To answer Amina's ticket", createdAt: Date().addingTimeInterval(-120))]
        secrets = ["sec-1": SecretRequestItem(
            id: "sec-1", kind: "byok", target: ["provider": .string("openai")], status: "pending", hint: nil,
            canSubmit: true, canCancel: true,
            fields: [SecretField(name: "apiKey", label: nil, secret: true, required: true)],
            destination: [(name: "provider", value: "OpenAI")], fixed: [:], agentName: "Elodie's agent",
            requesterName: "Elodie Vasseur", connectProvider: nil, expiresAt: Date().addingTimeInterval(3600))]
        drafts = ["d-1": BugDraftItem(
            draftId: "d-1", digest: "dg-1",
            description: "Approving a reply from the phone showed the old draft for a second.",
            page: "/threads/t-agent", userAgent: "Liaison iOS 2.0", reporterEmail: "elodie@resonantaudiolabs.example",
            attachments: ["screenshot.png"], attachmentsNotSent: ["notes.txt"], serverErrors: ["approval_decide 409 (2)"],
            logs: ["12:01 opened t-agent", "12:02 approve a-1"], logsTruncated: true, sentMessageId: nil)]
        let relay = StubDecisionRelay()
        let sender = CallbackDecisionSender { kind, id, body, done in
            MainActor.assumeIsolated { relay.target?.take(kind: kind, id: id, body: body, done: done) }
        }
        decisions = DecisionHost(
            sender: sender, store: InMemorySecureStore(), clock: DecisionHost.companion.systemClock,
            owner: { DecisionOwner(userId: "u-elodie", origin: "https://\(StubServerStore.stubHost)") },
            windowMs: DecisionQueue.companion.UNDO_WINDOW_MS, monotonic: DeviceMonotonicClock(), window: nil)
        reducer = SwiftAgentStreams.shared.reducer { [weak self] threadId in
            MainActor.assumeIsolated { self?.snapshotJSON(threadId) }
        }
        relay.target = self
        let (stream, continuation) = AsyncStream<AgentFeedInput>.makeStream()
        inputs = continuation
        hub.attach(reducer, inputs: stream)
    }

    private static func seedApprovals() -> [String: ApprovalItem] {
        func item(_ id: String, title: String, lines: [String], body: String, minutes: Double, hash: String) -> ApprovalItem {
            ApprovalItem(
                id: id, handle: "APR-\(id.uppercased())", toolName: "tickets__reply", status: "pending", title: title,
                subtitle: nil, lines: lines.map { SummaryLines.shared.localTimes(text: $0, times: ReaderTimes.summary()) }, requesterName: "Elodie's agent", requesterKind: "agent",
                createdAt: Date().addingTimeInterval(-300), expiresAt: Date().addingTimeInterval(minutes * 60),
                payloadHash: hash,
                payload: [ApprovalField(key: "body", value: .string(body)), ApprovalField(key: "to", value: .string("amina@resonantaudiolabs.example"))],
                editableFields: [ApprovalEditableField(field: "body", label: "Reply", widget: "textarea")],
                threadId: agentThread, bundleId: nil, bundlePosition: nil, approveScope: "tickets:reply:approve",
                resourceOwnerId: nil, lastFailureMessage: nil)
        }
        return [
            "a-1": item("a-1", title: "Reply to Amina Cherif on TCK-42", lines: ["To: amina@resonantaudiolabs.example", "Last message: 2026-12-02T19:15+01:00", "Your replacement cable ships today."],
                         body: "Hi Amina, your replacement cable ships today.", minutes: 25, hash: "h1"),
            "a-2": item("a-2", title: "Reply to Lucas Pereira on TCK-51", lines: ["To: lucas@resonantaudiolabs.example", "The firmware update fixes the latency."],
                         body: "Hi Lucas, the firmware update fixes the latency.", minutes: 600, hash: "h2"),
            "a-3": item("a-3", title: "Close TCK-42 as solved", lines: ["Ticket: TCK-42", "Status: solved"],
                         body: "Solved: replacement cable shipped.", minutes: 90, hash: "h3"),
        ]
    }

    // ---- the stub server's decide route ------------------------------------------------

    private func take(kind: DecisionKind, id: String, body: DecisionBody, done: @escaping (KotlinInt?, String?) -> KotlinUnit) {
        if failNext {
            failNext = false
            _ = done(KotlinInt(int: 409), "already_decided")
            return
        }
        let verb = body.decision == .approve ? "approve" : "deny"
        sentLog.append("\(kind == .approval ? "approval" : "scope"):\(id):\(verb):\(body.payloadHash ?? "-")")
        StubDecisionLog.shared.entries = sentLog
        if kind == .approval { approvals[id]?.status = verb == "approve" ? "approved" : "denied" }
        else { scopeRequests[id]?.status = verb == "approve" ? "approved" : "denied" }
        _ = done(nil, nil)
    }

    // ---- agent turns ------------------------------------------------------------------

    func liveTurns(threadId: String) -> AsyncStream<[AgentTurn]> { hub.liveTurns(threadId: threadId) }

    func seedTurns(threadId: String) async {
        await hub.seed(threadId: threadId)
        if threadId == StubChatClient.longThreadId, args.contains(Self.streamLongArg), !playedLong {
            playedLong = true
            Task { await playLong() }
            return
        }
        guard threadId == Self.agentThread, !played else { return }
        played = true
        Task { await play() }
    }

    func messagesLoaded(threadId: String, _ messages: [LandedAgentMessage]) {
        reducer.onMessagesLoaded(threadId: threadId, page: messages.map(AgentCoreMapping.landed))
    }

    func messageCreated(threadId: String, _ message: LandedAgentMessage) {
        reducer.onMessageCreated(threadId: threadId, message: AgentCoreMapping.landed(message))
    }

    func persistedTurn(id: String, agentId: String?, content: String?, metadataJSON: String?) -> AgentTurn {
        AgentCoreMapping.persisted(id: id, agentId: agentId, content: content, metadataJSON: metadataJSON)
    }

    func events() -> AsyncStream<AgentEvent> { hub.events() }

    private func snapshotJSON(_ threadId: String) -> String? {
        guard threadId == Self.agentThread, !snapshot.isEmpty,
              let data = try? JSONSerialization.data(withJSONObject: snapshot) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// The scripted turns: frames in seq order per turn, a few tens of milliseconds apart.
    private func play() async {
        let thread = Self.agentThread
        var seqs: [String: Int] = [:]
        var personalText = ""
        let gap = args.contains("-LiaisonStubAgentGap")
        func frame(_ agent: String, _ turn: String, _ action: String, _ extra: [String: Any] = [:], drop: Bool = false) {
            let seq = (seqs[turn] ?? 0) + 1
            seqs[turn] = seq
            var data: [String: Any] = ["threadId": thread, "agentId": agent, "turnId": turn, "seq": seq]
            data.merge(extra) { $1 }
            if drop { return }
            if let json = try? JSONSerialization.data(withJSONObject: data), let text = String(data: json, encoding: .utf8) {
                SwiftAgentStreams.shared.handle(reducer: reducer, action: action, dataJson: text)
            }
        }
        func pause(_ ms: Int = 60) async { try? await Task.sleep(for: .milliseconds(ms)) }
        let p = Self.personalAgent, r = Self.roleAgent
        frame(p, "turn-p", "start")
        frame(r, "turn-r", "start")
        await pause()
        for word in ["Checking ", "Amina's ", "ticket ", "and ", "the ", "shipping ", "status."] {
            frame(p, "turn-p", "reasoning", ["delta": word, "itemId": "think-1"])
            await pause(40)
        }
        frame(p, "turn-p", "tool_call", ["toolCallId": "c-read-1", "toolName": "tickets__get", "readOnly": true, "appLabel": "Tickets", "args": ["handle": "TCK-42"], "itemId": "c-read-1"])
        frame(p, "turn-p", "tool_result", ["toolCallId": "c-read-1", "result": ["handle": "TCK-42", "status": "open"]])
        frame(p, "turn-p", "tool_call", ["toolCallId": "c-read-2", "toolName": "tickets__search", "readOnly": true, "appLabel": "Tickets", "args": ["query": "cable"], "itemId": "c-read-2"])
        frame(p, "turn-p", "tool_result", ["toolCallId": "c-read-2", "result": ["items": []]])
        // Support thinks, then reads the stock; that read's result frame never arrives (F125:
        // the turn's end settles it, so nothing still spins once the answer is done).
        frame(r, "turn-r", "reasoning", ["delta": "Checking the stock.", "itemId": "r-think"])
        frame(r, "turn-r", "tool_call", ["toolCallId": "c-stock", "toolName": "shopify__stock_by_code", "readOnly": true, "appLabel": "Shopify", "args": ["code": "CBL"], "itemId": "c-stock"])
        for word in ["Amina's ", "cable ", "is ", "**in stock**. "] {
            frame(r, "turn-r", "delta", ["delta": word, "itemId": "r-text"])
            await pause(40)
        }
        let answer = ["I ", "drafted ", "a ", "reply ", "to ", "Amina ", "for ", "you ", "to ", "approve."]
        for (index, word) in answer.enumerated() {
            personalText += word
            // A lost frame: the next one opens a gap the reducer closes from the snapshot.
            let drop = gap && index == 3
            if drop { snapshotRun(personal: personalText, seq: (seqs["turn-p"] ?? 0) + 1) }
            frame(p, "turn-p", "delta", ["delta": word, "itemId": "p-text"], drop: drop)
            // The turn keeps streaming past the reducer's gap wait, so the reseed lands mid-turn.
            await pause(drop ? 50 : (gap && index == 4 ? 1_200 : 50))
        }
        frame(p, "turn-p", "tool_call", ["toolCallId": "c-reply", "toolName": "tickets__reply", "args": ["handle": "TCK-42"], "itemId": "c-reply"])
        frame(p, "turn-p", "tool_result", ["toolCallId": "c-reply", "result": ["blocked": true, "reason": "approval_required", "approvalRequestId": "a-1"]])
        frame(p, "turn-p", "tool_call", ["toolCallId": "c-scope", "toolName": "kernel__request_scope", "args": ["scopes": ["tickets:reply"]], "itemId": "c-scope"])
        frame(p, "turn-p", "tool_result", ["toolCallId": "c-scope", "result": ["requestId": "s-1"]])
        frame(p, "turn-p", "tool_call", ["toolCallId": "c-secret", "toolName": "kernel__request_secret", "args": ["kind": "byok"], "itemId": "c-secret"])
        frame(p, "turn-p", "tool_result", ["toolCallId": "c-secret", "result": ["requestId": "sec-1"]])
        frame(p, "turn-p", "tool_call", ["toolCallId": "c-bug", "toolName": "kernel__report_bug", "args": ["description": "Old draft flashed"], "itemId": "c-bug"])
        frame(p, "turn-p", "tool_result", ["toolCallId": "c-bug", "result": ["awaitingConfirmation": true, "draftId": "d-1"]])
        await pause()
        frame(r, "turn-r", "delta", ["delta": "It ships today.", "itemId": "r-text"])
        frame(r, "turn-r", "tool_call", ["toolCallId": "c-close", "toolName": "tickets__close", "args": ["handle": "TCK-42"], "itemId": "c-close"])
        frame(r, "turn-r", "tool_result", ["toolCallId": "c-close", "result": ["blocked": true, "reason": "approval_required", "approvalRequestId": "a-3"]])
        frame(r, "turn-r", "done")
        frame(p, "turn-p", "done")
        if args.contains("-LiaisonStubApprovalChanged") {
            try? await Task.sleep(for: .seconds(6))
            approvals["a-1"]?.payloadHash = "h1b"
            approvals["a-1"]?.payload = [ApprovalField(key: "body", value: .string("Hi Amina, your cable ships tomorrow."))]
            hub.broadcast(.approvalChanged(id: "a-1"))
        }
    }

    /// A long answer streamed into the 500-message thread (the S21 probe with an agent at
    /// work): about 30 deltas a second for 12 s, paragraphs and Markdown as real answers have.
    private func playLong() async {
        let thread = StubChatClient.longThreadId
        var seq = 0
        func frame(_ action: String, _ extra: [String: Any] = [:]) {
            seq += 1
            var data: [String: Any] = ["threadId": thread, "agentId": Self.roleAgent, "turnId": "turn-stream", "seq": seq]
            data.merge(extra) { $1 }
            if let json = try? JSONSerialization.data(withJSONObject: data), let text = String(data: json, encoding: .utf8) {
                SwiftAgentStreams.shared.handle(reducer: reducer, action: action, dataJson: text)
            }
        }
        try? await Task.sleep(for: .seconds(2))
        frame("start")
        let words = "The replacement unit for the **left channel** fault ships from the Lyon warehouse today, and the customer gets a tracking link by mail. ".split(separator: " ")
        for i in 0..<360 {
            var delta = String(words[i % words.count]) + " "
            if i % 24 == 23 { delta += "\n\n" }
            frame("delta", ["delta": delta, "itemId": "s-text"])
            try? await Task.sleep(for: .milliseconds(33))
        }
        frame("done")
    }

    func close() {
        hub.attach(nil, inputs: nil)
        hub.finishAll()
        inputs?.finish()
        decisions.close()
    }

    /// The server's record of the personal agent's run so far (what a reseed reads).
    private func snapshotRun(personal: String, seq: Int) {
        snapshot = ["active": true, "streams": [[
            "agentId": Self.personalAgent, "turnId": "turn-p", "seq": seq, "content": personal, "reasoning": "Checking Amina's ticket and the shipping status.",
            "toolCalls": [
                ["toolCallId": "c-read-1", "toolName": "tickets__get", "status": "completed", "readOnly": true, "appLabel": "Tickets"],
                ["toolCallId": "c-read-2", "toolName": "tickets__search", "status": "completed", "readOnly": true, "appLabel": "Tickets"],
            ],
            "timeline": [
                ["kind": "reasoning", "text": "Checking Amina's ticket and the shipping status.", "itemId": "think-1"],
                ["kind": "tool", "toolCallId": "c-read-1", "itemId": "c-read-1"],
                ["kind": "tool", "toolCallId": "c-read-2", "itemId": "c-read-2"],
                ["kind": "text", "text": personal, "itemId": "p-text"],
            ],
        ] as [String: Any]]]
    }

    // ---- approvals and cards -----------------------------------------------------------

    func pendingApprovals() async throws(CoreFailure) -> [ApprovalItem] {
        if args.contains("-LiaisonStubApprovalsFail") { throw .offline }
        return approvals.values.filter { $0.isPending && !notDecidable.contains($0.id) }
            .sorted { ($0.expiresAt ?? .distantFuture) < ($1.expiresAt ?? .distantFuture) }
    }

    func approval(id: String) async throws(CoreFailure) -> ApprovalItem {
        guard let item = approvals[id] else { throw .rejected(status: 404, code: nil) }
        return item
    }

    func bundleSteps(bundleId: String) async throws(CoreFailure) -> [ApprovalItem] {
        approvals.values.filter { $0.bundleId == bundleId }
    }

    func editApproval(id: String, baseHash: String, fields: [String: JSONValue]) async throws(CoreFailure) -> ApprovalItem {
        guard var item = approvals[id] else { throw .rejected(status: 404, code: nil) }
        for (key, value) in fields {
            item.payload.removeAll { $0.key == key }
            item.payload.append(ApprovalField(key: key, value: value))
        }
        item.payload.sort { $0.key < $1.key }
        item.payloadHash += "e"
        approvals[id] = item
        return item
    }

    func pendingScopeRequests() async throws(CoreFailure) -> [ScopeRequestItem] {
        if args.contains("-LiaisonStubNoGrant") { throw .rejected(status: 403, code: nil) }
        return scopeRequests.values.filter(\.isPending)
    }

    func scopeRequest(id: String) async throws(CoreFailure) -> ScopeRequestItem {
        guard let found = try await pendingScopeRequests().first(where: { $0.id == id }) else { throw .rejected(status: 404, code: nil) }
        return found
    }

    func secretRequest(id: String) async throws(CoreFailure) -> SecretRequestItem {
        guard let item = secrets[id] else { throw .rejected(status: 404, code: nil) }
        return item
    }

    /// The stub server's submit route: answers as the real one does, through the core's error
    /// shape (`ApiError.Http` with its code, message and details).
    private var heldByMember = true
    func submitSecret(id: String, values: [String: String], takeOver: Bool) async -> SecretSubmitResult {
        try? await Task.sleep(for: .milliseconds(400))
        guard let item = secrets[id] else { return .refused(.gone) }
        if item.status != "pending" {
            return SecretSubmitResult.from(ApiError.Http(
                status: 409, code: "CONFLICT", serverMessage: "This request is no longer pending.", traceId: nil,
                workspaceDeletion: nil, details: [:]))
        }
        if args.contains("-LiaisonStubSecretRefused") {
            return SecretSubmitResult.from(ApiError.Http(
                status: 400, code: "BAD_REQUEST", serverMessage: "OpenAI refused this key: it is not an API key.", traceId: nil,
                workspaceDeletion: nil, details: [:]))
        }
        if args.contains("-LiaisonStubSecretTakeover"), heldByMember, !takeOver {
            return SecretSubmitResult.from(ApiError.Http(
                status: 409, code: "connection_held_by_member", serverMessage: "A member holds this account.", traceId: nil,
                workspaceDeletion: nil, details: ["memberName": "Lucas Pereira"]))
        }
        heldByMember = false
        let key = values["apiKey"] ?? ""
        // The server keeps a masked hint only; the typed value is never echoed back.
        let saved = SecretRequestItem(
            id: item.id, kind: item.kind, target: item.target, status: "saved", hint: "…" + String(key.suffix(4)),
            canSubmit: false, canCancel: false, fields: item.fields, destination: item.destination, fixed: item.fixed,
            agentName: item.agentName, requesterName: item.requesterName, connectProvider: nil, expiresAt: item.expiresAt)
        secrets[item.id] = saved
        StubDecisionLog.shared.entries.append("secret:\(id)\(takeOver ? ":takeover" : "")")
        return .saved(saved, reconnectToMove: 0)
    }

    func cancelSecret(id: String) async throws(CoreFailure) -> SecretRequestItem {
        guard let item = secrets[id] else { throw .rejected(status: 404, code: nil) }
        let cancelled = SecretRequestItem(
            id: item.id, kind: item.kind, target: item.target, status: "cancelled", hint: nil, canSubmit: false,
            canCancel: false, fields: item.fields, destination: item.destination, fixed: item.fixed,
            agentName: item.agentName, requesterName: item.requesterName, connectProvider: nil, expiresAt: item.expiresAt)
        secrets[id] = cancelled
        return cancelled
    }

    func authorizeSecret(id: String, shop: String?) async throws(CoreFailure) -> URL {
        throw .rejected(status: 409, code: "connect_no_client")
    }

    func bugDraft(id: String) async throws(CoreFailure) -> BugDraftItem {
        guard let draft = drafts[id] else { throw .rejected(status: 404, code: "DRAFT_NOT_FOUND") }
        return draft
    }

    func sendBugDraft(id: String, digest: String) async throws(CoreFailure) -> String {
        guard drafts[id]?.digest == digest else { throw .rejected(status: 404, code: "DRAFT_NOT_FOUND") }
        drafts[id] = nil
        return "msg-7f3a"
    }

    func discardBugDraft(id: String) async throws(CoreFailure) {
        drafts[id] = nil
    }
}

/// Hands the stub server's decide route to the client once it exists.
@MainActor
private final class StubDecisionRelay {
    weak var target: StubAgentClient?
}

/// What the stub server took, for UI tests (a hidden label at the shell's root).
@MainActor
@Observable
final class StubDecisionLog {
    static let shared = StubDecisionLog()
    var entries: [String] = []
}

/// The stub server's decision log as an invisible label UI tests read (`stub-decisions`).
struct StubDecisionLogLabel: View {
    var body: some View {
        Text(verbatim: (["log"] + StubDecisionLog.shared.entries).joined(separator: ","))
            .font(.system(size: 2))
            .foregroundStyle(.clear)
            .accessibilityIdentifier("stub-decisions")
            .allowsHitTesting(false)
    }
}
#endif
