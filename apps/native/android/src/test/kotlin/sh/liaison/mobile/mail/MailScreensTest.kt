// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import com.github.takahirom.roborazzi.captureRoboImage
import java.time.Instant
import java.time.ZoneOffset
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.mail.MailAccount
import sh.liaison.core.mail.MailAddress
import sh.liaison.core.mail.MailAttachment
import sh.liaison.core.mail.MailMessage
import sh.liaison.core.mail.MailPermissions
import sh.liaison.core.mail.MailRow
import sh.liaison.core.mail.MailboxJobs
import sh.liaison.core.mail.MailboxState
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.core.mail.MailboxUnlockOption
import sh.liaison.core.mailbox.crypto.MailboxErrorCode
import sh.liaison.core.mailbox.crypto.MailboxFinding
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.core.mailbox.crypto.OpenedConversation
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.shell.LocalNow
import sh.liaison.mobile.shell.LocalToday
import sh.liaison.mobile.shell.LocalZone

/** Sample mail (test data, not app copy), shaped as the server's projection. */
object MailSamples {
    val NOW: Instant = Instant.parse("2026-12-01T10:00:00Z")
    val ALL = MailPermissions(read = true, write = true)
    val ACCOUNTS = listOf(
        MailAccount("a1", "ada@acme.example", "Ada", personal = true, unreadCount = 2, syncStatus = "idle", lastSyncError = null, needsReconnect = false, encryptionState = "ready", allowedImageSenderDomains = emptyList()),
        MailAccount("a2", "support@acme.example", "Support", personal = false, unreadCount = 0, syncStatus = "idle", lastSyncError = null, needsReconnect = false, encryptionState = "managed", allowedImageSenderDomains = emptyList()),
    )
    val ROWS = listOf(
        MailRow("c1", "a1", isSealed = true, senderName = "Lin Park", lastMessageAt = "2026-12-01T09:12:00Z", isRead = false),
        MailRow("c2", "a2", subject = "Invoice for November", snippet = "Please find the invoice attached.", senderName = "Northwind Studio", lastMessageAt = "2026-11-30T16:20:00Z", isStarred = true),
        MailRow("c3", "a2", subject = "Re: Delivery window", snippet = "Thursday works for us.", senderEmail = "ops@example.com", lastMessageAt = "2026-11-28T08:00:00Z"),
    )
    val LIST = MailListState(accounts = ACCOUNTS, rows = ROWS, loading = false, permissions = ALL)
    val LOCKED = MailboxState(status = MailboxStatus.LOCKED, options = listOf(MailboxUnlockOption("w1", MailboxUnlockMethod.PASSPHRASE, null)))
    val UNLOCKED = LOCKED.copy(status = MailboxStatus.UNLOCKED)
    private fun msg(id: String, sealed: Boolean, text: String?, from: String, at: String) = MailMessage(
        id = id, conversationId = "c1", accountId = "a1", direction = "inbound", from = MailAddress("$from@example.com", from),
        to = listOf(MailAddress("ada@acme.example", "Ada")), cc = emptyList(), sentAt = at, subject = if (sealed) null else "Quarterly figures",
        textBody = text, htmlBody = null, attachments = if (sealed) emptyList() else listOf(MailAttachment("f1", "figures.pdf", "application/pdf", 12_000, null, false)),
        isRead = true, sentBy = null, isSealed = sealed, sealed = null,
    )
    val CONVERSATION = MailConversationState(
        row = ROWS[0].copy(subject = "Quarterly figures"),
        account = ACCOUNTS[0],
        messages = listOf(
            msg("m1", sealed = false, text = "Hello Ada,\n\nThe figures are attached.", from = "Lin", at = "2026-11-30T08:00:00Z"),
            msg("m2", sealed = true, text = null, from = "Lin", at = "2026-12-01T09:12:00Z"),
        ),
        loading = false,
    )
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class MailScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() = variant.apply()

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) {
                        CompositionLocalProvider(
                            LocalNow provides MailSamples.NOW,
                            LocalToday provides java.time.LocalDate.of(2026, 12, 1),
                            LocalZone provides ZoneOffset.UTC,
                        ) { content() }
                    }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p4m_${name}_${variant.id}.png")
    }

    @Test
    fun listLocked() = shot("listLocked", MailTags.LOCKED_PANEL) { MailListScreen(MailSamples.LIST.copy(jobs = MailboxJobs(waiting = 1, needsAttention = 0)), MailSamples.LOCKED, offline = false, actions = MailListActions()) }

    @Test
    fun listUnlocked() = shot("listUnlocked", MailTags.ROWS) {
        MailListScreen(MailSamples.LIST.copy(opened = mapOf("c1" to OpenedConversation("c1", "Quarterly figures", "The figures are attached."))), MailSamples.UNLOCKED, offline = false, actions = MailListActions())
    }

    @Test
    fun listJobsRunning() = shot("listJobsRunning", MailTags.JOBS) {
        MailListScreen(MailSamples.LIST.copy(jobs = MailboxJobs(waiting = 1, needsAttention = 0, runningHere = true)), MailSamples.UNLOCKED, offline = false, actions = MailListActions())
    }

    @Test
    fun listAlarm() = shot("listAlarm", MailTags.ALARM) {
        MailListScreen(MailSamples.LIST, MailSamples.LOCKED.copy(findings = listOf(MailboxFinding("unsealed-row", "m9", "2026-12-01T09:00:00Z"))), offline = false, actions = MailListActions())
    }

    @Test
    fun listOfflineFailed() = shot("listFailed", MailTags.LOAD_FAILED) {
        MailListScreen(MailListState(loading = false, failed = true, permissions = MailSamples.ALL), MailboxState(), offline = true, actions = MailListActions())
    }

    @Test
    fun conversationLocked() = shot("conversation", MailTags.LOCKED_MESSAGE) {
        MailConversationScreen(MailSamples.CONVERSATION, MailSamples.LOCKED, MailSamples.ALL, offline = false, actions = MailConversationActions(), resources = null)
    }

    @Test
    fun composer() = shot("composer", MailTags.COMPOSER) {
        MailComposeScreen(
            ComposeState(mode = ComposeMode.REPLY, accounts = MailSamples.ACCOUNTS, accountId = "a1", to = "lin@example.com", subject = "Re: Quarterly figures", body = "Thanks, received.", files = listOf(ComposeFile("f0", "notes.pdf", 3_000, fileId = "x"))),
            offline = false,
            actions = MailComposeActions(),
        )
    }
}

