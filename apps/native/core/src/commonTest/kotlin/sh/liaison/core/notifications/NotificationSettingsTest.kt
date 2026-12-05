// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.notifications

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetNotificationSettingsData

class NotificationSettingsTest {
    private val settingsJson = """{"channels":["in_app","desktop","push","email"],
        "groups":[{"id":"direct","label":"Direct","labelKey":"notifications.groups.direct"},
                  {"id":"mail","label":"Mail","labelKey":"notifications.groups.mail"},
                  {"id":"session_done","label":"Done","labelKey":"notifications.groups.session_done"}],
        "sections":[{"id":"sessions","label":"Sessions","labelKey":"notifications.sections.sessions","groups":["session_done","gone"]}],
        "grid":{"direct":{"in_app":true,"desktop":true,"push":true,"email":false},"mail":{"in_app":true,"desktop":false,"push":false,"email":false},"session_done":{"in_app":true,"desktop":false,"push":false,"email":false}},
        "defaults":{},
        "workHours":{"start":"08:00","end":"20:00","days":[1,2,3,4,5],"timezone":"Europe/Paris","explicit":false,"timezoneSource":"user","quiet":true},
        "digestCadence":"daily","approvalReminder":"daily","mutedGroups":["mail"],
        "kindModes":{"direct":"interrupt","mail":"off","session_done":"inbox"}}"""

    private val data: GetNotificationSettingsData = ContractJson.decodeFromString(settingsJson)

    @Test
    fun kindsAreLaidOutBySection() {
        val sections = NotificationKinds.sections(data)
        assertEquals(listOf("", "sessions"), sections.map { it.id })
        assertEquals(listOf("direct", "mail"), sections[0].kinds.map { it.id }, "groups in no section first")
        assertNull(sections[0].labelKey, "no heading for them")
        assertEquals(listOf("session_done"), sections[1].kinds.map { it.id }, "a group the server did not list is skipped")
        assertEquals("kernel.notifications.groups.direct", sections[0].kinds[0].labelKey)
        assertEquals(listOf(KindMode.INTERRUPT, KindMode.OFF), sections[0].kinds.map { it.mode })
    }

    @Test
    fun aModeChangeIsTargeted() {
        val off = NotificationKinds.modePatch("direct", KindMode.OFF)
        assertEquals(mapOf("direct" to true), off.mutedGroups)
        assertNull(off.grid, "off mutes, the grid stays")
        val inbox = NotificationKinds.modePatch("mail", KindMode.INBOX)
        assertEquals(mapOf("mail" to false), inbox.mutedGroups)
        assertEquals(mapOf("mail" to mapOf("desktop" to false, "push" to false)), inbox.grid)
        val shown = NotificationKinds.withMode(data, "mail", KindMode.INTERRUPT)
        assertEquals(KindMode.INTERRUPT, NotificationKinds.mode(shown, "mail"))
        assertEquals(emptyList(), shown.mutedGroups)
    }

    @Test
    fun workHoursAreCheckedBeforeSaving() {
        assertEquals(null, WorkHoursDraft.of(data).problem())
        assertEquals(WorkHoursProblem.TIME, WorkHoursDraft("8:00", "20:00", setOf(1)).problem())
        assertEquals(WorkHoursProblem.SAME, WorkHoursDraft("08:00", "08:00", setOf(1)).problem())
        assertEquals(WorkHoursProblem.DAYS, WorkHoursDraft("08:00", "18:00", emptySet()).problem())
    }

    @Test
    fun writesGoToTheirRoutes() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/notifications/settings" -> json("""{"data":$settingsJson}""")
                "/api/notifications/on-call" -> json("""{"data":{"source":"list","onCall":[],"canEdit":true,"members":[]}}""")
                else -> json("""{"data":{"success":true}}""")
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val client = NotificationSettingsClient(api)
        client.setMode("direct", KindMode.OFF)
        client.setWorkHours(WorkHoursDraft("09:00", "18:00", setOf(5, 1)))
        client.setOnCall(listOf("u1", "u1", "u2"))
        client.unmute("t1")
        val patches = server.seen("/api/notifications/settings")
        assertEquals(listOf("PATCH", "PATCH"), patches.map { it.data.method.value })
        assertEquals("[1,5]", patches[1].json["workHours"]!!.let { (it as kotlinx.serialization.json.JsonObject)["days"].toString() })
        assertEquals("""["u1","u2"]""", server.seen("/api/notifications/on-call").single().json["userIds"].toString())
        assertEquals("false", server.seen("/api/threads/t1/state").single().bodyString("isMuted"))
    }
}
