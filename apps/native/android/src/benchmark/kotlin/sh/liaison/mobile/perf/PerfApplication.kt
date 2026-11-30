// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.perf

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import sh.liaison.mobile.LiaisonApplication
import sh.liaison.mobile.app.AppEnvironment

/**
 * The `benchmark` build's application (S21 harness, T2.12; never shipped): the real app on
 * a seeded stand-in server ([PerfWorld]: Home's attention items, the conversations, a
 * 500-message thread with mentions, reactions and pictures), the real offline cache, and
 * JankStats on every window ([JankMonitor]).
 *
 * Home is "interactive" when its attention rows are in the model and two frames have been
 * drawn since: the app then calls `reportFullyDrawn()` (Macrobenchmark's time to full
 * display) and logs the time since the process started (`LiaisonPerf` in logcat).
 */
class PerfApplication : LiaisonApplication() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var homeReported = false

    override fun onCreate() {
        super.onCreate()
        PerfImages.start()
        JankMonitor.install(this)
        registerActivityLifecycleCallbacks(
            object : ActivityCallbacks {
                override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
                    if (!homeReported) watchHome(activity)
                }
            },
        )
    }

    override fun buildEnvironment(): AppEnvironment = PerfWorld.environment(this, PerfImages.base())

    @OptIn(ExperimentalCoroutinesApi::class)
    private fun watchHome(activity: Activity) {
        homeReported = true
        scope.launch {
            appModel.workspace
                .flatMapLatest { ws -> ws?.home ?: flowOf(null) }
                .first { home -> !home?.items.isNullOrEmpty() }
            // Two frames after the rows reached the model: they are laid out and drawn.
            val choreographer = Choreographer.getInstance()
            choreographer.postFrameCallback {
                choreographer.postFrameCallback {
                    val ms = SystemClock.uptimeMillis() - Process.getStartUptimeMillis()
                    activity.reportFullyDrawn()
                    Log.i(JankMonitor.TAG, """{"homeReadyMs":$ms}""")
                }
            }
        }
    }
}

/** Only the callbacks the harness uses. */
internal interface ActivityCallbacks : Application.ActivityLifecycleCallbacks {
    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit

    override fun onActivityStarted(activity: Activity) = Unit

    override fun onActivityResumed(activity: Activity) = Unit

    override fun onActivityPaused(activity: Activity) = Unit

    override fun onActivityStopped(activity: Activity) = Unit

    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

    override fun onActivityDestroyed(activity: Activity) = Unit
}
