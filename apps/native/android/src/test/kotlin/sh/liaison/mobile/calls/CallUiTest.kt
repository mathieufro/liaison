// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.performTextInput
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.foundation.layout.Row
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.threads.LocalChatZone

/** The call surfaces' behaviour, driven like a user would (charters ui:call-*, settings:kernel:calls). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class CallUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun content(block: @Composable () -> Unit) = compose.setContent {
        LiaisonTheme(dynamicColor = false) {
            Surface(color = MaterialTheme.colorScheme.background) {
                CompositionLocalProvider(LocalCallNow provides { CallSamples.NOW }, LocalChatZone provides ZoneOffset.UTC) { block() }
            }
        }
    }

    private val group = CallableThread("thread", false, CallSamples.PEOPLE)
    private val oneToOne = CallableThread("thread", false, listOf(CallSamples.ME, CallSamples.CLAIRE))

    @Test
    fun aOneToOneCallsThePersonByName() {
        var called = 0
        content { Row { CallNavActions(callEntryState(true, oneToOne, "me", null, false), { called++ }, {}) } }
        compose.onNodeWithContentDescription("Call Claire Martin").performClick()
        assertEquals(1, called)
        compose.onNodeWithTag(CallTags.RING_MENU).assertDoesNotExist()
    }

    @Test
    fun aGroupRingsOnlyThePeoplePicked() {
        var rung: List<String>? = null
        content { Row { CallNavActions(callEntryState(true, group, "me", null, false), {}, { rung = it }) } }
        compose.onNodeWithContentDescription("Start a call (rings nobody)").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.RING_MENU).performClick()
        compose.onNodeWithText("Ring people in this conversation").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.RING_SEND).assertIsNotEnabled()
        compose.onNodeWithTag(CallTags.ringPerson("u3")).performClick()
        compose.onNodeWithTag(CallTags.RING_SEND).performClick()
        assertEquals(listOf("u3"), rung)
    }

    @Test
    fun aRunningCallMakesThePressAJoin() {
        val live = LiveCall(CallFx.CALL, CallFx.THREAD, CallStatus.ACTIVE, listOf("u2"))
        content { Row { CallNavActions(callEntryState(true, group, "me", live, false), {}, {}) } }
        compose.onNodeWithContentDescription("Join the call").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.RING_MENU).assertDoesNotExist()
    }

    @Test
    fun noControlWhereTheServerWouldRefuse() {
        val agentDm = CallableThread("agent_chat", false, listOf(CallSamples.ME, CallPerson("a1", "Support", agent = true)))
        content { Row { CallNavActions(callEntryState(true, agentDm, "me", null, false), {}, {}) } }
        compose.onNodeWithTag(CallTags.BUTTON).assertDoesNotExist()
    }

    @Test
    fun theJoinBarSaysWhoIsInTheCallAndJoins() {
        var joined = false
        content { CallJoinBar(listOf(CallSamples.CLAIRE), onJoin = { joined = true }) }
        compose.onNodeWithText("With Claire Martin").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.JOIN).performClick()
        assertTrue(joined)
    }

    @Test
    fun aRefusedSwitchOffSaysSoAndTheSwitchWorksAgain() {
        var tries = 0
        content {
            CallScreen(CallSamples.view(), emptyList(), micGranted = true, CallScreenActions(onStopTranscription = { done -> tries++; done(false) }))
        }
        compose.onNodeWithTag(CallTags.MORE).performClick()
        compose.onNodeWithTag(CallTags.TRANSCRIPTION_SWITCH).performClick()
        compose.onNodeWithTag(CallTags.TRANSCRIPTION_FAILED).assertTextContains("Transcription could not be switched off. Try again.")
        compose.onNodeWithTag(CallTags.TRANSCRIPTION_SWITCH).assertIsEnabled()
        compose.onNodeWithTag(CallTags.TRANSCRIPTION_SWITCH).performClick()
        assertEquals(2, tries)
    }

    @Test
    fun withTheMicrophoneOffNothingOfThisDeviceIsTranscribed() {
        content { CallScreen(CallSamples.view(), emptyList(), micGranted = false, CallScreenActions()) }
        compose.onNodeWithTag(CallTags.BADGE).assertTextContains("Transcription off")
    }

    @Test
    fun videoTilesFollowTheirPersonAndTheirTrack() {
        val engine = FakeEngine()
        fun cam(id: String, name: String, track: String?) =
            CallFx.participant(id, name).copy(cameraEnabled = true, videoTrack = track)
        val me = CallFx.participant("me:dev1", "Ada Lovelace", local = true)
        var people by mutableStateOf(listOf(me, cam("u2:d", "Claire Martin", "TR_claire"), cam("u3:d", "Paul Durand", null)))
        val base = CallSamples.view()
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CompositionLocalProvider(LocalCallNow provides { CallSamples.NOW }, LocalCallVideo provides engine) {
                    CallScreen(base.copy(snapshot = base.snapshot.copy(participants = people)), emptyList(), micGranted = true, CallScreenActions())
                }
            }
        }
        compose.waitForIdle()
        // Paul's camera is on but his track has not arrived: his avatar, no blank view.
        assertEquals(listOf("u2:d"), engine.videoViews)
        compose.onNodeWithTag("${CallTags.tile("u3:d")}.avatar").assertExists()
        // Claire leaves the first slot: Paul moves up, and no view of hers is shown under his name.
        people = listOf(me, cam("u3:d", "Paul Durand", null), cam("u2:d", "Claire Martin", "TR_claire"))
        compose.waitForIdle()
        assertTrue("only Claire's camera was ever asked for", engine.videoViews.all { it == "u2:d" })
        compose.onNodeWithTag("${CallTags.tile("u3:d")}.avatar").assertExists()
        // Paul's late track arrives (subscribed, or unmuted): his view is created then, once.
        val claireViews = engine.videoViews.size
        people = listOf(me, cam("u3:d", "Paul Durand", "TR_paul"), cam("u2:d", "Claire Martin", "TR_claire"))
        compose.waitForIdle()
        assertEquals(listOf("u3:d"), engine.videoViews.drop(claireViews))
        compose.onNodeWithTag("${CallTags.tile("u3:d")}.avatar").assertDoesNotExist()
        // Claire's track is replaced (a new publication after a mute): a fresh view of her.
        people = listOf(me, cam("u3:d", "Paul Durand", "TR_paul"), cam("u2:d", "Claire Martin", "TR_claire2"))
        compose.waitForIdle()
        assertEquals(listOf("u3:d", "u2:d"), engine.videoViews.drop(claireViews))
    }

    @Test
    fun theCallScreenAlwaysShowsTheTranscriptionStateAndStopsItForEveryone() {
        var stopped = 0
        var left = 0
        content { CallScreen(CallSamples.view(), emptyList(), micGranted = true, CallScreenActions(onStopTranscription = { stopped++ }, onLeave = { left++ })) }
        compose.onNodeWithTag(CallTags.STATUS).assertTextContains("5:07")
        compose.onNodeWithTag(CallTags.BADGE).assertTextContains("Transcribing")
        compose.onNodeWithText("Paul Durand (guest)").assertIsDisplayed()
        compose.onNodeWithText("You").assertIsDisplayed()
        compose.onNodeWithContentDescription("Connection poor").assertExists()
        compose.onNodeWithContentDescription("Share screen").assertDoesNotExist()
        compose.onNodeWithTag(CallTags.MORE).performClick()
        compose.onNodeWithText("Turning it off stops the transcript for everyone, for the rest of the call").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.TRANSCRIPTION_SWITCH).performClick()
        compose.onNodeWithTag(CallTags.TRANSCRIPTION_SWITCH).assertIsNotEnabled()
        assertEquals(1, stopped)
        compose.onNodeWithTag(CallTags.LEAVE).performClick()
        assertEquals(1, left)
    }

    @Test
    fun aOneToOneSaysCallingUntilTheOtherJoins() {
        content { CallScreen(CallSamples.view(group = false, others = false), emptyList(), micGranted = true, CallScreenActions()) }
        compose.onNodeWithTag(CallTags.STATUS).assertTextContains("Calling Claire Martin…")
        compose.onNodeWithTag(CallTags.RING).assertDoesNotExist()
    }

    @Test
    fun otherStatesReadCalmly() {
        content { CallScreen(CallSamples.view(reconnecting = true, transcription = true, recorder = "other_device"), emptyList(), micGranted = false, CallScreenActions()) }
        compose.onNodeWithTag(CallTags.STATUS).assertTextContains("Reconnecting…")
        compose.onNodeWithTag(CallTags.BADGE).assertTextContains("Transcribing on your other device")
        compose.onNodeWithTag(CallTags.MIC_OFF).assertIsDisplayed()
    }

    @Test
    fun transcriptionOffHasNoWayBackOn() {
        content { CallScreen(CallSamples.view(transcription = false, recorder = "transcription_off"), emptyList(), micGranted = true, CallScreenActions()) }
        compose.onNodeWithTag(CallTags.BADGE).assertTextContains("Transcription off")
        compose.onNodeWithTag(CallTags.MORE).performClick()
        compose.onNodeWithTag(CallTags.TRANSCRIPTION_SWITCH).assertDoesNotExist()
    }

    @Test
    fun theCallBarReturnsToTheCallOrLeavesIt() {
        var back = 0
        var muted: Boolean? = null
        content { CallBar(CallSamples.view(), onMute = { muted = it }, onBack = { back++ }, onLeave = {}) }
        compose.onNodeWithText("Call in Returns").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.BAR_BACK).performClick()
        compose.onNodeWithTag(CallTags.BAR_MUTE).performClick()
        assertEquals(1, back)
        assertEquals(true, muted)
    }

    @Test
    fun theInAppRingNamesTheCallerAndTheBusyCase() {
        var answered = 0
        content { IncomingCallCard(IncomingRing(CallFx.SERVER, CallFx.CALL, CallFx.THREAD, "Claire Martin", inAnotherCall = true), "Returns", { answered++ }, {}) }
        compose.onNodeWithText("Claire Martin is calling").assertIsDisplayed()
        compose.onNodeWithText("In Returns").assertIsDisplayed()
        compose.onNodeWithText("You are in another call: answering leaves it").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.INCOMING_ANSWER).performClick()
        assertEquals(1, answered)
    }

    @Test
    fun aMemberOpensTheTranscriptAndSummaryDocuments() {
        val opened = mutableListOf<CallDocument>()
        val meta = CallLogic.card(CallFx.meta(CallFx.cardJson()))!!
        content { CallCard(meta, CallSamples.host(onDocument = { opened += it })) }
        compose.onNodeWithTag(CallTags.CARD_STATUS).assertTextContains("Call · 4:07")
        compose.onNodeWithTag(CallTags.CARD_MEMBERS_ONLY).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.CARD_TRANSCRIPT).performClick()
        compose.onNodeWithTag(CallTags.CARD_SUMMARY).assertTextContains("Summary").performClick()
        assertEquals(listOf(CallDocument("doc-transcript", summary = false), CallDocument("doc-summary", summary = true)), opened)
    }

    @Test
    fun aDocumentThatDoesNotExistYetHasNoLink() {
        val meta = CallLogic.card(CallFx.meta(CallFx.cardJson(summaryDocumentId = null)))!!
        content { CallCard(meta, CallSamples.host()) }
        compose.onNodeWithTag(CallTags.CARD_TRANSCRIPT).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.CARD_SUMMARY).assertDoesNotExist()
    }

    @Test
    fun someoneWhoWasNotInTheCallSeesNoSummaryNorTranscript() {
        val meta = CallLogic.card(CallFx.meta(CallFx.cardJson(participantIds = listOf("u2", "u3"))))!!
        content { CallCard(meta, CallSamples.host()) }
        compose.onNodeWithText("Summary visible to the people in the call").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.CARD_SUMMARY).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.CARD_TRANSCRIPT).assertDoesNotExist()
    }

    @Test
    fun aMissedCallIsCalm() {
        val meta = CallLogic.card(CallFx.meta(CallFx.cardJson(status = "missed", participantIds = listOf("u2"), durationSec = null, hasSummary = false, transcript = "off")))!!
        content { CallCard(meta, CallSamples.host()) }
        compose.onNodeWithTag(CallTags.CARD_STATUS).assertTextContains("Missed call")
    }

    @Test
    fun theTranscriptDocumentReadsAsItsKnowledgeDocument() {
        content { CallDocumentScreen(summary = false, CallDocumentState.Ready("Call transcript · Returns", CallSamples.TRANSCRIPT_BODY), {}, {}) }
        compose.onNodeWithText("Call transcript · Returns").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.DOCUMENT_BODY).assertIsDisplayed()
        compose.onNodeWithText("Thank you, Thursday works for me.", substring = true).assertIsDisplayed()
    }

    @Test
    fun aDocumentNotSharedWithTheReaderShowsTheMembersOnlyLine() {
        content { CallDocumentScreen(summary = true, CallDocumentState.MembersOnly, {}, {}) }
        compose.onNodeWithTag(CallTags.DOCUMENT_MEMBERS_ONLY).assertIsDisplayed()
        compose.onNodeWithText("Summary visible to the people in the call").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.DOCUMENT_FAILED).assertDoesNotExist()
    }

    @Test
    fun settingsSayWhyCallsAreDownCalmly() {
        var docs = 0
        content { CallSettingsScreen(CallSettingsState(CallSamples.SETTINGS, loading = false), {}, {}, {}, {}, { docs++ }) }
        compose.onNodeWithTag(CallTags.SETTINGS_HEALTH).assertTextContains("The media server is not answering (connection refused), so nobody can call.")
        compose.onNodeWithTag(CallTags.SETTINGS_NO_RING).assertIsDisplayed()
        compose.onNodeWithText("Transcripts are off: no transcription model is available.").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.SETTINGS_DOCS).performClick()
        assertEquals(1, docs)
    }

    @Test
    fun settingsSwitchesWaitForTheServer() {
        content { CallSettingsScreen(CallSettingsState(CallSamples.SETTINGS, loading = false, saving = true), {}, {}, {}, {}, {}) }
        compose.onNodeWithTag(CallTags.SETTINGS_ENABLED).assertIsNotEnabled()
    }

    @Test
    fun theSummaryEmailOptionIsOffUntilTickedAndOffAgainAfterAnInvite() {
        val sent = mutableListOf<Pair<String, Boolean>>()
        content { GuestsContent(GuestsState(), { q, e -> sent += q to e }, {}) }
        compose.onNodeWithTag(CallTags.GUEST_EMAIL_AFTER).assertIsOff()
        compose.onNodeWithTag(CallTags.GUEST_FIELD).performTextInput("paul@example.com")
        compose.onNodeWithTag(CallTags.GUEST_INVITE).performClick()
        compose.onNodeWithTag(CallTags.GUEST_EMAIL_AFTER).performClick()
        compose.onNodeWithTag(CallTags.GUEST_EMAIL_AFTER).assertIsOn()
        compose.onNodeWithTag(CallTags.GUEST_INVITE).performClick()
        compose.onNodeWithTag(CallTags.GUEST_EMAIL_AFTER).assertIsOff()
        assertEquals(listOf("paul@example.com" to false, "paul@example.com" to true), sent)
    }

    @Test
    fun theGuestSheetNeverShowsALink() {
        content { GuestsContent(GuestsState(CallSamples.GUESTS, outcome = InviteOutcome.Sent("paul@example.com")), { _, _ -> }, {}) }
        compose.onNodeWithText("Invitation sent to paul@example.com").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.guestWithdraw("g1")).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.guestWithdraw("g2")).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.GUEST_INVITE).assertIsNotEnabled()
    }
}
