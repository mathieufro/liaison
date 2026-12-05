// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import androidx.annotation.Keep
import kotlinx.serialization.Serializable
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.mobile.contacts.CompaniesRoute
import sh.liaison.mobile.contacts.CompanyRoute
import sh.liaison.mobile.contacts.ContactRoute
import sh.liaison.mobile.contacts.ContactsRoute
import sh.liaison.mobile.contacts.DetailTargetRoute
import sh.liaison.mobile.contacts.EditContactRoute
import sh.liaison.mobile.contacts.MergeContactRoute
import sh.liaison.mobile.contacts.NewCompanyRoute
import sh.liaison.mobile.contacts.SignRoute

/** The five tabs (web phone tabs: Home, Threads, Work, Search, You). Kept: a route argument. */
@Keep
enum class AppTab {
    HOME,
    THREADS,
    WORK,
    SEARCH,
    YOU,
    ;

    /** The tab's root route: tapping the tab returns there. */
    val root: Any
        get() = when (this) {
            HOME -> HomeRoute
            THREADS -> ThreadsRoute
            WORK -> WorkRoute
            SEARCH -> SearchRoute
            YOU -> YouRoute
        }
}

// Typed Navigation Compose routes. Every core Destination maps to one of them.

@Serializable data object HomeRoute

@Serializable data object ThreadsRoute

@Serializable data class ThreadRoute(val threadId: String, val replyRootId: String? = null, val focusMessageId: String? = null)

/** The replies under one message of a conversation (a pushed screen). */
@Serializable data class RepliesRoute(val threadId: String, val rootId: String)

/** New message ([channel] false) or New channel, as a pushed screen. */
@Serializable data class NewConversationRoute(val channel: Boolean = false)

@Serializable data object ArchivedThreadsRoute

/** Approvals (tab:kernel:approvals): everything waiting on the person, under Home. */
@Serializable data object ApprovalsRoute

/** One approval request (a push, a link, a Home row). */
@Serializable data class ApprovalRoute(val approvalId: String)

/** An approval's editable fields, as a pushed screen. */
@Serializable data class EditApprovalRoute(val approvalId: String)

@Serializable data object WorkRoute

@Serializable data object SearchRoute

/** The user's sessions on their computers (Work tab). */
@Serializable data object SessionsRoute

/** Start a session on one of the user's computers (D17). */
@Serializable data object NewSessionRoute

/** One session; [requestId] scrolls to a waiting request (a push to a waiting session). */
@Serializable data class SessionRoute(val sessionId: String, val requestId: String? = null)

/** The calendar (Work tab): the phone agenda, the tablet grids. */
@Serializable data object CalendarRoute

/** One event ([eventId]: an event id, or `<series>~<occurrence start>`). */
@Serializable data class CalendarEventRoute(val eventId: String)

/** New event ([startMs]: a tapped slot; [allDayOn]: a day) or Edit event ([eventId]): a pushed full screen. */
@Serializable data class CalendarEditRoute(val eventId: String? = null, val startMs: Long? = null, val allDayOn: String? = null)

/** The calendars to show and the connected accounts. */
@Serializable data object CalendarsRoute

/** The tickets inbox (Work tab). */
@Serializable data object TicketsRoute

/** One ticket (a push, a link, an inbox row). */
@Serializable data class TicketRoute(val ticketId: String)

/** New ticket, a pushed screen. */
@Serializable data object NewTicketRoute

/** Report a bug: a pushed full-height screen (never a dialog). */
@Serializable data object BugReportRoute

@Serializable data object YouRoute

/** You > App settings: the apps with a settings page. */
@Serializable data object AppSettingsIndexRoute

/** One app's settings page, scrolled to [section] when a link names one. */
@Serializable data class AppSettingsRoute(val app: String, val section: String? = null)

/** This device's live call (ui:call-screen), pushed full-screen over where the user was. */
@Serializable data object CallRoute

/** A call's transcript or summary Knowledge document (D64), pushed from its call card. */
@Serializable data class CallDocumentRoute(val documentId: String, val summary: Boolean)

/** A screen under You. */
@Serializable data class YouSectionRoute(val section: String) {
    companion object {
        const val NOTIFICATIONS = "notifications"
        const val SECURITY = "security"
        const val LANGUAGE = "language"
        const val ABOUT = "about"

        /** Workspace > Calls (settings:kernel:calls), admins only. */
        const val CALLS = "calls"
    }
}

