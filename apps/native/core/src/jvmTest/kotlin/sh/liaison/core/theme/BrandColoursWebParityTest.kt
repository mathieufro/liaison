// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.theme

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import sh.liaison.core.dashboards.DashboardColours

/**
 * The native colour roles cannot drift from the web's: every value BrandColours mirrors is read
 * back from the web sources it names, and every pair drawn as text or an essential mark clears
 * its WCAG contrast.
 */
class BrandColoursWebParityTest {
    private val web = File("../../web/src")
    private val css = File(web, "styles/theme.css").readText()

    /** The light block (`[data-theme="light"] { ... }`) and everything else (dark is the default). */
    private val lightBlock: String = run {
        val start = css.indexOf("[data-theme=\"light\"]")
        assertTrue(start >= 0, "theme.css has a light block")
        css.substring(start, css.indexOf('}', start))
    }
    private val darkCss: String = css.replace(lightBlock, "")

    private fun token(source: String, name: String): String {
        val m = Regex("--$name:\\s*(#[0-9a-fA-F]{6})\\s*;").find(source)
        assertNotNull(m, "--$name in theme.css")
        return m.groupValues[1].lowercase()
    }

    private fun tone(name: String) = BrandColours.Tone(light = token(lightBlock, name), dark = token(darkCss, name))

    @Test
    fun accentAndStatusTonesMatchTheWebTheme() {
        assertEquals(tone("color-accent"), BrandColours.ACCENT)
        assertEquals(tone("color-accent-foreground"), BrandColours.ON_ACCENT)
        assertEquals(tone("color-success"), BrandColours.SUCCESS)
        assertEquals(tone("color-danger"), BrandColours.DANGER)
        assertEquals(tone("color-warning"), BrandColours.WARNING)
        assertEquals(tone("color-warning-text"), BrandColours.WARNING_TEXT)
    }

    @Test
    fun avatarPalettesMatchTheWebTheme() {
        for (i in 0 until BrandColours.AVATAR_SLOTS) {
            assertEquals(token(css, "avatar-$i-bg"), BrandColours.PERSON_AVATARS[i], "avatar $i")
            assertEquals(token(css, "avatar-$i-text"), BrandColours.AVATAR_TEXT, "avatar $i text")
            val gradient = Regex("--agent-avatar-$i-bg:\\s*linear-gradient\\(135deg,\\s*(#[0-9a-f]{6}),\\s*(#[0-9a-f]{6})\\)").find(css)
            assertNotNull(gradient, "agent avatar $i gradient")
            val agent = BrandColours.AGENT_AVATARS[i]
            assertEquals(gradient.groupValues[1], agent.from, "agent $i from")
            assertEquals(gradient.groupValues[2], agent.to, "agent $i to")
            assertEquals(token(css, "agent-avatar-$i-solid"), agent.solid, "agent $i solid")
        }
    }

    @Test
    fun chartPaletteMatchesTheWebTheme() {
        for (i in 0 until 8) {
            assertEquals(token(lightBlock, "color-chart-${i + 1}"), DashboardColours.LIGHT_PALETTE[i])
        }
    }

    @Test
    fun appColourRecipeMatchesAppColorTs() {
        val ts = File(web, "modules/shell/app-color.ts").readText()
        assertTrue(ts.contains("hash = (hash * 31 + appId.charCodeAt(i)) % 360"), "appHue is the 31-hash mod 360")
        assertTrue(ts.contains("hsl(\${appHue(appId)} ${BrandColours.APP_SQUARE_S}% ${BrandColours.APP_SQUARE_L}%)"), "square s/l")
        assertTrue(ts.contains("hsl(\${appHue(appId)} ${BrandColours.APP_ICON_S}% ${BrandColours.APP_ICON_L}%)"), "icon s/l")
        // The hue of a few app ids, worked by hand from the web's loop.
        assertEquals(("ab".fold(0) { h, c -> (h * 31 + c.code) % 360 }), BrandColours.appHue("ab"))
        assertEquals("#ae3737", BrandColours.hsl(0, 52, 45))
        assertEquals("#37ae37", BrandColours.hsl(120, 52, 45))
        val avatar = File(web, "ui/avatar-palette.ts").readText()
        assertTrue(avatar.contains("hash = (hash * 31 + seed.charCodeAt(i)) | 0"), "avatar slot is the 32-bit 31-hash")
        assertTrue(avatar.contains("Math.abs(hash) % AVATAR_PALETTE_SIZE"), "avatar slot is |hash| mod 8")
    }

    @Test
    fun ticketTonesFollowTheWebHues() {
        val tsx = File(web, "modules/tickets/TicketDetail.tsx").readText()
        for ((status, hue) in BrandColours.TICKET_STATUS_HUE) {
            assertTrue(Regex("$status: \\{\\s*dot: \"bg-$hue-").containsMatchIn(tsx), "$status is $hue on the web")
        }
        assertTrue(tsx.contains("high: { glyph: \"△\", text: \"text-orange-"), "high is orange")
        assertTrue(tsx.contains("urgent: { glyph: \"▲\", text: \"text-red-"), "urgent is red")
        for ((p, glyph) in BrandColours.TICKET_PRIORITY_GLYPH) assertTrue(tsx.contains("$p: { glyph: \"$glyph\""), "$p glyph")
    }

