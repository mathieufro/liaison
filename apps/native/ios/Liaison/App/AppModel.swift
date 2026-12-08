// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// What the whole window shows.
enum AppPhase: Equatable, Sendable {
    case launching
    /// Choosing a server and signing in.
    case onboarding
    /// The tabs of the current server.
    case signedIn
    /// 426 from the server: this app is too old for it (S10).
    case clientUpdateRequired(minimum: String?)
    /// The server predates native mode (S11): it needs an update.
    case serverUpdateRequired(host: String)
    /// 403 `org_suspended`: the workspace is suspended or closed for billing (web OrgSuspendedPage).
    case orgSuspended(OrgSuspensionInfo)
    /// Signed in on [address], whose admins must use two-step verification and this one has not
    /// set it up yet (the session's `secondFactorRequired`): its setup comes before the tabs.
    case secondFactorRequired(ServerAddress)
}

/// A list screen's state: the rows shown, where they came from, and the last failure.
struct ListState<Row: Sendable & Equatable>: Equatable {
    var rows: [Row] = []
    var fromCache = false
    var loaded = false
    var loading = false
    var failure: CoreFailure?
}

/// A link that named another server, waiting for the user's confirm (S12).
struct PendingServerSwitch: Equatable, Identifiable {
    var id: String { target.origin }
    let target: ServerAddress
    let known: Bool
    let then: LinkRoute.OpenTarget?
}

/// The app's state and its wiring to the core: one client per saved server, the current
/// server's session, the tabs' navigation stacks, offline state and the realtime socket's
/// lifecycle (open while active, closed after the app has stayed in the background).
@Observable
@MainActor
final class AppModel {
    let servers: ServerStore
    let onboarding: OnboardingModel
    let push: PushCoordinator

    private(set) var phase: AppPhase = .launching
    private(set) var isOffline = false
    /// The device's own network (NWPathMonitor); `isOffline` also covers a server that does not answer.
    private(set) var networkOnline = true

    /// Signed in, the network up, but the server does not answer: its host (web
    /// WorkspaceUnreachable). The offline line names it and offers Retry.
    var unreachableHost: String? {
        guard isOffline, networkOnline, phase == .signedIn else { return nil }
        return current?.host ?? ""
    }
    private(set) var current: ServerAddress?
    private(set) var profile: Profile?
    var selectedTab: AppTab = .home
    /// Each tab's pushed screens (its root is the tab itself).
    var paths: [AppTab: [AppDestination]] = [:]
    var pendingServerSwitch: PendingServerSwitch?
    /// The account was deleted (S15): shown over sign-in until dismissed.
    var deletionNotice: DeletionNotice?
    /// A delete went out without an answer (S15): if this server's session now ends,
    /// it ended because the account is gone, and the notice says so.
    var pendingDeletionCheck: ServerAddress?
    /// The local clean-up after a deletion (push unregister, then the credential), for tests.
    var deletionCleanup: Task<Void, Never>?
    private(set) var attention = ListState<AttentionRow>()
    private(set) var threads = ListState<ThreadRow>()
    /// Home, Search and Sessions of the current server (P3 T3.3).
    private(set) var home: HomeModel?
    private(set) var search: SearchModel?
    private(set) var sessions: SessionsModel?
    /// The apps whose part of Home's feed failed on the last fetch.
    private(set) var attentionFailedApps: [String] = []
    /// The bug report sheet is up.
    var bugReportShown = false
    /// Face ID / passcode for actions that run code on a computer (tests replace it).
    var ownerAuthenticator: DeviceAuthenticator = SystemAuthenticator()
    /// What waits on the user in the current workspace: approvals, access requests, decisions in their Undo window.
    private(set) var desk: AgentDesk?
    /// Knowledge's screens of the current session (P5 T5.3): its notices, open pages and changes.
    private(set) var knowledge: KnowledgeSession?
    /// The agent screens of the current session (P5 T5.5): their notices and realtime changes.
    private(set) var agents: AgentsSession?
    /// The workspace admin screens of the current session (P5 T5.6): their notices.
    private(set) var admin: AdminSession?
    /// The connections and AI screens of the current session (P5 T5.7): notices, provider sign-ins.
    private(set) var connections: ConnectionsSession?
    /// The add-ons of the current session (P6 T6.3): their views, slot cards and the Apps index.
    private(set) var addOns: AddOnsModel?
    /// A calm note about a chat action that did not go through (rolled back).
    var chatToast: ToastMessage?
    private var chatEvents: Task<Void, Never>?
    private var threadsReload: Task<Void, Never>?
    /// How long a burst of socket events waits before the list reloads once.
    var threadsReloadDebounce: Duration = .milliseconds(400)

