// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RingMachineTest {
    private val ring = RingPayload("c1", "t1", "Amina", expiresAtMs = 10_000, server = "https://s")
    private fun ringing(): RingMachine = RingMachine().also { it.on(RingEvent.Pushed(ring, 1_000)) }

    @Test fun aPushRingsAndPolls() {
        val m = RingMachine()
        val fx = m.on(RingEvent.Pushed(ring, 1_000))
        assertEquals(listOf(RingEffect.ShowRing(ring), RingEffect.StartPolling("c1")), fx)
        assertEquals(CallState.Ringing(ring), m.state)
    }

    @Test fun anExpiredPushIsIgnored() {
        val m = RingMachine()
        assertEquals(emptyList<RingEffect>(), m.on(RingEvent.Pushed(ring, 10_000)))
        assertEquals(CallState.Idle, m.state)
    }

    @Test fun theSamePushTwiceRingsOnce() {
        val m = ringing()
        assertEquals(emptyList<RingEffect>(), m.on(RingEvent.Pushed(ring, 2_000)))
    }

    @Test fun aSecondRingWhileBusyIsNotShown() {
        val m = ringing()
        assertEquals(emptyList<RingEffect>(), m.on(RingEvent.Pushed(ring.copy(callId = "c2"), 2_000)))
        assertEquals("c1", (m.state as CallState.Ringing).ring.callId)
    }

    @Test fun pollAnswersEndTheRing() {
        val cases = mapOf(
            "answered" to EndReason.ANSWERED_ELSEWHERE,
            "declined" to EndReason.DECLINED,
            "expired" to EndReason.EXPIRED,
            "cancelled" to EndReason.REMOTE_ENDED,
        )
        for ((state, reason) in cases) {
            val m = ringing()
            val fx = m.on(RingEvent.Polled("c1", state, "ringing"))
            assertEquals(state, listOf(RingEffect.StopPolling("c1"), RingEffect.StopRing("c1", reason)), fx)
            assertEquals(CallState.Ended("c1", "t1", reason, null), m.state)
        }
    }

    @Test fun stillRingingKeepsRinging() {
        val m = ringing()
        assertEquals(emptyList<RingEffect>(), m.on(RingEvent.Polled("c1", "ringing", "ringing")))
        assertTrue(m.state is CallState.Ringing)
    }

    @Test fun aRingTheServerForgotEnds() {
        val m = ringing()
        m.on(RingEvent.Polled("c1", null, null))
        assertEquals(EndReason.REMOTE_ENDED, (m.state as CallState.Ended).reason)
    }

    @Test fun anotherCallsPollIsIgnored() {
        val m = ringing()
        assertEquals(emptyList<RingEffect>(), m.on(RingEvent.Polled("c2", "answered", null)))
    }

    @Test fun theSocketCancelStopsIt() {
        val m = ringing()
        val fx = m.on(RingEvent.SocketCancelled("c1"))
        assertEquals(RingEffect.StopRing("c1", EndReason.REMOTE_ENDED), fx[1])
    }

    @Test fun theDeadlineStopsAPhoneThatCannotReachTheServer() {
        val m = ringing()
        assertEquals(emptyList<RingEffect>(), m.on(RingEvent.Tick(11_000)))
        val fx = m.on(RingEvent.Tick(12_000))
        assertEquals(RingEffect.StopRing("c1", EndReason.EXPIRED), fx[1])
    }

    @Test fun answerJoinsAndStopsPolling() {
        val m = ringing()
        val fx = m.on(RingEvent.Answer("c1"))
        assertEquals(listOf(RingEffect.StopPolling("c1"), RingEffect.Join("c1")), fx)
        assertEquals(CallState.Joining("c1", "t1", "Amina"), m.state)
        // A late poll answering "answered" (this phone's own answer) changes nothing.
        assertEquals(emptyList<RingEffect>(), m.on(RingEvent.Polled("c1", "answered", "active")))
        m.on(RingEvent.Joined("c1", "t1", "u1:phone"))
        m.on(RingEvent.Connected("c1"))
        assertEquals(CallState.InCall("c1", "t1", "u1:phone", "Amina", connected = true), m.state)
    }

    @Test fun declineStopsAndTellsTheServer() {
        val m = ringing()
        val fx = m.on(RingEvent.Decline("c1"))
        assertEquals(
            listOf(RingEffect.StopPolling("c1"), RingEffect.StopRing("c1", EndReason.DECLINED), RingEffect.SendDecline("c1")),
            fx,
        )
    }

    @Test fun decliningARingThePhoneIsNotShowingStillDeclines() {
        val m = RingMachine()
        assertEquals(listOf(RingEffect.SendDecline("c9")), m.on(RingEvent.Decline("c9")))
        assertEquals(CallState.Idle, m.state)
    }

    @Test fun answeringWhileInACallLeavesItFirst() {
        val m = ringing()
        m.on(RingEvent.Answer("c1"))
        m.on(RingEvent.Joined("c1", "t1", "id"))
        val fx = m.on(RingEvent.Answer("c2"))
        assertEquals(listOf(RingEffect.Disconnect("c1", notifyServer = true), RingEffect.Join("c2")), fx)
    }

    @Test fun outgoingStartJoinsThenRuns() {
        val m = RingMachine()
        assertEquals(listOf(RingEffect.StartCall("t1")), m.on(RingEvent.Start("t1")))
        m.on(RingEvent.Joined("c5", "t1", "me:phone"))
        assertEquals(CallState.InCall("c5", "t1", "me:phone", null, connected = false), m.state)
    }

    @Test fun leaveAndRemoteEnd() {
        val m = ringing()
        m.on(RingEvent.Answer("c1"))
        m.on(RingEvent.Joined("c1", "t1", "id"))
        assertEquals(listOf(RingEffect.Disconnect("c1", notifyServer = false)), m.on(RingEvent.Left("c1", EndReason.REMOTE_ENDED)))
        assertEquals(EndReason.REMOTE_ENDED, (m.state as CallState.Ended).reason)
        val n = ringing()
        n.on(RingEvent.Answer("c1"))
        n.on(RingEvent.Joined("c1", "t1", "id"))
        assertEquals(listOf(RingEffect.Disconnect("c1", notifyServer = true)), n.on(RingEvent.Left("c1", EndReason.LEFT)))
    }

    @Test fun aFailedJoinEndsWithItsWords() {
        val m = ringing()
        m.on(RingEvent.Answer("c1"))
        val fx = m.on(RingEvent.Failed("c1", "Call not found"))
        assertEquals(listOf(RingEffect.Disconnect("c1", notifyServer = true)), fx)
        assertEquals(CallState.Ended("c1", "t1", EndReason.FAILED, "Call not found"), m.state)
    }

    @Test fun signOutStopsEverything() {
        val m = ringing()
        assertEquals(
            listOf(RingEffect.StopPolling("c1"), RingEffect.StopRing("c1", EndReason.LEFT)),
            m.on(RingEvent.SessionCleared),
        )
        assertEquals(CallState.Idle, m.state)
    }

    @Test fun aNewRingAfterTheLastEnded() {
        val m = ringing()
        m.on(RingEvent.Decline("c1"))
        val fx = m.on(RingEvent.Pushed(ring.copy(callId = "c2"), 2_000))
        assertEquals(RingEffect.ShowRing(ring.copy(callId = "c2")), fx[0])
    }
}