/**
 * A destination whose native screen lands in a later phase (approvals P3, sessions,
 * app views P6, …): opened in its tab with the "not on mobile yet" state, so a link or
 * push still lands with the right back stack. [tab] is the tab it belongs to.
 */
@Serializable data class ElsewhereRoute(
    val kind: String,
    val tab: AppTab,
    val id: String? = null,
    /** Where the item opens on the web meanwhile (a path on the server), offered as Open in browser. */
    val webPath: String? = null,
)

/** What the shell does for a link or push: select [tab], then stack [routes] on Home. */
data class NavPlan(val tab: AppTab, val routes: List<Any>)

object Routes {
    /**
     * Where a search hit goes: the app's own screen when it has one; else the web's search
     * for the same query, where the hit opens (never a dead end).
     */
    fun searchHitRoute(destination: Destination, query: String): Any =
        when (destination) {
            is Destination.AttentionEntity -> ElsewhereRoute(
                "search",
                AppTab.SEARCH,
                "${destination.app}/${destination.entityType}/${destination.entityId}",
                webPath = "/search?q=" + java.net.URLEncoder.encode(query, "UTF-8"),
            )
            else -> routeOf(destination)
        }

    /** The tab a destination lives in. */
    fun tabOf(destination: Destination): AppTab =
        when (destination) {
            Destination.Home, is Destination.Approval, Destination.ApprovalsList, is Destination.AttentionEntity, is Destination.AppView, is Destination.Join -> AppTab.HOME
            // The user docs open from Work, as on the web phone.
            Destination.Help -> AppTab.WORK
            Destination.ThreadsList, is Destination.Thread -> AppTab.THREADS
            Destination.Work, Destination.SessionsList, is Destination.Session, Destination.TicketsInbox, is Destination.Ticket,
            Destination.Calendar, is Destination.CalendarEvent -> AppTab.WORK
            Destination.Mail, is Destination.MailConversation -> AppTab.WORK
            Destination.ContactsList, is Destination.Contact, Destination.CompaniesList, is Destination.Company -> AppTab.WORK
            // P4 T4.2: the tickets screens replace these placeholders (feat/native-android-p4-tickets).
            Destination.TicketsInbox, is Destination.Ticket -> AppTab.WORK
            Destination.ProjectsHome, is Destination.Project, is Destination.Task, Destination.ProjectsCapacity,
            is Destination.ProjectTimesheet, is Destination.ProjectReconcile, is Destination.ProjectAutomations -> AppTab.WORK
            Destination.Dashboards, is Destination.Dashboard, is Destination.DashboardTable -> AppTab.WORK
            is Destination.Agent -> AppTab.WORK
            Destination.KnowledgeHome, is Destination.KnowledgeDocument, is Destination.KnowledgeFolder, is Destination.KnowledgeSource,
            Destination.KnowledgeImport -> AppTab.WORK
            Destination.KnowledgeSyncedSourceAdd -> AppTab.YOU
            is Destination.ClientAction, is Destination.Detail -> AppTab.HOME
            Destination.Search -> AppTab.SEARCH
            Destination.Settings, is Destination.AppSettings, is Destination.AdminSettings, is Destination.ConnectionSettings -> AppTab.YOU
            Destination.TicketsInbox, is Destination.Ticket -> AppTab.WORK
        }