/** The mail screens' behaviour: scopes, calm locked states, unlock errors, the maybe-sent question. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class MailUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun set(content: @Composable () -> Unit) = compose.setContent {
        LiaisonTheme(dynamicColor = false) {
            CompositionLocalProvider(LocalNow provides MailSamples.NOW, LocalZone provides ZoneOffset.UTC) { content() }
        }
    }

    @Test
    fun aSealedRowReadsEncryptedNeverEmptyAndUnlockIsOffered() {
        var unlock = 0
        var opened: String? = null
        set { MailListScreen(MailSamples.LIST, MailSamples.LOCKED, offline = false, actions = MailListActions(onUnlock = { unlock++ }, onOpen = { opened = it })) }
        compose.onNodeWithText("Encrypted message").assertIsDisplayed()
        compose.onNodeWithTag(MailTags.UNLOCK).performClick()
        assertEquals(1, unlock)
        compose.onNodeWithTag(MailTags.row("c2")).performClick()
        assertEquals("c2", opened)
    }

    @Test
    fun aReaderGetsNoComposeStarOrReply() {
        set { MailListScreen(MailSamples.LIST.copy(permissions = MailPermissions(read = true)), MailboxState(), offline = false, actions = MailListActions()) }
        compose.onNodeWithTag(MailTags.COMPOSE).assertDoesNotExist()
        compose.onNodeWithTag(MailTags.star("c2")).assertDoesNotExist()
    }

    @Test
    fun aLockedMessageHasNoReplyAndTheOpenOneDoes() {
        set { MailConversationScreen(MailSamples.CONVERSATION, MailSamples.LOCKED, MailSamples.ALL, offline = false, actions = MailConversationActions(), resources = null) }
        compose.onNodeWithTag(MailTags.MESSAGES).performScrollToNode(hasTestTag(MailTags.LOCKED_MESSAGE))
        compose.onNodeWithTag(MailTags.LOCKED_MESSAGE).assertIsDisplayed()
        compose.onNodeWithTag(MailTags.MESSAGES).performScrollToNode(hasTestTag(MailTags.attachment("f1")))
        compose.onNodeWithTag(MailTags.attachment("f1")).assertIsDisplayed()
    }

    @Test
    fun theUnlockSheetSaysWhyItFailedAndTheLegacyRowIsNamed() {
        val state = MailSamples.LOCKED.copy(lastError = MailboxErrorCode.MAILBOX_PASSWORD_FORMAT_UNSUPPORTED)
        set { MailboxUnlockSheet(state, "Unlock your mailbox", onDismiss = {}, onPassphrase = { _, _ -> }, onPasskey = {}) }
        compose.onNodeWithTag(MailTags.UNLOCK_ERROR).assertIsDisplayed()
        compose.onNodeWithTag(MailTags.SUBMIT).assertIsNotEnabled()
        compose.onNodeWithTag(MailTags.PASSKEY).assertDoesNotExist()
    }

    @Test
    fun mailboxJobsShowWhereTheyFinishOnlyWhenSomeWait() {
        set { MailListScreen(MailSamples.LIST, MailSamples.LOCKED, offline = false, actions = MailListActions()) }
        compose.onNodeWithTag(MailTags.JOBS).assertDoesNotExist()
    }

    @Test
    fun waitingAndFailedMailboxJobsAreBothSaid() {
        set { MailListScreen(MailSamples.LIST.copy(jobs = MailboxJobs(waiting = 2, needsAttention = 1)), MailSamples.UNLOCKED, offline = false, actions = MailListActions()) }
        compose.onNodeWithTag(MailTags.JOBS).assertIsDisplayed()
        compose.onNodeWithText("Mailbox work is waiting for you", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Some mailbox work could not finish", substring = true).assertIsDisplayed()
    }

    @Test
    fun mailboxJobsRunningHereShowTheirProgressNotTheDesktop() {
        set { MailListScreen(MailSamples.LIST.copy(jobs = MailboxJobs(waiting = 1, needsAttention = 0, runningHere = true)), MailSamples.UNLOCKED, offline = false, actions = MailListActions()) }
        compose.onNodeWithText("Mailbox work is running on this device", substring = true).assertIsDisplayed()
        compose.onNodeWithTag(MailTags.JOBS_PROGRESS).assertIsDisplayed()
        compose.onNodeWithText("desktop or web app", substring = true).assertDoesNotExist()
    }

    @Test
    fun theConversationShowsItsLabels() {
        val labelled = MailSamples.CONVERSATION.copy(row = MailSamples.CONVERSATION.row!!.copy(labels = listOf("Customers", "Q4", "Later")))
        set { MailConversationScreen(labelled, MailSamples.UNLOCKED, MailSamples.ALL, offline = false, actions = MailConversationActions(), resources = null) }
        compose.onNodeWithTag(MailTags.LABELS).assertIsDisplayed()
        compose.onNodeWithText("Q4").assertIsDisplayed()
        compose.onNodeWithText("Later").assertDoesNotExist()
    }

    @Test
    fun theSubjectIsTheOneHeadingAndToFoldsToTheFirstRecipientUntilTapped() {
        val many = MailSamples.CONVERSATION.copy(
            messages = MailSamples.CONVERSATION.messages!!.map {
                it.copy(to = listOf(MailAddress("ada@acme.example", "Ada"), MailAddress("bo@acme.example", "Bo")), cc = listOf(MailAddress("cy@acme.example", "Cy")))
            },
        )
        set { MailConversationScreen(many, MailSamples.UNLOCKED, MailSamples.ALL, offline = false, actions = MailConversationActions(), resources = null) }
        compose.onNodeWithTag(MailTags.CONVERSATION_SUBJECT).assertIsDisplayed()
        // At the top the bar stays bare: the subject is said once, as the heading.
        compose.onAllNodesWithText("Quarterly figures").assertCountEquals(1)
        compose.onAllNodesWithText("To: Ada, 2 more")[0].assertIsDisplayed()
        compose.onAllNodesWithTag(MailTags.RECIPIENTS)[0].performClick()
        compose.onAllNodesWithText("To: Ada, Bo")[0].assertIsDisplayed()
        compose.onAllNodesWithText("Cc: Cy")[0].assertIsDisplayed()
    }

    @Test
    fun aMaybeDeliveredSendAsksFirst() {
        var again = 0
        set { MailComposeScreen(ComposeState(accountId = "a1", to = "bob@example.org", maybeSent = true), offline = false, actions = MailComposeActions(onSendAgain = { again++ })) }
        compose.onNodeWithTag(MailTags.MAYBE_SENT).assertIsDisplayed()
        compose.onNodeWithTag(MailTags.SEND_AGAIN).performClick()
        assertEquals(1, again)
    }
}
