// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.you

import sh.liaison.core.api.Timestamps
import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import sh.liaison.core.api.WorkspaceDeletionTiming
import sh.liaison.core.auth.AccountDeletion
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.BodyText

/** The You sections this file draws (opened as `YouSectionRoute(section)`). */
object YouSections {
    const val SERVERS = "servers"
    const val DELETE_ACCOUNT = "deleteAccount"
    const val LICENCES = "licences"
    const val SIDEBAR = "sidebar"
    const val TWO_FACTOR = "twoFactor"
}

/** Test tags of the You screens added for T2.9. */
object YouTags {
    const val SERVERS_ROW = "you.row.servers"
    /** The account's server, its own row under the profile. */
    const val PROFILE_SERVER = "you.profile.server"
    const val APP_SETTINGS_ROW = "you.row.appSettings"
    const val APPS_ROW = "you.row.apps"
    const val SERVERS = "you.servers"
    const val SERVER_ROW = "you.server"
    const val SERVERS_ADD = "you.servers.add"
    const val DELETE_ROW = "you.security.deleteAccount"
    const val TWO_FACTOR = "you.security.twoFactor"
    const val DELETE_SCREEN = "you.deleteAccount"
    const val DELETE_SEND = "you.deleteAccount.send"
    const val DELETE_CODE = "you.deleteAccount.code"
    const val DELETE_USE_PASSWORD = "you.deleteAccount.usePassword"
    const val DELETE_PASSWORD = "you.deleteAccount.password"
    const val DELETE_USE_CODE = "you.deleteAccount.useCode"
    const val DELETE_DEMO = "you.deleteAccount.demoCode"
    const val DELETE_CONFIRM = "you.deleteAccount.confirm"
    const val DELETE_FINAL = "you.deleteAccount.final"
    const val DELETE_FINAL_CANCEL = "you.deleteAccount.finalCancel"
    const val DELETE_ERROR = "you.deleteAccount.error"
    const val DELETE_WORKSPACE_TIMING = "you.deleteAccount.workspaceTiming"
    const val DELETE_LAST_ADMIN = "you.deleteAccount.lastAdmin"
    const val DELETE_ADMINS_FIRST = "you.deleteAccount.adminsFirst"
    const val DELETE_UNAVAILABLE = "you.deleteAccount.unavailable"
    const val DELETED = "you.deleted"
    const val DELETED_DONE = "you.deleted.done"
    const val PRIVACY = "you.about.privacy"
    const val TERMS = "you.about.terms"
    const val LICENCES = "you.about.licences"
    const val LICENCES_SCREEN = "you.licences"
    const val APP_LOCK_UNAVAILABLE = "you.security.appLockUnavailable"

    /** One row of About > Open-source licences. */
    fun licenceRow(name: String) = "you.licence.$name"
}

/**
 * One server row on You > Servers (charter ui:servers): every server this device knows,
 * signed in or not; a signed-out one opens its sign-in.
 */
data class ServerEntry(val origin: String, val label: String, val current: Boolean, val signedIn: Boolean = true)

/** What the added You screens need from the app (not a data class: it carries actions). */
class YouExtras(
    val servers: List<ServerEntry> = emptyList(),
    val onSwitchServer: (String) -> Unit = {},
    val onAddServer: () -> Unit = {},
    /**
     * The deletion flow of one visit of the screen ([flowId], kept across rotation), for
     * the current server, or null when there is none; [saved] restores it after a
     * process death ([DeletionUi.saved]).
     */
    val newDeletion: (flowId: String, saved: List<String>) -> AccountDeletionModel? = { _, _ -> null },
    val onOpenUrl: (String) -> Unit = {},
    /** The user is an org admin on a server with calls: Workspace > Calls shows. */
    val callsSettings: Boolean = false,
    /** The person holds at least one admin section's scope (users, roles, org, usage, system, documents). */
    val adminSections: Boolean = false,
    /** The current server's API, for the settings read and written in place (notifications, sidebar, two-step verification). */
    val api: sh.liaison.core.api.LiaisonApi? = null,
    /** The current server's origin (the sidebar list is kept per server). */
    val origin: String = "",
)

