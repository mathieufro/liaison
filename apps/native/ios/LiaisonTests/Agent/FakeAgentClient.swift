// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

@testable import Liaison

/// A test clock the decision queue reads (epoch ms).
final class DecisionTestClock: LiaisonCore.Clock {
    var now: Int64 = 1_800_000_000_000
    func nowMs() -> Int64 { now }
}

/// An `AgentClient` over fixtures: decisions go through a real core `DecisionHost` whose
/// sender records what reached "the server" and can refuse.
@MainActor
final class FakeAgentClient: AgentClient {
    var approvals: [String: ApprovalItem] = [:]
    var scopes: [ScopeRequestItem] = []
    /// `kind:id:verb:hash`, in the order the server took them.
    var sent: [String] = []
    /// The stepPayloadHashes of each approve that carried some.
    var stepHashes: [[String: String]] = []
    /// The next decision is refused with this status and code (0: unreachable).
    var refuseNext: (Int, String?)?
    let store = InMemorySecureStore()
    let clock = DecisionTestClock()
    var user = "u-1"
    private var host: DecisionHost!
    var decisions: DecisionHost { host }
    private var listeners: [AsyncStream<AgentEvent>.Continuation] = []

    init(windowMs: Int64 = 300) {
        host = makeHost(windowMs: windowMs)
    }

    func makeHost(windowMs: Int64) -> DecisionHost {
        let sender = CallbackDecisionSender { [weak self] kind, id, body, done in
            MainActor.assumeIsolated {
                guard let self else { return }
                if let (status, code) = self.refuseNext {
                    self.refuseNext = nil
                    _ = done(KotlinInt(int: Int32(status)), code)
                    return
                }
                let verb = body.decision == .approve ? "approve" : "deny"
                self.sent.append("\(kind == .approval ? "approval" : "scope"):\(id):\(verb):\(body.payloadHash ?? "-")")
                if let steps = body.stepPayloadHashes, !steps.isEmpty { self.stepHashes.append(steps) }
                _ = done(nil, nil)
            }
        }
        return DecisionHost(
            sender: sender, store: store, clock: clock,
            owner: { [weak self] in
                MainActor.assumeIsolated { self.map { DecisionOwner(userId: $0.user, origin: "https://test.example") } }
            },
            windowMs: windowMs, monotonic: nil, window: nil)
    }

    func emit(_ event: AgentEvent) { for l in listeners { l.yield(event) } }

