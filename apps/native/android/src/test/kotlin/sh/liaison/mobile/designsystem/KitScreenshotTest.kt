// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Every kit component in light/dark at font scale 1.0 and 2.0: a Roborazzi
 * golden per scene and variant (src/test/screenshots/), plus the kit's
 * semantics contract (test tags, TalkBack names, no clipped text).
 * Record: gradlew android:recordRoborazziDebug; verify: verifyRoborazziDebug.
 * Sample copy here is test data, not app copy.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h900dp-xhdpi")
class KitScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() = variant.apply()

    private fun scene(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent { KitScene(content) }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/${name}_${variant.id}.png")
    }

    @Test
    fun listRow() = scene("listRow", KitTags.LIST_ROW) {
        Column {
            SectionHeader("Today")
            ListRow(
                title = "Return request for the order shipped to Lyon last week",
                supporting = "The customer says the box arrived damaged and wants a replacement before Friday.",
                meta = "09:41",
                unread = true,
                leading = { Avatar("Claire Martin") },
                onClick = {},
            )
            ListRow(
                title = "Weekly sales review",
                supporting = "Agenda attached",
                overline = "Projects",
                meta = "Mon",
                badgeCount = 3,
                leading = { Avatar("Sales", kind = AvatarKind.Agent) },
                onClick = {},
                testTag = "kit.listRow.2",
            )
            ListRow(title = "Notifications", supporting = "Mentions and approvals", testTag = "kit.listRow.3")
        }
    }

    @Test
    fun sectionHeader() = scene("sectionHeader", KitTags.SECTION_HEADER) {
        SectionHeader("Waiting for you")
    }

    @Test
    fun emptyState() = scene("emptyState", KitTags.EMPTY_STATE) {
        EmptyState(
            title = "No tickets yet",
            body = "New customer requests appear here as soon as they arrive.",
            actionLabel = "Create a ticket",
            onAction = {},
        )
    }

    @Test
    fun offlineBanner() = scene("offlineBanner", KitTags.OFFLINE_BANNER) { OfflineBanner() }

    @Test
    fun errorState() = scene("errorState", KitTags.ERROR_STATE) {
        ErrorState(
            title = "This thread did not load",
            body = "The server did not answer. Check your connection, then try again.",
            onRetry = {},
        )
    }

    @Test
    fun approvalCard() = scene("approvalCard", KitTags.APPROVAL_CARD) {
        ApprovalCard(
            title = "Send the reply to Margot Dufour",
            agentName = "Claire's agent",
            summary = "Confirms the replacement unit ships tomorrow by express courier, at no cost to her.",
            onApprove = {},
            onDeny = {},
            onEdit = {},
        )
    }

    @Test
    fun toolCallCard() = scene("toolCallCard", KitTags.TOOL_CALL_CARD) {
        ToolCallCard(
            toolName = "tickets.search",
            status = ToolCallStatus.Succeeded,
            expanded = true,
            onExpandedChange = {},
            input = "{ \"query\": \"damaged box\", \"status\": \"open\" }",
            result = "3 tickets found",
        )
        ToolCallCard(
            toolName = "mail.compose",
            status = ToolCallStatus.Running,
            expanded = false,
            onExpandedChange = {},
            input = "{ \"to\": \"margot@example.com\" }",
            testTag = "kit.toolCallCard.running",
        )
        ToolCallCard(
            toolName = "calendar.create_event",
            status = ToolCallStatus.Failed,
            expanded = false,
            onExpandedChange = {},
            result = "The calendar is read-only.",
            testTag = "kit.toolCallCard.failed",
        )
    }

    @Test
    fun thinkingBlock() = scene("thinkingBlock", KitTags.THINKING_BLOCK) {
        ThinkingBlock(
            text = "The customer asked twice. The last order shipped on the 12th, so the return window is still open.",
            active = false,
            expanded = true,
            onExpandedChange = {},
        )
        ThinkingBlock(text = "", active = true, expanded = false, onExpandedChange = {}, testTag = "kit.thinkingBlock.active")
    }

    @Test
    fun avatar() = scene("avatar", KitTags.AVATAR) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Avatar("Claire Martin")
            Avatar("Support", kind = AvatarKind.Agent, testTag = "kit.avatar.agent")
            Avatar("Lucas Pereira", size = 56.dp, testTag = "kit.avatar.large")
            Avatar("Claire's agent", kind = AvatarKind.Agent, size = 56.dp, testTag = "kit.avatar.agentLarge")
        }
    }

    @Test
    fun toast() = scene("toast", KitTags.TOAST) {
        Toast(message = "Reply sent", actionLabel = "Undo", onAction = {}, onDismiss = {})
    }

    @Test
    fun buttons() = scene("buttons", KitTags.PRIMARY_BUTTON) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PrimaryButton("Save changes", {})
            SecondaryButton("Cancel", {})
        }
        PrimaryButton("Continue", {}, enabled = false, testTag = "kit.primaryButton.disabled")
    }

    @Test
    fun composer() = scene("composer", KitTags.COMPOSER) {
        Composer(value = "", onValueChange = {}, onSend = {}, onAttach = {})
        Composer(
            value = "Thanks, the replacement ships tomorrow.",
            onValueChange = {},
            onSend = {},
            testTag = "kit.composer.filled",
        )
    }

    @Test
    @Config(qualifiers = "w400dp-h4200dp-xhdpi")
    fun galleryLists() = scene("gallery_lists", KitTags.OFFLINE_BANNER) {
        OfflineBanner()
        Column {
            SectionHeader("Waiting for you")
            ListRow(
                title = "Return request for the order shipped to Lyon",
                supporting = "The box arrived damaged.",
                meta = "09:41",
                unread = true,
                leading = { Avatar("Claire Martin") },
                onClick = {},
            )
            ListRow(
                title = "Weekly sales review",
                supporting = "Agenda attached",
                meta = "Mon",
                badgeCount = 3,
                leading = { Avatar("Sales", kind = AvatarKind.Agent) },
                onClick = {},
                testTag = "kit.listRow.2",
            )
        }
        EmptyState(title = "No mail in this folder", body = "Mail you file here shows up in this list.")
        ErrorState(title = "This list did not load", body = "Check your connection, then try again.", onRetry = {})
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PrimaryButton("Save changes", {})
            SecondaryButton("Cancel", {})
        }
        Toast(message = "Changes saved", onDismiss = {})
    }

    @Test
    @Config(qualifiers = "w400dp-h4200dp-xhdpi")
    fun galleryConversation() = scene("gallery_conversation", KitTags.APPROVAL_CARD) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Avatar("Claire Martin")
            Avatar("Claire's agent", kind = AvatarKind.Agent, testTag = "kit.avatar.agent")
        }
        ThinkingBlock(
            text = "The last order shipped on the 12th, so the return window is still open.",
            active = false,
            expanded = true,
            onExpandedChange = {},
        )
        ToolCallCard(
            toolName = "tickets.search",
            status = ToolCallStatus.Succeeded,
            expanded = true,
            onExpandedChange = {},
            input = "{ \"query\": \"damaged box\" }",
            result = "3 tickets found",
        )
        ApprovalCard(
            title = "Send the reply to Margot Dufour",
            agentName = "Claire's agent",
            summary = "Confirms the replacement ships tomorrow, at no cost to her.",
            onApprove = {},
            onDeny = {},
            onEdit = {},
        )
        Composer(value = "", onValueChange = {}, onSend = {}, onAttach = {})
    }
}
