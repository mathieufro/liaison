// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import androidx.compose.foundation.layout.Box
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.compose.ComposeNavigator
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.testing.TestNavHostController
import androidx.navigation.toRoute
import org.robolectric.RuntimeEnvironment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.core.routing.RouterContext
import sh.liaison.mobile.SERVER

/** Links and pushes land on typed routes with the right back stack (S18). */
class RoutesTest {
    private val context = RouterContext(SERVER)

    private fun planOf(link: String): NavPlan = Routes.plan(Router.route(link, context) as RouteResult.Open)

    @Test
    fun aThreadLinkOpensTheThreadAboveTheThreadList() {
        assertEquals(NavPlan(AppTab.THREADS, listOf(ThreadsRoute, ThreadRoute("t1"))), planOf("liaison://thread/t1"))
    }

    @Test
    fun anApprovalOpensOverHome() {
        val plan = planOf("liaison://attention/kernel/approval_request/ap1")
        assertEquals(NavPlan(AppTab.HOME, listOf(ApprovalsRoute, ApprovalRoute("ap1"))), plan)
    }

    @Test
    fun aSessionOpensAboveTheSessionsListInWork() {
        val plan = planOf("liaison://session/s1")
        assertEquals(AppTab.WORK, plan.tab)
        assertEquals(listOf(SessionsRoute, SessionRoute("s1")), plan.routes)
    }

    @Test
    fun everyDestinationHasARouteAndATab() {
        val all = listOf(
            Destination.Home, Destination.ThreadsList, Destination.Thread("t"), Destination.SessionsList, Destination.Session("s"),
            Destination.ApprovalsList, Destination.Approval("a"), Destination.AttentionEntity("projects", "task", "x"),
            Destination.Work, Destination.Settings, Destination.Search, Destination.Help, Destination.AppView("/invoicing/run/1"),
        )
        for (d in all) {
            val route = Routes.routeOf(d)
            assertEquals("$d: its route is in its tab", Routes.tabOf(d), Routes.tabOfRoute(route))
        }
    }

    @Test
    fun detailTargetsOfInTreeEntitiesOpenTheirOwnScreens() {
        // Universal links come from a Cloud workspace host.
        val cloud = RouterContext(sh.liaison.core.server.ServerOrigin.parse("https://acme.liaison.sh")!!)
        fun planOf(link: String): NavPlan = Routes.plan(Router.route(link, cloud) as RouteResult.Open)
        assertEquals(sh.liaison.mobile.contacts.ContactRoute("c-1"), planOf("https://acme.liaison.sh/detail/kernel/contact/c-1").routes.last())
        assertEquals(sh.liaison.mobile.contacts.CompanyRoute("co-1"), planOf("https://acme.liaison.sh/detail/kernel/company/co-1").routes.last())
        assertEquals(sh.liaison.mobile.contacts.SignRoute("ca-1"), planOf("https://acme.liaison.sh/detail/kernel/client_action/ca-1").routes.last())
        assertEquals(TicketRoute("t-1"), planOf("https://acme.liaison.sh/detail/tickets/ticket/t-1").routes.last())
        assertEquals(sh.liaison.mobile.mail.MailConversationRoute("m-1"), planOf("https://acme.liaison.sh/detail/mail/conversation/m-1").routes.last())
        assertEquals(sh.liaison.mobile.projects.ProjectRoute("p-1"), planOf("https://acme.liaison.sh/detail/projects/project/p-1").routes.last())
        assertEquals(sh.liaison.mobile.projects.TaskRoute("k-1"), planOf("https://acme.liaison.sh/detail/projects/task/k-1").routes.last())
        assertEquals(CalendarEventRoute("e-1"), planOf("https://acme.liaison.sh/detail/calendar/event/e-1").routes.last())
        // An in-tree entity with no native screen says so, with Open in browser.
        val other = planOf("https://acme.liaison.sh/detail/tickets/macro/x-1").routes.last() as ElsewhereRoute
        assertEquals("tickets/macro/x-1", other.id)
        assertEquals(
            sh.liaison.mobile.contacts.DetailTargetRoute("shopify", "refund", "gid://shopify/Refund/7", orderId = "gid://shopify/Order/42"),
            planOf("https://acme.liaison.sh/detail/shopify/refund/gid%3A%2F%2Fshopify%2FOrder%2F42:gid%3A%2F%2Fshopify%2FRefund%2F7").routes.last(),
        )
    }

    @Test
    fun aPushForAReplyKeepsTheReplyRootAndMessage() {
        val result = Router.routePush(mapOf("deepLink" to "liaison://thread/t1", "replyRootId" to "r1", "messageId" to "m1"), context)
        val plan = Routes.plan(result as RouteResult.Open)
        assertEquals(ThreadRoute("t1", replyRootId = "r1", focusMessageId = "m1"), plan.routes.last())
    }
}

