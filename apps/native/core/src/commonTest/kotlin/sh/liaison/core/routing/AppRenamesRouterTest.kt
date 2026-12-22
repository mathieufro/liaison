// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import sh.liaison.core.routing.Destination.AppSettings
import sh.liaison.core.routing.Destination.AttentionEntity
import sh.liaison.core.routing.Destination.Detail
import sh.liaison.core.server.ServerOrigin

/** A renamed app's old id in a link opens the app under its new id (AppRenames). */
class AppRenamesRouterTest {
    private val current = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val ctx = RouterContext(current)

    private fun opened(link: String): RouteResult.Open = assertIs<RouteResult.Open>(Router.route(link, ctx), link)

    @BeforeTest
    fun installToyRename() = AppRenamesTestAccess.set(mapOf("rename-alpha" to "rename-beta"))

    @AfterTest
    fun restore() = AppRenamesTestAccess.reset()

    @Test
    fun anAttentionLinkOfTheOldIdOpensTheNewApp() {
        assertEquals(
            AttentionEntity("rename-beta", "item", "1"),
            Router.parseCustomScheme("liaison://attention/rename-alpha/item/1"),
        )
    }

    @Test
    fun aWebDetailLinkOfTheOldIdOpensTheNewApp() {
        assertEquals(Detail("rename-beta", "item", "1"), opened("https://acme.liaison.sh/detail/rename-alpha/item/1").destination)
    }

    @Test
    fun anAppSettingsLinkOfTheOldIdOpensTheNewAppsPage() {
        assertEquals(AppSettings("rename-beta"), opened("https://acme.liaison.sh/settings/apps/rename-alpha").destination)
    }

    @Test
    fun otherIdsAreUnchanged() {
        assertEquals(
            AttentionEntity("monitoring", "incident", "i-42"),
            Router.parseCustomScheme("liaison://attention/monitoring/incident/i-42"),
        )
        assertEquals(Detail("rename-gamma", "item", "1"), opened("https://acme.liaison.sh/detail/rename-gamma/item/1").destination)
    }

    @Test
    fun theShippedMapIsTheOneInUseOutsideTests() {
        AppRenamesTestAccess.reset()
        assertEquals(AppRenames.PAIRS, AppRenames.active)
    }
}
