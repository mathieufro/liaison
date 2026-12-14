// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp

/**
 * The Liaison look on Android: Material 3 Expressive.
 *
 * Colour: the brand scheme below, derived from the web theme tokens
 * (apps/web/src/styles/theme.css): the slate accent (#4a5468 light, #b0b8c8 dark) over neutral
 * surfaces, plus the web's colour roles from the shared core ([BrandColors]: app identity,
 * person and agent avatars, ticket status and priority, charts). The wallpaper's dynamic scheme
 * is opt-in ([dynamicColor]): it would replace the brand accent, never the identity colours.
 *
 * Motion: [MotionScheme.expressive] (spring-based, the Android 16 feel).
 * Shape: the expressive scale, rounder than the baseline, so cards and sheets
 * read as soft containers. Type: the platform type scale in sp, so it follows
 * the system font size up to 2.0; components never cap essential text lines.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun LiaisonTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    dynamicColor: Boolean = false,
    content: @Composable () -> Unit,
) {
    val colorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            val context = LocalContext.current
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        darkTheme -> LiaisonColors.dark
        else -> LiaisonColors.light
    }
    MaterialExpressiveTheme(
        colorScheme = colorScheme,
        motionScheme = MotionScheme.expressive(),
        shapes = LiaisonShapes,
        typography = LiaisonTypography,
        content = content,
    )
}

/** The brand fallback schemes (no dynamic colour: Android 9-11, or opted out). */
object LiaisonColors {
    val light: ColorScheme = lightColorScheme(
        primary = Color(0xFF4A5468),
        onPrimary = Color(0xFFFFFFFF),
        primaryContainer = Color(0xFFDDE2EE),
        onPrimaryContainer = Color(0xFF1E2533),
        inversePrimary = Color(0xFFB0B8C8),
        secondary = Color(0xFF5A6070),
        onSecondary = Color(0xFFFFFFFF),
        secondaryContainer = Color(0xFFE1E3EA),
        onSecondaryContainer = Color(0xFF1F222B),
        tertiary = Color(0xFF4F6366),
        onTertiary = Color(0xFFFFFFFF),
        tertiaryContainer = Color(0xFFD6E6E8),
        onTertiaryContainer = Color(0xFF0F2023),
        background = Color(0xFFFAFAFA),
        onBackground = Color(0xFF2A2A32),
        surface = Color(0xFFFAFAFA),
        onSurface = Color(0xFF2A2A32),
        surfaceVariant = Color(0xFFECECF0),
        onSurfaceVariant = Color(0xFF5A5A64),
        surfaceTint = Color(0xFF4A5468),
        inverseSurface = Color(0xFF2E2E36),
        inverseOnSurface = Color(0xFFF1F1F4),
        error = Color(0xFFC93236),
        onError = Color(0xFFFFFFFF),
        errorContainer = Color(0xFFF9DEDD),
        onErrorContainer = Color(0xFF5C1012),
        outline = Color(0xFF92929C),
        outlineVariant = Color(0xFFDFDFE5),
        scrim = Color(0xFF000000),
        surfaceBright = Color(0xFFFAFAFA),
        surfaceDim = Color(0xFFE4E4E8),
        surfaceContainerLowest = Color(0xFFFFFFFF),
        surfaceContainerLow = Color(0xFFF7F7F8),
        surfaceContainer = Color(0xFFF4F4F6),
        surfaceContainerHigh = Color(0xFFECEDF1),
        surfaceContainerHighest = Color(0xFFDFE0E6),
    )

    val dark: ColorScheme = darkColorScheme(
        primary = Color(0xFFB0B8C8),
        onPrimary = Color(0xFF16161A),
        primaryContainer = Color(0xFF343B4A),
        onPrimaryContainer = Color(0xFFDDE2EE),
        inversePrimary = Color(0xFF4A5468),
        secondary = Color(0xFFA8ACB8),
        onSecondary = Color(0xFF1E2028),
        secondaryContainer = Color(0xFF2E313B),
        onSecondaryContainer = Color(0xFFE1E3EA),
        tertiary = Color(0xFFA6C4C8),
        onTertiary = Color(0xFF0F2023),
        tertiaryContainer = Color(0xFF2C4144),
        onTertiaryContainer = Color(0xFFD6E6E8),
        background = Color(0xFF111113),
        onBackground = Color(0xFFCDCDD4),
        surface = Color(0xFF111113),
        onSurface = Color(0xFFCDCDD4),
        surfaceVariant = Color(0xFF232329),
        onSurfaceVariant = Color(0xFF9A9AA4),
        surfaceTint = Color(0xFFB0B8C8),
        inverseSurface = Color(0xFFCDCDD4),
        inverseOnSurface = Color(0xFF1A1A1E),
        error = Color(0xFFE86464),
        onError = Color(0xFF2A0A0B),
        errorContainer = Color(0xFF5A1C1E),
        onErrorContainer = Color(0xFFF9DEDD),
        outline = Color(0xFF6E6E78),
        outlineVariant = Color(0xFF2E2E37),
        scrim = Color(0xFF000000),
        surfaceBright = Color(0xFF2E2E37),
        surfaceDim = Color(0xFF111113),
        surfaceContainerLowest = Color(0xFF0C0C0E),
        surfaceContainerLow = Color(0xFF151518),
        surfaceContainer = Color(0xFF1A1A1E),
        surfaceContainerHigh = Color(0xFF232329),
        surfaceContainerHighest = Color(0xFF2E2E37),
    )
}

/** The expressive corner scale: chips 8, fields 12, cards 20, sheets 28, hero 36. */
val LiaisonShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(20.dp),
    large = RoundedCornerShape(28.dp),
    extraLarge = RoundedCornerShape(36.dp),
)

/** The platform (Roboto Flex on current Android) type scale, all in sp. */
val LiaisonTypography = Typography()
