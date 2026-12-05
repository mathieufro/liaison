// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.ExperimentalTime
import kotlin.time.Instant
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.auth.TokenScopes
import sh.liaison.core.contract.EnrollMailboxKeyringDataIdentitiesItemStatus
import sh.liaison.core.contract.ListMailAccountsDataItem
import sh.liaison.core.contract.ListMailAccountsDataItemConnectionHealthStatus
import sh.liaison.core.contract.ListMailAccountsDataItemEncryptionConversion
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

    /**
     * "Turn on this mailbox" (`mail.setUpEncryption`'s card): a personal mailbox waiting for its keys
     * while the person already has a mailbox password; POST /api/mailbox-keys/arm. Without a
     * password the setup chooses one on the device (key generation): not on the phone.
     */
    SET_UP_MAILBOX,

    /** "Make private" behind a confirm: the server re-encrypts a transparent mailbox to the person's key. */
    MAKE_PRIVATE,

    /** "Finish making private": the same route for a move that stopped part way. */
    FINISH_PRIVATE,

    /** "Manage access": who reads an organization-owned mailbox (the `mail:inbox` dimension). */
    MANAGE_ACCESS,

    /** "Edit credentials": a failing organization IMAP mailbox's connect form again (it replaces them). */
    EDIT_CREDENTIALS,
}

/**
 * What the security actions of a personal mailbox depend on besides the row: whether the
 * organization allows private mailboxes (GET /api/mailbox/encryption) and whether the person has
 * a mailbox password already (an active identity in GET /api/mailbox-keys/me). Unknown: neither.
 */
data class MailboxSecurity(val allowPrivate: Boolean, val hasMailboxPassword: Boolean) {
    companion object {
        val UNKNOWN = MailboxSecurity(allowPrivate = false, hasMailboxPassword = false)
    }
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
    fun view(
        accounts: List<ListMailAccountsDataItem>,
        scopes: List<String>,
        nowMillis: Long,
        security: MailboxSecurity = MailboxSecurity.UNKNOWN,
    ): MailAccountsView {
        val admin = canManageShared(scopes)
        val rows = accounts.map { row(it, nowMillis, security) }.sortedBy { it.address.lowercase() }
        return MailAccountsView(
            mine = rows.filterNot { it.shared },
            shared = if (admin) rows.filter { it.shared } else emptyList(),
            showShared = admin,
            connectMine = listOf(MailConnectOption.GMAIL, MailConnectOption.IMAP),
            connectShared = if (admin) listOf(MailConnectOption.SHARED_GMAIL, MailConnectOption.SHARED_IMAP) else emptyList(),
        )
    }

