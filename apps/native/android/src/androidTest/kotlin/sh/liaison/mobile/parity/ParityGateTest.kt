// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.parity

import android.app.Instrumentation
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.webkit.WebView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import sh.liaison.core.apphost.AppHostProbe
import sh.liaison.core.apphost.FrameProbe
import sh.liaison.core.auth.AuthStore
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.ServerRegistry
import sh.liaison.mobile.LiaisonApplication
import sh.liaison.mobile.MainActivity
import java.io.File
import java.util.Collections

/**
 * The add-on parity gate's Android harness (T6.4; plan `scripts/native-parity-gate-plan.ts`).
 *
 * Instrumented, debug builds only: the session arrives as an instrumentation argument and is
 * written into the app's store here, in the test APK, which a release build never contains
 * (guard: `ParityHarnessGuardTest`). Without the arguments the test is skipped.
 *
 * Arguments (`am instrument -e <name> <value>`; the iOS harness takes the same names as launch
 * arguments, see apps/native/parity/README.md):
 * - `parityServer`  the walk box's origin as the device reaches it (`http://localhost:<port>`
 *   through `adb reverse`)
 * - `paritySession` a refresh token minted on the box (`walk:session`), never a password
 * - `parityPlan`    the plan JSON on the device (default /data/local/tmp/parity-gate-plan.json)
 * - `parityOnly`    one app's views only (optional)
 *
 * For each view of the plan: open it by the server's own web link (the router opens a link of
 * the current server like a universal link), wait for the first render or 10 s, read the
 * frame's [sh.liaison.core.apphost.AppHostMetrics] through [AppHostProbe], take one screenshot of
 * the web view, then write one NDJSON line to `<external files>/parity/parity-gate.ndjson`
 * (pulled with `adb pull`). Each app's first view is then opened [warm] times more for the
 * warm first render. The test judges nothing: the plan script's `--judge` does, the same for
 * both platforms.
 */
@RunWith(AndroidJUnit4::class)
class ParityGateTest {
    private val instrumentation: Instrumentation = InstrumentationRegistry.getInstrumentation()
    private val args = InstrumentationRegistry.getArguments()
    private val device = UiDevice.getInstance(instrumentation)
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun everyAddOnViewOfThePlan() {
        val server = args.getString("parityServer")
        val session = args.getString("paritySession")
        assumeTrue("no parityServer/paritySession: not a parity gate run", server != null && session != null)
        val origin = requireNotNull(ServerOrigin.parse(server!!, allowEmulatorHost = true)) { "parityServer $server is not a server origin" }
        val plan = json.parseToJsonElement(File(args.getString("parityPlan") ?: DEFAULT_PLAN).readText()).jsonObject
        val only = args.getString("parityOnly")
        val warm = plan["warmRepeats"]?.jsonPrimitive?.intOrNull ?: 3
        val views = plan.getValue("views").jsonArray.map { it.jsonObject }
            .filter { only == null || it.str("app") == only }

        val app = instrumentation.targetContext.applicationContext as LiaisonApplication
        val out = File(requireNotNull(app.getExternalFilesDir("parity")) { "no external files dir" }, "")
        out.deleteRecursively()
        out.mkdirs()
        val ndjson = File(out, "parity-gate.ndjson")

        signIn(app, origin, session!!)
        // The views' pages are inspectable during a gate run (chrome://inspect, adb forward): the test APK only.
        instrumentation.runOnMainSync { WebView.setWebContentsDebuggingEnabled(true) }
        awaitAddOnList(app, origin)
        val probes = Collections.synchronizedList(mutableListOf<FrameProbe>())
        AppHostProbe.onOpened = { probes += it }
        try {
            write(ndjson, buildJsonObject {
                put("type", "run")
                put("platform", "android")
                put("device", "${Build.MANUFACTURER} ${Build.MODEL} (API ${Build.VERSION.SDK_INT})")
                put("server", origin.origin)
                put("startedAt", System.currentTimeMillis())
                put("views", views.size)
            })
            warmUp(origin, views, probes, out)?.let { write(ndjson, it) }
            val firstOfApp = LinkedHashMap<String, JsonObject>()
            for (view in views) {
                val gap = view["seedGap"]?.takeUnless { it is JsonNull }?.jsonPrimitive?.content
                val path = view["path"]?.takeUnless { it is JsonNull }?.jsonPrimitive?.content
                if (gap != null || path == null) {
                    // Never a skip: the line says why it did not run, and the judge counts it red.
                    write(ndjson, buildJsonObject { put("type", "view"); put("id", view.str("id")); put("app", view.str("app")); put("open", 1); put("notRun", gap ?: "no path") })
                    continue
                }
                write(ndjson, open(origin, view, path, 1, warm = false, probes, out))
                if (view.str("kind") == "tab") firstOfApp.putIfAbsent(view.str("app"), view)
            }
            // Warm first render: the same app version opened again (pool prewarmed, bundle cached).
            for ((_, view) in firstOfApp) {
                for (n in 2..(warm + 1)) write(ndjson, open(origin, view, view.str("path"), n, warm = true, probes, out))
            }
            write(ndjson, buildJsonObject { put("type", "end"); put("endedAt", System.currentTimeMillis()) })
        } finally {
            AppHostProbe.onOpened = null
        }
    }

