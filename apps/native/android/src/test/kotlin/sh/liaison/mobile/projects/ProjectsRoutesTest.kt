// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import org.junit.Assert.assertEquals
import org.junit.Test
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.ElsewhereRoute
import sh.liaison.mobile.shell.Routes
import sh.liaison.mobile.shell.WorkRoute

/** A projects link or push lands on its screen under Work, with its list (and its project) behind it. */
class ProjectsRoutesTest {
    private fun plan(d: Destination) = Routes.plan(RouteResult.Open(null, d, Router.backStackFor(d)))

    @Test
    fun aTaskOpensUnderTheProjectsHome() {
        val p = plan(Destination.Task("t1"))
        assertEquals(AppTab.WORK, p.tab)
        assertEquals(listOf(WorkRoute, ProjectsHomeRoute, TaskRoute("t1")), p.routes)
    }

    @Test
    fun aDatedSheetOpensAboveItsProject() {
        assertEquals(listOf(WorkRoute, ProjectsHomeRoute, ProjectRoute("p1"), TimesheetRoute("p1")), plan(Destination.ProjectTimesheet("p1")).routes)
        assertEquals(listOf(WorkRoute, ProjectsHomeRoute, CapacityRoute), plan(Destination.ProjectsCapacity).routes)
        assertEquals(listOf(WorkRoute, ProjectsHomeRoute, ReconcileRoute("r1")), plan(Destination.ProjectReconcile("r1")).routes)
    }

    @Test
    fun automationsOpenTheirNativeScreen() {
        val last = plan(Destination.ProjectAutomations("p1")).routes.last()
        assertEquals(AutomationsRoute("p1"), last)
        assertEquals(AppTab.WORK, sh.liaison.mobile.shell.Routes.tabOfRoute(AutomationsRoute("p1")))
        assertEquals(AppTab.WORK, sh.liaison.mobile.shell.Routes.tabOfRoute(NewAutomationRoute("p1")))
    }

    @Test
    fun everyProjectsRouteBelongsToWork() {
        listOf(ProjectsHomeRoute, ProjectRoute("p"), TaskRoute("t"), CapacityRoute, TimesheetRoute("p"), ReconcileRoute("r"), NewTaskRoute("p"), NewProjectRoute, ArchivedProjectsRoute)
            .forEach { assertEquals(AppTab.WORK, Routes.tabOfRoute(it)) }
    }
}
