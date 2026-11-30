// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.assist

import java.io.File
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.CleanDictationRequest
import sh.liaison.core.contract.ProofreadTextRequest
import sh.liaison.core.contract.ProofreadTextRequestFormat

/** One take of the microphone into [file] (AAC in MP4: `audio/mp4`). */
interface AudioCapture {
    /** Starts recording into [file]; throws when the microphone cannot be opened. */
    fun start(file: File)

    /** The loudest level since the last call, 0..1 (the waveform and the "no speech" check). */
    fun level(): Float

    /** Stops and closes the file (it holds the take). */
    fun stop()

    /** Stops and drops the take. */
    fun cancel()
}

/** Why a take inserted nothing, in words the recorder line shows. */
sealed interface DictationError {
    /** The server's own message, in the user's language. */
    data class Server(val message: String) : DictationError

    data object NoSpeech : DictationError

    data object Network : DictationError

    data object RateLimited : DictationError

    data object Permission : DictationError

    data object NoDevice : DictationError

    /** The mic was taken mid-take (a call, another app): what was recorded before was inserted. */
    data object MicLost : DictationError

    data object Failed : DictationError
}

sealed interface DictationState {
    data object Idle : DictationState

    /** The system prompt for RECORD_AUDIO is up. */
    data object Requesting : DictationState

    data class Recording(val elapsedMs: Long, val levels: List<Float>) : DictationState

    data class Transcribing(val levels: List<Float>) : DictationState

    data class Failed(val error: DictationError) : DictationState
}

/**
 * Dictation for one composer (web ComposerAssist): records only between the user's tap
 * and Stop (or Discard, leaving the screen, backgrounding: [discard]); a long take is cut
 * into segments of [segmentMs] transcribed in order, joined, then cleaned once when the
 * user's setting says so; the take stops itself at [maxMs]. Every audio file is deleted
 * right after its upload, and on discard. A segment with no level above [silenceLevel]
 * is not uploaded. The text goes to [onText] for the field and caret the take began in.
 */
