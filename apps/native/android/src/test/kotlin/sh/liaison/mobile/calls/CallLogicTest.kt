// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.calls.RingParse
import sh.liaison.calls.RingPayloads
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetCallTranscriptData

/** The calls rules the screens share, on the server's own shapes (web thread-calls.ts, CallCard, call-status). */
class CallLogicTest {
    private val me = "me"
    private val ada = CallPerson(me, "Ada Lovelace")
    private val claire = CallPerson("u2", "Claire Martin")
    private val tomas = CallPerson("u3", "Tomas Weber")
    private val agent = CallPerson("a1", "Support", agent = true)

    @Test
    fun aCardIsReadFromTheServersMetadataAndNothingElseIsACard() {
        val card = CallLogic.card(CallFx.meta(CallFx.cardJson()))!!
        assertEquals(CallFx.CALL, card.callId)
        assertEquals(CallStatus.ENDED, card.status)
        assertEquals(247L, card.durationSec)
        assertEquals(listOf("me", "u2"), card.participantIds)
        assertEquals(emptyList<String>(), card.inCallIds)
        assertTrue(card.hasSummary)
        assertEquals("available", card.transcript)
        assertNull(CallLogic.card(CallFx.meta("""{"type":"agent_turn","callId":"x"}""")))
        assertNull(CallLogic.card(CallFx.meta("""{"type":"call"}""")))
        assertNull(CallLogic.card(null))
        // An older card without fields still reads.
        val old = CallLogic.card(CallFx.meta("""{"type":"call","callId":"c1"}"""))!!
        assertEquals(CallStatus.ENDED, old.status)
        assertNull(old.inCallIds)
        assertFalse(old.hasSummary)
    }

    @Test
    fun aCallNeedsAnotherHumanAndAConversation() {
        assertTrue(CallLogic.canCall(CallableThread("thread", false, listOf(ada, claire)), me))
        assertTrue("an agent_chat with a person", CallLogic.canCall(CallableThread("agent_chat", false, listOf(ada, claire, agent)), me))
        assertFalse("an agent DM", CallLogic.canCall(CallableThread("agent_chat", false, listOf(ada, agent)), me))
        assertFalse("just me", CallLogic.canCall(CallableThread("thread", false, listOf(ada)), me))
        assertFalse("a hidden anchor thread", CallLogic.canCall(CallableThread("thread", true, listOf(ada, claire)), me))
        assertFalse("a routine thread", CallLogic.canCall(CallableThread("routine", false, listOf(ada, claire)), me))
        assertFalse(CallLogic.isGroup(CallableThread("thread", false, listOf(ada, claire, agent)), me))
        assertTrue(CallLogic.isGroup(CallableThread("thread", false, listOf(ada, claire, tomas)), me))
        assertEquals(listOf(claire), CallLogic.otherHumans(listOf(ada, claire, agent), me))
    }

    @Test
    fun theControlStateHidesWhereTheServerWouldRefuse() {
        val group = CallableThread("thread", false, listOf(ada, claire, tomas))
        assertFalse("capability off", callEntryState(false, group, me, null, false).visible)
        assertFalse("already in this call", callEntryState(true, group, me, null, true).visible)
        val s = callEntryState(true, group, me, null, false)
        assertTrue(s.visible)
        assertTrue(s.group)
        assertEquals(listOf(claire, tomas), s.others)
    }

    @Test
    fun theJoinBarShowsOnlyAGroupsRunningCallWithoutThisDevice() {
        val group = CallableThread("thread", false, listOf(ada, claire, tomas))
        val live = LiveCall(CallFx.CALL, CallFx.THREAD, CallStatus.ACTIVE, listOf("u2"))
        assertEquals(listOf(claire), joinBarPeople(callEntryState(true, group, me, live, false), group.people))
        assertNull("no call", joinBarPeople(callEntryState(true, group, me, null, false), group.people))
        assertNull("this device is in it", joinBarPeople(callEntryState(true, group, me, live, true), group.people))
        val oneToOne = CallableThread("thread", false, listOf(ada, claire))
        assertNull("a 1:1 has no bar", joinBarPeople(callEntryState(true, oneToOne, me, live, false), oneToOne.people))
    }

    @Test
    fun theLiveCallIsTheLatestEventElseTheCard() {
        val liveCard = CallLogic.card(CallFx.meta(CallFx.cardJson(status = "active", inCallIds = listOf("u2", "u3"), durationSec = null)))
        val fromCard = CallLogic.liveCall(CallFx.THREAD, null, liveCard)!!
        assertEquals(listOf("u2", "u3"), fromCard.participantIds)
        val ended = CallLogic.event("ended", CallFx.eventData(CallFx.eventJson(status = "active")))!!
        assertNull("an ended event wins over the stale live card", CallLogic.liveCall(CallFx.THREAD, ended, liveCard))
        val started = CallLogic.event("started", CallFx.eventData(CallFx.eventJson(status = "ringing")))!!
        assertEquals("the starter while no card yet", listOf("u2"), CallLogic.liveCall(CallFx.THREAD, started, null)!!.participantIds)
        assertNull(CallLogic.liveCall(CallFx.THREAD, null, CallLogic.card(CallFx.meta(CallFx.cardJson()))))
    }

