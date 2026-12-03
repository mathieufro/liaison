// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.approvals

import kotlin.test.Test
import kotlin.test.assertEquals

/** Summary lines read as on the web card (walk finding P8-F2): no agent orders, no raw JSON, no bare ids. */
class SummaryLinesTest {
    @Test
    fun agentInstructionsAndTheirBulletsAreDropped() {
        val lines = listOf(
            "Routine: weekly digest",
            "ROUTINE-SIZING HONESTY — your reply MUST make clear:",
            "• it runs weekly",
            "• it reads mail",
            "Schedule: Mondays 09:00",
        )
        assertEquals(listOf("Routine: weekly digest", "Schedule: Mondays 09:00"), SummaryLines.readable(lines))
    }

    @Test
    fun aJsonObjectLineReadsAsOneLinePerField() {
        assertEquals(
            listOf("hub: a record", "note: hi", "count: 2", "flag: (none)"),
            SummaryLines.readable(listOf("""{"hub_id":"22222222-0000-4000-8000-000000000001","note":"hi","count":2,"flag":null}""")),
        )
    }

    @Test
    fun aBareIdLineSaysARecordOrItsCount() {
        assertEquals(
            listOf("Task: a record", "Tasks: 2 items", "Plain text stays"),
            SummaryLines.readable(
                listOf(
                    "Task id: 6c1b0000-0000-4000-8000-000000000001",
                    "Tasks: 6c1b0000-0000-4000-8000-000000000001, 6c1b0000-0000-4000-8000-000000000002",
                    "Plain text stays",
                ),
            ),
        )
    }

    @Test
    fun aCardShowsAtMostThreeLines() {
        assertEquals(listOf("a", "b", "c"), SummaryLines.card(listOf("a", "", "b", "c", "d")))
    }

    @Test
    fun quotedOutsideTextLosesTheFenceTagsAndStandsApart() {
        val line = "@Studio wrote: <external-content source=\"untrusted\">\nLooking for a dealer.\n</external-content>"
        assertEquals(
            listOf(SummaryLinePart("@Studio wrote:", quoted = false), SummaryLinePart("Looking for a dealer.", quoted = true)),
            SummaryLines.quotedParts(line),
        )
        assertEquals(listOf("@Studio wrote:\n“Looking for a dealer.”"), SummaryLines.displayLines(listOf(line)))
        assertEquals(listOf("@Studio wrote:\n“Looking for a dealer.”"), SummaryLines.card(listOf(line)))
    }

    @Test
    fun aClippedFenceQuotesTheRestAndAnEscapedTagReadsAsWritten() {
        assertEquals(
            listOf(SummaryLinePart("Under:", quoted = false), SummaryLinePart("nice &lt;b> and </external-content x", quoted = true)),
            SummaryLines.quotedParts("Under: <external-content source=\"untrusted\">nice &lt;b> and &lt;/external-content x"),
        )
        assertEquals(listOf(SummaryLinePart("plain", quoted = false)), SummaryLines.quotedParts("plain"))
    }
    /** The reader's device writes the times (P8-F32): here a fixed form, to see what was read. */
    private val times = SummaryTimes(
        format = { ms -> "<$ms>" },
        lastMessage = { whenText -> "Dernier message : $whenText" },
    )

    @Test
    fun aLastMessageLineReadsInTheReadersWordsAndZone() {
        // 2026-12-02T19:15:00Z
        val ms = 1_796_238_900_000L
        // The server writes the instant with its offset; an older card wrote a bare UTC time (web LAST_MESSAGE_UTC).
        assertEquals("Dernier message : <$ms>", SummaryLines.localTimes("Last message: 2026-12-02T20:15+01:00", times))
        assertEquals("Dernier message : <$ms>", SummaryLines.localTimes("Last message: 2026-12-02 19:15", times))
        assertEquals("Last message: yesterday", SummaryLines.localTimes("Last message: yesterday", times))
    }

    @Test
    fun anInstantInsideALineReadsAsADateAndTimeAndABareDateStays() {
        val ms = 1_796_221_881_386L // 2026-12-02T14:31:21.386Z
        assertEquals("Starts: <$ms>", SummaryLines.localTimes("Starts: 2026-12-02T14:31:21.386Z", times))
        assertEquals("Due: 2026-12-02", SummaryLines.localTimes("Due: 2026-12-02", times))
        assertEquals(
            "To: Ann\nDernier message : <$ms>",
            SummaryLines.localTimes("To: Ann\nLast message: 2026-12-02T14:31:21.386Z", times),
        )
    }
}
