// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation

/// A stand-in core for UI tests, previews and screenshots (Debug builds only, opted into
/// with the `-LiaisonStub` launch argument). Its server `stub.liaison.test` answers every
/// sign-in: email code `123456`, any password but `wrong`, TOTP for `totp@` emails with
/// code `654321`. Liaison Cloud answers code `123456` with two workspaces.
@MainActor
final class StubServerStore: ServerStore {
    private(set) var servers: [ServerAddress] = []
    private(set) var current: ServerAddress?
    private var clients: [String: StubServerClient] = [:]
    var signedInAtLaunch = false

    /// `-LiaisonStubCloud`: the stand-in server on a Liaison Cloud host, so its universal links route.
    static var stubHost: String {
        ProcessInfo.processInfo.arguments.contains("-LiaisonStubCloud") ? "acme.liaison.sh" : "stub.liaison.test"
    }

    /// Every call answers "no network"; the cached rows still show (screenshots of S17).
    let offline: Bool

    init(signedIn: Bool, offline: Bool = false) {
        self.offline = offline
        if signedIn {
            let address = ServerAddress(origin: "https://\(Self.stubHost)", host: Self.stubHost, isLiaisonCloud: Self.stubHost.hasSuffix(".liaison.sh"))
            servers = [address]
            current = address
            let client = StubServerClient(address: address)
            client.offline = offline
            client.hasSession = true
            clients[address.origin] = client
        }
    }

    func parse(_ input: String) -> ServerAddress? {
        var t = input.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !t.isEmpty, !t.contains(" ") else { return nil }
        if let r = t.range(of: "://") {
            guard t.hasPrefix("https://") else { return nil }
            t = String(t[r.upperBound...])
        }
        if let slash = t.firstIndex(of: "/") { t = String(t[..<slash]) }
        guard t.contains("."), t.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "." || $0 == "-" || $0 == ":" }) else { return nil }
        return ServerAddress(origin: "https://\(t)", host: t, isLiaisonCloud: t == "liaison.sh" || t.hasSuffix(".liaison.sh"))
    }

    func add(_ address: ServerAddress, name: String?) {
        if !servers.contains(address) { servers.append(address) }
        current = address
    }

    func setCurrent(_ address: ServerAddress) { current = address }

    func client(for address: ServerAddress) -> ServerClient {
        if let existing = clients[address.origin] { return existing }
        let made = StubServerClient(address: address)
        made.offline = offline
        clients[address.origin] = made
        return made
    }
}

