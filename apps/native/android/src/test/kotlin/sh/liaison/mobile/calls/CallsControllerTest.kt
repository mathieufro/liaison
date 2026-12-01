// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.contract.WsCallRingFrame

/** The app's side of the phone's call, with a fake engine (ui:call-entry, ui:call-incoming, ui:call-screen). */
class CallsControllerTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    private val engine = FakeEngine()
    private var active: String? = CallFx.SERVER
    private val bridge = CoreCallsApi(apiFor = { null }, activeServer = { active })
    private var now = 1_000_000L
    private val calls = CallsController(engine, bridge, scope, nowMs = { now })

    @After
    fun tearDown() = scope.cancel()

    private fun ringFrame(expiresAt: Long = now + 45_000) =
        WsCallRingFrame(callId = CallFx.CALL, callerId = "u2", callerName = "Claire Martin", expiresAt = expiresAt, threadId = CallFx.THREAD, type = "call_ring")

    @Test
    fun startingPinsTheServerAndKnowsTheConversation() {
        calls.start("https://other.example.com", CallFx.THREAD, "Claire", calleeName = "Claire", group = false)
        assertEquals("start ${CallFx.THREAD} []", engine.calls.single())
        assertEquals("https://other.example.com", bridge.serverOrigin())
        assertEquals("Claire", calls.session.value!!.calleeName)
        assertNotNull(calls.active.value)
        assertTrue(calls.inCallOn(CallFx.THREAD))
        calls.onGrant(CallGrant("https://other.example.com", CallFx.CALL, CallFx.THREAD, "2026-11-28T09:00:00.000Z", "me", true, "me:dev1", 250, 99))
        assertEquals(CallFx.CALL, calls.session.value!!.callId)
        assertEquals(250L, calls.session.value!!.offsetMs)
    }

    @Test
    fun aGroupStartRingsOnlyThePickedPeople() {
        calls.start(CallFx.SERVER, CallFx.THREAD, "Returns", null, group = true, ring = listOf("u3"))
        assertEquals("start ${CallFx.THREAD} [u3]", engine.calls.single())
    }

    @Test
    fun aSocketRingWhileIdleTakesTheEnginesRingPath() {
        calls.onRingFrame(CallFx.SERVER, ringFrame())
        assertEquals("call_ring", engine.pushes.single()["type"])
        assertEquals(CallFx.SERVER, engine.pushes.single()["server"])
        val ring = calls.incoming.value!!
        assertEquals("Claire Martin", ring.callerName)
        assertFalse(ring.inAnotherCall)
    }

    @Test
    fun anExpiredSocketRingIsDropped() {
        calls.onRingFrame(CallFx.SERVER, ringFrame(expiresAt = now - 1))
        assertTrue(engine.pushes.isEmpty())
        assertNull(calls.incoming.value)
    }

    @Test
    fun aRingWhileInACallSaysAnsweringLeavesIt() {
        engine.set(CallFx.snapshot("connected", callId = "other-call"))
        calls.onRingFrame(CallFx.SERVER, ringFrame())
        assertTrue("the engine keeps its call", engine.pushes.isEmpty())
        val ring = calls.incoming.value!!
        assertTrue(ring.inAnotherCall)
        calls.answer(ring, "Returns", group = true)
        assertEquals("answer ${CallFx.CALL}", engine.calls.last())
        assertNull(calls.incoming.value)
    }

    @Test
    fun aCancelEndsTheRingEverywhere() {
        engine.set(CallFx.snapshot("connected", callId = "other-call"))
        calls.onRingFrame(CallFx.SERVER, ringFrame())
        calls.onRingCancel(CallFx.CALL)
        assertNull(calls.incoming.value)
        assertEquals("ringCancelled ${CallFx.CALL}", engine.calls.last())
    }

    @Test
    fun declineSendsTheDecline() {
        calls.onRingFrame(CallFx.SERVER, ringFrame())
        calls.decline(calls.incoming.value!!)
        assertEquals("decline ${CallFx.CALL}", engine.calls.last())
    }

    @Test
    fun anEndedEventLeavesThisDevicesCall() {
        engine.set(CallFx.snapshot("connected"))
        calls.onCallEvent(CallFx.SERVER, CallLogic.event("ended", CallFx.eventData(CallFx.eventJson(status = "ended")))!!)
        assertTrue(engine.calls.contains("leave"))
        assertNull("the screen and the bar go at once", calls.active.value)
    }

    @Test
    fun transcriptionSwitchedOffElsewhereStopsThisRecorder() {
        engine.set(CallFx.snapshot("connected"))
        calls.onCallEvent(CallFx.SERVER, CallLogic.event("updated", CallFx.eventData(CallFx.eventJson(transcription = false, offAt = "2026-11-28T09:02:00.000Z")))!!)
        assertEquals("stopTranscription transcription_off", engine.calls.last())
    }

    @Test
    fun myNewerDeviceTakesTheRecordingOver() {
        calls.start(CallFx.SERVER, CallFx.THREAD, "Returns", null, group = true)
        calls.onGrant(CallGrant(CallFx.SERVER, CallFx.CALL, CallFx.THREAD, null, "me", true, "me:dev1", 0, 1_000))
        engine.set(CallFx.snapshot("connected"))
        calls.onCallEvent(CallFx.SERVER, CallLogic.event("updated", CallFx.eventData(CallFx.eventJson(joined = "me:dev2", joinedAtMs = 2_000)))!!)
        assertEquals("stopTranscription other_device", engine.calls.last())
    }

    @Test
    fun anotherCallsEventsTouchNothing() {
        engine.set(CallFx.snapshot("connected", callId = "other-call"))
        calls.onCallEvent(CallFx.SERVER, CallLogic.event("updated", CallFx.eventData(CallFx.eventJson(transcription = false)))!!)
        assertTrue(engine.calls.isEmpty())
    }

    @Test
    fun anFcmRingIsPinnedToItsServerOnlyWithASession() {
        val data = mapOf("type" to "call_ring", "callId" to CallFx.CALL, "threadId" to CallFx.THREAD, "callerName" to "Claire", "expiresAt" to "2026-11-28T09:00:45.000Z", "server" to "https://Other.example.com/")
        assertTrue(calls.onPush(data) { it.startsWith("https://Other") })
        assertEquals("https://other.example.com", bridge.serverOrigin())
        assertFalse("not a ring", calls.onPush(mapOf("type" to "message")) { true })
    }

    @Test
    fun signingOutOfTheCallsServerStopsIt() {
        calls.start(CallFx.SERVER, CallFx.THREAD, "Returns", null, group = true)
        calls.onSignedOut("https://elsewhere.example.com")
        assertFalse(engine.calls.contains("signedOut"))
        calls.onSignedOut(CallFx.SERVER)
        assertEquals("signedOut", engine.calls.last())
        assertNull(calls.session.value)
    }

    @Test
    fun answeringARingFromAnotherServerLeavesTheOldCallBoundToItsServer() {
        // In a call on A (the engine bound it when it started)…
        calls.start(CallFx.SERVER, CallFx.THREAD, "Returns", null, group = true)
        val callOnA = bridge.bindToCall()
        engine.set(CallFx.snapshot("connected", callId = "call-a"))
        // …a ring from B is answered: B is pinned for the new call only.
        calls.onRingFrame("https://b.example.com", ringFrame())
        calls.answer(calls.incoming.value!!.copy(server = "https://b.example.com"), "Other", group = false)
        assertEquals("https://b.example.com", bridge.bindToCall().serverOrigin())
        assertEquals("the old call's last piece and /leave still go to A", CallFx.SERVER, callOnA.serverOrigin())
        assertEquals("answer ${CallFx.CALL}", engine.calls.last())
    }

    @Test
    fun signingOutWaitsForTheCallsCloseBeforeTheSessionEnds() = kotlinx.coroutines.runBlocking {
        calls.start(CallFx.SERVER, CallFx.THREAD, "Returns", null, group = true)
        val callOnA = bridge.bindToCall()
        val out = launch(Dispatchers.Unconfined) {
            calls.closeFor(CallFx.SERVER)
            engine.calls += "logout"
        }
        assertEquals(listOf("signedOut", "awaitClosed"), engine.calls.drop(1))
        assertEquals(CallFx.SERVER, callOnA.serverOrigin())
        engine.closed.complete(Unit)
        out.join()
        assertEquals(listOf("signedOut", "awaitClosed", "closed", "logout"), engine.calls.drop(1))
    }

    @Test
    fun aSignOutCloseThatCannotFinishDoesNotHoldTheSignOut() = kotlinx.coroutines.runBlocking {
        calls.start(CallFx.SERVER, CallFx.THREAD, "Returns", null, group = true)
        calls.closeFor(CallFx.SERVER, timeoutMs = 50)
        assertEquals(listOf("signedOut", "awaitClosed"), engine.calls.drop(1))
    }

    @Test
    fun theDurationFallsBackToWhenSomeoneElseJoined() {
        calls.start(CallFx.SERVER, CallFx.THREAD, "Claire", "Claire", group = false)
        engine.set(CallFx.snapshot("connected", participants = listOf(CallFx.participant("me:dev1", "Ada", local = true))))
        assertNull(calls.session.value!!.firstOtherAtMs)
        now = 5_000_000
        engine.set(CallFx.snapshot("connected", participants = listOf(CallFx.participant("me:dev1", "Ada", local = true), CallFx.participant("u2:d", "Claire"))))
        assertEquals(5_000_000L, calls.session.value!!.firstOtherAtMs)
    }
}
