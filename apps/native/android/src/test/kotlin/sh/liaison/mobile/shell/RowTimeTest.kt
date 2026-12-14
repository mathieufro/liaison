// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Locale

/** The chats, mail and ticket rows share one short time: time today, Yesterday, weekday, then the day. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class RowTimeTest {
    private val today = LocalDate.parse("2026-11-28") // a Saturday
    private fun row(iso: String, locale: Locale = Locale.US) = rowTime(Instant.parse(iso), ZoneOffset.UTC, today, locale)

    @Test
    fun aRowSaysTheTimeTodayThenYesterdayThenTheWeekdayThenTheDay() {
        assertTrue(row("2026-11-28T15:36:00Z").let { it.startsWith("3:36") && it.contains("PM") })
        assertEquals("15:36", row("2026-11-28T15:36:00Z", Locale.FRANCE))
        assertEquals("Yesterday", row("2026-11-27T09:00:00Z"))
        assertEquals("Hier", row("2026-11-27T09:00:00Z", Locale.FRANCE))
        assertEquals("Mon", row("2026-11-23T09:00:00Z"))
        assertEquals("Nov 21", row("2026-11-21T09:00:00Z"))
        assertEquals("Nov 21, 2025", row("2025-11-21T09:00:00Z"))
    }
}
