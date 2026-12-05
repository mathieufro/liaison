// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// A `ServerClient` on the Kotlin core: one `ServerConnection` per saved server.
@MainActor
final class LiveServerClient: ServerClient, AgentClientProvider {
    let address: ServerAddress
    var onSessionEnded: (() -> Void)?

    let connection: ServerConnection
    private let realtime: RealtimeHost
    private let push: PushRegistrar
    private let store: SecureStore
    /// Agent turns, approvals and request cards (LiveAgentClient), fed by the realtime session:
    /// one per signed-in session, released when it ends.
    private var liveAgent: LiveAgentClient?
    var agent: AgentClient {
        if let liveAgent { return liveAgent }
        let made = LiveAgentClient(connection: connection, store: store)
        liveAgent = made
        return made
    }

    func releaseAgent() {
        liveAgent?.close()
        liveAgent = nil
    }
    private let liveChat: LiveChatClient
    var chat: ChatClient { liveChat }
    private let liveWorkspace: LiveWorkspaceClient
    var workspace: WorkspaceClient { liveWorkspace }
    private let liveContacts: LiveContactsClient
    var contacts: ContactsClient { liveContacts }
    private let liveSigning: LiveSigningClient
    var signing: SigningClient { liveSigning }
    private let liveTickets: LiveTicketsClient
    var tickets: TicketsClient { liveTickets }
    private let liveCalendar: LiveCalendarClient
    var calendar: CalendarClient { liveCalendar }
    private let liveProjects: LiveProjectsClient
    var projects: ProjectsClient { liveProjects }
    private let liveDashboards: LiveDashboardsService
    var dashboards: DashboardsService { liveDashboards }
    private let liveKnowledge: LiveKnowledgeService
    var knowledge: KnowledgeService { liveKnowledge }
    private let liveAgents: LiveAgentsService
    var agents: AgentsService { liveAgents }
    private let liveAdmin: LiveAdminService
    var admin: AdminService { liveAdmin }
    private let liveConnections: LiveConnectionsService
    var connections: ConnectionsService { liveConnections }
    private var authWatch: Task<Void, Never>?
    private var mailHandle: MailHandle?
    /// Made once a session exists (the mailbox belongs to the signed-in person), dropped by
    /// `wipeMail`.
    var mail: MailHandle {
        if let mailHandle { return mailHandle }
        let service = LiveMailService(connection: connection, chat: liveChat, store: store)
        let made = MailHandle(service: service, mailbox: MailboxModel(backend: service.mailbox))
        service.live.attach(openedRealtime)
        service.live.setForeground(mailForeground)
        mailHandle = made
        return made
    }

    func wipeMail() {
        mailHandle?.mailbox.wipe()
        mailHandle = nil
    }

    func lockMail() { mailHandle?.mailbox.lockForAppLock() }

    /// The socket the mailbox's client jobs use, and the foreground they run in.
    private var openedRealtime: RealtimeSession?
    private var mailForeground = true
    /// Feeds the socket's call frames (`call_ring_cancel`) to the call engine.
    private var callFramesTask: Task<Void, Never>?

    func setMailForeground(_ foreground: Bool) {
        mailForeground = foreground
        mailHandle?.mailbox.backend.setForeground(foreground)
    }

