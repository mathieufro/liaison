// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import sh.liaison.mobile.help.helpGraph
import sh.liaison.mobile.agents.agentsGraph
import sh.liaison.core.auth.grants
import sh.liaison.mobile.knowledge.knowledgeGraph
import sh.liaison.mobile.projects.projectsGraph
import sh.liaison.mobile.dashboards.dashboardsGraph
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.ui.unit.dp
import androidx.compose.ui.Alignment
import sh.liaison.mobile.agent.DecisionToasts
import sh.liaison.mobile.calendar.calendarGraph
import sh.liaison.mobile.mail.mailGraph
import sh.liaison.mobile.agent.LocalAgentDesk
import sh.liaison.mobile.tickets.ticketsGraph
import sh.liaison.mobile.agent.LocalEditApproval
import sh.liaison.mobile.agent.agentGraph
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfo
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffold
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffoldDefaults
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteType
import androidx.compose.runtime.rememberUpdatedState
import sh.liaison.mobile.threads.rememberThreadsDeps
import sh.liaison.mobile.threads.threadsGraph
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavController
import androidx.navigation.NavDestination
import androidx.navigation.NavDestination.Companion.hasRoute
import sh.liaison.mobile.apphost.addOnsGraph
import sh.liaison.mobile.contacts.contactsGraph
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import sh.liaison.core.routing.Destination
import sh.liaison.mobile.assist.AndroidAudioCapture
import sh.liaison.mobile.assist.DictationController
import sh.liaison.mobile.assist.Proofreader
import sh.liaison.mobile.bugreport.RecentLogs
import sh.liaison.mobile.bugreport.BugReportModel
import sh.liaison.mobile.bugreport.BugReportScreen
import sh.liaison.mobile.bugreport.DeviceDetails
import sh.liaison.mobile.home.HomeActions
import sh.liaison.mobile.home.HomeFeedScreen
import sh.liaison.mobile.search.SearchActions
import sh.liaison.mobile.search.SearchScreen
import sh.liaison.mobile.assist.ComposerAssist
import sh.liaison.mobile.sessions.NewSessionActions
import sh.liaison.mobile.sessions.NewSessionModel
import sh.liaison.mobile.sessions.NewSessionScreen
import sh.liaison.mobile.sessions.SessionActions
import sh.liaison.mobile.sessions.SessionScreen
import sh.liaison.mobile.sessions.SessionsScreen
import sh.liaison.mobile.sessions.WorkScreen
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.you.YouScreen
import sh.liaison.mobile.you.YouSectionScreen
import sh.liaison.mobile.you.YouState
import sh.liaison.mobile.admin.adminGraph
import sh.liaison.mobile.appsettings.AppSettingsHost
import sh.liaison.mobile.connections.connectionsGraph
import sh.liaison.mobile.appsettings.AppSettingsIndexScreen

/** Selects [tab]: its own back stack is kept and restored, Home stays at the bottom. */
fun NavController.selectTab(tab: AppTab) {
    navigate(tab.root) {
        popUpTo(HomeRoute) { saveState = true }
        launchSingleTop = true
        restoreState = true
    }
}

/** Opens a link's or push's [plan]: back to Home, then its routes in order (S18 back stack). */
fun NavController.applyPlan(plan: NavPlan) {
    popBackStack(HomeRoute, inclusive = false)
    plan.routes.forEach { navigate(it) }
}

/** The thread or session the entry on screen shows, else null. */
fun conversationOf(entry: NavBackStackEntry?): String? {
    val d = entry?.destination ?: return null
    return when {
        d.hasRoute(ThreadRoute::class) -> entry.toRoute<ThreadRoute>().threadId
        d.hasRoute(SessionRoute::class) -> entry.toRoute<SessionRoute>().sessionId
        d.hasRoute(RepliesRoute::class) -> entry.toRoute<RepliesRoute>().threadId
        d.hasRoute(ElsewhereRoute::class) -> entry.toRoute<ElsewhereRoute>().takeIf { it.kind == "session" }?.id
        else -> null
    }
}

/**
 * The tab the entry on screen belongs to. A screen any tab can push (an add-on view or slot,
 * a detail target, a client action) belongs to the tab it was opened from: the nearest entry
 * below it in [stack] (the back stack, bottom first) that has a tab of its own.
 */
fun tabOf(entry: NavBackStackEntry?, stack: List<NavBackStackEntry> = emptyList()): AppTab {
    if (entry == null) return AppTab.HOME
    ownTab(entry)?.let { return it }
    val below = stack.takeWhile { it !== entry }.ifEmpty { stack.dropLast(1) }
    return below.asReversed().firstNotNullOfOrNull(::ownTab) ?: AppTab.HOME
}

