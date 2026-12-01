// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The recurrence expansion, the same cases as the shared TS module's tests, and the editor's rule. */
class RecurrenceTest {
    private fun ms(iso: String) = TimeZones.parseInstant(iso)!!
    private fun iso(ms: Long) = TimeZones.isoUtc(ms)

    private fun expand(start: CalendarPoint, end: CalendarPoint, rule: List<String>, from: String, to: String) =
        Recurrence.expand(start, end, rule, ms(from), ms(to))

    @Test
    fun aWeeklyMeetingKeepsItsWallClockAcrossDst() {
        val e = expand(
            CalendarPoint(dateTime = "2026-03-23T09:00:00+01:00", timeZone = "Europe/Paris"),
            CalendarPoint(dateTime = "2026-03-23T10:00:00+01:00", timeZone = "Europe/Paris"),
            listOf("RRULE:FREQ=WEEKLY;BYDAY=MO"),
            "2026-03-20T00:00:00Z", "2026-04-07T00:00:00Z",
        )
        // 09:00 Paris is 08:00Z before the change, 07:00Z after it.
        assertEquals(listOf("2026-03-23T08:00:00.000Z", "2026-03-30T07:00:00.000Z", "2026-04-06T07:00:00.000Z"), e.occurrences.map { iso(it.startMs) })
        assertEquals(3_600_000L, e.occurrences[1].endMs - e.occurrences[1].startMs)
    }

    @Test
    fun countUntilAndExdate() {
        val start = CalendarPoint(dateTime = "2026-01-05T15:00:00Z")
        val end = CalendarPoint(dateTime = "2026-01-05T15:30:00Z")
        assertEquals(3, expand(start, end, listOf("RRULE:FREQ=DAILY;COUNT=3"), "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z").occurrences.size)
        // UNTIL is inclusive; the EXDATE removes one but still counts.
        val until = expand(start, end, listOf("RRULE:FREQ=DAILY;UNTIL=20260108T150000Z", "EXDATE:20260106T150000Z"), "2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z")
        assertEquals(listOf("2026-01-05T15:00:00.000Z", "2026-01-07T15:00:00.000Z", "2026-01-08T15:00:00.000Z"), until.occurrences.map { iso(it.startMs) })
        // COUNT counts from the series' start even when the window begins later.
        val late = expand(start, end, listOf("RRULE:FREQ=DAILY;COUNT=10"), "2026-01-13T00:00:00Z", "2026-02-01T00:00:00Z")
        assertEquals(listOf("2026-01-13T15:00:00.000Z", "2026-01-14T15:00:00.000Z"), late.occurrences.map { iso(it.startMs) })
    }

    @Test
    fun monthlyRulesAndMissingDays() {
        val start = CalendarPoint(dateTime = "2026-01-13T10:00:00Z")
        val end = CalendarPoint(dateTime = "2026-01-13T11:00:00Z")
        val nth = expand(start, end, listOf("RRULE:FREQ=MONTHLY;BYDAY=2TU"), "2026-01-01T00:00:00Z", "2026-04-01T00:00:00Z")
        assertEquals(listOf("2026-01-13", "2026-02-10", "2026-03-10"), nth.occurrences.map { iso(it.startMs).take(10) })
        val last = expand(start, end, listOf("RRULE:FREQ=MONTHLY;BYMONTHDAY=-1"), "2026-01-01T00:00:00Z", "2026-04-01T00:00:00Z")
        assertEquals(listOf("2026-01-31", "2026-02-28", "2026-03-31"), last.occurrences.map { iso(it.startMs).take(10) })
        val the31st = expand(CalendarPoint(dateTime = "2026-01-31T10:00:00Z"), CalendarPoint(dateTime = "2026-01-31T11:00:00Z"), listOf("RRULE:FREQ=MONTHLY"), "2026-01-01T00:00:00Z", "2026-06-01T00:00:00Z")
        assertEquals(listOf("2026-01-31", "2026-03-31", "2026-05-31"), the31st.occurrences.map { iso(it.startMs).take(10) })
    }

