// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore
import UIKit

/// One decision row of the toast (the core's `DecisionToastItem` as a Swift value).
struct DecisionToastRow: Identifiable, Equatable {
    enum Phase: Equatable { case queued, sending, done }
    var id: String { key }
    let key: String
    let isAccessRequest: Bool
    let approves: Bool
    let title: String?
    let steps: [String]
    let phase: Phase
    /// When the decision goes to the server (end of its Undo window).
    let sendsAt: Date
    let windowSeconds: Double
}

/// What waits on the user in one workspace: the approvals they may decide, the access
/// requests they may grant, and the decisions waiting out their Undo window. One per signed-in
/// server session; every deciding surface (Approvals, Home's queue, a card in a conversation)
/// reads and decides through it, so a request decided once leaves every surface.
@MainActor
@Observable
final class AgentDesk {
    let client: AgentClient

    /// Pending approvals this user may decide, in the server's order.
    private(set) var approvals: [ApprovalItem] = []
    /// Pending access requests this user may grant (empty for one who cannot).
    private(set) var scopeRequests: [ScopeRequestItem] = []
    /// Requests a conversation card loaded by id (decided ones included).
    private(set) var cached: [String: ApprovalItem] = [:]
    private(set) var loaded = false
    /// A load of the approvals succeeded at least once (an empty list before that is not "nothing waiting").
    private(set) var loadedOnce = false
    private(set) var failure: CoreFailure?
    /// The steps of each sequence, by bundle id.
    private(set) var bundles: [String: [ApprovalItem]] = [:]
    /// Sequences whose steps could not be loaded (Approve waits; the card says so).
    private(set) var bundleFailures: Set<String> = []
    /// A card's request read by id: loading, or why it failed (none once read).
    private(set) var approvalLoads: [String: LoadState] = [:]

    enum LoadState: Equatable {
        case loading
        case failed(CoreFailure)
    }

    /// Decision keys whose card stays hidden (Undo window, being sent, just done).
    private(set) var inFlight: Set<String> = []
    /// Keys whose stored decision was dropped as too old ("Not sent ... Decide again.").
    private(set) var notSent: Set<String> = []
    private(set) var toasts: [DecisionToastRow] = []
    /// Why the last decision of a card failed (a key of the shared copy).
    private(set) var failures: [String: DecideFailure] = [:]
    /// Approval id to the hash of the version the person saw.
    private(set) var seen: [String: String] = [:]
    /// Secret-request cards as last read (the typed values never: those stay in the card).
    private(set) var secretRequests: [String: SecretRequestItem] = [:]
    /// The agent's bug-report drafts as their cards last showed them.
    private(set) var bugDrafts: [String: BugDraftPhase] = [:]

    func cache(secret: SecretRequestItem) { if secretRequests[secret.id] != secret { secretRequests[secret.id] = secret } }
    /// Each secret card's submit (busy, refusal, takeover), kept across row rebuilds.
    @ObservationIgnored private var secretSubmissions: [String: SecretSubmission] = [:]
    func submission(secret id: String) -> SecretSubmission {
        if let existing = secretSubmissions[id] { return existing }
        let made = SecretSubmission()
        secretSubmissions[id] = made
        return made
    }
    func cache(draft id: String, _ phase: BugDraftPhase) { if bugDrafts[id] != phase { bugDrafts[id] = phase } }

    /// The request whose payload is being edited (a full-height sheet at the shell's root).
    var editing: ApprovalItem?
    var toastsHidden = false

    private var tasks: [Task<Void, Never>] = []

    init(client: AgentClient) {
        self.client = client
        watch()
    }

    func stop() {
        for task in tasks { task.cancel() }
        tasks = []
    }

    private var decisions: DecisionHost { client.decisions }

    private func watch() {
        let queue = decisions.queue
        let seenFlow = decisions.seen.seen
        tasks.append(Task { [weak self] in
            for await items in queue.toastItems {
                guard let self else { return }
                let rows = items.map(Self.row)
                // VoiceOver hears each decision move: queued (with its time to Undo), sent, done.
                for line in Self.announcements(old: self.toasts, new: rows) {
                    UIAccessibility.post(notification: .announcement, argument: line)
                }
                self.toasts = rows
            }
        })
        tasks.append(Task { [weak self] in
            for await keys in queue.inFlight { self?.inFlight = keys }
        })
        tasks.append(Task { [weak self] in
            for await keys in queue.notSent { self?.notSent = keys }
        })
        tasks.append(Task { [weak self] in
            for await map in seenFlow { self?.seen = map }
        })
        let events = client.events()
        tasks.append(Task { [weak self] in
            for await event in events { await self?.handle(event) }
        })
    }

