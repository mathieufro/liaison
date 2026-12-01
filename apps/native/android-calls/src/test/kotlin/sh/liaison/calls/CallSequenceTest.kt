// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * CAL-1: a call's close (last piece, then /leave) goes to ITS server and finishes before
 * the next call's first request, whichever server the next call is on.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CallSequenceTest {
    private val log = mutableListOf<String>()

    /** One server's calls API: every request is logged with the server's name. */
    private inner class Server(private val name: String, private val latencyMs: Long) : CallsApi {
        override fun serverOrigin() = "https://$name.example.com"
        private suspend fun hit(what: String) {
            delay(latencyMs)
            log += "$name:$what"
        }
        override suspend fun start(threadId: String, deviceId: String, ring: List<String>): ApiResult<JoinGrant> {
            hit("start")
            return ApiResult.Failure(0, null, "test")
        }
        override suspend fun join(callId: String, deviceId: String): ApiResult<JoinGrant> {
            hit("join $callId")
            return ApiResult.Failure(0, null, "test")
        }
        override suspend fun decline(callId: String): ApiResult<Unit> = ApiResult.Ok(Unit).also { hit("decline") }
        override suspend fun leave(callId: String, deviceId: String, finalSeq: Int): ApiResult<Unit> =
            ApiResult.Ok(Unit).also { hit("leave $callId final=$finalSeq") }
        override suspend fun end(callId: String): ApiResult<Unit> = ApiResult.Ok(Unit)
        override suspend fun ringState(callId: String): ApiResult<RingPoll> = ApiResult.Ok(RingPoll("ringing", "ringing"))
        override suspend fun uploadChunk(callId: String, headers: ChunkHeaders, audio: ByteArray): ApiResult<Unit> =
            ApiResult.Ok(Unit).also { hit("chunk $callId seq=${headers.seq} final=${headers.final}") }
    }

    private val last = ChunkHeaders("android-dev1", 3, 0L, 1_000L, final = true)

    @Test fun answeringACallOnAnotherServerClosesTheOldOneThereFirst() = runTest(StandardTestDispatcher()) {
        val a = Server("a", latencyMs = 500)
        val b = Server("b", latencyMs = 10)
        val seq = CallSequence(this)
        // In a call on A; a ring from B is answered: the engine closes A, then joins B.
        var closed = false
        seq.close(close = {
            a.uploadChunk("call-a", last, ByteArray(1))
            a.leave("call-a", "android-dev1", 3)
        }, done = { closed = true })
        assertTrue(seq.closingNow)
        seq.next { b.join("call-b", "android-dev1") }
        advanceUntilIdle()
        assertEquals(listOf("a:chunk call-a seq=3 final=true", "a:leave call-a final=3", "b:join call-b"), log)
        assertTrue(closed)
        assertFalse(seq.closingNow)
    }

    @Test fun closesRunInOrderAndASignOutWaitsForThem() = runTest(StandardTestDispatcher()) {
        val a = Server("a", latencyMs = 300)
        val b = Server("b", latencyMs = 10)
        val seq = CallSequence(this)
        seq.close(close = { a.leave("call-1", "d", -1) })
        seq.close(close = { b.leave("call-2", "d", 0) })
        val signOut = launch {
            seq.awaitClosed()
            log += "signed out"
        }
        advanceUntilIdle()
        signOut.join()
        assertEquals(listOf("a:leave call-1 final=-1", "b:leave call-2 final=0", "signed out"), log)
    }

    @Test fun aStartWithNoCloseBeforeGoesAtOnce() = runTest(StandardTestDispatcher()) {
        val b = Server("b", latencyMs = 10)
        CallSequence(this).next { b.start("t", "d", emptyList()) }
        advanceUntilIdle()
        assertEquals(listOf("b:start"), log)
    }
}
