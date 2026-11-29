// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.mobile.push.PushPermissionGate.State

/** When the notification prompt comes (charter: after the first sign-in, at a calm moment, once). */
class PushPermissionGateTest {
    private class Memory(override var asked: Boolean = false) : PushPromptMemory

    private fun gate(memory: Memory = Memory(), sdk: Int = 33, granted: Boolean = false) =
        PushPermissionGate(memory, sdk) { granted }

    @Test
    fun nothingIsAskedAtLaunchBeforeASignIn() {
        val g = gate()
        assertEquals(State.AWAITING_SIGN_IN, g.state.value)
        g.onCalmMoment()
        assertEquals("a calm moment before any sign-in asks nothing", State.AWAITING_SIGN_IN, g.state.value)
    }

    @Test
    fun theSignInWaitsForTheCalmMomentThenThePromptIsDue() {
        val g = gate()
        g.onSignedIn()
        assertEquals(State.AWAITING_CALM_MOMENT, g.state.value)
        g.onCalmMoment()
        assertEquals(State.DUE, g.state.value)
    }

    @Test
    fun anAnswerEitherWayIsRememberedAndNeverAskedAgain() {
        val memory = Memory()
        val g = gate(memory)
        g.onSignedIn()
        g.onCalmMoment()
        g.onAnswered()
        assertTrue(memory.asked)
        assertEquals(State.NOT_NEEDED, g.state.value)
        val next = gate(memory)
        next.onSignedIn()
        next.onCalmMoment()
        assertEquals("the next launch does not ask again", State.NOT_NEEDED, next.state.value)
    }

    @Test
    fun aSignOutBeforeThePromptWaitsForTheNextSignIn() {
        val g = gate()
        g.onSignedIn()
        g.onSignedOut()
        assertEquals(State.AWAITING_SIGN_IN, g.state.value)
        g.onSignedIn()
        g.onCalmMoment()
        assertEquals(State.DUE, g.state.value)
    }

    @Test
    fun belowAndroid13OrAlreadyGrantedThereIsNoPrompt() {
        val old = gate(sdk = 32)
        old.onSignedIn()
        old.onCalmMoment()
        assertEquals(State.NOT_NEEDED, old.state.value)
        val granted = gate(granted = true)
        granted.onSignedIn()
        granted.onCalmMoment()
        assertEquals(State.NOT_NEEDED, granted.state.value)
    }
}
