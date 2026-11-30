// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.sin

class ChunkPlanTest {
    @Test fun headersAreTheServersNames() {
        val h = ChunkHeaders("phone-1", 3, 1_700_000_000_123, 30_000, final = false).toMap()
        assertEquals(
            mapOf(
                "content-type" to "audio/mp4",
                "x-call-device" to "phone-1",
                "x-call-seq" to "3",
                "x-call-captured-at" to "1700000000123",
                "x-call-duration-ms" to "30000",
            ),
            h,
        )
        val last = ChunkHeaders("phone-1", 4, 1, 0, final = true).toMap()
        assertEquals("1", last["x-call-final"])
        assertEquals("1", last["x-call-duration-ms"])
    }

    @Test(expected = IllegalArgumentException::class)
    fun aMalformedDeviceIdIsRefused() {
        ChunkHeaders("bad id!", 0, 0, 1, false)
    }

    @Test fun clockOffsetMatchesTheWeb() {
        // Sent at 1000, answered at 1100, server read 8050 mid-way: offset 7000.
        assertEquals(7_000L, clockOffset(1_000, 1_100, 8_050))
        assertEquals(-50L, clockOffset(1_000, 1_000, 950))
    }

    private fun tone(ms: Int, rate: Int, amp: Double): ShortArray =
        ShortArray(rate * ms / 1000) { i -> (amp * 32767 * sin(2 * PI * 440 * i / rate)).toInt().toShort() }

    private fun feedAll(s: PcmSegmenter, pcm: ShortArray, rate: Int, startMs: Long, channels: Int = 1): List<PcmSegment> {
        val out = ArrayList<PcmSegment>()
        val step = rate / 100 * channels
        var t = startMs
        var i = 0
        while (i < pcm.size) {
            val end = minOf(pcm.size, i + step)
            out += s.feed(pcm.copyOfRange(i, end), channels, rate, t)
            t += 10
            i = end
        }
        return out
    }

    @Test fun cutsThirtySecondPiecesWithAOneSecondOverlap() {
        val rate = 16_000
        val s = PcmSegmenter()
        val cut = feedAll(s, tone(61_000, rate, 0.3), rate, startMs = 5_000)
        assertEquals(2, cut.size)
        assertEquals(5_000L, cut[0].startedAtLocalMs)
        assertEquals(30_000L, cut[0].durationMs)
        // The second starts 1 s before the first ended.
        assertEquals(34_000L, cut[1].startedAtLocalMs)
        assertEquals(30_000L, cut[1].durationMs)
        val rest = s.flush(last = true)
        assertNotNull(rest)
        assertTrue(rest!!.last)
        assertEquals(3_000L, rest.durationMs)
        assertNull(s.flush(last = true))
    }

    @Test fun downmixesStereo() {
        val s = PcmSegmenter(segmentMs = 100)
        val stereo = ShortArray(2 * 1600) { if (it % 2 == 0) 1000 else 3000 }
        val cut = s.feed(stereo, 2, 16_000, 0)
        assertEquals(1, cut.size)
        assertEquals(2000.toShort(), cut[0].pcm[0])
        assertEquals(100L, cut[0].durationMs)
    }

    @Test fun aRateChangeClosesThePiece() {
        val s = PcmSegmenter()
        s.feed(ShortArray(480), 1, 48_000, 0)
        val cut = s.feed(ShortArray(160), 1, 16_000, 10)
        assertEquals(1, cut.size)
        assertEquals(48_000, cut[0].sampleRate)
    }

    @Test fun silenceTakesNoSeqAndSpeechDoes() {
        val rate = 16_000
        val seq = ChunkSequencer("phone-1")
        val quiet = PcmSegmenter(segmentMs = 2_000).let { s -> feedAll(s, ShortArray(rate * 2), rate, 0) }
        assertEquals(1, quiet.size)
        assertNull(seq.plan(quiet[0], 100))
        assertEquals(-1, seq.lastSeq)
        val loud = PcmSegmenter(segmentMs = 2_000).let { s ->
            // Half a second of room noise, then a voice.
            val pcm = tone(500, rate, 0.002) + tone(1_500, rate, 0.3)
            feedAll(s, pcm, rate, 10_000)
        }
        val h = seq.plan(loud[0], 100)
        assertNotNull(h)
        assertEquals(0, h!!.seq)
        assertEquals(10_100L, h.capturedAtServerMs)
        assertEquals(2_000L, h.durationMs)
        assertFalse(h.final)
        assertEquals(0, seq.lastSeq)
    }

    @Test fun speechGateMatchesTheDictationGate() {
        assertEquals(0.01, SpeechGate.threshold(0.001), 1e-9)
        assertEquals(0.05, SpeechGate.threshold(0.5), 1e-9)
        assertEquals(0.03, SpeechGate.threshold(0.01), 1e-9)
        assertEquals(0.02, SpeechGate.ambientOf(listOf(0.5, 0.01, 0.02, 0.03, 0.02, 0.4))!!, 1e-9)
        assertTrue(SpeechGate.heardSpeech(listOf(0.2, 0.2, 0.2, 0.2), 0.001))
        assertFalse(SpeechGate.heardSpeech(listOf(0.2, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0), 0.001))
    }

    @Test fun uploadOutcomes() {
        assertEquals(ChunkOutcome.STORED, chunkOutcome(201, null))
        assertEquals(ChunkOutcome.STORED, chunkOutcome(200, null))
        assertEquals(ChunkOutcome.STOP_OTHER_DEVICE, chunkOutcome(409, "transcribing_on_other_device"))
        assertEquals(ChunkOutcome.STOP_TRANSCRIPTION_OFF, chunkOutcome(409, "transcription_off"))
        assertEquals(ChunkOutcome.STOP_REMOVED, chunkOutcome(403, null))
        assertEquals(ChunkOutcome.SESSION, chunkOutcome(401, null))
        assertEquals(ChunkOutcome.RETRY, chunkOutcome(503, null))
        assertEquals(ChunkOutcome.RETRY, chunkOutcome(0, null))
        assertEquals(ChunkOutcome.DROP, chunkOutcome(400, "bad_chunk_headers"))
    }
}
