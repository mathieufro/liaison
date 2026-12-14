// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalView

/**
 * The app's haptics, played where an action lands (as Messages and Slack do): a decision taken
 * (approve: confirm, reject or deny: reject), a message or reply sent (a key tap), a failure
 * (reject), a view or filter picked (a tick), an Undo (a release). Played through the
 * activity's view, so the person's "Touch feedback" setting mutes them all. Switches and
 * pickers play the platform's own.
 */
object LiaisonHaptics {
    enum class Kind { SUCCESS, WARNING, ERROR, SELECTION, SENT, UNDO }

    /** Tests read what played; null in the app. */
    var recorder: ((Kind) -> Unit)? = null

    @Volatile private var view: View? = null

    fun play(kind: Kind) {
        recorder?.invoke(kind)
        view?.let { v -> v.post { v.performHapticFeedback(constant(kind)) } }
    }

    internal fun constant(kind: Kind): Int = when (kind) {
        Kind.SUCCESS -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
        Kind.WARNING, Kind.ERROR -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
        Kind.SELECTION -> HapticFeedbackConstants.CLOCK_TICK
        Kind.SENT -> HapticFeedbackConstants.KEYBOARD_TAP
        Kind.UNDO -> HapticFeedbackConstants.VIRTUAL_KEY_RELEASE
    }

    /** The shell's root installs its view once; models then play without holding one. */
    @Composable
    fun Install() {
        val current = LocalView.current
        DisposableEffect(current) {
            view = current
            onDispose { if (view === current) view = null }
        }
    }
}