class DictationController(
    private val api: LiaisonApi,
    private val scope: CoroutineScope,
    private val capture: () -> AudioCapture,
    private val workDir: File,
    private val segmentMs: Long = 45_000,
    private val maxMs: Long = 300_000,
    private val tickMs: Long = 100,
    private val silenceLevel: Float = 0.02f,
    private val language: () -> String? = { null },
) {
    private val _state = MutableStateFlow<DictationState>(DictationState.Idle)
    val state: StateFlow<DictationState> = _state.asStateFlow()

    /** The take ran into the 5 minute cap (the recorder line says so while inserting). */
    private val _capped = MutableStateFlow(false)
    val capped: StateFlow<Boolean> = _capped.asStateFlow()

    private var recorder: AudioCapture? = null
    private val segments = mutableListOf<Pair<File, Float>>()
    private var current: File? = null
    private var peak = 0f
    private var ticker: Job? = null
    private var upload: Job? = null
    private var onText: ((String) -> Unit)? = null

    fun requesting() = _state.update { DictationState.Requesting }

    fun permissionDenied() = _state.update { DictationState.Failed(DictationError.Permission) }

    /** Permission granted: the take starts now. [insert] receives the text at the end. */
    fun start(insert: (String) -> Unit) {
        if (_state.value is DictationState.Recording || _state.value is DictationState.Transcribing) return
        onText = insert
        _capped.value = false
        segments.clear()
        workDir.mkdirs()
        val rec = capture()
        try {
            openSegment(rec)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            cleanFiles()
            _state.value = DictationState.Failed(DictationError.NoDevice)
            return
        }
        recorder = rec
        _state.value = DictationState.Recording(0, emptyList())
        ticker = scope.launch {
            var elapsed = 0L
            var sinceSegment = 0L
            val levels = ArrayDeque<Float>()
            while (isActive) {
                delay(tickMs)
                elapsed += tickMs
                sinceSegment += tickMs
                // The recorder throws when the mic is taken (a call, another app): the take
                // ends there, never the app.
                val level = try {
                    rec.level()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    micLost(rec)
                    break
                }
                peak = maxOf(peak, level)
                levels.addLast(level)
                while (levels.size > WAVE_POINTS) levels.removeFirst()
                _state.value = DictationState.Recording(elapsed, levels.toList())
                if (elapsed >= maxMs) {
                    _capped.value = true
                    stop()
                    break
                }
                if (sinceSegment >= segmentMs) {
                    closeSegment(rec)
                    try {
                        openSegment(rec)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        micLost(rec)
                        break
                    }
                    sinceSegment = 0
                }
            }
        }
    }

    /** The mic went away mid-take: its partial segment is dropped, what was recorded before is inserted. */
    private fun micLost(rec: AudioCapture) {
        if (recorder !== rec) return
        recorder = null
        runCatching { rec.cancel() }
        current?.delete()
        current = null
        workDir.listFiles()?.filter { f -> segments.none { it.first == f } }?.forEach { it.delete() }
        if (segments.isEmpty()) {
            _state.value = DictationState.Failed(DictationError.NoDevice)
            return
        }
        transcribe(interrupted = true)
    }

    /** Stop and insert: the segments are uploaded in order, then deleted. */
    fun stop() {
        val rec = recorder ?: return
        recorder = null
        ticker?.cancel()
        closeSegment(rec)
        transcribe(interrupted = false)
    }

    private fun transcribe(interrupted: Boolean) {
        val levels = (_state.value as? DictationState.Recording)?.levels.orEmpty()
        _state.value = DictationState.Transcribing(levels)
        val takes = segments.toList()
        segments.clear()
        upload = scope.launch {
            try {
                val spoken = takes.filter { it.second >= silenceLevel }
                takes.filter { it.second < silenceLevel }.forEach { it.first.delete() }
                if (spoken.isEmpty()) {
                    _state.value = DictationState.Failed(if (interrupted) DictationError.MicLost else DictationError.NoSpeech)
                    return@launch
                }
                val several = spoken.size > 1
                val texts = mutableListOf<String>()
                var autoClean = true
                for ((file, _) in spoken) {
                    try {
                        val bytes = file.readBytes()
                        val answer = api.transcribeAudio(bytes, AUDIO_TYPE, clean = if (several) false else null, language = language()).data
                        texts += if (several) answer.raw else answer.cleaned
                    } finally {
                        file.delete()
                    }
                }
                var text = texts.filter { it.isNotBlank() }.joinToString(" ").trim()
                if (several && text.isNotEmpty()) {
                    autoClean = try {
                        api.getAssistCapabilities().data.autoClean
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: ApiError) {
                        true
                    }
                    if (autoClean) {
                        // A failed clean-up answers the raw text: it is still inserted.
                        text = runCatching { api.cleanDictation(CleanDictationRequest(text = text, language = language())).data.cleaned }.getOrNull()?.ifBlank { null } ?: text
                    }
                }
                if (text.isEmpty()) {
                    _state.value = DictationState.Failed(if (interrupted) DictationError.MicLost else DictationError.NoSpeech)
                    return@launch
                }
                onText?.invoke(text)
                // A lost mic is said after what was recorded lands.
                _state.value = if (interrupted) DictationState.Failed(DictationError.MicLost) else DictationState.Idle
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _state.value = DictationState.Failed(errorOf(e))
            } catch (_: java.io.IOException) {
                _state.value = DictationState.Failed(DictationError.Failed)
            } finally {
                takes.forEach { it.first.delete() }
            }
        }
    }

    /** Discard, leaving the screen, the app in the background: the take is dropped, the mic released. */
    fun discard() {
        ticker?.cancel()
        // A take being transcribed stops too: no further segment is uploaded (or paid for).
        upload?.cancel()
        upload = null
        runCatching { recorder?.cancel() }
        recorder = null
        cleanFiles()
        _state.value = DictationState.Idle
    }

    fun dismiss() {
        if (_state.value is DictationState.Failed) _state.value = DictationState.Idle
    }

    private fun openSegment(rec: AudioCapture) {
        val file = File(workDir, "take-${System.nanoTime()}.m4a")
        current = file
        peak = 0f
        rec.start(file)
    }

    private fun closeSegment(rec: AudioCapture) {
        val file = current ?: return
        current = null
        runCatching { rec.stop() }
        segments += file to peak
    }

    private fun cleanFiles() {
        current?.delete()
        current = null
        segments.forEach { it.first.delete() }
        segments.clear()
        workDir.listFiles()?.forEach { it.delete() }
    }

    companion object {
        const val AUDIO_TYPE = "audio/mp4"
        const val WAVE_POINTS = 40

        fun errorOf(e: ApiError): DictationError =
            when (e) {
                is ApiError.Offline -> DictationError.Network
                is ApiError.RateLimited -> DictationError.RateLimited
                is ApiError.Http -> if (e.serverMessage.isNotBlank() && !e.isServerError) DictationError.Server(e.serverMessage) else DictationError.Failed
                else -> DictationError.Failed
            }
    }
}