    /// How long the socket stays open once the app is in the background.
    var backgroundCloseDelay: Duration = .seconds(30)
    private var backgroundClose: Task<Void, Never>?
    /// iOS's background time around the delayed close (nil: none, as in tests and previews).
    var backgroundTasks: BackgroundTasks?
    private var backgroundTask: Int?
    private var pendingLink: String?
    /// A notification tap that came before the tabs (cold start, signed out): routed once
    /// they show, against the servers signed in by then.
    private var pendingPush: [String: String]?
    /// Home's first fresh load on the current server happened (the push offer's moment).
    private var homeSettled = false
    /// The app's calls (nil where calls are not wired: tests, previews, most stub launches).
    var calls: CallsController?
    /// Posts the VoIP token to the signed-in servers (after their alert token registered).
    var registerVoIP: () -> Void = {}

    init(servers: ServerStore, cloud: CloudSignIn, push: PushCoordinator? = nil) {
        self.servers = servers
        self.push = push ?? PushCoordinator(
            system: NoPushSystem(), receipts: NoReceiptCredentials(), defaults: AppModel.scratchDefaults())
        onboarding = OnboardingModel(servers: servers, cloud: cloud)
        onboarding.onSignedIn = { [weak self] address in self?.didSignIn(on: address) }
        onboarding.onGate = { [weak self] failure, address in self?.applyGate(failure, host: address?.host) ?? false }
        onboarding.onCancel = { [weak self] in self?.returnToApp() }
        self.push.signedInClients = { [weak self] in
            guard let self else { return [] }
            return self.signedInServers.map(self.servers.client(for:))
        }
        // The VoIP row pairs with the alert row: it registers right after it (CALI-4).
        self.push.didRegisterAlertTokens = { [weak self] in self?.registerVoIP() }
        for address in servers.servers { watch(servers.client(for: address)) }
    }

