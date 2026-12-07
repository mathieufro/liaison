// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import java.time.LocalDate
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.mobile.dashboards.axisString

/** Day labels follow the locale's own day/month order, not a fixed "d MMM". */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class DayLabelTest {
    private val day = LocalDate.of(2026, 8, 31)

    @Test
    fun englishUnitedStatesPutsMonthFirst() {
        assertEquals("Aug 31", dayMonthFormatter(Locale.US).format(day))
    }

    @Test
    fun frenchPutsDayFirst() {
        assertEquals("31 août", dayMonthFormatter(Locale.FRANCE).format(day))
    }

    @Test
    fun dashboardAxisLabelUsesTheSameOrder() {
        assertEquals("Aug 31", axisString("2026-08-31", Locale.US))
        assertEquals("31 août", axisString("2026-08-31", Locale.FRANCE))
    }
}
