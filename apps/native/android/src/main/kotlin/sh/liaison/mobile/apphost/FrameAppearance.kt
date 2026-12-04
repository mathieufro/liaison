// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalDensity

/**
 * How an add-on frame looks: the app's theme (`light` / `dark`, the frame stylesheet's
 * `data-theme`) and the system font scale (the frame's `--liaison-font-scale`).
 */
data class FrameAppearance(val theme: String, val fontScale: Double)

/** The appearance of the screen drawing a frame now: it changes with the system theme and font size. */
@Composable
fun frameAppearance(): FrameAppearance = FrameAppearance(
    theme = if (isSystemInDarkTheme()) "dark" else "light",
    fontScale = LocalDensity.current.fontScale.toDouble(),
)

/** Keeps [controller]'s frame on [appearance]: a theme flip or a new font size reaches it live. */
@Composable
fun FollowAppearance(controller: AppHostController, appearance: FrameAppearance) {
    LaunchedEffect(controller, appearance) { controller.setAppearance(appearance.theme, appearance.fontScale) }
}
