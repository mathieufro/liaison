// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import android.util.Log
import livekit.org.webrtc.AudioTrackSink
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking

/**
 * THE PHONE'S TRANSCRIPT RECORDER (spec C5, S9). The LiveKit local microphone
 * track's sample sink (the same audio the call publishes, after the platform's
 * echo cancellation; never a second AudioRecord) feeds the segmenter; every
 * ~30 s piece with speech in it becomes an AAC M4A and goes up to
 * `POST /api/calls/:id/chunks`, one at a time, in order, tried three times.
 * A 409 (another device of this person transcribes, or transcription went
 * off) or a 403/404 stops the recorder for good, like the web's.
 *
 * Bound to one call's server for its whole life: [api] is that call's (the engine binds
 * it when the call starts), so a piece never goes to a server the app switched to since.
 */
class ChunkRecorder(
    private val callId: String,
    deviceId: String,
    private val api: CallsApi,
    private val scratchDir: File,
    /** Milliseconds to add to this phone's clock to read the server's. */
    private val serverOffsetMs: () -> Long,
    private val onStopped: (ChunkOutcome) -> Unit,
    private val onSessionRefused: () -> Unit,
    /** PCM to M4A bytes (MediaCodec on a phone; the JVM tests pass their own). */
    private val encode: (ShortArray, Int, File) -> ByteArray = AacM4aEncoder::encode,
) : AudioTrackSink {
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "liaison-call-chunks") }
    private val segmenter = PcmSegmenter()
    private val sequencer = ChunkSequencer(deviceId)
    @Volatile private var stopped: ChunkOutcome? = null
    @Volatile private var closing = false

    val lastSeq: Int get() = sequencer.lastSeq

    override fun onData(
        audioData: ByteBuffer,
        bitsPerSample: Int,
        sampleRate: Int,
        numberOfChannels: Int,
        numberOfFrames: Int,
        absoluteCaptureTimestampMs: Long,
    ) {
        if (closing || stopped != null || bitsPerSample != 16) return
        val count = numberOfFrames * numberOfChannels
        val samples = ShortArray(count)
        val dup = audioData.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        dup.rewind()
        dup.asShortBuffer().get(samples, 0, minOf(count, dup.remaining() / 2))
        val at = System.currentTimeMillis()
        worker.execute {
            // Aborted while this buffer waited: it is dropped with the open piece.
            if (stopped != null || aborted) return@execute
            for (seg in segmenter.feed(samples, numberOfChannels, sampleRate, at)) send(seg)
        }
    }

    /** Closes the last piece and waits (up to `waitMs`) for the queue; answers the final seq. */
    fun stop(waitMs: Long = 20_000): Int {
        closing = true
        if (!worker.isShutdown) {
            worker.execute { if (!aborted && stopped == null) segmenter.flush(last = true)?.let { send(it) } }
            worker.shutdown()
        }
        worker.awaitTermination(waitMs, TimeUnit.MILLISECONDS)
        return sequencer.lastSeq
    }

    @Volatile private var aborted = false

    /**
     * Stops collecting at once: transcription went off, or another device of this person
     * records. The piece being collected (and any buffer still queued) is dropped, never
     * encoded or uploaded. A piece already closed and on its way up (captured before the
     * switch-off, which the server still takes, e798 spec) finishes its tries; [stop] then
     * waits for it and answers the last seq given out, for `/leave`.
     */
    fun abort() {
        closing = true
        aborted = true
        if (!worker.isShutdown) worker.shutdown()
    }

    private fun send(segment: PcmSegment) {
        if (stopped != null) return
        val headers = sequencer.plan(segment, serverOffsetMs()) ?: return
        scratchDir.mkdirs()
        val scratch = File.createTempFile("chunk", ".m4a", scratchDir)
        val audio = try {
            encode(segment.pcm, segment.sampleRate, scratch)
        } catch (e: Exception) {
            Log.w(TAG, "chunk ${headers.seq} not encoded", e)
            return
        } finally {
            // Nothing of the call stays on the phone: the piece lives in memory until sent.
            scratch.delete()
        }
        if (audio.size > ChunkRules.MAX_BYTES) return
        for ((attempt, delay) in RETRY_DELAYS_MS.withIndex()) {
            if (delay > 0) {
                try {
                    Thread.sleep(delay)
                } catch (_: InterruptedException) {
                    return
                }
            }
            // Aborted (transcription off, another device): nothing more goes up.
            if (stopped != null) return
            // The worker thread is this recorder's own: blocking it is the queue.
            val res = runBlocking { api.uploadChunk(callId, headers, audio) }
            val outcome = when (res) {
                is ApiResult.Ok -> ChunkOutcome.STORED
                is ApiResult.Failure -> chunkOutcome(res.status, res.code)
            }
            when (outcome) {
                ChunkOutcome.STORED, ChunkOutcome.DROP -> return
                ChunkOutcome.RETRY -> continue
                ChunkOutcome.SESSION -> {
                    onSessionRefused()
                    if (attempt == RETRY_DELAYS_MS.lastIndex) return
                }
                else -> {
                    stopped = outcome
                    onStopped(outcome)
                    return
                }
            }
        }
        Log.w(TAG, "chunk ${headers.seq} dropped after ${RETRY_DELAYS_MS.size} tries")
    }

    private companion object {
        const val TAG = "LiaisonCalls"
        val RETRY_DELAYS_MS = longArrayOf(0, 1_000, 4_000)
    }
}
