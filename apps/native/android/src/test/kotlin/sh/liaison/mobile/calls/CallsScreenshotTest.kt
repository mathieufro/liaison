// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import java.time.ZoneOffset
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.threads.LocalChatZone

/**
 * The call surfaces (call screen, 1:1 calling, call bar and in-app ring, call cards and the
 * Join bar, a call document, the guest invite, Workspace > Calls) in light/dark at font scale 1.0 and 2.0, with the
 * kit's semantics contract. Clock and zone pinned (UTC). Goldens: src/test/screenshots/calls_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class CallsScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() = variant.apply()

    private fun shot(name: String, mainTag: String, act: () -> Unit = {}, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) {
                        CompositionLocalProvider(LocalCallNow provides { CallSamples.NOW }, LocalChatZone provides ZoneOffset.UTC) { content() }
                    }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        act()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/calls_${name}_${variant.id}.png")
    }

    @Test
    fun stageAlone() = shot("stage1", CallTags.SCREEN) {
        CallScreen(CallSamples.view(group = false, others = false, transcription = false, recorder = "idle"), emptyList(), micGranted = false, CallScreenActions(onShare = {}))
    }

    @Test
    fun stageTwo() = shot("stage2", CallTags.SCREEN) {
        CallScreen(CallSamples.room(2), emptyList(), micGranted = true, CallScreenActions(onShare = {}, guests = {}))
    }

    @Test
    fun stageFour() = shot("stage4", CallTags.SCREEN) {
        CallScreen(CallSamples.room(4), emptyList(), micGranted = true, CallScreenActions(onShare = {}, guests = {}))
    }

    @Test
    fun stageNine() = shot("stage9", CallTags.SCREEN) {
        CallScreen(CallSamples.room(9), emptyList(), micGranted = true, CallScreenActions(onShare = {}, guests = {}))
    }

    @Test
    fun stageShare() = shot("stageShare", CallTags.SCREEN) {
        CallScreen(CallSamples.room(4, sharer = 2), emptyList(), micGranted = true, CallScreenActions(onShare = {}))
    }

    @Test
    fun stagePresenting() = shot("stagePresenting", CallTags.SCREEN) {
        CallScreen(CallSamples.room(3, presenting = true), emptyList(), micGranted = true, CallScreenActions(onShare = {}))
    }

    @Test
    fun minimised() = shot("minimised", CallTags.BAR) {
        CallBar(CallSamples.room(4), {}, {}, {})
    }

    @Test
    fun barAndRing() = shot("barAndRing", CallTags.BAR) {
        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            CallBar(CallSamples.view(), {}, {}, {})
            IncomingCallCard(IncomingRing(CallFx.SERVER, "c2", "t2", "Tomas Weber", inAnotherCall = true), "Weekly sales review", {}, {}, Modifier.padding(horizontal = 12.dp))
        }
    }

    @Test
    fun cards() = shot("cards", CallTags.JOIN_BAR) {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            CallJoinBar(listOf(CallSamples.CLAIRE, CallSamples.TOMAS), {})
            Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                CallCard(CallLogic.card(CallFx.meta(CallFx.cardJson(transcriptionOffAt = "2026-11-28T09:03:00.000Z")))!!, CallSamples.host())
                CallCard(CallLogic.card(CallFx.meta(CallFx.cardJson(status = "missed", participantIds = listOf("u2"), durationSec = null, hasSummary = false, transcript = "off")))!!, CallSamples.host())
                CallCard(CallLogic.card(CallFx.meta(CallFx.cardJson(participantIds = listOf("u2", "u3"))))!!, CallSamples.host())
            }
        }
    }

    @Test
    fun document() = shot("document", CallTags.DOCUMENT) {
        CallDocumentScreen(summary = false, CallDocumentState.Ready("Call transcript · Returns", CallSamples.TRANSCRIPT_BODY), {}, {})
    }

    /** Invite a guest with "Email them the summary and transcript after the call" ticked. */
    @Test
    fun guestInvite() = shot(
        "guestInvite",
        CallTags.GUEST_EMAIL_AFTER,
        act = {
            compose.onNodeWithTag(CallTags.GUEST_EMAIL_AFTER).assertIsOff()
            compose.onNodeWithTag(CallTags.GUEST_FIELD).performTextInput("paul@example.com")
            compose.onNodeWithTag(CallTags.GUEST_EMAIL_AFTER).performClick()
            compose.onNodeWithTag(CallTags.GUEST_EMAIL_AFTER).assertIsOn()
        },
    ) {
        GuestsContent(GuestsState(CallSamples.GUESTS), { _, _ -> }, {})
    }

    @Test
    fun settings() = shot("settings", CallTags.SETTINGS) {
        CallSettingsScreen(CallSettingsState(CallSamples.SETTINGS, loading = false), {}, {}, {}, {}, {})
    }
}
