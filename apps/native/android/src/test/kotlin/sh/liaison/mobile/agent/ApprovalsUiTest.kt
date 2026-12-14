// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import android.app.Activity
import android.view.WindowManager
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.graphics.Color
import io.ktor.http.HttpStatusCode
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionLabel
import sh.liaison.core.approvals.DecisionPhase
import sh.liaison.core.approvals.DecisionToastItem
import sh.liaison.core.approvals.DecisionVerb
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json

/**
 * The review fixes on the approvals and agent cards, drawn: the failed first load, a sequence's
 * steps and its Approve waiting for them, requester names in the reader's language, the bug
 * report's Send only where everything sent is shown, the toast's single announcement, the
 * secure window held by several secret cards, and Markdown on long answers.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h2000dp-xhdpi")
class ApprovalsUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val worlds = mutableListOf<DeskWorld>()

    @After
    fun tearDown() = worlds.forEach { it.close() }

    private fun world(): DeskWorld = DeskWorld().also { worlds += it }

    private fun show(w: DeskWorld) {
        compose.setContent { LiaisonTheme(dynamicColor = false) { ApprovalsBody(w.desk, "Acme", onEdit = {}, now = AgentFixtures.NOW) } }
    }

    @Test
    fun aFailedFirstLoadSaysSoWithRetryAndNeverNothingWaiting() {
        val w = world()
        w.server.fail("/api/approvals", HttpStatusCode.ServiceUnavailable, "unavailable")
        show(w)
        w.onDesk { w.desk.approvals.refresh() }
        eventually(message = "load failed") { w.desk.approvals.state.value.failed }
        compose.onNodeWithTag(AgentTags.APPROVALS_FAILED).assertIsDisplayed()
        compose.onAllNodesWithTag(AgentTags.APPROVALS_EMPTY).assertCountEquals(0)
        compose.onAllNodesWithText("Nothing waiting on you.").assertCountEquals(0)

        // Retry loads it.
        w.server.ok("/api/approvals", """{"data":[${AgentFixtures.approvalJson("ap1")}]}""")
        w.server.ok("/api/scope-requests", """{"data":[]}""")
        compose.onNodeWithTag(AgentTags.APPROVALS_RETRY).performClick()
        eventually(message = "loaded") { w.desk.approvals.state.value.approvals != null }
        compose.waitForIdle()
        compose.onNodeWithTag(AgentTags.approval("ap1")).assertIsDisplayed()
        compose.onAllNodesWithTag(AgentTags.APPROVALS_FAILED).assertCountEquals(0)
    }

    @Test
    fun aLaterFailedRefreshKeepsTheListWithAQuietStaleLine() {
        val w = world()
        w.server.ok("/api/approvals", """{"data":[${AgentFixtures.approvalJson("ap1")}]}""")
        w.server.ok("/api/scope-requests", """{"data":[]}""")
        show(w)
        w.onDesk { w.desk.approvals.refresh() }
        eventually(message = "loaded") { w.desk.approvals.state.value.approvals != null }
        w.server.fail("/api/approvals", HttpStatusCode.ServiceUnavailable, "unavailable")
        w.onDesk { w.desk.approvals.refresh() }
        eventually(message = "refresh failed") { w.desk.approvals.state.value.failed }
        compose.waitForIdle()
        compose.onNodeWithTag(AgentTags.APPROVALS_STALE).assertIsDisplayed()
        compose.onNodeWithTag(AgentTags.approval("ap1")).assertIsDisplayed()
    }

    @Test
    fun aSequenceShowsItsDeferredStepsAndApprovesOnlyOnceTheyAreLoaded() {
        val w = world()
        val head = AgentFixtures.approvalJson("s1", hash = "hs1", bundle = "b1", position = 0)
        val step2 = AgentFixtures.approvalJson("s2", hash = "hs2", bundle = "b1", position = 1, status = "deferred", title = "Close ticket-1042")
        w.server.routes["/api/approvals"] = { req ->
            if (req.url.parameters["bundleId"] == "b1") json("""{"data":[$head,$step2]}""") else json("""{"data":[$head]}""")
        }
        w.server.ok("/api/scope-requests", """{"data":[]}""")
        show(w)
        w.onDesk { w.desk.approvals.refresh() }
        eventually(message = "steps loaded") { w.desk.approvals.state.value.bundles.containsKey("b1") }
        compose.waitForIdle()
        compose.onNodeWithTag(AgentTags.step("s2")).assertIsDisplayed()
        compose.onNodeWithText("Approve sequence").assertExists()
        compose.onNodeWithTag(AgentTags.approve("s1")).assertIsEnabled()
        // The card noted every step it drew as seen.
        eventually(message = "steps seen") { w.desk.seen.seen.value["s2"] == "hs2" }
    }

    @Test
    fun aSequenceWhoseStepsDidNotLoadCannotBeApproved() {
        val item = AgentFixtures.approval("s1")
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ApprovalItemCard(item, onApprove = {}, onDeny = {}, canApprove = false, now = AgentFixtures.NOW)
            }
        }
        compose.onNodeWithTag(AgentTags.approve("s1")).assertIsNotEnabled()
    }

    @Test
    @Config(qualifiers = "fr")
    fun anAgentRequesterReadsInTheReadersLanguage() {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ApprovalItemCard(AgentFixtures.approval("ap1"), onApprove = {}, onDeny = {}, now = AgentFixtures.NOW)
            }
        }
        compose.onNodeWithText("Demandé par Agent de Claire", substring = true).assertIsDisplayed()
    }

    @Test
    fun aReportTheCardCannotShowWholeIsSentOnlyFromTheFullReport() {
        var sent = 0
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                BugDraftCardView("d1", DraftPhase.Ready(AgentFixtures.longDraft("d1")), send = {
                    sent++
                    null
                }, discard = { null })
            }
        }
        compose.onAllNodesWithTag(AgentTags.draftSend("d1")).assertCountEquals(0)
        // The card's preview leaves out the first log lines.
        compose.onAllNodesWithText("private-detail-1)", substring = true).assertCountEquals(0)
        compose.onNodeWithTag(AgentTags.draftOpen("d1")).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        compose.onNodeWithTag(AgentTags.DRAFT_SHEET).assertExists()
        // Every log line Send posts is in the sheet, above its Send.
        compose.onNodeWithText("private-detail-1)", substring = true).assertExists()
        compose.onNodeWithTag(AgentTags.DRAFT_SHEET_SEND).performSemanticsAction(SemanticsActions.OnClick)
        compose.runOnIdle { assertEquals(1, sent) }
    }

    @Test
    fun aReportTheCardShowsWholeIsSentFromTheCard() {
        var sent = 0
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                BugDraftCardView("d1", DraftPhase.Ready(AgentFixtures.draft("d1")), send = {
                    sent++
                    null
                }, discard = { null })
            }
        }
        assertFalse(previewHides(AgentFixtures.draft("d1")))
        compose.onNodeWithTag(AgentTags.draftSend("d1")).performSemanticsAction(SemanticsActions.OnClick)
        compose.runOnIdle { assertEquals(1, sent) }
    }

    @Test
    fun theToastAnnouncesEachPhaseOnceNotEveryCountdownSecond() {
        var now = 1_000_000L
        val item = DecisionToastItem("approval:ap1", DecisionKind.APPROVAL, "ap1", DecisionVerb.APPROVE, DecisionLabel("Reply to Ada"), DecisionPhase.QUEUED, now, 8_000)
        compose.setContent { LiaisonTheme(dynamicColor = false) { DecisionToastsView(listOf(item), onUndo = {}, onUndoAll = {}, clock = { now }) } }
        fun announced() = compose.onNodeWithTag(AgentTags.toastAnnounce("approval:ap1")).fetchSemanticsNode().config[SemanticsProperties.ContentDescription]
        val first = announced()
        now += 3_000
        compose.mainClock.advanceTimeBy(400)
        compose.onNodeWithText("Approving in 5s").assertExists()
        assertEquals("the live region did not change with the countdown", first, announced())
        val countdown = compose.onNodeWithText("Approving in 5s").fetchSemanticsNode().config
        assertTrue("the countdown is hidden from TalkBack", countdown.contains(SemanticsProperties.HideFromAccessibility))
    }

    @Test
    fun theToastIsAnUndoBarWhoseLongTitleStaysOneLineAndReachesTalkBackInFull() {
        val long = "Reply publicly to @tourbusaudio about the travel case, the tripod mount and the dealer price list for next season"
        val item = DecisionToastItem("approval:ap1", DecisionKind.APPROVAL, "ap1", DecisionVerb.DENY, DecisionLabel(long, steps = listOf("Draft", "Post")), DecisionPhase.QUEUED, 1_000_000L, 8_000)
        compose.setContent { LiaisonTheme(dynamicColor = false) { DecisionToastsView(listOf(item), onUndo = {}, onUndoAll = {}, clock = { 1_000_000L }) } }
        val title = compose.onNodeWithTag(AgentTags.toastAnnounce("approval:ap1")).fetchSemanticsNode()
        val layout = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        title.config[SemanticsActions.GetTextLayoutResult].action?.invoke(layout)
        assertEquals("the title is one line on screen", 1, layout.single().lineCount)
        val spoken = title.config[SemanticsProperties.ContentDescription].joinToString()
        assertTrue("TalkBack hears the whole title: $spoken", spoken.contains(long))
        assertTrue("and the steps: $spoken", spoken.contains("Draft") && spoken.contains("Post"))
    }

    @Test
    fun theToastCountsDownOnTheMonotonicClockWhateverTheWallClockDoes() {
        var mono = 50_000L
        val item = DecisionToastItem("approval:ap1", DecisionKind.APPROVAL, "ap1", DecisionVerb.APPROVE, DecisionLabel("Reply"), DecisionPhase.QUEUED, 1_000_000L, 8_000, monotonicAt = 50_000L)
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                // The wall clock jumped an hour back.
                DecisionToastsView(listOf(item), onUndo = {}, onUndoAll = {}, clock = { 1_000_000L - 3_600_000L }, monotonic = { mono })
            }
        }
        compose.onNodeWithText("Approving in 8s").assertExists()
        mono += 2_000
        compose.mainClock.advanceTimeBy(400)
        compose.onNodeWithText("Approving in 6s").assertExists()
    }

    @Test
    fun anEditOfAChangedRequestSaysSoAndReloadShowsTheCurrentVersion() {
        var item by androidx.compose.runtime.mutableStateOf(AgentFixtures.approval("ap1"))
        var saves = 0
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                EditPayloadScreen(
                    item,
                    onSave = {
                        saves += 1
                        EditFailure(Say.Res(sh.liaison.mobile.R.string.native_agent_editChanged), changed = true)
                    },
                    onReload = {
                        item = AgentFixtures.approval("ap1", hash = "h-new", body = "Someone else's words.")
                        true
                    },
                    onClose = {},
                )
            }
        }
        compose.onNodeWithTag(AgentTags.editField("body")).performTextReplacement("My words.")
        compose.onNodeWithTag(AgentTags.EDIT_SAVE).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(AgentTags.EDIT_RELOAD).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("This request changed since you opened it. Nothing was saved. Reload it to see the current version, then edit again.").assertExists()
        compose.onNodeWithTag(AgentTags.EDIT_RELOAD).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(AgentTags.EDIT_RELOAD).fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("Someone else's words.").assertExists()
        assertEquals(1, saves)
    }

    @Test
    fun twoSecretCardsKeepTheWindowSecureUntilTheLastOneLeaves() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val secure = { activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0 }
        SecureWindowHolds.acquire(activity)
        SecureWindowHolds.acquire(activity)
        assertTrue(secure())
        SecureWindowHolds.release(activity)
        assertTrue("the second card still shows its fields", secure())
        SecureWindowHolds.release(activity)
        assertFalse(secure())
    }

    @Test(timeout = 5_000)
    fun aLongAnswerIsReadInOnePass() {
        val long = buildString { repeat(40_000) { append("plain words and *some* `code` here ") } }
        val spans = Md.inline(long, Color.Gray, Color.Blue)
        assertEquals(long.replace("*", "").replace("`", "").length, spans.length)
    }

    @Test
    fun aGrowingAnswerReparsesOnlyItsOpenTail() {
        val answer = "# Week\n\nFirst paragraph with **bold**.\n\n- one\n- two\n\n```\ncode\n\nmore code\n```\n\nLast *line* [docs](https://liaison.sh)."
        val md = IncrementalMarkdown()
        for (end in 1..answer.length) {
            val text = answer.substring(0, end)
            assertEquals("at $end", Md.blocks(text), md.update(text))
        }
        assertTrue("only the open tail was parsed", md.lastParsed < answer.length / 2)
    }
}
