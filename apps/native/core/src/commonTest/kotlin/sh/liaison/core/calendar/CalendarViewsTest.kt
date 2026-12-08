// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Occurrences, the agenda, the grids and Today, laid out in a pinned zone across DST. */
class CalendarViewsTest {
    private val paris = "Europe/Paris"
    private fun ms(iso: String) = TimeZones.parseInstant(iso)!!
    private fun timed(id: String, from: String, to: String, title: String = id, zone: String? = null) =
        CalendarEvent(eventId = id, calendarId = "c1", title = title, start = CalendarPoint(dateTime = from, timeZone = zone), end = CalendarPoint(dateTime = to, timeZone = zone))

    private val series = CalendarEvent(
        eventId = "s1", googleEventId = "g1", calendarId = "c1", title = "Standup",
        start = CalendarPoint(dateTime = "2026-03-23T09:00:00+01:00", timeZone = paris),
        end = CalendarPoint(dateTime = "2026-03-23T09:15:00+01:00", timeZone = paris),
        recurrence = listOf("RRULE:FREQ=DAILY"),
    )

    @Test
    fun oneMeetingOnTwoCalendarsKeepsTwoKeysAndOneMeetingKey() {
        // A recurring invitation synced on the person's own calendar and on a team calendar: the
        // same event id (Google's) on both. A list keyed by occurrence must not see a duplicate.
        val own = series.copy(eventId = "g1", calendarId = "own")
        val team = series.copy(eventId = "g1", calendarId = "team")
        val occ = CalendarViews.expand(listOf(own, team), ms("2026-03-24T00:00:00Z"), ms("2026-03-25T00:00:00Z"))
        assertEquals(2, occ.size)
        assertEquals(2, occ.map { it.key }.toSet().size)
        assertEquals(1, occ.map { it.meetingKey }.toSet().size)
    }

    @Test
    fun exceptionsReplaceTheirOccurrence() {
        val moved = timed("x1", "2026-03-25T11:00:00+01:00", "2026-03-25T11:15:00+01:00", "Standup (moved)").copy(recurringEventId = "g1", originalStartTime = CalendarPoint(dateTime = "2026-03-25T08:00:00Z"))
        val cancelled = CalendarEvent(eventId = "x2", calendarId = "c1", recurringEventId = "g1", status = "cancelled", originalStartTime = CalendarPoint(dateTime = "2026-03-26T08:00:00Z"))
        val occ = CalendarViews.expand(listOf(series, moved, cancelled), ms("2026-03-24T00:00:00Z"), ms("2026-03-28T00:00:00Z"))
        assertEquals(listOf("s1", "x1", "s1"), occ.map { it.eventId })
        assertEquals("s1~20260324T080000Z", occ[0].linkId)
        assertEquals("x1", occ[1].linkId)
        assertTrue(occ[0].seriesOccurrence)
    }

    @Test
    fun theAgendaListsDaysThatHoldSomethingAcrossDst() {
        val allDay = CalendarEvent(eventId = "a", calendarId = "c1", title = "Off", allDay = true, start = CalendarPoint(date = "2026-03-29"), end = CalendarPoint(date = "2026-03-30"))
        val occ = CalendarViews.expand(listOf(series, allDay), ms("2026-03-28T00:00:00Z"), ms("2026-03-31T00:00:00Z"))
        val days = CalendarViews.agenda(occ, paris)
        assertEquals(listOf("2026-03-28", "2026-03-29", "2026-03-30"), days.map { it.date.iso })
        // The all-day row comes first on its day; the standup is at 09:00 local on both sides of the change.
        assertEquals(listOf("a", "s1"), days[1].occurrences.map { it.eventId })
        val times = days.map { d -> d.occurrences.last().let { TimeZones.wallClock(it.startMs, paris).minuteOfDay } }
        assertEquals(listOf(540, 540, 540), times)
        // An all-day event stays on its date west of UTC too.
        assertEquals(CivilDate(2026, 3, 29), occ.first { it.eventId == "a" }.days("America/Los_Angeles").first)
    }

    @Test
    fun theTimeGridPlacesByWallClockOnDstDays() {
        val ten = timed("t", "2026-03-29T08:00:00Z", "2026-03-29T09:00:00Z") // 10:00-11:00 CEST
        val over = timed("u", "2026-03-29T08:30:00Z", "2026-03-29T09:30:00Z")
        val blocks = CalendarViews.dayColumns(CivilDate(2026, 3, 29), CalendarViews.expand(listOf(ten, over), ms("2026-03-28T00:00:00Z"), ms("2026-03-31T00:00:00Z")), paris)
        assertEquals(listOf(600 to 660, 630 to 690), blocks.map { it.startMinute to it.endMinute })
        assertEquals(listOf(0 to 2, 1 to 2), blocks.map { it.column to it.columns })
        // A night event drawn on both days.
        val night = timed("n", "2026-03-29T20:00:00Z", "2026-03-30T00:00:00Z") // 22:00-02:00
        val occ = CalendarViews.expand(listOf(night), ms("2026-03-28T00:00:00Z"), ms("2026-04-01T00:00:00Z"))
        assertEquals(1320 to 1440, CalendarViews.dayColumns(CivilDate(2026, 3, 29), occ, paris).single().let { it.startMinute to it.endMinute })
        assertEquals(0 to 120, CalendarViews.dayColumns(CivilDate(2026, 3, 30), occ, paris).single().let { it.startMinute to it.endMinute })
    }

