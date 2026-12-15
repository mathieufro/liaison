// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp
import sh.liaison.core.dashboards.DashboardColours
import sh.liaison.core.theme.BrandColours

/**
 * The web's colour roles in Compose (values from the shared core, [BrandColours]): app
 * identity, avatars, agent identity, statuses. The M3 scheme keeps the surfaces and the accent.
 */
object BrandColors {
    fun hex(value: String): Color {
        val rgb = DashboardColours.parseHex(value) ?: return Color.Unspecified
        return Color(rgb[0], rgb[1], rgb[2])
    }

    /** The app's filled square, behind a white glyph (the web phone's Work rows). */
    fun appSquare(appId: String): Color = hex(BrandColours.appSquare(appId))

    /** A person's disc, by a stable seed (a user id, else the name). */
    fun person(seed: String): Color = hex(BrandColours.personAvatar(seed))

    /** A channel's "#" tile, by its thread id (the avatar palette, white glyph on it). */
    fun channel(threadId: String): Color = hex(BrandColours.channelTint(threadId))

    /** An agent's gradient disc, by its stored slot or the hash of its id. */
    fun agent(seed: String, stored: Long?): Brush {
        val a = BrandColours.agentAvatar(seed, stored)
        return Brush.linearGradient(listOf(hex(a.from), hex(a.to)))
    }

    val onAvatar: Color = hex(BrandColours.AVATAR_TEXT)
}

/** Whether the theme in force is dark (the scheme's own background, so a forced theme counts). */
@Composable
@ReadOnlyComposable
fun isDarkScheme(): Boolean = MaterialTheme.colorScheme.background.luminance() < 0.5f

/** A ticket status's dot colour in the current theme, or null for an unknown status. */
@Composable
@ReadOnlyComposable
fun ticketStatusColor(status: String?): Color? = BrandColours.ticketStatus(status, isDarkScheme())?.let(BrandColors::hex)

/** A ticket priority's word colour (high, urgent), or null when it stays neutral. */
@Composable
@ReadOnlyComposable
fun ticketPriorityColor(priority: String?): Color? = BrandColours.ticketPriority(priority, isDarkScheme())?.let(BrandColors::hex)


/**
 * An app's glyph in white on its filled square (the web phone's Work rows, `appSquareColor`):
 * the row is recognisable by colour before its label is read; the label still names it.
 */
@Composable
fun AppGlyph(
    appId: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    modifier: androidx.compose.ui.Modifier = androidx.compose.ui.Modifier,
) {
    androidx.compose.foundation.layout.Box(
        modifier = modifier
            .size(30.dp)
            .background(BrandColors.appSquare(appId), androidx.compose.foundation.shape.RoundedCornerShape(8.dp)),
        contentAlignment = androidx.compose.ui.Alignment.Center,
    ) {
        androidx.compose.material3.Icon(icon, contentDescription = null, tint = Color.White, modifier = androidx.compose.ui.Modifier.size(18.dp))
    }
}

/**
 * A settings row's tint (the coloured squares of a settings list): each hue goes through the
 * app-square rule, so the white glyph keeps at least 3:1 on it; [Grey] is a neutral slate.
 */
enum class SettingsTint(private val hue: Int?) {
    Red(2), Orange(28), Green(140), Teal(185), Blue(212), Indigo(238), Purple(275), Grey(null);

    val color: Color
        get() = BrandColors.hex(hue?.let(BrandColours::appSquareForHue) ?: BrandColours.hsl(220, 9, 46))
}

/** A settings row's leading symbol: a white glyph on a tinted rounded square (ListItem leadingContent). */
@Composable
fun SettingsGlyph(
    tint: SettingsTint,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    modifier: androidx.compose.ui.Modifier = androidx.compose.ui.Modifier,
) {
    androidx.compose.foundation.layout.Box(
        modifier = modifier
            .size(30.dp)
            .background(tint.color, androidx.compose.foundation.shape.RoundedCornerShape(8.dp)),
        contentAlignment = androidx.compose.ui.Alignment.Center,
    ) {
        androidx.compose.material3.Icon(icon, contentDescription = null, tint = Color.White, modifier = androidx.compose.ui.Modifier.size(18.dp))
    }
}