    /// Throwaway preferences for a model built without push (tests, previews).
    private static func scratchDefaults() -> UserDefaults {
        let name = "liaison.nopush.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name) ?? .standard
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    /// The current server's client, when there is one.
    var client: ServerClient? { current.map(servers.client(for:)) }

    /// Servers this device holds a session for.
    var signedInServers: [ServerAddress] { servers.servers.filter { servers.client(for: $0).hasSession } }

    // ---- launch, sign-in, sign-out -------------------------------------------------

    func start() {
        guard phase == .launching else { return }
        if let address = servers.current, servers.client(for: address).hasSession {
            push.noteSignedIn()
            enter(address)
        } else {
            onboarding.reset(for: servers.current)
            onboarding.canCancel = false
            phase = .onboarding
        }
        let signedIn = phase == .signedIn
        Task {
            await push.appStarted(signedIn: signedIn)
            // An alert row kept from an earlier launch pairs at once; a new one, after it registers.
            registerVoIP()
        }
        flushPendingPush()
    }

    private func didSignIn(on address: ServerAddress) {
        servers.add(address, name: nil)
        if let gate = servers.client(for: address) as? AccountRecovering {
            Task {
                // The web's gate: nothing else opens until two-step verification is on.
                if await gate.secondFactorRequired() {
                    phase = .secondFactorRequired(address)
                } else {
                    finishSignIn(on: address)
                }
            }
        } else {
            finishSignIn(on: address)
        }
    }

    /// Two-step verification is on (the session was refreshed): the tabs open.
    func secondFactorDone(on address: ServerAddress) async {
        guard case .secondFactorRequired(address) = phase else { return }
        if let gate = servers.client(for: address) as? AccountRecovering, await gate.secondFactorRequired() { return }
        finishSignIn(on: address)
    }

    /// Sign out from the two-step gate: the session ends and that server's sign-in opens again.
    func leaveSecondFactorGate(on address: ServerAddress) async {
        await servers.client(for: address).signOut()
        phase = .onboarding
        onboarding.reset(for: address)
    }

    /// A tapped invitation link (S13a): the join screen of the workspace it names.
    private func join(_ invite: (address: ServerAddress, token: String)) {
        if phase == .signedIn { leaveToSignIn() }
        phase = .onboarding
        onboarding.canCancel = !signedInServers.isEmpty
        Task { await onboarding.beginJoin(invite.address, token: invite.token) }
    }

    private func finishSignIn(on address: ServerAddress) {
        push.noteSignedIn()
        enter(address)
        Task {
            await push.didSignIn()
            registerVoIP()
        }
        if let link = pendingLink {
            pendingLink = nil
            open(link: link)
        }
        flushPendingPush()
    }

    private func flushPendingPush() {
        guard phase == .signedIn, let payload = pendingPush else { return }
        pendingPush = nil
        openPush(payload)
    }

    /// Shows `address`'s tabs: cached rows at once, then the profile and fresh lists.
    func enter(_ address: ServerAddress) {
        // A calendar Undo of the session left never shows (or runs) in the next one.
        CalendarNotices.shared.reset()
        // No private mailbox stays unlocked across a server switch (or a return to the tabs).
        wipeAllMail()
        // Add-on bundles are kept for the server in use only.
        AppHostFiles.keepOnly(address.origin)
        current = address
        servers.setCurrent(address)
        let client = servers.client(for: address)
        watch(client)
        profile = client.cachedProfile()
        attention = ListState()
        threads = ListState()
        if let cached = client.cachedAttention() { attention = ListState(rows: cached.rows, fromCache: true, loaded: true) }
        if let cached = client.cachedThreads() { threads = ListState(rows: cached.rows, fromCache: true, loaded: true) }
        paths = [:]
        selectedTab = .home
        homeSettled = false
        // The workspace left sends what it queued now: its toast and Undo are about to go.
        desk?.flushNow()
        desk?.stop()
        desk = (client as? AgentClientProvider).map { AgentDesk(client: $0.agent) }
        knowledge?.closeAll()
        knowledge = KnowledgeSession(service: client.knowledge) { [weak self] in self?.isOffline ?? false }
        agents = AgentsSession(service: client.agents) { [weak self] in self?.isOffline ?? false }
        admin = AdminSession(service: client.admin) { [weak self] in self?.isOffline ?? false }
        connections?.service.cancelSignIn()
        connections = ConnectionsSession(service: client.connections, browser: Self.browser(for: client.connections)) { [weak self] in self?.isOffline ?? false }
        addOns?.close()
        addOns = AddOnsServices.make(client).map { service in
            let made = AddOnsModel(service: service)
            made.open = { [weak self] in self?.push($0) }
            return made
        }
        push.cancelOffer()
        phase = .signedIn
        listenToChat(client)
        startWorkspace(client)
        Task { await refreshAll() }
        if let calls { Task { await calls.refreshCapability(server: address.origin) } }
    }

    /// Every saved server's session, current or not: when the core ends one by itself
    /// (refresh refused, reuse revoked), its receipt credential goes and the other servers
    /// re-register with `multiServer` updated; the current one returns to sign-in.
    private func watch(_ client: ServerClient) {
        client.onSessionEnded = { [weak self, weak client] in
            guard let self, let client else { return }
            let remaining = self.signedInServers.count
            // The session is gone: a call on that server is left at once (CALI-1).
            self.calls?.sessionEnded(onServer: client.address.origin)
            Task { await self.push.didSignOut(of: client.address, remaining: remaining) }
            // A session that ended by itself cannot send a queued decision: it is forgotten.
            if let provider = client as? AgentClientProvider {
                provider.agent.decisions.clear()
                provider.releaseAgent()
            }
            if self.pendingDeletionCheck == client.address {
                self.pendingDeletionCheck = nil
                self.deletionNotice = DeletionNotice(host: client.address.label, outcome: .accountDeleted)
            }
            client.wipeMail()
            guard self.current == client.address, self.phase == .signedIn else { return }
            self.leaveToSignIn()
            if self.deletionNotice != nil { self.onboarding.email = "" }
        }
    }

    func refreshAll() async {
        guard let client, phase == .signedIn else { return }
        do {
            profile = try await client.loadProfile()
            markOnline()
            client.openRealtime()
        } catch {
            if handle(error) { return }
        }
        await refreshHome()
        await refreshThreads()
    }

    /// The profile again (two-step verification turned on, the Security line follows).
    func refreshProfile() async {
        guard let client, phase == .signedIn, let fresh = try? await client.loadProfile() else { return }
        profile = fresh
    }

    func refreshHome() async {
        guard let client, phase == .signedIn else { return }
        // Home's decision queue reads the same desk as Approvals.
        if let desk { Task { await desk.refresh() } }
        attention.loading = true
        defer { attention.loading = false }
        do {
            let fresh = try await client.fetchAttention()
            attention = ListState(rows: fresh.rows, fromCache: false, loaded: true)
            attentionFailedApps = splitSources(fresh)
            home?.noteUpdated()
            markOnline()
            if !homeSettled {
                homeSettled = true
                push.homeSettled(offline: isOffline)
            }
        } catch {
            attention.failure = error
            attention.loaded = true
            _ = handle(error)
        }
    }

    /// When each attention source was first seen being recomputed (AttentionSources.split).
    private var attentionUpdatingSince: [String: Int64] = [:]
    private var attentionRecheck: Task<Void, Never>?

    /// The feed's failed sources, leaving out those the server is recomputing (a reader back
    /// after a while gets them at once); while any is, the feed is read again shortly so its
    /// items show up, and one still refreshing after the grace counts as failed.
    private func splitSources(_ fresh: Rows<AttentionRow>) -> [String] {
        let errors = fresh.sourceErrors.isEmpty
            ? fresh.failedApps.map { AttentionSourceError(app: $0, message: "") }
            : fresh.sourceErrors
        let split = AttentionSourceSplit.of(errors, since: attentionUpdatingSince)
        attentionUpdatingSince = split.since
        attentionRecheck?.cancel()
        attentionRecheck = nil
        if !split.updating.isEmpty {
            attentionRecheck = Task { [weak self] in
                try? await Task.sleep(for: AttentionSourceSplit.recheck)
                guard !Task.isCancelled else { return }
                await self?.refreshHome()
            }
        }
        return split.failed
    }

    func refreshThreads() async {
        guard let client, phase == .signedIn else { return }
        threads.loading = true
        defer { threads.loading = false }
        do {
            let fresh = try await client.fetchThreads()
            threads = ListState(rows: fresh.rows, fromCache: false, loaded: true)
            markOnline()
        } catch {
            threads.failure = error
            threads.loaded = true
            _ = handle(error)
        }
    }

    /// Mail of the current server (nil outside the tabs).
    var mail: MailHandle? { phase == .signedIn ? client?.mail : nil }

    /// Every saved server's private mailbox: keys zeroed, objects forgotten.
    func wipeAllMail() {
        for address in servers.servers { servers.client(for: address).wipeMail() }
    }

    /// The app lock engaged: the current mailbox locks (its keys are zeroed).
    func lockMail() {
        for address in servers.servers { servers.client(for: address).lockMail() }
    }

    /// You > Sign out: the server revokes the session, the tokens go, and sign-in shows.
    func signOut() async {
        guard let client else { return }
        client.wipeMail()
        // A call on this server is left first, while its leave and last chunk can still go.
        await calls?.endCall(onServer: client.address.origin)
        // Decisions still in their Undo window go while the session still authenticates them.
        await desk?.signOut()
        await client.signOut()
        // The server's add-on bundles and any shown file copy go with the session.
        AppHostFiles.clearServer(client.address.origin)
        // Shared files still waiting for a conversation never reach the next person to sign in.
        SharedInbox.shared.cancel()
        await push.didSignOut(of: client.address, remaining: signedInServers.count)
        leaveToSignIn()
        // The session's agent client goes: its live turns, its decision queue.
        (client as? AgentClientProvider)?.releaseAgent()
    }

    func leaveToSignIn() {
        CalendarNotices.shared.reset()
        wipeAllMail()
        chatEvents?.cancel()
        chatEvents = nil
        stopWorkspace()
        client?.closeRealtime()
        desk?.stop()
        desk = nil
        knowledge?.closeAll()
        knowledge = nil
        agents = nil
        admin = nil
        connections?.service.cancelSignIn()
        connections = nil
        addOns?.close()
        addOns = nil
        push.cancelOffer()
        profile = nil
        attention = ListState()
        threads = ListState()
        paths = [:]
        onboarding.reset(for: current)
        onboarding.canCancel = !signedInServers.isEmpty
        phase = .onboarding
    }

    /// Back from onboarding to the server the app was signed in to.
    private func returnToApp() {
        if let address = current, servers.client(for: address).hasSession {
            enter(address)
        } else if let other = signedInServers.first {
            enter(other)
        }
    }

    /// "This server needs an update", or You > Servers > Add: choose another server. The
    /// current server's socket closes; its session stays, so Cancel returns to it.
    func chooseAnotherServer() {
        // The tabs go: the private mailbox's keys go with them (Cancel unlocks again).
        wipeAllMail()
        client?.closeRealtime()
        push.cancelOffer()
        onboarding.reset(for: nil)
        onboarding.canCancel = !signedInServers.isEmpty
        phase = .onboarding
    }

    // ---- failures ------------------------------------------------------------------

    /// The app-wide answers to a failure; true when it took over the window.
    @discardableResult
    func handle(_ failure: CoreFailure) -> Bool {
        switch failure {
        case .offline:
            isOffline = true
            return false
        case .signedOut:
            if let address = current { AppHostFiles.clearServer(address.origin) }
            leaveToSignIn()
            return true
        default:
            return applyGate(failure, host: current?.host)
        }
    }

    private func applyGate(_ failure: CoreFailure, host: String?) -> Bool {
        switch failure {
        case .clientUpdateRequired(let minimum):
            client?.closeRealtime()
            phase = .clientUpdateRequired(minimum: minimum)
            return true
        case .serverUpdateRequired:
            phase = .serverUpdateRequired(host: host ?? "")
            return true
        case .orgSuspended:
            if case .orgSuspended = phase { return true }
            phase = .orgSuspended(OrgSuspensionInfo())
            let client = client
            Task { [weak self] in
                guard let info = await client?.orgSuspension(), let self, case .orgSuspended = self.phase else { return }
                self.phase = .orgSuspended(info)
            }
            return true
        case .offline:
            isOffline = true
            return false
        default:
            return false
        }
    }

    // ---- network and lifecycle -----------------------------------------------------

    /// The device's network changed (NWPathMonitor).
    func setOnline(_ online: Bool) {
        networkOnline = online
        for address in servers.servers { servers.client(for: address).setOnline(online) }
        if online {
            let wasOffline = isOffline
            isOffline = false
            if wasOffline, phase == .signedIn { Task { await refreshAll() } }
            if wasOffline { knowledge?.onlineAgain() }
        } else {
            isOffline = true
        }
    }

    private func markOnline() { isOffline = false }

    /// Retry on the suspended screen: forget the refusal and open the tabs; a new 403 brings it back.
    func retrySuspended() {
        client?.clearOrgSuspension()
        phase = .signedIn
        Task { await refreshAll() }
    }

    /// The scene became active or went to the background.
    /// `background`: the scene went to the background (`.background`), not merely inactive
    /// (Control Center, a banner, the app switcher's peek, the Face ID prompt).
    func scenePhaseChanged(active: Bool, background: Bool = true) {
        // The private mailbox's client jobs run on this phone only while it is in front.
        if phase == .signedIn { client?.setMailForeground(active) }
        if active {
            backgroundClose?.cancel()
            backgroundClose = nil
            endBackgroundTask()
            if phase == .signedIn { client?.openRealtime() }
            Task { await push.appBecameActive() }
        } else {
            backgroundClose?.cancel()
            endBackgroundTask()
            // A decision waiting out its Undo window is sent now, inside background time.
            // Only the background: inactive (Control Center, a banner, the app switcher's peek,
            // the Face ID prompt) keeps the app on screen and the Undo window running.
            if background { desk?.flushForBackground(backgroundTasks) }
            let delay = backgroundCloseDelay
            // iOS suspends a backgrounded app within seconds: the delayed close runs inside
            // background time, and closes at once when that time runs out.
            backgroundTask = backgroundTasks?.begin { [weak self] in self?.closeBeforeSuspension() }
            backgroundClose = Task { [weak self] in
                try? await Task.sleep(for: delay)
                guard !Task.isCancelled else { return }
                self?.client?.closeRealtime()
                self?.endBackgroundTask()
            }
        }
    }

    /// iOS is about to suspend the app: the socket closes cleanly now.
    private func closeBeforeSuspension() {
        backgroundClose?.cancel()
        backgroundClose = nil
        client?.closeRealtime()
        endBackgroundTask()
    }

    private func endBackgroundTask() {
        guard let id = backgroundTask else { return }
        backgroundTask = nil
        backgroundTasks?.end(id)
    }

    // ---- links and pushes ----------------------------------------------------------

    /// A universal link, a `liaison://` link or a notification's deep link.
    /// The provider sign-in page's browser: the system's authentication session (the debug
    /// builds' stand-in server comes back at once).
    private static func browser(for service: ConnectionsService) -> ConnBrowser {
        #if DEBUG
        if service is StubConnectionsService { return StubConnBrowser() }
        #endif
        return SystemConnBrowser()
    }

    func open(link: String) {
        // A connection's or MCP server's sign-in coming back from the browser (D15): the current
        // session redeems it when it started that flow, else it is dropped. Never routed.
        if ConnectionsSession.isOAuthLink(link) {
            if let connections { Task { await connections.complete(link) } }
            return
        }
        if let invite = servers.invite(link) {
            join(invite)
            return
        }
        let route = CoreRouting.route(link: link, current: current, signedIn: signedInServers)
        apply(route, link: link)
    }

    /// A notification tap (its userInfo as strings). Before the tabs show (a cold start
    /// still deciding, or signed out), it waits for them.
    func openPush(_ payload: [String: String]) {
        guard phase == .signedIn else {
            pendingPush = payload
            return
        }
        apply(CoreRouting.routePush(payload, current: current, signedIn: signedInServers), link: nil)
    }

    private func apply(_ route: LinkRoute, link: String?) {
        switch route {
        case .ignored:
            return
        case .open(let server, let tab, let path, let switches):
            if phase != .signedIn {
                pendingLink = link
                return
            }
            if switches, let server, server != current { enter(server) }
            show(tab: tab, path: path)
        case .confirmServer(let target, let known, let then):
            pendingServerSwitch = PendingServerSwitch(target: target, known: known, then: then)
        }
    }

    /// Chats at its list: shared files wait there for a conversation (signed out: the banner waits for the sign-in).
    func showChats() {
        guard phase == .signedIn else { return }
        show(tab: .threads, path: [])
    }

    private func show(tab: AppTab, path: [AppDestination]) {
        selectedTab = tab
        paths[tab] = path
    }

    /// The confirm screen's Connect: a known server opens; an unknown one goes to sign-in.
    func confirmServerSwitch() {
        guard let pending = pendingServerSwitch else { return }
        pendingServerSwitch = nil
        if pending.known, servers.client(for: pending.target).hasSession {
            enter(pending.target)
            if let then = pending.then { show(tab: then.tab, path: then.path) }
        } else {
            onboarding.canCancel = phase == .signedIn
            phase = .onboarding
            onboarding.beginSelfHosted(pending.target)
        }
    }

    func cancelServerSwitch() { pendingServerSwitch = nil }

    /// The conversation or node session on screen, for the foreground push rule: the
    /// selected tab's top screen, on the current server.
    var conversationOnScreen: PushPresentation.OnScreen? {
        guard phase == .signedIn, let origin = current?.origin else { return nil }
        switch path(for: selectedTab).last {
        case .thread(let id, _, _): return .init(origin: origin, id: id)
        case .session(let id): return .init(origin: origin, id: id)
        default: return nil
        }
    }

    // ---- chats -----------------------------------------------------------------------

    /// The socket's chat events keep the Chats list current (counts, previews, order).
    private func listenToChat(_ client: ServerClient) {
        chatEvents?.cancel()
        let stream = client.chat.events()
        chatEvents = Task { [weak self] in
            for await event in stream {
                guard !Task.isCancelled else { return }
                self?.chatEvent(event)
            }
        }
    }

    private func chatEvent(_ event: ChatEvent) {
        switch event {
        case .messageCreated, .messageDeleted, .threadChanged, .resync:
            scheduleThreadsReload()
        case .readState(let threadId, let unreadCount):
            // Read here or on another device: the row's count is the server's now.
            if let i = threads.rows.firstIndex(where: { $0.id == threadId }) { threads.rows[i].unreadCount = unreadCount }
        case .connection(let connected):
            if connected { scheduleThreadsReload() }
        default:
            break
        }
    }

    private func scheduleThreadsReload() {
        threadsReload?.cancel()
        let delay = threadsReloadDebounce
        threadsReload = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.refreshThreads()
        }
    }

