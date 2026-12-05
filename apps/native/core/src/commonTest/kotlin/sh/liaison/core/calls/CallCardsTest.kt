// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calls

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The call card both apps draw (ui:call-card), on the server's `cardMetadata` shape. */
class CallCardsTest {
    private fun cardJson(
        status: String = "ended",
        participantIds: List<String> = listOf("me", "u2"),
        inCallIds: List<String> = emptyList(),
        durationSec: Int? = 247,
        hasSummary: Boolean = true,
        transcript: String = "available",
        transcriptionOffAt: String? = null,
        transcriptDocumentId: String? = "doc-transcript",
        summaryDocumentId: String? = "doc-summary",
    ) = """{"type":"call","callId":"c1","status":"$status","startedBy":"u2","startedAt":"2026-11-28T09:00:00.000Z",
        "endedAt":null,"durationSec":${durationSec ?: "null"},
        "participantIds":${participantIds.joinToString(",", "[", "]") { "\"$it\"" }},"inCallIds":${inCallIds.joinToString(",", "[", "]") { "\"$it\"" }},
        "transcriptionOffAt":${transcriptionOffAt?.let { "\"$it\"" } ?: "null"},"hasSummary":$hasSummary,"transcript":"$transcript",
        "transcriptDocumentId":${transcriptDocumentId?.let { "\"$it\"" } ?: "null"},"summaryDocumentId":${summaryDocumentId?.let { "\"$it\"" } ?: "null"}}"""

    @Test
    fun aCardIsReadFromTheMetadataAndNothingElseIsACard() {
        val card = CallCards.cardOfJson(cardJson())!!
        assertEquals("c1", card.callId)
        assertEquals("ended", card.status)
        assertEquals(247L, card.durationSec)
        assertEquals(listOf("me", "u2"), card.participantIds)
        assertEquals("doc-transcript", card.transcriptDocumentId)
        assertNull(CallCards.cardOfJson("""{"type":"agent_turn","callId":"x"}"""))
        assertNull(CallCards.cardOfJson("""{"type":"call"}"""))
        assertNull(CallCards.cardOfJson(null))
        assertNull(CallCards.cardOfJson("not json"))
        val old = CallCards.cardOfJson("""{"type":"call","callId":"c1","status":"weird"}""")!!
        assertEquals("ended", old.status)
        assertNull(old.inCallIds)
        assertFalse(old.hasSummary)
    }

    @Test
    fun aMemberSeesTheDocumentsOnceTheCallIsOver() {
        val v = CallCards.view(CallCards.cardOfJson(cardJson())!!, "me")
        assertEquals(CallCardLine.DURATION, v.line)
        assertEquals("4:07", v.duration)
        assertEquals("doc-transcript", v.transcriptDocumentId)
        assertEquals("doc-summary", v.summaryDocumentId)
        assertFalse(v.membersOnly)
        assertFalse(v.missedIcon)
    }

    @Test
    fun someoneNotInTheCallSeesOnlyTheMembersOnlyLine() {
        val v = CallCards.view(CallCards.cardOfJson(cardJson())!!, "u9")
        assertNull(v.transcriptDocumentId)
        assertNull(v.summaryDocumentId)
        assertTrue(v.membersOnly)
        // Nothing to see: no line either.
        val none = CallCards.view(CallCards.cardOfJson(cardJson(hasSummary = false, transcript = "off"))!!, "u9")
        assertFalse(none.membersOnly)
    }

    @Test
    fun aLiveCallShowsWhoIsInItAndNoDocuments() {
        val v = CallCards.view(CallCards.cardOfJson(cardJson(status = "active", inCallIds = listOf("u2")))!!, "me")
        assertEquals(CallCardLine.IN_PROGRESS, v.line)
        assertEquals(listOf("u2"), v.peopleIds)
        assertNull(v.transcriptDocumentId)
        assertFalse(v.membersOnly)
        assertEquals(CallCardLine.RINGING, CallCards.view(CallCards.cardOfJson(cardJson(status = "ringing"))!!, "me").line)
    }

    @Test
    fun missedAndDeclinedTakeTheMissedIconNotAnAlarm() {
        val missed = CallCards.view(CallCards.cardOfJson(cardJson(status = "missed", durationSec = null))!!, "me")
        assertEquals(CallCardLine.MISSED, missed.line)
        assertTrue(missed.missedIcon)
        assertTrue(CallCards.view(CallCards.cardOfJson(cardJson(status = "declined"))!!, "me").missedIcon)
        assertEquals(CallCardLine.FAILED, CallCards.view(CallCards.cardOfJson(cardJson(status = "failed"))!!, "me").line)
        assertEquals(CallCardLine.TITLE, CallCards.view(CallCards.cardOfJson(cardJson(durationSec = null))!!, "me").line)
    }

    @Test
    fun durationsReadLikeTheWeb() {
        assertEquals("0:05", CallCards.duration(5))
        assertEquals("1:02:03", CallCards.duration(3723))
        assertEquals("0:00", CallCards.duration(-4))
    }

    @Test
    fun transcribedUntilIsPassedThrough() {
        val v = CallCards.view(CallCards.cardOfJson(cardJson(transcriptionOffAt = "2026-11-28T09:02:00.000Z"))!!, "me")
        assertEquals("2026-11-28T09:02:00.000Z", v.transcriptionOffAt)
    }
}
