// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import sh.liaison.core.api.json
import sh.liaison.core.contract.ListMailAccountsDataItem

/** app-settings:mail:accounts on both apps: rows, lines, chips, actions and who sees shared mailboxes. */
class MailAccountsSettingsTest {
    private val now = 1_764_936_000_000L // 2025-12-05T12:00:00Z

    private fun account(
        id: String,
        email: String,
        owner: String = "user",
        provider: String = "gmail",
        extra: String = "",
    ) = Json { ignoreUnknownKeys = true }.decodeFromString(
        ListMailAccountsDataItem.serializer(),
        """{"id":"$id","emailAddress":"$email","ownerType":"$owner","provider":"$provider","syncStatus":"idle",
            "unreadCount":0,"messagesSynced":0,"allowedImageSenderDomains":[]$extra}""",
    )

    @Test
    fun aMemberSeesOnlyTheirMailboxesAndPersonalConnectOptions() {
        val v = MailAccountsSettings.view(
            listOf(account("b", "zoe@example.test", extra = ""","connectedAccountId":"c1""""), account("s", "support@example.test", owner = "org")),
            scopes = listOf("mail:accounts:read"),
            nowMillis = now,
        )
        assertEquals(listOf("b"), v.mine.map { it.id })
        assertTrue(v.shared.isEmpty())
        assertFalse(v.showShared)
        assertEquals(listOf(MailConnectOption.GMAIL, MailConnectOption.IMAP), v.connectMine)
        assertTrue(v.connectShared.isEmpty())
    }

    @Test
    fun aMailAdminSeesTheOrganizationMailboxesSortedWithSharedConnectOptions() {
        val v = MailAccountsSettings.view(
            listOf(account("s2", "Sales@example.test", owner = "org"), account("s1", "billing@example.test", owner = "org"), account("m", "me@example.test")),
            scopes = listOf("mail:accounts"),
            nowMillis = now,
        )
        assertTrue(v.showShared)
        assertEquals(listOf("s1", "s2"), v.shared.map { it.id })
        assertTrue(v.shared.all { it.shared })
        assertEquals(listOf(MailConnectOption.SHARED_GMAIL, MailConnectOption.SHARED_IMAP), v.connectShared)
        assertTrue(v.connectShared.all { it.shared })
    }

    @Test
    fun theSyncLineFollowsTheWebOrder() {
        fun line(extra: String, owner: String = "org") = MailAccountsSettings.row(account("a", "a@example.test", owner = owner, extra = extra), now).line
        assertEquals(MailSyncLine.SYNCED, line(""","lastSyncAt":"2025-12-05T10:00:00Z""""))
        assertEquals(MailSyncLine.NOT_SYNCED, line(""))
        assertEquals(MailSyncLine.SYNCING, line(""","syncStatus":"syncing""""))
        assertEquals(MailSyncLine.FAILED, line(""","lastSyncAt":"2025-12-05T10:00:00Z","lastSyncError":"boom""""))
        // A personal mailbox waiting for its keys never says "Last synced".
        assertEquals(
            MailSyncLine.WAITING_FOR_SETUP,
            line(""","lastSyncAt":"2025-12-05T10:00:00Z","encryptionState":"pending_enrollment"""", owner = "user"),
        )
    }

    @Test
    fun actionsAndChipsFollowTheMailboxState() {
        val ok = MailAccountsSettings.row(account("a", "a@example.test", extra = ""","encryptionState":"managed","connectedAccountId":"c""""), now)
        assertEquals(listOf(MailAccountAction.SYNC_NOW, MailAccountAction.DISCONNECT), ok.actions)
        assertEquals(MailEncryptionMode.TRANSPARENT, ok.encryption)
        assertNull(ok.badge)

        val failed = MailAccountsSettings.row(
            account("b", "b@example.test", extra = ""","encryptionState":"ready","syncStatus":"error","connectedAccountId":"c",
                "connectionHealth":{"status":"needs_reconnect","reason":"missing_scopes"}"""),
            now,
        )
        assertEquals(listOf(MailAccountAction.MAILBOX_SECURITY, MailAccountAction.RETRY_SYNC, MailAccountAction.REAUTHORIZE, MailAccountAction.DISCONNECT), failed.actions)
        assertEquals(MailAccountBadge.REAUTHORIZATION_REQUIRED, failed.badge)
        assertEquals(MailEncryptionMode.PRIVATE, failed.encryption)

        // IMAP cannot re-authorize through a browser; a legacy row has no disconnect.
        val imap = MailAccountsSettings.row(
            account("c", "c@example.test", provider = "imap", extra = ""","encryptionState":"managed","connectionHealth":{"status":"needs_reconnect"}"""),
            now,
        )
        assertEquals(listOf(MailAccountAction.SYNC_NOW), imap.actions)
        assertEquals(MailAccountBadge.NEEDS_RECONNECTION, imap.badge)
        assertNull(imap.connectionId)

        // No sync before the keys exist.
        val setup = MailAccountsSettings.row(account("d", "d@example.test", extra = ""","encryptionState":"none","connectedAccountId":"c""""), now)
        assertEquals(listOf(MailAccountAction.CHOOSE_MAILBOX_PASSWORD, MailAccountAction.DISCONNECT), setup.actions)
        assertEquals(MailAccountBadge.SETUP_NEEDED, setup.badge)

        val stopped = MailAccountsSettings.row(account("e", "e@example.test", extra = ""","encryptionState":"blocked""""), now)
        assertEquals(MailAccountBadge.MAIL_STOPPED, stopped.badge)
        assertTrue(MailAccountAction.RESET_MAILBOX in stopped.actions, "a stopped personal mailbox offers the reset")
        assertFalse(MailAccountAction.RESET_MAILBOX in ok.actions)
    }

    @Test
    fun theResetAsksForItsOwnCodeAndNamesItsRefusals() = kotlinx.coroutines.test.runTest {
        val answer = """{"data":{"accountIds":["m1"],"counts":{"accounts":1,"approvalEventsCleared":0,"approvalEventsDeleted":0,"approvalPayloadsCleared":0,"approvalsCancelled":0,"clientJobs":0,"conversations":0,"drafts":0,"files":0,"identities":0,"messages":0,"threadsDeleted":0,"threadsNeutralised":0,"ticketLinksCleared":0,"wraps":0},"searchDocumentsDeleted":true}}"""
        val server = sh.liaison.core.api.FakeServer { seen ->
            when (seen.path) {
                "/api/auth/totp/step-up" -> json("""{"data":{"sent":true}}""")
                "/api/connections/c1/settings" -> json("""{"data":{"settings":{"imapHost":"imap.example.test","username":"a"}}}""")
                else -> json(answer)
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val client = MailAccountsClient(api)
        assertEquals(MailResetCode.Sent(null), client.requestResetCode())
        assertEquals("mailbox_reset", server.seen("/api/auth/totp/step-up").single().bodyString("purpose"))
        assertEquals(MailResetOutcome.Refused(MailResetProblem.BAD_CODE), client.reset("12"))
        assertTrue(server.seen("/api/mailbox-keys/reset").isEmpty(), "a malformed code is not sent")
        assertEquals(MailResetOutcome.Reset(1), client.reset("123456"))
        assertEquals("123456", server.seen("/api/mailbox-keys/reset").single().bodyString("stepUpCode"))
        assertEquals(mapOf("imapHost" to "imap.example.test", "username" to "a"), client.credentialSettings("c1"))
    }

    @Test
    fun theNextTryIsShownOnlyWhileItIsAhead() {
        val ahead = MailAccountsSettings.row(account("a", "a@example.test", owner = "org", extra = ""","nextRetryAt":"2025-12-05T13:00:00Z""""), now)
        assertEquals("2025-12-05T13:00:00Z", ahead.nextRetryAt)
        val past = MailAccountsSettings.row(account("a", "a@example.test", owner = "org", extra = ""","nextRetryAt":"2025-12-05T11:00:00Z""""), now)
        assertNull(past.nextRetryAt)
        val junk = MailAccountsSettings.row(account("a", "a@example.test", owner = "org", extra = ""","nextRetryAt":"soon""""), now)
        assertNull(junk.nextRetryAt)
    }

    @Test
    fun reauthorizingKeepsTheMailboxOwnershipAndTheDisplayNameIsDroppedWhenItIsTheAddress() {
        val shared = MailAccountsSettings.row(account("s", "s@example.test", owner = "org", extra = ""","displayName":"s@example.test""""), now)
        assertEquals(MailConnectOption.SHARED_GMAIL, MailAccountsSettings.reauthorizeOption(shared))
        assertNull(shared.displayName)
        val mine = MailAccountsSettings.row(account("m", "m@example.test", extra = ""","displayName":"Me""""), now)
        assertEquals(MailConnectOption.GMAIL, MailAccountsSettings.reauthorizeOption(mine))
        assertEquals("Me", mine.displayName)
    }
}
