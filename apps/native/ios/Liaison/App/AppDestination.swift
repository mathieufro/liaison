// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// The app's five top-level destinations (tab bar on iPhone, sidebar on iPad).
enum AppTab: String, CaseIterable, Hashable, Sendable {
    case home, threads, work, search, you
    /// Approvals: a sidebar item on iPad; on iPhone it opens from Home's decision queue.
    case approvals
}

/// A screen a tab's navigation stack can push: the core's `Destination` as a Swift value.
enum AppDestination: Hashable, Sendable {
    case home
    case threadsList
    case thread(id: String, replyRootId: String?, focusMessageId: String?)
    case sessionsList
    case session(id: String)
    case approvalsList
    case approval(id: String)
    case attentionEntity(app: String, entityType: String, entityId: String, threadId: String?, messageId: String?)
    case work
    case settings
    case search
    case help
    case appView(path: String)
    /// One of an add-on's tab types by name (a frame's `openTab`, T6.3).
    case addOnTab(app: String, type: String, entityId: String, title: String?)
    /// A slot contribution opened from a kernel screen (D30: a pushed screen). [hostKey] names
    /// the extra prop an older host contract passes with the record id (`ticketId`, ...).
    /// `panelProps`: the JSON object of props the host screen gives its slot's panels (an approval card's request).
    case addOnSlot(app: String, component: String, label: String, entityId: String, hostKey: String?, panelProps: String? = nil)
    /// You > Apps: the add-ons and their views (S32).
    case appsIndex
    /// One of You's own settings pages. A path value, not a view the row pushes: on the iPad a
    /// page the menu opened as a view stayed in the detail over the next row chosen (P8-F49).
    case youPage(YouPage)
    /// An app's settings page, or one of its sections (web `/settings/apps/<app>?section=<id>`).
    case appSettings(app: String, section: String?)
    /// Chats' own pushed screens (no core link points at them).
    case newConversation(channel: Bool)
    case archivedThreads
    /// Something the phone does not show yet: says so, with Open in browser on `webPath`.
    case elsewhere(webPath: String)
    /// Sessions' "New session" (D17).
    case newSession
    /// Contacts and companies (P4 T4.5).
    case contactsList
    case contact(id: String)
    case companiesList
    case company(id: String)
    /// "Merge with..." of a contact (pushed; no link points at it).
    case mergeContact(id: String)
    /// "Merge with..." of a company (pushed; no link points at it).
    case mergeCompany(id: String)
    /// Read and sign of the signed-in signer.
    case clientAction(id: String)
    /// An app's entity panel (`/detail/<app>/<entity>/<id>`), dispatched by `DetailDispatch`.
    case detail(app: String, entity: String, entityId: String, orderId: String?)
    /// Tickets (P4 T4.2): the inbox, one ticket, and "New ticket" (pushed; no link points at it).
    case ticketsInbox
    case ticket(id: String)
    case newTicket
    /// Calendar (P4 T4.4): the agenda / grids, one event (`<id>` or `<series>~<occurrence>`),
    /// and its pushed screens (new, edit, accounts; no link points at those).
    case calendar
    case calendarEvent(id: String)
    case calendarNewEvent(start: Double?, allDay: Bool)
    case calendarEditEvent(id: String)
    case calendarSettings
    /// Projects (P4 T4.6): the home, a project, a task, and their pushed screens.
    case projects
    case projectsArchived
    case projectsCapacity
    case project(id: String)
    case task(projectId: String?, taskId: String)
    case newProject
    case newTask(projectId: String, statusId: String?, parentTaskId: String?)
    case editProject(projectId: String)
    case projectStatuses(projectId: String)
    case projectFields(projectId: String)
    case projectTrash(projectId: String)
    case projectTimesheet(projectId: String)
    case projectReconcile(id: String)
    case projectAutomations(projectId: String)
    /// Mail (P4 T4.3): the folders and the list, and one conversation.
    case mail
    case mailConversation(id: String)
    /// Dashboards (P5 T5.4): the index, one dashboard (with a link's range query), one table,
    /// and their pushed screens (New table, version history; no link points at those).
    case dashboards
    case dashboard(id: String, rangeQuery: String?)
    case dashboardTable(id: String)
    case dashboardNewTable
    case dashboardVersions(id: String, canEdit: Bool)
    /// Knowledge (P5 T5.3): the home, a page, a folder, a linked source, Notion import, Add
    /// synced source, and the pushed Trash, Page history and one version (no link points at those).
    case knowledgeHome
    case knowledgeDocument(id: String)
    case knowledgeFolder(id: String)
    case knowledgeSource(id: String)
    case knowledgeImport
    case knowledgeSyncedSourceAdd
    case knowledgeTrash
    case knowledgeHistory(id: String)
    case knowledgeVersion(id: String, versionId: String)
    /// Agents (P5 T5.5): one agent's page (`self`: the person's own; `tab` a sub route), the
    /// directory, and the pushed skill, routine, run, memory and form screens.
    case agent(handle: String, tab: String?)
    case agentsDirectory
    case newAgent
    case agentSkill(agentId: String, key: String)
    case agentSkillForm(agentId: String, skillId: String?)
    case agentRoutine(agentId: String, routineId: String)
    case agentRoutineForm(agentId: String, routineId: String?)
    case agentRun(routineId: String, runId: String, title: String)
    case agentMemoryFile(agentId: String, path: String, agentName: String)
    case agentMemoryForm
    /// Workspace admin (P5 T5.6): the index under You, a section (`/settings/admin/...`,
    /// `/settings/usage`, `/settings/system`) or one of its items, and the pushed forms.
    case adminIndex
    case admin(section: String, itemId: String?)
    case adminInvite
    case adminNewRole
    case adminNewImport
    /// Connections and AI (P5 T5.7): the index under You, a section (`/settings/computers`,
    /// `connected-tools`, `connectors`, `ai-models`, `ai/agent-behavior`) or one of its items (a
    /// computer, a connector app, `mcp:<id>`), and the pushed Add MCP server and Connect forms.
    case connectionsIndex
    case connection(section: String, itemId: String?)
    case mcpAdd(org: Bool)
    /// [org]: the ownership the opening page chose (Connect Gmail vs Connect shared Gmail); nil: the form's default.
    /// Edit credentials: [prefillFrom] is a connected account whose stored settings (never a secret)
    /// fill the form, [prefillEmail] the mailbox's address (the settings read never sends it back).
    case connectAccount(app: String, connection: String, org: Bool? = nil, prefillFrom: String? = nil, prefillEmail: String? = nil)
    /// Mail > Your email accounts (app-settings:mail:accounts): the mailboxes, Sync Now, Disconnect, Connect.
    case mailAccounts
    /// "Manage access" of an organization mailbox (its id, its address for the page).
    case mailboxAccess(mailboxId: String, address: String)
    /// "Mailbox security" of a private personal mailbox: unlock methods, change password, passkeys.
    case mailboxSecurity(accountId: String, address: String)

