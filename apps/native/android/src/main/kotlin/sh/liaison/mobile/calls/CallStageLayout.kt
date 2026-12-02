// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt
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

/** A rectangle in the stage's coordinates (dp), Compose-free so the rules stay unit-testable. */
data class StageRect(val x: Float, val y: Float, val w: Float, val h: Float) {
    val right: Float get() = x + w
    val bottom: Float get() = y + h

    fun contains(o: StageRect): Boolean = o.x >= x - 0.01f && o.y >= y - 0.01f && o.right <= right + 0.01f && o.bottom <= bottom + 0.01f
}

data class StageLayout(
    /** The big item (stage mode), null in grid mode. */
    val stage: StageItem?,
    val reason: StageReason?,
    /** The other items beside the stage (empty in spotlight). */
    val filmstrip: List<StageItem>,
    /** Equal tiles (grid mode), at most [CallStageLayout.GRID_CAP]. */
    val grid: List<StageItem>,
    /**
     * This device's own camera, floating INSIDE the other person's tile (a two-person call
     * only; from three people on, this device is an ordinary grid tile).
     */
    val selfView: StageItem?,
    /** People past the grid's cap: the last cell says "+N" and opens People. */
    val gridOverflow: Int = 0,
    /** Nobody else is in the call yet: the stage shows the waiting card. */
    val alone: Boolean = false,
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

    /** The grid shows at most this many cells; past it the last one is "+N". */
    const val GRID_CAP = 25

    /** A cell's aspect stays between 4:3 and 16:9 (or their portrait mirror in a portrait box). */
    const val MIN_ASPECT = 4f / 3f
    const val MAX_ASPECT = 16f / 9f

    /** The aspect range of a box's cells: landscape cells in a landscape box, portrait ones (3:4 to 9:16) in a portrait box. */
    fun aspectRange(width: Float, height: Float): ClosedFloatingPointRange<Float> =
        if (width >= height) MIN_ASPECT..MAX_ASPECT else (1f / MAX_ASPECT)..(1f / MIN_ASPECT)

    /** A rectangle of [width] x [height] shrunk on one axis so its aspect is in [range]. */
    fun clamp(width: Float, height: Float, range: ClosedFloatingPointRange<Float>): Pair<Float, Float> {
        if (width <= 0f || height <= 0f) return 0f to 0f
        val aspect = width / height
        return when {
            aspect > range.endInclusive -> height * range.endInclusive to height
            aspect < range.start -> width to width / range.start
            else -> width to height
        }
    }

    /**
     * The grid that FILLS the box (e798 B1): every column count is tried, each cell takes its
     * share of the box (`(W - gaps) / cols` by `(H - gaps) / rows`), clamped to the aspect range
     * (the slack goes to one axis only), and the largest cell AREA wins. The video is cropped to
     * fill its cell.
     */
    fun gridDims(count: Int, width: Float, height: Float, gap: Float = 8f): GridDims {
        if (count <= 0 || width <= 0f || height <= 0f) return GridDims(0, 0, 0f, 0f)
        val range = aspectRange(width, height)
        var best = GridDims(1, count, 0f, 0f)
        var bestArea = 0f
        for (cols in 1..count) {
            val rows = ceil(count / cols.toFloat()).toInt()
            val cellW = (width - gap * (cols - 1)) / cols
            val cellH = (height - gap * (rows - 1)) / rows
            if (cellW <= 0f || cellH <= 0f) continue
            val (w, h) = clamp(cellW, cellH, range)
            if (w * h > bestArea + 0.5f) {
                bestArea = w * h
                best = GridDims(cols, rows, floor(w), floor(h))
            }
        }
        return best
    }

    /**
     * The big stage tile inside its box (e798 B3): as large as the box allows with its aspect
     * clamped (people are cropped to fill, never letterboxed), centred.
     */
    fun stageFrame(width: Float, height: Float): StageRect {
        val (w, h) = clamp(width, height, aspectRange(width, height))
        return StageRect(((width - w) / 2f).roundToInt().toFloat(), ((height - h) / 2f).roundToInt().toFloat(), floor(w), floor(h))
    }

    /**
     * The self-view floating INSIDE the other person's tile at 1:1 (e798 B2): 16 dp from the
     * tile's bottom-right corner, about 28% of its width (96 to 240 dp), in the phone camera's
     * own shape; a tile too small for it shrinks it, never pushes it outside.
     */
    fun selfViewFrame(tile: StageRect): StageRect {
        val inset = 16f
        val portrait = tile.h > tile.w
        var w = (tile.w * 0.28f).coerceIn(96f, 240f)
        var h = if (portrait) w * 4f / 3f else w * 9f / 16f
        val fit = minOf(1f, (tile.w - 2 * inset) / w, (tile.h - 2 * inset) / h)
        if (fit < 1f) {
            w *= max(fit, 0f)
            h *= max(fit, 0f)
        }
        return StageRect(tile.right - inset - w, tile.bottom - inset - h, w, h)
    }

    /** How many filmstrip tiles fit along [length] with no half tile (at least one). */
    fun filmCapacity(length: Float, tile: Float, gap: Float = 8f): Int =
        if (tile <= 0f) 1 else max(1, floor((length + gap) / (tile + gap)).toInt())

    /**
     * The filmstrip's items within its capacity: all of them when they fit, else the first
     * `capacity - 1` and a "+N" for the rest (it opens People; never a half tile).
     */
    fun filmItems(items: List<StageItem>, capacity: Int): Pair<List<StageItem>, Int> {
        if (items.size <= capacity) return items to 0
        val keep = max(capacity - 1, 0)
        return items.take(keep) to items.size - keep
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
                // Screens first (one tap from the stage), then the others in call order, this
                // device last (the strip's room goes to the people one wants to see).
                val mine = participants.filter { it.isLocal }.map { it.identity }.toSet()
                val people = all.filter { !it.screen }
                (all.filter { it.screen } + people.filter { it.identity !in mine } + people.filter { it.identity in mine })
                    .filter { it.key != stage.key }
            }
            return StageLayout(stage, reason, filmstrip, emptyList(), null)
        }
        val local = participants.firstOrNull { it.isLocal }?.let { StageItem(it.identity, false) }
        val others = remotes.map { StageItem(it.identity, false) }
        // Nobody else yet: the waiting card, this device's own tile behind it.
        if (others.isEmpty()) return StageLayout(null, null, emptyList(), listOfNotNull(local), null, alone = true)
        // 1:1: the other person fills the stage, this device floats inside their tile.
        if (others.size == 1) return StageLayout(null, null, emptyList(), others, local)
        // From three people on, this device is an ordinary tile, last (4 = 2x2, 9 = 3x3).
        val tiles = others + listOfNotNull(local)
        if (tiles.size > GRID_CAP) {
            return StageLayout(null, null, emptyList(), tiles.take(GRID_CAP - 1), null, gridOverflow = tiles.size - (GRID_CAP - 1))
        }
        return StageLayout(null, null, emptyList(), tiles, null)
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
