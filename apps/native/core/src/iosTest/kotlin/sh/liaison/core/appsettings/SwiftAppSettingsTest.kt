// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonObject
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.contract.ContractJson

/** The iOS app's path through the core (SwiftAppSettings, JSON as text): the same keys and the same unit-save rule as Android. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class SwiftAppSettingsTest {
    @Test
    fun twoCreatesOfOneSaveEachKeepTheirOwnKeyThroughTheBridge() = runTest {
        var down = true
        val server = FakeServer { if (down) error(HttpStatusCode.ServiceUnavailable, "down") else json("""{"data":{"id":"x"}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val c = SwiftAppSettings.client(api)
        val zapier = """{"label":"Zapier"}"""
        val website = """{"label":"Website"}"""
        // One Save, two staged API keys; both answers are lost.
        SwiftAppSettings.run(c, "tickets", "apiKeys.create", zapier, write = true)
        SwiftAppSettings.run(c, "tickets", "apiKeys.create", website, write = true)
        down = false
        SwiftAppSettings.run(SwiftAppSettings.client(api), "tickets", "apiKeys.create", zapier, write = true)
        SwiftAppSettings.run(SwiftAppSettings.client(api), "tickets", "apiKeys.create", website, write = true)
        val keys = server.seen("/api/app-tools/tickets/apiKeys.create").map { it.header("Idempotency-Key") }
        assertNotNull(keys[0])
        assertEquals(keys[0], keys[2], "Zapier pressed again answers its first create")
        assertEquals(keys[1], keys[3], "Website pressed again answers its first create")
        assertEquals(2, keys.toSet().size, "two creates never share a key")
    }

    @Test
    fun aUnitSaveThroughTheBridgeSendsOnlyTheChangedFields() = runTest {
        val server = FakeServer { json("""{"data":{"paths":["hoursPerDay"],"values":{"hoursPerDay":7}}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val time = SwiftAppSettings.page("projects", SettingsFixtures.projects).section("time")!!
        // The calendar could not be read (absent from the stored values); only Hours in a day was edited.
        val out = SwiftAppSettings.saveUnit(SwiftAppSettings.client(api), "projects", time, """{"hoursPerDay":7}""", """{"hoursPerDay":8}""")
        assertEquals(false, out.pending)
        val values = ContractJson.parseToJsonElement(server.seen.single().body).jsonObject["values"]!!.jsonObject
        assertEquals(setOf("hoursPerDay"), values.keys)
        assertEquals("{}", SwiftAppSettings.unitChanges(time, """{"hoursPerDay":8}""", """{"hoursPerDay":8}"""))
    }
}