    /** The box's session in the app's own store, as a sign-in leaves it; the box is the current server. */
    private fun signIn(app: LiaisonApplication, origin: ServerOrigin, refreshToken: String) {
        ServerRegistry(app.secureStore).add(origin, "Parity gate", makeCurrent = true)
        app.secureStore.set(AuthStore.storageKeyFor(origin), buildJsonObject { put("refreshToken", refreshToken) }.toString())
    }

    /**
     * One untimed open before the plan: a just-booted emulator (`-wipe-data`) starts the web
     * view's engine, its renderer process and its GPU path on the first add-on frame, and on this
     * Mac that took over 10 s of main-thread stalls (nightly 20261205: the plan's first two views,
     * whichever they were). That start belongs to the device, not to a view, so it is paid here;
     * the line (`type: warmup`) keeps its timings and the judge reads only `view` lines.
     */
    private fun warmUp(origin: ServerOrigin, views: List<JsonObject>, probes: MutableList<FrameProbe>, out: File): JsonObject? {
        val view = views.firstOrNull { it["seedGap"].let { g -> g == null || g is JsonNull } && it["path"].let { p -> p != null && p !is JsonNull } }
            ?: return null
        return open(origin, view, view.str("path"), 0, warm = false, probes, out, type = "warmup", timeoutMs = WARM_UP_TIMEOUT_MS, shoot = false)
    }

