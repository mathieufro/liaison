// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore
import UIKit

/// Agent turns and approvals on the Kotlin core for one server: the realtime session's
/// AgentStream reducer (S16), the approval and request-card routes, and the core's
/// decision queue. The app attaches the realtime session it opened (`attach`).
@MainActor
final class LiveAgentClient: AgentClient {
    let decisions: DecisionHost

    private let connection: ServerConnection
    private var session: RealtimeSession?
    /// The live turns: the hub the screens watch, and the conversations open in the core's
    /// realtime session (it seeds them, and on every reconnect and `sync` reseeds them from
    /// the snapshot and checks quiet turns) exactly while a screen watches them.
    let turns = AgentTurnSessions()
    var hub: AgentStreamHub { turns.hub }

    init(connection: ServerConnection, store: SecureStore) {
        self.connection = connection
        let origin = connection.origin.origin
        let bound = connection.sessionScope
        // Stored decisions are kept per server (one Keychain holds every server's keys).
        decisions = DecisionHost.companion.forApi(
            api: connection.api, store: PrefixedSecureStore(prefix: "\(origin)|", inner: store),
            owner: { bound.value.map { DecisionOwner(userId: $0.userId, origin: origin) } },
            monotonic: DeviceMonotonicClock(),
            window: { KotlinLong(value: DecisionWindow.current()) })
    }

    /// The socket the app opened (or reused): its agent frames and card events feed the screens.
    func attach(_ opened: RealtimeSession?) {
        guard opened !== session else { return }
        session = opened
        turns.attach(opened.map(CoreAgentRealtime.init))
        // A previous run's decisions that may not have been delivered.
        if opened != nil { _ = decisions.queue.resendStored() }
    }

    /// The server session ended (sign-out or ended by itself): the socket goes, every screen
    /// stops watching, and the decision queue's scope is dropped.
    func close() {
        session = nil
        turns.shutdown()
        decisions.close()
    }

    /// An envelope's `data`, which the bridge hands over as optional.
    private static func unwrap<T>(_ value: T?) throws(CoreFailure) -> T {
        guard let value else { throw CoreFailure.invalidAnswer }
        return value
    }

    // ---- agent turns ------------------------------------------------------------------

    func liveTurns(threadId: String) -> AsyncStream<[AgentTurn]> { hub.liveTurns(threadId: threadId) }
    /// The core's openThread seeds a conversation when it opens; nothing more to do here.
    func seedTurns(threadId: String) async {}
    func messagesLoaded(threadId: String, _ messages: [LandedAgentMessage]) {
        turns.messagesLoaded(threadId: threadId, messages)
    }
    func messageCreated(threadId: String, _ message: LandedAgentMessage) { hub.messageCreated(threadId: threadId, message) }
    func events() -> AsyncStream<AgentEvent> { hub.events() }

    func persistedTurn(id: String, agentId: String?, content: String?, metadataJSON: String?) -> AgentTurn {
        AgentCoreMapping.persisted(id: id, agentId: agentId, content: content, metadataJSON: metadataJSON)
    }

    // ---- approvals ---------------------------------------------------------------------

    func viewerScopes() async -> [String] { (try? await connection.api.grantedScopes()) ?? [] }

