// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.contract.ContractJson

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class AppSettingsSessionTest {
    private fun ticketsServer(onPatch: (String) -> Pair<HttpStatusCode, String>) = FakeServer { seen ->
        when {
            seen.path == "/api/app-settings/tickets/sections" -> json("""{"data":${SettingsFixtures.tickets}}""")
            seen.path == "/api/app-settings/tickets/user" && seen.data.method.value == "GET" ->
                json("""{"data":{"values":{"signature.text":"Thanks"}}}""")
            seen.path == "/api/app-settings/tickets/org" && seen.data.method.value == "GET" ->
                json("""{"data":{"values":{"sla.targets.urgent":1800,"enabled":null},"errors":{"enabled":{"code":"pending","message":"waits"}}}}""")
            seen.data.method.value == "PATCH" -> {
                val (status, body) = onPatch(seen.body)
                if (status == HttpStatusCode.OK) json(body) else error(status, "invalid_field", body)
            }
            else -> json("""{"data":{}}""")
        }
    }

    @Test
    fun loadsTheServersSectionsAsIsAndBothScopesValues() = runTest {
        val server = ticketsServer { HttpStatusCode.OK to """{"data":{}}""" }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val s = AppSettingsSession(AppSettingsClient(api), "tickets")
        s.load()
        val st = s.state.value
        assertEquals(
            listOf("signature", "inboxes", "categories", "response-times", "id-segments", "api-keys"),
            st.page!!.sections.map { it.id },
            "the server's list as is: never filtered again by the token's scopes (a `tickets:*` admin sees them all)",
        )
        val rt = st.page!!.section("response-times")!!
        assertEquals(JsonPrimitive(1800), st.value(rt, rt.fields.first { it.key == "sla.targets.urgent" }))
        assertEquals(JsonPrimitive(7200), st.value(rt, rt.fields.first { it.key == "sla.targets.high" }), "the default")
        assertEquals(true, st.readError(rt, rt.fields.first { it.key == "enabled" })?.isPending)
        assertNull(st.failure)
    }

    @Test
    fun aFieldSavesThenShowsSavedWaitingOrNotSavedWithRetry() = runTest {
        var answer = HttpStatusCode.OK to """{"data":{"path":"signature.text","value":"Best, Ana"}}"""
        val server = ticketsServer { answer }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val s = AppSettingsSession(AppSettingsClient(api), "tickets")
        s.load()
        val sec = s.state.value.page!!.section("signature")!!
        val f = sec.fields.single()

        s.commit(sec, f, JsonPrimitive("Best, Ana"))
        assertEquals(FieldStatus.SAVED, s.state.value.field(sec, f).status)
        assertEquals(JsonPrimitive("Best, Ana"), s.state.value.value(sec, f))
        val body = ContractJson.parseToJsonElement(server.seen.last().body).jsonObject
        assertEquals("signature.text", body["path"]!!.jsonPrimitive.content)

        val patches = server.seen.count { it.data.method.value == "PATCH" }
        s.commit(sec, f, JsonPrimitive("Best, Ana"))
        assertEquals(patches, server.seen.count { it.data.method.value == "PATCH" }, "the stored value again: nothing sent")

        answer = HttpStatusCode.OK to """{"data":{"path":"signature.text","pending":{"approvalRequestId":"ap1"}}}"""
        s.commit(sec, f, JsonPrimitive("Cheers"))
        assertEquals(FieldStatus.PENDING, s.state.value.field(sec, f).status)
        assertEquals(JsonPrimitive("Cheers"), s.state.value.value(sec, f), "the waiting value stays shown")

        answer = HttpStatusCode.UnprocessableEntity to "Too long"
        s.commit(sec, f, JsonPrimitive("x".repeat(10)))
        val failed = s.state.value.field(sec, f)
        assertEquals(FieldStatus.FAILED, failed.status)
        assertEquals("Too long", failed.error)
        assertEquals(JsonPrimitive("x".repeat(10)), s.state.value.value(sec, f), "nothing typed is lost")

        answer = HttpStatusCode.OK to """{"data":{"path":"signature.text","value":"xxxxxxxxxx"}}"""
        s.retry(sec, f)
        assertEquals(FieldStatus.SAVED, s.state.value.field(sec, f).status)
    }

    @Test
    fun aUnitSectionSavesItsFieldsInOneWrite() = runTest {
        val server = FakeServer { seen ->
            when {
                seen.path == "/api/app-settings/projects/sections" -> json("""{"data":${SettingsFixtures.projects}}""")
                seen.data.method.value == "GET" -> json("""{"data":{"values":{"hoursPerDay":8,"daysOffCalendarId":null}}}""")
                else -> json("""{"data":{"paths":["hoursPerDay","daysOffCalendarId"],"values":{"hoursPerDay":7,"daysOffCalendarId":"cal1"}}}""")
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val s = AppSettingsSession(AppSettingsClient(api), "projects")
        s.load()
        val time = s.state.value.page!!.section("time")!!
        s.commit(time, time.fields[0], JsonPrimitive(7))
        s.commit(time, time.fields[1], JsonPrimitive("cal1"))
        assertEquals(0, server.seen.count { it.data.method.value == "PATCH" }, "staged, not saved")
        assertEquals(2, s.unsavedCount(time))
        s.saveUnit(time)
        val patch = server.seen.single { it.data.method.value == "PATCH" }
        val values = ContractJson.parseToJsonElement(patch.body).jsonObject["values"]!!.jsonObject
        assertEquals(setOf("hoursPerDay", "daysOffCalendarId"), values.keys)
        assertEquals(0, s.unsavedCount(time))
        assertEquals(JsonPrimitive(7), s.state.value.value(time, time.fields[0]))
    }

    @Test
    fun aPageThatCannotLoadSaysWhy() = runTest {
        for ((status, failure) in listOf(HttpStatusCode.Gone to PageFailure.APP_OFF, HttpStatusCode.NotFound to PageFailure.UNAVAILABLE)) {
            val server = FakeServer { error(status, "x") }
            val api = server.api(this)
            api.auth.saveSession("A0", "R0")
            val s = AppSettingsSession(AppSettingsClient(api), "tickets")
            s.load()
            assertEquals(failure, s.state.value.failure)
            assertNull(s.state.value.page)
        }
    }

    @Test
    fun toolsRunOnTheirRouteAndAWriteKeepsItsKeyUntilAnswered() = runTest {
        var fail = true
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/app-tools/tickets/apiKeys.create" ->
                    if (fail) error(HttpStatusCode.ServiceUnavailable, "down") else json("""{"data":{"id":"k1","key":"lsk_secret"}}""")
                "/api/app-tools/tickets/categories.archive" -> json("""{"data":{"blocked":{"approvalRequestId":"ap9"}}}""")
                "/api/app-tools/tickets/idSegment.get" -> json("""{"data":{"error":{"code":"forbidden_x","message":"Not yours"}}}""")
                else -> json("""{"data":{}}""")
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val c = AppSettingsClient(api)
        val params = JsonObject(mapOf("label" to JsonPrimitive("Web")))
        assertIs<ToolOutcome.Failed>(c.run("tickets", "apiKeys.create", params, write = true))
        fail = false
        val ok = assertIs<ToolOutcome.Ok>(c.run("tickets", "apiKeys.create", params, write = true))
        assertEquals("lsk_secret", ok.data.jsonObject["key"]!!.jsonPrimitive.content)
        val keys = server.seen("/api/app-tools/tickets/apiKeys.create").map { it.header("Idempotency-Key") }
        assertNotNull(keys.first())
        assertEquals(keys.first(), keys.last(), "a 5xx may have run: the retry carries the same key")
        assertEquals("ap9", assertIs<ToolOutcome.Pending>(c.run("tickets", "categories.archive", JsonObject(emptyMap()), write = true)).approvalRequestId)
        assertEquals("forbidden_x", assertIs<ToolOutcome.Failed>(c.run("tickets", "idSegment.get")).code)
        assertEquals(AppSettingsClient.NO_ROUTE, assertIs<ToolOutcome.Failed>(c.run("shopify", "anything")).code)
        assertEquals(false, c.hasTool("tickets", "nope"))
    }

    @Test
    fun twoCreatesOfOneSaveEachKeepTheirOwnKey() = runTest {
        var down = true
        val server = FakeServer { seen ->
            if (down) error(HttpStatusCode.ServiceUnavailable, "down") else json("""{"data":{"id":"x"}}""")
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val c = AppSettingsClient(api)
        val a = JsonObject(mapOf("name" to JsonPrimitive("Billing")))
        val b = JsonObject(mapOf("name" to JsonPrimitive("Hardware")))
        // Both answers lost (5xx: they may have run).
        c.run("tickets", "categories.create", a, write = true)
        c.run("tickets", "categories.create", b, write = true)
        down = false
        c.run("tickets", "categories.create", a, write = true)
        c.run("tickets", "categories.create", b, write = true)
        val keys = server.seen("/api/app-tools/tickets/categories.create").map { it.header("Idempotency-Key")!! }
        assertEquals(4, keys.size)
        assertEquals(keys[0], keys[2], "resending A reuses A's key")
        assertEquals(keys[1], keys[3], "resending B reuses B's key")
        assertEquals(2, keys.toSet().size, "A and B never share a key")
        // Answered: the same content pressed again is a new request.
        c.run("tickets", "categories.create", a, write = true)
        val again = server.seen("/api/app-tools/tickets/categories.create").last().header("Idempotency-Key")
        assertEquals(false, again == keys[0])
    }

    @Test
    fun aRetriedSaveCarriesItsKeyUntilAnswered() = runTest {
        var down = true
        val server = ticketsServer { if (down) HttpStatusCode.ServiceUnavailable to "down" else HttpStatusCode.OK to """{"data":{"path":"signature.text","value":"Cheers"}}""" }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val s = AppSettingsSession(AppSettingsClient(api), "tickets")
        s.load()
        val sec = s.state.value.page!!.section("signature")!!
        val f = sec.fields.single()
        // The answer is lost (a 5xx may have run the save, or parked its approval).
        s.commit(sec, f, JsonPrimitive("Cheers"))
        assertEquals(FieldStatus.FAILED, s.state.value.field(sec, f).status)
        down = false
        s.retry(sec, f)
        assertEquals(FieldStatus.SAVED, s.state.value.field(sec, f).status)
        s.commit(sec, f, JsonPrimitive("Thanks"))
        val keys = server.seen("/api/app-settings/tickets/user").filter { it.data.method.value == "PATCH" }.map { it.header("Idempotency-Key") }
        assertEquals(3, keys.size)
        assertNotNull(keys[0])
        assertEquals(keys[0], keys[1], "the Retry answers the first save: one approval, never two")
        assertEquals(false, keys[2] == keys[0], "a new value is a new save")
    }

    @Test
    fun aUnitSaveCarriesAKeyKeptWhileItMayHaveRun() = runTest {
        var down = true
        val server = FakeServer { seen ->
            when {
                seen.path == "/api/app-settings/projects/sections" -> json("""{"data":${SettingsFixtures.projects}}""")
                seen.data.method.value == "GET" -> json("""{"data":{"values":{"hoursPerDay":8,"daysOffCalendarId":null}}}""")
                down -> error(HttpStatusCode.GatewayTimeout, "timeout")
                else -> json("""{"data":{"paths":["hoursPerDay"],"pending":{"approvalRequestId":"ap1"}}}""")
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val s = AppSettingsSession(AppSettingsClient(api), "projects")
        s.load()
        val time = s.state.value.page!!.section("time")!!
        s.commit(time, time.fields[0], JsonPrimitive(7))
        s.saveUnit(time)
        down = false
        s.saveUnit(time)
        assertEquals(FieldStatus.PENDING, s.state.value.units[time.id]!!.state.status)
        val keys = server.seen.filter { it.data.method.value == "PATCH" }.map { it.header("Idempotency-Key") }
        assertEquals(2, keys.size)
        assertNotNull(keys[0])
        assertEquals(keys[0], keys[1], "the second Save answers the first: one approval")
    }

    @Test
    fun aLostCreateKeepsItsKeyWhenThePersonLeavesAndComesBack() = runTest {
        var down = true
        val server = FakeServer { if (down) error(HttpStatusCode.ServiceUnavailable, "down") else json("""{"data":{"id":"k1"}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val params = JsonObject(mapOf("label" to JsonPrimitive("Zapier")))
        // The screen that pressed Create is gone; the next one asks for the session's client.
        AppSettingsClient.forSession(api).run("tickets", "apiKeys.create", params, write = true)
        down = false
        val back = AppSettingsClient.forSession(api)
        assertIs<ToolOutcome.Ok>(back.run("tickets", "apiKeys.create", params, write = true))
        val keys = server.seen("/api/app-tools/tickets/apiKeys.create").map { it.header("Idempotency-Key") }
        assertNotNull(keys[0])
        assertEquals(keys[0], keys[1], "coming back and pressing again answers the first create")
        // Another session (a sign-out, another server) keeps nothing.
        val other = FakeServer { json("""{"data":{}}""") }.api(this)
        assertEquals(false, AppSettingsClient.forSession(other) === back)
        assertEquals(true, AppSettingsClient.forSession(other) === AppSettingsClient.forSession(other))
    }

    @Test
    fun aUnitSaveSendsOnlyTheChangedFieldsNeverOneItCouldNotRead() = runTest {
        val server = FakeServer { seen ->
            when {
                seen.path == "/api/app-settings/projects/sections" -> json("""{"data":${SettingsFixtures.projects}}""")
                seen.data.method.value == "GET" ->
                    json("""{"data":{"values":{"hoursPerDay":8},"errors":{"daysOffCalendarId":{"code":"tool_failed","message":"down"}}}}""")
                else -> json("""{"data":{"paths":["hoursPerDay"],"values":{"hoursPerDay":7}}}""")
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val s = AppSettingsSession(AppSettingsClient(api), "projects")
        s.load()
        val time = s.state.value.page!!.section("time")!!
        // The calendar could not be read; the person changes Hours in a day only.
        s.commit(time, time.fields[0], JsonPrimitive(6))
        s.commit(time, time.fields[0], JsonPrimitive(7))
        assertEquals(1, s.unsavedCount(time))
        s.saveUnit(time)
        val values = ContractJson.parseToJsonElement(server.seen.single { it.data.method.value == "PATCH" }.body).jsonObject["values"]!!.jsonObject
        assertEquals(setOf("hoursPerDay"), values.keys, "the unread calendar is never sent (it would be cleared)")
        // The rule is the client's: an app cannot send a field nobody edited.
        val c = AppSettingsClient(api)
        val out = c.saveUnit("projects", time, mapOf("hoursPerDay" to JsonPrimitive(8)), mapOf("hoursPerDay" to JsonPrimitive(8)))
        assertEquals(SaveOutcome.Saved(emptyMap()), out)
        assertEquals(1, server.seen.count { it.data.method.value == "PATCH" }, "nothing changed: nothing sent")
        assertEquals(
            setOf("daysOffCalendarId"),
            UnitChanges.of(time, mapOf("daysOffCalendarId" to JsonPrimitive("cal1"), "nope" to JsonPrimitive(1)), emptyMap()).keys,
            "a field of another section is never sent",
        )
    }
}