    private fun open(
        origin: ServerOrigin,
        view: JsonObject,
        path: String,
        n: Int,
        warm: Boolean,
        probes: MutableList<FrameProbe>,
        out: File,
        type: String = "view",
        timeoutMs: Long = VIEW_TIMEOUT_MS,
        shoot: Boolean = true,
    ): JsonObject {
        val app = view.str("app")
        val before = probes.size
        val dispatchAt = System.currentTimeMillis()
        instrumentation.targetContext.startActivity(
            Intent(Intent.ACTION_VIEW, Uri.parse(origin.origin + path))
                .setClass(instrumentation.targetContext, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        )
        // The view's own frame: the first new one of this app (a slot card of another app may open too).
        val deadline = dispatchAt + timeoutMs
        var probe: FrameProbe? = null
        while (System.currentTimeMillis() < deadline) {
            probe = synchronized(probes) { probes.drop(before).firstOrNull { it.app == app } }
            if (probe?.metrics?.firstRenderAt != null || probe?.metrics?.missingExport == true || probe?.metrics?.loadFailure != null) break
            SystemClock.sleep(POLL_MS)
        }
        // Calls made on load: wait until every one is answered and nothing new came for a while
        // (a view draws its loading state first: its first render comes before its answers). The
        // screenshot is of the settled view, as on iOS: a view whose first paint is an empty page
        // while its data loads is not blank, one still one colour once its calls are answered is.
        if (probe != null) settle(probe)
        val shot = if (shoot) probe?.metrics?.firstRenderAt?.let { screenshot(out, view.str("id"), n) } else null
        val m = probe?.metrics
        return buildJsonObject {
            put("type", type)
            put("id", view.str("id"))
            put("app", app)
            put("kind", view.str("kind"))
            put("path", path)
            put("open", n)
            put("warm", warm)
            put("dispatchAt", dispatchAt)
            if (m == null) {
                put("noFrame", true)
                return@buildJsonObject
            }
            put("exportName", probe.exportName)
            put("readyMs", m.readyAt?.let { JsonPrimitive(it - dispatchAt) } ?: JsonNull)
            put("initMs", m.initAt?.let { JsonPrimitive(it - dispatchAt) } ?: JsonNull)
            put("firstRenderMs", m.firstRenderAt?.let { JsonPrimitive(it - dispatchAt) } ?: JsonNull)
            put("height", m.height)
            put("callsReceived", m.callsReceived)
            put("callsAnswered", m.callsAnswered)
            put("unansweredHostCalls", m.unansweredCalls)
            put("pendingCalls", buildJsonArray { for (method in m.pending) add(JsonPrimitive(method)) })
            put("frameErrors", m.frameErrors)
            put("missingExport", m.missingExport)
            put("loadFailure", m.loadFailure?.let(::JsonPrimitive) ?: JsonNull)
            put("dropped", JsonObject(m.dropped.entries.associate { (k, v) -> k.wire to JsonPrimitive(v) }))
            put("calls", buildJsonArray {
                for (o in m.outcomes) add(buildJsonObject {
                    put("method", o.method)
                    put("ok", o.ok)
                    if (o.reason != null) put("reason", o.reason!!.take(200))
                    if (o.legacy) put("legacy", true)
                })
            })
            put("screenshot", shot?.first?.let(::JsonPrimitive) ?: JsonNull)
            put("screenshotUniform", shot?.second?.let(::JsonPrimitive) ?: JsonNull)
        }
    }

    /**
     * The app open on the box's home until its add-on list has loaded, as iOS does before its
     * first view: the first view's 10 s then measures the view, not a cold start (sign-in, the
     * session's refresh and the list's first read). The list never loading fails the run.
     */
    private fun awaitAddOnList(app: LiaisonApplication, origin: ServerOrigin) {
        instrumentation.targetContext.startActivity(
            Intent(Intent.ACTION_VIEW, Uri.parse(origin.origin + "/"))
                .setClass(instrumentation.targetContext, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        )
        val deadline = System.currentTimeMillis() + LIST_TIMEOUT_MS
        while (System.currentTimeMillis() < deadline) {
            val addOns = app.existingModel?.workspace?.value?.addOns
            if (addOns != null) {
                if (addOns.current != null) return
                instrumentation.runOnMainSync { addOns.ensureLoaded() }
            }
            SystemClock.sleep(POLL_MS * 10)
        }
        throw AssertionError("the add-on list did not load within ${LIST_TIMEOUT_MS / 1000} s")
    }

    /** Until every call is answered and no answer came for [SETTLE_QUIET_MS], at most [SETTLE_MAX_MS]. */
    private fun settle(probe: FrameProbe) {
        val end = System.currentTimeMillis() + SETTLE_MAX_MS
        var last = -1
        var quietSince = System.currentTimeMillis()
        while (System.currentTimeMillis() < end) {
            val m = probe.metrics
            val count = m.outcomes.size
            if (count != last) {
                last = count
                quietSince = System.currentTimeMillis()
            } else if (m.unansweredCalls == 0 && System.currentTimeMillis() - quietSince >= SETTLE_QUIET_MS) {
                return
            }
            SystemClock.sleep(POLL_MS)
        }
    }

    /**
     * One PNG of the web view (half size) and whether it is a single colour: a blank frame. The
     * bounds are the web view's own, so the native title bar never makes a blank frame look drawn.
     */
    private fun screenshot(out: File, id: String, n: Int): Pair<String, Boolean>? {
        val full = instrumentation.uiAutomation.takeScreenshot() ?: return null
        val bounds = device.findObject(By.clazz("android.webkit.WebView"))?.visibleBounds
            ?.takeIf { it.width() > 0 && it.height() > 0 && Rect(0, 0, full.width, full.height).contains(it) }
            ?: Rect(0, 0, full.width, full.height)
        val crop = Bitmap.createBitmap(full, bounds.left, bounds.top, bounds.width(), bounds.height())
        val uniform = isUniform(crop)
        val small = Bitmap.createScaledBitmap(crop, (crop.width / 2).coerceAtLeast(1), (crop.height / 2).coerceAtLeast(1), true)
        val name = "${id.replace(Regex("[^A-Za-z0-9._-]"), "_")}-$n.png"
        File(out, name).outputStream().use { small.compress(Bitmap.CompressFormat.PNG, 90, it) }
        return name to uniform
    }

    private fun isUniform(bitmap: Bitmap): Boolean {
        val first = bitmap.getPixel(0, 0)
        val stepX = (bitmap.width / 40).coerceAtLeast(1)
        val stepY = (bitmap.height / 80).coerceAtLeast(1)
        for (y in 0 until bitmap.height step stepY) for (x in 0 until bitmap.width step stepX) {
            if (bitmap.getPixel(x, y) != first) return false
        }
        return true
    }

    private fun write(file: File, line: JsonObject) = file.appendText(line.toString() + "\n")

    private fun JsonObject.str(key: String): String = (this[key] as? JsonPrimitive)?.content ?: ""

    private companion object {
        const val DEFAULT_PLAN = "/data/local/tmp/parity-gate-plan.json"

        /** No first render within this: the view failed (the chrome's error view shows at the same time). */
        const val VIEW_TIMEOUT_MS = 10_000L

        /** The untimed warm-up open: the web view engine's first start on a fresh emulator. */
        const val WARM_UP_TIMEOUT_MS = 60_000L
        const val POLL_MS = 50L
        const val SETTLE_QUIET_MS = 1_500L
        const val SETTLE_MAX_MS = 8_000L

        /** Sign-in and the add-on list's first read on a cold app, before the first view. */
        const val LIST_TIMEOUT_MS = 60_000L
    }
}

