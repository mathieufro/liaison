// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

@testable import Liaison

/// A scripted core for AppModel tests: every call answers what the test set.
@MainActor
class FakeServerClient: ServerClient {
    let address: ServerAddress
    var hasSession = false
    var onSessionEnded: (() -> Void)?
    private(set) var isRealtimeOpen = false
    let fakeChat = FakeChatClient()
    var chat: ChatClient { fakeChat }
    let fakeWorkspace = FakeWorkspaceClient()
    var workspace: WorkspaceClient { fakeWorkspace }
    let fakeContacts = StubContactsClient()
    var contacts: ContactsClient { fakeContacts }
    let fakeSigning = StubSigningClient()
    var signing: SigningClient { fakeSigning }
    let fakeTickets = StubTicketsClient()
    var tickets: TicketsClient { fakeTickets }
    /// The stand-in calendar (StubCalendar.swift, Debug builds).
    lazy var fakeCalendar = StubCalendarClient()
    var calendar: CalendarClient { fakeCalendar }
    /// The stand-in projects (StubProjects.swift, Debug builds).
    lazy var fakeProjects = StubProjectsClient()
    var projects: ProjectsClient { fakeProjects }
    /// The stand-in dashboards (StubDashboards.swift).
    lazy var fakeDashboards = StubDashboardsService()
    var dashboards: DashboardsService { fakeDashboards }
    /// The stand-in knowledge (StubKnowledge.swift, Debug builds).
    lazy var fakeKnowledge = StubKnowledgeService()
    var knowledge: KnowledgeService { fakeKnowledge }
    /// The stand-in agents (StubAgents.swift, Debug builds).
    lazy var fakeAgents = StubAgentsService()
    var agents: AgentsService { fakeAgents }
    /// The stand-in admin (StubAdmin.swift, Debug builds).
    lazy var fakeAdmin = StubAdminService()
    var admin: AdminService { fakeAdmin }
    /// The stand-in connections (StubConnections.swift, Debug builds).
    lazy var fakeConnections = StubConnectionsService()
    var connections: ConnectionsService { fakeConnections }
    /// The stand-in mail (StubMail.swift, Debug builds).
    lazy var fakeMail = StubMailService()
    lazy var mail = MailHandle(service: fakeMail, mailbox: MailboxModel(backend: fakeMail.mailbox))
    private(set) var mailWipes = 0
    func wipeMail() {
        mailWipes += 1
        mail.mailbox.wipe()
    }
    func lockMail() { mail.mailbox.lockForAppLock() }
    func setMailForeground(_ foreground: Bool) { mail.mailbox.backend.setForeground(foreground) }

    var checkResult: CoreFailure?
    var codeResult: Result<SignInStep, CoreFailure> = .success(.session)
    var passwordResult: Result<SignInStep, CoreFailure> = .success(.session)
    var totpResult: Result<SignInStep, CoreFailure> = .success(.session)
    var profileResult: Result<Profile, CoreFailure> = .success(Profile(id: "u1", name: "Elodie Vasseur", email: "elodie@example.com", orgId: "o1", avatarUrl: nil))
    var attentionResult: Result<Rows<AttentionRow>, CoreFailure> = .success(Rows(rows: [], fromCache: false))
    var threadsResult: Result<Rows<ThreadRow>, CoreFailure> = .success(Rows(rows: [], fromCache: false))
    var cachedAttentionRows: Rows<AttentionRow>?
    var cachedThreadRows: Rows<ThreadRow>?
    private(set) var calls: [String] = []
    private(set) var signedOut = false
    var online = true

    init(address: ServerAddress) {
        self.address = address
        fakeChat.userId = "u1"
    }

    func checkServer() async throws(CoreFailure) {
        calls.append("checkServer")
        if let checkResult { throw checkResult }
    }

    func requestCode(email: String) async throws(CoreFailure) -> String {
        calls.append("requestCode:\(email)")
        return "challenge-1"
    }

    func verifyCode(challengeId: String, code: String, confirm: Bool) async throws(CoreFailure) -> SignInStep {
        calls.append("verifyCode:\(code):\(confirm)")
        return try settle(codeResult)
    }

    func password(email: String, password: String) async throws(CoreFailure) -> SignInStep {
        calls.append("password:\(email)")
        return try settle(passwordResult)
    }

    func verifyTotp(challengeToken: String, code: String?, recoveryCode: String?) async throws(CoreFailure) -> SignInStep {
        calls.append("totp:\(challengeToken):\(code ?? "-"):\(recoveryCode ?? "-")")
        return try settle(totpResult)
    }

    func redeemLinkToken(challengeId: String, token: String, codeVerifier: String?) async throws(CoreFailure) -> SignInStep {
        calls.append("redeem:\(challengeId):\(token):\(codeVerifier == nil ? "no-verifier" : "verifier")")
        hasSession = true
        return .session
    }

    private func settle(_ result: Result<SignInStep, CoreFailure>) throws(CoreFailure) -> SignInStep {
        let step = try result.get()
        if step == .session { hasSession = true }
        return step
    }

    func loadProfile() async throws(CoreFailure) -> Profile { try profileResult.get() }
    var cachedProfileValue: Profile?
    func cachedProfile() -> Profile? { cachedProfileValue }
    func cachedAttention() -> Rows<AttentionRow>? { cachedAttentionRows }
    func fetchAttention() async throws(CoreFailure) -> Rows<AttentionRow> { try attentionResult.get() }
    func cachedThreads() -> Rows<ThreadRow>? { cachedThreadRows }
    func fetchThreads() async throws(CoreFailure) -> Rows<ThreadRow> { try threadsResult.get() }