    private func handle(_ event: AgentEvent) async {
        switch event {
        case .approvalChanged(let id):
            if cached[id] != nil { await load(approvalId: id) }
            await refresh()
        case .scopeRequestChanged:
            await refreshScopeRequests()
        case .secretRequestChanged:
            break
        case .resync:
            await refresh()
        }
    }

    // ---- reads -------------------------------------------------------------------------

    /// The cards to show: pending, not decided in this session's window.
    var visibleApprovals: [ApprovalItem] {
        approvals.filter { !inFlight.contains(Self.key(approval: $0.id)) }
    }

    var visibleScopeRequests: [ScopeRequestItem] {
        scopeRequests.filter { !inFlight.contains(Self.key(scope: $0.id)) }
    }

    /// What waits on the user: the number in the title and the badge (the cards shown).
    var waitingCount: Int { visibleApprovals.count + visibleScopeRequests.count }

    /// The soonest expiry among the waiting approvals.
    var soonestExpiry: Date? { visibleApprovals.compactMap(\.expiresAt).min() }

    func item(_ id: String) -> ApprovalItem? { approvals.first { $0.id == id } ?? cached[id] }

    /// The server lets this user decide the request: it is in their decidable list (the rule
    /// the web and Android use). A request read by id for a conversation card is not enough.
    func isDecidable(_ id: String) -> Bool {
        approvals.contains { $0.id == id }
    }

    /// Every step of a sequence has loaded, so Approve can send each one's seen hash.
    func stepsReady(_ item: ApprovalItem) -> Bool {
        guard let bundle = item.bundleId else { return true }
        return bundles[bundle] != nil
    }

    func bundleFailed(_ item: ApprovalItem) -> Bool { item.bundleId.map(bundleFailures.contains) ?? false }

    func isHidden(approval id: String) -> Bool { inFlight.contains(Self.key(approval: id)) }
    func isHidden(scope id: String) -> Bool { inFlight.contains(Self.key(scope: id)) }
    func wasNotSent(approval id: String) -> Bool { notSent.contains(Self.key(approval: id)) }

    /// The request, or any step of its sequence, changed after the person first saw it.
    func changedSinceSeen(_ item: ApprovalItem) -> Bool {
        !changedIds(item).isEmpty
    }

    /// Ids of the request and its steps whose current version differs from the one seen
    /// (read through the observed mirror, so the card redraws when the person acknowledges).
    private func changedIds(_ item: ApprovalItem) -> [String] {
        ([item] + steps(of: item).filter { $0.id != item.id }).compactMap { request in
            guard let seenHash = seen[request.id], !request.payloadHash.isEmpty, seenHash != request.payloadHash else { return nil }
            return request.id
        }
    }

    /// The steps of a multi-step request in order, head first. A sequence's later steps are
    /// `deferred` and never in the decidable list: they are loaded by bundle (`bundleSteps`).
    func steps(of item: ApprovalItem) -> [ApprovalItem] {
        guard let bundle = item.bundleId else { return [] }
        var byId: [String: ApprovalItem] = [:]
        for step in bundles[bundle] ?? [] { byId[step.id] = step }
        for row in approvals + Array(cached.values) where row.bundleId == bundle && byId[row.id] == nil { byId[row.id] = row }
        byId[item.id] = item
        return byId.values.sorted { ($0.bundlePosition ?? 0) < ($1.bundlePosition ?? 0) }
    }

    func refresh() async {
        do {
            let fresh = try await client.pendingApprovals()
            approvals = fresh
            for item in fresh { cached[item.id] = item }
            failure = nil
            loadedOnce = true
            for bundle in Set(fresh.compactMap(\.bundleId)) { await loadBundle(bundle) }
        } catch {
            failure = error
        }
        loaded = true
        await refreshScopeRequests()
    }

    func loadBundle(_ bundleId: String) async {
        guard let steps = try? await client.bundleSteps(bundleId: bundleId) else {
            bundleFailures.insert(bundleId)
            return
        }
        bundleFailures.remove(bundleId)
        bundles[bundleId] = steps
        for step in steps { cached[step.id] = step }
    }

