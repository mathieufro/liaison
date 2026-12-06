// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.parity

import android.app.Instrumentation
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import java.io.File
import java.net.URL
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import sh.liaison.core.auth.AuthStore
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.ServerRegistry
import sh.liaison.mobile.LiaisonApplication
import sh.liaison.mobile.MainActivity

/**
 * Walk screenshots of native screens on a test box, the Android twin of the iOS
 * `WalkShotsUITests`: the box's session is written into the app's store (debug test APK only,
 * as [ParityGateTest] does), then each step opens a web link of the box through the app's router
 * and taps on to screens that have no link, and the screen is saved.
 *
 * Arguments (`am instrument -e <name> <value>`), the test is skipped without them:
 * - `walkServer`  the box's origin as the device reaches it (`http://localhost:<port>`, `adb reverse`)
 * - `walkSession` a refresh token minted on the box (`walk:session`), never a password
 * - `walkSteps`   `name=path|tap>tap;…`: a tap is a test tag (resource id) or `text:<label>`;
 *   `type:<tag>:<text>` types into a field, `wait:<seconds>` waits (a key derivation); a path of `-`
 *   stays on the screen the previous step left (a sheet, a form part way); `mail:<tag>:<to>:code|link`
 *   types the newest mail to `<to>`'s six-digit code (or its link carrying `token=`), read from `walkMail`
 * - `walkMail`    the box's mail sink, its Mailpit API origin as the device reaches it (`adb reverse`)
 *
 * The PNGs go to `<external files>/walk/<name>.png` (pulled with `adb pull`).
 */
@RunWith(AndroidJUnit4::class)
class WalkShotsTest {
    private val instrumentation: Instrumentation = InstrumentationRegistry.getInstrumentation()
    private val args = InstrumentationRegistry.getArguments()
    private val device = UiDevice.getInstance(instrumentation)

    @Test
    fun stepsOfTheWalk() {
        val server = args.getString("walkServer")
        val session = args.getString("walkSession")
        val steps = args.getString("walkSteps")
        assumeTrue("no walkServer/walkSession/walkSteps: not a walk", !server.isNullOrBlank() && !session.isNullOrBlank() && !steps.isNullOrBlank())
        val app = instrumentation.targetContext.applicationContext as LiaisonApplication
        val origin = requireNotNull(ServerOrigin.parse(server!!, allowEmulatorHost = true)) { "walkServer $server is not a server origin" }
        ServerRegistry(app.secureStore).add(origin, "Walk", makeCurrent = true)
        app.secureStore.set(AuthStore.storageKeyFor(origin), buildJsonObject { put("refreshToken", session) }.toString())
        val out = File(instrumentation.targetContext.getExternalFilesDir(null), "walk").apply { mkdirs() }
        val missed = mutableListOf<String>()
        for (spec in steps!!.split(';').filter { it.isNotBlank() }) {
            val (name, rest) = spec.split('=', limit = 2).let { it[0] to it.getOrElse(1) { "" } }
            val path = rest.substringBefore('|')
            if (path != "-") instrumentation.targetContext.startActivity(
                Intent(Intent.ACTION_VIEW, Uri.parse(origin.origin + path))
                    .setClass(instrumentation.targetContext, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            )
            SystemClock.sleep(SETTLE_MS)
            for (tap in rest.substringAfter('|', "").split('>').filter { it.isNotBlank() }) {
                if (tap.startsWith("wait:")) {
                    SystemClock.sleep((tap.removePrefix("wait:").toLongOrNull() ?: 1L) * 1000)
                    continue
                }
                if (tap.startsWith("mail:")) {
                    val m = tap.removePrefix("mail:").split(':')
                    val value = if (m.size == 3) mailValue(args.getString("walkMail"), m[1], m[2]) else null
                    val field = if (value == null) null else find(By.res(m[0]))
                    if (field == null) missed += "$name: $tap" else field.text = value
                    SystemClock.sleep(TAP_SETTLE_MS)
                    continue
                }
                if (tap.startsWith("type:")) {
                    val (tag, text) = tap.removePrefix("type:").split(':', limit = 2).let { it[0] to it.getOrElse(1) { "" } }
                    val field = find(By.res(tag))
                    if (field == null) missed += "$name: $tag" else field.text = text
                    SystemClock.sleep(TAP_SETTLE_MS)
                    continue
                }
                val selector: BySelector = if (tap.startsWith("text:")) By.text(tap.removePrefix("text:")) else By.res(tap)
                val found = find(selector)
                if (found == null) missed += "$name: $tap" else found.click()
                SystemClock.sleep(TAP_SETTLE_MS)
            }
            SystemClock.sleep(SETTLE_MS)
            val shot = instrumentation.uiAutomation.takeScreenshot()
            File(out, "$name.png").outputStream().use { shot.compress(android.graphics.Bitmap.CompressFormat.PNG, 90, it) }
            // A secure window (opened mail, a password sheet) screenshots black: its text is in the hierarchy.
            runCatching { File(out, "$name.xml").outputStream().use { device.dumpWindowHierarchy(it) } }
        }
        assertTrue("taps not found: $missed", missed.isEmpty())
    }

    /**
     * The element, waited for; one below the fold (a long settings page) is scrolled to: the
     * screen is swiped up a few times, then back down, before it counts as missing.
     */
    private fun find(selector: BySelector): UiObject2? {
        device.wait(Until.findObject(selector), TAP_TIMEOUT_MS)?.let { return it }
        val x = device.displayWidth / 2
        val h = device.displayHeight
        repeat(SCROLLS * 2) { i ->
            if (i < SCROLLS) device.swipe(x, h * 3 / 4, x, h / 3, 20) else device.swipe(x, h / 3, x, h * 3 / 4, 20)
            device.wait(Until.findObject(selector), 2_000L)?.let { return it }
        }
        return null
    }

    /** The newest sink mail to [to]: its six-digit code (`code`) or its link carrying `token=` (`link`). */
    private fun mailValue(origin: String?, to: String, kind: String): String? {
        if (origin.isNullOrBlank()) return null
        val pattern = if (kind == "code") Regex("""\b\d{6}\b""") else Regex("""https?://[^\s\])>"]*token=[^\s\])>"]+""")
        repeat(10) {
            runCatching {
                val list = JSONObject(URL("$origin/api/v1/search?query=to:$to&limit=1").readText())
                val id = list.getJSONArray("messages").getJSONObject(0).getString("ID")
                val text = JSONObject(URL("$origin/api/v1/message/$id").readText()).getString("Text")
                pattern.find(text)?.value
            }.getOrNull()?.let { return it }
            SystemClock.sleep(3_000L)
        }
        return null
    }

    private companion object {
        const val SCROLLS = 5
        const val SETTLE_MS = 6_000L
        const val TAP_TIMEOUT_MS = 20_000L
        const val TAP_SETTLE_MS = 1_500L
    }
}
