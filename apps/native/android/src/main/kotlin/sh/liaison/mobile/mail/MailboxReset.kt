// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import sh.liaison.core.mail.MailAccountRow
import sh.liaison.core.mail.MailAccountsClient
import sh.liaison.core.mail.MailResetCode
import sh.liaison.core.mail.MailResetOutcome
import sh.liaison.mobile.R
import sh.liaison.mobile.appsettings.catalogString
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.ui.BodyText
import sh.liaison.mobile.ui.Field
import sh.liaison.mobile.ui.FieldKind

object MailboxResetTags {
    const val DIALOG = "mail.reset.dialog"
    const val SEND = "mail.reset.send"
    const val CODE = "mail.reset.code"
    const val CONFIRM = "mail.reset.confirm"
}

/**
 * "Reset mailbox" for a stopped personal mailbox (web MailboxUnlock's reset): what the reset
 * deletes, an emailed code (purpose `mailbox_reset`), then the reset. [onDone] reloads the list.
 */
@Composable
fun MailboxResetDialog(client: MailAccountsClient, row: MailAccountRow, onDismiss: () -> Unit, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var sent by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LiaisonAlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.mail_resetMailbox)) },
        text = {
            Column(Modifier.testTag(MailboxResetTags.DIALOG), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(row.address)
                BodyText(stringResource(R.string.kernel_mailboxEncryption_copy_resetConsequences_mailRedownloads))
                BodyText(stringResource(R.string.kernel_mailboxEncryption_copy_resetConsequences_draftsDeleted))
                BodyText(stringResource(R.string.native_mail_resetSetUpOnWeb))
                if (sent) Field(code, { code = it.filter(Char::isDigit).take(6) }, stringResource(R.string.native_twoFactor_emailCode), FieldKind.Code, MailboxResetTags.CODE)
                error?.let { Text(it) }
            }
        },
        confirmButton = {
            if (!sent) {
                TextButton(enabled = !busy, onClick = {
                    busy = true
                    scope.launch {
                        when (runCatching { client.requestResetCode() }.getOrNull()) {
                            is MailResetCode.Sent -> { sent = true; error = null }
                            MailResetCode.RateLimited -> error = catalogString(context, "kernel.mailboxEncryption.unlock.codeRateLimited")
                            null -> error = catalogString(context, "kernel.mailboxEncryption.unlock.codeNotSent")
                        }
                        busy = false
                    }
                }, modifier = Modifier.testTag(MailboxResetTags.SEND)) { Text(stringResource(R.string.kernel_settingsUi_emailMeACode)) }
            } else {
                TextButton(enabled = !busy && code.length == 6, onClick = {
                    busy = true
                    scope.launch {
                        when (val r = runCatching { client.reset(code) }.getOrNull()) {
                            is MailResetOutcome.Reset -> onDone()
                            is MailResetOutcome.Refused -> error = catalogString(context, r.problem.key)
                            null -> error = catalogString(context, "kernel.mailboxEncryption.unlock.resetFailures.network")
                        }
                        busy = false
                    }
                }, modifier = Modifier.testTag(MailboxResetTags.CONFIRM)) { Text(stringResource(R.string.mail_resetMailbox)) }
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.native_kit_cancel)) } },
    )
}
