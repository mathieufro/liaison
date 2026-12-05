// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.ExperimentalTime
import kotlin.time.Instant
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.auth.TokenScopes
import sh.liaison.core.contract.ListMailAccountsDataItem
import sh.liaison.core.contract.ListMailAccountsDataItemConnectionHealthStatus
import sh.liaison.core.contract.ListMailAccountsDataItemEncryptionState
import sh.liaison.core.contract.ToggleAppSkillRequestScope

/** The words beside a mailbox's sync dot (web MailAccounts: last synced, never synced, failed). */
enum class MailSyncLine {
    /** "Last synced <date>" (the row's `lastSyncAt`). */
    SYNCED,

    /** "Syncing…" on a mailbox that never finished a sync. */
    SYNCING,

    /** "Not synced yet". */
    NOT_SYNCED,

    /** "Syncs once the mailbox is set up" (a personal mailbox waiting for its keys). */
    WAITING_FOR_SETUP,

    /** "The last sync did not finish. Liaison tries again on its own." */
    FAILED,
}

/** A warning chip on the row (each app says it with the matching `mail.*` string). */
enum class MailAccountBadge {
    /** `mail.reAuthorizationRequired`: the provider grant lacks scopes. */
    REAUTHORIZATION_REQUIRED,

    /** `mail.needsReconnection`: the provider refused the grant. */
    NEEDS_RECONNECTION,

    /** `mail.encryptionSetupNeeded`: a personal mailbox without its keys yet. */
    SETUP_NEEDED,

    /** `mail.mailStopped`: a personal mailbox whose new mail could not be stored with its keys. */
    MAIL_STOPPED,
}

/** How the mailbox's mail is stored (`mail.encryption.transparent` / `mail.encryption.private`). */
enum class MailEncryptionMode { TRANSPARENT, PRIVATE }

/** What a row offers. */
enum class MailAccountAction {
    /** "Sync Now" (POST /api/mail/accounts/:id/sync). */
    SYNC_NOW,

    /** "Retry Sync": the same route after a failed sync. */
    RETRY_SYNC,

    /** "Re-authorize": the Gmail sign-in again in the system browser; the callback rebinds the account. */
    REAUTHORIZE,

    /** "Disconnect" behind a confirm saying what is deleted. */
    DISCONNECT,
}

/** A connect action of the page: the mail app's connection and whether it is shared with the team. */
enum class MailConnectOption(val connection: String, val shared: Boolean) {
    /** "Connect Gmail". */
    GMAIL(MailAccountsSettings.GMAIL, false),

    /** "Connect IMAP/SMTP". */
    IMAP(MailAccountsSettings.IMAP, false),

    /** "Connect shared Gmail" (mail:accounts:admin). */
    SHARED_GMAIL(MailAccountsSettings.GMAIL, true),

    /** "Connect shared IMAP/SMTP" (mail:accounts:admin). */
    SHARED_IMAP(MailAccountsSettings.IMAP, true),
}

/** One mailbox as the settings page shows it. Nothing secret is ever on it. */
data class MailAccountRow(
    val id: String,
    val address: String,
    val displayName: String?,
    /** `gmail` or `imap`. */
    val provider: String,
    /** An organization-owned mailbox (under "Organization-owned accounts"). */
    val shared: Boolean,
    val encryption: MailEncryptionMode?,
    val line: MailSyncLine,
    val lastSyncAt: String?,
    /** When a failing sync tries again, only while that is still ahead (else null). */
    val nextRetryAt: String?,
    val badge: MailAccountBadge?,
    /** The kernel connection the disconnect removes; null on a legacy row (no disconnect). */
    val connectionId: String?,
    val actions: List<MailAccountAction>,
)

/** The Mail > Your email accounts page (app-settings:mail:accounts). */
data class MailAccountsView(
    val mine: List<MailAccountRow>,
    val shared: List<MailAccountRow>,
    /** "Organization-owned accounts" is shown (mail:accounts:admin). */
    val showShared: Boolean,
    val connectMine: List<MailConnectOption>,
    val connectShared: List<MailConnectOption>,
)

/**
 * The rules of the mail accounts section on both apps (web MailAccounts.tsx): which line, chips
 * and actions a mailbox row gets, what the page offers to connect, and who sees the shared
 * mailboxes. Connecting goes through the generic connect form (`ConnectionsClient`): Gmail in the
 * system browser (D15), IMAP/SMTP with the password in a secure field; disconnecting removes the
 * mailbox's kernel connection.
 */
@OptIn(ExperimentalTime::class)
object MailAccountsSettings {
    const val APP = "mail"
    const val GMAIL = "gmail"
    const val IMAP = "imap"
    const val SECTION = "accounts"
    const val COMPONENT = "MailAccounts"
    const val ADMIN_SCOPE = "mail:accounts:admin"

    /** Whether the person sees and manages the organization's mailboxes. */
    fun canManageShared(scopes: List<String>): Boolean = TokenScopes.granted(ADMIN_SCOPE, scopes)

