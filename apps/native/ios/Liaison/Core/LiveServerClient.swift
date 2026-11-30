// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// A `ServerClient` on the Kotlin core: one `ServerConnection` per saved server.
@MainActor
final class LiveServerClient: ServerClient {
    let address: ServerAddress
    var onSessionEnded: (() -> Void)?

    let connection: ServerConnection
    private let realtime: RealtimeHost
    private let push: PushRegistrar
    private var authWatch: Task<Void, Never>?

    init(
        address: ServerAddress, origin: ServerOrigin, client: ClientInfo, store: SecureStore, logger: Logger,
        cache: LiaisonCache?, pushEnvironment: ApsEnvironment
    ) {
        self.address = address
        if let cache {
            connection = ServerConnection(origin: origin, client: client, store: store, logger: logger, cache: cache)
        } else {
            connection = ServerConnection(origin: origin, client: client, store: store, logger: logger)
        }
        realtime = RealtimeHost(connection: connection)
        push = PushRegistrar(
            api: connection.api, store: store, platform: .ios,
            environment: pushEnvironment == .sandbox ? PushEnvironment.sandbox : PushEnvironment.production)
        watchSession()
    }

    deinit { authWatch?.cancel() }

    var hasSession: Bool {
        if case .signedIn = onEnum(of: connection.auth.state.value) { return true }
        return false
    }

    /// The core signs a server out by itself (refresh refused, reuse revoked): tell the app.
    private func watchSession() {
        let states = connection.auth.state
        authWatch = Task { [weak self] in
            var wasSignedIn = false
            for await state in states {
                let signedIn: Bool
                if case .signedIn = onEnum(of: state) { signedIn = true } else { signedIn = false }
                if wasSignedIn && !signedIn { self?.onSessionEnded?() }
                wasSignedIn = signedIn
            }
        }
    }

