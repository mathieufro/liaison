// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.perf

import android.app.Activity
import android.app.Application
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.metrics.performance.JankStats
import java.util.concurrent.atomic.AtomicLong

/**
 * JankStats on every activity window of the `benchmark` build (S21: janky frames < 1% over
 * the 10 s fling). A frame is janky by JankStats' own rule (longer than twice the frame
 * interval). The harness drives it by broadcast from the shell:
 * `am broadcast -a sh.liaison.mobile.perf.RESET -p sh.liaison.mobile` zeroes the counts,
 * `…perf.DUMP` logs them (`LiaisonPerf` in logcat: `{"jankFrames":…,"totalFrames":…}`).
 */
object JankMonitor {
    const val TAG = "LiaisonPerf"
    const val RESET = "sh.liaison.mobile.perf.RESET"
    const val DUMP = "sh.liaison.mobile.perf.DUMP"

    private val total = AtomicLong()
    private val janky = AtomicLong()
    private val trackers = mutableMapOf<Activity, JankStats>()

    fun install(app: Application) {
        app.registerActivityLifecycleCallbacks(
            object : ActivityCallbacks {
                // Started, not created: the window has its decor view only once the content is set.
                override fun onActivityStarted(activity: Activity) {
                    if (activity in trackers) return
                    trackers[activity] = JankStats.createAndTrack(activity.window) { frame ->
                        total.incrementAndGet()
                        if (frame.isJank) janky.incrementAndGet()
                    }
                }

                override fun onActivityResumed(activity: Activity) {
                    trackers[activity]?.isTrackingEnabled = true
                }

                override fun onActivityPaused(activity: Activity) {
                    trackers[activity]?.isTrackingEnabled = false
                }

                override fun onActivityDestroyed(activity: Activity) {
                    trackers.remove(activity)
                }
            },
        )
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                when (intent.action) {
                    RESET -> {
                        total.set(0)
                        janky.set(0)
                    }
                    DUMP -> Log.i(TAG, """{"jankFrames":${janky.get()},"totalFrames":${total.get()}}""")
                }
            }
        }
        val filter = IntentFilter().apply {
            addAction(RESET)
            addAction(DUMP)
        }
        ContextCompat.registerReceiver(app, receiver, filter, ContextCompat.RECEIVER_EXPORTED)
    }
}