    private func refreshScopeRequests() async {
        // A user who may not grant access gets a refusal: no access requests for them.
        scopeRequests = (try? await client.pendingScopeRequests()) ?? []
    }

    /// A card in a conversation loads its request by id (and the steps of its sequence).
    func load(approvalId id: String) async {
        if cached[id] == nil { approvalLoads[id] = .loading }
        let item: ApprovalItem
        do {
            item = try await client.approval(id: id)
        } catch {
            approvalLoads[id] = .failed(error)
            return
        }
        approvalLoads[id] = nil
        cached[id] = item
        if let index = approvals.firstIndex(where: { $0.id == id }) {
            if item.isPending { approvals[index] = item } else { approvals.remove(at: index) }
        }
        if let bundle = item.bundleId { await loadBundle(bundle) }
    }

    // ---- seen versions -----------------------------------------------------------------

    /// A card drew the request and its steps: the first version drawn of each is the one seen.
    func noteShown(_ item: ApprovalItem) {
        for request in [item] + steps(of: item) {
            decisions.seen.noteShown(id: request.id, payloadHash: request.payloadHash)
        }
    }

    /// "I have read the new version": the current version of the request and of every step.
    func acknowledge(_ item: ApprovalItem) {
        for request in [item] + steps(of: item) {
            decisions.seen.acknowledge(id: request.id, currentHash: request.payloadHash)
        }
    }

    // ---- decisions ---------------------------------------------------------------------

    /// Approve with the payloadHash of the version the person saw, and each later step's
    /// (`deferred` or pending). A request changed since it was seen is not approved until the
    /// person has read the new version.
    func approve(_ item: ApprovalItem) {
        if changedSinceSeen(item) {
            failures[Self.key(approval: item.id)] = DecideFailure(status: 409, code: "payload_changed")
            return
        }
        let steps = steps(of: item).filter { $0.id != item.id && ($0.isPending || $0.status == "deferred") }
        var stepHashes: [String: String] = [:]
        for step in steps {
            if let hash = decisions.seen.hashToApprove(id: step.id, currentHash: step.payloadHash) { stepHashes[step.id] = hash }
        }
        let hash = decisions.seen.hashToApprove(id: item.id, currentHash: item.payloadHash)
        let body = DecisionBody.companion.approve(payloadHash: hash, stepPayloadHashes: stepHashes.isEmpty ? nil : stepHashes)
        queue(.approval, item.id, body, label: label(item, steps: steps))
    }

    func deny(_ item: ApprovalItem, reason: String?) {
        queue(.approval, item.id, DecisionBody.companion.deny(reason: reason), label: label(item, steps: []))
    }

    func grant(_ request: ScopeRequestItem) {
        queue(.scopeRequest, request.id, DecisionBody.companion.approve(payloadHash: nil, stepPayloadHashes: nil),
              label: DecisionLabel(title: request.requesterName, detail: nil, steps: nil))
    }

    func deny(_ request: ScopeRequestItem) {
        queue(.scopeRequest, request.id, DecisionBody.companion.deny(reason: nil),
              label: DecisionLabel(title: request.requesterName, detail: nil, steps: nil))
    }

    private func label(_ item: ApprovalItem, steps: [ApprovalItem]) -> DecisionLabel {
        DecisionLabel(title: item.title, detail: nil, steps: steps.isEmpty ? nil : ([item] + steps).map(\.title))
    }

    private func queue(_ kind: DecisionKind, _ id: String, _ body: DecisionBody, label: DecisionLabel) {
        let key = kind == .approval ? Self.key(approval: id) : Self.key(scope: id)
        failures[key] = nil
        decisions.queue.forgetNotSent(kind: kind, id: id)
        let approves = body.decision == .approve
        Haptics.play(approves ? .success : .warning)
        _ = decisions.decide(kind: kind, id: id, body: body, label: label) { [weak self] outcome in
            MainActor.assumeIsolated { self?.finished(kind: kind, id: id, key: key, approves: approves, outcome: outcome) }
        }
    }

    private func finished(kind: DecisionKind, id: String, key: String, approves: Bool, outcome: DecisionOutcome) {
        switch onEnum(of: outcome) {
        case .sent:
            if kind == .approval {
                approvals.removeAll { $0.id == id }
                // What was decided, until a read says otherwise.
                cached[id]?.status = approves ? "approved" : "denied"
            } else {
                scopeRequests.removeAll { $0.id == id }
            }
        case .undone:
            break
        case .failed(let failed):
            Haptics.play(.error)
            failures[key] = DecideFailure(failed.error)
            Task {
                if kind == .approval { await load(approvalId: id) } else { await refreshScopeRequests() }
            }
        }
    }