    func checkServer() async throws(CoreFailure) {
        do {
            _ = try await connection.api.getClientPolicy(traceId: TraceId.shared.next())
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func requestCode(email: String) async throws(CoreFailure) -> String {
        do {
            return try await connection.signIn.requestCode(email: email, orgSlug: nil, traceId: TraceId.shared.next()).challengeId
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func verifyCode(challengeId: String, code: String, confirm: Bool) async throws(CoreFailure) -> SignInStep {
        do {
            return Self.step(try await connection.signIn.verifyCode(
                challengeId: challengeId, code: code, confirm: confirm, traceId: TraceId.shared.next()))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func password(email: String, password: String) async throws(CoreFailure) -> SignInStep {
        do {
            return Self.step(try await connection.signIn.password(
                email: email, password: password, orgSlug: nil, traceId: TraceId.shared.next()))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func verifyTotp(challengeToken: String, code: String?, recoveryCode: String?) async throws(CoreFailure) -> SignInStep {
        do {
            return Self.step(try await connection.signIn.verifyTotp(
                challengeToken: challengeToken, code: code, recoveryCode: recoveryCode, traceId: TraceId.shared.next()))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    /// A Cloud token goes with the PKCE verifier of the challenge Control got (S12); an
    /// emailed link token has none.
    func redeemLinkToken(challengeId: String, token: String, codeVerifier: String?) async throws(CoreFailure) -> SignInStep {
        do {
            if let codeVerifier {
                return Self.step(try await connection.signIn.verifyCloudToken(
                    challengeId: challengeId, token: token, codeVerifier: codeVerifier, traceId: TraceId.shared.next()))
            }
            return Self.step(try await connection.signIn.verifyLinkToken(
                challengeId: challengeId, token: token, confirm: false, traceId: TraceId.shared.next()))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func loadProfile() async throws(CoreFailure) -> Profile {
        do {
            let p = try await connection.loadProfile(traceId: TraceId.shared.next())
            return Profile(id: p.id, name: p.name, email: p.email, orgId: p.orgId, avatarUrl: p.avatarUrl, totpEnabled: p.totpEnabled)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    private var scope: SessionScope? { connection.sessionScope.value }

    func cachedProfile() -> Profile? {
        guard let scope, let cache = connection.cache, let user = cache.user(scope: scope, userId: scope.userId) else { return nil }
        return Profile(id: user.id, name: user.name ?? "", email: user.email ?? "", orgId: scope.orgId, avatarUrl: user.avatarUrl)
    }

    func cachedAttention() -> Rows<AttentionRow>? {
        guard let scope, let cache = connection.cache else { return nil }
        let cached = cache.attentionItems(scope: scope)
        guard cached.fetchedAtMillis != nil else { return nil }
        let items = (cached.value as? [ListAttentionItemsDataItemsItem]) ?? []
        return Rows(rows: items.map(Self.attentionRow), fromCache: true)
    }

    func fetchAttention() async throws(CoreFailure) -> Rows<AttentionRow> {
        do {
            let data = try await connection.api.listAttentionItems(traceId: TraceId.shared.next())
            if let scope, let cache = connection.cache { cache.putAttentionItems(scope: scope, items: data.items) }
            let rows = data.items.map(Self.attentionRow).sorted { $0.urgency > $1.urgency }
            return Rows(rows: rows, fromCache: false)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func cachedThreads() -> Rows<ThreadRow>? {
        guard let scope, let cache = connection.cache else { return nil }
        let cached = cache.threads(scope: scope)
        guard cached.fetchedAtMillis != nil else { return nil }
        let items = (cached.value as? [ListThreadsDataItem]) ?? []
        return Rows(rows: items.map(Self.threadRow), fromCache: true)
    }

    func fetchThreads() async throws(CoreFailure) -> Rows<ThreadRow> {
        do {
            let page = try await connection.api.listThreads(
                limit: KotlinInt(int: 50), cursor: nil, archived: nil, traceId: TraceId.shared.next())
            let items = (page.data as? [ListThreadsDataItem]) ?? []
            if let scope, let cache = connection.cache { cache.putThreads(scope: scope, threads: items) }
            return Rows(rows: items.map(Self.threadRow), fromCache: false)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func registerPush(token: String, multiServer: Bool) async throws(CoreFailure) -> ReceiptStore.Credential {
        do {
            let registration = try await push.register(deviceToken: token, multiServer: multiServer)
            return ReceiptStore.Credential(credential: registration.receiptCredential, deviceId: registration.id)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func signOut() async {
        realtime.close()
        try? await connection.signIn.logout(deviceId: nil, traceId: TraceId.shared.next())
        // S18: a signed-out device gets no push, even when the revoke did not land.
        await unregisterPushAfterSignOut()
    }

    func unregisterPushAfterSignOut() async {
        _ = try? await push.unregisterAfterSignOut()
    }

    /// A sign-out whose unregister did not reach the server: tried again at launch.
    func retryPendingPushUnregister() async {
        _ = try? await push.retryPendingUnregister()
    }

    func openRealtime() {
        guard hasSession, scope != nil else { return }
        _ = try? realtime.open()
    }

    func closeRealtime() { realtime.close() }

    var isRealtimeOpen: Bool { realtime.isOpen }

    func setOnline(_ online: Bool) { realtime.setOnline(value: online) }

    // ---- mapping -------------------------------------------------------------------

    private static func step(_ result: SignInResult) -> SignInStep {
        switch onEnum(of: result) {
        case .session: return .session
        case .totpRequired(let t): return .totp(challengeToken: t.challengeToken)
        case .confirmRequired(let c):
            return .confirm(
                workspaceName: c.workspaceName, workspaceSlug: c.workspaceSlug,
                accountEmail: c.accountEmail, accountName: c.accountName)
        }
    }

    private static func attentionRow(_ item: ListAttentionItemsDataItemsItem) -> AttentionRow {
        let link: String?
        if let approval = item.action as? ListAttentionItemsDataItemsItemActionDecideApproval {
            link = "liaison://attention/kernel/approval_request/\(approval.approvalId)"
        } else {
            let id = item.entityId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? item.entityId
            link = "liaison://attention/\(item.app)/\(item.entity)/\(id)"
        }
        return AttentionRow(
            id: item.id, summary: item.summary, app: item.app, kind: item.kind,
            occurredAt: ISO8601.parse(item.occurredAt), urgency: item.urgency, link: link)
    }

    private static func threadRow(_ item: ListThreadsDataItem) -> ThreadRow {
        let title = item.title?.isEmpty == false ? item.title! : item.handle
        let last = item.lastMessage
        return ThreadRow(
            id: item.id, title: title, preview: last?.content,
            lastActivity: ISO8601.parse(last?.createdAt ?? item.createdAt),
            isAgent: last?.authorType == "agent")
    }
}

/// Server timestamps (`2026-11-29T18:00:00.000Z`).
enum ISO8601 {
    static func parse(_ text: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
}

extension CoreFailure {
    /// The core's `ApiError` behind an error SKIE hands to Swift (anything else reads as offline).
    static func from(_ error: Error) -> CoreFailure {
        if let failure = error as? CoreFailure { return failure }
        guard let apiError = (error as NSError).userInfo["KotlinException"] as? ApiError else { return .offline }
        switch onEnum(of: apiError) {
        case .offline: return .offline
        case .clientUpdateRequired(let e): return .clientUpdateRequired(minimum: e.minimum)
        case .serverUpdateRequired: return .serverUpdateRequired
        case .signedOut: return .signedOut
        case .rateLimited(let e): return .rateLimited(retryAfterSeconds: e.retryAfterSeconds.map { Int(truncating: $0) }, code: e.code)
        case .http(let e): return e.isServerError ? .server : .rejected(status: Int(e.status), code: e.code)
        case .decode: return .invalidAnswer
        }
    }
}
