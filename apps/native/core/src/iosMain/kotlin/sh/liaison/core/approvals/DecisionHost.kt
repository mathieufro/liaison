// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.approvals

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.realtime.Clock

/**
 * For Swift: one server's [DecisionQueue] and [SeenPayloads] on the main thread. Swift cannot
 * build a Kotlin `CoroutineScope`, await a `Deferred` or implement a suspend interface, so
 * this holds the scope, hands each outcome to a callback, and lets Swift send a decision
 * through [CallbackDecisionSender] (the UI-test stand-in) or the API ([forApi]).
 *
 * The queue's rules are the core's: the 8 s Undo window, the stored resend capped at 15 min,
 * one user on one server per stored decision. [close] drops the scope (the server client went).
 */
class DecisionHost(
    sender: DecisionSender,
    store: SecureStore,
    clock: Clock,
    owner: () -> DecisionOwner?,
    windowMs: Long,
    /** Ages stored decisions and drives the countdown (iOS: time since boot, counting sleep). */
    monotonic: MonotonicClock?,
    /**
     * The Undo window of the next decision, never shorter than [windowMs]: VoiceOver or Switch
     * Control asks for more time (WCAG 2.2.1). Null: [windowMs] always.
     */
    window: (() -> Long)?,
) {
    private val scope: CoroutineScope = MainScope()

    val queue: DecisionQueue = DecisionQueue(sender, store, scope, clock, owner, windowMs, monotonic, window)

    val seen: SeenPayloads = SeenPayloads()

    /**
     * Queues a decision behind the Undo window; [onOutcome] runs on the main thread when it was
     * sent, undone or refused. False when a decision on this item is already queued or sent.
     */
    fun decide(
        kind: DecisionKind,
        id: String,
        body: DecisionBody,
        label: DecisionLabel?,
        onOutcome: (DecisionOutcome) -> Unit,
    ): Boolean {
        val result = queue.queue(kind, id, body, label) ?: return false
        scope.launch { onOutcome(result.await()) }
        return true
    }

    /** Sends every queued decision now (the app goes to the background); [done] when all answered. */
    fun flush(done: () -> Unit) {
        scope.launch {
            try {
                queue.flush()
            } finally {
                done()
            }
        }
    }

    /** Sends what is queued while the session still authenticates it, then forgets everything. */
    fun signOut(done: () -> Unit) {
        scope.launch {
            try {
                queue.signOut()
                seen.clear()
            } finally {
                done()
            }
        }
    }

    /** The session ended on its own: nothing more can be sent; forget it all. */
    fun clear() {
        queue.clear()
        seen.clear()
    }

    fun close() {
        scope.cancel()
    }

    companion object {
        val systemClock: Clock = Clock { kotlin.time.Clock.System.now().toEpochMilliseconds() }

        /** The live host: decisions go to the server through the API client. */
        fun forApi(
            api: LiaisonApi,
            store: SecureStore,
            owner: () -> DecisionOwner?,
            monotonic: MonotonicClock?,
            window: (() -> Long)?,
        ): DecisionHost =
            DecisionHost(ApiDecisionSender(api), store, systemClock, owner, DecisionQueue.UNDO_WINDOW_MS, monotonic, window)
    }
}

/**
 * A [DecisionSender] Swift implements with a callback: [send] gets the decision and a `done`
 * to call with null when the server took it, or the HTTP status and code it refused with
 * (status 0: the server could not be reached). Only the first call counts: a second one, or
 * one after the send was cancelled, from any thread, is ignored (never "already resumed").
 */
class CallbackDecisionSender(
    private val send: (kind: DecisionKind, id: String, body: DecisionBody, done: (status: Int?, code: String?) -> Unit) -> Unit,
) : DecisionSender {
    override suspend fun send(kind: DecisionKind, id: String, body: DecisionBody) {
        val answer = CompletableDeferred<Throwable?>()
        send(kind, id, body) { status, code ->
            // complete() is atomic and idempotent: the first answer wins, later ones are dropped.
            answer.complete(
                when {
                    status == null -> null
                    status == 0 -> ApiError.Offline(null, null)
                    else -> ApiError.Http(status, code, code ?: "refused", null)
                },
            )
        }
        answer.await()?.let { throw it }
    }
}
