// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.benchmark

import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.benchmark.macro.BaselineProfileMode
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.FrameTimingMetric
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.StartupTimingMetric
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.Until
import java.io.File
import java.util.regex.Pattern
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * S21 on Android (T2.12): the app's `benchmark` build on its seeded stand-in server
 * (android/src/benchmark). Macrobenchmark records the platform's figures
 * (`*-benchmarkData.json`: startup times, frame durations and overruns); each test also
 * writes `native-perf-<test>.json` with what the platform does not give directly: the
 * app's own time to an interactive Home, JankStats' janky-frame count over the fling, and
 * the memory after the 20-screen walk. `bun scripts/native-perf.ts --android` reads both
 * and checks the budgets.
 */
@RunWith(AndroidJUnit4::class)
class NativePerfBenchmark {
    @get:Rule
    val rule = MacrobenchmarkRule()

    /**
     * Cold start to an interactive Home with a warm cache: the first iteration fills the
     * offline cache, every launch after it reads Home from it first (the median is the
     * figure). The app calls `reportFullyDrawn()` two frames after Home's rows reached its
     * model, so `timeToFullDisplayMs` is the platform's time to an interactive Home.
     */
    @Test
    fun coldStartToHome() {
        val homeReady = mutableListOf<Long>()
        rule.measureRepeated(
            packageName = PACKAGE,
            metrics = listOf(StartupTimingMetric()),
            iterations = 6,
            startupMode = StartupMode.COLD,
            compilationMode = COMPILATION,
            setupBlock = {
                pressHome()
                shell("logcat -c")
            },
        ) {
            startActivityAndWait()
            homeShowsRows()
            waitForLog("homeReadyMs")?.let { homeReady += it }
        }
        write("coldStartToHome", mapOf("homeReadyMs" to homeReady.joinToString(",", "[", "]")))
    }

    /**
     * The 500-message thread flung for 10 s (older for 6 s, then back), cold started on
     * the thread each iteration (in the setup: the flings alone are measured). JankStats is zeroed once the thread shows and read after
     * the flings: its janky frames over all frames is S21's figure; FrameTimingMetric's
     * overrun percentiles are the platform's view of the same frames.
     */
    @Test
    fun fiveHundredMessageFling() {
        val janky = mutableListOf<Long>()
        val total = mutableListOf<Long>()
        rule.measureRepeated(
            packageName = PACKAGE,
            metrics = listOf(FrameTimingMetric()),
            iterations = 3,
            // No startup mode: a cold start would kill the app between this setup and the
            // measured flings. The setup kills it itself, so each iteration starts cold.
            startupMode = null,
            compilationMode = COMPILATION,
            setupBlock = {
                pressHome()
                killProcess()
                startActivityAndWait(Intent(Intent.ACTION_VIEW, Uri.parse("liaison://thread/t-long")).setPackage(PACKAGE))
                assertTrue("the thread opens", device.wait(Until.hasObject(By.res("thread.messages")), 10_000))
                Thread.sleep(1_500)
                shell("logcat -c")
                shell("am broadcast -a sh.liaison.mobile.perf.RESET -p $PACKAGE")
            },
        ) {
            val list = device.wait(Until.findObject(By.res("thread.messages")), 10_000)
                ?: error("no thread.messages on screen: ${screenIds()}")
            list.setGestureMargin(device.displayWidth / 5)
            val start = System.currentTimeMillis()
            while (System.currentTimeMillis() - start < 10_000) {
                // Older messages are above: fling toward them for 6 s, then back down.
                list.fling(if (System.currentTimeMillis() - start < 6_000) Direction.UP else Direction.DOWN)
            }
            shell("am broadcast -a sh.liaison.mobile.perf.DUMP -p $PACKAGE")
            val dump = waitForLine("jankFrames")
            if (dump != null) {
                janky += Regex("\"jankFrames\":(\\d+)").find(dump)!!.groupValues[1].toLong()
                total += Regex("\"totalFrames\":(\\d+)").find(dump)!!.groupValues[1].toLong()
            }
        }
        write("fiveHundredMessageFling", mapOf("jankFrames" to janky.joinToString(",", "[", "]"), "totalFrames" to total.joinToString(",", "[", "]")))
    }