    /** The page for [accounts] (the server's own list: it filters by the viewer) at [nowMillis]. */
    fun view(accounts: List<ListMailAccountsDataItem>, scopes: List<String>, nowMillis: Long): MailAccountsView {
        val admin = canManageShared(scopes)
        val rows = accounts.map { row(it, nowMillis) }.sortedBy { it.address.lowercase() }
        return MailAccountsView(
            mine = rows.filterNot { it.shared },
            shared = if (admin) rows.filter { it.shared } else emptyList(),
            showShared = admin,
            connectMine = listOf(MailConnectOption.GMAIL, MailConnectOption.IMAP),
            connectShared = if (admin) listOf(MailConnectOption.SHARED_GMAIL, MailConnectOption.SHARED_IMAP) else emptyList(),
        )
    }

    /** One row. */
    fun row(a: ListMailAccountsDataItem, nowMillis: Long): MailAccountRow {
        val personal = a.ownerType == ToggleAppSkillRequestScope.USER
        val state = a.encryptionState
        val setupNeeded = personal && (
            state == ListMailAccountsDataItemEncryptionState.PENDING_ENROLLMENT ||
                state == ListMailAccountsDataItemEncryptionState.PAUSED ||
                state == ListMailAccountsDataItemEncryptionState.NONE
            )
        val stopped = personal && state == ListMailAccountsDataItemEncryptionState.BLOCKED
        val health = a.connectionHealth
        val reconnect = health?.status == ListMailAccountsDataItemConnectionHealthStatus.NEEDS_RECONNECT
        val failed = a.syncStatus == "error" || !a.lastSyncError.isNullOrEmpty()
        val waitingForKeys = state == ListMailAccountsDataItemEncryptionState.PENDING_ENROLLMENT
        val line = when {
            !a.lastSyncError.isNullOrEmpty() -> MailSyncLine.FAILED
            a.lastSyncAt != null && !waitingForKeys -> MailSyncLine.SYNCED
            setupNeeded -> MailSyncLine.WAITING_FOR_SETUP
            a.syncStatus == "syncing" -> MailSyncLine.SYNCING
            else -> MailSyncLine.NOT_SYNCED
        }
        val badge = when {
            reconnect && health?.reason == "missing_scopes" -> MailAccountBadge.REAUTHORIZATION_REQUIRED
            reconnect -> MailAccountBadge.NEEDS_RECONNECTION
            setupNeeded -> MailAccountBadge.SETUP_NEEDED
            stopped -> MailAccountBadge.MAIL_STOPPED
            else -> null
        }
        val actions = buildList {
            // No sync before the keys exist: it would download nothing.
            if (!setupNeeded) add(if (failed) MailAccountAction.RETRY_SYNC else MailAccountAction.SYNC_NOW)
            if (reconnect && a.provider == GMAIL) add(MailAccountAction.REAUTHORIZE)
            if (a.connectedAccountId != null) add(MailAccountAction.DISCONNECT)
        }
        return MailAccountRow(
            id = a.id,
            address = a.emailAddress,
            displayName = a.displayName?.takeIf { it.isNotBlank() && it != a.emailAddress },
            provider = a.provider,
            shared = !personal,
            encryption = when (state) {
                ListMailAccountsDataItemEncryptionState.MANAGED -> MailEncryptionMode.TRANSPARENT
                ListMailAccountsDataItemEncryptionState.READY -> MailEncryptionMode.PRIVATE
                else -> null
            },
            line = line,
            lastSyncAt = a.lastSyncAt,
            nextRetryAt = a.nextRetryAt?.takeIf { at -> millisOf(at)?.let { it > nowMillis } == true },
            badge = badge,
            connectionId = a.connectedAccountId,
            actions = actions,
        )
    }

    /** The connect option that re-authorizes [row] (its Gmail sign-in again, same ownership). */
    fun reauthorizeOption(row: MailAccountRow): MailConnectOption =
        if (row.shared) MailConnectOption.SHARED_GMAIL else MailConnectOption.GMAIL

    private fun millisOf(iso: String): Long? = runCatching { Instant.parse(iso).toEpochMilliseconds() }.getOrNull()
}

/** What a sync request answered. */
sealed interface MailSyncOutcome {
    data object Started : MailSyncOutcome

    /** The server refused it ([message] its words, may be empty: "The sync could not start."). */
    data class Refused(val message: String) : MailSyncOutcome
}

/** The mail accounts section's reads and writes (disconnect goes through `ConnectionsClient.disconnect`). */
class MailAccountsClient(private val api: LiaisonApi) {
    /** The mailboxes the viewer sees (GET /api/mail/accounts). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun accounts(): List<ListMailAccountsDataItem> = api.listMailAccounts()

    /** Sync Now / Retry Sync (POST /api/mail/accounts/:id/sync). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun sync(id: String): MailSyncOutcome = try {
        api.syncMailAccount(id)
        MailSyncOutcome.Started
    } catch (e: ApiError.Http) {
        if (e.status >= 500) throw e
        MailSyncOutcome.Refused(e.serverMessage)
    }
}
