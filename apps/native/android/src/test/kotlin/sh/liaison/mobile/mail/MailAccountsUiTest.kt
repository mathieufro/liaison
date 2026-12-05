// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performScrollToNode
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.contract.ListMailAccountsDataItem
import sh.liaison.core.mail.MailAccountAction
import sh.liaison.core.mail.MailConnectOption
import sh.liaison.core.mail.MailboxAccessRow
import sh.liaison.core.mail.MailboxSecurity
import sh.liaison.mobile.connections.Load
import sh.liaison.mobile.designsystem.LiaisonTheme

/** app-settings:mail:accounts on Android: rows, their actions, the disconnect confirm and who sees shared mailboxes. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class MailAccountsUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun content(block: @Composable () -> Unit) = compose.setContent {
        LiaisonTheme(dynamicColor = false) { Surface(color = MaterialTheme.colorScheme.background) { block() } }
    }

    private fun account(id: String, email: String, owner: String, extra: String) = Json { ignoreUnknownKeys = true }.decodeFromString(
        ListMailAccountsDataItem.serializer(),
        """{"id":"$id","emailAddress":"$email","ownerType":"$owner","provider":"gmail","syncStatus":"idle","unreadCount":0,
            "messagesSynced":0,"allowedImageSenderDomains":[]$extra}""",
    )

    private val accounts = listOf(
        account("m1", "ada@example.test", "user", ""","encryptionState":"managed","connectedAccountId":"c1","lastSyncAt":"2026-12-05T09:00:00Z""""),
        account("m2", "old@example.test", "user", ""","encryptionState":"managed","syncStatus":"error","lastSyncError":"x","connectedAccountId":"c2",
            "connectionHealth":{"status":"needs_reconnect","reason":"missing_scopes"}"""),
        account("s1", "support@example.test", "org", ""","encryptionState":"managed","connectedAccountId":"c3""""),
    )

    private fun state(scopes: List<String>) = MailAccountsState(Load(accounts, loading = false), scopes)

    @Test
    fun aMemberSeesTheirMailboxesWithTheirActionsAndPersonalConnect() {
        val acted = mutableListOf<Pair<String, MailAccountAction>>()
        val connected = mutableListOf<MailConnectOption>()
        content { MailAccountsScreen(state(emptyList()), false, 0L, {}, {}, { connected += it }, { r, a -> acted += r.id to a }) }
        compose.onNodeWithText("Just you").assertExists()
        compose.onNodeWithText("ada@example.test").assertExists()
        compose.onNodeWithText("Re-authorization required").assertExists()
        compose.onNodeWithText("The last sync did not finish. Liaison tries again on its own.").assertExists()
        compose.onNodeWithTag(MailAccountsTags.action("m1", MailAccountAction.SYNC_NOW)).performClick()
        compose.onNodeWithTag(MailAccountsTags.action("m2", MailAccountAction.RETRY_SYNC)).performClick()
        compose.onNodeWithTag(MailAccountsTags.action("m2", MailAccountAction.REAUTHORIZE)).performClick()
        assertEquals(listOf("m1" to MailAccountAction.SYNC_NOW, "m2" to MailAccountAction.RETRY_SYNC, "m2" to MailAccountAction.REAUTHORIZE), acted)
        compose.onNodeWithTag(MailAccountsTags.LIST).performScrollToNode(hasTestTag(MailAccountsTags.connect(MailConnectOption.IMAP)))
        compose.onNodeWithTag(MailAccountsTags.connect(MailConnectOption.IMAP)).performClick()
        assertEquals(listOf(MailConnectOption.IMAP), connected)
        compose.onNodeWithText("support@example.test").assertDoesNotExist()
        compose.onNodeWithTag(MailAccountsTags.SHARED).assertDoesNotExist()
    }

    @Test
    fun disconnectAsksFirstAndSaysWhatIsDeleted() {
        val acted = mutableListOf<Pair<String, MailAccountAction>>()
        content { MailAccountsScreen(state(emptyList()), false, 0L, {}, {}, {}, { r, a -> acted += r.id to a }) }
        compose.onNodeWithTag(MailAccountsTags.action("m1", MailAccountAction.DISCONNECT)).performClick()
        assertEquals(emptyList<Pair<String, MailAccountAction>>(), acted)
        compose.onNodeWithTag(MailAccountsTags.DISCONNECT_DIALOG).assertExists()
        compose.onNodeWithText("Disconnect ada@example.test?").assertExists()
        compose.onNodeWithTag(MailAccountsTags.DISCONNECT_DIALOG + ".confirm").performClick()
        assertEquals(listOf("m1" to MailAccountAction.DISCONNECT), acted)
    }

    @Test
    fun aMailAdminSeesTheOrganizationMailboxesAndSharedConnect() {
        val connected = mutableListOf<MailConnectOption>()
        content { MailAccountsScreen(state(listOf("mail:accounts:admin")), false, 0L, {}, {}, { connected += it }, { _, _ -> }) }
        compose.onNodeWithTag(MailAccountsTags.LIST).performScrollToNode(hasText("support@example.test"))
        compose.onNodeWithText("support@example.test").assertExists()
        compose.onNodeWithTag(MailAccountsTags.LIST).performScrollToNode(hasTestTag(MailAccountsTags.SHARED))
        compose.onNodeWithText("Organization-owned accounts").assertExists()
        compose.onNodeWithTag(MailAccountsTags.LIST).performScrollToNode(hasTestTag(MailAccountsTags.connect(MailConnectOption.SHARED_GMAIL)))
        compose.onNodeWithTag(MailAccountsTags.connect(MailConnectOption.SHARED_GMAIL)).performClick()
        assertEquals(listOf(MailConnectOption.SHARED_GMAIL), connected)
    }

    @Test
    fun makePrivateAsksFirstAndTheOrganizationMailboxOffersManageAccess() {
        val acted = mutableListOf<Pair<String, MailAccountAction>>()
        val st = state(listOf("mail:accounts:admin")).copy(security = MailboxSecurity(allowPrivate = true, hasMailboxPassword = true))
        content { MailAccountsScreen(st, false, 0L, {}, {}, {}, { r, a -> acted += r.id to a }) }
        compose.onNodeWithTag(MailAccountsTags.action("m1", MailAccountAction.MAKE_PRIVATE)).performClick()
        assertEquals(emptyList<Pair<String, MailAccountAction>>(), acted)
        compose.onNodeWithTag(MailAccountsTags.MAKE_PRIVATE_DIALOG).assertExists()
        compose.onNodeWithText("Make this mailbox private?", substring = true).assertExists()
        compose.onNodeWithTag(MailAccountsTags.MAKE_PRIVATE_DIALOG + ".confirm").performClick()
        compose.onNodeWithTag(MailAccountsTags.LIST).performScrollToNode(hasTestTag(MailAccountsTags.action("s1", MailAccountAction.MANAGE_ACCESS)))
        compose.onNodeWithTag(MailAccountsTags.action("s1", MailAccountAction.MANAGE_ACCESS)).performClick()
        assertEquals(listOf("m1" to MailAccountAction.MAKE_PRIVATE, "s1" to MailAccountAction.MANAGE_ACCESS), acted)
    }

    @Test
    fun manageAccessShowsEachPersonWithTheirSwitchAndRoles() {
        val set = mutableListOf<Pair<String, Boolean>>()
        val rows = listOf(
            MailboxAccessRow("u2", "Amy", "amy@example.test", direct = false, viaRoles = listOf("Support"), inactive = false),
            MailboxAccessRow("u1", "Zed", "zed@example.test", direct = false, viaRoles = emptyList(), inactive = true),
        )
        content { MailboxAccessScreen("support@example.test", Load(rows, loading = false), false, {}, {}) { r, on -> set += r.userId to on } }
        compose.onNodeWithText("Manage access").assertExists()
        compose.onNodeWithText("support@example.test").assertExists()
        compose.onNodeWithText("from role Support", substring = true).assertExists()
        compose.onNodeWithText("This teammate is deactivated", substring = true).assertExists()
        compose.onNodeWithTag(MailboxAccessTags.person("u1")).performClick()
        assertEquals(listOf("u1" to true), set)
    }
}