private fun ownTab(entry: NavBackStackEntry): AppTab? {
    val d = entry.destination
    return when {
        d.hasRoute(sh.liaison.mobile.apphost.AddOnViewRoute::class) || d.hasRoute(sh.liaison.mobile.apphost.AddOnSlotRoute::class) ||
            d.hasRoute(sh.liaison.mobile.contacts.DetailTargetRoute::class) || d.hasRoute(sh.liaison.mobile.contacts.SignRoute::class) -> null
        d.hasRoute(ThreadsRoute::class) || d.hasRoute(ThreadRoute::class) || d.hasRoute(RepliesRoute::class) ||
            d.hasRoute(NewConversationRoute::class) || d.hasRoute(ArchivedThreadsRoute::class) ||
            d.hasRoute(CallDocumentRoute::class) || d.hasRoute(CallRoute::class) -> AppTab.THREADS
        d.hasRoute(WorkRoute::class) || d.hasRoute(SessionsRoute::class) || d.hasRoute(NewSessionRoute::class) || d.hasRoute(SessionRoute::class) ||
            d.hasRoute(TicketsRoute::class) || d.hasRoute(TicketRoute::class) || d.hasRoute(NewTicketRoute::class) ||
            d.hasRoute(CalendarRoute::class) || d.hasRoute(CalendarEventRoute::class) || d.hasRoute(CalendarEditRoute::class) || d.hasRoute(CalendarsRoute::class) ||
            d.hasRoute(sh.liaison.mobile.mail.MailRoute::class) || d.hasRoute(sh.liaison.mobile.mail.MailConversationRoute::class) ||
            d.hasRoute(sh.liaison.mobile.mail.MailComposeRoute::class) ||
            d.hasRoute(sh.liaison.mobile.contacts.ContactsRoute::class) || d.hasRoute(sh.liaison.mobile.contacts.ContactRoute::class) ||
            d.hasRoute(sh.liaison.mobile.contacts.EditContactRoute::class) || d.hasRoute(sh.liaison.mobile.contacts.MergeContactRoute::class) ||
            d.hasRoute(sh.liaison.mobile.contacts.CompaniesRoute::class) || d.hasRoute(sh.liaison.mobile.contacts.CompanyRoute::class) ||
            d.hasRoute(sh.liaison.mobile.contacts.NewCompanyRoute::class) -> AppTab.WORK
        sh.liaison.mobile.projects.isProjectsDestination(d) -> AppTab.WORK
        d.hasRoute(sh.liaison.mobile.help.HelpRoute::class) || d.hasRoute(sh.liaison.mobile.help.HelpPageRoute::class) -> AppTab.WORK
        sh.liaison.mobile.admin.isAdminDestination(d) -> AppTab.YOU
        sh.liaison.mobile.dashboards.isDashboardsDestination(d) -> AppTab.WORK
        sh.liaison.mobile.agents.isAgentsDestination(d) -> AppTab.WORK
        sh.liaison.mobile.knowledge.isKnowledgeDestination(d) -> AppTab.WORK
        d.hasRoute(sh.liaison.mobile.knowledge.KnowledgeAddSourceRoute::class) -> AppTab.YOU
        sh.liaison.mobile.connections.isConnectionsDestination(d) -> AppTab.YOU
        d.hasRoute(SearchRoute::class) -> AppTab.SEARCH
        d.hasRoute(YouRoute::class) || d.hasRoute(YouSectionRoute::class) || d.hasRoute(BugReportRoute::class) ||
            d.hasRoute(AppSettingsIndexRoute::class) || d.hasRoute(AppSettingsRoute::class) ||
            d.hasRoute(sh.liaison.mobile.apphost.AppsIndexRoute::class) || d.hasRoute(sh.liaison.mobile.apphost.AppStoreRoute::class) -> AppTab.YOU
        d.hasRoute(ElsewhereRoute::class) -> entry.toRoute<ElsewhereRoute>().tab
        else -> AppTab.HOME
    }
}

private fun AppTab.icon(): ImageVector =
    when (this) {
        AppTab.HOME -> AppIcons.Home
        AppTab.THREADS -> AppIcons.Chat
        AppTab.WORK -> AppIcons.Work
        AppTab.SEARCH -> AppIcons.Search
        AppTab.YOU -> AppIcons.Person
    }

@Composable
private fun AppTab.label(): String =
    stringResource(
        when (this) {
            AppTab.HOME -> R.string.kernel_phoneTabHome
            AppTab.THREADS -> R.string.kernel_threads
            AppTab.WORK -> R.string.kernel_phoneTabWork
            AppTab.SEARCH -> R.string.kernel_phoneTabSearch
            AppTab.YOU -> R.string.kernel_phoneTabYou
        },
    )