@MainActor
final class StubServerClient: ServerClient, AgentClientProvider {
    let address: ServerAddress
    var hasSession = false
    var onSessionEnded: (() -> Void)?
    private(set) var isRealtimeOpen = false
    var offline = false {
        didSet {
            stubChat.offline = offline
            stubWorkspace.offline = offline
            stubContacts.offline = offline
            stubTickets.offline = offline
            stubCalendar.offline = offline
            stubProjects.offline = offline
            stubMail.offline = offline
            stubDashboards.offline = offline
        }
    }
    private let stubChat = StubChatClient()
    var chat: ChatClient { stubChat }
    private let stubWorkspace = StubWorkspaceClient()
    var workspace: WorkspaceClient { stubWorkspace }
    let stubContacts = StubContactsClient()
    var contacts: ContactsClient { stubContacts }
    let stubSigning = StubSigningClient()
    var signing: SigningClient { stubSigning }
    let stubTickets = StubTicketsClient()
    var tickets: TicketsClient { stubTickets }
    /// The calendar (StubCalendar.swift): `-LiaisonStubCalendarEmpty` / `-LiaisonStubCalendarConnect` /
    /// `-LiaisonStubCalendarToday` (an all-day event today, on Home's Today whatever the hour).
    let stubCalendar: StubCalendarClient = {
        let made = StubCalendarClient()
        let args = ProcessInfo.processInfo.arguments
        made.empty = args.contains("-LiaisonStubCalendarEmpty")
        made.noAccount = args.contains("-LiaisonStubCalendarConnect")
        if args.contains("-LiaisonStubCalendarToday") { made.addAllDayToday() }
        return made
    }()
    var calendar: CalendarClient { stubCalendar }
    /// Projects (StubProjects.swift): `-LiaisonStubProjectsEmpty` for an empty directory.
    let stubProjects: StubProjectsClient = {
        let made = StubProjectsClient()
        made.empty = ProcessInfo.processInfo.arguments.contains("-LiaisonStubProjectsEmpty")
        return made
    }()
    var projects: ProjectsClient { stubProjects }
    /// Dashboards (StubDashboards.swift): `-LiaisonStubDashboardsEmpty`, `-LiaisonStubDashboardsFail`,
    /// `-LiaisonStubTableViewOnly`.
    let stubDashboards: StubDashboardsService = {
        let made = StubDashboardsService()
        let args = ProcessInfo.processInfo.arguments
        made.empty = args.contains("-LiaisonStubDashboardsEmpty")
        made.failIndex = args.contains("-LiaisonStubDashboardsFail")
        if args.contains("-LiaisonStubTableViewOnly") { made.role = "viewer" }
        return made
    }()
    var dashboards: DashboardsService { stubDashboards }
    /// Knowledge (StubKnowledge.swift): `-LiaisonStubKnowledge*` flags shape it.
    private(set) lazy var stubKnowledge = StubKnowledgeService()
    var knowledge: KnowledgeService { stubKnowledge }
    /// Agents (StubAgents.swift): `-LiaisonStubAgents*` flags shape it.
    private(set) lazy var stubAgents = StubAgentsService()
    var agents: AgentsService { stubAgents }
    /// Workspace admin (StubAdmin.swift): `-LiaisonStubAdminMember` signs in a member without admin scopes.
    private(set) lazy var stubAdmin = StubAdminService()
    var admin: AdminService { stubAdmin }
    /// Connections and AI (StubConnections.swift): `-LiaisonStubAdminMember` signs in a member.
    private(set) lazy var stubConnections = StubConnectionsService()
    var connections: ConnectionsService { stubConnections }
    /// You's in-place settings (You/StubYouSettings.swift).
    private(set) lazy var stubYou = StubYouSettings()
    /// Mail (StubMail.swift).
    let stubMail = StubMailService()
    private(set) lazy var mail = MailHandle(service: stubMail, mailbox: MailboxModel(backend: stubMail.mailbox))
    func wipeMail() { mail.mailbox.wipe() }
    func lockMail() { mail.mailbox.lockForAppLock() }
    func setMailForeground(_ foreground: Bool) { mail.mailbox.backend.setForeground(foreground) }

    init(address: ServerAddress) { self.address = address }

    /// Agent turns and approvals (StubAgent.swift), one per signed-in session.
    private var stubAgent: StubAgentClient?
    var agent: AgentClient {
        if let stubAgent { return stubAgent }
        let made = StubAgentClient()
        stubAgent = made
        return made
    }

    func releaseAgent() {
        stubAgent?.close()
        stubAgent = nil
    }

    private var answers: Bool { address.host == StubServerStore.stubHost || address.isLiaisonCloud }

    func checkServer() async throws(CoreFailure) {
        try? await Task.sleep(for: .milliseconds(150))
        if !answers { throw .offline }
    }

    func requestCode(email: String) async throws(CoreFailure) -> String { "stub-challenge" }

    func verifyCode(challengeId: String, code: String, confirm: Bool) async throws(CoreFailure) -> SignInStep {
        guard code == "123456" else { throw .rejected(status: 400, code: "INVALID_CODE") }
        hasSession = true
        return .session
    }

    private var lastEmail = ""

    func password(email: String, password: String) async throws(CoreFailure) -> SignInStep {
        guard password != "wrong", !password.isEmpty else { throw .rejected(status: 401, code: "INVALID_CREDENTIALS") }
        lastEmail = email
        if email.hasPrefix("totp@") { return .totp(challengeToken: "stub-totp") }
        hasSession = true
        return .session
    }

    func verifyTotp(challengeToken: String, code: String?, recoveryCode: String?) async throws(CoreFailure) -> SignInStep {
        guard code == "654321" || recoveryCode != nil else { throw .rejected(status: 400, code: "INVALID_CODE") }
        hasSession = true
        return .session
    }

    func redeemLinkToken(challengeId: String, token: String, codeVerifier: String?) async throws(CoreFailure) -> SignInStep {
        hasSession = true
        return .session
    }

    func loadProfile() async throws(CoreFailure) -> Profile {
        if offline { throw .offline }
        return StubFixtures.profile
    }

    func cachedProfile() -> Profile? { hasSession ? StubFixtures.profile : nil }
    func cachedAttention() -> Rows<AttentionRow>? { offline ? Rows(rows: StubFixtures.attention, fromCache: true) : nil }

    func fetchAttention() async throws(CoreFailure) -> Rows<AttentionRow> {
        if offline { throw .offline }
        return Rows(rows: stubWorkspace.unread(StubFixtures.attention), fromCache: false)
    }