    @Test
    fun theMonthGridAndItsLanes() {
        val weeks = CalendarViews.monthGrid(CivilDate(2026, 3, 1))
        assertEquals(CivilDate(2026, 2, 23), weeks.first().first())
        assertEquals(6, weeks.size)
        val trip = CalendarEvent(eventId = "trip", calendarId = "c1", allDay = true, start = CalendarPoint(date = "2026-03-27"), end = CalendarPoint(date = "2026-04-01"))
        val occ = CalendarViews.expand(listOf(trip), ms("2026-03-01T00:00:00Z"), ms("2026-04-30T00:00:00Z"))
        val seg = CalendarViews.weekSegments(weeks[4], occ, paris).single()
        assertEquals(4 to 6, seg.startCol to seg.endCol)
        assertTrue(seg.continuesRight)
        assertEquals(CalendarViews.weekOf(CivilDate(2026, 3, 29)).first(), CivilDate(2026, 3, 23))
    }

    @Test
    fun todayListsWhatIsLeft() {
        val now = ms("2026-03-29T10:00:00Z") // 12:00 Paris
        val done = timed("done", "2026-03-29T07:00:00Z", "2026-03-29T08:00:00Z")
        val now1 = timed("now", "2026-03-29T09:30:00Z", "2026-03-29T10:30:00Z")
        val later = timed("later", "2026-03-29T15:00:00Z", "2026-03-29T16:00:00Z")
        val tomorrow = timed("tomorrow", "2026-03-30T08:00:00Z", "2026-03-30T09:00:00Z")
        val allDay = CalendarEvent(eventId = "off", calendarId = "c1", allDay = true, start = CalendarPoint(date = "2026-03-29"), end = CalendarPoint(date = "2026-03-30"))
        val (from, to) = CalendarViews.todayWindow(now, "Europe/Paris")
        assertEquals(ms("2026-03-28T23:00:00Z") to ms("2026-03-29T22:00:00Z"), from to to)
        val occ = CalendarViews.expand(listOf(done, now1, later, tomorrow, allDay), from, to)
        assertEquals(listOf("off", "now", "later"), CalendarViews.today(occ, now, "Europe/Paris").map { it.occurrence.eventId })
    }

    @Test
    fun todayListsAMeetingSeenThroughTwoCalendarsOnce() {
        val now = ms("2026-03-29T10:00:00Z")
        val mine = timed("comex", "2026-03-29T15:00:00Z", "2026-03-29T16:00:00Z")
        val shared = mine.copy(calendarId = "c2")
        val (from, to) = CalendarViews.todayWindow(now, "Europe/Paris")
        val occ = CalendarViews.expand(listOf(mine, shared), from, to)
        assertEquals(2, occ.size)
        assertEquals(listOf("comex"), CalendarViews.today(occ, now, "Europe/Paris").map { it.occurrence.eventId })
    }

    @Test
    fun todayListsAOneOffInvitationSeenThroughTwoCalendarsOnce() {
        // Each calendar's copy of a one-off invitation is its own row (its own event id) under one Google id.
        val now = ms("2026-03-29T10:00:00Z")
        val mine = timed("row-a", "2026-03-29T15:00:00Z", "2026-03-29T16:00:00Z", title = "Comex").copy(googleEventId = "g-comex")
        val shared = mine.copy(eventId = "row-b", calendarId = "c2")
        val (from, to) = CalendarViews.todayWindow(now, "Europe/Paris")
        val occ = CalendarViews.expand(listOf(mine, shared), from, to)
        assertEquals(2, occ.size)
        assertEquals(listOf("Comex"), CalendarViews.today(occ, now, "Europe/Paris").map { it.occurrence.title })
    }

    @Test
    fun todayKeepsTwoMeetingsWithoutAGoogleIdApart() {
        val now = ms("2026-03-29T10:00:00Z")
        val a = timed("row-a", "2026-03-29T15:00:00Z", "2026-03-29T16:00:00Z", title = "Comex")
        val b = a.copy(eventId = "row-b", calendarId = "c2")
        val (from, to) = CalendarViews.todayWindow(now, "Europe/Paris")
        assertEquals(2, CalendarViews.today(CalendarViews.expand(listOf(a, b), from, to), now, "Europe/Paris").size)
    }

    @Test
    fun aMasterWithAComplexRuleShowsItsOwnOccurrence() {
        val complex = series.copy(recurrence = listOf("RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO"))
        val occ = CalendarViews.expand(listOf(complex), ms("2026-03-01T00:00:00Z"), ms("2026-04-01T00:00:00Z")).single()
        assertTrue(occ.recurrenceComplex)
        assertNull(EventLink.parse(occ.linkId).second)
    }
}
