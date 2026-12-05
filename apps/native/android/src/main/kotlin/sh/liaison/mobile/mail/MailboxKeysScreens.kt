// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import android.app.Activity
import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import java.net.URI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import sh.liaison.core.mail.MailAccountRow
import sh.liaison.core.mail.MailResetCode
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mail.MailboxEnrollmentDraft
import sh.liaison.core.mail.MailboxEnrollmentProblem
import sh.liaison.core.mail.MailboxEnrollmentRefusal
import sh.liaison.core.mail.MailboxKeyChange
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.core.mail.MailboxTransparentMove
import sh.liaison.core.mail.MailboxUnlockOption
import sh.liaison.core.mail.MakeTransparentOutcome
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.mobile.R
import sh.liaison.mobile.agent.activity
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.shell.TabPage

// The mailbox's keys on Android: the setup (web MailboxEnrollment), the security page
// (MailboxSecuritySettings: change the password, add or remove a passkey, reset), the set-password
// step after a passkey-only unlock (MailboxUnlock), and the move to transparent (MailAccounts). The
// keys are made, wrapped and opened by the shared core; these screens only ask for the secrets and
// say what happened. Every password field is secure, keeps nothing once handed over, and runs in a
// secure window (no screenshot, a blank app-switcher card).

object MailboxKeysTags {
    const val ENROLL_SHEET = "mailbox-enrollment"
    const val ENROLL_PASSWORD = "mailbox-enrollment.password"
    const val ENROLL_PASSWORD_AGAIN = "mailbox-enrollment.password-again"
    const val ENROLL_ACCEPT = "mailbox-enrollment.accept"
    const val ENROLL_ADD_PASSKEY = "mailbox-enrollment.add-passkey"
    const val ENROLL_SKIP_PASSKEY = "mailbox-enrollment.skip-passkey"
    const val ENROLL_ERROR = "mailbox-enrollment.error"
    const val ENROLL_DONE = "mailbox-enrollment.done"
    const val ENROLL_CLOSE = "mailbox-enrollment.close"
    const val SECURITY = "mailbox-security"
    const val SECURITY_METHODS = "mailbox-security.unlock-methods"
    const val SECURITY_CHANGE = "mailbox-security.change-password"
    const val SECURITY_CURRENT = "mailbox-security.current-password"
    const val SECURITY_NEW = "mailbox-security.new-password"
    const val SECURITY_NEW_AGAIN = "mailbox-security.new-password-again"
    const val SECURITY_SAVE = "mailbox-security.save-password"
    const val SECURITY_ADD_PASSKEY = "mailbox-security.add-passkey"
    const val SECURITY_RESET = "mailbox-security.reset"
    const val SECURITY_NOTICE = "mailbox-security.notice"
    const val SET_PASSWORD_SHEET = "mailbox-set-password"
    const val TRANSPARENT_DIALOG = "mail-account-mode-switch"
    const val TRANSPARENT_SEND_CODE = "mail-account-mode-switch-send-code"
    const val TRANSPARENT_CODE = "mail-account-mode-switch-code"
    const val TRANSPARENT_CONFIRM = "mail-account-mode-switch-confirm"
    const val TRANSPARENT_UNLOCK = "mail-account-mode-switch-unlock"

    fun removePasskey(wrapId: String) = "mailbox-security.remove-passkey.$wrapId"
}

/** A secure password field that offers no suggestion and keeps no copy beyond the screen's state. */
@Composable
private fun SecretField(value: String, onChange: (String) -> Unit, label: String, tag: String, enabled: Boolean, newPassword: Boolean) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(label) },
        singleLine = true,
        enabled = enabled,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth().testTag(tag).semantics { contentType = if (newPassword) ContentType.NewPassword else ContentType.Password },
    )
}

@Composable
private fun Working() {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CircularProgressIndicator(Modifier.padding(2.dp))
        Text(stringResource(R.string.kernel_mailboxEncryption_unlock_stillWorking), style = MaterialTheme.typography.bodySmall)
    }
}