    /// A tab's own root screen: opening it selects the tab instead of pushing.
    var rootTab: AppTab? {
        switch self {
        case .home: .home
        case .threadsList: .threads
        case .work: .work
        case .search: .search
        case .settings: .you
        default: nil
        }
    }

    /// One agent's page (a link's root lives under Work).
    var isAgent: Bool {
        if case .agent = self { return true }
        return false
    }

    init(_ destination: Destination) {
        switch onEnum(of: destination) {
        case .home: self = .home
        case .threadsList: self = .threadsList
        case .thread(let t): self = .thread(id: t.threadId, replyRootId: t.replyRootId, focusMessageId: t.focusMessageId)
        case .sessionsList: self = .sessionsList
        case .session(let s): self = .session(id: s.sessionId)
        case .approvalsList: self = .approvalsList
        case .approval(let a): self = .approval(id: a.approvalId)
        case .attentionEntity(let e):
            self = .attentionEntity(
                app: e.app, entityType: e.entityType, entityId: e.entityId, threadId: e.threadId, messageId: e.messageId)
        case .work: self = .work
        case .settings: self = .settings
        case .search: self = .search
        case .help: self = .help
        case .appView(let v): self = .appView(path: v.path)
        case .appSettings(let a): self = .appSettings(app: a.app, section: a.section)
        // An invitation (Android opens the server's join page); iOS gets https links once
        // its associated domains land, and shows the page's path like any other view.
        case .join(let j): self = .appView(path: "/register?token=\(j.token)")
        case .ticketsInbox: self = .ticketsInbox
        case .ticket(let t): self = .ticket(id: t.ticketId)
        case .contactsList: self = .contactsList
        case .contact(let c): self = .contact(id: c.contactId)
        case .companiesList: self = .companiesList
        case .company(let c): self = .company(id: c.companyId)
        case .clientAction(let a): self = .clientAction(id: a.actionId)
        case .detail(let d): self = .detail(app: d.app, entity: d.entity, entityId: d.entityId, orderId: d.orderId)
        case .calendar: self = .calendar
        case .calendarEvent(let e): self = .calendarEvent(id: e.eventId)
        case .projectsHome: self = .projects
        case .project(let p): self = .project(id: p.projectId)
        case .task(let t): self = .task(projectId: nil, taskId: t.taskId)
        case .projectsCapacity: self = .projectsCapacity
        case .projectTimesheet(let t): self = .projectTimesheet(projectId: t.projectId)
        case .projectReconcile(let r): self = .projectReconcile(id: r.reconciliationId)
        case .projectAutomations(let a): self = .projectAutomations(projectId: a.projectId)
        case .mail: self = .mail
        case .mailConversation(let m): self = .mailConversation(id: m.conversationId)
        case .dashboards: self = .dashboards
        case .dashboard(let d): self = .dashboard(id: d.dashboardId, rangeQuery: d.rangeQuery)
        case .dashboardTable(let t): self = .dashboardTable(id: t.tableId)
        case .knowledgeHome: self = .knowledgeHome
        case .knowledgeDocument(let d): self = .knowledgeDocument(id: d.documentId)
        case .knowledgeFolder(let f): self = .knowledgeFolder(id: f.folderId)
        case .knowledgeSource(let s): self = .knowledgeSource(id: s.linkId)
        case .knowledgeImport: self = .knowledgeImport
        case .knowledgeSyncedSourceAdd: self = .knowledgeSyncedSourceAdd
        case .agent(let a): self = .agent(handle: a.handle, tab: a.tab)
        case .adminSettings(let a): self = .admin(section: a.section, itemId: a.itemId)
        case .connectionSettings(let c): self = .connection(section: c.section, itemId: c.itemId)
        }
    }

}