    fun routeOf(destination: Destination): Any =
        when (destination) {
            Destination.Home -> HomeRoute
            Destination.ThreadsList -> ThreadsRoute
            is Destination.Thread -> ThreadRoute(destination.threadId, destination.replyRootId, destination.focusMessageId)
            Destination.Work -> WorkRoute
            Destination.Search -> SearchRoute
            Destination.Settings -> YouRoute
            Destination.SessionsList -> SessionsRoute
            is Destination.Session -> SessionRoute(destination.sessionId)
            Destination.Calendar -> CalendarRoute
            is Destination.CalendarEvent -> CalendarEventRoute(destination.eventId)
            Destination.Mail -> sh.liaison.mobile.mail.MailRoute
            is Destination.MailConversation -> sh.liaison.mobile.mail.MailConversationRoute(destination.conversationId)
            Destination.TicketsInbox -> TicketsRoute
            is Destination.Ticket -> TicketRoute(destination.ticketId)
            Destination.ApprovalsList -> ApprovalsRoute
            is Destination.Approval -> ApprovalRoute(destination.approvalId)
            is Destination.AppSettings -> AppSettingsRoute(destination.app, destination.section)
            is Destination.AdminSettings -> sh.liaison.mobile.admin.AdminRoute(destination.section, destination.itemId)
            // The native tickets screens land with their own change; the web opens them meanwhile.
            Destination.TicketsInbox -> ElsewhereRoute("tickets", AppTab.WORK, webPath = "/tickets")
            is Destination.Ticket -> ElsewhereRoute("ticket", AppTab.WORK, destination.ticketId, webPath = "/tickets/${destination.ticketId}")
            // The web's Home lists the item and opens it: Open in browser goes there.
            is Destination.AttentionEntity -> ElsewhereRoute("attention", AppTab.HOME, "${destination.app}/${destination.entityType}/${destination.entityId}", webPath = "/")
            Destination.Help -> sh.liaison.mobile.help.HelpRoute
            is Destination.AppView -> sh.liaison.mobile.apphost.AddOnViewRoute(destination.path)
            // Never pushed: AppModel opens the server's join page in the browser instead.
            is Destination.Join -> ElsewhereRoute("join", AppTab.HOME)
            Destination.ContactsList -> ContactsRoute
            is Destination.Contact -> ContactRoute(destination.contactId)
            Destination.CompaniesList -> CompaniesRoute
            is Destination.Company -> CompanyRoute(destination.companyId)
            is Destination.ClientAction -> SignRoute(destination.actionId)
            is Destination.Detail -> detailRoute(destination)
            Destination.ProjectsHome -> sh.liaison.mobile.projects.ProjectsHomeRoute
            Destination.Dashboards -> sh.liaison.mobile.dashboards.DashboardsRoute
            is Destination.Dashboard -> sh.liaison.mobile.dashboards.DashboardRoute(destination.dashboardId, destination.rangeQuery)
            is Destination.DashboardTable -> sh.liaison.mobile.dashboards.DashboardTableRoute(destination.tableId)
            is Destination.Project -> sh.liaison.mobile.projects.ProjectRoute(destination.projectId)
            is Destination.Task -> sh.liaison.mobile.projects.TaskRoute(destination.taskId)
            Destination.ProjectsCapacity -> sh.liaison.mobile.projects.CapacityRoute
            is Destination.ProjectTimesheet -> sh.liaison.mobile.projects.TimesheetRoute(destination.projectId)
            is Destination.ProjectReconcile -> sh.liaison.mobile.projects.ReconcileRoute(destination.reconciliationId)
            is Destination.ProjectAutomations -> sh.liaison.mobile.projects.AutomationsRoute(destination.projectId)
            is Destination.Agent -> sh.liaison.mobile.agents.AgentRoute(destination.handle, destination.tab)
            Destination.KnowledgeHome -> sh.liaison.mobile.knowledge.KnowledgeHomeRoute
            is Destination.KnowledgeDocument -> sh.liaison.mobile.knowledge.KnowledgeDocumentRoute(destination.documentId)
            is Destination.KnowledgeFolder -> sh.liaison.mobile.knowledge.KnowledgeFolderRoute(destination.folderId)
            is Destination.KnowledgeSource -> sh.liaison.mobile.knowledge.KnowledgeSourceRoute(destination.linkId)
            Destination.KnowledgeImport -> sh.liaison.mobile.knowledge.KnowledgeImportRoute
            Destination.KnowledgeSyncedSourceAdd -> sh.liaison.mobile.knowledge.KnowledgeAddSourceRoute
            is Destination.ConnectionSettings -> sh.liaison.mobile.connections.ConnectionsRoute(destination.section, destination.itemId)
        }

    /**
     * The router's back stack (root first) as routes above Home, which always stays at
     * the bottom so back from any tab ends on Home: a thread push opens
     * Home > Threads > the thread, and back returns to the thread list (S18).
     */
    fun plan(open: RouteResult.Open): NavPlan {
        val stack = open.backStack.ifEmpty { listOf(open.destination) }
        val routes = stack.map(::routeOf).dropWhile { it == HomeRoute }.let { r ->
            // An approval opens above Approvals: back returns to its list.
            if (r.firstOrNull() is ApprovalRoute) listOf(ApprovalsRoute) + r else r
        }
        return NavPlan(tabOf(stack.first()), routes)
    }

