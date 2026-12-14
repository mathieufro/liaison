// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.OfflineBanner

class MailComposeActions(
    val onClose: () -> Unit = {},
    val onAccount: (String) -> Unit = {},
    val onTo: (String) -> Unit = {},
    val onCc: (String) -> Unit = {},
    val onBcc: (String) -> Unit = {},
    val onSubject: (String) -> Unit = {},
    val onBody: (String) -> Unit = {},
    val onAttach: () -> Unit = {},
    val onRemove: (String) -> Unit = {},
    val onSend: () -> Unit = {},
    val onSendAgain: () -> Unit = {},
)

/**
 * The composer: from (the person's accounts), to, cc, bcc, subject, text, files.
 * What it shows is what is sent: the text as typed (the quoted original of a reply
 * or forward is part of it, visible and editable), the files listed (a removed one
 * is gone from the draft first). The commercial lines and refusals come from the
 * server's compose-check, as on the web. Offline, nothing is sent.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MailComposeScreen(state: ComposeState, offline: Boolean, actions: MailComposeActions) {
    MailSecureWindow()
    var ccOpen by rememberSaveable { mutableStateOf(state.cc.isNotEmpty() || state.bcc.isNotEmpty()) }
    Scaffold(
        modifier = Modifier.testTag(MailTags.COMPOSER),
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0.dp),
        topBar = {
            TopAppBar(
                title = { Text(stringResource(titleOf(state.mode))) },
                navigationIcon = {
                    IconButton(onClick = actions.onClose, modifier = Modifier.testTag(MailTags.CLOSE)) { Icon(LiaisonIcons.Close, contentDescription = stringResource(R.string.mail_discard)) }
                },
                actions = {
                    IconButton(onClick = actions.onAttach, enabled = !state.sending, modifier = Modifier.testTag(MailTags.ATTACH)) {
                        Icon(MailIcons.Attach, contentDescription = stringResource(R.string.native_mail_attach))
                    }
                    if (state.sending) {
                        CircularProgressIndicator(Modifier.padding(12.dp))
                    } else {
                        IconButton(onClick = actions.onSend, enabled = !state.busy, modifier = Modifier.testTag(MailTags.SEND)) {
                            Icon(LiaisonIcons.Send, contentDescription = stringResource(R.string.native_mail_send))
                        }
                    }
                },
            )
        },
    ) { insets ->
        Column(
            Modifier.fillMaxSize().padding(insets).imePadding().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (offline) OfflineBanner(Modifier.padding(vertical = 8.dp))
            // What the last press did, at the top where the Send button is: never below a long text.
            state.error?.let { Text(errorText(it), color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(MailTags.COMPOSE_ERROR)) }
            if (state.maybeSent) {
                Surface(color = MaterialTheme.colorScheme.errorContainer, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth().testTag(MailTags.MAYBE_SENT)) {
                    Column(Modifier.padding(12.dp)) {
                        Text(stringResource(R.string.mail_sendOutcomeUnknown), style = MaterialTheme.typography.bodyMedium)
                        Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                            Button(onClick = actions.onSendAgain, modifier = Modifier.testTag(MailTags.SEND_AGAIN)) { Text(stringResource(R.string.native_mail_sendAgain)) }
                        }
                    }
                }
            }
            if (state.accounts.size > 1) FromPicker(state, actions.onAccount)
            AddressField(state.to, R.string.mail_to, MailTags.TO, actions.onTo)
            if (ccOpen) {
                AddressField(state.cc, R.string.mail_cc, MailTags.CC, actions.onCc)
                AddressField(state.bcc, R.string.mail_bcc, MailTags.BCC, actions.onBcc)
            } else {
                TextButton(onClick = { ccOpen = true }, modifier = Modifier.testTag(MailTags.CC_BCC)) { Text(stringResource(R.string.mail_ccBcc)) }
            }
            OutlinedTextField(
                value = state.subject,
                onValueChange = actions.onSubject,
                label = { Text(stringResource(R.string.mail_subject)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag(MailTags.SUBJECT),
            )
            OutlinedTextField(
                value = state.body,
                onValueChange = actions.onBody,
                label = { Text(stringResource(R.string.mail_emailMessageBody)) },
                modifier = Modifier.fillMaxWidth().heightIn(min = 200.dp).testTag(MailTags.BODY),
            )
            for (f in state.files) {
                InputChip(
                    selected = false,
                    onClick = { actions.onRemove(f.localId) },
                    enabled = !f.removing && !state.sending,
                    label = { Text(f.name) },
                    leadingIcon = { if (f.uploading || f.removing) CircularProgressIndicator(Modifier.padding(2.dp)) else Icon(MailIcons.Attach, contentDescription = null) },
                    trailingIcon = { Icon(LiaisonIcons.Close, contentDescription = stringResource(R.string.native_mail_removeFile, f.name)) },
                    modifier = Modifier.testTag(MailTags.file(f.localId)),
                )
            }
            state.check?.let { check ->
                val lines = listOfNotNull(check.refusal, check.line) + check.footerLines.orEmpty()
                if (lines.isNotEmpty()) {
                    Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh, shape = MaterialTheme.shapes.small, modifier = Modifier.fillMaxWidth().testTag(MailTags.COMMERCIAL)) {
                        Column(Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            if (check.footerLines != null) Text(stringResource(R.string.mail_commercialFooter_composerNote), style = MaterialTheme.typography.bodySmall)
                            for (l in lines) Text(l, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
        }
    }
}

private fun titleOf(mode: ComposeMode): Int = when (mode) {
    ComposeMode.NEW -> R.string.mail_newEmail
    ComposeMode.REPLY -> R.string.mail_reply2
    ComposeMode.REPLY_ALL -> R.string.mail_replyAll
    ComposeMode.FORWARD -> R.string.native_mail_forward
}

@Composable
private fun AddressField(value: String, label: Int, tag: String, onChange: (String) -> Unit) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(stringResource(label)) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
        modifier = Modifier.fillMaxWidth().testTag(tag),
    )
}

@Composable
private fun FromPicker(state: ComposeState, onAccount: (String) -> Unit) {
    var open by rememberSaveable { mutableStateOf(false) }
    val current = state.accounts.firstOrNull { it.id == state.accountId }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.mail_from), style = MaterialTheme.typography.labelLarge)
        TextButton(onClick = { open = true }, modifier = Modifier.testTag(MailTags.FROM)) {
            Text(current?.emailAddress ?: "")
            Icon(LiaisonIcons.ExpandMore, contentDescription = null)
        }
        LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            for (a in state.accounts) {
                DropdownMenuItem(text = { Text(a.emailAddress) }, onClick = {
                    open = false
                    onAccount(a.id)
                })
            }
        }
    }
}

@Composable
private fun errorText(error: ComposeError): String = stringResource(
    when (error) {
        ComposeError.NO_RECIPIENT -> R.string.native_mail_noRecipient
        ComposeError.BAD_ADDRESS -> R.string.native_mail_badAddress
        ComposeError.NO_ACCOUNT -> R.string.native_mail_noAccount
        ComposeError.OFFLINE -> R.string.native_mail_offlineWrite
        ComposeError.FAILED -> R.string.native_mail_sendFailed
        ComposeError.IN_PROGRESS -> R.string.mail_sendInProgress
        ComposeError.REMOVE_FAILED -> R.string.native_mail_removeFailed
        ComposeError.UPLOAD_FAILED -> R.string.native_mail_uploadFailed
        ComposeError.LOCKED_ORIGINAL -> R.string.native_mail_lockedBody
    },
)
