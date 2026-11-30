// SPDX-License-Identifier: FSL-1.1-ALv2
@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package sh.liaison.core.approvals

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.ApiError
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.realtime.Clock
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The stored queue per user and server (P3A-3/9/17), the monotonic age of a stored decision
 * (P3A-8), the bounded sign-out flush (P3A-10) and the accessibility window (P3A-11).
 */
class DecisionQueueStoreTest {
    private class FakeSender : DecisionSender {
        val sent = mutableListOf<String>()
        var fail: ApiError? = null
        var gate: CompletableDeferred<Unit>? = null

        override suspend fun send(kind: DecisionKind, id: String, body: DecisionBody) {
            gate?.await()
            fail?.let { throw it }
            sent += id
        }
    }

    private class FakeMonotonic(var elapsed: Long, var boot: String?) : MonotonicClock {
        override fun elapsedMs(): Long = elapsed

        override fun bootId(): String? = boot
    }

    private val ada = DecisionOwner("u-ada", "https://acme.example")
    private val ben = DecisionOwner("u-ben", "https://other.example")

    private fun TestScope.queue(
        sender: DecisionSender,
        store: InMemorySecureStore,
        who: () -> DecisionOwner?,
        wall: () -> Long = { testScheduler.currentTime },
        mono: MonotonicClock? = null,
        window: (() -> Long)? = null,
    ) = DecisionQueue(sender, store, backgroundScope, Clock { wall() }, who, DecisionQueue.UNDO_WINDOW_MS, mono, window)

    @Test
    fun eachOwnerKeepsItsOwnStoredQueueAndClearForgetsOnlyItsOwn() = runTest {
        val store = InMemorySecureStore()
        val s = FakeSender().apply { fail = ApiError.Offline(null, null) }
        val adaQueue = queue(s, store, { ada })
        val benQueue = queue(s, store, { ben })
        adaQueue.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h"))
        benQueue.queue(DecisionKind.APPROVAL, "b1", DecisionBody.approve("h"))
        assertTrue(store.get(DecisionQueue.storageKey(ada))!!.contains("a1"))
        assertTrue(store.get(DecisionQueue.storageKey(ben))!!.contains("b1"))
        benQueue.clear()
        assertNull(store.get(DecisionQueue.storageKey(ben)), "Ben's session ended: his decisions go")
        assertTrue(store.get(DecisionQueue.storageKey(ada))!!.contains("a1"), "Ada's are untouched")
    }

    @Test
    fun aNewQueueOnAnotherServerNeverDeletesWhatTheOldQueuesFlushStillNeeds() = runTest {
        val store = InMemorySecureStore()
        val offline = FakeSender().apply { fail = ApiError.Offline(null, null) }
        val old = queue(offline, store, { ada })
        old.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h"))
        // The workspace switches: the new desk resends its own stored decisions while the old one flushes.
        val next = queue(FakeSender(), store, { ben })
        launch { old.flush() }
        next.resendStored()!!.join()
        runCurrent()
        assertTrue(store.get(DecisionQueue.storageKey(ada))!!.contains("a1"), "kept for Ada's next start")
        // Ada comes back: it is sent then.
        val sender = FakeSender()
        queue(sender, store, { ada }).resendStored()!!.join()
        assertEquals(listOf("a1"), sender.sent)
    }

    @Test
    fun aBackwardWallClockJumpNeverResendsADecisionOlderThanFifteenMinutes() = runTest {
        val store = InMemorySecureStore()
        var wall = 10_000_000L
        val mono = FakeMonotonic(elapsed = 500_000, boot = "boot-1")
        queue(FakeSender().apply { fail = ApiError.Offline(null, null) }, store, { ada }, { wall }, mono)
            .queue(DecisionKind.APPROVAL, "old", DecisionBody.approve("h"))
        advanceTimeBy(DecisionQueue.UNDO_WINDOW_MS + 1)
        runCurrent()
        // 20 minutes pass on the device, but the wall clock is set back by an hour.
        mono.elapsed += 20 * 60_000
        wall -= 40 * 60_000
        val s = FakeSender()
        val next = queue(s, store, { ada }, { wall }, mono)
        next.resendStored()!!.join()
        assertTrue(s.sent.isEmpty(), "a 20-minute-old decision was resent")
        assertTrue(next.isNotSent(DecisionKind.APPROVAL, "old"))
    }

