// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.min
import sh.liaison.calls.CallParticipant

/**
 * THE CALL STAGE'S LAYOUT, as pure functions (the web's stage-layout.ts): how many columns a
 * grid of N tiles takes in a box, which item holds the big stage (a pin, else the latest
 * screen share, else the speaker when the layout asks for one), who sits in the filmstrip,
 * and the speaking highlight's debounce. No Compose, no LiveKit: the stage feeds these.
 */
data class StageItem(val identity: String, val screen: Boolean) {
    val key: String get() = if (screen) "$identity:screen" else "$identity:person"
}

enum class StageReason { PINNED, SHARE, SPEAKER }

enum class StagePreference { AUTO, TILED, SPOTLIGHT }

data class GridDims(val cols: Int, val rows: Int, val tileW: Float, val tileH: Float)

data class StageLayout(
    /** The big item (stage mode), null in grid mode. */
    val stage: StageItem?,
    val reason: StageReason?,
    /** The other items beside the stage (empty in spotlight). */
    val filmstrip: List<StageItem>,
    /** Equal tiles (grid mode). */
    val grid: List<StageItem>,
    /** This device's own camera in a small corner tile (grid mode, others present). */
    val selfView: StageItem?,
) {
    val staged: Boolean get() = stage != null
}

object CallStageLayout {
    /** "Auto" puts the speaker on stage only from this many people on. */
    const val AUTO_SPEAKER_MIN_PEOPLE = 5

    /** A raw "speaking" must hold this long before the outline shows. */
    const val SPEAK_IN_MS = 300L

    /** The outline stays this long after the voice stops (no flicker between words). */
    const val SPEAK_OUT_MS = 800L

    /** A new speaker takes the stage after this much continuous speech. */
    const val STAGE_SWITCH_MS = 1500L

    /** The controls hide after this long without a touch. */
    const val CONTROLS_HIDE_MS = 4000L

    /**
     * The grid that gives [count] tiles of one aspect ratio the largest size inside a box
     * (every column count is tried). A landscape box prefers rows of side-by-side tiles: a
     * taller-than-wide grid must win by more than 15% to be taken.
     */
    fun gridDims(count: Int, width: Float, height: Float, aspect: Float, gap: Float = 8f): GridDims {
        if (count <= 0 || width <= 0f || height <= 0f) return GridDims(0, 0, 0f, 0f)
        var best = GridDims(1, count, 0f, 0f)
        var bestScore = 0f
        val landscape = width >= height
        for (cols in 1..count) {
            val rows = ceil(count / cols.toFloat()).toInt()
            val maxW = (width - gap * (cols - 1)) / cols
            val maxH = (height - gap * (rows - 1)) / rows
            if (maxW <= 0f || maxH <= 0f) continue
            val tileW = min(maxW, maxH * aspect)
            val score = if (landscape && rows > cols) tileW * 0.85f else tileW
            if (score > bestScore) {
                bestScore = score
                best = GridDims(cols, rows, floor(tileW), floor(tileW / aspect))
            }
        }
        return best
    }

    /**
     * Which item holds the stage: a pin (still present), else the latest screen share, else
     * (spotlight, or auto with five people or more) the current speaker. In grid mode the
     * others share the space and this device's camera is a small self-view.
     */
    fun choose(
        participants: List<CallParticipant>,
        shareOrder: List<String>,
        pinned: String?,
        preference: StagePreference,
        stageSpeaker: String?,
    ): StageLayout {
        val all = buildList {
            for (p in participants) {
                add(StageItem(p.identity, screen = false))
                if (p.sharing) add(StageItem(p.identity, screen = true))
            }
        }
        val sharing = shareOrder.filter { id -> participants.any { it.identity == id && it.sharing } }
        val latestShare = sharing.lastOrNull()
        val remotes = participants.filter { !it.isLocal }
        var stage: StageItem? = null
        var reason: StageReason? = null
        if (pinned != null && all.any { it.key == pinned }) {
            stage = all.first { it.key == pinned }
            reason = StageReason.PINNED
        } else if (latestShare != null) {
            stage = StageItem(latestShare, screen = true)
            reason = StageReason.SHARE
        } else if (preference != StagePreference.TILED) {
            val wantsSpeaker = preference == StagePreference.SPOTLIGHT || participants.size >= AUTO_SPEAKER_MIN_PEOPLE
            if (wantsSpeaker && remotes.isNotEmpty()) {
                val speaker = stageSpeaker?.takeIf { s -> remotes.any { it.identity == s } } ?: remotes.first().identity
                stage = StageItem(speaker, screen = false)
                reason = StageReason.SPEAKER
            }
        }
        if (stage != null) {
            val filmstrip = if (preference == StagePreference.SPOTLIGHT && reason != StageReason.SHARE) {
                emptyList()
            } else {
                // Screens first (one tap from the stage), then people in call order.
                (all.filter { it.screen } + all.filter { !it.screen }).filter { it.key != stage.key }
            }
            return StageLayout(stage, reason, filmstrip, emptyList(), null)
        }
        val local = participants.firstOrNull { it.isLocal }
        if (remotes.isEmpty()) {
            return StageLayout(null, null, emptyList(), listOfNotNull(local?.let { StageItem(it.identity, false) }), null)
        }
        return StageLayout(null, null, emptyList(), remotes.map { StageItem(it.identity, false) }, local?.let { StageItem(it.identity, false) })
    }

    /** The share order after a new reading: new sharers appended, stopped ones dropped. */
    fun nextShareOrder(prev: List<String>, sharingNow: List<String>): List<String> {
        val kept = prev.filter { it in sharingNow }.toMutableList()
        for (id in sharingNow) if (id !in kept) kept += id
        return kept
    }

    /** A share that just started clears the pin, so it takes the stage. */
    fun nextPinOnShares(pinned: String?, prevOrder: List<String>, nextOrder: List<String>): String? =
        if (nextOrder.any { it !in prevOrder }) null else pinned

    /** One person's debounced speaking state. */
    data class SpeakerTrack(val raw: Boolean, val since: Long, val shown: Boolean)

    /**
     * One reading of who is speaking folded into the debounced state: shown after
     * [SPEAK_IN_MS] of speech, hidden after [SPEAK_OUT_MS] of silence. The first reading
     * (joining a call already under way) is taken as it is.
     */
    fun stepSpeaking(prev: Map<String, SpeakerTrack>, raw: Map<String, Boolean>, now: Long): Map<String, SpeakerTrack> {
        val first = prev.isEmpty()
        return raw.mapValues { (id, speaking) ->
            val was = prev[id]
            val since = if (was != null && was.raw == speaking) was.since else now
            var shown = if (first) speaking else was?.shown ?: false
            if (speaking && !shown && now - since >= SPEAK_IN_MS) shown = true
            if (!speaking && shown && now - since >= SPEAK_OUT_MS) shown = false
            SpeakerTrack(speaking, since, shown)
        }
    }

    /**
     * The speaker the stage follows: the first person who speaks takes it; someone else takes
     * it only after [STAGE_SWITCH_MS] of continuous speech, so two people talking over each
     * other do not swap the stage back and forth. A current speaker who left is dropped.
     */
    fun stepStageSpeaker(current: String?, speaking: Map<String, SpeakerTrack>, candidates: List<String>, now: Long): String? {
        val kept = current?.takeIf { speaking.containsKey(it) }
        for (id in candidates) {
            if (id == kept) continue
            val t = speaking[id] ?: continue
            if (!t.raw) continue
            if (kept == null) return id
            if (now - t.since >= STAGE_SWITCH_MS) return id
        }
        return kept
    }
}