    func cachedThreads() -> Rows<ThreadRow>? { offline ? Rows(rows: stubChat.threadRows(), fromCache: true) : nil }

    func fetchThreads() async throws(CoreFailure) -> Rows<ThreadRow> {
        if offline { throw .offline }
        return Rows(rows: stubChat.threadRows(), fromCache: false)
    }

    func registerPush(token: String, multiServer: Bool) async throws(CoreFailure) -> ReceiptStore.Credential {
        ReceiptStore.Credential(credential: "lnr_stub", deviceId: "stub-device")
    }

    func signOut() async { hasSession = false }
    func unregisterPushAfterSignOut() async {}
    func openRealtime() { isRealtimeOpen = hasSession }
    func closeRealtime() { isRealtimeOpen = false }
    func setOnline(_ online: Bool) {}
}

@MainActor
final class StubCloudSignIn: CloudSignIn {
    func requestCode(email: String, codeChallenge: String, locale: String) async throws(CloudSignInError) -> CloudCodeRequest {
        CloudCodeRequest(requestId: "stub-request", resendAfterSeconds: 60)
    }

    func verify(requestId: String, email: String, code: String) async throws(CloudSignInError) -> CloudVerified {
        guard code == "123456" else { throw .wrongCode }
        return CloudVerified(workspaces: StubFixtures.workspaces, selectToken: "stub-select")
    }

    func select(requestId: String, selectToken: String, slug: String) async throws(CloudSignInError) -> CloudSelection {
        CloudSelection(host: "\(slug).liaison.sh", challengeId: "stub-challenge", token: "stub-token")
    }
}

/// The stub's content: the Resonant Audio Labs sample world (seed fixtures, fiction).
enum StubFixtures {
    static let profile = Profile(
        id: "u1", name: "Elodie Vasseur", email: "elodie@resonantaudiolabs.example", orgId: "o1", avatarUrl: nil,
        passwordConfirmsDeletion: true)

    static let workspaces = [
        CloudWorkspace(slug: "resonant", host: "resonant.liaison.sh", name: "Resonant Audio Labs"),
        CloudWorkspace(slug: "resonant-lab", host: "resonant-lab.liaison.sh", name: "Resonant Lab"),
    ]

    private static func ago(_ minutes: Double) -> Date { Date().addingTimeInterval(-minutes * 60) }

    static let attention = [
        AttentionRow(id: "a1", summary: "Amina's agent asks to send the quote to Atelier Nord", app: "kernel", kind: "approval_pending", occurredAt: ago(4), urgency: 90, link: "liaison://attention/kernel/approval_request/ap1", entity: "approval_request", entityId: "ap1", approvalId: "ap1"),
        AttentionRow(id: "a5", summary: "Ticket 1077: a dealer's order arrived damaged", app: "tickets", kind: "sla_breach", occurredAt: ago(15), urgency: 80, link: "liaison://attention/tickets/ticket/1077", entity: "ticket", entityId: "1077"),
        AttentionRow(id: "a2", summary: "Lucas mentioned you in Studio monitors restock", app: "kernel", kind: "mention", occurredAt: ago(26), urgency: 60, link: "liaison://thread/t2", entity: "thread", entityId: "t2"),
        AttentionRow(id: "a3", summary: "Ticket 1042: firmware update stuck at 80 %", app: "tickets", kind: "assigned", occurredAt: ago(95), urgency: 50, link: "liaison://attention/tickets/ticket/1042", entity: "ticket", entityId: "1042"),
        AttentionRow(id: "a4", summary: "Margot shared the Q4 launch checklist", app: "projects", kind: "shared", occurredAt: ago(240), urgency: 30, link: "liaison://attention/projects/task/77", entity: "task", entityId: "77"),
        AttentionRow(id: "a6", summary: "Morning brief routine finished", app: "kernel", kind: "routine_notification", occurredAt: ago(180), urgency: 20, link: "liaison://thread/t1", entity: "routine_run", entityId: "rr1"),
    ]
}

/// A system that has not asked yet (UI tests and screenshots of the notifications offer).
final class StubPushSystem: PushSystem {
    private var asked = false
    func authorization() async -> PushAuthorization { asked ? .authorized : .notDetermined }
    func requestAuthorization() async -> Bool {
        asked = true
        return true
    }
    func registerForRemoteNotifications() {}
    func setBadge(_ count: Int) {}
    func removeDeliveredNotifications(origin: String?) async {}
}

#endif