    private fun contrast(a: String, b: String) = DashboardColours.contrastRatio(a, b)!!

    @Test
    fun textAndMarksClearWcag() {
        // The surfaces things sit on (--color-surface, --color-bg).
        val surfaces = BrandColours.Tone(light = "#f4f4f6", dark = "#1a1a1e")
        val pages = BrandColours.Tone(light = "#fafafa", dark = "#111113")
        for (dark in listOf(false, true)) {
            for (bg in listOf(surfaces.of(dark), pages.of(dark), if (dark) "#000000" else "#ffffff")) {
                // Words: 4.5:1.
                assertTrue(contrast(BrandColours.WARNING_TEXT.of(dark), bg) >= 4.5, "warning text on $bg")
                for ((p, t) in BrandColours.TICKET_PRIORITY) {
                    if (t != null) assertTrue(contrast(t.of(dark), bg) >= 4.5, "$p words on $bg (dark=$dark)")
                }
                // Marks (status dots): 3:1.
                for ((s, t) in BrandColours.TICKET_STATUS) {
                    if (s != "closed") assertTrue(contrast(t.of(dark), bg) >= 3.0, "$s dot on $bg (dark=$dark)")
                }
            }
            assertTrue(contrast(BrandColours.ON_ACCENT.of(dark), BrandColours.ACCENT.of(dark)) >= 4.5, "count badge")
        }
        // Initials are large bold text (3:1): white on every person disc and every agent's solid.
        for (bg in BrandColours.PERSON_AVATARS) assertTrue(contrast(BrandColours.AVATAR_TEXT, bg) >= 3.0, "initials on $bg")
        for (a in BrandColours.AGENT_AVATARS) assertTrue(contrast(BrandColours.AVATAR_TEXT, a.to) >= 3.0, "agent initials on ${a.to}")
    }

    @Test
    fun agentSettingsColoursAreTheSolids() {
        for (c in sh.liaison.core.agents.AgentColor.entries) {
            assertEquals(BrandColours.AGENT_AVATARS[c.slot].solid, "#" + c.rgb.toString(16).padStart(6, '0'), c.name)
            assertEquals(c, sh.liaison.core.agents.AgentColor.of("any", c.slot.toLong()))
        }
        for (id in listOf("a-1", "agent-xyz", "")) {
            assertEquals(sh.liaison.core.agents.AgentColor.of(id, null).slot, BrandColours.agentSlot(id, null), id)
        }
    }

    /** Every app square keeps its white glyph at 3:1, and stays close to the web's colour. */
    @Test
    fun everyAppSquareReachesThreeToOneWithItsWhiteGlyph() {
        for (hue in 0 until 360) {
            val square = BrandColours.appSquareForHue(hue)
            assertTrue(contrast(BrandColours.AVATAR_TEXT, square) >= 3.0, "white on hue $hue ($square)")
            // Darkened only as far as needed: at most 10 lightness points below the web's 45%.
            assertTrue(contrast(BrandColours.AVATAR_TEXT, BrandColours.hsl(hue, BrandColours.APP_SQUARE_S, BrandColours.APP_SQUARE_L - 10)) >= 3.0, "hue $hue")
            if (contrast(BrandColours.AVATAR_TEXT, BrandColours.hsl(hue, BrandColours.APP_SQUARE_S, BrandColours.APP_SQUARE_L)) >= 3.0) {
                assertEquals(BrandColours.hsl(hue, BrandColours.APP_SQUARE_S, BrandColours.APP_SQUARE_L), square, "hue $hue keeps the web's square")
            }
        }
    }

    /** The web's own vectors (avatar-palette.test.ts checks them against avatarPaletteIndex). */
    @Test
    fun avatarSlotsMatchTheWebVectors() {
        val vectors = kotlinx.serialization.json.Json.parseToJsonElement(File(web, "ui/avatar-palette.vectors.json").readText())
        val rows = (vectors as kotlinx.serialization.json.JsonArray).map { it as kotlinx.serialization.json.JsonObject }
        assertTrue(rows.size >= 10)
        for (row in rows) {
            val seed = (row["seed"] as kotlinx.serialization.json.JsonPrimitive).content
            val slot = (row["slot"] as kotlinx.serialization.json.JsonPrimitive).content.toInt()
            assertEquals(slot, BrandColours.avatarSlot(seed), seed)
        }
    }

    @Test
    fun slotsAreStableAndInRange() {
        assertEquals(0, BrandColours.avatarSlot(null))
        assertEquals(0, BrandColours.avatarSlot(""))
        for (seed in listOf("u-1", "Claire Martin", "a".repeat(400), "émile")) {
            val slot = BrandColours.avatarSlot(seed)
            assertTrue(slot in 0..7)
            assertEquals(slot, BrandColours.avatarSlot(seed))
        }
        assertEquals(5, BrandColours.agentSlot("x", 5))
        assertEquals(BrandColours.avatarSlot("x"), BrandColours.agentSlot("x", 99))
    }
}