    /** One row. */
    fun row(a: ListMailAccountsDataItem, nowMillis: Long, security: MailboxSecurity = MailboxSecurity.UNKNOWN): MailAccountRow {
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
        val conversion = a.encryptionConversion?.takeIf { it != ListMailAccountsDataItemEncryptionConversion.UNKNOWN }
        val actions = buildList {
            // The keys exist already (another mailbox's, or a grace window that ran out): arm this one.
            if (setupNeeded && security.hasMailboxPassword) add(MailAccountAction.SET_UP_MAILBOX)
            if (personal && security.hasMailboxPassword) {
                if (conversion == ListMailAccountsDataItemEncryptionConversion.TO_PRIVATE) {
                    add(MailAccountAction.FINISH_PRIVATE)
                } else if (conversion == null && state == ListMailAccountsDataItemEncryptionState.MANAGED && security.allowPrivate) {
                    add(MailAccountAction.MAKE_PRIVATE)
                }
            }
            // No sync before the keys exist: it would download nothing.
            if (!setupNeeded) add(if (failed) MailAccountAction.RETRY_SYNC else MailAccountAction.SYNC_NOW)
            if (reconnect && a.provider == GMAIL) add(MailAccountAction.REAUTHORIZE)
            if (!personal && a.provider == IMAP && failed && !reconnect) add(MailAccountAction.EDIT_CREDENTIALS)
            if (!personal) add(MailAccountAction.MANAGE_ACCESS)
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

    /** The connect form "Edit credentials" opens: [row]'s IMAP form with its ownership. */
    fun editCredentialsOption(row: MailAccountRow): MailConnectOption =
        if (row.shared) MailConnectOption.SHARED_IMAP else MailConnectOption.IMAP

    /** The dimension an organization mailbox's readers are granted (value: the mailbox id). */
    const val INBOX_DIMENSION = "mail:inbox"

    private fun millisOf(iso: String): Long? = runCatching { Instant.parse(iso).toEpochMilliseconds() }.getOrNull()
}

/** What a sync request answered. */
sealed interface MailSyncOutcome {
    data object Started : MailSyncOutcome

    /** The server refused it ([message] its words, may be empty: "The sync could not start."). */
    data class Refused(val message: String) : MailSyncOutcome
}

/** What "Turn on this mailbox" answered. */
sealed interface MailSetUpOutcome {
    /** The mailbox is armed to the person's keys; what waited at the provider is fetched. */
    data object TurnedOn : MailSetUpOutcome

    /** No mailbox password yet: choosing one generates keys on a device, which the phone does not do. */
    data object NeedsMailboxPassword : MailSetUpOutcome

    /** The server refused it ([message] its words, may be empty). */
    data class Refused(val message: String) : MailSetUpOutcome
}

/** What "Make private" answered. */
sealed interface MailMakePrivateOutcome {
    /** [items] re-encrypted; [done] false when some are left ("Finish making private" then shows). */
    data class Converted(val items: Long, val done: Boolean) : MailMakePrivateOutcome

    /** No mailbox password yet (see [MailSetUpOutcome.NeedsMailboxPassword]). */
    data object NeedsMailboxPassword : MailMakePrivateOutcome

    /** The server refused it ([message] its words, may be empty). */
    data class Refused(val message: String) : MailMakePrivateOutcome
}

/** The mail accounts section's reads and writes (disconnect goes through `ConnectionsClient.disconnect`). */
class MailAccountsClient(private val api: LiaisonApi) {
    /**
     * What the security actions need (see [MailboxSecurity]). A read that fails leaves its half
     * false: an action is offered only when it is known to work.
     */
    @Throws(CancellationException::class)
    suspend fun security(): MailboxSecurity {
        val allowPrivate = try {
            api.getMailboxEncryptionSettings().allowPrivate
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
        return MailboxSecurity(allowPrivate = allowPrivate, hasMailboxPassword = hasMailboxPassword())
    }

    /** Whether the person has an active mailbox identity (a mailbox password chosen on some device). */
    @Throws(CancellationException::class)
    suspend fun hasMailboxPassword(): Boolean = try {
        api.getMailboxKeyring().identities.any { it.status == EnrollMailboxKeyringDataIdentitiesItemStatus.ACTIVE }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        // A keyring that cannot be read must not wave the setup through.
        false
    }

    /** "Turn on this mailbox" (POST /api/mailbox-keys/arm): only with a mailbox password already chosen. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setUp(): MailSetUpOutcome {
        if (!hasMailboxPassword()) return MailSetUpOutcome.NeedsMailboxPassword
        return try {
            api.armMailboxes()
            MailSetUpOutcome.TurnedOn
        } catch (e: ApiError.Http) {
            if (e.status >= 500) throw e
            MailSetUpOutcome.Refused(e.serverMessage)
        }
    }

    /** "Make private" / "Finish making private" (POST /api/mailbox/encryption/accounts/:id/make-private). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun makePrivate(id: String): MailMakePrivateOutcome {
        if (!hasMailboxPassword()) return MailMakePrivateOutcome.NeedsMailboxPassword
        return try {
            val r = api.makeMailboxPrivate(id)
            MailMakePrivateOutcome.Converted(r.messages + r.drafts + r.conversations + r.files, r.done)
        } catch (e: ApiError.Http) {
            if (e.status >= 500) throw e
            MailMakePrivateOutcome.Refused(e.serverMessage)
        }
    }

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