    func pendingApprovals() async throws(CoreFailure) -> [ApprovalItem] {
        do {
            let items = try await connection.api.listApprovals(
                query: ApprovalsQuery.companion.decidableByMe(app: nil), traceId: TraceId.shared.next())
            return items.map(AgentCoreMapping.approval)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func approval(id: String) async throws(CoreFailure) -> ApprovalItem {
        do {
            return AgentCoreMapping.approval(try await connection.api.getApproval(id: id, traceId: TraceId.shared.next()))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func bundleSteps(bundleId: String) async throws(CoreFailure) -> [ApprovalItem] {
        do {
            let query = ApprovalsQuery(
                status: nil, decidableByMe: nil, requestedByMe: nil, app: nil, bundleId: bundleId, threadId: nil,
                ticketId: nil, conversationId: nil)
            return try await connection.api.listApprovals(query: query, traceId: TraceId.shared.next()).map(AgentCoreMapping.approval)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func editApproval(id: String, baseHash: String, fields: [String: JSONValue]) async throws(CoreFailure) -> ApprovalItem {
        do {
            var body: [String: Kotlinx_serialization_jsonJsonElement] = [:]
            for (key, value) in fields {
                // A field that cannot be sent as JSON fails the save: nothing is dropped silently.
                guard let data = try? JSONSerialization.data(withJSONObject: value.any, options: [.fragmentsAllowed]),
                      let text = String(data: data, encoding: .utf8),
                      let element = SwiftJson.shared.parseValue(text: text)
                else { throw CoreFailure.rejected(status: 422, code: EditField.invalidCode) }
                body[key] = element
            }
            _ = try await connection.api.editApprovalPayload(
                id: id, body: EditApprovalPayloadRequest(fields: body, payloadHash: baseHash), traceId: TraceId.shared.next())
            return try await approval(id: id)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    // ---- access requests ---------------------------------------------------------------

    func pendingScopeRequests() async throws(CoreFailure) -> [ScopeRequestItem] {
        do {
            let page = try await connection.api.listScopeRequests(status: "pending", traceId: TraceId.shared.next())
            return ((page.data as? [ListScopeRequestsDataItem]) ?? []).map(AgentCoreMapping.scopeRequest)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    /// Read through the grantable list: a request this user cannot grant is not shown at all.
    func scopeRequest(id: String) async throws(CoreFailure) -> ScopeRequestItem {
        let pending = try await pendingScopeRequests()
        guard let found = pending.first(where: { $0.id == id }) else { throw CoreFailure.rejected(status: 404, code: "not_pending") }
        return found
    }

    // ---- secret requests ---------------------------------------------------------------

    func secretRequest(id: String) async throws(CoreFailure) -> SecretRequestItem {
        do {
            let row = try await connection.api.getSecretRequest(id: id, traceId: TraceId.shared.next())
            return AgentCoreMapping.secretRequest(try Self.unwrap(row.data))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    /// The card's typed values in one call (POST /api/secret-requests/:id/submit): stored where
    /// the card names, and the card settled. The values go nowhere else and are never logged.
    func submitSecret(id: String, values: [String: String], takeOver: Bool) async -> SecretSubmitResult {
        do {
            let answer = try await connection.api.submitSecretRequest(
                id: id, body: SubmitSecretRequestRequest(takeOver: takeOver ? true : nil, values: values),
                traceId: TraceId.shared.next())
            guard let data = answer.data else { return .refused(.failed) }
            return .saved(AgentCoreMapping.secretRequest(data.request), reconnectToMove: Int(data.reconnectToMove))
        } catch {
            return SecretSubmitResult.from(error)
        }
    }

    func cancelSecret(id: String) async throws(CoreFailure) -> SecretRequestItem {
        do {
            let row = try await connection.api.cancelSecretRequest(id: id, traceId: TraceId.shared.next())
            return AgentCoreMapping.secretRequest(try Self.unwrap(row.data))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func authorizeSecret(id: String, shop: String?) async throws(CoreFailure) -> URL {
        do {
            let started = try await connection.api.authorizeSecretRequest(
                id: id,
                body: AuthorizeSecretRequestRequest(
                    client: nil, code_challenge: nil, code_challenge_method: nil, display: .tab, shop: shop, state: nil),
                traceId: TraceId.shared.next())
            guard let url = URL(string: try Self.unwrap(started.data).redirectUrl), url.scheme == "https" else { throw CoreFailure.invalidAnswer }
            return url
        } catch {
            throw CoreFailure.from(error)
        }
    }

    // ---- bug report drafts -------------------------------------------------------------

    func bugDraft(id: String) async throws(CoreFailure) -> BugDraftItem {
        do {
            let draft = try await connection.api.getBugReportDraft(draftId: id, traceId: TraceId.shared.next())
            return AgentCoreMapping.bugDraft(try Self.unwrap(draft.data))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func sendBugDraft(id: String, digest: String) async throws(CoreFailure) -> String {
        do {
            let sent = try await connection.api.sendBugReportDraft(
                draftId: id, body: SendBugReportDraftRequest(digest: digest), traceId: TraceId.shared.next())
            return try Self.unwrap(sent.data).messageId
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func discardBugDraft(id: String) async throws(CoreFailure) {
        do {
            _ = try await connection.api.discardBugReportDraft(draftId: id, traceId: TraceId.shared.next())
        } catch {
            throw CoreFailure.from(error)
        }
    }
}

/// A `SecureStore` whose keys carry a prefix (one server's keys in the shared Keychain).
final class PrefixedSecureStore: SecureStore {
    private let prefix: String
    private let inner: SecureStore

    init(prefix: String, inner: SecureStore) {
        self.prefix = prefix
        self.inner = inner
    }

    func get(key: String) -> String? { inner.get(key: prefix + key) }
    func set(key: String, value: String) { inner.set(key: prefix + key, value: value) }
    func remove(key: String) { inner.remove(key: prefix + key) }
}

extension DecisionWindow {
    /// The window for the next decision: longer while VoiceOver or Switch Control runs.
    @MainActor
    static func current() -> Int64 {
        ms(voiceOver: UIAccessibility.isVoiceOverRunning, switchControl: UIAccessibility.isSwitchControlRunning)
    }
}

extension SecretSubmitResult {
    /// A refused submit as the core reported it (the server's envelope, decoded by the core).
    static func from(_ error: Error) -> SecretSubmitResult {
        guard let apiError = (error as NSError).userInfo["KotlinException"] as? ApiError else {
            return .refused(error is CoreFailure ? .failed : .offline)
        }
        return from(apiError)
    }

    static func from(_ apiError: ApiError) -> SecretSubmitResult {
        switch onEnum(of: apiError) {
        case .offline:
            return .refused(.offline)
        case .http(let e):
            if e.status == 409, e.code == "connection_held_by_member" {
                let member = e.details["memberName"]?.trimmingCharacters(in: .whitespaces)
                return .takeover(member: member?.isEmpty == false ? member : nil)
            }
            return .refused(SecretRefusal.from(status: Int(e.status), code: e.code, message: e.serverMessage))
        default:
            return .refused(.failed)
        }
    }
}
