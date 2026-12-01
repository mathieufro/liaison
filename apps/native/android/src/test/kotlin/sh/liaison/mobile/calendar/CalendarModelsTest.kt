// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calendar

import io.ktor.http.HttpStatusCode
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.calendar.CalendarChange
import sh.liaison.core.calendar.CalendarClient
import sh.liaison.core.calendar.CivilDate
import sh.liaison.core.calendar.EventForm
import sh.liaison.core.calendar.RsvpResponse
import sh.liaison.core.calendar.SeriesScope
import sh.liaison.core.calendar.TimeZones
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json
import sh.liaison.mobile.signInWithPassword

/**
 * The calendar models against a fake server answering the calendar tool routes with the
 * server's shapes, in a pinned zone (Europe/Paris) and clock, across the March DST change.
 */
class CalendarModelsTest {
    private val worlds = mutableListOf<TestWorld>()
    private var offline = false
    private val zone = "Europe/Paris"
    private val now = TimeZones.parseInstant("2026-03-27T10:00:00Z")!!
    private val calls = CopyOnWriteArrayList<Triple<String, JsonObject, String?>>()

    @After
    fun tearDown() = worlds.forEach { it.close() }

    private fun world(setup: (TestWorld) -> Unit = {}): Pair<TestWorld, CalendarClient> {
        val w = TestWorld().also { worlds += it }
        setup(w)
        w.signInWithPassword()
        return w to CalendarClient(w.app.workspace.value!!.connection.api)
    }

    private fun TestWorld.tool(name: String, status: HttpStatusCode = HttpStatusCode.OK, answer: (JsonObject) -> String) {
        server.routes["/api/app-tools/calendar/$name"] = { req ->
            val params = Json.parseToJsonElement(server.bodyOf(req)).jsonObject["params"]?.jsonObject ?: JsonObject(emptyMap())
            calls += Triple(name, params, req.headers["Idempotency-Key"])
            json(answer(params), status)
        }
    }

    private fun calls(name: String) = calls.filter { it.first == name }

    private val standup = """{"eventId":"s1","googleEventId":"g1","calendarId":"c1","title":"Standup","start":{"dateTime":"2026-03-23T08:00:00.000Z","timeZone":"Europe/Paris"},"end":{"dateTime":"2026-03-23T08:15:00.000Z","timeZone":"Europe/Paris"},"allDay":false,"recurrence":["RRULE:FREQ=DAILY;COUNT=10"],"recurringEventId":null,"originalStartTime":null,"status":"confirmed","attendees":[]}"""
    private val lunch = """{"eventId":"e1","calendarId":"c1","title":"Lunch","start":{"dateTime":"2026-03-30T10:00:00.000Z"},"end":{"dateTime":"2026-03-30T11:00:00.000Z"},"allDay":false,"recurrence":null,"recurringEventId":null,"originalStartTime":null,"status":"confirmed","attendees":[]}"""

    private fun TestWorld.lists() {
        tool("list_calendars") { """{"data":[{"id":"c1","name":"Work","color":"#3366ff","accessRole":"owner","selected":true}]}""" }
        tool("list_accounts") { """{"data":[{"id":"a1","connectedAccountId":"k1","identifier":"me@example.com","displayName":null,"ownerType":"user","status":"active","createdAt":"2026-01-01T00:00:00Z"}]}""" }
    }

    private fun model(w: TestWorld, client: CalendarClient) = CalendarModel(client, w.scope, { offline }, null, zone, { now })

    @Test
    fun theMonthWindowIsExpandedAtTheSameWallClockAcrossDst() {
        val (w, client) = world { w ->
            w.lists()
            w.tool("list_events") { """{"data":[$standup,$lunch]}""" }
        }
        val m = model(w, client)
        w.onModel { m.open() }
        eventually(message = "loaded") { m.state.value.rows != null && !m.state.value.loading }
        val p = calls("list_events").first().second
        // The March grid starts Monday Feb 23 at local midnight (CET) and ends after Sunday Apr 5 (CEST).
        assertEquals("2026-02-22T23:00:00.000Z", p["timeMin"]!!.jsonPrimitive.content)
        assertEquals("2026-04-05T22:00:00.000Z", p["timeMax"]!!.jsonPrimitive.content)
        val standups = m.state.value.occurrences.filter { it.eventId == "s1" }
        assertEquals(10, standups.size)
        assertTrue(standups.all { TimeZones.wallClock(it.startMs, zone).minuteOfDay == 9 * 60 })
        assertEquals("Work", m.state.value.calendars!!.single().name)
        assertFalse(m.state.value.noAccount)
    }

