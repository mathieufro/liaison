// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import sh.liaison.core.mail.MailboxJobs
import sh.liaison.core.mail.MailboxState
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.core.mail.MailboxUnlockOption
import sh.liaison.core.mailbox.crypto.MailboxErrorCode
import sh.liaison.core.mailbox.crypto.MailboxFinding
import sh.liaison.core.mailbox.crypto.MailboxFindingKind
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.mobile.R
import sh.liaison.mobile.agent.SecureWindowHolds
import sh.liaison.mobile.agent.activity
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.ui.AppIcons

/**
 * The window is secure (no screenshot, a blank app-switcher card) while this is
 * in the composition: every mail screen that can show opened mail or take the
 * mailbox password puts it there.
 */
@Composable
fun MailSecureWindow(active: Boolean = true) {
    if (!active) return
    val activity = LocalContext.current.activity()
    DisposableEffect(activity) {
        activity?.let(SecureWindowHolds::acquire)
        onDispose { activity?.let(SecureWindowHolds::release) }
    }
}

/** The calm line at the top of the mail screens for a private mailbox: locked, not set up, or the alarm. */
@Composable
fun MailboxBanner(state: MailboxState, onUnlock: () -> Unit, onLock: () -> Unit, onAlarm: () -> Unit, jobs: MailboxJobs = MailboxJobs.NONE) {
    if (state.findings.isNotEmpty()) {
        Surface(
            color = MaterialTheme.colorScheme.errorContainer,
            contentColor = MaterialTheme.colorScheme.onErrorContainer,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(MailTags.ALARM),
            shape = MaterialTheme.shapes.medium,
        ) {
            Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(stringResource(R.string.native_mail_alarmTitle), style = MaterialTheme.typography.titleSmall)
                Text(stringResource(R.string.native_mail_alarmBody), style = MaterialTheme.typography.bodyMedium)
                TextButton(onClick = onAlarm, modifier = Modifier.testTag(MailTags.ALARM_OPEN)) { Text(stringResource(R.string.kernel_mailboxAlarmClear_open)) }
            }
        }
    }
    when (state.status) {
        MailboxStatus.LOCKED -> Surface(
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(MailTags.LOCKED_PANEL),
            shape = MaterialTheme.shapes.medium,
        ) {
            Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Icon(AppIcons.Lock, contentDescription = null)
                Text(stringResource(R.string.kernel_mailboxEncryption_unlock_intro), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                Button(onClick = onUnlock, modifier = Modifier.testTag(MailTags.UNLOCK)) { Text(stringResource(R.string.kernel_mailboxEncryption_unlock_submit)) }
            }
        }
        MailboxStatus.UNLOCKED -> Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(AppIcons.Lock, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                stringResource(R.string.native_mail_unlockedLine),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
            )
            TextButton(onClick = onLock, modifier = Modifier.testTag(MailTags.LOCK)) { Text(stringResource(R.string.native_mail_lock)) }
        }
        else -> Unit
    }
    if ((state.status == MailboxStatus.UNLOCKED || state.status == MailboxStatus.LOCKED) && !jobs.isEmpty) {
        // The mailbox's client jobs (queued agent work on private mail) run where the mailbox
        // is unlocked: on this phone while it is unlocked and in front (the row shows them
        // progressing), else on the desktop or web app.
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp).testTag(MailTags.JOBS)) {
            if (jobs.waiting > 0 && jobs.runningHere) {
                Text(stringResource(R.string.native_mail_jobsRunning), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = 4.dp).testTag(MailTags.JOBS_PROGRESS))
            } else if (jobs.waiting > 0) {
                Text(stringResource(R.string.native_mail_jobsWaiting), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (jobs.needsAttention > 0) {
                Text(stringResource(R.string.native_mail_jobsAttention), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
        }
    }
}

/** The person's words for an unlock failure (web MailboxUnlock's failure lines). */
@Composable
fun unlockFailureText(code: MailboxErrorCode, hasPasskey: Boolean): String = stringResource(
    when (code) {
        MailboxErrorCode.MAILBOX_UNLOCK_REFUSED -> R.string.kernel_mailboxEncryption_unlock_failures_refused
        MailboxErrorCode.MAILBOX_DEVICE_PRF_MISMATCH -> R.string.kernel_mailboxEncryption_unlock_failures_devicePrfMismatch
        MailboxErrorCode.MAILBOX_KEYRING_UNAVAILABLE -> R.string.kernel_mailboxEncryption_unlock_failures_keyringUnavailable
        MailboxErrorCode.MAILBOX_PASSKEY_CEREMONY_FAILED -> R.string.kernel_mailboxEncryption_unlock_failures_passkeyCancelled
        MailboxErrorCode.MAILBOX_PASSWORD_FORMAT_UNSUPPORTED ->
            if (hasPasskey) R.string.kernel_mailboxEncryption_unlock_failures_passwordFormatUnsupported
            else R.string.kernel_mailboxEncryption_unlock_failures_passwordFormatUnsupportedNoPasskey
        MailboxErrorCode.MAILBOX_RUNTIME_FAILED -> R.string.kernel_mailboxEncryption_unlock_failures_runtimeFailed
        MailboxErrorCode.MAILBOX_RESET_ELSEWHERE -> R.string.kernel_mailboxEncryption_unlock_failures_resetElsewhere
        MailboxErrorCode.MAILBOX_LOCKED -> R.string.native_mail_lockedBody
    },
)

/**
 * Unlock (or prove ownership to clear the alarm): the mailbox password, and the
 * passkey when one is enrolled. The password field keeps no copy: it is cleared
 * as soon as it is handed to the session, and nothing offers to save it.
 */
@Composable
fun MailboxUnlockSheet(
    state: MailboxState,
    title: String,
    onDismiss: () -> Unit,
    onPassphrase: (MailboxUnlockOption, String) -> Unit,
    onPasskey: (MailboxUnlockOption) -> Unit,
    intro: String? = null,
    extra: (@Composable () -> Unit)? = null,
) {
    MailSecureWindow()
    var secret by remember { mutableStateOf("") }
    val passphrase = state.options.firstOrNull { it.method == MailboxUnlockMethod.PASSPHRASE }
    val passkey = state.options.firstOrNull { it.method == MailboxUnlockMethod.PASSKEY_PRF }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(MailTags.UNLOCK_SHEET)) {
        Column(Modifier.sheetTags().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(title, style = MaterialTheme.typography.titleLarge)
            Text(intro ?: stringResource(R.string.kernel_mailboxEncryption_unlock_intro), style = MaterialTheme.typography.bodyMedium)
            extra?.invoke()
            if (passphrase == null && passkey == null) {
                Text(stringResource(R.string.native_mail_noUnlockMethod), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag(MailTags.NO_METHOD))
            }
            if (passphrase != null) {
                OutlinedTextField(
                    value = secret,
                    onValueChange = { secret = it },
                    label = { Text(stringResource(R.string.kernel_mailboxEncryption_unlock_secretLabel)) },
                    singleLine = true,
                    enabled = !state.unlocking,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                    modifier = Modifier.fillMaxWidth().testTag(MailTags.PASSWORD).semantics { contentType = androidx.compose.ui.autofill.ContentType.Password },
                )
                Button(
                    onClick = {
                        val typed = secret
                        secret = ""
                        onPassphrase(passphrase, typed)
                    },
                    enabled = secret.isNotEmpty() && !state.unlocking,
                    modifier = Modifier.fillMaxWidth().testTag(MailTags.SUBMIT),
                ) { Text(stringResource(R.string.kernel_mailboxEncryption_unlock_submit)) }
            }
            if (passkey != null) {
                OutlinedButton(onClick = { onPasskey(passkey) }, enabled = !state.unlocking, modifier = Modifier.fillMaxWidth().testTag(MailTags.PASSKEY)) {
                    Text(stringResource(R.string.native_mail_unlockWithPasskey))
                }
            }
            if (state.unlocking) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CircularProgressIndicator(Modifier.padding(2.dp))
                    Text(stringResource(R.string.kernel_mailboxEncryption_unlock_stillWorking), style = MaterialTheme.typography.bodySmall)
                }
            }
            state.lastError?.let { code ->
                Text(
                    unlockFailureText(code, passkey != null),
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.testTag(MailTags.UNLOCK_ERROR),
                )
            }
        }
    }
}

/** The alarm's findings in words, and what clearing does (web MailboxAlarmClearDialog). */
@Composable
fun MailboxAlarmDetails(findings: List<MailboxFinding>, failed: Int?) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(stringResource(R.string.kernel_mailboxAlarmClear_willClear), style = MaterialTheme.typography.bodyMedium)
        for (f in findings) {
            Text(
                "• " + stringResource(
                    when (f.kind) {
                        MailboxFindingKind.UNSEALED_ROW -> R.string.native_mail_findingUnsealed
                        MailboxFindingKind.UNOPENABLE_SEAL -> R.string.native_mail_findingUnopenable
                        else -> R.string.native_mail_findingUnattested
                    },
                ),
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        Text(stringResource(R.string.kernel_mailboxAlarmClear_meaning), style = MaterialTheme.typography.bodySmall)
        Text(stringResource(R.string.kernel_mailboxAlarmClear_audit), style = MaterialTheme.typography.bodySmall)
        failed?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(MailTags.ALARM_ERROR)) }
    }
}