    /// Conversations where the user was mentioned and has not read it (the "@" on a row).
    var mentionedThreadIds: Set<String> {
        Set(attention.rows.filter { $0.kind == "mention" }.compactMap { row in
            row.link.flatMap { link in
                link.hasPrefix("liaison://thread/") ? String(link.dropFirst("liaison://thread/".count).prefix { $0 != "/" && $0 != "?" }) : nil
            }
        })
    }

    /// The signed-in user's id: the session's own (known before the profile loads), else
    /// the profile's.
    var meId: String { client?.chat.userId ?? profile?.id ?? "" }

    /// The model of a conversation screen (or of its replies under `rootId`).
    func makeThreadModel(threadId: String, rootId: String?) -> ThreadModel? {
        guard let client else { return nil }
        let made = ThreadModel(threadId: threadId, rootId: rootId, me: meId, chat: client.chat)
        if rootId == nil, let agent = (client as? AgentClientProvider)?.agent {
            made.agentTurns = AgentTurnsModel(threadId: threadId, client: agent)
        }
        made.onRead = { [weak self] id in self?.noteThreadRead(id) }
        return made
    }

    /// The conversation was read on this device: its count goes at once.
    func noteThreadRead(_ id: String) {
        guard let i = threads.rows.firstIndex(where: { $0.id == id }) else { return }
        threads.rows[i].unreadCount = 0
    }

