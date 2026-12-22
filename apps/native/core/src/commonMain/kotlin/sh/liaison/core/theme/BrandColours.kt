// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.theme

import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * The colour roles the web and desktop paint, for both native apps from one place: the brand
 * accent and status tones (apps/web/src/styles/theme.css), the app identity hue
 * (apps/web/src/modules/shell/app-color.ts), the person and agent avatar palettes, and the
 * ticket status/priority tones (apps/web/src/modules/tickets/TicketDetail.tsx).
 * BrandColoursWebParityTest reads those web files and fails when a value here drifts.
 *
 * Colour never carries meaning alone: a status keeps its word, a priority its glyph, an agent
 * its badge. Hex strings `#rrggbb` throughout; the platforms turn them into their colour type.
 */
object BrandColours {
    /** One colour per theme. */
    data class Tone(val light: String, val dark: String) {
        fun of(dark: Boolean): String = if (dark) this.dark else light
    }

    /** `--color-accent` and `--color-accent-foreground`. */
    val ACCENT = Tone(light = "#4a5468", dark = "#b0b8c8")
    val ON_ACCENT = Tone(light = "#ffffff", dark = "#16161a")

    /** `--color-success`, `--color-danger`, `--color-warning`, `--color-warning-text`. */
    val SUCCESS = Tone(light = "#1f9d55", dark = "#3dbf70")
    val DANGER = Tone(light = "#c93236", dark = "#e5484d")
    val WARNING = Tone(light = "#a87900", dark = "#d4a020")
    val WARNING_TEXT = Tone(light = "#7a5600", dark = "#d4a020")

    /** `--avatar-0..7-bg`: one set for both themes, white initials on each. */
    val PERSON_AVATARS: List<String> = listOf(
        "#2563eb", "#ea580c", "#16a34a", "#9333ea", "#0d9488", "#db2777", "#dc2626", "#b45309",
    )
    const val AVATAR_TEXT: String = "#ffffff"

    /** `--agent-avatar-N-bg` (a 135-degree gradient, [from] to [to]) and `-solid`. */
    data class AgentAvatar(val from: String, val to: String, val solid: String)

    val AGENT_AVATARS: List<AgentAvatar> = listOf(
        AgentAvatar("#8b5cf6", "#6d28d9", "#7c3aed"),
        AgentAvatar("#3b82f6", "#1d4ed8", "#2563eb"),
        AgentAvatar("#f59e0b", "#ea580c", "#ea580c"),
        AgentAvatar("#22c55e", "#15803d", "#16a34a"),
        AgentAvatar("#ec4899", "#be185d", "#db2777"),
        AgentAvatar("#14b8a6", "#0f766e", "#0d9488"),
        AgentAvatar("#ef4444", "#b91c1c", "#dc2626"),
        AgentAvatar("#64748b", "#334155", "#475569"),
    )

    const val AVATAR_SLOTS: Int = 8

    /** `avatarPaletteIndex` (ui/avatar-palette.ts): a 31-hash of the seed in 32-bit ints, mod 8. */
    fun avatarSlot(seed: String?): Int {
        if (seed.isNullOrEmpty()) return 0
        var hash = 0
        for (ch in seed) hash = hash * 31 + ch.code
        return abs(hash % AVATAR_SLOTS)
    }

    fun personAvatar(seed: String?): String = PERSON_AVATARS[avatarSlot(seed)]

    /**
     * A channel's "#" tile: the avatar palette seeded by the thread id, so a channel keeps one
     * colour everywhere (list, header) and across devices, white glyph on it as on an avatar.
     */
    fun channelTint(threadId: String?): String = PERSON_AVATARS[avatarSlot(threadId)]

    /** An agent's slot: the stored one (`avatarColor`) when valid, else the hash of its id. */
    fun agentSlot(agentId: String?, stored: Long?): Int =
        if (stored != null && stored in 0 until AVATAR_SLOTS) stored.toInt() else avatarSlot(agentId)

    fun agentAvatar(agentId: String?, stored: Long?): AgentAvatar = AGENT_AVATARS[agentSlot(agentId, stored)]

    // ── App identity (app-color.ts) ─────────────────────────────────────────

    /** `appHue`: 0-359 from the app id. */
    fun appHue(appId: String): Int {
        var hash = 0
        for (ch in appId) hash = (hash * 31 + ch.code) % 360
        return hash
    }