/** The product's public pages, opened in the browser: French ones for a French device. */
object ProductLinks {
    fun privacy(language: String = java.util.Locale.getDefault().language): String = page("privacy", language)

    fun terms(language: String = java.util.Locale.getDefault().language): String = page("terms", language)

    private fun page(name: String, language: String) = if (language == "fr") "https://liaison.sh/fr/$name" else "https://liaison.sh/$name"
}

@Serializable
data class Licence(val name: String, val licence: String, val url: String, val platforms: List<String>)

@Serializable
private data class LicenceFile(val components: List<Licence>)

object Licences {
    private val json = Json { ignoreUnknownKeys = true }

    fun parse(text: String, platform: String = "android"): List<Licence> =
        json.decodeFromString(LicenceFile.serializer(), text).components.filter { platform in it.platforms }

    fun load(context: Context): List<Licence> =
        runCatching { context.assets.open("licences.json").bufferedReader().use { parse(it.readText()) } }.getOrDefault(emptyList())
}

// ---- Servers ---------------------------------------------------------------------------

@Composable
fun ServersSection(extras: YouExtras) {
    Column(Modifier.testTag(YouTags.SERVERS)) {
        for (server in extras.servers) {
            ListItem(
                headlineContent = { Text(server.label) },
                supportingContent = { Text(stringResource(if (server.signedIn) R.string.native_servers_signedIn else R.string.native_servers_signedOut)) },
                trailingContent = if (server.current) {
                    { Text(stringResource(R.string.native_servers_current), color = MaterialTheme.colorScheme.primary) }
                } else {
                    null
                },
                colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
                modifier = Modifier
                    .fillMaxWidth()
                    .semantics { selected = server.current }
                    .clickable(role = Role.Button) { extras.onSwitchServer(server.origin) }
                    .testTag("${YouTags.SERVER_ROW}.${server.label}"),
            )
        }
        Padded { BodyText(stringResource(R.string.native_servers_footer)) }
        Padded { SecondaryButton(stringResource(R.string.native_servers_add), extras.onAddServer, testTag = YouTags.SERVERS_ADD) }
    }
}

// ---- About links and licences ------------------------------------------------------------

@Composable
fun AboutLinks(extras: YouExtras, onSection: (String) -> Unit) {
    HorizontalDivider()
    LinkRow(stringResource(R.string.native_about_privacy), YouTags.PRIVACY) { extras.onOpenUrl(ProductLinks.privacy()) }
    LinkRow(stringResource(R.string.native_about_terms), YouTags.TERMS) { extras.onOpenUrl(ProductLinks.terms()) }
    LinkRow(stringResource(R.string.native_about_licences), YouTags.LICENCES) { onSection(YouSections.LICENCES) }
}

@Composable
fun LicencesSection(licences: List<Licence>, onOpenUrl: (String) -> Unit) {
    Column(Modifier.testTag(YouTags.LICENCES_SCREEN)) {
        Padded { BodyText(stringResource(R.string.native_about_licencesFooter)) }
        for (item in licences) {
            ListItem(
                headlineContent = { Text(item.name) },
                supportingContent = { Text(item.licence) },
                colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
                modifier = Modifier.fillMaxWidth().clickable(role = Role.Button) { onOpenUrl(item.url) }.testTag(YouTags.licenceRow(item.name)),
            )
        }
    }
}

@Composable
private fun LinkRow(title: String, testTag: String, onClick: () -> Unit) {
    ListItem(
        headlineContent = { Text(title) },
        trailingContent = { Icon(AppIcons.ChevronRight, contentDescription = null) },
        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).testTag(testTag),
    )
}

// ---- Security: two-factor state and the deletion row --------------------------------------

@Composable
fun DeleteAccountRow(onClick: () -> Unit) {
    ListItem(
        headlineContent = { Text(stringResource(R.string.native_account_deleteRow), color = MaterialTheme.colorScheme.error) },
        supportingContent = { Text(stringResource(R.string.native_account_deleteHint)) },
        trailingContent = { Icon(AppIcons.ChevronRight, contentDescription = null) },
        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).testTag(YouTags.DELETE_ROW),
    )
}

