// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent

/** The calendar client: the web's params, the server's answer shapes, keys on writes, pending approvals, events. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class CalendarClientTest {
    private fun params(server: FakeServer, i: Int = 0): JsonObject = server.seen[i].json["params"]!!.jsonObject

    @Test
    fun readsTheWindowAndTheServersShapes() = runTest {
        val server = FakeServer {
            json(
                """{"data":[{"eventId":"e1","calendarId":"c1","title":"Plan","start":{"dateTime":"2026-03-29T08:00:00.000Z"},"end":{"dateTime":"2026-03-29T09:00:00.000Z"},"allDay":false,"recurrence":null,"recurringEventId":null,"originalStartTime":null,"status":"confirmed","attendees":[{"email":"a@x.io","responseStatus":"accepted","self":true}],"newField":1}]}""",
            )
        }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val events = CalendarClient(api).events(TimeZones.parseInstant("2026-03-01T00:00:00Z")!!, TimeZones.parseInstant("2026-04-01T00:00:00Z")!!)
        assertEquals("/api/app-tools/calendar/list_events", server.seen[0].path)
        assertEquals("2026-03-01T00:00:00.000Z", params(server)["timeMin"]!!.jsonPrimitive.content)
        assertEquals("2026-04-01T00:00:00.000Z", params(server)["timeMax"]!!.jsonPrimitive.content)
        assertEquals("Plan", events.single().title)
        assertEquals("accepted", events.single().attendees.single().responseStatus)
        assertNull(server.seen[0].header("Idempotency-Key"))
    }

    @Test
    fun getEventAnswersNullWhenHidden() = runTest {
        val server = FakeServer { json("""{"data":null}""") }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        assertNull(CalendarClient(api).event("gone"))
    }

    @Test
    fun writesCarryTheKeyAndTheScope() = runTest {
        val server = FakeServer { json("""{"data":{"eventId":"e9"}}""") }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val client = CalendarClient(api)
        val write = client.create("c1", EventInput(title = "Plan", times = EventTimes("2026-03-29", "2026-03-30", true), attendees = listOf("a@x.io"), recurrence = listOf("RRULE:FREQ=DAILY"), conference = "google_meet", notifyGuests = true), key = "k-1")
        assertIs<CalendarWrite.Done>(write)
        assertEquals("k-1", server.seen[0].header("Idempotency-Key"))
        val p = params(server)
        assertEquals("c1", p["calendarId"]!!.jsonPrimitive.content)
        assertEquals("true", p["allDay"]!!.jsonPrimitive.content)
        assertEquals("all", p["sendUpdates"]!!.jsonPrimitive.content)
        assertEquals(listOf("a@x.io"), p["attendees"]!!.jsonArray.map { it.jsonPrimitive.content })
        client.delete(ScopeTarget("s1", SeriesScope.FOLLOWING, "2026-03-30T07:00:00.000Z"), "s1", notifyGuests = false, key = "k-2")
        val d = params(server, 1)
        assertEquals("following", d["scope"]!!.jsonPrimitive.content)
        assertEquals("2026-03-30T07:00:00.000Z", d["occurrenceStart"]!!.jsonPrimitive.content)
        assertNull(d["sendUpdates"])
        client.respond(null, "e1", RsvpResponse.TENTATIVE, "k-3")
        assertEquals("tentative", params(server, 2)["response"]!!.jsonPrimitive.content)
        assertEquals("/api/app-tools/calendar/respond_to_invitation", server.seen[2].path)
    }

    @Test
    fun aGatedWriteIsPendingNeverDone() = runTest {
        val server = FakeServer { json("""{"data":{"blocked":{"approvalRequestId":"ap1","reason":"gated"}}}""") }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val write = CalendarClient(api).update("e1", EventInput(title = "x"), "k")
        assertEquals("ap1", assertIs<CalendarWrite.Pending>(write).approvalRequestId)
    }

    @Test
    fun realtimeFramesMapToChanges() {
        fun frame(app: String, entity: String, id: String?) = RealtimeEvent.Event(1, WsServerFrameEventPayload(app = app, entity = entity, action = "changed", entityId = id))
        assertEquals(CalendarChange.EventChanged("e1"), CalendarChange.of(frame("calendar", "event", "e1")))
        assertEquals(CalendarChange.Lists("account"), CalendarChange.of(frame("calendar", "account", "a1")))
        assertNull(CalendarChange.of(frame("tickets", "ticket", "t1")))
        assertEquals(CalendarChange.Resync, CalendarChange.of(RealtimeEvent.ResyncRequired))
    }
}
