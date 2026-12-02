// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import org.junit.Assert.assertEquals
import org.junit.Test
import sh.liaison.core.dashboards.RecordLink
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.Routes
import sh.liaison.mobile.shell.WorkRoute

/** A dashboards link or push lands on its screen under Work, with the index behind it (cold and warm alike). */
class DashboardsRoutesTest {
    private fun plan(d: Destination) = Routes.plan(RouteResult.Open(null, d, Router.backStackFor(d)))

    @Test
    fun aDashboardLinkKeepsItsRangeAndOpensAboveTheIndex() {
        val p = plan(Destination.Dashboard("d1", "range=last30d&compare=previousPeriod"))
        assertEquals(AppTab.WORK, p.tab)
        assertEquals(listOf(WorkRoute, DashboardsRoute, DashboardRoute("d1", "range=last30d&compare=previousPeriod")), p.routes)
    }

    @Test
    fun aTableAndTheIndexOpenUnderWork() {
        assertEquals(listOf(WorkRoute, DashboardsRoute, DashboardTableRoute("t1")), plan(Destination.DashboardTable("t1")).routes)
        assertEquals(listOf(WorkRoute, DashboardsRoute), plan(Destination.Dashboards).routes)
    }

    @Test
    fun everyDashboardsRouteBelongsToWork() {
        listOf(DashboardsRoute, NewTableRoute, DashboardRoute("d"), DashboardTableRoute("t"), DrillRoute("d", "b", "T"), VersionsRoute("d", false)).forEach {
            assertEquals(AppTab.WORK, Routes.tabOfRoute(it))
        }
    }

    @Test
    fun aRowsRecordOpensItsOwnScreen() {
        assertEquals(Destination.Contact("c1"), recordDestination(RecordLink.Entity("kernel", "contact", "c1"), "https://acme.liaison.sh"))
        assertEquals(Destination.DashboardTable("t1"), recordDestination(RecordLink.Path("/dashboard-table/t1"), "https://acme.liaison.sh"))
    }
}