    func undo(_ row: DecisionToastRow) {
        let (kind, id) = Self.parse(row.key)
        Haptics.play(.undo)
        _ = decisions.queue.undo(kind: kind, id: id)
    }

    func undoAll() {
        Haptics.play(.undo)
        _ = decisions.queue.undoAll()
    }

    func failure(approval id: String) -> DecideFailure? { failures[Self.key(approval: id)] }
    func failure(scope id: String) -> DecideFailure? { failures[Self.key(scope: id)] }

    // ---- edit --------------------------------------------------------------------------

    /// Saves the edited fields; the card then shows and binds to the new version.
    func save(_ item: ApprovalItem, fields: [String: JSONValue]) async throws(CoreFailure) {
        let updated: ApprovalItem
        do {
            updated = try await client.editApproval(id: item.id, baseHash: item.payloadHash, fields: fields)
        } catch {
            // Changed meanwhile: nothing was written; the card reads the current version.
            if case .rejected(409, "payload_changed") = error { await load(approvalId: item.id) }
            throw error
        }
        decisions.seen.edited(id: item.id, newHash: updated.payloadHash)
        cached[item.id] = updated
        if let index = approvals.firstIndex(where: { $0.id == item.id }) { approvals[index] = updated }
    }

    // ---- lifecycle ---------------------------------------------------------------------

    /// The app goes to the background: what is queued is sent now, inside background time.
    func flushForBackground(_ tasks: BackgroundTasks?) {
        guard !toasts.allSatisfy({ $0.phase == .done }) else { return }
        let task = BackgroundTaskBox(tasks)
        task.begin()
        decisions.flush { MainActor.assumeIsolated { task.end() } }
    }

    /// Leaving this workspace for another: what is queued is sent now (its toast and Undo
    /// would otherwise vanish mid-window with nowhere to show a failure).
    func flushNow() {
        guard !toasts.allSatisfy({ $0.phase == .done }) else { return }
        decisions.flush {}
    }

    /// Before a sign-out: send what is queued while the session still authenticates it, then forget it all.
    func signOut() async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            decisions.signOut { done.resume() }
        }
        stop()
    }

    /// The session ended on its own: nothing more can be sent.
    func clear() {
        decisions.clear()
        stop()
    }

    // ---- keys --------------------------------------------------------------------------

    static func key(approval id: String) -> String { DecisionQueue.companion.keyOf(kind: .approval, id: id) }
    static func key(scope id: String) -> String { DecisionQueue.companion.keyOf(kind: .scopeRequest, id: id) }

    private static func parse(_ key: String) -> (DecisionKind, String) {
        if key.hasPrefix("scope-request:") { return (.scopeRequest, String(key.dropFirst("scope-request:".count))) }
        return (.approval, String(key.dropFirst("approval:".count)))
    }

    private static let monotonic = DeviceMonotonicClock()

    private static func row(_ item: DecisionToastItem) -> DecisionToastRow {
        let phase: DecisionToastRow.Phase = switch item.phase {
        case .queued: .queued
        case .sending: .sending
        case .done: .done
        }
        // The queue's own clock: time since boot when it has one (a wall-clock change never
        // moves the countdown), else the wall clock it stamped.
        let sendsAt: Date
        if let at = item.monotonicAt?.int64Value {
            let leftMs = item.windowMs - (monotonic.elapsedMs() - at)
            sendsAt = Date().addingTimeInterval(Double(leftMs) / 1000)
        } else {
            sendsAt = Date(timeIntervalSince1970: Double(item.queuedAt + item.windowMs) / 1000)
        }
        return DecisionToastRow(
            key: item.key, isAccessRequest: item.kind == .scopeRequest, approves: item.verb == .approve,
            title: item.label?.title, steps: item.label?.steps ?? [], phase: phase, sendsAt: sendsAt,
            windowSeconds: Double(item.windowMs) / 1000)
    }
}

/// Why a decision failed, in the web's calm words (apps/web/src/modules/approvals/decide-error.ts).
struct DecideFailure: Equatable {
    let key: String
    let status: Int
    let code: String?

