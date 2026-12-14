// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionLabel
import sh.liaison.core.approvals.DecisionPhase
import sh.liaison.core.approvals.DecisionToastItem
import sh.liaison.core.approvals.DecisionVerb
import sh.liaison.core.realtime.AgentStreamPhase
import sh.liaison.core.realtime.AgentStreamReducer
import sh.liaison.core.realtime.Clock
import sh.liaison.core.realtime.StreamStateSource
import sh.liaison.core.realtime.ToolCallState
import sh.liaison.core.realtime.ToolCallStatus
import sh.liaison.mobile.designsystem.LiaisonTheme

/**
 * Agent turns streamed from the core reducer and drawn natively (replay, resume, several
 * agents), the approval card's decide row and deny sheet, and the decision toast's window.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AgentUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    @After
    fun tearDown() = scope.cancel()

    private fun j(v: Any?): JsonElement = when (v) {
        null -> JsonNull
        is String -> JsonPrimitive(v)
        is Number -> JsonPrimitive(v)
        is Boolean -> JsonPrimitive(v)
        is Map<*, *> -> JsonObject(v.entries.associate { (k, x) -> k as String to j(x) })
        is List<*> -> JsonArray(v.map { j(it) })
        else -> error("$v")
    }

    private fun frame(agent: String, turn: String, seq: Int, vararg extra: Pair<String, Any?>): JsonObject =
        j(mapOf("threadId" to "t1", "agentId" to agent, "turnId" to turn, "seq" to seq) + extra) as JsonObject

    private fun reducer(source: StreamStateSource? = null) = AgentStreamReducer(source, scope, Clock { System.currentTimeMillis() })

    private fun showTurns(r: AgentStreamReducer) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                val streams by r.streams.collectAsState()
                Column {
                    for (live in streams.let { r.liveStreams("t1") }) {
                        LiveTurn("t1", live, if (live.agentId == "ag1") "Ada's agent" else "Support")
                    }
                }
            }
        }
    }

    @Test
    fun aRecordedTurnReplaysIntoThinkingToolAndTextThenEnds() {
        val r = reducer()
        showTurns(r)
        compose.runOnIdle {
            r.handle("start", frame("ag1", "tu1", 1))
            r.handle("reasoning", frame("ag1", "tu1", 2, "delta" to "Looking at the order first."))
        }
        compose.onNodeWithText("Thinking").assertIsDisplayed()
        compose.onNodeWithText("Ada's agent").assertIsDisplayed()
        // F125: the live thinking block is the turn's one spinner (no working line beside it).
        compose.onAllNodesWithTag(AgentTags.STAGE_SPINNER, useUnmergedTree = true).assertCountEquals(1)
        compose.onAllNodesWithTag(AgentTags.TURN_WORKING).assertCountEquals(0)
        compose.runOnIdle {
            r.handle("tool_call", frame("ag1", "tu1", 3, "toolCallId" to "c1", "toolName" to "shopify__orders_get", "args" to mapOf("id" to "1042")))
            r.handle("delta", frame("ag1", "tu1", 4, "delta" to "The order **1042** "))
            r.handle("tool_result", frame("ag1", "tu1", 5, "toolCallId" to "c1", "result" to mapOf("status" to "shipped")))
            r.handle("delta", frame("ag1", "tu1", 6, "delta" to "shipped on Monday."))
        }
        compose.onNodeWithText("Thought").assertIsDisplayed()
        compose.onNodeWithText("Orders get").assertIsDisplayed()
        compose.onNodeWithText("The order 1042 shipped on Monday.").assertIsDisplayed()
        compose.runOnIdle { r.handle("done", frame("ag1", "tu1", 7)) }
        compose.onAllNodesWithText("Generating...").assertCountEquals(0)
        assertEquals(AgentStreamPhase.COMPLETE, r.agentStream("t1", "ag1").state)
    }

    @Test
    fun aCreditCapSaysTheAdminManagesItOnTheWebWithNothingToBuy() {
        // S14: the server's words for a native session's cap, drawn as they come: plain
        // text, no plan, no price, no link, no "upgrade" (the app has no purchase surface).
        val capLine = "Out of agent usage. Your workspace admin can manage this on the web."
        val r = reducer()
        showTurns(r)
        compose.runOnIdle {
            r.handle("start", frame("ag1", "tu1", 1))
            r.handle("error", frame("ag1", "tu1", 2, "message" to capLine, "code" to "credits_exhausted"))
        }
        compose.onNodeWithTag(AgentTags.TURN_ERROR).assertIsDisplayed()
        compose.onNodeWithText(capLine).assertIsDisplayed()
        for (word in listOf("Upgrade", "Pro", "Buy", "Purchase", "Top up", "Billing", "http", "€", "$")) {
            compose.onAllNodesWithText(word, substring = true, ignoreCase = true).assertCountEquals(0)
        }
        assertEquals(AgentStreamPhase.ERROR, r.agentStream("t1", "ag1").state)
    }

    @Test
    fun twoAgentsStreamIntoTheirOwnBlocksAtTheSameTime() {
        val r = reducer()
        showTurns(r)
        compose.runOnIdle {
            r.handle("start", frame("ag1", "tu1", 1))
            r.handle("start", frame("ag2", "tu2", 1))
            r.handle("delta", frame("ag1", "tu1", 2, "delta" to "Refund drafted."))
            r.handle("delta", frame("ag2", "tu2", 2, "delta" to "Ticket tagged."))
        }
        compose.onNodeWithText("Refund drafted.").assertIsDisplayed()
        compose.onNodeWithText("Ticket tagged.").assertIsDisplayed()
        compose.onNodeWithText("Support").assertIsDisplayed()
        assertEquals("Refund drafted.", r.agentStream("t1", "ag1").content)
        assertEquals("Ticket tagged.", r.agentStream("t1", "ag2").content)
    }

    @Test
    fun theDecideRowReadsApproveEditRejectAndRejectAsksForAnOptionalReason() {
        val item = AgentFixtures.approval("ap1")
        var denied: String? = "unset"
        var approved = false
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ApprovalItemCard(item, onApprove = { approved = true }, onDeny = { denied = it }, onEdit = {}, now = AgentFixtures.NOW)
            }
        }
        val left = listOf(AgentTags.approve("ap1"), AgentTags.edit("ap1"), AgentTags.deny("ap1"))
            .map { compose.onNodeWithTag(it).fetchSemanticsNode().boundsInRoot.left }
        assertEquals("Approve, Edit, Reject", left.sorted(), left)
        compose.onNodeWithText("Requested by Claire's agent", substring = true).assertIsDisplayed()
        compose.onNodeWithTag(AgentTags.deny("ap1")).performClick()
        compose.onNodeWithText("Why are you rejecting this?").assertIsDisplayed()
        compose.onNodeWithTag(AgentTags.DENY_REASON).performTextInput("Wrong customer")
        compose.onNodeWithTag(AgentTags.DENY_SUBMIT).performClick()
        compose.runOnIdle { assertEquals("Wrong customer", denied) }
        compose.onNodeWithTag(AgentTags.approve("ap1")).performClick()
        compose.runOnIdle { assertTrue(approved) }
    }

    @Test
    fun aRequestChangedSinceItWasSeenSaysSoUntilThePersonReadsIt() {
        val item = AgentFixtures.approval("ap1")
        var read = false
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ApprovalItemCard(item, onApprove = {}, onDeny = {}, changedSinceSeen = !read, onReadNewVersion = { read = true }, now = AgentFixtures.NOW)
            }
        }
        compose.onNodeWithTag(AgentTags.readNew("ap1")).performClick()
        compose.runOnIdle { assertTrue(read) }
    }

    @Test
    fun aPersonTheServerDoesNotLetDecideGetsNoDecideRow() {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ApprovalItemCard(AgentFixtures.approval("ap1"), onApprove = {}, onDeny = {}, onEdit = {}, decidable = false, now = AgentFixtures.NOW)
            }
        }
        compose.onAllNodesWithText("Approve").assertCountEquals(0)
        compose.onAllNodesWithText("Reject").assertCountEquals(0)
    }

    @Test
    fun theToastCountsDownTheWindowAndOffersUndoUntilItIsSent() {
        var now = 1_000_000L
        val items = mutableListOf(
            DecisionToastItem("approval:ap1", DecisionKind.APPROVAL, "ap1", DecisionVerb.APPROVE, DecisionLabel("Reply to Ada"), DecisionPhase.QUEUED, now, 8_000),
        )
        var undone = 0
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                DecisionToastsView(items.toList(), onUndo = { undone++ }, onUndoAll = {}, clock = { now })
            }
        }
        compose.onNodeWithText("Approving in 8s").assertIsDisplayed()
        now += 3_200
        compose.mainClock.advanceTimeBy(400)
        compose.onNodeWithText("Approving in 5s").assertIsDisplayed()
        compose.onNodeWithTag(AgentTags.toastUndo("approval:ap1")).performClick()
        compose.runOnIdle { assertEquals(1, undone) }
    }

    @Test
    fun severalDecisionsGroupWithUndoAllAndHide() {
        val t = 1_000_000L
        val items = listOf(
            DecisionToastItem("approval:a", DecisionKind.APPROVAL, "a", DecisionVerb.APPROVE, DecisionLabel("Reply to Ada"), DecisionPhase.QUEUED, t, 8_000),
            DecisionToastItem("scope-request:s", DecisionKind.SCOPE_REQUEST, "s", DecisionVerb.DENY, DecisionLabel("Shopify"), DecisionPhase.SENDING, t, 8_000),
        )
        var undoAll = 0
        compose.setContent {
            LiaisonTheme(dynamicColor = false) { DecisionToastsView(items, onUndo = {}, onUndoAll = { undoAll++ }, clock = { t }) }
        }
        compose.onNodeWithText("2 decisions").assertIsDisplayed()
        compose.onNodeWithText("Denying…").assertIsDisplayed()
        compose.onNodeWithTag(AgentTags.TOAST_UNDO_ALL).performClick()
        compose.runOnIdle { assertEquals(1, undoAll) }
        compose.onNodeWithTag(AgentTags.TOAST_TOGGLE).performClick()
        compose.onAllNodesWithText("Reply to Ada").assertCountEquals(0)
    }

    @Test
    fun toolCallsRaiseTheRightCard() {
        fun tc(name: String, result: Map<String, Any?>, status: ToolCallStatus = ToolCallStatus.COMPLETED) =
            ToolCallState("c", name, result = j(result), status = status)
        assertEquals(ToolCardRef.Approval("ap1"), ToolCardRef.of(tc("mail__reply", mapOf("blocked" to true, "approvalRequestId" to "ap1"))))
        assertEquals(ToolCardRef.ScopeRequest("sr1"), ToolCardRef.of(tc("kernel__request_scope", mapOf("requestId" to "sr1"))))
        assertEquals(ToolCardRef.SecretRequest("x"), ToolCardRef.of(tc("kernel:request_secret", mapOf("requestId" to "x"))))
        assertEquals(null, ToolCardRef.of(tc("kernel__request_secret", mapOf("requestId" to "x", "card" to "already_posted"))))
        assertEquals(ToolCardRef.BugDraft("d1"), ToolCardRef.of(tc("kernel__report_bug", mapOf("awaitingConfirmation" to true, "draftId" to "d1"))))
        assertEquals(null, ToolCardRef.of(tc("kernel__request_scope", mapOf("requestId" to "sr1"), ToolCallStatus.ERROR)))
        assertEquals(null, ToolCardRef.of(tc("kernel__run_on_my_computer", mapOf("blocked" to true, "approvalRequestId" to "ap9"))))
    }

    @Test
    fun markdownLinksOpenOnlyHttpsAddresses() {
        val safe = Md.inline("See [the doc](https://liaison.example.com/d) and [this](javascript:void)", androidx.compose.ui.graphics.Color.Gray, androidx.compose.ui.graphics.Color.Blue)
        assertEquals("See the doc and this", safe.text)
        assertEquals(1, safe.getLinkAnnotations(0, safe.length).size)
        assertEquals(listOf(MdBlock.Heading(2, "Plan"), MdBlock.Bullet("•", "one"), MdBlock.Code("x = 1")), Md.blocks("## Plan\n- one\n```\nx = 1\n```"))
    }

    @Test
    fun aLandedAgentReplyInAConversationKeepsItsTurnAndAPlainOneStaysText() {
        val fx = sh.liaison.mobile.threads.Fx
        val withTurn = fx.messageJson("m1", "Order 1042 shipped on Monday.", author = "u1", authorName = "Ada's agent", authorType = "agent")
            .replaceFirst("{", """{"metadata":{"toolCalls":[{"toolCallId":"c1","toolName":"shopify__orders_get","status":"completed","summary":"Read order 1042"}]},""")
        val plain = fx.messageJson("m2", "Hello there", author = "u1", authorName = "Ada's agent", authorType = "agent", at = "2026-11-28T09:05:00Z")
        val state = sh.liaison.mobile.threads.ConversationState(
            messages = listOf(fx.message(withTurn), fx.message(plain)).map { sh.liaison.mobile.threads.ChatMessage(it) },
            loading = false,
        )
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                sh.liaison.mobile.threads.ConversationScreen(
                    state, "u1", false, androidx.compose.ui.text.input.TextFieldValue(""), {},
                    sh.liaison.mobile.threads.ConversationActions(onBack = {}, onSend = { true }),
                    threadId = "t1",
                    zone = java.time.ZoneOffset.UTC,
                )
            }
        }
        compose.onNodeWithTag(AgentTags.turn("reply.m1"), useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Read order 1042", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Order 1042 shipped on Monday.", useUnmergedTree = true).assertExists()
        compose.onAllNodes(androidx.compose.ui.test.hasTestTag(AgentTags.turn("reply.m2")), useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithText("Hello there", substring = true, useUnmergedTree = true).assertExists()
    }
}