/**
 * D34: a screen whose job is a conversation or a composer replaces the phone's tab bar (the
 * composer sits on the keyboard, back is the top bar's up arrow and the predictive back
 * gesture; the bar returns on pop). The rail and drawer of wider windows stay.
 */
internal fun replacesTabBar(d: NavDestination): Boolean =
    d.hasRoute(ThreadRoute::class) || d.hasRoute(RepliesRoute::class) || d.hasRoute(NewConversationRoute::class) ||
        d.hasRoute(CallRoute::class) || d.hasRoute(SessionRoute::class) || d.hasRoute(TicketRoute::class) ||
        d.hasRoute(sh.liaison.mobile.mail.MailConversationRoute::class) || d.hasRoute(sh.liaison.mobile.mail.MailComposeRoute::class)

/**
 * The tabs in the adaptive navigation suite: a bottom bar on phones, a rail on medium
 * windows, a drawer on expanded ones (Material 3 adaptive).
 */
@Composable
fun ShellFrame(selected: AppTab, onTab: (AppTab) -> Unit, fullScreen: Boolean = false, content: @Composable () -> Unit) {
    val adaptive = NavigationSuiteScaffoldDefaults.calculateFromAdaptiveInfo(currentWindowAdaptiveInfo())
    NavigationSuiteScaffold(
        modifier = Modifier.testTag(AppTags.SHELL),
        // A conversation on a phone takes the whole screen (the composer sits on the keyboard); back returns.
        layoutType = if (fullScreen && adaptive == NavigationSuiteType.NavigationBar) NavigationSuiteType.None else adaptive,
        navigationSuiteItems = {
            for (tab in AppTab.entries) {
                item(
                    selected = tab == selected,
                    onClick = { onTab(tab) },
                    icon = { Icon(tab.icon(), contentDescription = null) },
                    label = { CappedFontScale { Text(tab.label(), maxLines = 1, softWrap = false) } },
                    modifier = Modifier.testTag(AppTags.tab(tab.name.lowercase())),
                )
            }
        },
    ) { content() }
}

/**
 * The tab labels follow the font size up to 1.3x: a five-item bar cannot fit a word at
 * 2.0 without breaking it mid-word, and the screens' own text keeps the full scale.
 */
@Composable
private fun CappedFontScale(content: @Composable () -> Unit) {
    val density = LocalDensity.current
    val capped = Density(density.density, density.fontScale.coerceAtMost(MAX_TAB_LABEL_SCALE))
    CompositionLocalProvider(LocalDensity provides capped) { content() }
}

private const val MAX_TAB_LABEL_SCALE = 1.3f

/** What the shell needs from outside the workspace (the platform's own state and actions). */
class ShellActions(
    val onAppLock: (Boolean) -> Unit,
    val onSignOut: () -> Unit,
    val onOpenSystemSettings: (String) -> Unit,
    /** A page of the workspace in the browser. */
    val onOpenWebPage: (String) -> Unit = {},
)

