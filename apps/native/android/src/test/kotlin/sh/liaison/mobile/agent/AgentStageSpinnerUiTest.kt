// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.realtime.AgentStreamPhase
import sh.liaison.core.realtime.AgentStreamState
import sh.liaison.core.realtime.TimelineEntry
import sh.liaison.core.realtime.ToolCallState
import sh.liaison.core.realtime.ToolCallStatus
import sh.liaison.mobile.designsystem.LiaisonTheme

/**
 * F125: only the live stage spins. A finished stage shows its done state; an ended turn shows
 * no spinner at all, even when its stored state still says "reasoning" or "running".
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class AgentStageSpinnerUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun show(stream: AgentStreamState) = compose.setContent {
        LiaisonTheme(dynamicColor = false) { AgentTurnBlock(stream, agentName = "Ada's agent", turnKey = "k") }
    }

    private fun spinners() = compose.onAllNodesWithTag(AgentTags.STAGE_SPINNER, useUnmergedTree = true)

    private fun spinnersIn(tag: String) = compose.onAllNodes(hasTestTag(AgentTags.STAGE_SPINNER) and hasAnyAncestor(hasTestTag(tag)), useUnmergedTree = true)

    private val reasoning = "Looking at the order first."

    @Test
    fun aCompletedTurnWithThinkingAndToolsSpinsNothing() {
        show(
            AgentStreamState(
                state = AgentStreamPhase.COMPLETE,
                reasoning = reasoning,
                // Stale flags an ended turn may carry: they must not make anything spin.
                reasoningStreaming = true,
                toolCalls = listOf(
                    ToolCallState("c1", "shopify__orders_get", status = ToolCallStatus.COMPLETED),
                    ToolCallState("c2", "shopify__customers_get", status = ToolCallStatus.RUNNING),
                    ToolCallState("c3", "tickets__reply", status = ToolCallStatus.PENDING),
                ),
                timeline = listOf(
                    TimelineEntry.Reasoning(reasoning),
                    TimelineEntry.Tool("c1"),
                    TimelineEntry.Reasoning(reasoning),
                    TimelineEntry.Tool("c2"),
                    TimelineEntry.Tool("c3"),
                    TimelineEntry.Text("Order 1042 shipped on Monday."),
                ),
            ),
        )
        spinners().assertCountEquals(0)
        compose.onAllNodesWithTag(AgentTags.TURN_WORKING).assertCountEquals(0)
        compose.onAllNodesWithText("Thinking").assertCountEquals(0)
    }

    @Test
    fun aLiveTurnRunningAToolSpinsOnlyThatTool() {
        show(
            AgentStreamState(
                state = AgentStreamPhase.STREAMING,
                reasoning = reasoning,
                // The core may still flag reasoning: the thinking block is not the last stage.
                reasoningStreaming = true,
                toolCalls = listOf(
                    ToolCallState("c1", "shopify__orders_get", status = ToolCallStatus.COMPLETED),
                    ToolCallState("c2", "tickets__reply", status = ToolCallStatus.RUNNING),
                ),
                timeline = listOf(TimelineEntry.Reasoning(reasoning), TimelineEntry.Tool("c1"), TimelineEntry.Reasoning(reasoning), TimelineEntry.Tool("c2")),
            ),
        )
        spinners().assertCountEquals(1)
        spinnersIn(AgentTags.tool("c2")).assertCountEquals(1)
        compose.onAllNodesWithTag(AgentTags.TURN_WORKING).assertCountEquals(0)
    }

    @Test
    fun aLiveTurnThinkingSpinsOnlyTheLastThinkingBlock() {
        show(
            AgentStreamState(
                state = AgentStreamPhase.STREAMING,
                reasoning = reasoning,
                reasoningStreaming = true,
                toolCalls = listOf(ToolCallState("c1", "shopify__orders_get", status = ToolCallStatus.COMPLETED)),
                timeline = listOf(TimelineEntry.Reasoning(reasoning), TimelineEntry.Tool("c1"), TimelineEntry.Reasoning("Now the customer.")),
            ),
        )
        spinners().assertCountEquals(1)
        spinnersIn(AgentTags.thinking("k.2")).assertCountEquals(1)
        compose.onAllNodesWithText("Thinking").assertCountEquals(1)
    }

    @Test
    fun aLiveTurnBetweenStagesShowsOnlyTheWorkingLine() {
        show(
            AgentStreamState(
                state = AgentStreamPhase.STREAMING,
                reasoning = reasoning,
                toolCalls = listOf(ToolCallState("c1", "shopify__orders_get", status = ToolCallStatus.COMPLETED)),
                timeline = listOf(TimelineEntry.Reasoning(reasoning), TimelineEntry.Tool("c1")),
            ),
        )
        spinners().assertCountEquals(1)
        spinnersIn(AgentTags.TURN_WORKING).assertCountEquals(1)
    }
}