/**
 * The magic wand ("Fix spelling & grammar"): the selection, else the whole field, sent to
 * the proofread route; exactly that region is replaced. A failure leaves the text as it was.
 * The answer applies only to the text it was given: text typed while the call ran is kept
 * (the fix lands where its region moved to), and an edit inside the region refuses it.
 */
class Proofreader(private val api: LiaisonApi) {
    /** What the route answered for [original]'s `[from, to)` region. */
    data class Fix(val original: String, val from: Int, val to: Int, val fixed: String) {
        /**
         * The fix applied to the field as it is now, with the corrected region's new range;
         * null when the field changed inside the region meanwhile (nothing is replaced).
         */
        fun applyTo(current: String): Pair<String, IntRange>? {
            if (current == original) return original.substring(0, from) + fixed + original.substring(to) to (from until from + fixed.length)
            // The one span the user edited: what is left once the common head and tail are set aside.
            var p = 0
            val max = minOf(original.length, current.length)
            while (p < max && original[p] == current[p]) p++
            var s = 0
            while (s < max - p && original[original.length - 1 - s] == current[current.length - 1 - s]) s++
            val editedEnd = original.length - s
            val shift = current.length - original.length
            // An edit that continues a word of the region at its edge is an edit of the region.
            val glued = (p == to && to > 0 && p < current.length && current[p].isLetterOrDigit() && original[to - 1].isLetterOrDigit()) ||
                (editedEnd == from && from < original.length && from + shift > 0 && current[from + shift - 1].isLetterOrDigit() && original[from].isLetterOrDigit())
            return when {
                glued -> null
                // Typed after the region: the region sits where it was.
                p >= to -> current.substring(0, from) + fixed + current.substring(to) to (from until from + fixed.length)
                // Typed before the region: it moved by the length difference.
                editedEnd <= from -> {
                    current.substring(0, from + shift) + fixed + current.substring(to + shift) to (from + shift until from + shift + fixed.length)
                }
                else -> null
            }
        }
    }

    /** The route's answer for the selection (else the whole text), or null when there is nothing to fix. */
    suspend fun proofread(text: String, start: Int, end: Int, html: Boolean = false): Fix? {
        val (from, to) = if (start == end) 0 to text.length else minOf(start, end) to maxOf(start, end)
        val region = text.substring(from, to)
        if (region.isBlank()) return null
        val fixed = try {
            api.proofreadText(ProofreadTextRequest(if (html) ProofreadTextRequestFormat.HTML else ProofreadTextRequestFormat.TEXT, region)).data.text
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            throw ProofreadFailed()
        }
        return Fix(text, from, to, fixed)
    }

    /** The new text and the corrected region's range, or null when nothing changed or the call failed. */
    suspend fun fix(text: String, start: Int, end: Int, html: Boolean = false): Pair<String, IntRange>? = proofread(text, start, end, html)?.applyTo(text)

    class ProofreadFailed : Exception("proofread failed")

    companion object {
        /** [fix] applied to the field now, the corrected region selected; null when it was refused. */
        fun applyToField(current: androidx.compose.ui.text.input.TextFieldValue, fix: Fix): androidx.compose.ui.text.input.TextFieldValue? {
            val (text, range) = fix.applyTo(current.text) ?: return null
            return androidx.compose.ui.text.input.TextFieldValue(text, androidx.compose.ui.text.TextRange(range.first, range.last + 1))
        }
    }
}

/** Where a take's text lands in its field. */
object DictationInsert {
    /**
     * At the caret held when the take began while the field is as it was then; once the text
     * changed meanwhile, at the current caret (the held one may point elsewhere now).
     */
    fun into(
        value: androidx.compose.ui.text.input.TextFieldValue,
        heldCaret: Int,
        heldText: String,
        text: String,
    ): androidx.compose.ui.text.input.TextFieldValue {
        val at = (if (value.text == heldText) heldCaret else value.selection.start).coerceIn(0, value.text.length)
        val sep = if (at > 0 && !value.text[at - 1].isWhitespace()) " " else ""
        val joined = value.text.substring(0, at) + sep + text + value.text.substring(at)
        return androidx.compose.ui.text.input.TextFieldValue(joined, androidx.compose.ui.text.TextRange(at + sep.length + text.length))
    }
}
