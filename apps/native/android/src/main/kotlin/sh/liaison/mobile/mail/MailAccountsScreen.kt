// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import sh.liaison.core.connections.RemoveOutcome
import sh.liaison.core.contract.ListMailAccountsDataItem
import sh.liaison.core.mail.MailAccountAction
import sh.liaison.core.mail.MailAccountBadge
import sh.liaison.core.mail.MailAccountRow
import sh.liaison.core.mail.MailAccountsClient
import sh.liaison.core.mail.MailAccountsSettings
import sh.liaison.core.mail.MailAccountsView
import sh.liaison.core.mail.MailConnectOption
import sh.liaison.core.mail.MailEncryptionMode
import sh.liaison.core.mail.MailMakePrivateOutcome
import sh.liaison.core.mail.MailSetUpOutcome
import sh.liaison.core.mail.MailboxSecurity
import sh.liaison.core.mail.MailSyncLine
import sh.liaison.core.mail.MailSyncOutcome
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.appsettings.ConfirmDialog
import sh.liaison.mobile.connections.ConnectAccountRoute
import sh.liaison.mobile.connections.ConnectionsDeps
import sh.liaison.mobile.connections.Load
import sh.liaison.mobile.connections.Loaded
import sh.liaison.mobile.connections.Notice
import sh.liaison.mobile.connections.Noticed
import sh.liaison.mobile.connections.loadInto
import sh.liaison.mobile.connections.write
import sh.liaison.mobile.shell.TabPage

/** Mail > Your email accounts, natively (app-settings:mail:accounts). */
@Serializable data object MailAccountsRoute

object MailAccountsTags {
    const val SCREEN = "mail-accounts"
    const val CONNECT = "mail-accounts.connect"
    const val SHARED = "mail-accounts.shared"
    const val LIST = "mail-accounts.list"
    const val DISCONNECT_DIALOG = "mail-account-disconnect-dialog"
    const val MAKE_PRIVATE_DIALOG = "mail-account-make-private-dialog"

    fun row(id: String) = "mail-account.$id"
    fun connect(o: MailConnectOption) = "$CONNECT.${o.name.lowercase()}"
    fun action(id: String, a: MailAccountAction) = "${row(id)}.${a.name.lowercase()}"
}

/** The page's state: the server's rows and the scopes they are read with. */
data class MailAccountsState(
    val accounts: Load<List<ListMailAccountsDataItem>> = Load(),
    val scopes: List<String> = emptyList(),
    val busy: Boolean = false,
    val security: MailboxSecurity = MailboxSecurity.UNKNOWN,
) {
    fun view(nowMillis: Long): MailAccountsView? = accounts.value?.let { MailAccountsSettings.view(it, scopes, nowMillis, security) }
}

/** Reads the mailboxes, syncs one, disconnects one (its kernel connection). Connecting is the connect form's. */
class MailAccountsModel(
    private val deps: ConnectionsDeps,
    private val mail: MailAccountsClient,
    private val scope: CoroutineScope,
    private val notify: (Notice) -> Unit,
) {
    private val accounts = MutableStateFlow(Load<List<ListMailAccountsDataItem>>())
    private val _state = MutableStateFlow(MailAccountsState())
    val state: StateFlow<MailAccountsState> = _state.asStateFlow()
    private val busy = MutableStateFlow(false)

    fun start() {
        scope.launch {
            val scopes = runCatching { deps.scopes() }.getOrDefault(emptyList())
            _state.update { it.copy(scopes = scopes) }
            loadInto(deps, accounts, null, null) { mail.accounts() }
            val security = if (deps.offline()) _state.value.security else mail.security()
            _state.update { it.copy(accounts = accounts.value, security = security) }
        }
    }

    /** "Turn on this mailbox": arms it to the mailbox password the person already has. */
    fun setUp() = scope.write(deps, notify, busy) {
        when (val r = mail.setUp()) {
            MailSetUpOutcome.TurnedOn -> start()
            MailSetUpOutcome.NeedsMailboxPassword -> {
                notify(Notice.Text(R.string.kernel_mailboxEncryption_setupCard_turnOnFailed))
                start()
            }
            is MailSetUpOutcome.Refused ->
                notify(if (r.message.isBlank()) Notice.Text(R.string.kernel_mailboxEncryption_setupCard_turnOnFailed) else Notice.Server(r.message))
        }
    }

    /** "Make private" / "Finish making private": the server re-encrypts it to the person's key. */
    fun makePrivate(row: MailAccountRow) = scope.write(deps, notify, busy) {
        when (val r = mail.makePrivate(row.id)) {
            is MailMakePrivateOutcome.Converted -> notify(Notice.Text(R.string.mail_encryption_converted, listOf(r.items.toString())))
            MailMakePrivateOutcome.NeedsMailboxPassword -> notify(Notice.Text(R.string.native_mail_actionFailed))
            is MailMakePrivateOutcome.Refused ->
                notify(if (r.message.isBlank()) Notice.Text(R.string.native_mail_actionFailed) else Notice.Text(R.string.mail_encryption_failed, listOf(r.message)))
        }
        start()
    }

    fun sync(row: MailAccountRow) = scope.write(deps, notify, busy) {
        when (val r = mail.sync(row.id)) {
            MailSyncOutcome.Started -> start()
            is MailSyncOutcome.Refused ->
                notify(if (r.message.isBlank()) Notice.Text(R.string.mail_syncFailed) else Notice.Server(r.message))
        }
    }

    fun disconnect(row: MailAccountRow) {
        val id = row.connectionId ?: return
        scope.write(deps, notify, busy) {
            when (val r = deps.client.disconnect(id)) {
                RemoveOutcome.Removed -> start()
                is RemoveOutcome.Refused -> notify(Notice.Server(r.message))
            }
        }
    }
}

