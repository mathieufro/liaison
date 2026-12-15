// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import SwiftUI

/// The signed-in app: five tabs (a sidebar on iPad), each with its own navigation stack
/// driven by the core Router's destinations.
struct ShellView: View {
    @Bindable var model: AppModel
    let lock: AppLock
    @Environment(\.horizontalSizeClass) private var sizeClass
    /// Work's and You's column choice after the person showed or hid the list (`appsSplit`).
    @State private var splitVisibility: [AppTab: NavigationSplitViewVisibility] = [:]

    var body: some View {
        // The window's shape picks where the tabs go: see `tabs(sidebar:)`.
        GeometryReader { window in
            tabs(sidebar: window.size.width > window.size.height)
        }
    }

    /// iPad in landscape opens on the sidebar beside the content, as the system apps do (the
    /// floating top bar had no room for six tabs and folded them behind a chevron). In portrait
    /// the sidebar could only float over the content, dimmed, on every launch and every opened
    /// link, so the tabs sit in the top bar there and Approvals waits in the sidebar (its
    /// button in the bar) and in Home's decision queue, as on a phone. A compact width keeps
    /// the bottom bar.
    private func tabs(sidebar: Bool) -> some View {
        TabView(selection: $model.selectedTab) {
            Tab("kernel.nav.home", systemImage: "house", value: AppTab.home) {
                listDetail(.home, placeholder: "native.shell.splitHomeTitle", systemImage: "house") { selection in
                    HomeScreen(model: model, selection: selection)
                }
            }
            .accessibilityIdentifier("tab-home")
            Tab("kernel.threads", systemImage: "bubble.left.and.bubble.right", value: AppTab.threads) {
                listDetail(.threads, placeholder: "kernel.chatsList.pickTitle", systemImage: "bubble.left.and.bubble.right") { selection in
                    ChatsScreen(model: model, selection: selection)
                }
            }
            .accessibilityIdentifier("tab-threads")
            Tab("kernel.shellUi.work", systemImage: "tray.full", value: AppTab.work) {
                appsSplit(.work) { WorkScreen(model: model) }
            }
            .accessibilityIdentifier("tab-work")
            Tab("kernel.nav.search", systemImage: "magnifyingglass", value: AppTab.search, role: .search) {
                stack(.search) { SearchScreen(model: model) }
            }
            .accessibilityIdentifier("tab-search")
            Tab("native.shell.you", systemImage: "person.crop.circle", value: AppTab.you) {
                appsSplit(.you) { YouScreen(model: model, lock: lock) }
            }
            .accessibilityIdentifier("tab-you")
            // A sidebar item on iPad; on iPhone Approvals opens from Home's decision queue (a
            // sixth tab would fold the bar into "More").
            if sizeClass == .regular {
                Tab("kernel.approvalsTitle", systemImage: "checkmark.seal", value: AppTab.approvals) {
                    stack(.approvals) {
                        if let desk = model.desk { ApprovalsScreen(desk: desk, workspaceName: model.current?.host) }
                    }
                }
                .badge(model.desk?.waitingCount ?? 0)
                .defaultVisibility(.hidden, for: .tabBar)
                .accessibilityIdentifier("tab-approvals")
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .defaultAdaptableTabBarPlacement(sidebar ? .sidebar : .tabBar)
        .environment(\.addOns, model.addOns)
        .sheet(isPresented: $model.bugReportShown) { BugReportSheet(app: model) }
        .modifier(PayloadEditorSheet(desk: model.desk))
        .accessibilityIdentifier("shell")
    }

    /// Home and Threads on a regular width (iPad): the list beside the item it opened. The
    /// tab's path stays the one the Router writes: its first screen is the detail, the rest
    /// is pushed inside the detail column, so links and pushes land the same on both.
    @ViewBuilder
    private func listDetail<List: View>(
        _ tab: AppTab, placeholder: LocalizedStringKey, systemImage: String,
        @ViewBuilder list: @escaping (Binding<AppDestination?>?) -> List
    ) -> some View {
        if sizeClass == .regular {
            let selection = Binding<AppDestination?>(
                get: { model.path(for: tab).first },
                set: { model.setPath($0.map { [$0] } ?? [], for: tab) })
            let detailPath = Binding<[AppDestination]>(
                get: { Array(model.path(for: tab).dropFirst()) },
                set: { rest in
                    if let first = model.path(for: tab).first { model.setPath([first] + rest, for: tab) }
                })
            NavigationSplitView {
                list(selection)
                    .environment(\.inListColumn, true)
            } detail: {
                NavigationStack(path: detailPath) {
                    Group {
                        if let first = selection.wrappedValue {
                            DestinationScreen(model: model, destination: first)
                        } else {
                            EmptyState(title: placeholder, systemImage: systemImage, id: "split-placeholder-\(tab.rawValue)")
                        }
                    }
                    .navigationDestination(for: AppDestination.self) { destination in
                        DestinationScreen(model: model, destination: destination)
                    }
                }
                // The decision toast sits at the foot of the detail column.
                .decisionChrome(model.desk)
                // Inside the column, as Work and You: on the split view itself the line sat at
                // the window's top, under the iPad's floating tab bar.
                .safeAreaInset(edge: .top, spacing: 0) { offlineBanner }
                .animation(.default, value: model.isOffline)
            }
            .navigationSplitViewStyle(.balanced)
            .accessibilityIdentifier("split-\(tab.rawValue)")
        } else {
            stack(tab) { list(nil) }
        }
    }

    /// Work and You on a regular width (iPad): the tab's menu, with the app list it opened
    /// pushed on it, beside the item that list opened (`ListDetailLayout` reads both columns
    /// from the tab's one path). A compact width (iPhone, Slide Over) keeps the single stack.
    @ViewBuilder
    private func appsSplit<Menu: View>(_ tab: AppTab, @ViewBuilder menu: () -> Menu) -> some View {
        if sizeClass == .regular {
            let columns = ListDetailLayout.columns(of: model.path(for: tab))
            let listPath = Binding<[AppDestination]>(
                get: { ListDetailLayout.columns(of: model.path(for: tab)).list },
                set: { model.setPath(ListDetailLayout.path(afterList: $0, current: model.path(for: tab)), for: tab) })
            let detailPath = Binding<[AppDestination]>(
                get: { ListDetailLayout.columns(of: model.path(for: tab)).detailPath },
                set: { model.setPath(ListDetailLayout.path(afterDetail: $0, current: model.path(for: tab)), for: tab) })
            let visibility = Binding<NavigationSplitViewVisibility>(
                get: { splitVisibility[tab] ?? ListDetailLayout.visibility(of: columns) },
                set: { splitVisibility[tab] = $0 })
            NavigationSplitView(columnVisibility: visibility) {
                NavigationStack(path: listPath) {
                    menu()
                        .navigationDestination(for: AppDestination.self) { destination in
                            // On each pushed list: set on the stack, it did not reach them.
                            DestinationScreen(model: model, destination: destination)
                                .environment(\.inListColumn, true)
                        }
                }
            } detail: {
                NavigationStack(path: detailPath) {
                    Group {
                        if let detail = columns.detail {
                            DestinationScreen(model: model, destination: detail).id(detail)
                        } else {
                            EmptyState(
                                title: "native.shell.splitHomeTitle", systemImage: "sidebar.left",
                                id: "split-placeholder-\(tab.rawValue)")
                        }
                    }
                    .navigationDestination(for: AppDestination.self) { destination in
                        DestinationScreen(model: model, destination: destination)
                    }
                }
                // A new list or item from the path starts a fresh detail stack: a screen the menu
                // opened as a view (App settings, Security) is otherwise left on top of it, and
                // the row just chosen never shows (P8-F49).
                .id(DetailStackKey(list: columns.list, detail: columns.detail))
                .decisionChrome(model.desk)
                // Inside the column: a split view's own inset does not reach its columns.
                .safeAreaInset(edge: .top, spacing: 0) { offlineBanner }
                .animation(.default, value: model.isOffline)
            }
            .navigationSplitViewStyle(.balanced)
            // A new kind of screen (an app's list, or a full-width app) takes its own default.
            .onChange(of: ListDetailLayout.visibility(of: columns)) { splitVisibility[tab] = nil }
            .accessibilityIdentifier("split-\(tab.rawValue)")
        } else {
            stack(tab, root: menu)
        }
    }

    @ViewBuilder
    private var offlineBanner: some View {
        if model.isOffline {
            OfflineBanner()
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
                .transition(.move(edge: .top).combined(with: .opacity))
        }
    }

    private func stack<Root: View>(_ tab: AppTab, @ViewBuilder root: () -> Root) -> some View {
        NavigationStack(path: Binding(get: { model.path(for: tab) }, set: { model.setPath($0, for: tab) })) {
            root()
                .navigationDestination(for: AppDestination.self) { destination in
                    DestinationScreen(model: model, destination: destination)
                }
        }
        .decisionChrome(model.desk)
        .safeAreaInset(edge: .top, spacing: 0) { offlineBanner }
        .animation(.default, value: model.isOffline)
    }
}

/// A pushed screen for a destination. Approval and entity screens arrive with P3-P5;
/// until then such a destination says calmly where it opens.
struct DestinationScreen: View {
    let model: AppModel
    let destination: AppDestination

    var body: some View {
        switch destination {
        case .home: HomeScreen(model: model)
        case .threadsList: ChatsScreen(model: model)
        case .thread(let id, let replyRootId, _):
            ThreadDestination(app: model, threadId: id, replyRootId: replyRootId)
                .id("\(id)|\(replyRootId ?? "")")
                // The conversation replaces the tab bar from the first frame (loading included),
                // so the push and the pop never jump (D34).
                .conversationReplacesTheTabBar()
        case .newConversation(let channel): NewConversationScreen(app: model, isChannel: channel)
        case .archivedThreads: ArchivedThreadsScreen(app: model)
        case .work: WorkScreen(model: model)
        case .search: SearchScreen(model: model)
        case .sessionsList: SessionsScreen(model: model)
        case .session(let id): SessionScreen(app: model, sessionId: id).id(id).conversationReplacesTheTabBar()
        case .newSession: NewSessionScreen(app: model)
        case .elsewhere(let webPath): ElsewhereScreen(model: model, webPath: webPath)
        case .appView(let path):
            // An add-on's view by its link (T6.3); a path no add-on here draws stays on the web,
            // and a path no page answers at all says so (gate:route-not-found).
            AddOnViewHost(app: model, resolve: { $0.resolve(path: path) }) {
                if RouteNotFound.shared.isUnknownHere(path: path, directory: model.addOns?.directory) {
                    RouteNotFoundScreen(model: model)
                } else {
                    ElsewhereScreen(model: model, webPath: path)
                }
            }
            .id(path)
        case .help: HelpScreen(model: model)
        case .addOnTab(let app, let type, let entityId, let title):
            AddOnViewHost(app: model, resolve: { $0.tab(app: app, type: type, entityId: entityId, label: title) }) {
                ElsewhereScreen(model: model, webPath: "/\(app)")
            }
            .id("\(app)/\(type)/\(entityId)")
        case .addOnSlot(let app, let component, let label, let entityId, let hostKey, let panelProps):
            AddOnViewHost(app: model, resolve: { dir in
                guard let addOn = dir.addOn(name: app), addOn.drawable else { return nil }
                let card = AddOnSlotCard(app: addOn, id: component, label: label, labelKey: nil, component: component)
                return dir.slotView(card: card, entityId: entityId, hostProps: hostKey.map { [$0: entityId] } ?? [:], panelProps: panelProps)
            }) { ElsewhereScreen(model: model, webPath: "/\(app)") }
            .id("\(app)/\(component)/\(entityId)")
        case .appsIndex: AppsIndexScreen(app: model)
        case .youPage(let page): YouPageScreen(model: model, page: page)
        case .attentionEntity: ElsewhereScreen(model: model, webPath: "/")
        case .contactsList: ContactsListScreen(app: model)
        case .contact(let id): ContactDetailScreen(app: model, contactId: id).id(id)
        case .companiesList: CompaniesListScreen(app: model)
        case .company(let id): CompanyDetailScreen(app: model, companyId: id).id(id)
        case .mergeContact(let id): MergeContactScreen(app: model, contactId: id)
        case .mergeCompany(let id): MergeCompanyScreen(app: model, companyId: id)
        case .clientAction(let id): ClientActionScreen(app: model, actionId: id).id(id)
        case .detail(let app, let entity, let entityId, let orderId):
            DetailDispatchScreen(model: model, target: DetailTarget(app: app, entity: entity, entityId: entityId, orderId: orderId))
        case .ticketsInbox: TicketsInboxScreen(app: model)
        case .ticket(let id): TicketScreen(app: model, ticketId: id).id(id).conversationReplacesTheTabBar()
        case .newTicket: NewTicketScreen(app: model)
        case .approvalsList:
            if let desk = model.desk { ApprovalsScreen(desk: desk, workspaceName: model.current?.host) }
        case .approval(let id):
            if let desk = model.desk { ApprovalDetailScreen(approvalId: id, desk: desk) }
        case .appSettings(let app, let section):
            // Knowledge's synced sources are drawn from the knowledge REST (D25), not the settings renderer.
            if app == "knowledge" {
                KnowledgeHost(app: model) { KnowledgeSyncedSourcesScreen(app: model, session: $0) }
            } else {
                AppSettingsDestination(model: model, app: app, section: section)
            }
        case .calendar: CalendarScreen(app: model)
        case .calendarEvent(let id): EventDestination(app: model, linkId: id).id(id)
        case .calendarNewEvent(let start, let allDay): EventEditorDestination(app: model, linkId: nil, start: start, allDay: allDay)
        case .calendarEditEvent(let id): EventEditorDestination(app: model, linkId: id).id(id)
        case .calendarSettings: CalendarSettingsDestination(app: model)
        case .projects: ProjectsHomeDestination(app: model)
        case .projectsArchived: ArchivedProjectsScreen(app: model)
        case .projectsCapacity: CapacityScreen(app: model)
        case .project(let id): ProjectDestination(app: model, projectId: id).id(id)
        case .task(let projectId, let taskId):
            TaskDestination(app: model, projectId: projectId, taskId: taskId).id(taskId)
        case .newProject: NewProjectScreen(app: model)
        case .newTask(let projectId, let statusId, let parentTaskId):
            NewTaskScreen(app: model, projectId: projectId, statusId: statusId, parentTaskId: parentTaskId)
        case .editProject(let id): EditProjectScreen(app: model, projectId: id)
        case .projectStatuses(let id): ProjectStatusesScreen(app: model, projectId: id)
        case .projectFields(let id): ProjectFieldsScreen(app: model, projectId: id)
        case .projectTrash(let id): ProjectTrashScreen(app: model, projectId: id)
        case .projectTimesheet(let id): TimesheetScreen(app: model, projectId: id)
        case .projectReconcile(let id): ReconcileScreen(app: model, reconciliationId: id)
        case .projectAutomations(let id): ProjectAutomationsScreen(app: model, projectId: id)
        case .mail: MailScreen(app: model)
        case .mailConversation(let id): MailConversationScreen(app: model, conversationId: id).id(id).conversationReplacesTheTabBar()
        case .dashboards: DashboardsIndexDestination(app: model)
        case .dashboard(let id, let rangeQuery): DashboardDestination(app: model, dashboardId: id, rangeQuery: rangeQuery).id(id)
        case .dashboardTable(let id): TableDestination(app: model, tableId: id).id(id)
        case .dashboardNewTable: NewTableDestination(app: model)
        case .dashboardVersions(let id, let canEdit): VersionsDestination(app: model, dashboardId: id, canEdit: canEdit)
        case .knowledgeHome: KnowledgeHost(app: model) { KnowledgeHomeScreen(app: model, session: $0) }
        case .knowledgeDocument(let id): KnowledgeHost(app: model) { KnowledgeDocumentScreen(app: model, session: $0, docId: id) }.id(id)
        case .knowledgeFolder(let id): KnowledgeHost(app: model) { KnowledgeFolderScreen(app: model, session: $0, folderId: id) }.id(id)
        case .knowledgeSource(let id): KnowledgeHost(app: model) { KnowledgeSourceScreen(session: $0, linkId: id) }.id(id)
        case .knowledgeImport: KnowledgeHost(app: model) { KnowledgeImportScreen(app: model, session: $0) }
        case .knowledgeSyncedSourceAdd: KnowledgeHost(app: model) { KnowledgeAddSourceScreen(session: $0) }
        case .knowledgeTrash: KnowledgeHost(app: model) { KnowledgeTrashScreen(session: $0) }
        case .knowledgeHistory(let id): KnowledgeHost(app: model) { KnowledgeHistoryScreen(app: model, session: $0, docId: id) }.id(id)
        case .knowledgeVersion(let id, let vid):
            KnowledgeHost(app: model) { KnowledgeVersionScreen(app: model, session: $0, docId: id, versionId: vid) }.id("\(id)|\(vid)")
        case .agent(let handle, let tab):
            AgentsHost(app: model) { AgentPageScreen(app: model, session: $0, handle: handle, tab: tab) }.id("\(handle)|\(tab ?? "")")
        case .agentsDirectory: AgentsHost(app: model) { AgentsDirectoryScreen(app: model, session: $0) }
        case .newAgent: AgentsHost(app: model) { NewAgentScreen(app: model, session: $0) }
        case .agentSkill(let agentId, let key): AgentsHost(app: model) { SkillScreen(app: model, session: $0, agentId: agentId, key: key) }.id(key)
        case .agentSkillForm(let agentId, let skillId): AgentsHost(app: model) { SkillFormScreen(session: $0, agentId: agentId, skillId: skillId) }
        case .agentRoutine(let agentId, let routineId):
            AgentsHost(app: model) { RoutineScreen(app: model, session: $0, agentId: agentId.isEmpty ? nil : agentId, routineId: routineId) }.id(routineId)
        case .agentRoutineForm(let agentId, let routineId): AgentsHost(app: model) { RoutineFormScreen(session: $0, agentId: agentId, routineId: routineId) }
        case .agentRun(let routineId, let runId, let title):
            AgentsHost(app: model) { RunScreen(session: $0, routineId: routineId, runId: runId, title: title) }.id(runId)
        case .agentMemoryFile(let agentId, let path, let name):
            AgentsHost(app: model) { MemoryFileScreen(session: $0, agentId: agentId, path: path, agentName: name) }.id(path)
        case .agentMemoryForm: AgentsHost(app: model) { MemoryFormScreen(session: $0) }
        case .adminIndex, .admin, .adminInvite, .adminNewRole, .adminNewImport: AdminDestination(app: model, destination: destination)
        case .connectionsIndex, .connection, .mcpAdd, .connectAccount, .mailAccounts, .mailboxAccess, .mailboxSecurity: ConnectionsDestination(app: model, destination: destination)
        default:
            EmptyState(
                title: "native.shell.destinationTitle", systemImage: "arrow.up.forward.app",
                message: "native.shell.destinationMessage", id: "destination-pending")
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}

/// The calm offer to turn notifications on (S18): on Home, once, after the first sign-in
/// and Home's first fresh load. Its "Turn on" shows the system prompt.
struct PushOfferCard: View {
    let push: PushCoordinator

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("native.push.offerTitle", systemImage: "bell.badge")
                .font(.headline)
                .foregroundStyle(.primary)
            Text("native.push.offerBody")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { actions }
                VStack(alignment: .leading, spacing: 8) { actions }
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("push-offer")
    }

    @ViewBuilder
    private var actions: some View {
        PrimaryButton(title: "native.push.offerAllow", id: "push-offer-allow") { Task { await push.acceptOffer() } }
        SecondaryButton(title: "native.push.offerLater", id: "push-offer-later") { push.dismissOffer() }
    }
}

/// A list that drives the split view's selection on iPad and is a plain list on iPhone
/// (where its links push onto the tab's stack).
struct SelectableList<Content: View>: View {
    let selection: Binding<AppDestination?>?
    @ViewBuilder let content: Content

    var body: some View {
        if let selection {
            List(selection: selection) { content }
        } else {
            List { content }
        }
    }
}

/// The detail column's identity on a regular width: its list and its root item.
private struct DetailStackKey: Hashable {
    let list: [AppDestination]
    let detail: AppDestination?
}