/** The signed-in app: tabs, one NavHost of typed routes, links and pushes landing with their back stack. */
@Composable
fun MainShell(
    workspace: WorkspaceModel,
    offline: Boolean,
    navigation: RouteResult.Open?,
    onNavigationHandled: () -> Unit,
    you: YouState,
    actions: ShellActions,
    navController: NavHostController = rememberNavController(),
    /** The thread or session on screen (null for any other), for the push foreground rule. */
    onScreenShows: (String?) -> Unit = {},
) {
    val entry by navController.currentBackStackEntryAsState()
    val backStack by navController.currentBackStack.collectAsStateWithLifecycle()
    val showing = conversationOf(entry)
    LaunchedEffect(showing) { onScreenShows(showing) }
    DisposableEffect(Unit) { onDispose { onScreenShows(null) } }
    // The add-on web views made ahead at the first idle moment past sign-in (WebViewPool).
    val appContext = LocalContext.current.applicationContext
    LaunchedEffect(workspace) { workspace.addOns.prewarmWhenIdle(appContext) }
    LaunchedEffect(navigation) {
        if (navigation != null) {
            navController.applyPlan(Routes.plan(navigation))
            onNavigationHandled()
        }
    }
    val onCallScreen = entry?.destination?.hasRoute(CallRoute::class) == true
    val fullScreen = entry?.destination?.let(::replacesTabBar) == true
    val desk = LocalAgentDesk.current
    val calls = workspace.calls
    val none = remember { kotlinx.coroutines.flow.MutableStateFlow(null) }
    val active by (calls?.active ?: none).collectAsStateWithLifecycle()
    val incoming by (calls?.incoming ?: none).collectAsStateWithLifecycle()
    val showCall by sh.liaison.mobile.calls.CallScreenRequests.pending.collectAsStateWithLifecycle()
    val gate = sh.liaison.mobile.calls.rememberCallPermissionGate()
    val callNav = remember(navController, workspace) {
        sh.liaison.mobile.calls.CallNavigation(
            onOpenCall = { if (navController.currentDestination?.hasRoute(CallRoute::class) != true) navController.navigate(CallRoute) },
            onDocument = { navController.navigate(CallDocumentRoute(it.documentId, it.summary)) },
        )
    }
    LaunchedEffect(showCall) {
        if (!showCall) return@LaunchedEffect
        // One-shot: consumed whether or not a call is live, so no later composition replays it.
        sh.liaison.mobile.calls.CallScreenRequests.consume()
        if (calls?.active?.value != null) callNav.onOpenCall()
    }
    sh.liaison.mobile.calls.Ringback(active)
    ShellFrame(selected = tabOf(entry, backStack), onTab = navController::selectTab, fullScreen = fullScreen) {
        CompositionLocalProvider(
            LocalEditApproval provides { id: String -> navController.navigate(EditApprovalRoute(id)) },
            sh.liaison.mobile.calls.LocalCallNavigation provides callNav,
            sh.liaison.mobile.calls.LocalCallPermission provides gate,
            sh.liaison.mobile.calls.LocalCallVideo provides sh.liaison.mobile.calls.LiveCallEngine.takeIf { calls != null && sh.liaison.calls.CallEngine.installed },
            sh.liaison.mobile.apphost.LocalAddOnSlots provides remember(workspace) { sh.liaison.mobile.apphost.AddOnSlotHost(workspace.addOns) { r -> navController.navigate(r) } },
        ) {
            Box(Modifier.fillMaxSize()) {
                androidx.compose.foundation.layout.Column(Modifier.fillMaxSize()) {
                    val view = active
                    if (view != null && !onCallScreen && calls != null) {
                        sh.liaison.mobile.calls.CallBar(
                            view,
                            onMute = calls::setMuted,
                            onBack = callNav.onOpenCall,
                            onLeave = calls::leave,
                            modifier = Modifier.statusBarsPadding(),
                        )
                    }
                    Box(Modifier.weight(1f)) { ShellNavHost(navController, workspace, offline, you, actions) }
                }
                // Above the tab bar, never over a modal: the decision's Undo window.
                if (desk != null) DecisionToasts(desk, Modifier.align(Alignment.BottomCenter))
                val ring = incoming
                if (ring != null && calls != null) {
                    IncomingRingHost(ring, workspace, calls, gate, callNav, Modifier.align(Alignment.TopCenter))
                }
            }
        }
    }
}

