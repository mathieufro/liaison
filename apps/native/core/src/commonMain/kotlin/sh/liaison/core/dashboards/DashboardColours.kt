// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * Colours a chart takes from its data, as the web's `blocks/data-colour.ts`: a data colour
 * nudged in lightness until it clears 3:1 against the block surface (WCAG 1.4.11), and a
 * colour scope giving each category value one palette slot for the dashboard's life (by its
 * value, not its place in one chart), so one status reads in one colour in every block.
 * Hex strings `#rrggbb` throughout; the platforms turn them into their colour type.
 */
object DashboardColours {
    const val MARK_CONTRAST: Double = 3.0

    /** The block surface and the 8 palette slots (web theme.css --color-surface, --color-chart-1..8). */
    val DARK_SURFACE = "#1a1a1e"
    val LIGHT_SURFACE = "#f4f4f6"
    val DARK_PALETTE: List<String> = listOf("#6f97e8", "#3fb0a2", "#cf9f45", "#a487e0", "#d97f9c", "#6db374", "#d98c5a", "#8e9cb5")
    val LIGHT_PALETTE: List<String> = listOf("#3567c9", "#0f8174", "#9a6c00", "#7350c4", "#b8456d", "#2f7d3b", "#b45a1c", "#586680")

    fun palette(dark: Boolean): List<String> = if (dark) DARK_PALETTE else LIGHT_PALETTE

    fun surface(dark: Boolean): String = if (dark) DARK_SURFACE else LIGHT_SURFACE

    private val SHORT = Regex("^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$")
    private val FULL = Regex("^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$")

    /** `[r, g, b]` 0-255 of a hex colour, or null. */
    fun parseHex(color: String): IntArray? {
        val c = color.trim()
        val full = SHORT.matchEntire(c)?.let { m -> "#" + m.groupValues.drop(1).joinToString("") { it + it } } ?: c
        val m = FULL.matchEntire(full) ?: return null
        return IntArray(3) { m.groupValues[it + 1].toInt(16) }
    }

    fun toHex(rgb: DoubleArray): String = "#" + rgb.joinToString("") { v ->
        min(255, max(0, v.roundToInt())).toString(16).padStart(2, '0')
    }

    private fun channel(v: Int): Double {
        val s = v / 255.0
        return if (s <= 0.04045) s / 12.92 else ((s + 0.055) / 1.055).pow(2.4)
    }

    private fun luminance(rgb: IntArray): Double = 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])

    /** The WCAG contrast ratio of two hex colours; null when either is not one. */
    fun contrastRatio(a: String, b: String): Double? {
        val x = parseHex(a) ?: return null
        val y = parseHex(b) ?: return null
        val hi = max(luminance(x), luminance(y))
        val lo = min(luminance(x), luminance(y))
        return (hi + 0.05) / (lo + 0.05)
    }

    private fun toHsl(rgb: IntArray): DoubleArray {
        val r = rgb[0] / 255.0
        val g = rgb[1] / 255.0
        val b = rgb[2] / 255.0
        val mx = max(r, max(g, b))
        val mn = min(r, min(g, b))
        val l = (mx + mn) / 2
        if (mx == mn) return doubleArrayOf(0.0, 0.0, l)
        val d = mx - mn
        val s = if (l > 0.5) d / (2 - mx - mn) else d / (mx + mn)
        val h = when (mx) {
            r -> (g - b) / d + (if (g < b) 6 else 0)
            g -> (b - r) / d + 2
            else -> (r - g) / d + 4
        }
        return doubleArrayOf(h / 6, s, l)
    }

    private fun fromHsl(h: Double, s: Double, l: Double): DoubleArray {
        if (s == 0.0) return doubleArrayOf(l * 255, l * 255, l * 255)
        val q = if (l < 0.5) l * (1 + s) else l + s - l * s
        val p = 2 * l - q
        fun hue(t0: Double): Double {
            val t = if (t0 < 0) t0 + 1 else if (t0 > 1) t0 - 1 else t0
            return when {
                t < 1.0 / 6 -> p + (q - p) * 6 * t
                t < 1.0 / 2 -> q
                t < 2.0 / 3 -> p + (q - p) * (2.0 / 3 - t) * 6
                else -> p
            }
        }
        return doubleArrayOf(hue(h + 1.0 / 3) * 255, hue(h) * 255, hue(h - 1.0 / 3) * 255)
    }

    /**
     * [color] as it can be drawn on [surface]: unchanged when it already clears [min] (3:1) or
     * is not a hex colour; otherwise the same hue made lighter on a dark surface, darker on a
     * light one, by the least step that clears it.
     */
    fun readableOn(color: String, surface: String, min: Double = MARK_CONTRAST): String {
        val rgb = parseHex(color) ?: return color
        val bg = parseHex(surface) ?: return color
        if ((contrastRatio(color, surface) ?: min) >= min) return color
        val lighter = luminance(bg) < 0.5
        val (h, s, l) = toHsl(rgb).let { Triple(it[0], it[1], it[2]) }
        var best = color
        for (step in 1..50) {
            val next = min(1.0, max(0.0, l + (if (lighter) 0.02 else -0.02) * step))
            best = toHex(fromHsl(h, s, next))
            if ((contrastRatio(best, surface) ?: 0.0) >= min) return best
            if (next == 0.0 || next == 1.0) break
        }
        return best
    }

    /** FNV-1a over UTF-16 code units, as the web hashes (charCodeAt). */
    fun hashOf(value: String): Long {
        var h = 2166136261L
        for (ch in value) {
            h = h xor ch.code.toLong()
            h = (h * 16777619L) and 0xffffffffL
        }
        return h
    }

    const val SLOTS: Int = 8
}

/**
 * One dashboard's colour scope: each category value keeps one palette slot (0-7) for its
 * life, the slot its value hashes to, or the next free one when another value holds it, so
 * up to eight values never share a colour; beyond eight, values share by their hash.
 */
class ColourScope {
    private val slots = HashMap<String, Int>()
    private val taken = HashSet<Int>()

    fun slot(value: String): Int {
        slots[value]?.let { return it }
        var slot = (DashboardColours.hashOf(value) % DashboardColours.SLOTS).toInt()
        if (taken.size < DashboardColours.SLOTS) {
            while (slot in taken) slot = (slot + 1) % DashboardColours.SLOTS
        }
        slots[value] = slot
        taken += slot
        return slot
    }

    /** The hex colour of [value]'s slot in the theme's palette. */
    fun colour(value: String, dark: Boolean): String = DashboardColours.palette(dark)[slot(value)]
}
