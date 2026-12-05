// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.you

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json

class SidebarAppsTest {
    @Test
    fun aSwitchMovesOnlyItsOwnId() {
        val hidden = listOf("other-device-app", "mail")
        assertEquals(listOf("other-device-app"), SidebarApps.toggled(hidden, "mail", show = true))
        assertEquals(listOf("other-device-app", "mail", "tickets"), SidebarApps.toggled(hidden, "tickets", show = false))
        assertEquals(hidden, SidebarApps.toggled(hidden, "mail", show = false).let { it.filter { id -> id != "mail" } + "mail" })
    }

    @Test
    fun everyWorkRowHasAName() {
        for (id in SidebarApps.WORK_ENTRIES) assertNotNull(SidebarApps.labelKey(id), id)
    }

    @Test
    fun theListIsReadAndSavedWhole() = runTest {
        val server = FakeServer { seen ->
            if (seen.data.method.value == "GET") json("""{"data":{"hiddenSidebarApps":["mail"]}}""")
            else json("""{"data":{"hiddenSidebarApps":["mail","tickets"],"theme":"dark"}}""")
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val client = SidebarAppsClient(api)
        assertEquals(listOf("mail"), client.hidden())
        assertEquals(listOf("mail", "tickets"), client.save(listOf("mail", "tickets", "mail")))
        assertEquals("""["mail","tickets"]""", server.seen("/api/user/preferences/hidden-apps").single().json["hiddenSidebarApps"].toString())
    }
}