/// Where a link or a push takes the app (the core Router's answer).
enum LinkRoute: Equatable, Sendable {
    /// Select `tab` and show `path` on it (root first is the tab itself).
    case open(server: ServerAddress?, tab: AppTab, path: [AppDestination], switchesServer: Bool)
    /// Another server: ask first, with its host (S12).
    case confirmServer(target: ServerAddress, known: Bool, then: OpenTarget?)
    case ignored

    struct OpenTarget: Equatable, Sendable {
        let tab: AppTab
        let path: [AppDestination]
    }
}

/// The core's Router, for Swift.
enum CoreRouting {
    static func route(link: String, current: ServerAddress?, signedIn: [ServerAddress]) -> LinkRoute {
        convert(Router.shared.route(link: link, context: context(current, signedIn)))
    }

    static func routePush(_ payload: [String: String], current: ServerAddress?, signedIn: [ServerAddress]) -> LinkRoute {
        convert(Router.shared.routePush(payload: payload, context: context(current, signedIn)))
    }

    /// Tab and pushed path for a back stack (root first).
    static func place(_ stack: [AppDestination]) -> LinkRoute.OpenTarget {
        guard let root = stack.first else { return .init(tab: .home, path: []) }
        if let tab = root.rootTab { return .init(tab: tab, path: Array(stack.dropFirst())) }
        // A list that is not a tab root (sessions, approvals) lives under Work / Home.
        let tab: AppTab = [.sessionsList, .ticketsInbox, .contactsList, .calendar, .projects, .mail, .dashboards, .knowledgeHome, .agentsDirectory].contains(root) || root.isAgent ? .work : .home
        return .init(tab: tab, path: stack)
    }

    private static func context(_ current: ServerAddress?, _ signedIn: [ServerAddress]) -> RouterContext {
        let origins = Set(signedIn.compactMap { origin($0) })
        return RouterContext(currentServer: current.flatMap(origin), signedInServers: origins, allowEmulatorHost: false)
    }

    private static func origin(_ address: ServerAddress) -> ServerOrigin? {
        ServerOrigin.companion.parse(input: address.origin, allowEmulatorHost: false)
    }

    private static func convert(_ result: RouteResult) -> LinkRoute {
        switch onEnum(of: result) {
        case .ignored: return .ignored
        case .open(let o):
            let target = place(o.backStack.map(AppDestination.init))
            return .open(
                server: o.server.map(LiveServerStore.address), tab: target.tab, path: target.path,
                switchesServer: o.switchesServer)
        case .confirmServerSwitch(let c):
            let then = c.then.map { place($0.backStack.map(AppDestination.init)) }
            return .confirmServer(target: LiveServerStore.address(c.target), known: c.known, then: then)
        }
    }
}

/// You's own settings pages (You > Settings).
enum YouPage: String, Hashable, Sendable {
    case notifications, security, appSettings, servers, about, sidebar, twoFactor
}
