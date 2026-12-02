// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** ACS-1: the host's approval dialog cannot be swapped or flipped under the person's finger. */
class ApprovalConfirmGateTest {
    private var now = 10_000L
    private val gate = ApprovalConfirmGate({ now })
    private val deny = ApprovalPrompt.of("fixture", "a1", "deny", "Delete item", listOf("item-1"), null)
    private val approve = ApprovalPrompt.of("fixture", "a1", "approve", "Delete item", listOf("item-1"), "hash-1")
    private val other = ApprovalPrompt.of("fixture", "b2", "approve", "Delete everything", listOf("all"), "hash-2")

    @Test
    fun theFingerprintNamesWhatIsShownAndWhatWouldBeDecided() {
        assertNotEquals(deny.fingerprint, approve.fingerprint)
        assertNotEquals(approve.fingerprint, other.fingerprint)
        assertEquals(approve.fingerprint, ApprovalPrompt.of("fixture", "a1", "approve", "Delete item", listOf("item-1"), "hash-1").fingerprint)
    }

    @Test
    fun whileADialogIsOpenANewRequestIsRefusedAndTheDialogStays() {
        val answers = mutableListOf<Boolean>()
        assertTrue(gate.open(deny) { answers += it })
        assertFalse(gate.open(approve) { answers += it })
        assertFalse(gate.open(other) { answers += it })
        assertEquals(deny, gate.current)
        assertTrue(answers.isEmpty(), "a refused request is not answered by the gate (the core answers busy)")
    }

    @Test
    fun confirmDoesNothingForHalfASecondAfterTheDialogAppears() {
        var answer: Boolean? = null
        gate.open(approve) { answer = it }
        assertFalse(gate.armed)
        assertFalse(gate.tap(approve.fingerprint, confirm = true))
        assertNull(answer)
        now += ApprovalConfirmGate.ARM_DELAY_MS - 1
        assertFalse(gate.tap(approve.fingerprint, confirm = true))
        now += 1
        assertTrue(gate.armed)
        assertTrue(gate.tap(approve.fingerprint, confirm = true))
        assertEquals(true, answer)
        assertNull(gate.current)
    }

    @Test
    fun aTapConfirmsOnlyTheContentItWasDrawnWith() {
        var answer: Boolean? = null
        gate.open(deny) { answer = it }
        now += 1_000
        assertFalse(gate.tap(approve.fingerprint, confirm = true), "a tap on a dialog that showed other content")
        assertNull(answer)
        assertTrue(gate.tap(deny.fingerprint, confirm = true))
        assertEquals(true, answer)
    }

    @Test
    fun cancelIsAlwaysAllowedAndClosingCancels() {
        var answer: Boolean? = null
        gate.open(approve) { answer = it }
        assertTrue(gate.tap(approve.fingerprint, confirm = false))
        assertEquals(false, answer)
        answer = null
        gate.open(other) { answer = it }
        gate.cancel()
        assertEquals(false, answer)
        assertTrue(gate.open(deny) {}, "free again")
    }

    @Test
    fun oneTapOneOpeningWithinASecond() {
        val gestures = UserGestures { now }
        assertFalse(gestures.consume())
        gestures.note()
        now += UserGestures.WINDOW_MS + 1
        assertFalse(gestures.consume(), "too old")
        gestures.note()
        assertTrue(gestures.consume())
        assertFalse(gestures.consume())
    }
}