private fun problemText(p: MailboxEnrollmentProblem): Int = when (p) {
    MailboxEnrollmentProblem.ALREADY_SET_UP -> R.string.kernel_mailboxEncryption_enrollment_existingKeyring
    MailboxEnrollmentProblem.EMPTY -> R.string.kernel_mailboxEncryption_enrollment_emptyPassword
    MailboxEnrollmentProblem.TOO_SHORT -> R.string.kernel_mailboxEncryption_enrollment_passwordTooShort
    MailboxEnrollmentProblem.TOO_COMMON -> R.string.kernel_mailboxEncryption_enrollment_passwordTooCommon
    MailboxEnrollmentProblem.UNAVAILABLE -> R.string.kernel_mailboxEncryption_enrollment_saveFailed
}

private fun changeText(c: MailboxKeyChange, notSaved: Int): Int = when (c) {
    MailboxKeyChange.DONE -> R.string.kernel_mailboxEncryption_security_passwordChanged
    MailboxKeyChange.CURRENT_WRONG -> R.string.kernel_mailboxEncryption_security_currentPasswordWrong
    MailboxKeyChange.EMPTY -> R.string.kernel_mailboxEncryption_enrollment_emptyPassword
    MailboxKeyChange.TOO_SHORT -> R.string.kernel_mailboxEncryption_enrollment_passwordTooShort
    MailboxKeyChange.TOO_COMMON -> R.string.kernel_mailboxEncryption_enrollment_passwordTooCommon
    MailboxKeyChange.PASSKEY_CANCELLED -> R.string.kernel_mailboxEncryption_unlock_passkeyNotSaved
    MailboxKeyChange.PASSKEY_NO_PRF -> R.string.kernel_mailboxEncryption_unlock_passkeyNoSecret
    MailboxKeyChange.FAILED -> notSaved
}

/**
 * A sheet or dialog is a window of its own: its test tags become resource ids only when its own
 * root says so (the app's root sets it for the main window).
 */
@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
internal fun Modifier.sheetTags(): Modifier = semantics { testTagsAsResourceId = true }

private fun rpIdOf(workspace: WorkspaceModel): String = runCatching { URI(workspace.server.origin).host }.getOrNull().orEmpty()

/** The platform half of adding a passkey: register with PRF, then evaluate it under the core's salt. */
private suspend fun passkeyCeremony(activity: Activity?, workspace: WorkspaceModel, userName: String, salt: String) =
    (activity ?: error("no activity")).let { MailboxPasskey(it, rpIdOf(workspace)).register(workspace.mailboxUserId(), userName, salt) }

private fun WorkspaceModel.mailboxUserId(): String = profile.value?.userId ?: connection.sessionScope.value?.userId.orEmpty()

/**
 * "Choose a password for your mail" (web MailboxEnrollment): the password twice and the strength
 * check, then the passkey offer, then "Your mailbox is ready." The keys are made on this phone;
 * nothing is sent until the end, and closing the sheet before it drops everything.
 */
