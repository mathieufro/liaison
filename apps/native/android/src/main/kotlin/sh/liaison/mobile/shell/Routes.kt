// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import androidx.annotation.Keep
import kotlinx.serialization.Serializable
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult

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

@Serializable data object YouRoute

/** A screen under You. */
@Serializable data class YouSectionRoute(val section: String) {
    companion object {
        const val NOTIFICATIONS = "notifications"
        const val SECURITY = "security"
        const val LANGUAGE = "language"
        const val ABOUT = "about"
    }
}

/**
 * A destination whose native screen lands in a later phase (approvals P3, sessions,
 * app views P6, …): opened in its tab with the "not on mobile yet" state, so a link or
 * push still lands with the right back stack. [tab] is the tab it belongs to.
 */
@Serializable data class ElsewhereRoute(val kind: String, val tab: AppTab, val id: String? = null)

/** What the shell does for a link or push: select [tab], then stack [routes] on Home. */
data class NavPlan(val tab: AppTab, val routes: List<Any>)

object Routes {
    /** The tab a destination lives in. */
    fun tabOf(destination: Destination): AppTab =
        when (destination) {
            Destination.Home, is Destination.Approval, Destination.ApprovalsList, is Destination.AttentionEntity, Destination.Help, is Destination.AppView, is Destination.Join -> AppTab.HOME
            Destination.ThreadsList, is Destination.Thread -> AppTab.THREADS
            Destination.Work, Destination.SessionsList, is Destination.Session -> AppTab.WORK
            Destination.Search -> AppTab.SEARCH
            Destination.Settings -> AppTab.YOU
        }

    fun routeOf(destination: Destination): Any =
        when (destination) {
            Destination.Home -> HomeRoute
            Destination.ThreadsList -> ThreadsRoute
            is Destination.Thread -> ThreadRoute(destination.threadId, destination.replyRootId, destination.focusMessageId)
            Destination.Work -> WorkRoute
            Destination.Search -> SearchRoute
            Destination.Settings -> YouRoute
            Destination.SessionsList -> ElsewhereRoute("sessions", AppTab.WORK)
            is Destination.Session -> ElsewhereRoute("session", AppTab.WORK, destination.sessionId)
            Destination.ApprovalsList -> ApprovalsRoute
            is Destination.Approval -> ApprovalRoute(destination.approvalId)
            is Destination.AttentionEntity -> ElsewhereRoute("attention", AppTab.HOME, "${destination.app}/${destination.entityType}/${destination.entityId}")
            Destination.Help -> ElsewhereRoute("help", AppTab.HOME)
            is Destination.AppView -> ElsewhereRoute("app", AppTab.HOME, destination.path)
            // Never pushed: AppModel opens the server's join page in the browser instead.
            is Destination.Join -> ElsewhereRoute("join", AppTab.HOME)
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

    /** The tab a route on screen belongs to (the selected tab follows the screen). */
    fun tabOfRoute(route: Any?): AppTab =
        when (route) {
            ThreadsRoute, is ThreadRoute, is RepliesRoute, is NewConversationRoute, ArchivedThreadsRoute -> AppTab.THREADS
            WorkRoute -> AppTab.WORK
            SearchRoute -> AppTab.SEARCH
            YouRoute, is YouSectionRoute -> AppTab.YOU
            is ElsewhereRoute -> route.tab
            ApprovalsRoute, is ApprovalRoute, is EditApprovalRoute -> AppTab.HOME
            else -> AppTab.HOME
        }
}
