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
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Port of apps/web/src/modules/approvals/decision-queue.test.ts (window, undo, flush, storage, age). */
class DecisionQueueTest {
    private class Sent(val kind: DecisionKind, val id: String, val body: DecisionBody, val at: Long)

    private class FakeSender(private val clock: () -> Long) : DecisionSender {
        val sent = mutableListOf<Sent>()
        var fail: ApiError? = null
        var gate: CompletableDeferred<Unit>? = null

        override suspend fun send(kind: DecisionKind, id: String, body: DecisionBody) {
            gate?.await()
            fail?.let { throw it }
            sent += Sent(kind, id, body, clock())
        }
    }

    private val me = DecisionOwner("u-1", "https://acme.example")
    private var owner: DecisionOwner? = me

    private fun TestScope.queue(sender: FakeSender, store: InMemorySecureStore = InMemorySecureStore()) =
        DecisionQueue(sender, store, backgroundScope, Clock { testScheduler.currentTime }, { owner })

    private fun TestScope.sender() = FakeSender { testScheduler.currentTime }

    @Test
    fun nothingIsSentBeforeTheWindowEndsAndTheBodyCarriesTheSeenHash() = runTest {
        val s = sender()
        val q = queue(s)
        val outcome = q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("hash-seen"), DecisionLabel("Reply to Ada"))!!
        runCurrent()
        assertTrue(q.isInFlight(DecisionKind.APPROVAL, "a1"))
        assertEquals(DecisionPhase.QUEUED, q.toastItems.value.single().phase)
        advanceTimeBy(DecisionQueue.UNDO_WINDOW_MS - 1)
        runCurrent()
        assertTrue(s.sent.isEmpty(), "sent inside the Undo window")
        advanceTimeBy(2)
        runCurrent()
        assertEquals(1, s.sent.size)
        assertEquals("hash-seen", s.sent.single().body.payloadHash)
        assertEquals(DecisionQueue.UNDO_WINDOW_MS, s.sent.single().at)
        assertEquals(DecisionOutcome.Sent, outcome.await())
        assertEquals(DecisionPhase.DONE, q.toastItems.value.single().phase)
        advanceTimeBy(DecisionQueue.DONE_LINGER_MS + 1)
        runCurrent()
        assertTrue(q.toastItems.value.isEmpty())
        assertFalse(q.isInFlight(DecisionKind.APPROVAL, "a1"))
    }

    @Test
    fun undoInsideTheWindowSendsNothingAndForgetsTheStoredCopy() = runTest {
        val s = sender()
        val store = InMemorySecureStore()
        val q = queue(s, store)
        val outcome = q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.deny("no"))!!
        assertTrue(store.get(DecisionQueue.storageKey(me))!!.contains("a1"))
        advanceTimeBy(4_000)
        assertTrue(q.undo(DecisionKind.APPROVAL, "a1"))
        assertEquals(DecisionOutcome.Undone, outcome.await())
        advanceTimeBy(10_000)
        runCurrent()
        assertTrue(s.sent.isEmpty())
        assertNull(store.get(DecisionQueue.storageKey(me)))
        assertFalse(q.isInFlight(DecisionKind.APPROVAL, "a1"))
    }

    @Test
    fun undoAllUndoesEveryQueuedDecisionAndNoUndoOnceSending() = runTest {
        val s = sender()
        val q = queue(s)
        q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h1"))
        q.queue(DecisionKind.SCOPE_REQUEST, "s1", DecisionBody.approve(null))
        assertEquals(2, q.toastItems.value.size)
        assertEquals(2, q.undoAll())
        assertTrue(q.toastItems.value.isEmpty())

        val gate = CompletableDeferred<Unit>()
        s.gate = gate
        q.queue(DecisionKind.APPROVAL, "a2", DecisionBody.approve("h2"))
        advanceTimeBy(DecisionQueue.UNDO_WINDOW_MS + 1)
        runCurrent()
        assertEquals(DecisionPhase.SENDING, q.toastItems.value.single().phase)
        assertFalse(q.undo(DecisionKind.APPROVAL, "a2"), "Undo offered after the decision was posted")
        gate.complete(Unit)
        runCurrent()
        assertEquals(listOf("a2"), s.sent.map { it.id })
    }

    @Test
    fun oneDecisionPerItemAtATime() = runTest {
        val q = queue(sender())
        assertTrue(q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h")) != null)
        assertNull(q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.deny()))
    }

    @Test
    fun flushSendsEverythingAtOnceWhenTheAppGoesToTheBackground() = runTest {
        val s = sender()
        val q = queue(s)
        q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h1"))
        q.queue(DecisionKind.APPROVAL, "a2", DecisionBody.deny())
        advanceTimeBy(1_000)
        launch { q.flush() }
        runCurrent()
        assertEquals(listOf("a1", "a2"), s.sent.map { it.id })
        assertTrue(s.sent.all { it.at == 1_000L })
    }

    @Test
    fun aRefusedDecisionComesBackWithTheServersReason() = runTest {
        val s = sender()
        val store = InMemorySecureStore()
        s.fail = ApiError.Http(409, "payload_changed", "changed", null)
        val q = queue(s, store)
        val outcome = q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("old"))!!
        advanceTimeBy(DecisionQueue.UNDO_WINDOW_MS + 1)
        runCurrent()
        val failed = outcome.await() as DecisionOutcome.Failed
        assertEquals("payload_changed", (failed.error as ApiError.Http).code)
        assertTrue(q.toastItems.value.isEmpty(), "a failure is never only in the toast")
        assertFalse(q.isInFlight(DecisionKind.APPROVAL, "a1"))
        assertNull(store.get(DecisionQueue.storageKey(me)), "the server answered: nothing left to resend")
    }

    @Test
    fun anOfflineSendStaysStoredAndIsSentAtTheNextStart() = runTest {
        val s = sender()
        val store = InMemorySecureStore()
        s.fail = ApiError.Offline(null, null)
        val q = queue(s, store)
        q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h1"))
        advanceTimeBy(DecisionQueue.UNDO_WINDOW_MS + 1)
        runCurrent()
        assertTrue(store.get(DecisionQueue.storageKey(me))!!.contains("a1"))

        // The process restarts a few minutes later: a new queue over the same store.
        s.fail = null
        advanceTimeBy(5 * 60_000)
        val next = queue(s, store)
        next.resendStored()!!.join()
        assertEquals(listOf("a1"), s.sent.map { it.id })
        assertEquals("h1", s.sent.single().body.payloadHash)
        assertNull(store.get(DecisionQueue.storageKey(me)))
    }

    @Test
    fun aStoredDecisionOlderThanFifteenMinutesIsNeverSent() = runTest {
        val s = sender()
        val store = InMemorySecureStore()
        // A previous run queued it and could not deliver it (offline), then was killed.
        s.fail = ApiError.Offline(null, null)
        queue(s, store).queue(DecisionKind.APPROVAL, "old", DecisionBody.approve("h"))
        advanceTimeBy(DecisionQueue.STORED_DECISION_MAX_AGE_MS + 1)
        runCurrent()
        s.fail = null
        val next = queue(s, store)
        next.resendStored()!!.join()
        assertTrue(s.sent.isEmpty(), "a decision older than 15 minutes was sent")
        assertTrue(next.isNotSent(DecisionKind.APPROVAL, "old"))
        assertNull(store.get(DecisionQueue.storageKey(me)))
    }

    @Test
    fun anotherAccountsOrServersStoredDecisionIsDiscardedUnsent() = runTest {
        val s = sender()
        val store = InMemorySecureStore()
        val first = DecisionQueue(s, store, backgroundScope, Clock { testScheduler.currentTime }, { me }, windowMs = 60_000)
        first.queue(DecisionKind.APPROVAL, "theirs", DecisionBody.approve("h"))
        owner = DecisionOwner("u-2", me.origin)
        val next = queue(s, store)
        next.resendStored()!!.join()
        assertTrue(s.sent.isEmpty())
        assertNull(store.get(DecisionQueue.storageKey(owner!!)))
        assertTrue(store.get(DecisionQueue.storageKey(me))!!.contains("theirs"), "kept for its own owner, never wiped by another")
        assertFalse(next.isNotSent(DecisionKind.APPROVAL, "theirs"))
    }

    @Test
    fun signOutSendsWhatIsQueuedThenForgetsEverything() = runTest {
        val s = sender()
        val store = InMemorySecureStore()
        val q = queue(s, store)
        q.queue(DecisionKind.APPROVAL, "a1", DecisionBody.approve("h1"))
        launch { q.signOut() }
        runCurrent()
        assertEquals(listOf("a1"), s.sent.map { it.id })
        assertNull(store.get(DecisionQueue.storageKey(me)))
        assertTrue(q.toastItems.value.isEmpty())
    }

    @Test
    fun scopeRequestsUseTheSameWindow() = runTest {
        val s = sender()
        val q = queue(s)
        q.queue(DecisionKind.SCOPE_REQUEST, "s1", DecisionBody.deny("not now"))
        advanceTimeBy(DecisionQueue.UNDO_WINDOW_MS + 1)
        runCurrent()
        with(s.sent.single()) {
            assertEquals(DecisionKind.SCOPE_REQUEST, kind)
            assertEquals(DecisionVerb.DENY, body.decision)
            assertEquals("not now", body.reason)
        }
    }

    @Test
    fun seenPayloadsBindApproveToTheVersionShown() {
        val seen = SeenPayloads()
        seen.noteShown("a1", "v1")
        seen.noteShown("a1", "v2")
        assertEquals("v1", seen.hashToApprove("a1", "v2"))
        assertTrue(seen.changedSinceSeen("a1", "v2"))
        seen.acknowledge("a1", "v2")
        assertFalse(seen.changedSinceSeen("a1", "v2"))
        assertEquals("v2", seen.hashToApprove("a1", "v2"))
        seen.edited("a1", "v3")
        assertEquals("v3", seen.hashToApprove("a1", "v3"))
        assertEquals("cur", seen.hashToApprove("never-drawn", "cur"))
    }
}