@Composable
fun MailboxEnrollmentSheet(workspace: WorkspaceModel, address: String, onDone: () -> Unit, onDismiss: () -> Unit) {
    MailSecureWindow()
    val controller = workspace.mailbox
    val scope = rememberCoroutineScope()
    val activity = LocalContext.current.activity()
    var password by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }
    var draft by remember { mutableStateOf<MailboxEnrollmentDraft?>(null) }
    var done by remember { mutableStateOf(false) }
    LaunchedEffect(controller) { controller.load() }
    // Leaving before the end drops the keys made so far.
    DisposableEffect(Unit) { onDispose { draft?.discard() } }

    fun finish(d: MailboxEnrollmentDraft) {
        busy = true
        scope.launch {
            val saved = controller.finishEnrollment(d)
            draft = null
            busy = false
            if (saved) done = true else error = R.string.kernel_mailboxEncryption_enrollment_saveFailed
        }
    }

    LiaisonBottomSheet(onDismissRequest = { if (!busy) (if (done) onDone() else onDismiss()) }, modifier = Modifier.testTag(MailboxKeysTags.ENROLL_SHEET)) {
        Column(Modifier.sheetTags().padding(16.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            when {
                done -> {
                    Text(stringResource(R.string.kernel_mailboxEncryption_enrollment_done), style = MaterialTheme.typography.titleMedium, modifier = Modifier.testTag(MailboxKeysTags.ENROLL_DONE))
                    Button(onClick = onDone, modifier = Modifier.fillMaxWidth().testTag(MailboxKeysTags.ENROLL_CLOSE)) { Text(stringResource(R.string.native_mail_dismiss)) }
                }
                draft != null -> {
                    Text(stringResource(R.string.kernel_mailboxEncryption_enrollment_passkeyOffer), style = MaterialTheme.typography.titleMedium)
                    Text(stringResource(R.string.kernel_mailboxEncryption_enrollment_passkeyPrompts), style = MaterialTheme.typography.bodyMedium)
                    Button(
                        enabled = !busy,
                        onClick = {
                            val d = draft ?: return@Button
                            busy = true
                            error = null
                            scope.launch {
                                val salt = controller.freshPasskeySalt()
                                val result = try {
                                    passkeyCeremony(activity, workspace, address, salt)
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Exception) {
                                    error = R.string.kernel_mailboxEncryption_enrollment_passkeyIncomplete
                                    busy = false
                                    return@launch
                                }
                                if (result == null || !controller.addPasskeyToDraft(d, result.prfSecretBase64, result.credentialIdBase64, salt)) {
                                    error = R.string.kernel_mailboxEncryption_enrollment_passkeyNoSecret
                                    busy = false
                                    return@launch
                                }
                                finish(d)
                            }
                        },
                        modifier = Modifier.fillMaxWidth().testTag(MailboxKeysTags.ENROLL_ADD_PASSKEY),
                    ) { Text(stringResource(R.string.kernel_mailboxEncryption_enrollment_addPasskey)) }
                    OutlinedButton(enabled = !busy, onClick = { draft?.let(::finish) }, modifier = Modifier.fillMaxWidth().testTag(MailboxKeysTags.ENROLL_SKIP_PASSKEY)) {
                        Text(stringResource(R.string.kernel_mailboxEncryption_enrollment_skipPasskey))
                    }
                }
                else -> {
                    Text(stringResource(R.string.kernel_mailboxEncryption_enrollment_setupTitle), style = MaterialTheme.typography.titleLarge)
                    Text(stringResource(R.string.kernel_mailboxEncryption_enrollment_setupIntro), style = MaterialTheme.typography.bodyMedium)
                    Text(address, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    SecretField(password, { password = it }, stringResource(R.string.kernel_mailboxEncryption_unlock_passwordLabel), MailboxKeysTags.ENROLL_PASSWORD, !busy, newPassword = true)
                    SecretField(again, { again = it }, stringResource(R.string.kernel_mailboxEncryption_unlock_passwordAgainLabel), MailboxKeysTags.ENROLL_PASSWORD_AGAIN, !busy, newPassword = true)
                    Text(stringResource(R.string.kernel_mailboxEncryption_enrollment_passwordAdvice), style = MaterialTheme.typography.bodySmall)
                    Button(
                        enabled = !busy && password.isNotEmpty(),
                        onClick = {
                            error = null
                            if (password != again) {
                                error = R.string.kernel_mailboxEncryption_passwordsMismatch
                                return@Button
                            }
                            val typed = password
                            password = ""
                            again = ""
                            busy = true
                            scope.launch {
                                try {
                                    draft = controller.beginEnrollment(typed)
                                } catch (e: MailboxEnrollmentRefusal) {
                                    error = problemText(e.problem)
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Exception) {
                                    error = R.string.kernel_mailboxEncryption_enrollment_saveFailed
                                }
                                busy = false
                            }
                        },
                        modifier = Modifier.fillMaxWidth().testTag(MailboxKeysTags.ENROLL_ACCEPT),
                    ) { Text(stringResource(R.string.kernel_mailboxEncryption_enrollment_acceptPassword)) }
                }
            }
            if (busy) Working()
            error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(MailboxKeysTags.ENROLL_ERROR)) }
        }
    }
}

/**
 * "Set a mailbox password" (web MailboxUnlock `set-password`): a keyring opened with its passkey
 * and holding no mailbox password gains one, the method that works everywhere. "Not now" closes
 * the minting window.
 */
