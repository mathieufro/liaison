// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The signed-in app: five tabs (a sidebar on iPad), each with its own navigation stack
/// driven by the core Router's destinations.
struct ShellView: View {
    @Bindable var model: AppModel
    let lock: AppLock
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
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
                stack(.work) { WorkScreen() }
            }
            .accessibilityIdentifier("tab-work")
            Tab("kernel.nav.search", systemImage: "magnifyingglass", value: AppTab.search, role: .search) {
                stack(.search) { SearchScreen() }
            }
            .accessibilityIdentifier("tab-search")
            Tab("native.shell.you", systemImage: "person.crop.circle", value: AppTab.you) {
                stack(.you) { YouScreen(model: model, lock: lock) }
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
                .accessibilityIdentifier("tab-approvals")
            }
        }
        .tabViewStyle(.sidebarAdaptable)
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
            }
            .navigationSplitViewStyle(.balanced)
            .safeAreaInset(edge: .top, spacing: 0) { offlineBanner }
            .animation(.default, value: model.isOffline)
            .accessibilityIdentifier("split-\(tab.rawValue)")
        } else {
            stack(tab) { list(nil) }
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
        case .newConversation(let channel): NewConversationScreen(app: model, isChannel: channel)
        case .archivedThreads: ArchivedThreadsScreen(app: model)
        case .work: WorkScreen()
        case .search: SearchScreen()
        case .contactsList: ContactsListScreen(app: model)
        case .contact(let id): ContactDetailScreen(app: model, contactId: id).id(id)
        case .companiesList: CompaniesListScreen(app: model)
        case .company(let id): CompanyDetailScreen(app: model, companyId: id).id(id)
        case .mergeContact(let id): MergeContactScreen(app: model, contactId: id)
        case .clientAction(let id): ClientActionScreen(app: model, actionId: id).id(id)
        case .detail(let app, let entity, let entityId, _):
            DetailDispatchScreen(model: model, target: DetailTarget(app: app, entity: entity, entityId: entityId))
        case .approvalsList:
            if let desk = model.desk { ApprovalsScreen(desk: desk, workspaceName: model.current?.host) }
        case .approval(let id):
            if let desk = model.desk { ApprovalDetailScreen(approvalId: id, desk: desk) }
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

/// Home: what needs the user's attention, most urgent first (order, never colour).
struct HomeScreen: View {
    let model: AppModel
    /// The split view's selection on iPad; nil on iPhone.
    var selection: Binding<AppDestination?>?

    var body: some View {
        let state = model.attention
        SelectableList(selection: selection) {
            if model.push.offerVisible {
                Section { PushOfferCard(push: model.push) }
            }
            if let desk = model.desk {
                HomeDecisionQueue(desk: desk) {
                    model.setPath(model.path(for: .home) + [.approvalsList], for: .home)
                }
            }
            // Approval rows are decided in the queue above, not listed twice (only while it holds them).
            ForEach(Self.visibleRows(state.rows, desk: model.desk)) { row in
                Button {
                    if let link = row.link { model.open(link: link) }
                } label: {
                    ListRow(
                        id: "attention-\(row.id)", title: row.summary,
                        subtitle: row.occurredAt.map { $0.formatted(.relative(presentation: .named)) }
                    ) {
                        Image(systemName: Self.symbol(for: row))
                            .font(.title3)
                            .foregroundStyle(LiaisonColor.accent)
                            .frame(width: 32)
                    }
                }
                .buttonStyle(.plain)
            }
        }
        .listStyle(.insetGrouped)
        .overlay { placeholder(state) }
        .refreshable { await model.refreshHome() }
        .navigationTitle("kernel.nav.home")
        .accessibilityIdentifier("home-list")
    }

    @ViewBuilder
    private func placeholder(_ state: ListState<AttentionRow>) -> some View {
        switch Self.placeholder(state, desk: model.desk) {
        case .none: EmptyView()
        case .loading: ProgressView().accessibilityIdentifier("home-loading")
        case .error:
            ErrorState(title: "native.shell.loadFailed", id: "home-error") { Task { await model.refreshHome() } }
        case .allClear:
            EmptyState(title: "kernel.allClear", systemImage: "checkmark.circle", message: "native.shell.homeEmpty", id: "home-empty")
        }
    }

    /// The attention rows Home lists: approval rows leave the list only while the decision
    /// queue above holds the approvals (loaded, and its last load did not fail).
    static func visibleRows(_ rows: [AttentionRow], desk: AgentDesk?) -> [AttentionRow] {
        guard let desk, desk.loadedOnce, desk.failure == nil else { return rows }
        return rows.filter { $0.kind != "approval_request" }
    }

    enum Placeholder: Equatable { case none, loading, error, allClear }

    /// What Home shows when it lists nothing: never "All clear" while the approvals could not
    /// be read, or while the rows it filtered are still waiting.
    static func placeholder(_ state: ListState<AttentionRow>, desk: AgentDesk?) -> Placeholder {
        guard visibleRows(state.rows, desk: desk).isEmpty, (desk?.waitingCount ?? 0) == 0 else { return .none }
        // The queue says the approvals could not be loaded, with Retry.
        if desk?.failure != nil { return .none }
        if !state.loaded { return .loading }
        if let failure = state.failure, failure != .offline { return .error }
        return .allClear
    }

    static func symbol(for row: AttentionRow) -> String {
        switch row.kind {
        case "approval_request": "checkmark.seal"
        case "mention": "at"
        default: row.app == "kernel" ? "bell" : "square.stack"
        }
    }
}

/// Work: the in-tree apps that are native so far (contacts); tickets, mail, projects and
/// calendar join as their screens land.
struct WorkScreen: View {
    var body: some View {
        List {
            Section {
                NavigationLink(value: AppDestination.contactsList) {
                    Label("contacts.contacts", systemImage: "person.2")
                }
                .accessibilityIdentifier("work-contacts")
            } footer: {
                Text("native.shell.workMessage")
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("kernel.shellUi.work")
        .accessibilityIdentifier("work-list")
    }
}

/// Search arrives in P3.
struct SearchScreen: View {
    var body: some View {
        EmptyState(title: "native.shell.searchTitle", systemImage: "magnifyingglass", message: "native.shell.searchMessage", id: "search-coming")
            .navigationTitle("kernel.nav.search")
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
