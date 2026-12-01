// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * The order of the phone's calls on the network: a call's close (its last transcript
 * piece, then `/leave`, both against that call's own server) finishes before the next
 * call's first request (`/join` or a start) goes out. Answering a second call, starting
 * one while in another, or a sign-out never sends the old call's close to the new server
 * or after it.
 */
internal class CallSequence(private val scope: CoroutineScope) {
    private var closing: Job? = null

    /** A close is still running (the last piece or `/leave` not answered yet). */
    val closingNow: Boolean get() = closing?.isActive == true

    /** Runs [close] after any close before it; [done] once it finished. */
    fun close(close: suspend () -> Unit, done: () -> Unit = {}) {
        val before = closing
        closing = scope.launch {
            before?.join()
            try {
                close()
            } finally {
                done()
            }
        }
    }

    /** Runs [block] (the next call's first request) once every close before it finished. */
    fun next(block: suspend () -> Unit): Job {
        val before = closing
        return scope.launch {
            before?.join()
            block()
        }
    }

    /** Waits for the closes started so far. */
    suspend fun awaitClosed() {
        closing?.join()
    }
}