/** The plan applied to a real NavHost of the app's routes: back walks the planned stack. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class NavBackStackTest {
    @get:Rule
    val compose = createComposeRule()

    private fun host(): TestNavHostController {
        val nav = TestNavHostController(RuntimeEnvironment.getApplication())
        compose.setContent {
            nav.navigatorProvider.addNavigator(ComposeNavigator())
            NavHost(nav, startDestination = HomeRoute) {
                composable<HomeRoute> { Box {} }
                composable<ThreadsRoute> { Box {} }
                composable<ThreadRoute> { Box {} }
                composable<WorkRoute> { Box {} }
                composable<SearchRoute> { Box {} }
                composable<YouRoute> { Box {} }
                composable<YouSectionRoute> { Box {} }
                composable<SessionsRoute> { Box {} }
                composable<SessionRoute> { Box {} }
                composable<BugReportRoute> { Box {} }
                composable<ElsewhereRoute> { Box {} }
                composable<sh.liaison.mobile.mail.MailRoute> { Box {} }
                composable<CalendarRoute> { Box {} }
                composable<sh.liaison.mobile.contacts.ContactsRoute> { Box {} }
                composable<sh.liaison.mobile.apphost.AppsIndexRoute> { Box {} }
                composable<sh.liaison.mobile.apphost.AddOnViewRoute> { Box {} }
            }
        }
        compose.waitForIdle()
        return nav
    }

    private fun TestNavHostController.stack(): List<String> =
        currentBackStack.value.mapNotNull { it.destination.route?.substringAfterLast('.')?.substringBefore('/')?.substringBefore('?') }

    @Test
    fun aThreadPushBuildsHomeThreadsThreadAndBackReturnsToTheList() {
        val nav = host()
        compose.runOnUiThread {
            nav.selectTab(AppTab.YOU)
            nav.navigate(YouSectionRoute(YouSectionRoute.ABOUT))
            nav.applyPlan(Routes.plan(Router.routePush(mapOf("deepLink" to "liaison://thread/t1"), RouterContext(SERVER)) as RouteResult.Open))
        }
        compose.waitForIdle()
        assertEquals(listOf("HomeRoute", "ThreadsRoute", "ThreadRoute"), nav.stack())
        assertEquals("t1", nav.currentBackStackEntry!!.toRoute<ThreadRoute>().threadId)
        assertEquals(AppTab.THREADS, tabOf(nav.currentBackStackEntry))
        compose.runOnUiThread { nav.popBackStack() }
        compose.waitForIdle()
        assertTrue(nav.currentBackStackEntry!!.destination.hasRoute(ThreadsRoute::class))
        compose.runOnUiThread { nav.popBackStack() }
        compose.waitForIdle()
        assertEquals(listOf("HomeRoute"), nav.stack())
    }

    @Test
    fun switchingTabsKeepsHomeAtTheBottom() {
        val nav = host()
        compose.runOnUiThread {
            nav.selectTab(AppTab.THREADS)
            nav.navigate(ThreadRoute("t2"))
            nav.selectTab(AppTab.SEARCH)
        }
        compose.waitForIdle()
        assertEquals(listOf("HomeRoute", "SearchRoute"), nav.stack())
        assertEquals(AppTab.SEARCH, tabOf(nav.currentBackStackEntry))
        compose.runOnUiThread { nav.selectTab(AppTab.THREADS) }
        compose.waitForIdle()
        assertEquals("the Threads tab comes back where it was", listOf("HomeRoute", "ThreadsRoute", "ThreadRoute"), nav.stack())
    }

    @Test
    fun aSessionLinkOpensInWorkAboveSessions() {
        val nav = host()
        compose.runOnUiThread { nav.applyPlan(Routes.plan(Router.route("liaison://session/s1", RouterContext(SERVER)) as RouteResult.Open)) }
        compose.waitForIdle()
        assertEquals(AppTab.WORK, tabOf(nav.currentBackStackEntry))
        assertEquals(listOf("HomeRoute", "SessionsRoute", "SessionRoute"), nav.stack())
    }

    @Test
    fun workAppsLightTheWorkTab() {
        // P8 walk: Mail, Calendar and Contacts lit Home in the bottom bar.
        val nav = host()
        for (route in listOf<Any>(sh.liaison.mobile.mail.MailRoute, CalendarRoute, sh.liaison.mobile.contacts.ContactsRoute)) {
            compose.runOnUiThread {
                nav.selectTab(AppTab.WORK)
                nav.navigate(route)
            }
            compose.waitForIdle()
            assertEquals("$route", AppTab.WORK, tabOf(nav.currentBackStackEntry, nav.currentBackStack.value))
        }
    }

    @Test
    fun anAddOnViewStaysInTheTabItWasOpenedFrom() {
        // P8 walk: an add-on view opened from You > Apps lit Home.
        val nav = host()
        compose.runOnUiThread {
            nav.selectTab(AppTab.YOU)
            nav.navigate(sh.liaison.mobile.apphost.AppsIndexRoute)
            nav.navigate(sh.liaison.mobile.apphost.AddOnViewRoute("/stripe"))
        }
        compose.waitForIdle()
        assertEquals(AppTab.YOU, tabOf(nav.currentBackStackEntry, nav.currentBackStack.value))
        compose.runOnUiThread {
            nav.selectTab(AppTab.WORK)
            nav.navigate(sh.liaison.mobile.mail.MailRoute)
            nav.navigate(sh.liaison.mobile.apphost.AddOnViewRoute("/stripe"))
        }
        compose.waitForIdle()
        assertEquals(AppTab.WORK, tabOf(nav.currentBackStackEntry, nav.currentBackStack.value))
    }
}