    @Test
    fun aForwardWallClockJumpKeepsAFreshDecision() = runTest {
        val store = InMemorySecureStore()
        var wall = 10_000_000L
        val mono = FakeMonotonic(elapsed = 500_000, boot = "boot-1")
        queue(FakeSender().apply { fail = ApiError.Offline(null, null) }, store, { ada }, { wall }, mono)
            .queue(DecisionKind.APPROVAL, "fresh", DecisionBody.approve("h"))
        advanceTimeBy(DecisionQueue.UNDO_WINDOW_MS + 1)
        runCurrent()
        mono.elapsed += 2 * 60_000
        wall += 3 * 60 * 60_000
        val s = FakeSender()
        queue(s, store, { ada }, { wall }, mono).resendStored()!!.join()
        assertEquals(listOf("fresh"), s.sent)
    }

    @Test
    fun afterARebootTheWallAgeMustHoldAndTheBootMustComeAfterTheDecision() = runTest {
        val store = InMemorySecureStore()
        var wall = 10_000_000L
        val mono = FakeMonotonic(elapsed = 500_000, boot = "boot-1")
        val q = queue(FakeSender().apply { fail = ApiError.Offline(null, null) }, store, { ada }, { wall }, mono)
        q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h"))
        q.queue(DecisionKind.APPROVAL, "a2", DecisionBody.approve("h"))
        advanceTimeBy(DecisionQueue.UNDO_WINDOW_MS + 1)
        runCurrent()
        // Rebooted 5 minutes later; the device has been up for 1 minute.
        wall += 5 * 60_000
        mono.boot = "boot-2"
        mono.elapsed = 60_000
        val s = FakeSender()
        queue(s, store, { ada }, { wall }, mono).resendStored()!!.join()
        assertEquals(listOf("a1", "a2"), s.sent)

        // A boot that, by the wall clock, began before the decision was made: the clock lied.
        queue(FakeSender().apply { fail = ApiError.Offline(null, null) }, store, { ada }, { wall }, mono)
            .queue(DecisionKind.APPROVAL, "a3", DecisionBody.approve("h"))
        advanceTimeBy(DecisionQueue.UNDO_WINDOW_MS + 1)
        runCurrent()
        mono.boot = "boot-3"
        mono.elapsed = 10 * 60 * 60_000
        val s2 = FakeSender()
        val q3 = queue(s2, store, { ada }, { wall + 60_000 }, mono)
        q3.resendStored()!!.join()
        assertTrue(s2.sent.isEmpty())
        assertTrue(q3.isNotSent(DecisionKind.APPROVAL, "a3"))
    }

    @Test
    fun theToastCountsDownOnTheMonotonicClock() = runTest {
        val mono = FakeMonotonic(elapsed = 42_000, boot = "b")
        val q = queue(FakeSender(), InMemorySecureStore(), { ada }, mono = mono)
        q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h"))
        assertEquals(42_000L, q.toastItems.value.single().monotonicAt)
    }

    @Test
    fun anOfflineSignOutNeverWaitsLongerThanItsBoundAndTakesNoNewDecision() = runTest {
        val store = InMemorySecureStore()
        val s = FakeSender().apply { gate = CompletableDeferred() }
        val q = queue(s, store, { ada })
        q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h"))
        var done = false
        launch {
            q.signOut()
            done = true
        }
        runCurrent()
        assertNull(q.queue(DecisionKind.APPROVAL, "a2", DecisionBody.approve("h")), "a decision while signing out")
        advanceTimeBy(DecisionQueue.SIGN_OUT_FLUSH_MS + 1)
        runCurrent()
        assertTrue(done, "the sign-out stalled on the network")
        assertNull(store.get(DecisionQueue.storageKey(ada)))
        assertNotNull(q.queue(DecisionKind.APPROVAL, "a3", DecisionBody.approve("h")), "decisions open again after")
    }

    @Test
    fun anAccessibilityTimeoutLengthensTheUndoWindowNeverShortensIt() = runTest {
        val s = FakeSender()
        val q = queue(s, InMemorySecureStore(), { ada }, window = { 20_000 })
        q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h"))
        assertEquals(20_000L, q.toastItems.value.single().windowMs)
        advanceTimeBy(DecisionQueue.UNDO_WINDOW_MS + 1)
        runCurrent()
        assertTrue(s.sent.isEmpty())
        advanceTimeBy(20_000)
        runCurrent()
        assertEquals(listOf("a1"), s.sent)

        val short = queue(FakeSender(), InMemorySecureStore(), { ada }, window = { 1_000 })
        short.queue(DecisionKind.APPROVAL, "a2", DecisionBody.approve("h"))
        assertEquals(DecisionQueue.UNDO_WINDOW_MS, short.toastItems.value.single().windowMs)
        assertFalse(short.toastItems.value.isEmpty())
    }
}
