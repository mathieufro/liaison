// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import android.media.MediaExtractor
import android.media.MediaFormat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.sin

/**
 * On a device or emulator (S9, S18): the AAC M4A writer produces a file the
 * platform reads back as AAC of the right length, and the recorder uploads a
 * call's pieces through the injected API with their headers.
 */
@RunWith(AndroidJUnit4::class)
class ChunkRecorderDeviceTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun tone(ms: Int, rate: Int, amp: Double = 0.3): ShortArray =
        ShortArray(rate * ms / 1000) { i -> (amp * 32767 * sin(2 * PI * 440 * i / rate)).toInt().toShort() }

    @Test
    fun encodesAacM4aTheExtractorReads() {
        val rate = 48_000
        val bytes = AacM4aEncoder.encode(tone(2_000, rate), rate, File.createTempFile("tone", ".m4a", context.cacheDir))
        assertTrue("non-empty", bytes.size > 1_000)
        // ISO BMFF: the `ftyp` box first.
        assertEquals("ftyp", String(bytes, 4, 4, Charsets.US_ASCII))
        val f = File.createTempFile("read", ".m4a", context.cacheDir)
        f.writeBytes(bytes)
        val ex = MediaExtractor()
        try {
            ex.setDataSource(f.absolutePath)
            assertEquals(1, ex.trackCount)
            val fmt = ex.getTrackFormat(0)
            assertEquals(MediaFormat.MIMETYPE_AUDIO_AAC, fmt.getString(MediaFormat.KEY_MIME))
            val durUs = fmt.getLong(MediaFormat.KEY_DURATION)
            assertTrue("duration $durUs", durUs in 1_900_000L..2_100_000L)
        } finally {
            ex.release()
            f.delete()
        }
    }

    @Test
    fun uploadsThePiecesWithTheirHeaders() {
        val api = FakeApi()
        var stoppedBy: ChunkOutcome? = null
        val rec = ChunkRecorder(
            callId = "11111111-2222-4333-8444-555555555555",
            deviceId = "android-devicetest",
            api = api,
            scratchDir = context.cacheDir,
            serverOffsetMs = { 1_000L },
            onStopped = { stoppedBy = it },
            onSessionRefused = {},
        )
        // 31 s of a voice-like tone in 10 ms buffers, as LiveKit's sink delivers.
        val rate = 48_000
        val pcm = tone(31_000, rate)
        val step = rate / 100
        val start = System.currentTimeMillis()
        var i = 0
        while (i < pcm.size) {
            val n = minOf(step, pcm.size - i)
            val buf = ByteBuffer.allocateDirect(n * 2).order(ByteOrder.LITTLE_ENDIAN)
            buf.asShortBuffer().put(pcm, i, n)
            rec.onData(buf, 16, rate, 1, n, 0)
            i += n
        }
        val finalSeq = rec.stop(waitMs = 60_000)
        assertEquals("two pieces: 30 s, then the last 2 s (1 s overlap)", 1, finalSeq)
        assertEquals(null, stoppedBy)
        assertEquals(listOf(0, 1), api.chunks.map { it.seq })
        val (first, last) = api.chunks
        assertEquals("android-devicetest", first.deviceId)
        assertEquals(30_000L, first.durationMs)
        assertEquals(false, first.final)
        assertEquals(true, last.final)
        assertEquals(2_000L, last.durationMs)
        // Server clock: the local capture time plus the offset.
        assertTrue(first.capturedAtServerMs in (start + 1_000 - 5_000)..(start + 1_000 + 5_000))
        assertEquals(first.capturedAtServerMs + 29_000, last.capturedAtServerMs)
        assertTrue(api.calls.all { !it.startsWith("chunk") || it.split(" ")[3].toInt() > 1_000 })
    }
}