    /// Swipe "Read".
    func markThreadRead(_ id: String) async {
        guard let client, let i = threads.rows.firstIndex(where: { $0.id == id }) else { return }
        let before = threads.rows[i].unreadCount
        threads.rows[i].unreadCount = 0
        do {
            _ = try await client.chat.markRead(threadId: id, lastMessageId: nil)
        } catch {
            if let j = threads.rows.firstIndex(where: { $0.id == id }) { threads.rows[j].unreadCount = before }
            chatToast = ToastMessage(text: String(localized: "native.chat.actionFailed"), systemImage: "exclamationmark.circle")
        }
    }

    /// Pin, mute or archive a conversation: the row changes at once and rolls back (with a
    /// calm toast) when the server refuses.
    func setThreadState(_ id: String, pinned: Bool? = nil, muted: Bool? = nil, archived: Bool? = nil) async -> Bool {
        guard let client else { return false }
        let before = threads.rows
        if let i = threads.rows.firstIndex(where: { $0.id == id }) {
            if let pinned { threads.rows[i].isPinnedByUser = pinned }
            if let muted { threads.rows[i].isMuted = muted }
            if archived == true { threads.rows.remove(at: i) }
        }
        do {
            try await client.chat.setState(threadId: id, pinned: pinned, muted: muted, archived: archived)
            if archived == false { await refreshThreads() }
            return true
        } catch {
            threads.rows = before
            chatToast = ToastMessage(text: String(localized: "native.chat.actionFailed"), systemImage: "exclamationmark.circle")
            return false
        }
    }

