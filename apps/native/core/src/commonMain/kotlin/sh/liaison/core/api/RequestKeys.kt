// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

/**
 * The Idempotency-Key of each write a person may press again, kept by the screen's model
 * until the write has an answer (SES-2). One key per action (a ticket's Close, Nudge, a
 * bulk close of one ticket, ...) and per payload: pressing the same action again with the
 * same content after a lost answer reuses the key, so the server answers the first run
 * instead of sending twice; a changed content is a new request with a new key.
 *
 * A key is dropped only when the request is settled ([answered], or [failed] with a
 * refusal that freed it on the server); it is kept while the request may have run or may
 * still be running: no answer, a 5xx, a 409 `idempotency_in_flight` (the first run is
 * still going), a 2xx whose body could not be read. See [keepsKey].
 *
 * Not thread-safe: one model calls it from its own thread (the main thread on both apps).
 */
class RequestKeys {
    private val keys = HashMap<String, Pair<String, String>>()

    /** The key for [action] with [payload]: the kept one when the payload is the same, else a new one. */
    fun key(action: String, payload: String = ""): String {
        keys[action]?.let { (seen, key) -> if (seen == payload) return key }
        return newKey().also { keys[action] = payload to it }
    }

    /** The key [action] holds now, if any (tests and diagnostics). */
    fun held(action: String): String? = keys[action]?.second

    /** [action] got an answer (done, or parked for approval): its next press is a new request. */
    fun answered(action: String) {
        keys.remove(action)
    }

    /** [action] failed with [error]: the key stays while the request may have run ([keepsKey]). */
    fun failed(action: String, error: Throwable) {
        if (!keepsKey(error)) keys.remove(action)
    }

    /**
     * [action] failed with an HTTP [status] and error [code] ([status] 0: no answer at all).
     * The Swift models' form of [failed]: their errors are already mapped off the core's.
     */
    fun failedWith(action: String, status: Int, code: String?) {
        if (!keepsKey(status, code)) keys.remove(action)
    }

    fun clear() = keys.clear()

    companion object {
        /** 409: the first request with this key is still running (retry later, same key). */
        const val IN_FLIGHT: String = "idempotency_in_flight"

        /**
         * 409: the first request with this key RAN, and the person's permissions changed
         * since: it is never replayed, and a new key would run it a second time.
         */
        const val PERMISSIONS_CHANGED: String = "idempotency_permissions_changed"

        @OptIn(ExperimentalUuidApi::class)
        fun newKey(): String = Uuid.random().toString()

        /** Whether a request that failed with [error] may have run, so its key must be kept. */
        fun keepsKey(error: Throwable): Boolean = when (error) {
            is ApiError.Http -> keepsKey(error.status, error.code)
            is ApiError.RateLimited -> keepsKey(429, error.code)
            is ApiError.SignedOut -> keepsKey(401, null)
            is ApiError.ClientUpdateRequired -> keepsKey(426, null)
            is ApiError.ServerUpdateRequired -> keepsKey(400, null)
            // A success body the app could not read: the write ran.
            is ApiError.Decode -> true
            // Offline, a timeout, anything unknown: it may have reached the server.
            else -> true
        }

        /**
         * Whether a request answered [status] with [code] may have run ([status] 0: no answer).
         * The server frees a key on any non-2xx first answer (a refusal wrote nothing), so a
         * 4xx refusal drops it; a 5xx may have run part-way, and the two 409s above name a
         * run that is going on or that happened.
         */
        fun keepsKey(status: Int, code: String?): Boolean = when {
            status <= 0 -> true
            status in 200..299 -> true
            status >= 500 -> true
            status == 409 && (code == IN_FLIGHT || code == PERMISSIONS_CHANGED) -> true
            else -> false
        }
    }
}
