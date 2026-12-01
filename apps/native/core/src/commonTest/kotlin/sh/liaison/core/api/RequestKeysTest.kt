// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** One key per action and payload, kept while the request may have run, dropped once settled. */
class RequestKeysTest {
    @Test
    fun aRetryAfterNoAnswerReusesTheKey() {
        val keys = RequestKeys()
        val first = keys.key("close:t1", "resolved|Thanks")
        keys.failed("close:t1", ApiError.Offline(null, null))
        assertEquals(first, keys.key("close:t1", "resolved|Thanks"), "the press after a lost answer reuses the key")
        keys.failed("close:t1", ApiError.Http(503, null, "down", null))
        assertEquals(first, keys.key("close:t1", "resolved|Thanks"), "a 5xx may have run: same key")
    }

    @Test
    fun aRunStillGoingKeepsTheKey() {
        val keys = RequestKeys()
        val first = keys.key("reply:t1", "Hello")
        keys.failed("reply:t1", ApiError.Http(409, RequestKeys.IN_FLIGHT, "still running", null))
        assertEquals(first, keys.key("reply:t1", "Hello"), "409 idempotency_in_flight is no answer yet")
        keys.failedWith("reply:t1", 409, RequestKeys.IN_FLIGHT)
        assertEquals(first, keys.key("reply:t1", "Hello"), "the Swift form keeps it too")
        keys.failedWith("reply:t1", 0, null)
        assertEquals(first, keys.key("reply:t1", "Hello"), "status 0: no answer")
    }

    @Test
    fun anAnswerOrARefusalStartsANewRequest() {
        val keys = RequestKeys()
        val first = keys.key("nudge:t1", "Any news?")
        keys.answered("nudge:t1")
        assertNull(keys.held("nudge:t1"))
        val second = keys.key("nudge:t1", "Any news?")
        assertNotEquals(first, second, "done: the next nudge is a new one")
        keys.failed("nudge:t1", ApiError.Http(403, "forbidden", "no", null))
        assertNotEquals(second, keys.key("nudge:t1", "Any news?"), "a refusal freed the key on the server")
        val third = keys.held("nudge:t1")
        keys.failedWith("nudge:t1", 422, "idempotency_conflict")
        assertNotEquals(third, keys.key("nudge:t1", "Any news?"))
    }

    @Test
    fun aChangedPayloadIsANewRequestAndActionsAreSeparate() {
        val keys = RequestKeys()
        val a = keys.key("close:t1", "resolved")
        assertNotEquals(a, keys.key("close:t1", "spam"))
        assertNotEquals(keys.key("close:t1", "spam"), keys.key("close:t2", "spam"))
    }

    @Test
    fun theKeepRules() {
        assertTrue(RequestKeys.keepsKey(ApiError.Decode("unreadable success", null, null)))
        assertTrue(RequestKeys.keepsKey(IllegalStateException("unknown")))
        assertTrue(RequestKeys.keepsKey(409, RequestKeys.PERMISSIONS_CHANGED), "it ran: never run it again")
        assertFalse(RequestKeys.keepsKey(409, "conflict"))
        assertFalse(RequestKeys.keepsKey(ApiError.RateLimited(30, null)))
        assertFalse(RequestKeys.keepsKey(ApiError.SignedOut(null)))
        assertFalse(RequestKeys.keepsKey(400, "validation"))
    }
}