    /// Leaves a conversation: it goes from the list and its screen closes.
    func leaveThread(_ id: String) async -> Bool {
        guard let client, !meId.isEmpty else { return false }
        let me = meId
        do {
            try await client.chat.leave(threadId: id, userId: me)
            threads.rows.removeAll { $0.id == id }
            paths[.threads] = path(for: .threads).filter { if case .thread(id, _, _) = $0 { false } else { true } }
            return true
        } catch {
            chatToast = ToastMessage(text: String(localized: "native.chat.actionFailed"), systemImage: "exclamationmark.circle")
            return false
        }
    }

    /// Opens a conversation on the Threads tab (after creating or finding it).
    func openThread(_ id: String, replacing current: AppDestination? = nil) {
        selectedTab = .threads
        var path = path(for: .threads)
        if let current, let i = path.lastIndex(of: current) { path.remove(at: i) }
        path.append(.thread(id: id, replyRootId: nil, focusMessageId: nil))
        paths[.threads] = path
        scheduleThreadsReload()
    }

    /// Pushes a screen on a tab's stack.
    func push(_ destination: AppDestination, on tab: AppTab) {
        paths[tab] = path(for: tab) + [destination]
    }

    /// Opens [destination] from the screen showing [source] (nil: the tab's own menu), replacing
    /// what that screen opened before: a push on a compact width, the detail beside a list on
    /// a regular one (`ListDetailLayout`).
    func select(_ destination: AppDestination, in source: AppDestination?, on tab: AppTab) {
        paths[tab] = ListDetailLayout.select(destination, in: source, path: path(for: tab))
    }