@Composable
fun ShellNavHost(navController: NavHostController, workspace: WorkspaceModel, offline: Boolean, you: YouState, actions: ShellActions) {
    val desk = LocalAgentDesk.current
    val threadsDeps = rememberThreadsDeps(workspace)
    val offlineNow by rememberUpdatedState(offline)
    val ticketsDeps = sh.liaison.mobile.tickets.rememberTicketsDeps(workspace) { offlineNow }
    val calendarDeps = sh.liaison.mobile.calendar.rememberCalendarDeps(workspace) { offlineNow }
    val mailDeps = sh.liaison.mobile.mail.rememberMailDeps(workspace) { offlineNow }
    val knowledge = sh.liaison.mobile.knowledge.rememberKnowledgeSession(workspace) { offlineNow }
    LaunchedEffect(offline) { if (!offline) knowledge.onlineAgain() }
    // Knowledge is in Work only with its read scope (permission is absence).
    val canKnowledge by androidx.compose.runtime.produceState(false, workspace) { value = runCatching { workspace.connection.api.auth.grants("knowledge:documents:read") }.getOrDefault(false) }
    val open: (Destination) -> Unit = { d -> navController.applyPlan(Routes.plan(RouteResult.Open(null, d, Router.backStackFor(d)))) }
    NavHost(navController, startDestination = HomeRoute) {
        composable<HomeRoute> { HomeHost(workspace, offline, open, onElsewhere = { navController.navigate(it) }, calendar = calendarDeps) }
        calendarGraph(navController, { calendarDeps }) { offlineNow }
        mailGraph(navController, { mailDeps }) { offlineNow }
        threadsGraph(navController, threadsDeps) { offlineNow }
        composable<WorkRoute> {
            val sidebarHidden by sh.liaison.mobile.you.SidebarStore.hidden.collectAsStateWithLifecycle()
            LaunchedEffect(workspace) { if (workspace.server.origin !in sidebarHidden) sh.liaison.mobile.you.SidebarStore.load(workspace.server.origin, workspace.connection.api) }
            WorkScreen(offline, hidden = sidebarHidden[workspace.server.origin].orEmpty(), onSessions = { navController.navigate(SessionsRoute) }, onContacts = { navController.navigate(sh.liaison.mobile.contacts.ContactsRoute) }, onTickets = { navController.navigate(TicketsRoute) }, onCalendar = { navController.navigate(CalendarRoute) }, onMail = { navController.navigate(sh.liaison.mobile.mail.MailRoute) }, onProjects = { navController.navigate(sh.liaison.mobile.projects.ProjectsHomeRoute) }, onKnowledge = if (canKnowledge) ({ navController.navigate(sh.liaison.mobile.knowledge.KnowledgeHomeRoute) }) else null, onDashboards = { navController.navigate(sh.liaison.mobile.dashboards.DashboardsRoute) }, onAgents = { navController.navigate(sh.liaison.mobile.agents.AgentRoute()) }, onHelp = { navController.navigate(sh.liaison.mobile.help.HelpRoute) })
        }
        helpGraph(navController, workspace.server.origin) { offlineNow }
        knowledgeGraph(navController, { knowledge }, { offlineNow }, actions.onOpenWebPage)
        projectsGraph(navController, workspace, threadsDeps) { offlineNow }
        addOnsGraph(navController, workspace) { offlineNow }
        dashboardsGraph(
            navController,
            workspace,
            offline = { offlineNow },
            // The person's agent conversation lives in Chats.
            onAskAgent = { navController.navigate(ThreadsRoute) },
            openRecord = { link: sh.liaison.core.dashboards.RecordLink ->
                val d = sh.liaison.mobile.dashboards.recordDestination(link, workspace.server.origin)
                if (d != null) open(d)
                else navController.navigate(ElsewhereRoute("record", AppTab.WORK, webPath = (link as? sh.liaison.core.dashboards.RecordLink.Path)?.href ?: "/"))
            },
        )
        agentsGraph(
            navController,
            workspace,
            offline = { offlineNow },
            onThread = { navController.navigate(ThreadRoute(it)) },
            openPath = { path ->
                val d = (Router.route(workspace.server.origin + path, sh.liaison.core.routing.RouterContext(sh.liaison.core.server.ServerOrigin.parse(workspace.server.origin))) as? RouteResult.Open)?.destination
                if (d != null) open(d) else navController.navigate(ElsewhereRoute("knowledge", AppTab.WORK, webPath = path))
            },
        )
        contactsGraph(navController, workspace) { offlineNow }
        ticketsGraph(navController, { ticketsDeps }) { offlineNow }
        composable<NewTicketRoute> {
            val inbox by ticketsDeps.inbox.state.collectAsStateWithLifecycle()
            sh.liaison.mobile.tickets.NewTicketScreen(
                inboxes = inbox.inboxes,
                offline = offline,
                create = { subject, email, name, message, inboxId, key ->
                    ticketsDeps.client.create(subject, key, contactEmail = email, contactName = name, sourceInboxId = inboxId, initialMessage = message)
                },
                onCreated = { id ->
                    ticketsDeps.inbox.reload()
                    if (id != null) navController.navigate(TicketRoute(id)) { popUpTo(TicketsRoute) } else navController.popBackStack()
                },
                onBack = { navController.popBackStack() },
            )
        }
        composable<SessionsRoute> {
            val groups by workspace.sessions.groups.collectAsStateWithLifecycle()
            val nodes by workspace.sessions.nodes.collectAsStateWithLifecycle()
            LaunchedEffect(Unit) { workspace.sessions.refresh() }
            SessionsScreen(
                groups = groups,
                offline = offline,
                onOpen = { navController.navigate(SessionRoute(it)) },
                onRefresh = workspace.sessions::refresh,
                onLoadMore = workspace.sessions::loadMore,
                onOpenOlder = workspace.sessions::openOlder,
                onBack = { navController.popBackStack() },
                nodes = nodes,
                onNew = { navController.navigate(NewSessionRoute) },
            )
        }
        composable<NewSessionRoute> {
            val scope = rememberCoroutineScope()
            val model = remember { NewSessionModel(workspace.connection.api, scope, auth = workspace.deviceAuth, onError = workspace::handle) }
            val state by model.state.collectAsStateWithLifecycle()
            LaunchedEffect(model) { model.load() }
            NewSessionScreen(
                state = state,
                offline = offline,
                actions = NewSessionActions(
                    onBack = { navController.popBackStack() },
                    onRetry = model::load,
                    onPrompt = model::setPrompt,
                    onNode = model::pick,
                    onModel = model::setModel,
                    onFolder = model::setFolder,
                    onCheckAgain = model::checkAgain,
                    onStart = {
                        model.start { id ->
                            workspace.sessions.refresh()
                            // The started session opens in the form's place.
                            navController.navigate(SessionRoute(id)) { popUpTo<NewSessionRoute> { inclusive = true } }
                        }
                    },
                ),
            )
        }
        composable<SessionRoute> { e ->
            val route = e.toRoute<SessionRoute>()
            val model = remember(route.sessionId) { workspace.session(route.sessionId) }
            val state by model.state.collectAsStateWithLifecycle()
            LaunchedEffect(model) { model.open() }
            // A "driven elsewhere" confirm asked here is not carried to a later visit (SES-6).
            DisposableEffect(model) { onDispose { model.leave() } }
            SessionScreen(
                state = state,
                offline = offline,
                focusRequestId = route.requestId,
                actions = SessionActions(
                    onBack = { navController.popBackStack() },
                    onRetry = model::open,
                    onStop = model::stop,
                    onMarkDone = model::markDone,
                    onPermission = model::decidePermission,
                    onPlan = model::decidePlan,
                    onAnswer = model::answerQuestion,
                    onSawLatest = model::sawLatest,
                    onDismissRefusal = model::dismissRefusal,
                    onDraft = model::setDraft,
                    onSend = { model.sendDraft(offlineNow) },
                    onLoadEarlier = model::loadEarlier,
                    assist = { value, onValue -> ComposerAssist(workspace, value, onValue) },
                ),
            )
        }
        composable<SearchRoute> {
            val state by workspace.search.state.collectAsStateWithLifecycle()
            LaunchedEffect(Unit) { workspace.search.opened() }
            SearchScreen(
                state = state,
                offline = offline,
                actions = SearchActions(
                    onType = workspace.search::type,
                    onSubmit = workspace.search::submit,
                    onClear = workspace.search::clear,
                    onRemoveRecent = workspace.search::removeRecent,
                    onToggleApp = workspace.search::toggleApp,
                    onToggleType = workspace.search::toggleType,
                    onLoadMore = workspace.search::loadMore,
                    onOpen = { hit ->
                        workspace.search.opened(hit)
                        navController.navigate(Routes.searchHitRoute(hit.destination, state.query))
                    },
                ),
            )
        }
        if (desk != null) agentGraph(navController, desk, workspace.server.host) { offlineNow }
        callsGraph(navController, workspace, threadsDeps) { offlineNow }
        connectionsGraph(
            navController,
            workspace,
            offline = { offlineNow },
            openUrl = actions.onOpenWebPage,
            openSessions = { navController.navigate(SessionsRoute) },
            openAppSettings = { app: String -> navController.navigate(AppSettingsRoute(app)) },
        )
        composable<BugReportRoute> { BugReportHost(workspace, offline, you, actions, onClose = { navController.popBackStack() }) }
        composable<ElsewhereRoute> { e ->
            val route = e.toRoute<ElsewhereRoute>()
            val context = LocalContext.current
            NotOnMobileYetScreen(
                title = stringResource(R.string.native_shell_comingSoonTitle),
                offline = offline,
                testTag = "${AppTags.ELSEWHERE}.${route.kind}",
                icon = route.tab.icon(),
                onBack = { navController.popBackStack() },
                // The item opens on the web meanwhile: never a screen that opens nothing.
                onOpenInBrowser = route.webPath?.let { path -> { sh.liaison.mobile.platform.BrowserPages.open(context, workspace.server.origin + path) } },
            )
        }
        composable<YouRoute> {
            // Roles change: the admin rows read the token again on each visit (CAL-6).
            LaunchedEffect(Unit) { workspace.callsHere.load() }
            YouScreen(
                state = you,
                offline = offline,
                onSection = { navController.navigate(YouSectionRoute(it)) },
                onAppLock = actions.onAppLock,
                onSignOut = actions.onSignOut,
                onConnections = { navController.navigate(sh.liaison.mobile.connections.ConnectionsIndexRoute) },
                onReportBug = { navController.navigate(BugReportRoute) },
                onAppSettings = { navController.navigate(AppSettingsIndexRoute) },
                onAdmin = { navController.navigate(sh.liaison.mobile.admin.AdminIndexRoute) },
                onApps = { navController.navigate(sh.liaison.mobile.apphost.AppsIndexRoute) },
            )
        }
        adminGraph(
            navController,
            workspace,
            offline = { offlineNow },
            openUrl = actions.onOpenWebPage,
            openPath = { path: String ->
                val d = (Router.route(workspace.server.origin + path, sh.liaison.core.routing.RouterContext(sh.liaison.core.server.ServerOrigin.parse(workspace.server.origin))) as? RouteResult.Open)?.destination
                if (d != null && d !is sh.liaison.core.routing.Destination.AppView) open(d) else actions.onOpenWebPage(workspace.server.origin + path)
            },
        )
        composable<AppSettingsIndexRoute> {
            val addOns = sh.liaison.mobile.apphost.rememberAddOnsWithSettings(workspace)
            AppSettingsIndexScreen(
                offline,
                onOpen = { navController.navigate(AppSettingsRoute(it)) },
                onBack = { navController.popBackStack() },
                addOns = addOns.map { it.name to it.displayName },
            )
        }
        composable<AppSettingsRoute> { e ->
            val route = e.toRoute<AppSettingsRoute>()
            // Knowledge's synced sources are drawn from the knowledge REST (D25), not the settings renderer.
            if (route.app == "knowledge") {
                sh.liaison.mobile.knowledge.SyncedSourcesHost(knowledge, navController) { offlineNow }
                return@composable
            }
            AppSettingsHost(
                workspace, route.app, route.section, offline, onBack = { navController.popBackStack() }, nav = navController,
                onOpenAccounts = { navController.navigate(sh.liaison.mobile.connections.ConnectionsRoute(sh.liaison.core.connections.ConnectionsSection.CONNECTORS.id, route.app)) },
                onOpenCalendars = { navController.navigate(CalendarsRoute) },
                onOpenMailAccounts = { navController.navigate(sh.liaison.mobile.mail.MailAccountsRoute) },
            )
        }
        composable<sh.liaison.mobile.mail.MailAccountsRoute> {
            sh.liaison.mobile.mail.MailAccountsHost(workspace, navController) { offlineNow }
        }
        composable<sh.liaison.mobile.mail.MailboxAccessRoute> { e ->
            sh.liaison.mobile.mail.MailboxAccessHost(workspace, e.toRoute(), navController) { offlineNow }
        }
        composable<sh.liaison.mobile.mail.MailboxSecurityRoute> { e ->
            sh.liaison.mobile.mail.MailboxSecurityHost(workspace, e.toRoute(), navController) { offlineNow }
        }
        composable<YouSectionRoute> { e ->
            val route = e.toRoute<YouSectionRoute>()
            if (route.section == YouSectionRoute.CALLS) {
                CallSettingsHost(workspace, onBack = { navController.popBackStack() }, onOpenWebPage = actions.onOpenWebPage)
                return@composable
            }
            YouSectionScreen(
                section = route.section,
                state = you,
                offline = offline,
                onBack = { navController.popBackStack() },
                onAppLock = actions.onAppLock,
                onOpenSystemSettings = actions.onOpenSystemSettings,
                onSection = { navController.navigate(YouSectionRoute(it)) },
            )
        }
    }
}