// ---- Delete my account (charter ui:account-delete) ------------------------------------------

@Composable
fun AccountDeletionSection(model: AccountDeletionModel) {
    val ui by model.state.collectAsState()
    var confirming by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.testTag(YouTags.DELETE_SCREEN), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (ui.step == DeletionStep.LAST_ADMIN) {
            Padded { Text(stringResource(R.string.native_account_lastAdminTitle), style = MaterialTheme.typography.titleMedium) }
            Padded { BodyText(stringResource(R.string.native_account_lastAdminBody), Modifier.testTag(YouTags.DELETE_LAST_ADMIN)) }
            return@Column
        }
        if (ui.mode == DeletionMode.WORKSPACE) {
            Padded { Text(stringResource(R.string.native_account_workspaceTitle), style = MaterialTheme.typography.titleMedium) }
            Padded { BodyText(stringResource(R.string.native_account_workspaceIntro)) }
            Padded { BodyText(timingText(ui.workspaceTiming), Modifier.testTag(YouTags.DELETE_WORKSPACE_TIMING)) }
        } else {
            Heading(stringResource(R.string.kernel_deleteAccount_deletedHeading))
            Padded { BodyText(stringResource(R.string.kernel_deleteAccount_deleted)) }
            // The last admin learns it here, before a code is sent for nothing.
            Padded { BodyText(stringResource(R.string.native_account_adminsFirst), Modifier.testTag(YouTags.DELETE_ADMINS_FIRST)) }
            Heading(stringResource(R.string.kernel_deleteAccount_staysHeading))
            Padded { BodyText(stringResource(R.string.kernel_deleteAccount_stays)) }
            Padded { BodyText(stringResource(R.string.kernel_deleteAccount_otherOrgs)) }
        }
        if (ui.step == DeletionStep.INTRO) {
            Padded { BodyText(stringResource(R.string.kernel_deleteAccount_codeStep)) }
            Padded { PrimaryButton(stringResource(R.string.kernel_deleteAccount_sendCode), model::sendCode, enabled = !ui.working, testTag = YouTags.DELETE_SEND) }
            // Only for an account that may confirm with its password: never a password field otherwise.
            if (model.passwordOffered) {
                Padded {
                    SecondaryButton(
                        stringResource(R.string.kernel_deleteAccount_usePassword),
                        model::usePassword,
                        enabled = !ui.working,
                        testTag = YouTags.DELETE_USE_PASSWORD,
                    )
                }
            }
        } else if (ui.step == DeletionStep.PASSWORD) {
            Padded { BodyText(stringResource(R.string.kernel_deleteAccount_passwordStep)) }
            Padded {
                OutlinedTextField(
                    value = ui.password,
                    onValueChange = model::setPassword,
                    label = { Text(stringResource(R.string.kernel_deleteAccount_passwordLabel)) },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    modifier = Modifier.fillMaxWidth().testTag(YouTags.DELETE_PASSWORD),
                )
            }
            Padded {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PrimaryButton(stringResource(confirmLabel(ui.mode)), { confirming = true }, enabled = ui.canDelete, testTag = YouTags.DELETE_CONFIRM)
                }
            }
            Padded {
                SecondaryButton(
                    stringResource(R.string.kernel_deleteAccount_useCode),
                    model::useCode,
                    enabled = !ui.working,
                    testTag = YouTags.DELETE_USE_CODE,
                )
            }
        } else {
            Padded {
                BodyText(if (model.email.isBlank()) stringResource(R.string.kernel_deleteAccount_codeSent) else stringResource(R.string.native_account_codeSentTo, model.email))
            }
            ui.demoCode?.let { Padded { BodyText(stringResource(R.string.kernel_deleteAccount_demoCode, it), Modifier.testTag(YouTags.DELETE_DEMO)) } }
            Padded {
                OutlinedTextField(
                    value = ui.code,
                    onValueChange = model::setCode,
                    label = { Text(stringResource(R.string.kernel_deleteAccount_codeLabel)) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    modifier = Modifier.fillMaxWidth().testTag(YouTags.DELETE_CODE),
                )
            }
            Padded {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PrimaryButton(stringResource(confirmLabel(ui.mode)), { confirming = true }, enabled = ui.canDelete, testTag = YouTags.DELETE_CONFIRM)
                }
            }
            Padded { SecondaryButton(stringResource(R.string.kernel_deleteAccount_resend), model::sendCode, enabled = !ui.working) }
        }
        ui.error?.let {
            Padded { Text(stringResource(it), color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(YouTags.DELETE_ERROR)) }
        }
    }
    if (confirming) {
        val workspace = ui.mode == DeletionMode.WORKSPACE
        LiaisonAlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(if (workspace) R.string.native_account_workspaceFinalTitle else R.string.native_account_finalTitle)) },
            text = { Text(if (workspace) timingText(ui.workspaceTiming) else stringResource(R.string.native_account_finalBody, model.host)) },
            confirmButton = {
                TextButton(onClick = {
                    confirming = false
                    model.delete()
                }, modifier = Modifier.testTag(YouTags.DELETE_FINAL)) { Text(stringResource(confirmLabel(ui.mode)), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirming = false }, modifier = Modifier.testTag(YouTags.DELETE_FINAL_CANCEL)) {
                    Text(stringResource(R.string.kernel_deleteAccount_cancel))
                }
            },
        )
    }
}