@Composable
fun MailboxSetPasswordSheet(controller: MailboxController, onDone: () -> Unit) {
    MailSecureWindow()
    val scope = rememberCoroutineScope()
    var password by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }
    val close = {
        controller.endMinting()
        onDone()
    }
    // However the sheet goes (saved, Not now, the screen behind it closing), the window closes.
    DisposableEffect(controller) { onDispose { controller.endMinting() } }
    LiaisonBottomSheet(onDismissRequest = { if (!busy) close() }, modifier = Modifier.testTag(MailboxKeysTags.SET_PASSWORD_SHEET)) {
        Column(Modifier.sheetTags().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.kernel_mailboxEncryption_unlock_setPasswordTitle), style = MaterialTheme.typography.titleLarge)
            Text(stringResource(R.string.kernel_mailboxEncryption_unlock_noPasswordNote), style = MaterialTheme.typography.bodyMedium)
            SecretField(password, { password = it }, stringResource(R.string.kernel_mailboxEncryption_unlock_passwordLabel), MailboxKeysTags.ENROLL_PASSWORD, !busy, newPassword = true)
            SecretField(again, { again = it }, stringResource(R.string.kernel_mailboxEncryption_unlock_passwordAgainLabel), MailboxKeysTags.ENROLL_PASSWORD_AGAIN, !busy, newPassword = true)
            Button(
                enabled = !busy && password.isNotEmpty(),
                onClick = {
                    if (password != again) {
                        error = R.string.kernel_mailboxEncryption_passwordsMismatch
                        return@Button
                    }
                    val typed = password
                    password = ""
                    again = ""
                    busy = true
                    scope.launch {
                        val r = controller.setPassword(typed)
                        busy = false
                        if (r == MailboxKeyChange.DONE) onDone() else error = changeText(r, R.string.kernel_mailboxEncryption_unlock_passwordNotSaved)
                    }
                },
                modifier = Modifier.fillMaxWidth().testTag(MailboxKeysTags.ENROLL_ACCEPT),
            ) { Text(stringResource(R.string.kernel_mailboxEncryption_unlock_savePassword)) }
            TextButton(enabled = !busy, onClick = close) { Text(stringResource(R.string.kernel_mailboxEncryption_unlock_notNow)) }
            if (busy) Working()
            error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(MailboxKeysTags.ENROLL_ERROR)) }
        }
    }
}

/** Mail accounts > Mailbox security of one private personal mailbox. */
@Serializable data class MailboxSecurityRoute(val accountId: String, val address: String)

/**
 * The mailbox security page (web MailboxSecuritySettings): personal-mailbox wording and the
 * approved claim, what admins and Liaison can still see, the unlock methods with "added {date}"
 * and Remove (a passkey, while a password remains), Change mailbox password (current, new twice),
 * Add a passkey on this phone (after the mailbox password), and Reset mailbox.
 */