/** The in-app ring (ui:call-incoming, foreground): the caller and, for a group, the conversation's name. */
@Composable
private fun IncomingRingHost(
    ring: sh.liaison.mobile.calls.IncomingRing,
    workspace: WorkspaceModel,
    calls: sh.liaison.mobile.calls.CallsController,
    gate: sh.liaison.mobile.calls.CallPermissionGate,
    nav: sh.liaison.mobile.calls.CallNavigation,
    modifier: Modifier,
) {
    val threads by workspace.threads.collectAsStateWithLifecycle()
    val row = if (ring.server == workspace.server.origin) threads.items?.firstOrNull { it.id == ring.threadId } else null
    val profile by workspace.profile.collectAsStateWithLifecycle()
    val me = profile?.userId.orEmpty()
    val name = row?.let { sh.liaison.mobile.threads.ChatLogic.name(it, me) }
    val groupTitle = (name as? sh.liaison.mobile.threads.ConversationName.Title)?.text
    sh.liaison.mobile.calls.IncomingCallCard(
        ring,
        groupTitle,
        onAnswer = {
            gate.withMicrophone {
                calls.answer(ring, groupTitle ?: ring.callerName, group = groupTitle != null)
                nav.onOpenCall()
            }
        },
        onDecline = { calls.decline(ring) },
        modifier = modifier.statusBarsPadding().padding(12.dp),
    )
}