    @Test
    fun allDayAndComplexRules() {
        val allDay = expand(CalendarPoint(date = "2026-03-27"), CalendarPoint(date = "2026-03-28"), listOf("RRULE:FREQ=DAILY;COUNT=3"), "2026-03-01T00:00:00Z", "2026-04-01T00:00:00Z")
        assertEquals(listOf("2026-03-27", "2026-03-28", "2026-03-29"), allDay.occurrences.map { CivilDate.ofEpochDay(it.startMs / DAY_MS).iso })
        assertTrue(expand(CalendarPoint(date = "2026-03-27"), CalendarPoint(date = "2026-03-28"), listOf("RRULE:FREQ=MONTHLY;BYSETPOS=1"), "2026-03-01T00:00:00Z", "2026-04-01T00:00:00Z").complex)
    }

    @Test
    fun theEditorsRuleRoundTrips() {
        val rule = RepeatRule(RepeatFreq.WEEKLY, 2, listOf("FR", "MO"), RepeatEnd.Until(CivilDate(2026, 6, 30)))
        val line = rule.build(allDay = false, zone = "UTC")!!
        assertEquals(listOf("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;UNTIL=20260630T235959Z"), line)
        assertEquals(rule.copy(byDay = listOf("MO", "FR")), RepeatRule.parse(line, "UTC"))
        assertEquals(listOf("RRULE:FREQ=DAILY;COUNT=5"), RepeatRule(RepeatFreq.DAILY, end = RepeatEnd.Count(5)).build(true, "Europe/Paris"))
        assertEquals(RepeatRule.NONE, RepeatRule.parse(null, null))
        assertNull(RepeatRule.parse(listOf("RRULE:FREQ=MONTHLY;BYDAY=2TU"), null))
        assertNull(RepeatRule.parse(listOf("EXDATE:20260101T000000Z"), null))
        assertEquals(listOf("RRULE:FREQ=DAILY", "EXDATE:20260101T000000Z"), RepeatRule.withRule(listOf("RRULE:FREQ=WEEKLY", "EXDATE:20260101T000000Z"), listOf("RRULE:FREQ=DAILY")))
        assertEquals(emptyList(), RepeatRule.withRule(listOf("RRULE:FREQ=WEEKLY"), null))
    }

    @Test
    fun endsOnIsTheSeriesOwnDayNotUtcMidnight() {
        val until = RepeatRule(RepeatFreq.DAILY, end = RepeatEnd.Until(CivilDate(2026, 12, 10)))
        // East of UTC: a daily 09:00 series in Auckland (UTC+13) ending 10 Dec stops after 10 Dec 09:00.
        val auckland = "Pacific/Auckland"
        val east = until.build(false, auckland)!!
        assertEquals(listOf("RRULE:FREQ=DAILY;UNTIL=20261210T105959Z"), east)
        val eastDays = expand(CalendarPoint(dateTime = "2026-12-07T20:00:00Z", timeZone = auckland), CalendarPoint(dateTime = "2026-12-07T21:00:00Z", timeZone = auckland), east, "2026-12-01T00:00:00Z", "2026-12-20T00:00:00Z")
        assertEquals(listOf("2026-12-08", "2026-12-09", "2026-12-10"), eastDays.occurrences.map { TimeZones.dateOf(it.startMs, auckland).iso })
        // West of UTC: an 18:00 series in Los Angeles keeps its occurrence on the end day (02:00Z the next day).
        val la = "America/Los_Angeles"
        val west = until.build(false, la)!!
        assertEquals(listOf("RRULE:FREQ=DAILY;UNTIL=20261211T075959Z"), west)
        val westDays = expand(CalendarPoint(dateTime = "2026-12-09T02:00:00Z", timeZone = la), CalendarPoint(dateTime = "2026-12-09T03:00:00Z", timeZone = la), west, "2026-12-01T00:00:00Z", "2026-12-20T00:00:00Z")
        assertEquals(listOf("2026-12-08", "2026-12-09", "2026-12-10"), westDays.occurrences.map { TimeZones.dateOf(it.startMs, la).iso })
        // The editor reads the end back as the same day in the series' zone.
        assertEquals(until, RepeatRule.parse(east, auckland))
        assertEquals(until, RepeatRule.parse(west, la))
        // An older rule cut at UTC midnight shows the day it really ends on there.
        assertEquals(RepeatEnd.Until(CivilDate(2026, 12, 11)), RepeatRule.parse(listOf("RRULE:FREQ=DAILY;UNTIL=20261210T235959Z"), auckland)?.end)
        // All-day series keep the date.
        assertEquals(listOf("RRULE:FREQ=DAILY;UNTIL=20261210"), until.build(true, auckland))
        assertEquals(until, RepeatRule.parse(listOf("RRULE:FREQ=DAILY;UNTIL=20261210"), auckland))
    }
}
