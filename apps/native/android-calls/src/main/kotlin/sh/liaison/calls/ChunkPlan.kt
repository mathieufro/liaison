// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong
import kotlin.math.sqrt

/**
 * The transcript chunks' rules, shared with the web recorder (apps/web
 * modules/calls/chunk-recorder.ts, assist/dictation-*.ts) and kept free of
 * Android so the JVM tests cover them: the 30 s cut with a 1 s overlap, the
 * speech gate that keeps silence from costing a seq, the headers of
 * `POST /api/calls/:id/chunks`, and the server clock offset.
 */
object ChunkRules {
    const val SEGMENT_MS = 30_000L
    const val OVERLAP_MS = 1_000L
    const val SPEECH_FRAME_MS = 50
    const val AMBIENT_WINDOW = 4
    const val SPEECH_OVER_AMBIENT = 3.0
    const val SPEECH_RMS_FLOOR = 0.01
    const val SPEECH_RMS_CEILING = 0.05
    const val MIN_SPEECH_FRAMES = 4
    /** The server's cap (CALL_CHUNK_MAX_BYTES). */
    const val MAX_BYTES = 2 * 1024 * 1024
    const val CONTENT_TYPE = "audio/mp4"
    val DEVICE_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
}

/** One upload's headers, exactly as chunk-routes.ts reads them. */
data class ChunkHeaders(
    val deviceId: String,
    val seq: Int,
    val capturedAtServerMs: Long,
    val durationMs: Long,
    val final: Boolean,
) {
    init {
        require(ChunkRules.DEVICE_ID.matches(deviceId)) { "device id" }
        require(seq >= 0) { "seq" }
    }

    fun toMap(): Map<String, String> = buildMap {
        put("content-type", ChunkRules.CONTENT_TYPE)
        put("x-call-device", deviceId)
        put("x-call-seq", seq.toString())
        put("x-call-captured-at", capturedAtServerMs.toString())
        put("x-call-duration-ms", max(1L, durationMs).toString())
        if (final) put("x-call-final", "1")
    }
}

/** Milliseconds to add to this phone's clock to read the server's (web clock.ts). */
fun clockOffset(sentAtMs: Long, receivedAtMs: Long, serverNowMs: Long): Long {
    val rtt = max(0L, receivedAtMs - sentAtMs)
    return (serverNowMs + rtt / 2.0 - receivedAtMs).roundToLong()
}

/** The dictation speech gate (apps/web/src/lib/audio/speech-gate.ts). */
object SpeechGate {
    fun ambientOf(levels: List<Double>): Double? {
        if (levels.isEmpty()) return null
        if (levels.size <= ChunkRules.AMBIENT_WINDOW) return levels.sum() / levels.size
        var quietest = Double.POSITIVE_INFINITY
        var sum = 0.0
        for (i in levels.indices) {
            sum += levels[i]
            if (i >= ChunkRules.AMBIENT_WINDOW) sum -= levels[i - ChunkRules.AMBIENT_WINDOW]
            if (i >= ChunkRules.AMBIENT_WINDOW - 1) quietest = min(quietest, sum / ChunkRules.AMBIENT_WINDOW)
        }
        return quietest
    }

    fun threshold(ambient: Double): Double =
        min(ChunkRules.SPEECH_RMS_CEILING, max(ChunkRules.SPEECH_RMS_FLOOR, ambient * ChunkRules.SPEECH_OVER_AMBIENT))

    fun heardSpeech(levels: List<Double>, ambient: Double): Boolean {
        if (levels.isEmpty()) return false
        val t = threshold(ambient)
        val needed = min(ChunkRules.MIN_SPEECH_FRAMES, (levels.size + 1) / 2)
        return levels.count { it > t } >= needed
    }
}

/** A cut piece of mono 16-bit PCM, ready for the encoder. */
class PcmSegment(
    /** Local wall clock (ms) of the first sample. */
    val startedAtLocalMs: Long,
    val sampleRate: Int,
    val pcm: ShortArray,
    /** RMS per 50 ms frame, for the speech gate. */
    val levels: List<Double>,
    /** The last piece of the call (stop): carries x-call-final if sent. */
    val last: Boolean,
) {
    val durationMs: Long get() = pcm.size * 1000L / sampleRate
}

/**
 * Cuts the local microphone's PCM (LiveKit's local track sink hands 10 ms
 * buffers) into ~30 s pieces, each starting OVERLAP_MS before the previous
 * ended so a word at the cut is whole in one of them. Downmixes to mono.
 * A change of sample rate closes the piece (the encoder is per piece).
 */