    init(
        address: ServerAddress, origin: ServerOrigin, client: ClientInfo, store: SecureStore, logger: Logger,
        cache: LiaisonCache?, pushEnvironment: ApsEnvironment
    ) {
        self.address = address
        self.store = store
        if let cache {
            connection = ServerConnection(origin: origin, client: client, store: store, logger: logger, cache: cache)
        } else {
            connection = ServerConnection(origin: origin, client: client, store: store, logger: logger)
        }
        realtime = RealtimeHost(connection: connection)
        liveChat = LiveChatClient(connection: connection)
        liveWorkspace = LiveWorkspaceClient(connection: connection, store: store)
        liveContacts = LiveContactsClient(connection: connection)
        liveSigning = LiveSigningClient(connection: connection)
        liveTickets = LiveTicketsClient(connection: connection, chat: liveChat)
        liveCalendar = LiveCalendarClient(connection: connection)
        liveProjects = LiveProjectsClient(connection: connection, chat: liveChat)
        liveDashboards = LiveDashboardsService(connection: connection)
        liveKnowledge = LiveKnowledgeService(connection: connection, chat: liveChat)
        liveAgents = LiveAgentsService(connection: connection)
        liveAdmin = LiveAdminService(connection: connection)
        liveConnections = LiveConnectionsService(connection: connection)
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
        let server = connection.origin.origin
        authWatch = Task { [weak self] in
            var wasSignedIn = false
            for await state in states {
                let signedIn: Bool
                if case .signedIn = onEnum(of: state) { signedIn = true } else { signedIn = false }
                if wasSignedIn && !signedIn {
                    // The private mailbox's keys go first, whatever else the app does next.
                    self?.wipeMail()
                    // The session's downloaded attachments go with it (as its cache rows do),
                    // and this server's recent log lines with them.
                    AttachmentFiles.wipe(server: server)
                    RecentLogs.shared.clear(origin: server)
                    self?.onSessionEnded?()
                }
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
            return Profile(
                id: p.id, name: p.name, email: p.email, orgId: p.orgId, avatarUrl: p.avatarUrl, totpEnabled: p.totpEnabled,
                passwordConfirmsDeletion: p.passwordConfirmsDeletion?.boolValue == true)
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
            return Rows(rows: rows, fromCache: false, failedApps: data.errors.map(\.app),
                        sourceErrors: data.errors.map { AttentionSourceError(app: $0.app, message: $0.message) })
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func cachedThreads() -> Rows<ThreadRow>? {
        liveChat.cachedThreadRows().map { Rows(rows: $0, fromCache: true) }
    }

    func fetchThreads() async throws(CoreFailure) -> Rows<ThreadRow> {
        Rows(rows: try await liveChat.fetchThreads(archived: false), fromCache: false)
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
        // The user's recent searches and this server's log lines stay on no device after sign-out.
        liveWorkspace.forgetUser(scope?.userId)
        liveWorkspace.detach()
        liveChat.detach()
        liveContacts.detach()
        liveTickets.detach()
        liveCalendar.detach()
        liveProjects.detach()
        liveDashboards.detach()
        liveKnowledge.detach()
        liveAgents.detach()
        PickedImportFile.wipe()
        AdminPickedFile.wipe()
        // A provider sign-in started on this server waits no more (its link is then ignored).
        liveConnections.cancelSignIn()
        realtime.close()
        AttachmentFiles.wipe(server: connection.origin.origin)
        // Exported dashboard files stay on no device after sign-out.
        try? FileManager.default.removeItem(at: FileManager.default.temporaryDirectory.appendingPathComponent("dashboards", isDirectory: true))
        liveAgent?.attach(nil)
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
        let opened = try? realtime.open()
        openedRealtime = opened
        (mailHandle?.service as? LiveMailService)?.live.attach(opened)
        liveChat.attach(opened)
        liveWorkspace.attach(opened)
        liveContacts.attach(opened)
        liveTickets.attach(opened)
        liveCalendar.attach(opened)
        liveProjects.attach(opened)
        liveDashboards.attach(opened)
        liveKnowledge.attach(opened)
        liveAgents.attach(opened)
        (agent as? LiveAgentClient)?.attach(opened)
        callFramesTask?.cancel()
        callFramesTask = opened.map { session in
            Task {
                for await event in session.events {
                    if let callId = CallFrames.ringCancelled(event) { AppCalls.ringCancelled(callId: callId) }
                }
            }
        }
    }

    func closeRealtime() {
        openedRealtime = nil
        callFramesTask?.cancel()
        callFramesTask = nil
        (mailHandle?.service as? LiveMailService)?.live.attach(nil)
        liveChat.detach()
        liveWorkspace.detach()
        liveContacts.detach()
        liveTickets.detach()
        liveCalendar.detach()
        liveProjects.detach()
        liveDashboards.detach()
        liveKnowledge.detach()
        liveAgents.detach()
        liveAgent?.attach(nil)
        realtime.close()
    }

    var isRealtimeOpen: Bool { realtime.isOpen }

    /// The open realtime session (add-on frames watch entity changes over it), or nil.
    var realtimeSession: RealtimeSession? { openedRealtime }

    // ---- calls ------------------------------------------------------------------------

    /// This server's API (the call engine and the call screen send through it: one API
    /// per server, shared with the app).
    var api: LiaisonApi { connection.api }

    func orgSuspension() async -> OrgSuspensionInfo? {
        guard let s = api.orgSuspended.value else { return nil }
        let admin = TokenScopes.shared.granted(scope: "kernel:org:admin", granted: (try? await api.grantedScopes()) ?? [])
        return OrgSuspensionInfo.make(accessUntil: s.accessUntil, contact: s.contact, admin: admin)
    }

    func clearOrgSuspension() { api.clearOrgSuspension() }

    /// The VoIP token for this server, paired with this device's alert token row (D34).
    /// Nothing without a session or before the alert token is registered here.
    func registerVoIP(token: String, sandbox: Bool) async {
        guard hasSession, let paired = try? await push.registration() else { return }
        _ = try? await connection.api.registerPushToken(
            body: RegisterPushTokenRequest(
                app: .native, environment: sandbox ? .sandbox : .production, kind: .voip, multiServer: nil,
                pairedTokenId: paired.id, platform: .ios, token: token),
            traceId: TraceId.shared.next())
    }

    /// A VoIP token PushKit invalidated: its row on this server goes.
    func unregisterVoIP(token: String) async {
        guard hasSession else { return }
        _ = try? await connection.api.deletePushToken(
            body: DeletePushTokenRequest(platform: .ios, token: token), traceId: TraceId.shared.next())
    }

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
            occurredAt: ISO8601.parse(item.occurredAt), urgency: item.urgency, link: link,
            entity: item.entity, entityId: item.entityId,
            approvalId: (item.action as? ListAttentionItemsDataItemsItemActionDecideApproval)?.approvalId,
            runGroup: runGroup(item))
    }
}

extension LiveServerClient {
    /// `metadata.runGroup` of a pending approval (approvals/attention.ts), else nil.
    fileprivate static func runGroup(_ item: ListAttentionItemsDataItemsItem) -> RunGroup? {
        guard item.kind == "approval_pending",
              let group = JSONValue.parse(SwiftJson.shared.attentionMetadata(item: item))?["runGroup"]
        else { return nil }
        func str(_ key: String) -> String? { group[key]?.string.flatMap { $0.isEmpty ? nil : $0 } }
        guard let key = str("key") else { return nil }
        let count = group["count"]?.number.map { Int($0) } ?? 0
        return RunGroup(key: key, count: count, basis: str("basis") == "batch" ? "batch" : "run", label: str("label"), toolName: str("toolName"))
    }
}

/// Server timestamps: ISO 8601 (`2026-11-29T18:00:00.000Z`) from routes built on the query builder,
/// Postgres text (`2026-11-29 18:00:00.386+00`) from routes that read rows with raw SQL, sometimes
/// both in one response. Every date the app reads from the server goes through here (P8 walk: a
/// strict parse turned the Postgres form into "now" and scrambled a thread's order).
enum ISO8601 {
    static func parse(_ text: String) -> Date? {
        guard let iso = normalized(text) else { return nil }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    /// [text] as ISO 8601 with at most 3 fraction digits; nil when it is not a date and time.
    static func normalized(_ text: String) -> String? {
        var t = text.trimmingCharacters(in: .whitespaces)
        let c = Array(t)
        guard c.count >= 16, c[4] == "-", c[7] == "-", c[10] == " " || c[10] == "T" else { return nil }
        if c[10] == " " { t = String(c[0..<10]) + "T" + String(c[11...]) }
        // Microseconds (Postgres) to milliseconds: the formatter reads three digits.
        if let r = t.range(of: #"\.\d{4,}"#, options: .regularExpression) { t.replaceSubrange(r, with: String(t[r].prefix(4))) }
        if t.range(of: #"(Z|[+-]\d{2}:\d{2})$"#, options: [.regularExpression, .caseInsensitive]) != nil { return t }
        if let r = t.range(of: #"[+-]\d{4}$"#, options: .regularExpression) {
            let o = String(t[r])
            return String(t[..<r.lowerBound]) + o.prefix(3) + ":" + o.suffix(2)
        }
        if t.range(of: #"T\d{2}:\d{2}(:\d{2})?(\.\d+)?[+-]\d{2}$"#, options: .regularExpression) != nil { return t + ":00" }
        // `timestamp without time zone`: the server keeps those in UTC.
        return t + "Z"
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
        case .http(let e):
            if e.status == 403, e.code == LiaisonApi.companion.ORG_SUSPENDED_CODE { return .orgSuspended }
            return e.isServerError ? .server : .rejected(status: Int(e.status), code: e.code)
        case .decode: return .invalidAnswer
        }
    }
}