    @Test
    fun aFailedLoadIsNeverTheEmptyStateAndRealtimeRefetches() {
        var fail = true
        val (w, client) = world { w ->
            w.lists()
            w.tool("list_events", HttpStatusCode.OK) { if (fail) error("boom") else """{"data":[$lunch]}""" }
        }
        w.server.routes["/api/app-tools/calendar/list_events"]!!.let { ok ->
            w.server.routes["/api/app-tools/calendar/list_events"] = { req -> if (fail) json("""{"error":{"message":"down"}}""", HttpStatusCode.BadGateway) else ok(req) }
        }
        val m = model(w, client)
        w.onModel { m.open() }
        eventually(message = "failed") { m.state.value.failed && !m.state.value.loading }
        assertNull(m.state.value.rows)
        fail = false
        w.onModel { m.onChange(CalendarChange.EventChanged("e1")) }
        eventually(message = "refetched") { m.state.value.rows?.size == 1 && !m.state.value.failed }
    }

    @Test
    fun aMoveOfARecurringEventSendsItsScopeAndKeepsItsKeyAfterNoAnswer() {
        var answer = 502
        val (w, client) = world { w ->
            w.lists()
            w.tool("list_events") { """{"data":[$standup]}""" }
        }
        w.server.routes["/api/app-tools/calendar/update_event"] = { req ->
            val params = Json.parseToJsonElement(w.server.bodyOf(req)).jsonObject["params"]!!.jsonObject
            calls += Triple("update_event", params, req.headers["Idempotency-Key"])
            if (answer == 502) json("""{"error":{"message":"bad gateway"}}""", HttpStatusCode.BadGateway) else json("""{"data":{"eventId":"s1"}}""")
        }
        val m = model(w, client)
        w.onModel { m.open() }
        eventually(message = "loaded") { m.state.value.occurrences.isNotEmpty() }
        val occ = m.state.value.occurrences.first { TimeZones.dateOf(it.startMs, zone) == CivilDate(2026, 3, 30) }
        val start = occ.startMs + 3_600_000L
        w.onModel { m.move(occ, start, start + 15 * 60_000L, SeriesScope.OCCURRENCE, resized = false) }
        eventually(message = "refused") { m.state.value.notice?.kind == CalendarNotice.Kind.MOVE_FAILED && !m.state.value.busy }
        answer = 200
        w.onModel { m.move(occ, start, start + 15 * 60_000L, SeriesScope.OCCURRENCE, resized = false) }
        eventually(message = "moved") { m.state.value.notice?.kind == CalendarNotice.Kind.MOVED }
        val updates = calls("update_event")
        assertEquals(2, updates.size)
        assertEquals(updates[0].third, updates[1].third)
        assertEquals("occurrence", updates[0].second["scope"]!!.jsonPrimitive.content)
        assertEquals("2026-03-30T07:00:00.000Z", updates[0].second["occurrenceStart"]!!.jsonPrimitive.content)
        assertEquals("2026-03-30T08:00:00.000Z", updates[0].second["start"]!!.jsonPrimitive.content)
    }

    // The 30 March occurrence of the standup, moved once to 10:00 Paris (its own row).
    private val changedStandup = """{"eventId":"x1","calendarId":"c1","title":"Standup","start":{"dateTime":"2026-03-30T08:00:00.000Z","timeZone":"Europe/Paris"},"end":{"dateTime":"2026-03-30T08:15:00.000Z","timeZone":"Europe/Paris"},"allDay":false,"recurrence":null,"recurringEventId":"g1","originalStartTime":{"dateTime":"2026-03-30T07:00:00.000Z"},"status":"confirmed","attendees":[{"email":"lin@example.com","responseStatus":"accepted"}]}"""