    /// Every registerPush call: token and multiServer.
    private(set) var pushRegistrations: [(token: String, multiServer: Bool)] = []
    var pushResult: Result<ReceiptStore.Credential, CoreFailure> = .success(ReceiptStore.Credential(credential: "lnr_1", deviceId: "dev-1"))

    func registerPush(token: String, multiServer: Bool) async throws(CoreFailure) -> ReceiptStore.Credential {
        pushRegistrations.append((token, multiServer))
        calls.append("registerPush:\(token):\(multiServer)")
        return try pushResult.get()
    }

    func signOut() async {
        calls.append("signOut")
        signedOut = true
        hasSession = false
        isRealtimeOpen = false
    }

    func unregisterPushAfterSignOut() async {
        calls.append("unregisterPush")
    }

    func openRealtime() { if hasSession { isRealtimeOpen = true } }
    func closeRealtime() { isRealtimeOpen = false }
    func setOnline(_ online: Bool) { self.online = online }
    var suspension: OrgSuspensionInfo?
    private(set) var suspensionCleared = 0
    func orgSuspension() async -> OrgSuspensionInfo? { suspension }
    func clearOrgSuspension() { suspensionCleared += 1 }

    /// The core ended the session by itself (refresh refused).
    func endSessionRemotely() {
        hasSession = false
        onSessionEnded?()
    }
}

@MainActor
final class FakeServerStore: ServerStore {
    private(set) var servers: [ServerAddress] = []
    private(set) var current: ServerAddress?
    private var clients: [String: FakeServerClient] = [:]
    /// Hosts whose server answers checkServer with this failure.
    var failures: [String: CoreFailure] = [:]

    func parse(_ input: String) -> ServerAddress? {
        var t = input.trimmingCharacters(in: .whitespaces).lowercased()
        if t.hasPrefix("https://") { t.removeFirst(8) }
        if t.hasPrefix("http://") || t.isEmpty || t.contains(" ") || !t.contains(".") { return nil }
        if let slash = t.firstIndex(of: "/") { t = String(t[..<slash]) }
        return ServerAddress(origin: "https://\(t)", host: t, isLiaisonCloud: t.hasSuffix(".liaison.sh"))
    }

    func add(_ address: ServerAddress, name: String?) {
        if !servers.contains(address) { servers.append(address) }
        current = address
    }

    func setCurrent(_ address: ServerAddress) { current = address }

    func client(for address: ServerAddress) -> ServerClient { fake(address) }

    /// Makes the clients (a test with agent turns passes `FakeAgentServerClient.init`).
    var makeClient: (ServerAddress) -> FakeServerClient = { FakeServerClient(address: $0) }

    func fake(_ address: ServerAddress) -> FakeServerClient {
        if let c = clients[address.origin] { return c }
        let c = makeClient(address)
        c.checkResult = failures[address.host]
        clients[address.origin] = c
        return c
    }

    /// A server already saved and signed in (a relaunch).
    @discardableResult
    func signedIn(_ host: String) -> FakeServerClient {
        let address = parse(host)!
        add(address, name: nil)
        let c = fake(address)
        c.hasSession = true
        return c
    }
}

@MainActor
final class FakeCloudSignIn: CloudSignIn {
    var workspaces = [
        CloudWorkspace(slug: "acme", host: "acme.liaison.sh", name: "Acme"),
        CloudWorkspace(slug: "acme-labs", host: "acme-labs.liaison.sh", name: "Acme Labs"),
    ]
    private(set) var challenges: [String] = []
    private(set) var selected: [String] = []

    func requestCode(email: String, codeChallenge: String, locale: String) async throws(CloudSignInError) -> CloudCodeRequest {
        challenges.append(codeChallenge)
        return CloudCodeRequest(requestId: "r1", resendAfterSeconds: 60)
    }

    func verify(requestId: String, email: String, code: String) async throws(CloudSignInError) -> CloudVerified {
        guard code == "123456" else { throw .wrongCode }
        return CloudVerified(workspaces: workspaces, selectToken: "s1")
    }

    func select(requestId: String, selectToken: String, slug: String) async throws(CloudSignInError) -> CloudSelection {
        selected.append(slug)
        return CloudSelection(host: "\(slug).liaison.sh", challengeId: "c1", token: "t1")
    }
}

@MainActor
final class FakeAuthenticator: DeviceAuthenticator {
    var answer = true
    private(set) var asked = 0
    /// The device has a passcode.
    var available = true
    var canAuthenticate: Bool { available }

    func authenticate(reason: String) async -> Bool {
        asked += 1
        return answer
    }
}

/// A server client with agent turns and approvals: a `FakeAgentClient` made per session (the
/// test holds it weakly, so it can see the session's end release it).
@MainActor
final class FakeAgentServerClient: FakeServerClient, AgentClientProvider {
    private var made: FakeAgentClient?
    var configure: (FakeAgentClient) -> Void = { _ in }
    var window: Int64 = 400
    private(set) var released = 0

    var agent: AgentClient { fakeAgent }

    var fakeAgent: FakeAgentClient {
        if let made { return made }
        let fresh = FakeAgentClient(windowMs: window)
        configure(fresh)
        made = fresh
        return fresh
    }

    func releaseAgent() {
        released += 1
        made = nil
    }
}