    init(status: Int, code: String?) {
        self.status = status
        self.code = code
        key = Self.copyKey(status: status, code: code)
    }

    init(_ error: ApiError) {
        switch onEnum(of: error) {
        case .http(let e): self.init(status: Int(e.status), code: e.code)
        case .offline: self.init(status: 0, code: nil)
        default: self.init(status: 500, code: nil)
        }
    }

    static func copyKey(status: Int, code: String?) -> String {
        switch (status, code) {
        case (0, _): "kernel.approvalsUi.err.offline"
        case (403, _): "kernel.approvalsUi.err.noPermission"
        case (404, _): "kernel.approvalsUi.err.gone"
        case (409, "payload_changed"): "kernel.approvalsUi.err.payloadChanged"
        case (409, "already_signed_off"): "kernel.approvalsUi.err.alreadySignedOff"
        case (409, "execution_outcome_unknown"): "kernel.approvalsUi.err.outcomeUnknown"
        case (409, "mailbox_fulfilment_required"): "kernel.approvalsUi.err.mailboxSealed"
        case (409, _): "kernel.approvalsUi.err.decidedElsewhere"
        case (413, _): "kernel.approvalsUi.err.tooLarge"
        case (422, "send_guard_not_held"): "kernel.approvalsUi.err.sendGuardNotHeld"
        case (422, "mail_draft_removed"): "kernel.approvalsUi.err.mailDraftRemoved"
        case (422, "requester_lost_scope"): "kernel.approvalsUi.err.nobodyMayRun"
        case (422, "handler_ambiguous"): "kernel.approvalsUi.err.outcomeUnclear"
        default: "kernel.approvalsUi.err.serverErrorNoRef"
        }
    }
}

/// One background task held while the queued decisions are sent; ends once (done or expired).
@MainActor
private final class BackgroundTaskBox {
    private let tasks: BackgroundTasks?
    private var id: Int?

    init(_ tasks: BackgroundTasks?) { self.tasks = tasks }

    func begin() { id = tasks?.begin { [weak self] in self?.end() } }

    func end() {
        guard let id else { return }
        self.id = nil
        tasks?.end(id)
    }
}

/// Where an agent's bug-report draft card is.
enum BugDraftPhase: Equatable {
    case loading
    case ready(BugDraftItem)
    /// Send was tapped: no second send until the server answers.
    case sending(BugDraftItem)
    case sent(String)
    case gone
}

extension AgentDesk {
    /// Sends the draft exactly as shown, once: the phase is the desk's, so a row the lazy list
    /// rebuilds mid-send cannot send it again. Answers the failure copy key, if any.
    func sendBugDraft(_ draft: BugDraftItem) async -> String? {
        if case .sending = bugDrafts[draft.draftId] { return nil }
        if case .sent = bugDrafts[draft.draftId] { return nil }
        cache(draft: draft.draftId, .sending(draft))
        do {
            cache(draft: draft.draftId, .sent(try await client.sendBugDraft(id: draft.draftId, digest: draft.digest)))
            return nil
        } catch {
            switch error {
            case .rejected(_, "DRAFT_ALREADY_SENT"):
                // It went out (another tap, another device): the card says sent, with its reference.
                let reread = try? await client.bugDraft(id: draft.draftId)
                cache(draft: draft.draftId, .sent(reread?.sentMessageId ?? ""))
                return nil
            case .rejected(404, _), .rejected(_, "DRAFT_NOT_FOUND"):
                cache(draft: draft.draftId, .gone)
                return nil
            case .rateLimited, .rejected(_, "FORWARD_RATE_LIMITED"):
                cache(draft: draft.draftId, .ready(draft))
                return "kernel.bugReport.draftRateLimited"
            default:
                cache(draft: draft.draftId, .ready(draft))
                return "kernel.bugReport.draftFailed"
            }
        }
    }

    /// What VoiceOver hears as decisions move: queued (with the time to Undo), sent, refused.
    static func announcements(old: [DecisionToastRow], new: [DecisionToastRow]) -> [String] {
        let before = Dictionary(old.map { ($0.key, $0.phase) }, uniquingKeysWith: { $1 })
        return new.filter { before[$0.key] != $0.phase }.map { row in
            let left = max(0, row.sendsAt.timeIntervalSinceNow)
            return [row.statusText(left: left), row.title].compactMap { $0 }.joined(separator: ", ")
        }
    }
}