    @Test
    fun draggingAChangedOccurrenceAsksTheScopeAndAllEventsMovesTheSeriesNotToItsDate() {
        val (w, client) = world { w ->
            w.lists()
            w.tool("list_events") { """{"data":[$standup,$changedStandup]}""" }
            w.tool("update_event") { """{"data":{"eventId":"s1"}}""" }
        }
        val m = model(w, client)
        w.onModel { m.open() }
        eventually(message = "loaded") { m.state.value.occurrences.any { it.eventId == "x1" } }
        val occ = m.state.value.occurrences.single { it.eventId == "x1" }
        assertEquals(SeriesScope.entries.toList(), m.moveScopes(occ))
        // One hour later, All events: the series' first occurrence (23 March 09:00 Paris) moves one hour.
        w.onModel { m.move(occ, occ.startMs + 3_600_000L, occ.endMs + 3_600_000L, SeriesScope.SERIES, resized = false) }
        eventually(message = "moved") { m.state.value.notice?.kind == CalendarNotice.Kind.MOVED }
        val p = calls("update_event").single().second
        assertEquals("x1", p["eventId"]!!.jsonPrimitive.content)
        assertEquals("series", p["scope"]!!.jsonPrimitive.content)
        assertEquals("2026-03-23T09:00:00.000Z", p["start"]!!.jsonPrimitive.content)
        assertEquals("2026-03-23T09:15:00.000Z", p["end"]!!.jsonPrimitive.content)
    }

    @Test
    fun aChangedOccurrenceWhoseSeriesIsNotLoadedNeverOffersAllEvents() {
        val (w, client) = world { w ->
            w.lists()
            w.tool("list_events") { """{"data":[$changedStandup]}""" }
        }
        val m = model(w, client)
        w.onModel { m.open() }
        eventually(message = "loaded") { m.state.value.occurrences.isNotEmpty() }
        val occ = m.state.value.occurrences.single()
        assertEquals(listOf(SeriesScope.OCCURRENCE, SeriesScope.FOLLOWING), m.moveScopes(occ))
        w.onModel { m.move(occ, occ.startMs + 3_600_000L, occ.endMs + 3_600_000L, SeriesScope.SERIES, resized = false) }
        assertTrue(calls("update_event").isEmpty())
    }

    @Test
    fun savingAChangedOccurrenceForAllEventsSendsNoTimesAndEmailsNobodyForATypo() {
        val (w, client) = world { w -> w.tool("update_event") { """{"data":{"eventId":"s1"}}""" } }
        val row = sh.liaison.core.calendar.CalendarJson.decodeFromString(sh.liaison.core.calendar.CalendarEvent.serializer(), changedStandup)
        val edit = EditModel(row, null, EventForm.of(row, zone), client, w.scope, { offline }, { now }, onSaved = {})
        assertFalse(edit.state.value.notify)
        w.onModel {
            edit.edit { it.copy(title = "Standup (new room)") }
            edit.save(SeriesScope.SERIES)
        }
        eventually(message = "saved") { edit.state.value.done }
        val p = calls("update_event").single().second
        assertEquals("series", p["scope"]!!.jsonPrimitive.content)
        assertNull(p["start"])
        assertNull(p["end"])
        assertNull(p["sendUpdates"])
        // A guest added: the toggle turns on by itself and the guests hear of it.
        val again = EditModel(row, null, EventForm.of(row, zone), client, w.scope, { offline }, { now }, onSaved = {})
        w.onModel { again.addAttendees("sam@example.com") }
        assertTrue(again.state.value.notify)
        w.onModel { again.save(SeriesScope.OCCURRENCE) }
        eventually(message = "saved") { again.state.value.done }
        assertEquals("all", calls("update_event").last().second["sendUpdates"]!!.jsonPrimitive.content)
    }

    @Test
    fun endsOnIsTheSeriesOwnDayInItsZone() {
        val (w, client) = world { w -> w.tool("create_event") { """{"data":{"eventId":"n1"}}""" } }
        val auckland = "Pacific/Auckland"
        val form = EventForm.blank(emptyList(), auckland, now, startMs = TimeZones.parseInstant("2026-12-07T20:00:00Z"), calendarId = "c1").copy(title = "Daily")
        val edit = EditModel(null, null, form, client, w.scope, { offline }, { now }, onSaved = {})
        w.onModel {
            edit.setRepeat(sh.liaison.core.calendar.RepeatRule(sh.liaison.core.calendar.RepeatFreq.DAILY, end = sh.liaison.core.calendar.RepeatEnd.Until(CivilDate(2026, 12, 10))))
            edit.save(null)
        }
        eventually(message = "created") { edit.state.value.done }
        assertEquals("RRULE:FREQ=DAILY;UNTIL=20261210T105959Z", calls("create_event").single().second["recurrence"]!!.jsonArray.single().jsonPrimitive.content)
    }

