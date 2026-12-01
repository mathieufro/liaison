// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.sin
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The recorder's consent behaviour (CAL-8, CAL-12, CAL-13): what goes up after a stop, and what stays on disk. */
class ChunkRecorderTest {
    private val rate = 16_000
    private val scratch: File = Files.createTempDirectory("calls-scratch").toFile()

    @After fun cleanUp() {
        scratch.deleteRecursively()
    }

    private class FakeApi(
        private val answer: (Int) -> ApiResult<Unit> = { ApiResult.Ok(Unit) },
        private val gate: CountDownLatch? = null,
    ) : CallsApi {
        val uploads: MutableList<ChunkHeaders> = Collections.synchronizedList(mutableListOf())
        val started = CountDownLatch(1)

        override fun serverOrigin() = "https://a.example.com"
        override suspend fun start(threadId: String, deviceId: String, ring: List<String>): ApiResult<JoinGrant> = error("unused")
        override suspend fun join(callId: String, deviceId: String): ApiResult<JoinGrant> = error("unused")
        override suspend fun decline(callId: String): ApiResult<Unit> = error("unused")
        override suspend fun leave(callId: String, deviceId: String, finalSeq: Int): ApiResult<Unit> = error("unused")
        override suspend fun end(callId: String): ApiResult<Unit> = error("unused")
        override suspend fun ringState(callId: String): ApiResult<RingPoll> = error("unused")
        override suspend fun uploadChunk(callId: String, headers: ChunkHeaders, audio: ByteArray): ApiResult<Unit> {
            started.countDown()
            gate?.await(10, TimeUnit.SECONDS)
            uploads += headers
            return answer(uploads.size)
        }
    }

    private val stops = Collections.synchronizedList(mutableListOf<ChunkOutcome>())

    private fun recorder(api: CallsApi) = ChunkRecorder(
        callId = "call-1",
        deviceId = "android-dev1",
        api = api,
        scratchDir = scratch,
        serverOffsetMs = { 0L },
        onStopped = { stops += it },
        onSessionRefused = {},
        // A stand-in encoder that writes its scratch file like the real one.
        encode = { pcm, _, file -> file.writeBytes(ByteArray(16)); ByteArray(pcm.size / 100 + 1) },
    )

    /** [ms] of a loud tone through the sink, in 10 ms buffers as WebRTC delivers them. */
    private fun speak(rec: ChunkRecorder, ms: Int) {
        val frames = rate / 100
        var t = 0
        repeat(ms / 10) {
            val buf = ByteBuffer.allocate(frames * 2).order(ByteOrder.LITTLE_ENDIAN)
            repeat(frames) { buf.putShort((0.3 * 32767 * sin(2 * PI * 440 * t++ / rate)).toInt().toShort()) }
            buf.flip()
            rec.onData(buf, 16, rate, 1, frames, 0L)
        }
    }

    private fun scratchEmpty() = assertTrue("no audio left on the device", scratch.listFiles().isNullOrEmpty())

    @Test fun stopSendsTheLastPieceAsFinalAndAnswersItsSeq() {
        val api = FakeApi()
        val rec = recorder(api)
        speak(rec, 2_000)
        assertEquals(0, rec.stop())
        assertEquals(1, api.uploads.size)
        assertTrue(api.uploads[0].final)
        scratchEmpty()
    }

    @Test fun abortDropsTheOpenPieceAndSendsNothingAfter() {
        val api = FakeApi()
        val rec = recorder(api)
        speak(rec, 2_000)
        rec.abort()
        speak(rec, 2_000)
        // The engine still calls stop at /leave: nothing goes up, nothing was given a seq.
        assertEquals(-1, rec.stop())
        assertEquals(0, api.uploads.size)
        scratchEmpty()
    }

    @Test fun aPieceAlreadyOnItsWayFinishesAndCountsAtLeave() {
        // A closed piece (captured before the switch-off, which the server still takes)
        // is mid-upload when transcription goes off: it completes; nothing captured after does.
        val gate = CountDownLatch(1)
        val api = FakeApi(gate = gate)
        val rec = recorder(api)
        speak(rec, 31_000)
        assertTrue(api.started.await(10, TimeUnit.SECONDS))
        rec.abort()
        speak(rec, 31_000)
        gate.countDown()
        assertEquals(0, rec.stop())
        assertEquals(listOf(0), api.uploads.map { it.seq })
        scratchEmpty()
    }

    @Test fun theServersTranscriptionOffStopsTheRecorderAtOnce() {
        val api = FakeApi(answer = { ApiResult.Failure(409, "transcription_off", "This call is not being transcribed") })
        val rec = recorder(api)
        speak(rec, 31_000)
        speak(rec, 30_000)
        rec.stop()
        assertEquals(listOf(ChunkOutcome.STOP_TRANSCRIPTION_OFF), stops.toList())
        // One try of the first piece: a 409 is final, and the next pieces never go up.
        assertEquals(1, api.uploads.size)
        scratchEmpty()
    }
}
