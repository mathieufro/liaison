// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Zone arithmetic across the daylight-saving changes, with the web's gap and overlap rules. */
class CalendarTimeTest {
    private val paris = "Europe/Paris"
    private val ny = "America/New_York"
    private fun ms(iso: String) = TimeZones.parseInstant(iso)!!

    @Test
    fun civilDatesRoundTrip() {
        val d = CivilDate(2024, 2, 29)
        assertEquals(d, CivilDate.ofEpochDay(d.epochDay))
        assertEquals(CivilDate(2024, 3, 1), d.plusDays(1))
        assertEquals(4, d.weekday) // Thursday
        assertEquals(CivilDate(1969, 12, 31), CivilDate.ofEpochDay(-1))
        assertEquals(CivilDate(2025, 2, 28), CivilDate(2025, 1, 31).plusMonths(1))
        assertEquals(null, CivilDate.parse("2025-02-30"))
    }

    @Test
    fun wallClockAndInstantAgreeAcrossDst() {
        // Paris springs forward on 2026-03-29 at 02:00 (+01:00 -> +02:00).
        assertEquals(ms("2026-03-28T08:00:00Z"), TimeZones.instantOf(WallTime(2026, 3, 28, 9, 0), paris))
        assertEquals(ms("2026-03-29T07:00:00Z"), TimeZones.instantOf(WallTime(2026, 3, 29, 9, 0), paris))
        // A time in the gap reads with the offset before it: 02:30 is 03:30 CEST.
        assertEquals(ms("2026-03-29T01:30:00Z"), TimeZones.instantOf(WallTime(2026, 3, 29, 2, 30), paris))
        // A repeated time (fall back 2026-10-25 03:00 -> 02:00) is its first instance.
        assertEquals(ms("2026-10-25T00:30:00Z"), TimeZones.instantOf(WallTime(2026, 10, 25, 2, 30), paris))
        assertEquals(WallTime(2026, 11, 1, 1, 30), TimeZones.wallClock(ms("2026-11-01T05:30:00Z"), ny))
        assertEquals("2026-03-29T09:00:00+02:00", TimeZones.isoIn(ms("2026-03-29T07:00:00Z"), paris))
        assertEquals("2026-03-29T07:00:00.000Z", TimeZones.isoUtc(ms("2026-03-29T07:00:00Z")))
        assertTrue(TimeZones.isValid(paris))
        assertFalse(TimeZones.isValid("Not/AZone"))
        // An unknown zone reads as UTC.
        assertEquals(ms("2026-03-29T09:00:00Z"), TimeZones.instantOf(WallTime(2026, 3, 29, 9, 0), "Not/AZone"))
    }

    @Test
    fun aDstDayIsShorterOrLonger() {
        val spring = TimeZones.startOfDay(CivilDate(2026, 3, 30), paris) - TimeZones.startOfDay(CivilDate(2026, 3, 29), paris)
        val fall = TimeZones.startOfDay(CivilDate(2026, 10, 26), paris) - TimeZones.startOfDay(CivilDate(2026, 10, 25), paris)
        assertEquals(23 * 3_600_000L, spring)
        assertEquals(25 * 3_600_000L, fall)
    }
}