    /// The binding a tab's NavigationStack drives.
    func path(for tab: AppTab) -> [AppDestination] { paths[tab] ?? [] }

    func setPath(_ path: [AppDestination], for tab: AppTab) { paths[tab] = path }

    // ---- Home, Search, Sessions (P3 T3.3) ------------------------------------------------

    /// The current server's Home, Search and Sessions models; the previous server's go.
    private func startWorkspace(_ client: ServerClient) {
        stopWorkspace()
        let workspace = client.workspace
        let home = HomeModel(
            workspace: workspace, refreshFeed: { [weak self] in await self?.refreshHome() },
            onFailure: { [weak self] in self?.handle($0) })
        home.listen()
        #if DEBUG
        // Screenshots never depend on the machine's clock or time zone: 09:41 UTC.
        if AppEnvironment.isStub {
            var utc = Calendar(identifier: .gregorian)
            utc.timeZone = TimeZone(identifier: "UTC")!
            let fixed = utc.date(bySettingHour: 9, minute: 41, second: 0, of: Date()) ?? Date()
            home.now = { fixed }
            home.timeZone = utc.timeZone
        }
        #endif
        self.home = home
        search = SearchModel(
            workspace: workspace, onFailure: { [weak self] in self?.handle($0) }, chipLabel: SearchLabels.chip)
        let sessions = SessionsModel(workspace: workspace, onFailure: { [weak self] in self?.handle($0) })
        sessions.listen()
        self.sessions = sessions
    }