/** Home over the workspace's feed: sections, chips, decisions, the brief, mark read with undo. */
@Composable
private fun HomeHost(
    workspace: WorkspaceModel,
    offline: Boolean,
    open: (Destination) -> Unit,
    onElsewhere: (ElsewhereRoute) -> Unit,
    calendar: sh.liaison.mobile.calendar.CalendarDeps,
) {
    val today by calendar.today.items.collectAsStateWithLifecycle()
    val feed by workspace.home.collectAsStateWithLifecycle()
    val errors by workspace.homeErrors.collectAsStateWithLifecycle()
    val profile by workspace.profile.collectAsStateWithLifecycle()
    val home = workspace.homeFeed
    val ui by home.ui.collectAsStateWithLifecycle()
    val desk = LocalAgentDesk.current
    val edit = sh.liaison.mobile.agent.LocalEditApproval.current
    // Home's Approve and Deny go through the same decision queue (8 s Undo) as Approvals.
    SideEffect { home.queue = desk?.queue }
    LaunchedEffect(home) {
        calendar.today.load()
        home.loadBrief()
        home.loadDetails()
    }
    // Approvals and access requests count once, as the queue's own list (iOS HomeScreen.held):
    // a request waiting on someone else is never "N need you now".
    val approvals = desk?.approvals?.state?.collectAsStateWithLifecycle()?.value
    val inFlight = desk?.queue?.inFlight?.collectAsStateWithLifecycle()?.value.orEmpty()
    val held = approvals?.let { sh.liaison.mobile.agent.heldByQueue(it, inFlight) }
    val sections = remember(feed.items, ui.hidden, held) { home.sections(feed.items.orEmpty(), held) }
    HomeFeedScreen(
        feed = feed,
        sections = sections,
        ui = ui,
        sourceErrors = errors,
        firstName = profile?.name?.substringBefore(' '),
        offline = offline,
        today = today,
        todayZone = calendar.zone,
        actions = HomeActions(
            onOpen = { row ->
                home.opened(row)
                open(row.destination)
            },
            onRefresh = {
                home.refresh()
                desk?.approvals?.refresh()
                calendar.today.load()
            },
            onOpenEvent = { linkId -> open(Destination.CalendarEvent(linkId)) },
            onOpenCalendar = { open(Destination.Calendar) },
            onSelect = home::select,
            onMarkAll = { home.markAllRead(feed.items.orEmpty()) },
            onMarkRead = home::markRead,
            onUndo = home::undo,
            onDismissNotice = home::dismissNotice,
            onDecide = home::decide,
            onEditDecision = { row -> row.decision?.approvalId?.let { id -> edit?.invoke(id) } ?: open(row.destination) },
            onOpenBrief = { threadId -> open(Destination.Thread(threadId)) },
            // The routines screen lands with the agent settings; until then the destination says so.
            onSetUpBrief = { onElsewhere(ElsewhereRoute("routines", AppTab.HOME)) },
        ),
        decisionQueue = desk?.let { d ->
            {
                sh.liaison.mobile.agent.HomeDecisionQueue(
                    d,
                    onOpenAll = { open(Destination.ApprovalsList) },
                    onEdit = { id -> edit?.invoke(id) ?: open(Destination.Approval(id)) },
                )
            }
        },
    )
}

