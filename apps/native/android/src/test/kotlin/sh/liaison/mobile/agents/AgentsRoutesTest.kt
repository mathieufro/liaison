// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import org.junit.Assert.assertEquals
import org.junit.Test
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.Routes
import sh.liaison.mobile.shell.WorkRoute

/** An agent link lands on its page and tab under Work, back to Work (cold and warm alike). */
class AgentsRoutesTest {
    private fun plan(d: Destination) = Routes.plan(RouteResult.Open(null, d, Router.backStackFor(d)))

    private val origin = sh.liaison.core.server.ServerOrigin.parse("https://acme.liaison.sh")

    /** A universal link of the current workspace, as the router opens it. */
    private fun link(path: String): Destination = (Router.route("https://acme.liaison.sh$path", sh.liaison.core.routing.RouterContext(origin)) as RouteResult.Open).destination

    @Test
    fun anAgentLinkOpensItsTabAboveWork() {
        val p = plan(link("/agents/support/routines"))
        assertEquals(AppTab.WORK, p.tab)
        assertEquals(listOf(WorkRoute, AgentRoute("support", "routines")), p.routes)
        assertEquals(listOf(WorkRoute, AgentRoute()), plan(link("/agents")).routes)
    }

    @Test
    fun everyAgentsRouteBelongsToWork() {
        listOf(
            AgentsDirectoryRoute, AgentRoute("a"), NewAgentRoute, SkillRoute("a", "s"), SkillFormRoute("a"), RoutineRoute("a", "r"),
            RoutineFormRoute("a"), RunRoute("r", "x", "t"), MemoryFileRoute("a", "MEMORY.md", "A"), MemoryFormRoute,
        ).forEach { assertEquals(AppTab.WORK, Routes.tabOfRoute(it)) }
    }
}