    @Test
    fun eventsAreReadDefensively() {
        val e = CallLogic.event("updated", CallFx.eventData(CallFx.eventJson(transcription = false, offAt = "2026-11-28T09:02:00.000Z", joined = "me:dev2", joinedAtMs = 1_700_000_000_500)))!!
        assertFalse(e.transcription)
        assertEquals("me:dev2", e.joinedIdentity)
        assertEquals(1_700_000_000_500L, e.joinedAtMs)
        assertNull(CallLogic.event("updated", CallFx.eventData("""{"callId":"c"}""")))
        assertNull("unknown status", CallLogic.event("updated", CallFx.eventData("""{"callId":"c","threadId":"t","status":"weird"}""")))
    }

    @Test
    fun aNewerDeviceOfThisPersonTakesTheRecordingOver() {
        val newer = CallLogic.event("updated", CallFx.eventData(CallFx.eventJson(joined = "me:dev2", joinedAtMs = 2_000)))!!
        val older = CallLogic.event("updated", CallFx.eventData(CallFx.eventJson(joined = "me:dev2", joinedAtMs = 500)))!!
        val someoneElse = CallLogic.event("updated", CallFx.eventData(CallFx.eventJson(joined = "u2:dev9", joinedAtMs = 2_000)))!!
        assertTrue(CallLogic.otherDeviceTookOver("me:dev1", 1_000, newer))
        assertFalse("a late event about an older device", CallLogic.otherDeviceTookOver("me:dev1", 1_000, older))
        assertFalse(CallLogic.otherDeviceTookOver("me:dev1", 1_000, someoneElse))
        assertFalse("this very device", CallLogic.otherDeviceTookOver("me:dev2", 1_000, newer))
    }

    @Test
    fun durationsBadgesAndGuestsReadLikeTheWeb() {
        assertEquals("0:00", CallLogic.duration(0))
        assertEquals("4:07", CallLogic.duration(247))
        assertEquals("1:02:09", CallLogic.duration(3729))
        assertEquals(65L, CallLogic.elapsedSeconds("2026-11-28T09:00:00.000Z", 1_795_856_465_000, 0))
        assertNull(CallLogic.elapsedSeconds(null, 0, 0))
        assertEquals(TranscriptionBadge.ON, CallLogic.badge(true, "recording"))
        assertEquals(TranscriptionBadge.OTHER_DEVICE, CallLogic.badge(true, "other_device"))
        assertEquals(TranscriptionBadge.OFF, CallLogic.badge(true, "transcription_off"))
        assertEquals(TranscriptionBadge.OFF, CallLogic.badge(false, "idle"))
        assertEquals("a refused or removed recorder transcribes nothing", TranscriptionBadge.OFF, CallLogic.badge(true, "stopped"))
        assertEquals("no microphone, nothing of this device", TranscriptionBadge.OFF, CallLogic.badge(true, "recording", micGranted = false))
        val mark = { n: String -> "$n (guest)" }
        assertEquals("Ada Lovelace (guest)", CallLogic.guestName("Ada Lovelace (guest)", mark))
        assertEquals("? (guest)", CallLogic.guestName("  ", mark))
    }

    @Test
    fun aSocketRingBecomesTheSameRingAsAPush() {
        val raw = """{"type":"call_ring","callId":"${CallFx.CALL}","threadId":"${CallFx.THREAD}","callerId":"u2","callerName":"Claire Martin","expiresAt":1764320445123,"inCallId":null}"""
        val frame = CallLogic.ringFrame(raw)!!
        val parsed = RingPayloads.parse(CallLogic.pushData(frame, CallFx.SERVER), CallFx.SERVER)
        assertTrue(parsed is RingParse.Ring)
        val ring = (parsed as RingParse.Ring).ring
        assertEquals(1764320445123L, ring.expiresAtMs)
        assertEquals("Claire Martin", ring.callerName)
        assertNull(CallLogic.ringFrame("""{"type":"call_ring"}"""))
        assertNotNull(CallLogic.ringCancelFrame("""{"type":"call_ring_cancel","callId":"${CallFx.CALL}","reason":"answered"}"""))
    }

    @Test
    fun transcriptLinesComeInTimeOrderAcrossSpeakers() {
        val data = ContractJson.decodeFromString(
            GetCallTranscriptData.serializer(),
            """{"callId":"c","threadId":"t","startedAt":"2026-11-28T09:00:00.000Z","lines":[
              {"speaker":"Claire Martin","userId":"u2","at":"2026-11-28T09:00:05.000Z","offsetMs":5000,"text":"Second","guest":false},
              {"speaker":"Ada Lovelace","userId":"me","at":"2026-11-28T09:00:01.000Z","offsetMs":1000,"text":"First","guest":false},
              {"speaker":"Paul (guest)","userId":null,"at":"2026-11-28T09:00:09.000Z","offsetMs":9000,"text":"Third\nline","guest":true}]}""",
        )
        assertEquals(listOf("First", "Second", "Third\nline"), CallLogic.ordered(data.lines).map { it.text })
    }
}
