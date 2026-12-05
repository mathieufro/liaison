// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.mobile.designsystem.LiaisonTheme

/** The immersive call view (ui:call-screen, T3.4b): grid, pin, share, presenting, controls. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class CallStageUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun content(block: @Composable () -> Unit) = compose.setContent {
        LiaisonTheme(dynamicColor = false) {
            Surface(color = MaterialTheme.colorScheme.background) {
                CompositionLocalProvider(LocalCallNow provides { CallSamples.NOW }) { block() }
            }
        }
    }

    @Test
    fun theGridShowsEveryoneAndATapPinsATileToTheStage() {
        content { CallScreen(CallSamples.room(4), emptyList(), micGranted = true, CallScreenActions()) }
        compose.onNodeWithTag(CallTags.STAGE_GRID).assertIsDisplayed()
        // From three people on, this device is an ordinary grid tile (4 = 2x2), no floating self-view.
        for (id in listOf("u1:d", "u2:d", "u3:d", "me:dev1")) compose.onNodeWithTag(CallTags.tile(id)).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.SELF_VIEW).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.pin("u2:d:person")).performClick()
        compose.onNodeWithTag(CallTags.STAGE_MAIN).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.FILMSTRIP).assertIsDisplayed()
        // Tapping the pinned tile again unpins it.
        compose.onNodeWithTag(CallTags.pin("u2:d:person")).performClick()
        compose.onNodeWithTag(CallTags.STAGE_GRID).assertIsDisplayed()
    }

    @Test
    fun someonesScreenTakesTheStage() {
        content { CallScreen(CallSamples.room(3, sharer = 2), emptyList(), micGranted = true, CallScreenActions()) }
        compose.onNodeWithTag(CallTags.STAGE_MAIN).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.screenTile("u2:d")).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.FILMSTRIP).assertIsDisplayed()
    }

    @Test
    fun presentingSaysSoAndStops() {
        val shares = mutableListOf<Boolean>()
        content { CallScreen(CallSamples.room(3, presenting = true), emptyList(), micGranted = true, CallScreenActions(onShare = { shares += it })) }
        compose.onNodeWithTag(CallTags.PRESENTING).assertIsDisplayed()
        compose.onAllNodesWithText("You are presenting", useUnmergedTree = true).assertCountEquals(2)
        compose.onNodeWithTag(CallTags.STOP_PRESENTING).performClick()
        compose.onNodeWithTag(CallTags.SHARE).performClick()
        assertEquals(listOf(false, false), shares)
    }

    @Test
    fun shareAsksToPresent() {
        val shares = mutableListOf<Boolean>()
        content { CallScreen(CallSamples.room(2), emptyList(), micGranted = true, CallScreenActions(onShare = { shares += it })) }
        compose.onNodeWithTag(CallTags.SHARE).performClick()
        assertEquals(listOf(true), shares)
    }

    @Test
    fun controlsHideAfterAWhileAndTheRevealingTapPinsNothing() {
        content { CallScreen(CallSamples.room(4), emptyList(), micGranted = true, CallScreenActions()) }
        compose.onNodeWithTag(CallTags.CONTROLS).assertIsDisplayed()
        compose.mainClock.advanceTimeBy(CallStageLayout.CONTROLS_HIDE_MS + 1_000)
        compose.waitForIdle()
        compose.onNodeWithTag(CallTags.CONTROLS).assertDoesNotExist()
        // The transcription state never hides.
        compose.onNodeWithTag(CallTags.BADGE).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.pin("u1:d:person")).performClick()
        compose.onNodeWithTag(CallTags.CONTROLS).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.STAGE_GRID).assertIsDisplayed()
    }

    @Test
    fun moreHoldsRingInviteAndSettingsAndPeopleOpenInASheet() {
        var settings = 0
        content { CallScreen(CallSamples.room(3), emptyList(), micGranted = true, CallScreenActions(guests = {}, onOpenSettings = { settings++ })) }
        compose.onNodeWithTag(CallTags.MORE).performClick()
        compose.onNodeWithTag(CallTags.RING).assertExists()
        compose.onNodeWithTag(CallTags.INVITE).assertExists()
        compose.onNodeWithTag(CallTags.SPEAKER).assertExists()
        compose.onNodeWithTag(CallTags.layout("tiled")).assertExists()
        compose.onNodeWithTag(CallTags.MORE_SETTINGS).performClick()
        assertEquals(1, settings)
    }

    @Test
    fun peopleOpenInASheetOnAPhone() {
        content { CallScreen(CallSamples.room(3), emptyList(), micGranted = true, CallScreenActions()) }
        compose.onNodeWithTag(CallTags.PEOPLE).performClick()
        compose.onNodeWithTag(CallTags.PANEL).assertExists()
        compose.onNodeWithTag("call.person.u2:d").assertExists()
        compose.onNodeWithTag(CallTags.CHAT).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w1000dp-h700dp-xhdpi")
    fun aTabletShowsTheChatBesideTheStage() {
        content { CallScreen(CallSamples.room(3), emptyList(), micGranted = true, CallScreenActions(chat = { androidx.compose.material3.Text("the conversation") })) }
        compose.onNodeWithTag(CallTags.CHAT).performClick()
        compose.onNodeWithTag(CallTags.PANEL).assertIsDisplayed()
        compose.onNodeWithText("the conversation").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.STAGE_GRID).assertIsDisplayed()
    }
    @Test
    fun oneToOneFloatsTheSelfViewInsideTheOtherPersonsTile() {
        content { CallScreen(CallSamples.room(2), emptyList(), micGranted = true, CallScreenActions()) }
        val tile = compose.onNodeWithTag(CallTags.tile("u1:d")).fetchSemanticsNode().boundsInRoot
        val pip = compose.onNodeWithTag(CallTags.SELF_VIEW).fetchSemanticsNode().boundsInRoot
        assertTrue("$pip inside $tile", pip.left >= tile.left && pip.top >= tile.top && pip.right <= tile.right && pip.bottom <= tile.bottom)
    }

    @Test
    fun aloneShowsTheWaitingCardWithRingAndInvite() {
        var guests = 0
        content { CallScreen(CallSamples.room(1), listOf(CallPerson("u9", "Claire Martin")), micGranted = true, CallScreenActions(guests = { guests++ })) }
        compose.onNodeWithTag(CallTags.ALONE).assertIsDisplayed()
        compose.onNodeWithText("You're the only one here").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.tile("me:dev1")).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.ALONE_RING).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.ALONE_INVITE).performClick()
        compose.onNodeWithTag(CallTags.GUESTS).assertExists()
    }

    @Test
    fun aCrowdedFilmstripEndsInAPlusNThatOpensPeople() {
        // Someone shares in a call of 12: the strip shows whole tiles, then "+N".
        content { CallScreen(CallSamples.room(12, sharer = 2), emptyList(), micGranted = true, CallScreenActions()) }
        compose.onNodeWithTag(CallTags.FILMSTRIP).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.OVERFLOW).performClick()
        compose.onNodeWithTag(CallTags.PANEL).assertExists()
    }
}
