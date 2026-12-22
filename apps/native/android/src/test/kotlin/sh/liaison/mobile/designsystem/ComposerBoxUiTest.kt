// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.mobile.threads.ConversationActions
import sh.liaison.mobile.threads.ConversationScreen
import sh.liaison.mobile.threads.ThreadSamples
import sh.liaison.mobile.threads.ThreadTags

/**
 * D34 addendum: one enclosed composer box. The field, attach, the screen's extras and the
 * send circle all sit inside the one box; send is off until there is something to send; at
 * a large font in a narrow window nothing is clipped (the field takes its own row).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w411dp-h891dp")
class ComposerBoxUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun SemanticsNodeInteraction.bounds(): Rect = fetchSemanticsNode().boundsInRoot

    private fun assertInside(inner: String, outer: String) {
        val o = compose.onNodeWithTag(outer, useUnmergedTree = true).bounds()
        val i = compose.onNodeWithTag(inner, useUnmergedTree = true).bounds()
        assertTrue("$inner $i is not inside $outer $o", i.left >= o.left - 0.5f && i.right <= o.right + 0.5f && i.top >= o.top - 0.5f && i.bottom <= o.bottom + 0.5f)
    }

    @Test
    fun theKitComposerSendsOnlyWithTextAndHoldsAttachAndSendInsideTheBox() {
        var sent = 0
        compose.setContent {
            var text by remember { mutableStateOf("") }
            KitScene { Composer(text, { text = it }, { sent++ }, onAttach = {}) }
        }
        compose.onNodeWithTag(KitTags.COMPOSER_SEND).assertIsNotEnabled()
        compose.onNodeWithTag(KitTags.COMPOSER_FIELD).performTextInput("Hello")
        compose.onNodeWithTag(KitTags.COMPOSER_SEND).assertIsEnabled().performClick()
        assertEquals(1, sent)
        val box = KitTags.COMPOSER + COMPOSER_BOX_SUFFIX
        for (tag in listOf(KitTags.COMPOSER_FIELD, KitTags.COMPOSER_ATTACH, KitTags.COMPOSER_SEND)) assertInside(tag, box)
    }

    @Test
    fun theThreadComposerIsTheSameBoxWithItsEmojiInside() {
        compose.setContent {
            var value by remember { mutableStateOf(TextFieldValue("")) }
            KitScene {
                ConversationScreen(ThreadSamples.CONVERSATION, "u-me", false, value, { value = it }, ConversationActions(onBack = {}, onSend = { true }))
            }
        }
        compose.onNodeWithTag(ThreadTags.COMPOSER_SEND).assertIsNotEnabled()
        compose.onNodeWithTag(ThreadTags.COMPOSER_FIELD).performTextInput("On my way")
        compose.onNodeWithTag(ThreadTags.COMPOSER_SEND).assertIsEnabled()
        val box = ThreadTags.COMPOSER + COMPOSER_BOX_SUFFIX
        for (tag in listOf(ThreadTags.COMPOSER_FIELD, ThreadTags.COMPOSER_ATTACH, ThreadTags.COMPOSER_EMOJI, ThreadTags.COMPOSER_SEND)) assertInside(tag, box)
    }

    private fun fakeAssist(recording: Boolean, wand: Boolean = false) = sh.liaison.mobile.assist.AssistUi(
        replacesBox = recording,
        buttons = {
            if (wand) androidx.compose.material3.IconButton(onClick = {}, modifier = Modifier.testTag(sh.liaison.mobile.assist.DictationTags.WAND)) {}
            androidx.compose.material3.IconButton(onClick = {}, modifier = Modifier.testTag(sh.liaison.mobile.assist.DictationTags.MIC)) {}
        },
        line = { sh.liaison.mobile.assist.RecorderLine(elapsedMs = 4_000, levels = List(10) { 0.5f }, onDiscard = {}, onStop = {}) },
        note = null,
    )

    @Test
    fun theMicSitsInsideTheBoxBesideSendAndTheRecorderTakesTheBoxPlace() {
        var recording by mutableStateOf(false)
        compose.setContent {
            var value by remember { mutableStateOf(TextFieldValue("")) }
            KitScene {
                ConversationScreen(
                    ThreadSamples.CONVERSATION, "u-me", false, value, { value = it },
                    ConversationActions(onBack = {}, onSend = { true }, assist = { _, _ -> fakeAssist(recording) }),
                )
            }
        }
        val box = ThreadTags.COMPOSER + COMPOSER_BOX_SUFFIX
        assertInside(sh.liaison.mobile.assist.DictationTags.MIC, box)
        val mic = compose.onNodeWithTag(sh.liaison.mobile.assist.DictationTags.MIC, useUnmergedTree = true).bounds()
        val send = compose.onNodeWithTag(ThreadTags.COMPOSER_SEND, useUnmergedTree = true).bounds()
        assertTrue("mic $mic is not just left of send $send", mic.right <= send.left + 0.5f && send.left - mic.right < 24f * compose.density.density)
        recording = true
        compose.waitForIdle()
        // While dictating the recorder line replaces the box, in the box's own chrome.
        assertInside(sh.liaison.mobile.assist.DictationTags.RECORDER, box)
        compose.onAllNodesWithTag(ThreadTags.COMPOSER_FIELD).assertCountEquals(0)
        compose.onAllNodesWithTag(ThreadTags.COMPOSER_SEND).assertCountEquals(0)
    }

    @Test
    fun theFieldKeepsFocusWhenTheWandAppearsAndTheFieldTakesItsOwnRow() {
        compose.setContent {
            var value by remember { mutableStateOf(TextFieldValue("")) }
            KitScene {
                Box(Modifier.width(360.dp)) {
                    ConversationScreen(
                        ThreadSamples.CONVERSATION, "u-me", false, value, { value = it },
                        ConversationActions(onBack = {}, onSend = { true }, assist = { v, _ -> fakeAssist(false, wand = v.text.isNotEmpty()) }),
                    )
                }
            }
        }
        val field = compose.onNodeWithTag(ThreadTags.COMPOSER_FIELD)
        val inlineTop = field.bounds().top
        field.performClick()
        field.performTextInput("T")
        compose.onNodeWithTag(sh.liaison.mobile.assist.DictationTags.WAND).assertIsDisplayed()
        // The wand leaves too little room beside the buttons: the field takes its own row...
        assertTrue("the field did not move to its own row", field.bounds().top < inlineTop)
        // ...and is the same field: still focused, the next keystrokes land in it.
        field.assertIsFocused()
        field.performTextInput("hanks")
        field.assertTextContains("Thanks")
    }

    @Test
    fun theWandShowsOnlyWithText() {
        var withText by mutableStateOf(false)
        compose.setContent {
            KitScene {
                val ui = sh.liaison.mobile.assist.rememberAssistUi(
                    dictation = null, dictationAvailable = false, onInsert = {}, onWand = {}, onOpenSettings = {}, showWand = withText,
                )
                androidx.compose.foundation.layout.Row { ui.buttons() }
            }
        }
        compose.onAllNodesWithTag(sh.liaison.mobile.assist.DictationTags.WAND).assertCountEquals(0)
        withText = true
        compose.onAllNodesWithTag(sh.liaison.mobile.assist.DictationTags.WAND).assertCountEquals(1)
    }

    @Test
    fun aLargeFontInANarrowWindowGivesTheFieldItsOwnRowAndClipsNothing() {
        compose.setContent {
            val d = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(d.density, 2f)) {
                KitScene {
                    Box(Modifier.width(200.dp)) {
                        ComposerBox(canSend = true, onSend = {}, sendDescription = "Send", modifier = Modifier.width(200.dp), leading = {
                            androidx.compose.material3.IconButton(onClick = {}, modifier = Modifier.testTag(KitTags.COMPOSER_ATTACH)) {}
                        }, trailing = {
                            androidx.compose.material3.IconButton(onClick = {}, modifier = Modifier.testTag("extra")) {}
                        }) { m -> ComposerTextField("A long line of words to wrap", {}, "Write a message", m) }
                    }
                }
            }
        }
        compose.onNodeWithTag(KitTags.COMPOSER_SEND).assertIsDisplayed()
        val field = compose.onNodeWithTag(KitTags.COMPOSER_FIELD, useUnmergedTree = true).bounds()
        val send = compose.onNodeWithTag(KitTags.COMPOSER_SEND, useUnmergedTree = true).bounds()
        // The field spans the box above the buttons, never squeezed beside them.
        assertTrue("field $field is not above send $send", field.bottom <= send.top + 0.5f)
    }
}
