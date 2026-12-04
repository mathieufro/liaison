// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.admin

import org.junit.Assert.assertEquals
import org.junit.Test
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.Routes
import sh.liaison.mobile.shell.YouRoute

/** An admin link lands on its section under You, an item above its list, back to You (cold and warm alike). */
class AdminRoutesTest {
    private fun plan(d: Destination) = Routes.plan(RouteResult.Open(null, d, Router.backStackFor(d)))

    private val origin = sh.liaison.core.server.ServerOrigin.parse("https://acme.liaison.sh")

    private fun link(path: String): Destination = (Router.route("https://acme.liaison.sh$path", sh.liaison.core.routing.RouterContext(origin)) as RouteResult.Open).destination

    @Test
    fun aPersonLinkOpensAboveThePeopleListUnderYou() {
        val p = plan(link("/settings/admin/users/u1"))
        assertEquals(AppTab.YOU, p.tab)
        assertEquals(listOf(YouRoute, AdminRoute("users"), AdminRoute("users", "u1")), p.routes)
    }

    @Test
    fun usageAndSystemOpenDirectlyUnderYou() {
        assertEquals(listOf(YouRoute, AdminRoute("usage")), plan(link("/settings/usage")).routes)
        assertEquals(listOf(YouRoute, AdminRoute("system")), plan(link("/settings/system")).routes)
        assertEquals(listOf(YouRoute, AdminRoute("documents"), AdminRoute("documents", "t1")), plan(link("/settings/admin/documents/t1")).routes)
    }

    @Test
    fun everyAdminRouteBelongsToYou() {
        listOf(AdminIndexRoute, AdminRoute("org"), InviteRoute, NewRoleRoute, NewImportRoute).forEach { assertEquals(AppTab.YOU, Routes.tabOfRoute(it)) }
    }

    @Test
    fun aFailedReadIsAProblemNeverAnEmptyList() {
        assertEquals(Problem.OFFLINE, problemOf(sh.liaison.core.api.ApiError.Offline(null, null)))
        assertEquals(Problem.NO_ACCESS, problemOf(sh.liaison.core.api.ApiError.Http(403, null, "no", null)))
        assertEquals(Problem.GONE, problemOf(sh.liaison.core.api.ApiError.Http(404, null, "no", null)))
        val failed = Load<List<String>>().copy(loading = false, failed = Problem.FAILED)
        assertEquals(null, failed.value)
    }
}
