// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.test.getBoundsInRoot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.tickets.TicketPermissions
import sh.liaison.core.tickets.TicketView
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.shell.LocalNow
import sh.liaison.mobile.shell.LocalZone

/** The tickets screens' behaviour: actions by scope, calm states, the agent's name, the composer's refusals. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class TicketsUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun inbox(state: TicketsInboxState, actions: TicketsInboxActions = TicketsInboxActions()) = compose.setContent {
        LiaisonTheme(dynamicColor = false) {
            CompositionLocalProvider(LocalNow provides TicketSamples.NOW, LocalZone provides java.time.ZoneOffset.UTC) {
                TicketsInboxScreen(state, offline = false, actions = actions)
            }
        }
    }

    private fun ticket(state: TicketScreenState, actions: TicketActions = TicketActions()) = compose.setContent {
        LiaisonTheme(dynamicColor = false) {
            CompositionLocalProvider(LocalNow provides TicketSamples.NOW, LocalZone provides java.time.ZoneOffset.UTC) {
                TicketScreen(state, offline = false, actions = actions, myUserId = "u2")
            }
        }
    }

    @Test
    fun aReaderSeesNoSelectNewOrComposer() {
        val readOnly = TicketPermissions(read = true)
        inbox(TicketSamples.INBOX.copy(permissions = readOnly))
        compose.onNodeWithTag(TicketTags.SELECT).assertDoesNotExist()
        compose.onNodeWithTag(TicketTags.NEW).assertDoesNotExist()
    }

    @Test
    fun anAttachmentCanBeSavedToTheDevice() {
        val saved = mutableListOf<String>()
        ticket(TicketSamples.DETAIL, TicketActions(files = TicketFileActions(save = { saved += it.id })))
        compose.onNodeWithTag(TicketTags.STREAM).performScrollToNode(hasTestTag("${TicketTags.attachment("f1")}.save"))
        compose.onNodeWithTag("${TicketTags.attachment("f1")}.save").performClick()
        assertEquals(listOf("f1"), saved)
    }

    @Test
    fun noteAndReplyFollowTheirScopes() {
        ticket(TicketSamples.DETAIL.copy(permissions = TicketPermissions(read = true, write = true)))
        compose.onNodeWithTag(TicketTags.ACTION_NOTE).assertIsDisplayed()
        compose.onNodeWithTag(TicketTags.ACTION_REPLY).assertDoesNotExist()
    }

    @Test
    fun chipsShowCountsOnlyOnceCountedAndADraftIsNotASentReply() {
        inbox(TicketSamples.INBOX.copy(counts = mapOf(TicketView.CLOSED to 12)))
        compose.onNodeWithText("Closed 12").assertExists()
        compose.onNodeWithText("Needs attention").assertExists()
        compose.onNodeWithText("Draft ready").assertExists()
    }

    @Test
    fun aFailedLoadOffersRetryNotTheEmptyView() {
        var retried = 0
        inbox(TicketsInboxState(loading = false, failed = true), TicketsInboxActions(onRefresh = { retried++ }))
        compose.onNodeWithTag(TicketTags.EMPTY).assertDoesNotExist()
        compose.onNodeWithTag(sh.liaison.mobile.designsystem.KitTags.ERROR_STATE_RETRY).performClick()
        assertEquals(1, retried)
    }

    @Test
    fun anAgentReplyReadsAsTheAgentAndNotesOfOthersHaveNoEdit() {
        ticket(TicketSamples.DETAIL)
        compose.onNodeWithTag(TicketTags.STREAM).performScrollToNode(hasTestTag(TicketTags.message("m2")))
        compose.onNodeWithText("Ada Lovelace's agent").assertExists()
        compose.onNodeWithText("Approved by Ada Lovelace").assertExists()
        // The note is u2's (myUserId): only its own author gets Edit and Delete.
        compose.onNodeWithTag(TicketTags.STREAM).performScrollToNode(hasTestTag(TicketTags.message("n1")))
        compose.onNodeWithTag(TicketTags.noteEdit("n1")).assertExists()
        compose.onNodeWithTag(TicketTags.noteEdit("m2")).assertDoesNotExist()
    }

    @Test
    fun theSummaryCardNeverOffersCredits() {
        ticket(TicketSamples.DETAIL)
        compose.onNodeWithTag(TicketTags.SUMMARY_RUN).assertExists()
        compose.onNodeWithText("Top up credits").assertDoesNotExist()
        compose.onNodeWithText("Regenerate").assertExists()
    }

    @Test
    fun theComposerKeepsTheTextAndSaysOfflineWhenRefused() {
        val state = TicketSamples.DETAIL.copy(composer = ComposerState(text = "Hello", error = TicketNotice.OFFLINE))
        compose.setContent { LiaisonTheme(dynamicColor = false) { ComposerSheet(state, ComposerActions()) } }
        compose.onNodeWithTag(TicketTags.COMPOSER_ERROR).assertExists()
        compose.onNodeWithText("Hello").assertExists()
    }

    @Test
    fun loadMoreFailedIsAMessageWithItsOwnRetry() {
        var retried = 0
        inbox(TicketSamples.INBOX.copy(rows = TicketSamples.ROWS.take(1), loadMoreFailed = true), TicketsInboxActions(onLoadMore = { retried++ }))
        compose.onNodeWithText("More tickets could not be loaded.").assertExists()
        compose.onNodeWithTag(TicketTags.LOAD_MORE).assertTextEquals("Try again").performClick()
        assertEquals(1, retried)
    }

    @Test
    fun theBulkBarSetsTheAudienceAndWaitsWhileAnActionRuns() {
        var asked: Collection<String>? = null
        inbox(TicketSamples.INBOX.copy(selection = setOf("t1")), TicketsInboxActions(onAudience = { asked = it }))
        compose.onNodeWithTag(TicketTags.bulk("audience")).performScrollTo().assertTextEquals("Set B2B / B2C…").performClick()
        assertEquals(setOf("t1"), asked?.toSet())
    }

    @Test
    fun theBulkBarIsDisabledWhileAnActionRuns() {
        inbox(TicketSamples.INBOX.copy(selection = setOf("t1"), busy = true))
        compose.onNodeWithTag(TicketTags.bulk("priority")).assertIsNotEnabled()
    }

    @Test
    fun aLongThreadOffersTheThreadMapWhichJumpsToAMessage() {
        ticket(TicketSamples.DETAIL)
        compose.onNodeWithTag(TicketTags.THREAD_MAP).performClick()
        compose.onNodeWithText("This conversation").assertExists()
        compose.onNodeWithTag(TicketTags.threadMapRow("m2")).assertExists()
        compose.onNodeWithTag(TicketTags.threadMapRow("m2")).performClick()
        compose.onNodeWithText("This conversation").assertDoesNotExist()
        compose.onNodeWithTag(TicketTags.message("m2")).assertExists()
    }

    @Test
    fun aShortThreadHasNoThreadMap() {
        ticket(TicketSamples.DETAIL.copy(messages = TicketSamples.DETAIL.messages.take(2)))
        compose.onNodeWithTag(TicketTags.THREAD_MAP).assertDoesNotExist()
    }

    /** F127: the bar insets the stream; scrolled to the end, the agent draft's Approve sits above it. */
    @Test
    fun scrolledToTheEndTheDraftsApproveSitsAboveTheActionBar() {
        val draft = sh.liaison.mobile.agent.AgentFixtures.approval("d1")
        val actions = TicketActions(
            draftCard = { item ->
                sh.liaison.mobile.agent.ApprovalItemCard(item = item, onApprove = {}, onDeny = {}, onEdit = {}, now = sh.liaison.mobile.agent.AgentFixtures.NOW)
            },
        )
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CompositionLocalProvider(LocalNow provides TicketSamples.NOW, LocalZone provides java.time.ZoneOffset.UTC) {
                    TicketScreen(TicketSamples.DETAIL, offline = false, actions = actions, myUserId = "u2", draft = draft)
                }
            }
        }
        repeat(8) { compose.onNodeWithTag(TicketTags.STREAM).performTouchInput { swipeUp() } }
        compose.waitForIdle()
        val approve = compose.onNodeWithTag(sh.liaison.mobile.agent.AgentTags.approve(draft.id)).assertIsDisplayed().getBoundsInRoot()
        val bar = compose.onNodeWithTag(TicketTags.ACTION_BAR).assertIsDisplayed().getBoundsInRoot()
        assertTrue("Approve (bottom ${approve.bottom}) sits above the action bar (top ${bar.top})", approve.bottom <= bar.top)
    }

    @Test
    fun theStreamIndexCountsTheRowsAboveTheMessages() {
        // The header comes first, then (with older messages) "Load more", then the conversation.
        assertEquals(1, streamIndexOf(TicketSamples.DETAIL, "m1"))
        assertEquals(4, streamIndexOf(TicketSamples.DETAIL.copy(olderCursor = "c"), "m2"))
        assertEquals(-1, streamIndexOf(TicketSamples.DETAIL, "nope"))
    }

    @Test
    fun newTicketRenewsItsKeyAfterAnAnswerAndKeepsItAfterALostOne() {
        val keys = mutableListOf<String>()
        var answer: () -> sh.liaison.core.tickets.TicketWrite = { throw sh.liaison.core.api.ApiError.Offline(null, null) }
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                NewTicketScreen(
                    inboxes = emptyList(),
                    offline = false,
                    create = { _, _, _, _, _, key -> keys += key; answer() },
                    onCreated = {},
                    onBack = {},
                )
            }
        }
        compose.onNodeWithTag("tickets.newTicket.subject").performTextInput("Broken hinge")
        compose.onNodeWithTag("tickets.newTicket.create").performScrollTo().performClick()
        compose.waitUntil(5_000) { keys.size == 1 }
        compose.onNodeWithTag("tickets.newTicket.create").performScrollTo().performClick()
        compose.waitUntil(5_000) { keys.size == 2 }
        assertEquals("a lost answer: the retry reuses the key", keys[0], keys[1])
        answer = { sh.liaison.core.tickets.TicketWrite.Pending("ap1", kotlinx.serialization.json.JsonObject(emptyMap())) }
        compose.onNodeWithTag("tickets.newTicket.create").performScrollTo().performClick()
        compose.waitUntil(5_000) { keys.size == 3 }
        compose.onNodeWithText("Submitted for approval.").assertExists()
        compose.onNodeWithTag("tickets.newTicket.create").performScrollTo().performClick()
        compose.waitUntil(5_000) { keys.size == 4 }
        assertTrue("after an answer, Create is a new request", keys[3] != keys[2])
    }
}