    @Test
    fun anEditRouteRestoredWithoutItsEventLoadsItAndNeverBecomesANewEvent() {
        val (w, client) = world { w -> w.tool("get_event") { """{"data":$lunch}""" } }
        val deps = CalendarDeps(w.app.workspace.value!!, w.scope, { offline }, zone, { now }, client)
        // The route came back after process death: no event screen holds the row.
        assertNull(deps.editor("e1", null, null) {})
        val source = deps.event("e1")
        w.onModel { source.open() }
        eventually(message = "loaded") { source.state.value.row != null }
        val edit = deps.editor("e1", null, null) {}!!
        assertFalse(edit.isNew)
        assertEquals("Lunch", edit.state.value.form.title)
        assertNotNull(deps.editor(null, null, null) {})
    }

    @Test
    fun offlineWritesAreRefusedWithoutARequest() {
        val (w, client) = world { w ->
            w.lists()
            w.tool("list_events") { """{"data":[$lunch]}""" }
        }
        val m = model(w, client)
        w.onModel { m.open() }
        eventually(message = "loaded") { m.state.value.rows != null }
        offline = true
        w.onModel { m.setSelected("c1", false) }
        assertEquals(CalendarNotice.Kind.OFFLINE, m.state.value.notice?.kind)
        assertTrue(calls("set_selected").isEmpty())
        assertTrue(m.state.value.calendars!!.single().selected)
    }

    @Test
    fun aSaveRunsOnceAndAGatedOneIsPending() {
        val (w, client) = world { w -> w.tool("create_event") { """{"data":{"blocked":{"approvalRequestId":"ap1"}}}""" } }
        val form = EventForm.blank(emptyList(), zone, now, calendarId = "c1").copy(title = "Plan")
        var saved = 0
        val edit = EditModel(null, null, form, client, w.scope, { offline }, { now }, onSaved = { saved++ })
        w.onModel {
            edit.save(null)
            edit.save(null)
        }
        eventually(message = "answered") { edit.state.value.done }
        assertEquals(1, calls("create_event").size)
        assertNotNull(calls("create_event").single().third)
        assertEquals(CalendarNotice.Kind.PENDING, edit.state.value.notice?.kind)
        assertEquals("2026-03-27T10:00:00.000Z", calls("create_event").single().second["start"]!!.jsonPrimitive.content)
        assertEquals(1, saved)
    }

    @Test
    fun anEventOpenedFromALinkKeepsItsOccurrenceAndAGoneOneSaysSo() {
        val (w, client) = world { w ->
            w.tool("get_event") { p -> if (p["eventId"]!!.jsonPrimitive.content == "s1") """{"data":$standup}""" else """{"data":null}""" }
            w.tool("respond_to_invitation") { """{"data":{"ok":true}}""" }
        }
        val e = EventModel("s1~20260330T070000Z", client, w.scope, { offline }, null, onChanged = {})
        w.onModel { e.open() }
        eventually(message = "loaded") { e.state.value.event != null && !e.state.value.loading }
        assertEquals("2026-03-30T07:00:00.000Z", e.state.value.event!!.start!!.dateTime)
        w.onModel { e.respond(RsvpResponse.ACCEPTED, SeriesScope.OCCURRENCE) }
        eventually(message = "answered") { calls("respond_to_invitation").isNotEmpty() && !e.state.value.busy }
        assertEquals("2026-03-30T07:00:00.000Z", calls("respond_to_invitation").single().second["occurrenceStart"]!!.jsonPrimitive.content)
        val gone = EventModel("nope", client, w.scope, { offline }, null, onChanged = {})
        w.onModel { gone.open() }
        eventually(message = "gone") { gone.state.value.gone }
    }

    @Test
    fun todayListsWhatIsLeftOfToday() {
        val (w, client) = world { w -> w.tool("list_events") { """{"data":[$standup]}""" } }
        val today = TodayModel(client, w.scope, zone) { TimeZones.parseInstant("2026-03-27T07:30:00Z")!! }
        w.onModel { today.load() }
        eventually(message = "today") { today.items.value != null }
        // 08:30 Paris: today's 09:00 standup is still to come.
        assertEquals(listOf("s1"), today.items.value!!.map { it.occurrence.eventId })
        assertEquals("2026-03-26T23:00:00.000Z", calls("list_events").single().second["timeMin"]!!.jsonPrimitive.content)
    }
}