    /// Live-turn streams a screen still iterates (a conversation open in "the core").
    private(set) var openStreams = 0
    func liveTurns(threadId: String) -> AsyncStream<[AgentTurn]> {
        let (stream, continuation) = AsyncStream<[AgentTurn]>.makeStream()
        openStreams += 1
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.openStreams -= 1 }
        }
        streams.append(continuation)
        return stream
    }
    private var streams: [AsyncStream<[AgentTurn]>.Continuation] = []
    /// Pushes live turns to every open stream (a delta arriving).
    func pushTurns(_ turns: [AgentTurn]) { for s in streams { s.yield(turns) } }
    func seedTurns(threadId: String) async {}
    /// What the conversation reported to the live turns.
    var landed: [LandedAgentMessage] = []
    func messagesLoaded(threadId: String, _ messages: [LandedAgentMessage]) { landed += messages }
    func messageCreated(threadId: String, _ message: LandedAgentMessage) {}
    /// Persisted replies read across the bridge (each one parses its metadata).
    private(set) var persistedReads = 0
    func persistedTurn(id: String, agentId: String?, content: String?, metadataJSON: String?) -> AgentTurn {
        persistedReads += 1
        return AgentCoreMapping.persisted(id: id, agentId: agentId, content: content, metadataJSON: metadataJSON)
    }

    func events() -> AsyncStream<AgentEvent> {
        let (stream, continuation) = AsyncStream<AgentEvent>.makeStream()
        listeners.append(continuation)
        return stream
    }

    func pendingApprovals() async throws(CoreFailure) -> [ApprovalItem] {
        if let failList { throw failList }
        return approvals.values.filter { ($0.isPending || $0.status == "approving") && !notDecidable.contains($0.id) }
            .sorted { $0.id < $1.id }
    }

    /// The by-id read fails with this (offline, a 5xx).
    var failApproval: CoreFailure?
    /// Approvals a card may read by id but this user may not decide (not in the decidable feed).
    var notDecidable: Set<String> = []
    func approval(id: String) async throws(CoreFailure) -> ApprovalItem {
        if let failApproval { throw failApproval }
        guard let a = approvals[id] else { throw .rejected(status: 404, code: nil) }
        return a
    }

    /// The server's decidable feed: only `pending` rows (a sequence's later steps are `deferred`).
    var failList: CoreFailure?

    /// The bundle read fails with this.
    var failBundles: CoreFailure?
    func bundleSteps(bundleId: String) async throws(CoreFailure) -> [ApprovalItem] {
        if let failBundles { throw failBundles }
        return approvals.values.filter { $0.bundleId == bundleId }
    }

    /// The fields each edit posted.
    private(set) var edits: [[String: JSONValue]] = []
    func editApproval(id: String, baseHash: String, fields: [String: JSONValue]) async throws(CoreFailure) -> ApprovalItem {
        guard var a = approvals[id] else { throw .rejected(status: 404, code: nil) }
        // The server's rule: an edit over a version that is not the current one writes nothing.
        guard baseHash == a.payloadHash else { throw .rejected(status: 409, code: "payload_changed") }
        edits.append(fields)
        for (k, v) in fields {
            a.payload.removeAll { $0.key == k }
            a.payload.append(ApprovalField(key: k, value: v))
        }
        a.payloadHash = "edited-\(a.payloadHash)"
        approvals[id] = a
        return a
    }

    func pendingScopeRequests() async throws(CoreFailure) -> [ScopeRequestItem] { scopes }
    func scopeRequest(id: String) async throws(CoreFailure) -> ScopeRequestItem {
        guard let s = scopes.first(where: { $0.id == id }) else { throw .rejected(status: 404, code: nil) }
        return s
    }
    func secretRequest(id: String) async throws(CoreFailure) -> SecretRequestItem {
        guard let row = secretRows[id] else { throw .rejected(status: 404, code: nil) }
        return row
    }
    /// What the submit route answers, in order (the last one repeats).
    var secretAnswers: [SecretSubmitResult] = []
    /// `id:takeOver` of each submit that reached the server.
    private(set) var secretSubmits: [String] = []
    var secretDelay: Duration = .milliseconds(50)
    var secretRows: [String: SecretRequestItem] = [:]
    func submitSecret(id: String, values: [String: String], takeOver: Bool) async -> SecretSubmitResult {
        secretSubmits.append("\(id):\(takeOver)")
        try? await Task.sleep(for: secretDelay)
        if secretAnswers.count > 1 { return secretAnswers.removeFirst() }
        return secretAnswers.first ?? .refused(.failed)
    }
    func cancelSecret(id: String) async throws(CoreFailure) -> SecretRequestItem { throw .rejected(status: 404, code: nil) }
    func authorizeSecret(id: String, shop: String?) async throws(CoreFailure) -> URL { throw .rejected(status: 404, code: nil) }
    func bugDraft(id: String) async throws(CoreFailure) -> BugDraftItem {
        guard let draft = bugDrafts[id] else { throw .rejected(status: 404, code: "DRAFT_NOT_FOUND") }
        return draft
    }
    /// What the send route answers (a reference, or a refusal), after `bugDelay`.
    var bugSend: Result<String, CoreFailure> = .success("msg-1")
    var bugDelay: Duration = .milliseconds(50)
    private(set) var bugSends = 0
    var bugDrafts: [String: BugDraftItem] = [:]
    func sendBugDraft(id: String, digest: String) async throws(CoreFailure) -> String {
        bugSends += 1
        try? await Task.sleep(for: bugDelay)
        return try bugSend.get()
    }
    func discardBugDraft(id: String) async throws(CoreFailure) {}

    static func approval(
        _ id: String, hash: String, title: String = "Reply to Amina", bundle: String? = nil, position: Int? = nil,
        status: String = "pending"
    ) -> ApprovalItem {
        ApprovalItem(
            id: id, handle: "APR-\(id)", toolName: "tickets__reply", status: status, title: title, subtitle: nil,
            lines: ["Hello"], requesterName: "Elodie's agent", requesterKind: "agent", createdAt: Date(),
            expiresAt: Date().addingTimeInterval(1200), payloadHash: hash,
            payload: [ApprovalField(key: "body", value: .string("Hello"))],
            editableFields: [ApprovalEditableField(field: "body", label: "Reply", widget: "textarea")],
            threadId: "t", bundleId: bundle, bundlePosition: position, approveScope: nil, resourceOwnerId: nil,
            lastFailureMessage: nil)
    }
}
