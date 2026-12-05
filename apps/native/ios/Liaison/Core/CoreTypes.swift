// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// The Swift side of the shared core, as the app's screens and its model see it.
///
/// The live implementations (`LiveServerClient`, `LiveServerStore`) wrap the Kotlin
/// core (LiaisonCore); tests and the UI-test build use fakes. Everything that crosses
/// this line is a Swift value, so a screen never holds a Kotlin object.

/// A server origin (`https://host[:port]`), parsed by the core's rules (ServerOrigin.parse).
struct ServerAddress: Hashable, Sendable {
    let origin: String
    let host: String
    /// A Liaison Cloud workspace host (`*.liaison.sh`).
    let isLiaisonCloud: Bool

    /// What screens show: the host, plus its port when not the scheme's default
    /// (`localhost:3901`), so two servers on one host differ (P2W-8; the core's `label`).
    var label: String {
        guard let range = origin.range(of: "://") else { return host }
        return String(origin[range.upperBound...])
    }

    /// The address as the person types it back in: https needs no scheme, plain http
    /// (a server on this machine) keeps it, or Connect would try https (P2W-9).
    var typed: String { origin.hasPrefix("http://") ? origin : label }
}

/// Why a core call failed, from the core's `ApiError` (each keeps its trace id, S31).
enum CoreFailure: Error, Equatable, Sendable {
    /// No answer: offline, DNS, TLS, timeout.
    case offline
    /// 426: this app is below the server's minimum (S10).
    case clientUpdateRequired(minimum: String?)
    /// The server predates the native token channel (S11).
    case serverUpdateRequired
    /// The session on this server ended.
    case signedOut
    /// A 429; `code` names it when the server does (`STEP_UP_CODES_EXHAUSTED`: the day's wrong-code ceiling).
    case rateLimited(retryAfterSeconds: Int?, code: String? = nil)
    /// A 4xx refusal (wrong code, wrong password, bad request).
    case rejected(status: Int, code: String?)
    /// A 5xx answer.
    case server
    /// The server answered something the app cannot read.
    case invalidAnswer
    /// 403 `org_suspended`: the workspace is suspended or closed for billing.
    case orgSuspended
}

/// Where a sign-in step landed (the core's SignInResult).
enum SignInStep: Equatable, Sendable {
    /// Signed in: the tokens are stored.
    case session
    /// Ask for the authenticator code, then `verifyTotp`.
    case totp(challengeToken: String)
    /// Show the workspace and account, then repeat the verify with `confirm`.
    case confirm(workspaceName: String, workspaceSlug: String, accountEmail: String, accountName: String)
}

struct Profile: Equatable, Sendable {
    let id: String
    let name: String
    let email: String
    let orgId: String
    let avatarUrl: String?
    /// Two-factor sign-in is on (Security shows it; turning it on stays on the web).
    var totpEnabled = false
    /// The account may confirm its deletion with its password instead of the emailed code
    /// (the server says so; false when unknown, so no password field is shown).
    var passwordConfirmsDeletion = false
}

/// One attention item on Home.
struct AttentionRow: Identifiable, Equatable, Sendable {
    let id: String
    let summary: String
    let app: String
    let kind: String
    let occurredAt: Date?
    let urgency: Double
    /// The `liaison://attention/<app>/<type>/<id>` link it opens, routed by the core.
    let link: String?
    /// The item's entity, for mark read (`approval_request`, `ticket`, `thread`, ...).
    var entity: String = ""
    var entityId: String = ""
    /// An approval decided from Home (`decide_approval`): its id.
    var approvalId: String?
    /// The run or batch a pending approval belongs to.
    var runGroup: RunGroup?

    var ref: AttentionRef { AttentionRef(app: app, entityType: entity, entityId: entityId) }
}

/// What a list screen shows: rows and whether they came from the device's cache.
struct Rows<Row: Sendable & Equatable>: Equatable, Sendable {
    let rows: [Row]
    let fromCache: Bool
    /// The apps whose part of the answer failed (the rest still renders).
    var failedApps: [String] = []
    /// Each failed source with the server's message (the attention feed: a source being
    /// recomputed is updating, not failed; AttentionSources in the core splits them).
    var sourceErrors: [AttentionSourceError] = []
}

/// One source of the attention feed that answered with an error, and its message.
struct AttentionSourceError: Equatable, Sendable {
    let app: String
    let message: String
}

/// One server's session and calls, on the main actor.
@MainActor
protocol ServerClient: AnyObject {
    var address: ServerAddress { get }
    /// A session is stored for this server.
    var hasSession: Bool { get }
    /// Called when the session ends on its own (refresh refused, reuse revoked).
    var onSessionEnded: (() -> Void)? { get set }
    /// Conversations: threads, messages, reactions, files and their realtime events.
    var chat: ChatClient { get }
    /// Home, Search, Sessions, dictation and bug reports.
    var workspace: WorkspaceClient { get }
    /// Contacts, companies and Read and sign (P4 T4.5).
    var contacts: ContactsClient { get }
    /// Read and sign (P4 T4.5).
    var signing: SigningClient { get }
    /// Tickets: the inbox, a ticket and its actions (P4 T4.2).
    var tickets: TicketsClient { get }
    /// Calendar: the agenda, the grids, an event and its changes (P4 T4.4).
    var calendar: CalendarClient { get }
    /// Projects: the directory, boards, tasks, capacity and time (P4 T4.6).
    var projects: ProjectsClient { get }
    /// Dashboards and tables (P5 T5.4).
    var dashboards: DashboardsService { get }
    /// Knowledge: the tree, pages with autosave, folders, search, import, synced sources (P5 T5.3).
    var knowledge: KnowledgeService { get }
    /// Agents: the directory, an agent's page, skills, routines, memory and settings (P5 T5.5).
    var agents: AgentsService { get }
    /// Workspace admin: people, roles, organization, usage, system, documents (P5 T5.6).
    var admin: AdminService { get }
    /// Connections and AI: computers, connected tools, connectors, AI models, agent behavior (P5 T5.7).
    var connections: ConnectionsService { get }
    /// Mail and the private mailbox of the signed-in person (P4 T4.3), made for the session.
    var mail: MailHandle { get }
    /// Zeroes the private mailbox's keys at once and forgets this session's mail objects
    /// (sign-out, server switch, the session ended, the app leaving the tabs).
    func wipeMail()
    /// Locks the private mailbox if one was opened (the app lock engaged).
    func lockMail()
    /// The app came to or left the foreground: the mailbox's client jobs run only in front.
    func setMailForeground(_ foreground: Bool)