@Composable
fun MailboxSecurityHost(workspace: WorkspaceModel, route: MailboxSecurityRoute, nav: NavController, offline: () -> Boolean) {
    MailSecureWindow()
    val controller = workspace.mailbox
    val state by controller.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val activity = LocalContext.current.activity()
    var changing by remember { mutableStateOf(false) }
    var addingPasskey by remember { mutableStateOf(false) }
    var current by remember { mutableStateOf("") }
    var next by remember { mutableStateOf("") }
    var nextAgain by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<Int?>(null) }
    var resetting by remember { mutableStateOf(false) }
    LaunchedEffect(controller) { controller.load() }
    if (resetting) {
        MailboxResetDialog(
            sh.liaison.core.mail.MailAccountsClient(workspace.connection.api),
            MailAccountRow(id = route.accountId, address = route.address, displayName = null, provider = "", shared = false, encryption = null, line = sh.liaison.core.mail.MailSyncLine.NOT_SYNCED, lastSyncAt = null, nextRetryAt = null, badge = null, connectionId = null, actions = emptyList()),
            onDismiss = { resetting = false },
            onDone = { resetting = false; nav.popBackStack() },
        )
    }
    TabPage(stringResource(R.string.kernel_mailboxEncryption_security_title), offline(), MailboxKeysTags.SECURITY, onBack = { nav.popBackStack() }) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.kernel_mailboxEncryption_security_personalMode, route.address), style = MaterialTheme.typography.bodyMedium)
            Text(stringResource(R.string.kernel_mailboxEncryption_copy_approvedClaim), style = MaterialTheme.typography.bodyMedium)
            HorizontalDivider()
            Text(stringResource(R.string.kernel_mailboxEncryption_security_unlockMethods), style = MaterialTheme.typography.titleSmall)
            Column(Modifier.testTag(MailboxKeysTags.SECURITY_METHODS), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                for (o in state.options) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(stringResource(if (o.method == MailboxUnlockMethod.PASSKEY_PRF) R.string.kernel_mailboxEncryption_copy_wrapPasskey else R.string.kernel_mailboxEncryption_copy_wrapPassword))
                            if (o.createdAt.length >= 10) {
                                Text(stringResource(R.string.kernel_mailboxEncryption_security_wrapAdded, o.createdAt.take(10)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                        // A passkey is a shortcut: removable only while a password still opens the mailbox everywhere.
                        if (o.method == MailboxUnlockMethod.PASSKEY_PRF && state.hasPassphrase) {
                            TextButton(
                                enabled = !busy,
                                onClick = {
                                    busy = true
                                    scope.launch {
                                        notice = if (controller.removePasskey(o.wrapId)) R.string.kernel_mailboxEncryption_security_passkeyRemoved else R.string.kernel_mailboxEncryption_security_passkeyNotRemoved
                                        busy = false
                                    }
                                },
                                modifier = Modifier.testTag(MailboxKeysTags.removePasskey(o.wrapId)),
                            ) { Text(stringResource(R.string.kernel_mailboxEncryption_security_removePasskey)) }
                        }
                    }
                }
            }
            Text(stringResource(R.string.kernel_mailboxEncryption_security_forgotPassword), style = MaterialTheme.typography.bodySmall)
            val proof: MailboxUnlockOption? = controller.currentPasswordOption()
            if (changing && proof != null) {
                SecretField(current, { current = it }, stringResource(R.string.kernel_mailboxEncryption_security_currentPasswordLabel), MailboxKeysTags.SECURITY_CURRENT, !busy, newPassword = false)
                SecretField(next, { next = it }, stringResource(R.string.kernel_mailboxEncryption_security_newPasswordLabel), MailboxKeysTags.SECURITY_NEW, !busy, newPassword = true)
                SecretField(nextAgain, { nextAgain = it }, stringResource(R.string.kernel_mailboxEncryption_unlock_passwordAgainLabel), MailboxKeysTags.SECURITY_NEW_AGAIN, !busy, newPassword = true)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        enabled = !busy && current.isNotEmpty() && next.isNotEmpty(),
                        onClick = {
                            if (next != nextAgain) {
                                notice = R.string.kernel_mailboxEncryption_passwordsMismatch
                                return@Button
                            }
                            val (c, n) = current to next
                            current = ""; next = ""; nextAgain = ""
                            busy = true
                            scope.launch {
                                val r = controller.changePassword(c, n)
                                notice = changeText(r, R.string.kernel_mailboxEncryption_security_passwordNotChanged)
                                if (r == MailboxKeyChange.DONE) changing = false
                                busy = false
                            }
                        },
                        modifier = Modifier.testTag(MailboxKeysTags.SECURITY_SAVE),
                    ) { Text(stringResource(R.string.kernel_mailboxEncryption_security_savePassword)) }
                    TextButton(enabled = !busy, onClick = { changing = false; current = ""; next = ""; nextAgain = "" }) { Text(stringResource(R.string.kernel_common_cancel)) }
                }
            } else if (addingPasskey && proof != null) {
                Text(stringResource(R.string.native_mail_addPasskeyProof), style = MaterialTheme.typography.bodyMedium)
                Text(stringResource(R.string.kernel_mailboxEncryption_enrollment_passkeyPrompts), style = MaterialTheme.typography.bodySmall)
                SecretField(current, { current = it }, stringResource(R.string.kernel_mailboxEncryption_security_currentPasswordLabel), MailboxKeysTags.SECURITY_CURRENT, !busy, newPassword = false)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        enabled = !busy && current.isNotEmpty(),
                        onClick = {
                            val c = current
                            current = ""
                            busy = true
                            scope.launch {
                                val r = controller.addPasskey(proof, { c }) { salt -> passkeyCeremony(activity, workspace, route.address, salt) }
                                notice = if (r == MailboxKeyChange.DONE) R.string.native_mail_passkeyAdded else changeText(r, R.string.kernel_mailboxEncryption_unlock_passkeyNotSaved)
                                if (r == MailboxKeyChange.DONE) addingPasskey = false
                                busy = false
                            }
                        },
                        modifier = Modifier.testTag(MailboxKeysTags.SECURITY_SAVE),
                    ) { Text(stringResource(R.string.kernel_mailboxEncryption_unlock_addPasskey)) }
                    TextButton(enabled = !busy, onClick = { addingPasskey = false; current = "" }) { Text(stringResource(R.string.kernel_common_cancel)) }
                }
            } else if (proof != null) {
                OutlinedButton(enabled = !busy, onClick = { notice = null; changing = true }, modifier = Modifier.fillMaxWidth().testTag(MailboxKeysTags.SECURITY_CHANGE)) {
                    Text(stringResource(R.string.kernel_mailboxEncryption_security_changePassword))
                }
                if (!state.hasPasskey) {
                    OutlinedButton(enabled = !busy, onClick = { notice = null; addingPasskey = true }, modifier = Modifier.fillMaxWidth().testTag(MailboxKeysTags.SECURITY_ADD_PASSKEY)) {
                        Text(stringResource(R.string.kernel_mailboxEncryption_unlock_addPasskey))
                    }
                }
            }
            OutlinedButton(enabled = !busy, onClick = { resetting = true }, modifier = Modifier.fillMaxWidth().testTag(MailboxKeysTags.SECURITY_RESET)) {
                Text(stringResource(R.string.kernel_mailboxEncryption_security_resetMailbox))
            }
            if (busy) Working()
            notice?.let { Text(stringResource(it), modifier = Modifier.testTag(MailboxKeysTags.SECURITY_NOTICE)) }
            HorizontalDivider()
            Text(stringResource(R.string.kernel_mailboxEncryption_security_stillVisible), style = MaterialTheme.typography.titleSmall)
            for (m in METADATA) Text("• " + stringResource(m), style = MaterialTheme.typography.bodySmall)
            Text(stringResource(R.string.kernel_mailboxEncryption_security_metadataWhy), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

private val METADATA = listOf(
    R.string.kernel_mailboxEncryption_copy_metadata_exists,
    R.string.kernel_mailboxEncryption_copy_metadata_correspondents,
    R.string.kernel_mailboxEncryption_copy_metadata_arrivalTimes,
    R.string.kernel_mailboxEncryption_copy_metadata_frequency,
    R.string.kernel_mailboxEncryption_copy_metadata_threadShape,
    R.string.kernel_mailboxEncryption_copy_metadata_size,
    R.string.kernel_mailboxEncryption_copy_metadata_attachmentNames,
    R.string.kernel_mailboxEncryption_copy_metadata_auditEvents,
)

/**
 * "Make transparent" / "Finish making transparent" (web MailAccounts mode switch): the confirm,
 * the emailed `mailbox_transparent` code to start (none to finish), the unlock when the mailbox is
 * locked here, then the conversion with its running count.
 */
@Composable
fun MakeTransparentDialog(
    workspace: WorkspaceModel,
    row: MailAccountRow,
    resume: Boolean,
    onUnlock: () -> Unit,
    onDismiss: () -> Unit,
    onDone: () -> Unit,
) {
    val context: Context = LocalContext.current
    val scope = rememberCoroutineScope()
    val controller = workspace.mailbox
    val mailbox by controller.state.collectAsStateWithLifecycle()
    val move = remember(workspace) { MailboxTransparentMove(workspace.connection.api, controller.session) }
    var sent by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    LiaisonAlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(stringResource(if (resume) R.string.mail_encryption_finishTransparent else R.string.mail_encryption_makeTransparent)) },
        text = {
            Column(Modifier.sheetTags().testTag(MailboxKeysTags.TRANSPARENT_DIALOG), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(row.address)
                Text(stringResource(R.string.native_mail_makeTransparentConfirm))
                if (mailbox.status != MailboxStatus.UNLOCKED) {
                    Text(stringResource(R.string.native_mail_transparentNeedsUnlock))
                    TextButton(onClick = onUnlock, modifier = Modifier.testTag(MailboxKeysTags.TRANSPARENT_UNLOCK)) { Text(stringResource(R.string.kernel_mailboxEncryption_unlock_submit)) }
                }
                if (!resume) {
                    Text(stringResource(R.string.mail_encryption_stepUpPrompt))
                    TextButton(
                        enabled = !busy,
                        onClick = {
                            busy = true
                            scope.launch {
                                message = when (runCatching { move.requestCode() }.getOrNull()) {
                                    is MailResetCode.Sent -> { sent = true; context.getString(R.string.mail_encryption_codeSent) }
                                    MailResetCode.RateLimited -> context.getString(R.string.kernel_mailboxEncryption_unlock_codeRateLimited)
                                    null -> context.getString(R.string.kernel_mailboxEncryption_unlock_codeNotSent)
                                }
                                busy = false
                            }
                        },
                        modifier = Modifier.testTag(MailboxKeysTags.TRANSPARENT_SEND_CODE),
                    ) { Text(stringResource(R.string.mail_encryption_emailCode)) }
                    if (sent) {
                        OutlinedTextField(
                            value = code,
                            onValueChange = { code = it.filter(Char::isDigit).take(6) },
                            label = { Text(stringResource(R.string.mail_encryption_codeLabel)) },
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                            modifier = Modifier.fillMaxWidth().testTag(MailboxKeysTags.TRANSPARENT_CODE).semantics { contentType = ContentType.SmsOtpCode },
                        )
                    }
                }
                if (busy) Working()
                message?.let { Text(it) }
            }
        },
        confirmButton = {
            // The dialog's buttons sit outside its text: their tags need the window's switch too.
            androidx.compose.foundation.layout.Box(Modifier.sheetTags()) {
            TextButton(
                enabled = !busy && mailbox.status == MailboxStatus.UNLOCKED && (resume || code.length == 6),
                onClick = {
                    busy = true
                    val used = code
                    code = ""
                    scope.launch {
                        try {
                            when (val r = move.run(row.id, if (resume) null else used) { n -> message = context.getString(R.string.mail_encryption_converting, n.toString()) }) {
                                is MakeTransparentOutcome.Moved -> {
                                    message = if (r.result.done) {
                                        context.getString(R.string.mail_encryption_converted, r.result.converted.toString())
                                    } else {
                                        context.getString(R.string.mail_encryption_notFinished, r.result.remaining.toString())
                                    }
                                    if (r.result.done) onDone()
                                }
                                MakeTransparentOutcome.NeedsUnlock -> message = context.getString(R.string.native_mail_transparentNeedsUnlock)
                                // A code is used once, right or wrong: the next try takes a fresh one.
                                is MakeTransparentOutcome.Refused -> { sent = false; message = context.getString(R.string.mail_encryption_failed, r.message) }
                            }
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            message = context.getString(R.string.mail_encryption_failed, e.message.orEmpty())
                        } finally {
                            busy = false
                        }
                    }
                },
                modifier = Modifier.testTag(MailboxKeysTags.TRANSPARENT_CONFIRM),
            ) { Text(stringResource(if (resume) R.string.mail_encryption_finishTransparent else R.string.mail_encryption_makeTransparent)) }
            }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = onDismiss) { Text(stringResource(R.string.kernel_common_cancel)) } },
    )
}

/**
 * The unlock sheet over the workspace's mailbox, for a screen outside Mail (the move to
 * transparent asks for it), followed by the set-password step when the keyring has no mailbox
 * password (web MailboxUnlock).
 */
@Composable
fun MailboxUnlockFor(workspace: WorkspaceModel, onDone: () -> Unit) {
    val controller = workspace.mailbox
    val state by controller.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val activity = LocalContext.current.activity()
    var settingPassword by remember { mutableStateOf(false) }
    LaunchedEffect(controller) { controller.load() }
    val after = { if (!controller.state.value.hasPassphrase) settingPassword = true else onDone() }
    if (settingPassword) {
        MailboxSetPasswordSheet(controller, onDone)
        return
    }
    MailboxUnlockSheet(
        state = state,
        title = stringResource(R.string.kernel_mailboxEncryption_unlock_title),
        onDismiss = onDone,
        onPassphrase = { option, secret -> scope.launch { if (controller.unlock(option) { secret }) after() } },
        onPasskey = { option ->
            scope.launch {
                val key = activity?.let { MailboxPasskey(it, rpIdOf(workspace)) }
                if (controller.unlock(option) { blob -> key?.prfSecret(blob) ?: error("no activity") }) after()
            }
        },
    )
}
