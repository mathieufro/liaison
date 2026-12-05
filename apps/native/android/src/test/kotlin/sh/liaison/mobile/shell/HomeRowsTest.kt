// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.routing.Destination
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.mobile.home.FeedRow
import sh.liaison.mobile.home.HomeActions
import sh.liaison.mobile.designsystem.LiaisonTheme
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale

/**
 * Home rows (P2W-2): the app as people name it, never its id, and every time through one
 * formatter, relative as on iOS and the web ("19 minutes ago", "yesterday"), whatever ISO
 * shape the app that raised the item wrote. Never the raw text.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class HomeRowsTest {
    @get:Rule
    val compose = createComposeRule()

    private val now = Instant.parse("2026-11-28T10:00:00Z")
    private val utc = ZoneOffset.UTC

    private fun rel(iso: String) = relativeTime(iso, now, utc, Locale.US)

    @Test
    fun everyIsoShapeReadsAsARelativeTime() {
        assertEquals("19 minutes ago", rel("2026-11-28T09:41:00Z"))
        assertEquals("19 minutes ago", rel("2026-11-28T09:40:59.123456Z"))
        assertEquals("2 hours ago", rel("2026-11-28T08:00:00+00:00"))
        assertEquals("2 hours ago", rel("2026-11-28T09:00:00+01:00"))
        assertEquals("2 hours ago", rel("2026-11-28T08:00:00"))
        assertEquals("yesterday", rel("2026-11-27T08:00:00Z"))
        assertEquals("14 hours ago", rel("2026-11-27T20:00:00Z"))
        assertEquals("today", rel("2026-11-28"))
        assertEquals("4 days ago", rel("2026-11-24"))
        assertEquals("now", rel("2026-11-28T09:59:40Z"))
    }

    @Test
    fun anOldOrUnreadableTimeIsNeverShownRaw() {
        val old = rel("2026-10-01T00:00:00Z")
        assertTrue(old, old.isNotEmpty() && !old.contains("2026-10-01"))
        assertEquals("", rel("soon"))
        assertEquals("", rel(""))
    }

    @Test
    fun homeShowsTheAppsNameAndARelativeTime() {
        val rows = listOf(
            AttentionRow("a1", "Ticket 381 is waiting", "tickets", "2026-11-28T09:41:00Z", Destination.Home),
            AttentionRow("a2", "Claire mentioned you", "kernel", "2026-11-28", Destination.Home),
            AttentionRow("a3", "A new comment on the post", "social", "2026-11-27T08:00:00.5Z", Destination.Home),
            AttentionRow("a4", "Stock is low", "stock_watch-pro", "2026-11-28T08:00:00+00:00", Destination.Home),
        )
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CompositionLocalProvider(LocalNow provides now, LocalZone provides utc) {
                    val none = HomeActions({}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {}, {}, {})
                    androidx.compose.foundation.layout.Column { for (row in rows) FeedRow(row, none) }
                }
            }
        }
        for (name in listOf("Tickets", "Workspace", "Social", "Stock watch pro")) compose.onNodeWithText(name).assertExists()
        for (id in listOf("tickets", "kernel", "social", "stock_watch-pro")) {
            assertTrue("no raw app id $id", compose.onAllNodesWithText(id).fetchSemanticsNodes().isEmpty())
        }
        compose.onNodeWithText("19 minutes ago").assertExists()
        compose.onNodeWithText("yesterday").assertExists()
        assertTrue("no raw date", compose.onAllNodesWithText("2026-11-28").fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun aTimeTodayFollowsTheLocaleHourCycle() {
        // P8 walk: Chats and Home printed "15:36" on an en-US phone while Tickets said "3:36 PM".
        val later = "2026-11-28T15:36:00Z"
        assertEquals(true, relativeTime(later, now, utc, Locale.US).let { it.startsWith("3:36") && it.contains("PM") })
        assertEquals("15:36", relativeTime(later, now, utc, Locale.FRANCE))
    }

    @Test
    fun aMessageTimeFollowsTheLocaleHourCycle() {
        // P8 walk, second run: thread messages still said "21:45" under a list that said "9:45 PM".
        val at = "2026-11-28T21:45:00Z"
        assertEquals(true, sh.liaison.mobile.threads.clockTime(at, utc, Locale.US).let { it.startsWith("9:45") && it.contains("PM") })
        assertEquals("21:45", sh.liaison.mobile.threads.clockTime(at, utc, Locale.FRANCE))
    }

    @Test
    fun aPostgresTimestampReadsLikeIso() {
        // Routes reading rows with raw SQL send Postgres text, not ISO.
        assertEquals("19 minutes ago", rel("2026-11-28 09:41:00.000+00"))
    }
    @Test
    fun anApprovalCardTimeReadsInTheDevicesWordsAndHourCycle() {
        // P8-F32: the Home approval card said "Last message: 2026-12-02 19:15" as the server wrote it.
        val paris = java.time.ZoneId.of("Europe/Paris")
        val line = "Last message: 2026-12-02T19:15+01:00"
        val label: (String) -> String = { "Dernier message : $it" }
        val twelve = sh.liaison.core.approvals.SummaryLines.localTimes(line, sh.liaison.mobile.agent.summaryTimes(Locale.US, paris, false, label))
        assertTrue(twelve, twelve.startsWith("Dernier message : ") && twelve.contains("7:15") && twelve.contains("PM") && "2026-12-02" !in twelve)
        val day = sh.liaison.core.approvals.SummaryLines.localTimes(line, sh.liaison.mobile.agent.summaryTimes(Locale.US, paris, true, label))
        assertTrue(day, day.contains("19:15") && "PM" !in day)
        // An older card's bare time is UTC, as the web reads it.
        assertEquals(day, sh.liaison.core.approvals.SummaryLines.localTimes("Last message: 2026-12-02 18:15", sh.liaison.mobile.agent.summaryTimes(Locale.US, paris, true, label)))
    }
}
