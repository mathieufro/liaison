// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.foundation.layout.width
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * What the kit's controls do (the screenshot test covers how they look), and
 * proof that the semantics check fails on a clipped line or an untagged
 * control. Native graphics: the legacy mode fakes text metrics.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36])
class KitBehaviourTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun denyAsksATrivialConfirmThenDenies() {
        var denied = 0
        var approved = 0
        compose.setContent {
            KitScene { ApprovalCard("Send the reply", "Claire's agent", { approved++ }, { denied++ }) }
        }
        compose.onNodeWithTag(KitTags.APPROVAL_DENY).performClick()
        compose.onNodeWithText("Deny this request?").assertExists()
        compose.onNodeWithTag(KitTags.APPROVAL_DENY_CANCEL).performClick()
        assertEquals(0, denied)
        compose.onNodeWithTag(KitTags.APPROVAL_DENY).performClick()
        compose.onNodeWithTag(KitTags.APPROVAL_DENY_CONFIRM).performClick()
        assertEquals(1, denied)
        compose.onNodeWithTag(KitTags.APPROVAL_APPROVE).performClick()
        assertEquals(1, approved)
    }

    @Test
    fun approvalActionsReadApproveEditDeny() {
        compose.setContent {
            KitScene { ApprovalCard("Send the reply", "Claire's agent", {}, {}, onEdit = {}) }
        }
        val left = listOf(KitTags.APPROVAL_APPROVE, KitTags.APPROVAL_EDIT, KitTags.APPROVAL_DENY)
            .map { compose.onNodeWithTag(it).fetchSemanticsNode().boundsInRoot.left }
        assertEquals("Approve, Edit, Deny (the same order as iOS)", left.sorted(), left)
    }

    @Test
    fun toolCallToggleReportsItsState() {
        compose.setContent {
            var expanded by remember { mutableStateOf(false) }
            KitScene {
                ToolCallCard("tickets.search", ToolCallStatus.Succeeded, expanded, { expanded = it }, result = "3 tickets found")
            }
        }
        compose.onNodeWithText("3 tickets found").assertDoesNotExist()
        compose.onNodeWithTag(KitTags.TOOL_CALL_TOGGLE)
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Show details"))
            .performClick()
        compose.onNodeWithText("3 tickets found").assertExists()
        compose.onNodeWithTag(KitTags.TOOL_CALL_TOGGLE)
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Hide details"))
    }

    @Test
    fun agentAvatarSaysItIsAnAgent() {
        compose.setContent { KitScene { Avatar("Claire's agent", kind = AvatarKind.Agent) } }
        compose.onNodeWithContentDescription("Claire's agent, agent").assertExists()
    }

    @Test
    fun composerSendIsOffUntilThereIsText() {
        var sent = 0
        compose.setContent {
            var text by remember { mutableStateOf("") }
            KitScene { Composer(text, { text = it }, { sent++ }) }
        }
        compose.onNodeWithTag(KitTags.COMPOSER_SEND).assertIsNotEnabled()
        compose.onNodeWithContentDescription("Send").assertExists()
        assertEquals(0, sent)
    }

    @Test
    fun theSemanticsCheckCatchesClippedText() {
        compose.setContent {
            KitScene {
                androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.width(40.dp)) {
                    androidx.compose.material3.Text("A sentence far too long for this box", maxLines = 1, softWrap = false)
                }
            }
        }
        val failure = runCatching { compose.assertKitSemantics() }.exceptionOrNull()
        assertTrue("a clipped line must fail the check, got $failure", failure is AssertionError)
    }

    @Test
    fun theSemanticsCheckCatchesCutLines() {
        compose.setContent {
            KitScene {
                androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.width(80.dp)) {
                    androidx.compose.material3.Text("A sentence that needs several lines here", maxLines = 1)
                }
            }
        }
        val failure = runCatching { compose.assertKitSemantics() }.exceptionOrNull()
        assertTrue("a maxLines cut must fail the check, got $failure", failure is AssertionError)
    }

    @Test
    fun theSemanticsCheckCatchesAnUntaggedControl() {
        compose.setContent {
            KitScene {
                androidx.compose.material3.TextButton(onClick = {}) { androidx.compose.material3.Text("Untagged") }
            }
        }
        val failure = runCatching { compose.assertKitSemantics() }.exceptionOrNull()
        assertTrue("a control without a test tag must fail the check", failure is AssertionError)
    }

    @Test
    fun initialsUseFirstAndLastWord() {
        assertEquals("CM", initials("Claire Anne Martin"))
        assertEquals("S", initials("support"))
        assertEquals("", initials("  "))
        // Punctuation is never an initial (a scheduled job's requester name).
        assertEquals("SI", initials("Scheduled job (Invoicing)"))
        assertEquals("A", initials("Ada (-)"))
    }
}