class PcmSegmenter(
    private val segmentMs: Long = ChunkRules.SEGMENT_MS,
    private val overlapMs: Long = ChunkRules.OVERLAP_MS,
) {
    private var rate = 0
    private var buf = ShortArray(0)
    private var len = 0
    private var startedAt = 0L
    private var frameSum = 0.0
    private var frameCount = 0
    private val levels = ArrayList<Double>()

    /**
     * Feeds one buffer of interleaved 16-bit samples; answers the pieces it
     * completed (zero or one, two after a rate change).
     */
    fun feed(samples: ShortArray, channels: Int, sampleRate: Int, capturedAtLocalMs: Long): List<PcmSegment> {
        require(channels >= 1 && sampleRate > 0)
        val out = ArrayList<PcmSegment>(1)
        if (rate != 0 && sampleRate != rate) {
            flush(last = false)?.let { out += it }
            len = 0
        }
        if (len == 0) {
            rate = sampleRate
            startedAt = capturedAtLocalMs
            levels.clear()
            frameSum = 0.0
            frameCount = 0
        }
        val frames = samples.size / channels
        ensure(len + frames)
        val frameSamples = sampleRate * ChunkRules.SPEECH_FRAME_MS / 1000
        for (i in 0 until frames) {
            var acc = 0
            for (c in 0 until channels) acc += samples[i * channels + c]
            val v = (acc / channels).toShort()
            buf[len++] = v
            val f = v / 32768.0
            frameSum += f * f
            if (++frameCount >= frameSamples) {
                levels += sqrt(frameSum / frameCount)
                frameSum = 0.0
                frameCount = 0
            }
        }
        if (len.toLong() * 1000 / rate >= segmentMs) {
            out += cutWithOverlap()
        }
        return out
    }

    /** Closes the open piece (leave, mute, track change). Null when nothing was captured. */
    fun flush(last: Boolean): PcmSegment? {
        if (len == 0) return null
        val seg = PcmSegment(startedAt, rate, buf.copyOf(len), levels.toList(), last)
        len = 0
        levels.clear()
        frameSum = 0.0
        frameCount = 0
        return seg
    }

    private fun cutWithOverlap(): PcmSegment {
        val seg = PcmSegment(startedAt, rate, buf.copyOf(len), levels.toList(), last = false)
        val keep = (overlapMs * rate / 1000).toInt().coerceAtMost(len)
        System.arraycopy(buf, len - keep, buf, 0, keep)
        startedAt += (len - keep) * 1000L / rate
        len = keep
        // The kept frames' levels: the last `keep` worth of 50 ms frames.
        val keepFrames = (overlapMs / ChunkRules.SPEECH_FRAME_MS).toInt()
        val tail = levels.takeLast(keepFrames)
        levels.clear()
        levels.addAll(tail)
        return seg
    }

    private fun ensure(n: Int) {
        if (n <= buf.size) return
        buf = buf.copyOf(max(n, buf.size * 2).coerceAtLeast(48_000))
    }
}

/**
 * Seq numbering and the speech gate across the call: silence takes no seq,
 * and the call's ambient level is judged over every piece so far (the web
 * recorder judges the whole take the same way).
 */
class ChunkSequencer(private val deviceId: String) {
    private var nextSeq = 0
    private val history = ArrayList<Double>()

    /** The last seq given out, -1 when none (`/leave` carries it as finalSeq). */
    val lastSeq: Int get() = nextSeq - 1

    /**
     * Headers for this piece, or null when it carries no speech (not sent).
     * `final` marks the call's last piece; a silent last piece still leaves
     * the server the finalSeq of /leave to close the transcript.
     */
    fun plan(segment: PcmSegment, serverOffsetMs: Long): ChunkHeaders? {
        history += segment.levels
        if (history.size > 2400) history.subList(0, history.size - 2400).clear()
        val ambient = SpeechGate.ambientOf(history)
        if (ambient == null || !SpeechGate.heardSpeech(segment.levels, ambient)) return null
        return ChunkHeaders(
            deviceId = deviceId,
            seq = nextSeq++,
            capturedAtServerMs = segment.startedAtLocalMs + serverOffsetMs,
            durationMs = segment.durationMs,
            final = segment.last,
        )
    }
}

/** What an upload's answer means for the recorder (web chunk-recorder.ts `stopReasonOf`). */
enum class ChunkOutcome { STORED, RETRY, DROP, STOP_OTHER_DEVICE, STOP_TRANSCRIPTION_OFF, STOP_REMOVED, SESSION }

fun chunkOutcome(status: Int, code: String?): ChunkOutcome = when {
    status in 200..299 -> ChunkOutcome.STORED
    status == 401 -> ChunkOutcome.SESSION
    status == 409 && code == "transcribing_on_other_device" -> ChunkOutcome.STOP_OTHER_DEVICE
    status == 409 && code == "transcription_off" -> ChunkOutcome.STOP_TRANSCRIPTION_OFF
    status == 403 || status == 404 -> ChunkOutcome.STOP_REMOVED
    status == 0 || status == 408 || status == 429 || status >= 500 -> ChunkOutcome.RETRY
    else -> ChunkOutcome.DROP
}