/** The page over the live workspace; Connect pushes the generic connect form of the mail app's connection. */
@Composable
fun MailAccountsHost(workspace: WorkspaceModel, nav: NavController, offline: () -> Boolean) {
    val context: Context = LocalContext.current
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val accountsClient = remember(workspace) { MailAccountsClient(workspace.connection.api) }
        val model = remember(workspace) {
            MailAccountsModel(ConnectionsDeps.of(workspace, offline, context), accountsClient, scope, notify)
        }
        var resetting by remember { mutableStateOf<MailAccountRow?>(null) }
        resetting?.let { row ->
            MailboxResetDialog(accountsClient, row, onDismiss = { resetting = null }, onDone = { resetting = null; model.start() })
        }
        // The mailbox password chosen on this phone (setup, or before making a mailbox private).
        var enrolling by remember { mutableStateOf<Pair<MailAccountRow, Boolean>?>(null) }
        enrolling?.let { (row, thenPrivate) ->
            MailboxEnrollmentSheet(
                workspace,
                row.address,
                onDone = {
                    enrolling = null
                    if (thenPrivate) model.makePrivate(row) else model.start()
                },
                onDismiss = { enrolling = null; model.start() },
            )
        }
        var transparent by remember { mutableStateOf<Pair<MailAccountRow, Boolean>?>(null) }
        var unlockingForMove by remember { mutableStateOf(false) }
        transparent?.let { (row, resume) ->
            MakeTransparentDialog(
                workspace, row, resume,
                onUnlock = { unlockingForMove = true },
                onDismiss = { transparent = null; model.start() },
                onDone = { transparent = null; model.start() },
            )
        }
        if (unlockingForMove) MailboxUnlockFor(workspace) { unlockingForMove = false }
        // Back from the connect form (or the browser): read the list again.
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        MailAccountsScreen(
            state = state,
            offline = offline(),
            nowMillis = System.currentTimeMillis(),
            onBack = { nav.popBackStack() },
            onRetry = model::start,
            onConnect = { o -> nav.navigate(ConnectAccountRoute(MailAccountsSettings.APP, o.connection, org = o.shared)) },
            onAction = { row, a ->
                when (a) {
                    MailAccountAction.SYNC_NOW, MailAccountAction.RETRY_SYNC -> model.sync(row)
                    MailAccountAction.REAUTHORIZE -> {
                        val o = MailAccountsSettings.reauthorizeOption(row)
                        nav.navigate(ConnectAccountRoute(MailAccountsSettings.APP, o.connection, org = o.shared))
                    }
                    MailAccountAction.DISCONNECT -> model.disconnect(row)
                    MailAccountAction.SET_UP_MAILBOX -> model.setUp()
                    MailAccountAction.CHOOSE_MAILBOX_PASSWORD -> enrolling = row to false
                    MailAccountAction.MAKE_PRIVATE, MailAccountAction.FINISH_PRIVATE ->
                        if (model.state.value.security.hasMailboxPassword) model.makePrivate(row) else enrolling = row to true
                    MailAccountAction.MAKE_TRANSPARENT -> transparent = row to false
                    MailAccountAction.FINISH_TRANSPARENT -> transparent = row to true
                    MailAccountAction.MAILBOX_SECURITY -> nav.navigate(MailboxSecurityRoute(row.id, row.address))
                    MailAccountAction.MANAGE_ACCESS -> nav.navigate(MailboxAccessRoute(row.id, row.address))
                    MailAccountAction.EDIT_CREDENTIALS -> {
                        val o = MailAccountsSettings.editCredentialsOption(row)
                        // The form opens with what the account stores (never the password).
                        nav.navigate(ConnectAccountRoute(MailAccountsSettings.APP, o.connection, org = o.shared, prefillFrom = row.connectionId, prefillEmail = row.address))
                    }
                    MailAccountAction.RESET_MAILBOX -> resetting = row
                }
            },
        )
    }
}