    /// Asks the server whether it is a Liaison this app can use (the public client policy).
    func checkServer() async throws(CoreFailure)
    /// Sends the email code; the answer is uniform. Returns the challenge id.
    func requestCode(email: String) async throws(CoreFailure) -> String
    func verifyCode(challengeId: String, code: String, confirm: Bool) async throws(CoreFailure) -> SignInStep
    func password(email: String, password: String) async throws(CoreFailure) -> SignInStep
    func verifyTotp(challengeToken: String, code: String?, recoveryCode: String?) async throws(CoreFailure) -> SignInStep
    /// Redeems a one-time sign-in token (a Cloud selection or an emailed link).
    func redeemLinkToken(challengeId: String, token: String, codeVerifier: String?) async throws(CoreFailure) -> SignInStep

    func loadProfile() async throws(CoreFailure) -> Profile
    func cachedProfile() -> Profile?
    func cachedAttention() -> Rows<AttentionRow>?
    func fetchAttention() async throws(CoreFailure) -> Rows<AttentionRow>
    func cachedThreads() -> Rows<ThreadRow>?
    func fetchThreads() async throws(CoreFailure) -> Rows<ThreadRow>

    /// Registers this device's APNs token with this server (core PushRegistrar, app
    /// "native"); answers the receipt-only credential the notification extension posts with.
    func registerPush(token: String, multiServer: Bool) async throws(CoreFailure) -> ReceiptStore.Credential

    /// Ends this server's session (server revoke, local tokens cleared whatever it answered),
    /// then stops its pushes to this device with the receipt credential.
    func signOut() async
    /// S18 after the session is gone on this device (sign-out, account deletion): stops
    /// this server's pushes to it with the receipt credential, no session needed; offline
    /// keeps it pending for the retry at launch. Runs BEFORE the app deletes its copy of
    /// the credential.
    func unregisterPushAfterSignOut() async
    /// The realtime socket: open when the app is active, closed after it stays in the background.
    func openRealtime()
    func closeRealtime()
    var isRealtimeOpen: Bool { get }
    func setOnline(_ online: Bool)
    /// The suspension this server answered (403 `org_suspended`), nil while it serves the org.
    func orgSuspension() async -> OrgSuspensionInfo?
    /// Forget the suspension so the next call asks the server again (Retry).
    func clearOrgSuspension()
}

/// A workspace suspended or closed for billing (core `OrgSuspension`, web OrgSuspendedPage):
/// the billing contact the server sent, and for an admin while it is ahead the date until
/// which the data can be exported (on the web).
struct OrgSuspensionInfo: Equatable, Sendable {
    var contact: String?
    var adminUntil: Date?

    /// The export date to show: only for an admin, only while it is ahead.
    static func make(accessUntil: String?, contact: String?, admin: Bool, now: Date = Date()) -> OrgSuspensionInfo {
        let until = accessUntil.flatMap(Self.parse).flatMap { admin && $0 > now ? $0 : nil }
        return OrgSuspensionInfo(contact: contact, adminUntil: until)
    }

    private static func parse(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: iso) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: iso)
    }
}

extension ServerClient {
    func orgSuspension() async -> OrgSuspensionInfo? { nil }
    func clearOrgSuspension() {}
}

/// The servers this device knows, and which one is current (the core's ServerRegistry).
@MainActor
protocol ServerStore: AnyObject {
    func parse(_ input: String) -> ServerAddress?
    var servers: [ServerAddress] { get }
    var current: ServerAddress? { get }
    /// Saves the server and makes it current. Only for a server that answered.
    func add(_ address: ServerAddress, name: String?)
    func setCurrent(_ address: ServerAddress)
    /// The one client of a server: the same object for every call with that origin.
    func client(for address: ServerAddress) -> ServerClient
}

extension ServerStore {
    /// An invitation link (`<server>/register?token=<token>`, the core's InviteLink rule): its
    /// server and its join page, or nil when the text is not one.
    func inviteLink(_ input: String) -> (address: ServerAddress, joinPage: URL)? {
        guard let link = InviteLink.companion.parse(input: input, allowEmulatorHost: false),
              let address = parse(link.server.origin), let page = URL(string: link.joinPage) else { return nil }
        return (address, page)
    }
}

extension CoreFailure {
    /// The HTTP answer this failure stands for (status 0: no answer at all), as the core's
    /// `RequestKeys` reads it to decide whether a write may have run.
    var httpAnswer: (status: Int, code: String?) {
        switch self {
        case .offline: (0, nil)
        case .server: (500, nil)
        // A success body the app could not read: the write ran.
        case .invalidAnswer: (200, nil)
        case .rateLimited(_, let code): (429, code)
        case .rejected(let status, let code): (status, code)
        case .signedOut: (401, nil)
        case .clientUpdateRequired: (426, nil)
        case .serverUpdateRequired: (400, nil)
        case .orgSuspended: (403, "org_suspended")
        }
    }
}
