// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.view.accessibility.AccessibilityManager
import sh.liaison.core.approvals.DecisionQueue
import sh.liaison.core.approvals.MonotonicClock

/**
 * The decision queue's monotonic clock on Android: `elapsedRealtime` (counts deep sleep) and
 * the boot count, so a stored decision's age never follows a wall-clock change on this boot.
 */
class AndroidMonotonicClock(private val context: Context) : MonotonicClock {
    override fun elapsedMs(): Long = SystemClock.elapsedRealtime()

    override fun bootId(): String? =
        runCatching { Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT).toString() }.getOrNull()
}

/**
 * The Undo window a person with "Time to take action" (Accessibility) set needs: the system's
 * recommended timeout for a control with text, never shorter than the 8 s window.
 */
fun accessibleDecisionWindowMs(context: Context): Long {
    val base = DecisionQueue.UNDO_WINDOW_MS
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return base
    val manager = context.getSystemService(AccessibilityManager::class.java) ?: return base
    val recommended = manager.getRecommendedTimeoutMillis(
        base.toInt(),
        AccessibilityManager.FLAG_CONTENT_CONTROLS or AccessibilityManager.FLAG_CONTENT_TEXT,
    ).toLong()
    return maxOf(base, recommended)
}