    private func stopWorkspace() {
        home?.stop()
        sessions?.stop()
        home = nil
        search = nil
        sessions = nil
        attentionFailedApps = []
        attentionUpdatingSince = [:]
        attentionRecheck?.cancel()
        attentionRecheck = nil
        bugReportShown = false
    }

    /// The device owner's Face ID or passcode before an action that runs code on a computer
    /// (start a session, allow a request, approve a plan), whatever the app lock says. A
    /// device without a passcode cannot confirm, so those actions stay on the computer.
    var confirmOwner: (String) async -> Bool {
        #if DEBUG
        if AppEnvironment.isStub { return { _ in true } }
        #endif
        let authenticator = ownerAuthenticator
        return { reason in await authenticator.authenticate(reason: reason) }
    }

    /// A session started from New session opens in its place, Sessions behind it.
    func openStartedSession(_ id: String) {
        var path = self.path(for: .work).filter { $0 != .newSession }
        if !path.contains(.sessionsList) { path = [.sessionsList] }
        paths[.work] = path + [.session(id: id)]
        selectedTab = .work
        Task { await sessions?.refresh() }
    }

    /// One session's screen model.
    func makeSessionModel(id: String) -> SessionModel? {
        guard let client else { return nil }
        return SessionModel(
            id: id, workspace: client.workspace, onFailure: { [weak self] in self?.handle($0) }, confirmOwner: confirmOwner)
    }

    /// The bug report sheet's model, on the current server.
    func makeBugReport() -> BugReportModel? {
        guard let client, let current else { return nil }
        return BugReportModel(workspace: client.workspace, device: DeviceDetails.current(serverHost: current.host))
    }

    /// A composer's dictation and magic wand, on the current server.
    func makeAssist(getText: @escaping () -> String, setText: @escaping (String) -> Void) -> ComposerAssist? {
        guard let client else { return nil }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("dictation-\(UUID().uuidString)", isDirectory: true)
        // The stubs live in a Debug-only file: a Release build must not name them.
        #if DEBUG
        let stub = AppEnvironment.isStub
        let permission: MicrophonePermission = stub ? StubMicrophonePermission() : SystemMicrophonePermission()
        #else
        let permission: MicrophonePermission = SystemMicrophonePermission()
        #endif
        let dictation = DictationController(workspace: client.workspace, permission: permission, workDir: dir) {
            #if DEBUG
            if stub { return StubAudioCapture() }
            #endif
            return SystemAudioCapture()
        }
        return ComposerAssist(workspace: client.workspace, dictation: dictation, getText: getText, setText: setText)
    }

    /// Pushes a screen on the selected tab (a contact's discussion, a timeline line).
    func push(_ destination: AppDestination) { paths[selectedTab, default: []].append(destination) }

    /// Back to the last [destination] on the selected tab's stack (its root when absent).
    func popTo(_ destination: AppDestination) {
        let path = paths[selectedTab, default: []]
        if destination.rootTab == selectedTab {
            paths[selectedTab] = []
        } else if let i = path.lastIndex(of: destination) {
            paths[selectedTab] = Array(path.prefix(through: i))
        } else if destination == .knowledgeHome {
            paths[selectedTab] = Array(path.prefix { $0 != .knowledgeImport })
        }
    }

    /// A timeline line's entity, through the detail dispatcher.
    func openDetail(_ href: ActivityHref) {
        push(.detail(app: href.app, entity: href.entityType, entityId: href.entityId, orderId: nil))
    }
}