/** Report a bug, with dictation and the magic wand in its field. */
@Composable
private fun BugReportHost(workspace: WorkspaceModel, offline: Boolean, you: YouState, actions: ShellActions, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val device = remember(you.appVersion, you.coreVersion, you.host) {
        DeviceDetails(you.appVersion, you.coreVersion, android.os.Build.VERSION.RELEASE, "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}", you.host)
    }
    val model = remember { BugReportModel(workspace.connection.api, scope, device, logs = { RecentLogs.snapshot(workspace.server.origin) }) }
    val state by model.state.collectAsStateWithLifecycle()
    val dictationOn by workspace.dictationAvailable.collectAsStateWithLifecycle()
    LaunchedEffect(model) {
        model.open()
        workspace.loadAssist()
    }
    val dictation = remember {
        DictationController(workspace.connection.api, scope, { AndroidAudioCapture(context) }, java.io.File(context.cacheDir, "dictation"))
    }
    val proofreader = remember { Proofreader(workspace.connection.api) }
    BugReportScreen(
        state = state,
        model = model,
        clientLogs = model.clientLogs,
        device = device,
        offline = offline,
        onClose = onClose,
        dictation = dictation,
        dictationAvailable = dictationOn,
        proofreader = proofreader,
        onOpenSettings = { actions.onOpenSystemSettings("microphone") },
    )
}
