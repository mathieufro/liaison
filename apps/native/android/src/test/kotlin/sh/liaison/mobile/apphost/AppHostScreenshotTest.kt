// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import java.util.TimeZone
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.apphost.ApprovalConfirmGate
import sh.liaison.core.apphost.ApprovalPrompt
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics

/**
 * The add-on container's chrome in light/dark at font scale 1.0 and 2.0: the error view with
 * Retry, the missing-view notice, "Update Android System WebView", and the host-drawn approval
 * confirm (rule 7: the person decides in the host's dialog). UTC pinned. Goldens:
 * src/test/screenshots/apphost_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class AppHostScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() {
        variant.apply()
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
    }

    private fun shot(name: String, mainTag: String, semantics: Boolean = true, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) { content() }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        if (semantics) compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/apphost_${name}_${variant.id}.png")
    }

    @Test
    fun failedShowsRetry() {
        var retried = 0
        shot("failed", AppHostTags.FAILED) {
            AppHostScreen("Fixture home", AppHostPhase.FAILED, null, onBack = {}, onRetry = { retried++ })
        }
        compose.onNodeWithTag(sh.liaison.mobile.designsystem.KitTags.ERROR_STATE_RETRY).performClick()
        assertEquals(1, retried)
    }

    @Test
    fun missingExport() = shot("missing_export", AppHostTags.MISSING) {
        AppHostScreen("Fixture home", AppHostPhase.MISSING_EXPORT, null, onBack = {}, onRetry = {})
    }

    @Test
    fun webViewOutdated() = shot("webview_outdated", AppHostTags.WEBVIEW) {
        AppHostScreen("Fixture home", AppHostPhase.WEBVIEW_OUTDATED, null, onBack = {}, onRetry = {})
    }

    @Test
    fun hostDrawnApprovalConfirm() {
        val decision = ApprovalPrompt.of("parity-fixture", "a1", "approve", "Delete item", listOf("First fixture item"), "h")
        val taps = mutableListOf<Pair<String, Boolean>>()
        shot("decision", AppHostTags.DECISION, semantics = false) {
            AppHostScreen("Fixture home", AppHostPhase.SHOWN, decision, onBack = {}, onRetry = {}, onDecide = { f, c -> taps += f to c }, armDelayMs = 0)
        }
        compose.onNodeWithTag(AppHostTags.DECISION_CONFIRM).performClick()
        assertEquals(listOf(decision.fingerprint to true), taps)
    }

    @Test
    fun theConfirmButtonIsInertWhenTheDialogAppears() {
        val decision = ApprovalPrompt.of("parity-fixture", "a1", "approve", "Delete item", listOf("First fixture item"), "h")
        val taps = mutableListOf<Pair<String, Boolean>>()
        compose.mainClock.autoAdvance = false
        compose.setContent {
            AppHostScreen("Fixture home", AppHostPhase.SHOWN, decision, onBack = {}, onRetry = {}, onDecide = { f, c -> taps += f to c })
        }
        compose.mainClock.advanceTimeByFrame()
        compose.onNodeWithTag(AppHostTags.DECISION_CONFIRM).assertIsNotEnabled()
        compose.mainClock.advanceTimeBy(ApprovalConfirmGate.ARM_DELAY_MS + 100)
        compose.onNodeWithTag(AppHostTags.DECISION_CONFIRM).assertIsEnabled()
    }
}