    /**
     * Memory after the 20-screen walk: tabs, conversations (the 500-message one twice),
     * You's pages, a Home item, back each time; then `dumpsys meminfo` (total PSS and RSS).
     */
    @Test
    fun memoryAfterTwentyScreens() {
        var pssKb = -1L
        var rssKb = -1L
        var visited = 0
        val missing = mutableListOf<String>()
        var stuckScreen = ""
        rule.measureRepeated(
            packageName = PACKAGE,
            metrics = listOf(StartupTimingMetric()),
            iterations = 1,
            startupMode = StartupMode.COLD,
            compilationMode = COMPILATION,
            setupBlock = { pressHome() },
        ) {
            startActivityAndWait()
            homeShowsRows()
            // Each run (Macrobenchmark's warm-up runs too) walks from Home; the last run counts.
            visited = 0
            missing.clear()
            stuckScreen = ""
            for (step in WALK) {
                val target = when {
                    // The screen's own back button: a system back on a tab's root would leave the app.
                    step == BACK -> device.wait(Until.findObject(By.res("app.back")), 3_000)
                    // The n-th conversation on screen (the list's order is the app's).
                    step.startsWith("row:") -> device.wait(Until.findObjects(By.res(Pattern.compile("threads\\.row\\.[^.]+"))), 5_000)
                        ?.getOrNull(step.removePrefix("row:").toInt())
                    else -> {
                        // Search opens with its field focused: the keyboard covers the tab bar,
                        // and a person closes it (back) before picking another tab.
                        if (step.startsWith("shell.tab.") && !device.hasObject(By.res(step)) && keyboardShown()) {
                            device.pressBack()
                            device.waitForIdle()
                        }
                        device.wait(Until.findObject(By.res(step)), 5_000)
                    }
                }
                val ok = target?.let {
                    it.click()
                    true
                } ?: false
                if (ok) visited++ else {
                    if (missing.isEmpty()) stuckScreen = screenIds()
                    missing += step
                }
                device.waitForIdle()
                Thread.sleep(400)
            }
            Thread.sleep(2_000)
            val meminfo = shell("dumpsys meminfo $PACKAGE")
            pssKb = Regex("TOTAL PSS:\\s+(\\d+)").find(meminfo)?.groupValues?.get(1)?.toLong() ?: -1
            rssKb = Regex("TOTAL RSS:\\s+(\\d+)").find(meminfo)?.groupValues?.get(1)?.toLong() ?: -1
        }
        write(
            "memoryAfterTwentyScreens",
            mapOf("pssKb" to "$pssKb", "rssKb" to "$rssKb", "screens" to "$visited", "missing" to missing.joinToString(",", "[", "]") { "\"$it\"" }, "stuckScreen" to "\"$stuckScreen\""),
        )
    }

    private fun MacrobenchmarkScope.shell(command: String): String = device.executeShellCommand(command)

    /**
     * Home shows its rows (any row: the default filter shows what needs the person, not every
     * item); else fails with the screen and the routes the stand-in did not answer.
     */
    private fun MacrobenchmarkScope.homeShowsRows() {
        if (device.wait(Until.hasObject(By.res(Pattern.compile("home\\.row\\.[^.]+"))), 10_000)) return
        val unseeded = shell("logcat -d -s LiaisonPerf:I").lines().filter { it.contains("unseededRoute") }.map { it.substringAfter("unseededRoute\":\"").substringBefore('"') }.distinct()
        error("Home shows no rows; on screen: ${screenIds()}; unseeded routes: $unseeded")
    }

    private fun MacrobenchmarkScope.keyboardShown(): Boolean = shell("dumpsys input_method").contains("mInputShown=true")

    /** The resource ids on screen (a failure says where the app was). */
    private fun MacrobenchmarkScope.screenIds(): String =
        device.findObjects(By.res(Pattern.compile(".+"))).mapNotNull { it.resourceName }.distinct().take(40).joinToString()

    /** The last `LiaisonPerf` line holding [key], waiting up to 5 s for it. */
    private fun MacrobenchmarkScope.waitForLine(key: String): String? {
        repeat(50) {
            shell("logcat -d -s LiaisonPerf:I").lines().lastOrNull { it.contains("\"$key\"") }?.let { return it }
            Thread.sleep(100)
        }
        return null
    }

    private fun MacrobenchmarkScope.waitForLog(key: String): Long? =
        waitForLine(key)?.let { Regex("\"$key\":(\\d+)").find(it)?.groupValues?.get(1)?.toLong() }

    /** `native-perf-<test>.json` beside Macrobenchmark's own output (pulled by Gradle). */
    private fun write(test: String, values: Map<String, String>) {
        val args = InstrumentationRegistry.getArguments()
        val dir = File(args.getString("additionalTestOutputDir") ?: InstrumentationRegistry.getInstrumentation().context.cacheDir.path)
        val emulator = Build.HARDWARE in setOf("ranchu", "goldfish") || Build.FINGERPRINT.contains("generic")
        val load = runCatching { File("/proc/loadavg").readText().trim() }.getOrDefault("")
        val body = values.entries.joinToString(",") { (k, v) -> "\"$k\":$v" }
        File(dir, "native-perf-$test.json").writeText(
            """{"test":"$test",$body,"device":{"model":"${Build.MODEL}","sdk":${Build.VERSION.SDK_INT},"emulator":$emulator,"loadavg":"$load"}}""",
        )
    }

    private companion object {
        const val PACKAGE = "sh.liaison.mobile"
        const val BACK = "back"

        /**
         * The app as it runs after some use: profile-guided compilation of what three warm-up
         * runs touched (the app ships no baseline profile yet). Not the first launch after
         * install (interpreted, slower) and not a full AOT compile (faster than real use).
         */
        val COMPILATION = CompilationMode.Partial(baselineProfileMode = BaselineProfileMode.Disable, warmupIterations = 3)

        /**
         * Twenty screens: each step opens one (a tab, a page, or back to the one before).
         * `row:n` is the n-th conversation on screen; [BACK] the screen's back button.
         */
        val WALK = listOf(
            "shell.tab.threads", "row:1", BACK, "threads.row.t-long", BACK,
            "shell.tab.work", "shell.tab.search", "shell.tab.you", "you.row.about", BACK,
            // a0 mentions the person: Home lists it under Mentions (its default filter shows
            // what waits on the person), and it opens the 500-message conversation.
            "you.row.notifications", BACK, "shell.tab.home", "home.chip.mentions", "home.row.a0", BACK,
            "shell.tab.threads", "row:2", BACK, "shell.tab.home",
        )
    }
}
