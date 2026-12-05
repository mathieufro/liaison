// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionLabel
import sh.liaison.core.approvals.DecisionPhase
import sh.liaison.core.approvals.DecisionToastItem
import sh.liaison.core.approvals.DecisionVerb
import sh.liaison.core.realtime.AgentStreamPhase
import sh.liaison.core.realtime.AgentStreamState
import sh.liaison.core.realtime.TimelineEntry
import sh.liaison.core.realtime.ToolCallState
import sh.liaison.core.realtime.ToolCallStatus
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics

/**
 * Every new agent and approval surface in light/dark at font scale 1.0 and 2.0, with the
 * kit's semantics contract (tags, TalkBack names, no clipped text). Goldens:
 * src/test/screenshots/agent_*. Sample data here is test data, not app copy.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h900dp-xhdpi")
class AgentScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }

        private const val NOW = AgentFixtures.NOW
    }

    @get:Rule
    val compose = createComposeRule()

    private val worlds = mutableListOf<DeskWorld>()

    @Before
    fun setUp() = variant.apply()

    @After
    fun tearDown() = worlds.forEach { it.close() }

    /**
     * Renders [content] and captures it once every tag in [waitFor] is on screen: a shot whose
     * cards each load on their own waits for all of them (under load they answer in any order).
     */
    private fun shot(name: String, mainTag: String, scroll: Boolean = true, waitFor: List<String> = listOf(mainTag), content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    if (scroll) {
                        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) { content() }
                    } else {
                        Box(Modifier.fillMaxSize()) { content() }
                    }
                }
            }
        }
        compose.waitUntil(5_000) { waitFor.all { tag -> compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isNotEmpty() } }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/agent_${name}_${variant.id}.png")
    }

    private fun world(windowMs: Long = 8_000): DeskWorld = DeskWorld(windowMs = windowMs).also { worlds += it }

    @Test
    fun approvalCard() = shot("approvalCard", AgentTags.approval("ap1")) {
        ApprovalItemCard(AgentFixtures.approval("ap1", expiresInMin = 25), onApprove = {}, onDeny = {}, onEdit = {}, now = NOW)
        ApprovalItemCard(
            AgentFixtures.approval("ap2"),
            onApprove = {},
            onDeny = {},
            changedSinceSeen = true,
            failure = Say.Res(R.string.kernel_approvalsUi_err_decidedElsewhere),
            now = NOW,
        )
    }

    @Test
    fun approvals() {
        val w = world()
        w.server.ok("/api/approvals", """{"data":[${AgentFixtures.approvalJson("ap1")},${AgentFixtures.approvalJson("ap2", title = "Create the shipment for order 1042", expiresInMin = 40)}]}""")
        w.server.ok("/api/scope-requests", """{"data":[${AgentFixtures.accessJson("sr1")}]}""")
        w.onDesk { w.desk.approvals.refresh() }
        shot("approvals", AgentTags.approval("ap2"), scroll = false) {
            ApprovalsBody(w.desk, "liaison.example.com", onEdit = {}, now = NOW)
        }
    }

    @Test
    fun approvalsEmpty() {
        val w = world()
        w.server.ok("/api/approvals", """{"data":[]}""")
        w.server.ok("/api/scope-requests", """{"data":[]}""")
        w.onDesk { w.desk.approvals.refresh() }
        shot("approvalsEmpty", AgentTags.APPROVALS_EMPTY, scroll = false) {
            ApprovalsBody(w.desk, "liaison.example.com", onEdit = {}, now = NOW)
        }
    }

    @Test
    fun editPayload() = shot("editPayload", AgentTags.EDIT_SCREEN, scroll = false) {
        EditPayloadScreen(AgentFixtures.approval("ap1"), onSave = { null }, onReload = { true }, onClose = {})
    }

    @Test
    fun accessRequest() = shot("accessRequest", AgentTags.access("sr1")) {
        AccessRequestCard(AgentFixtures.access("sr1"), onGrant = {}, onDeny = {}, now = NOW)
    }

    @Test
    fun decisionToast() = shot("decisionToast", AgentTags.TOASTS) {
        DecisionToastsView(
            listOf(DecisionToastItem("approval:ap1", DecisionKind.APPROVAL, "ap1", DecisionVerb.APPROVE, DecisionLabel("Reply to Ada Martin on ticket-1042"), DecisionPhase.QUEUED, NOW - 3_000, 8_000)),
            onUndo = {},
            onUndoAll = {},
            clock = { NOW },
        )
    }

    @Test
    fun decisionToastsGrouped() = shot("decisionToastsGrouped", AgentTags.TOASTS) {
        DecisionToastsView(
            listOf(
                DecisionToastItem("approval:ap1", DecisionKind.APPROVAL, "ap1", DecisionVerb.APPROVE, DecisionLabel("Reply to Ada Martin", steps = listOf("Create the invoice", "Send it to Ada")), DecisionPhase.QUEUED, NOW - 2_000, 8_000),
                DecisionToastItem("approval:ap2", DecisionKind.APPROVAL, "ap2", DecisionVerb.DENY, DecisionLabel("Refund order 1042"), DecisionPhase.SENDING, NOW - 9_000, 8_000),
                DecisionToastItem("scope-request:sr1", DecisionKind.SCOPE_REQUEST, "sr1", DecisionVerb.APPROVE, DecisionLabel("Shopify"), DecisionPhase.DONE, NOW - 10_000, 8_000),
            ),
            onUndo = {},
            onUndoAll = {},
            clock = { NOW },
        )
    }

    private val tools = listOf(
        ToolCallState("c1", "shopify__orders_get", args = JsonObject(mapOf("id" to JsonPrimitive("1042"))), status = ToolCallStatus.COMPLETED, summary = "Read order 1042"),
        ToolCallState("c2", "shopify__customers_get", status = ToolCallStatus.COMPLETED),
        ToolCallState("c3", "tickets__reply", status = ToolCallStatus.RUNNING, readOnly = false),
    )

    @Test
    fun agentTurnStreaming() = shot("agentTurnStreaming", AgentTags.turn("t1")) {
        AgentTurnBlock(
            AgentStreamState(
                state = AgentStreamPhase.STREAMING,
                reasoning = "The customer wants a replacement before Friday.",
                toolCalls = tools,
                timeline = listOf(
                    TimelineEntry.Reasoning("The customer wants a replacement before Friday."),
                    TimelineEntry.Tool("c1"),
                    TimelineEntry.Tool("c2"),
                    TimelineEntry.Text("Order **1042** shipped on Monday. I am drafting the reply:"),
                    TimelineEntry.Tool("c3"),
                ),
            ),
            agentName = "Claire's agent",
            turnKey = "t1",
        )
    }

    @Test
    fun agentTurnWithApproval() = shot("agentTurnWithApproval", AgentTags.turn("t2")) {
        val gated = ToolCallState(
            "c9",
            "tickets__reply",
            status = ToolCallStatus.COMPLETED,
            result = JsonObject(mapOf("blocked" to JsonPrimitive(true), "approvalRequestId" to JsonPrimitive("ap1"))),
            summary = "Reply to Ada Martin",
        )
        AgentTurnBlock(
            AgentStreamState(
                state = AgentStreamPhase.COMPLETE,
                reasoning = "",
                toolCalls = listOf(gated),
                timeline = listOf(TimelineEntry.Reasoning(""), TimelineEntry.Tool("c9"), TimelineEntry.Text("The reply waits for your approval.")),
            ),
            agentName = "Claire's agent",
            turnKey = "t2",
            cards = { ref, _ ->
                if (ref is ToolCardRef.Approval) ApprovalItemCard(AgentFixtures.approval(ref.id), onApprove = {}, onDeny = {}, onEdit = {}, now = NOW)
            },
        )
    }

    @Test
    fun agentTurnFailed() = shot("agentTurnFailed", AgentTags.TURN_ERROR) {
        AgentTurnBlock(
            AgentStreamState(
                state = AgentStreamPhase.ERROR,
                content = "Let me check the stock.",
                timeline = listOf(TimelineEntry.Text("Let me check the stock.")),
                error = sh.liaison.core.realtime.AgentStreamError("Your workspace admin can manage this on the web.", "credits_exhausted"),
            ),
            agentName = "Support",
            turnKey = "t3",
            interrupted = false,
        )
    }

    @Test
    fun secretRequest() {
        val w = world()
        w.server.ok("/api/secret-requests/s1", """{"data":${AgentFixtures.secretJson("s1")}}""")
        w.server.ok("/api/secret-requests/s2", """{"data":${AgentFixtures.secretJson("s2", kind = "byok", canSubmit = false)}}""")
        w.server.ok("/api/secret-requests/s3", """{"data":${AgentFixtures.secretJson("s3", status = "saved", hint = "••••7f2c")}}""")
        shot("secretRequest", AgentTags.secret("s1"), waitFor = listOf(AgentTags.secret("s1"), AgentTags.secretStatus("s2"), AgentTags.secretStatus("s3"))) {
            SecretRequestCard(w.desk, "s1")
            SecretRequestCard(w.desk, "s2")
            SecretRequestCard(w.desk, "s3")
        }
    }

    @Test
    fun bugDraft() = shot("bugDraft", AgentTags.draft("d1")) {
        BugDraftCardView("d1", DraftPhase.Ready(AgentFixtures.draft("d1")), send = { null }, discard = { null })
        BugDraftCardView("d2", DraftPhase.Sent("msg-7Q2K"), send = { null }, discard = { null })
    }

}