    /** Saturation and lightness (percent) of the filled square behind a white glyph. */
    const val APP_SQUARE_S: Int = 52
    const val APP_SQUARE_L: Int = 45

    /** ... and of a bare glyph on the app background. */
    const val APP_ICON_S: Int = 48
    const val APP_ICON_L: Int = 52

    /** Non-text contrast (WCAG 1.4.11) the white glyph keeps on its square. */
    const val APP_SQUARE_MIN_CONTRAST: Double = 3.0

    /**
     * `appSquareColor`: the app's filled square, a white glyph on it. The web's hue and
     * saturation, at the web's lightness when white reaches 3:1 on it; for the light hues
     * (yellows, greens, cyans) where it does not, the same hue one lightness step darker at a
     * time until it does, so the square stays recognisably the web's colour and the glyph reads.
     */
    fun appSquare(appId: String): String = appSquareForHue(appHue(appId))

    fun appSquareForHue(hue: Int): String {
        var lightness = APP_SQUARE_L
        var colour = hsl(hue, APP_SQUARE_S, lightness)
        while (lightness > 0 && (sh.liaison.core.dashboards.DashboardColours.contrastRatio(AVATAR_TEXT, colour) ?: 0.0) < APP_SQUARE_MIN_CONTRAST) {
            lightness -= 1
            colour = hsl(hue, APP_SQUARE_S, lightness)
        }
        return colour
    }

    /** `appIconColor`: a bare glyph in the app's hue. */
    fun appIcon(appId: String): String = hsl(appHue(appId), APP_ICON_S, APP_ICON_L)

    /** `hsl(h s% l%)` as `#rrggbb`, rounded as a browser does. */
    fun hsl(hue: Int, saturation: Int, lightness: Int): String {
        val s = saturation / 100.0
        val l = lightness / 100.0
        val a = s * minOf(l, 1 - l)
        fun f(n: Int): Int {
            val k = (n + hue / 30.0) % 12
            val v = l - a * maxOf(-1.0, minOf(k - 3, minOf(9 - k, 1.0)))
            return (v * 255).roundToInt().coerceIn(0, 255)
        }
        return "#" + listOf(f(0), f(8), f(4)).joinToString("") { it.toString(16).padStart(2, '0') }
    }

    // ── Tickets (TicketDetail.tsx STATUS_TONE / PRIORITY_TONE) ──────────────

    /**
     * A ticket status's dot. Dark takes the web's dot (Tailwind `-400`); light takes the same
     * hue's `-600`, which clears 3:1 on a light surface where the `-400` does not.
     */
    val TICKET_STATUS: Map<String, Tone> = mapOf(
        "open" to Tone(light = "#059669", dark = "#34d399"),
        "awaiting_customer" to Tone(light = "#2563eb", dark = "#60a5fa"),
        "awaiting_followup" to Tone(light = "#7c3aed", dark = "#a78bfa"),
        "closed" to Tone(light = "#71717a", dark = "#71717a"),
    )

    /** The web's Tailwind hue for each status (the parity test reads TicketDetail.tsx). */
    val TICKET_STATUS_HUE: Map<String, String> = mapOf(
        "open" to "emerald", "awaiting_customer" to "blue", "awaiting_followup" to "violet", "closed" to "zinc",
    )

    /**
     * A priority's glyph and word colour: high orange, urgent red, as the web; low and normal
     * stay neutral (null). Dark takes the web's `-300`, light the hue's `-700` for 4.5:1.
     */
    val TICKET_PRIORITY: Map<String, Tone?> = mapOf(
        "low" to null,
        "normal" to null,
        "high" to Tone(light = "#c2410c", dark = "#fdba74"),
        "urgent" to Tone(light = "#b91c1c", dark = "#fca5a5"),
    )

    /** The web's glyph per priority, so the colour is never the only cue. */
    val TICKET_PRIORITY_GLYPH: Map<String, String> = mapOf(
        "low" to "▽", "normal" to "-", "high" to "△", "urgent" to "▲",
    )

    fun ticketStatus(status: String?, dark: Boolean): String? = status?.let { TICKET_STATUS[it]?.of(dark) }

    fun ticketPriority(priority: String?, dark: Boolean): String? = priority?.let { TICKET_PRIORITY[it]?.of(dark) }
}
