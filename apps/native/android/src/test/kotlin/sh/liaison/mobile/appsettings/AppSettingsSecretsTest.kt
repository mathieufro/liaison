// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.appsettings

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Looper
import android.view.WindowManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import java.time.Duration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import sh.liaison.mobile.designsystem.LiaisonTheme

/** A revealed secret: marked sensitive and gone from the clipboard after 120 s, the window secure only while it shows. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AppSettingsSecretsTest {
    @get:Rule
    val compose = createAndroidComposeRule<androidx.activity.ComponentActivity>()

    private val clipboard get() = compose.activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager

    private fun secure() = compose.activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0

    private fun advance(ms: Long) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
    }

    @Test
    fun aCopiedKeyIsSensitiveAndClearedAfterTwoMinutes() {
        SecretClipboard.copy(compose.activity, "lsk_secret")
        val clip = clipboard.primaryClip!!
        assertTrue(clip.description.extras!!.getBoolean(SecretClipboard.EXTRA_IS_SENSITIVE))
        advance(SecretClipboard.EXPIRY_MS - 1_000)
        assertEquals("lsk_secret", clipboard.primaryClip?.getItemAt(0)?.text?.toString())
        advance(2_000)
        assertFalse("gone after its expiry", clipboard.primaryClip?.getItemAt(0)?.text?.toString() == "lsk_secret")
    }

    @Test
    fun somethingCopiedSinceIsLeftAlone() {
        SecretClipboard.copy(compose.activity, "lsk_secret")
        clipboard.setPrimaryClip(ClipData.newPlainText(null, "a shopping list"))
        advance(SecretClipboard.EXPIRY_MS + 1_000)
        assertEquals("a shopping list", clipboard.primaryClip?.getItemAt(0)?.text?.toString())
    }

    @Test
    fun theRevealSecuresTheWindowAndGivesItBackAsItWas() {
        var shown by mutableStateOf(true)
        compose.setContent { LiaisonTheme(dynamicColor = false) { if (shown) RevealOnceDialog("lsk_secret") { shown = false } } }
        compose.waitForIdle()
        assertTrue("secure while the key shows", secure())
        compose.onNodeWithTag(SettingsTags.REVEAL_DONE).performClick()
        compose.waitForIdle()
        assertFalse(secure())
    }

    @Test
    fun aWindowAlreadySecureStaysSecureAfterTheReveal() {
        // The app lock (Android 12) or an agent's secret card already holds it.
        compose.runOnUiThread { compose.activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) }
        var shown by mutableStateOf(true)
        compose.setContent { LiaisonTheme(dynamicColor = false) { if (shown) RevealOnceDialog("lsk_secret") { shown = false } } }
        compose.waitForIdle()
        compose.onNodeWithTag(SettingsTags.REVEAL_DONE).performClick()
        compose.waitForIdle()
        assertTrue("the reveal never clears a flag it did not set", secure())
    }
}