/**
 * Mail > Your email accounts (web MailAccounts): the section title, description and "Just you"
 * badge; one row per mailbox with its chips, sync line and actions (Sync Now / Retry Sync,
 * Re-authorize, Disconnect behind a confirm saying what is deleted); Connect Gmail (system
 * browser) and Connect IMAP/SMTP; "Organization-owned accounts" with mail:accounts:admin only.
 */
@Composable
fun MailAccountsScreen(
    state: MailAccountsState,
    offline: Boolean,
    nowMillis: Long,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onConnect: (MailConnectOption) -> Unit,
    onAction: (MailAccountRow, MailAccountAction) -> Unit,
) {
    var confirm by remember { mutableStateOf<MailAccountRow?>(null) }
    var confirmPrivate by remember { mutableStateOf<MailAccountRow?>(null) }
    TabPage(stringResource(R.string.mail_settingsPage_accounts_title), offline, MailAccountsTags.SCREEN, onBack = onBack) {
        Loaded(state.accounts, onRetry) { _ ->
            val view = state.view(nowMillis) ?: return@Loaded
            LazyColumn(Modifier.fillMaxSize().testTag(MailAccountsTags.LIST)) {
                item(key = "header") {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(stringResource(R.string.mail_settingsPage_accounts_title), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f, fill = false))
                            Chip(stringResource(R.string.kernel_settingsPage_justYou))
                        }
                        Text(stringResource(R.string.mail_settingsPage_accounts_description), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                items(view.mine, key = { "m-${it.id}" }) { row -> AccountRow(row, onAction, { confirmPrivate = it }) { confirm = it } }
                item(key = "connect") { ConnectButtons(view.connectMine, onConnect) }
                if (view.showShared) {
                    item(key = "shared") {
                        Column(Modifier.padding(16.dp).testTag(MailAccountsTags.SHARED)) {
                            Text(stringResource(R.string.mail_organizationOwnedAccounts), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
                            Text(stringResource(R.string.mail_visibleOnlyToMailAdministrators), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    items(view.shared, key = { "s-${it.id}" }) { row -> AccountRow(row, onAction, { confirmPrivate = it }) { confirm = it } }
                    item(key = "connectShared") { ConnectButtons(view.connectShared, onConnect) }
                }
            }
        }
    }
    confirm?.let { row ->
        ConfirmDialog(
            title = stringResource(R.string.native_appSettings_disconnectTitle, row.address),
            body = stringResource(R.string.mail_disconnectConfirmBody),
            action = stringResource(R.string.kernel_common_disconnect),
            testTag = MailAccountsTags.DISCONNECT_DIALOG,
            onConfirm = {
                confirm = null
                onAction(row, MailAccountAction.DISCONNECT)
            },
            onDismiss = { confirm = null },
        )
    }
    confirmPrivate?.let { row ->
        ConfirmDialog(
            title = row.address,
            body = stringResource(R.string.mail_encryption_makePrivateConfirm),
            action = stringResource(R.string.mail_encryption_makePrivate),
            testTag = MailAccountsTags.MAKE_PRIVATE_DIALOG,
            onConfirm = {
                confirmPrivate = null
                onAction(row, MailAccountAction.MAKE_PRIVATE)
            },
            onDismiss = { confirmPrivate = null },
        )
    }
}

@Composable
private fun Chip(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.labelSmall,
        modifier = Modifier.background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 2.dp),
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AccountRow(
    row: MailAccountRow,
    onAction: (MailAccountRow, MailAccountAction) -> Unit,
    onMakePrivate: (MailAccountRow) -> Unit,
    onDisconnect: (MailAccountRow) -> Unit,
) {
    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag(MailAccountsTags.row(row.id)), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(row.address, style = MaterialTheme.typography.bodyLarge)
        row.displayName?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (!row.shared) Chip(stringResource(R.string.mail_personal))
            row.encryption?.let {
                Chip(stringResource(if (it == MailEncryptionMode.PRIVATE) R.string.mail_encryption_private else R.string.mail_encryption_transparent))
            }
            row.badge?.let { Chip(stringResource(badgeText(it))) }
        }
        Text(syncLine(row), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(MailAccountsTags.row(row.id) + ".line"))
        row.nextRetryAt?.let { Text(stringResource(R.string.mail_syncPausedUntil, shortTime(it)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        FlowRow {
            row.actions.forEach { a ->
                TextButton(
                    onClick = {
                        when (a) {
                            MailAccountAction.DISCONNECT -> onDisconnect(row)
                            MailAccountAction.MAKE_PRIVATE -> onMakePrivate(row)
                            else -> onAction(row, a)
                        }
                    },
                    modifier = Modifier.testTag(MailAccountsTags.action(row.id, a)),
                ) { Text(stringResource(actionText(a))) }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ConnectButtons(options: List<MailConnectOption>, onConnect: (MailConnectOption) -> Unit) {
    FlowRow(Modifier.padding(horizontal = 8.dp)) {
        options.forEach { o ->
            TextButton(onClick = { onConnect(o) }, modifier = Modifier.testTag(MailAccountsTags.connect(o))) { Text(stringResource(connectText(o))) }
        }
    }
}

@Composable
private fun syncLine(row: MailAccountRow): String = when (row.line) {
    MailSyncLine.SYNCED -> stringResource(R.string.mail_lastSynced) + " " + (row.lastSyncAt?.let(::mediumDateTime) ?: "")
    MailSyncLine.SYNCING -> stringResource(R.string.mail_syncState_syncing)
    MailSyncLine.NOT_SYNCED -> stringResource(R.string.mail_syncState_notYet)
    MailSyncLine.WAITING_FOR_SETUP -> stringResource(R.string.mail_syncState_waitingForSetup)
    MailSyncLine.FAILED -> stringResource(R.string.mail_lastSyncFailed)
}

private fun badgeText(b: MailAccountBadge): Int = when (b) {
    MailAccountBadge.REAUTHORIZATION_REQUIRED -> R.string.mail_reAuthorizationRequired
    MailAccountBadge.NEEDS_RECONNECTION -> R.string.mail_needsReconnection
    MailAccountBadge.SETUP_NEEDED -> R.string.mail_encryptionSetupNeeded
    MailAccountBadge.MAIL_STOPPED -> R.string.mail_mailStopped
}

private fun actionText(a: MailAccountAction): Int = when (a) {
    MailAccountAction.SYNC_NOW -> R.string.mail_syncNow
    MailAccountAction.RETRY_SYNC -> R.string.mail_retrySync
    MailAccountAction.REAUTHORIZE -> R.string.mail_reAuthorize
    MailAccountAction.DISCONNECT -> R.string.kernel_common_disconnect
    MailAccountAction.SET_UP_MAILBOX -> R.string.kernel_mailboxEncryption_setupCard_turnOn
    MailAccountAction.CHOOSE_MAILBOX_PASSWORD -> R.string.kernel_mailboxEncryption_enrollment_begin
    MailAccountAction.MAKE_TRANSPARENT -> R.string.mail_encryption_makeTransparent
    MailAccountAction.FINISH_TRANSPARENT -> R.string.mail_encryption_finishTransparent
    MailAccountAction.MAILBOX_SECURITY -> R.string.mail_mailboxSecurity
    MailAccountAction.MAKE_PRIVATE -> R.string.mail_encryption_makePrivate
    MailAccountAction.FINISH_PRIVATE -> R.string.mail_encryption_finishPrivate
    MailAccountAction.MANAGE_ACCESS -> R.string.mail_manageAccess
    MailAccountAction.EDIT_CREDENTIALS -> R.string.mail_editCredentials
    MailAccountAction.RESET_MAILBOX -> R.string.mail_resetMailbox
}

private fun connectText(o: MailConnectOption): Int = when (o) {
    MailConnectOption.GMAIL -> R.string.mail_connectGmail
    MailConnectOption.IMAP -> R.string.mail_connectImapSmtp
    MailConnectOption.SHARED_GMAIL -> R.string.mail_connectSharedGmail
    MailConnectOption.SHARED_IMAP -> R.string.mail_connectSharedImapSmtp
}

private fun mediumDateTime(iso: String): String = runCatching {
    DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(Instant.parse(iso))
}.getOrDefault("")

private fun shortTime(iso: String): String = runCatching {
    DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(Instant.parse(iso))
}.getOrDefault(iso)