/**
 * What deleting the workspace means on this server, as the server stated it. A server
 * that does not say gets the "at once" sentence: never a promised delay.
 */
@Composable
private fun timingText(timing: WorkspaceDeletionTiming?): String = when (timing) {
    is WorkspaceDeletionTiming.Deferred -> pluralStringResource(R.plurals.native_account_workspaceWhenDeferred, timing.afterDays, timing.afterDays)
    WorkspaceDeletionTiming.Immediate, null -> stringResource(R.string.native_account_workspaceWhenSelfHosted)
}

private fun confirmLabel(mode: DeletionMode) =
    if (mode == DeletionMode.WORKSPACE) R.string.native_account_workspaceConfirm else R.string.kernel_deleteAccount_confirm

/** Shown over sign-in once the account is gone: what happened, and when the workspace goes. */
@Composable
fun DeletionDoneDialog(notice: DeletionNotice, onDone: () -> Unit) {
    BackHandler(onBack = onDone)
    LiaisonAlertDialog(
        onDismissRequest = onDone,
        modifier = Modifier.testTag(YouTags.DELETED),
        // A closed workspace is not a deleted account yet: the title says what happened.
        title = {
            val closed = notice.outcome is AccountDeletion.WorkspaceClosed
            Text(stringResource(if (closed) R.string.native_account_doneClosedTitle else R.string.native_account_doneTitle))
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.native_account_doneBody, notice.host))
                when (val outcome = notice.outcome) {
                    is AccountDeletion.WorkspaceClosed ->
                        Text(stringResource(R.string.native_account_doneWorkspaceClosed, formatDate(outcome.deleteAfter)))
                    AccountDeletion.WorkspaceDeleting -> Text(stringResource(R.string.native_account_doneWorkspaceDeleting))
                    AccountDeletion.AccountDeleted -> Unit
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDone, modifier = Modifier.testTag(YouTags.DELETED_DONE)) { Text(stringResource(R.string.kernel_done)) }
        },
    )
}

/** The server's `deleteAfter` (ISO 8601) as a long date, or the text itself when it does not parse. */
fun formatDate(iso: String): String =
    runCatching {
        DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG).format(Instant.ofEpochMilli(Timestamps.epochMs(iso)!!).atZone(ZoneId.systemDefault()))
    }.getOrDefault(iso)

@Composable
private fun Heading(text: String) {
    Padded { Text(text, style = MaterialTheme.typography.titleSmall) }
}

@Composable
internal fun Padded(content: @Composable () -> Unit) {
    Row(Modifier.padding(horizontal = 16.dp)) { content() }
}