    /**
     * A web detail target: an in-tree entity with a native screen opens it (a contact, a
     * company, a Read and sign); another in-tree app's entity opens as its attention item;
     * a bundled app's entity waits for the P6 container ([DetailTargetRoute]).
     */
    private fun detailRoute(d: Destination.Detail): Any {
        if (d.orderId == null && SCREEN_ID.matches(d.entityId) && (d.app == "kernel" || d.app == "contacts")) {
            when (d.entity) {
                "contact" -> return ContactRoute(d.entityId)
                "company" -> return CompanyRoute(d.entityId)
                "client_action" -> if (d.app == "kernel") return SignRoute(d.entityId)
            }
        }
        if (d.orderId == null && SCREEN_ID.matches(d.entityId) && d.app == "knowledge") {
            when (d.entity) {
                "document" -> return sh.liaison.mobile.knowledge.KnowledgeDocumentRoute(d.entityId)
                "source_link" -> return sh.liaison.mobile.knowledge.KnowledgeSourceRoute(d.entityId)
            }
        }
        if (d.app in IN_TREE_APPS) return ElsewhereRoute("attention", AppTab.HOME, "${d.app}/${d.entity}/${d.entityId}", webPath = "/")
        return DetailTargetRoute(d.app, d.entity, d.entityId, d.orderId)
    }

    /** An id a native screen takes (the router's link id). */
    private val SCREEN_ID = Regex("^[A-Za-z0-9_-]{1,64}$")

    /** The apps built into the server (`apps/api/src/apps`): their entities are never a P6 container's. */
    private val IN_TREE_APPS = setOf("kernel", "calendar", "contacts", "knowledge", "mail", "mcp-manager", "projects", "tickets")

    /** The tab a route on screen belongs to (the selected tab follows the screen). */
    fun tabOfRoute(route: Any?): AppTab =
        when (route) {
            ThreadsRoute, is ThreadRoute, is RepliesRoute, is NewConversationRoute, ArchivedThreadsRoute, is CallDocumentRoute -> AppTab.THREADS
            WorkRoute, SessionsRoute, NewSessionRoute, is SessionRoute, TicketsRoute, is TicketRoute, NewTicketRoute, CalendarRoute, is CalendarEventRoute, is CalendarEditRoute, CalendarsRoute -> AppTab.WORK
            ContactsRoute, is ContactRoute, is EditContactRoute, is MergeContactRoute, CompaniesRoute, is CompanyRoute, NewCompanyRoute -> AppTab.WORK
            sh.liaison.mobile.mail.MailRoute, is sh.liaison.mobile.mail.MailConversationRoute, is sh.liaison.mobile.mail.MailComposeRoute -> AppTab.WORK
            sh.liaison.mobile.help.HelpRoute, is sh.liaison.mobile.help.HelpPageRoute -> AppTab.WORK
            SearchRoute -> AppTab.SEARCH
            YouRoute, is YouSectionRoute, BugReportRoute, AppSettingsIndexRoute, is AppSettingsRoute,
            sh.liaison.mobile.apphost.AppsIndexRoute, sh.liaison.mobile.apphost.AppStoreRoute, sh.liaison.mobile.mail.MailAccountsRoute, is sh.liaison.mobile.mail.MailboxAccessRoute, is sh.liaison.mobile.mail.MailboxSecurityRoute -> AppTab.YOU
            is ElsewhereRoute -> route.tab
            ApprovalsRoute, is ApprovalRoute, is EditApprovalRoute -> AppTab.HOME
            sh.liaison.mobile.dashboards.DashboardsRoute, sh.liaison.mobile.dashboards.NewTableRoute, is sh.liaison.mobile.dashboards.DashboardRoute,
            is sh.liaison.mobile.dashboards.DashboardTableRoute, is sh.liaison.mobile.dashboards.DrillRoute, is sh.liaison.mobile.dashboards.VersionsRoute -> AppTab.WORK
            sh.liaison.mobile.knowledge.KnowledgeAddSourceRoute -> AppTab.YOU
            else -> when {
                sh.liaison.mobile.projects.isProjectsRoute(route) || sh.liaison.mobile.knowledge.isKnowledgeRoute(route) || sh.liaison.mobile.agents.isAgentsRoute(route) -> AppTab.WORK
                sh.liaison.mobile.admin.isAdminRoute(route) || sh.liaison.mobile.connections.isConnectionsRoute(route) -> AppTab.YOU
                else -> AppTab.HOME
            }
        }
}
