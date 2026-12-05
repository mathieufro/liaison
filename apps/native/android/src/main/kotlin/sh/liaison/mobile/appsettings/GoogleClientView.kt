// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.appsettings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import sh.liaison.core.appsettings.GoogleClientSectionClient
import sh.liaison.core.appsettings.GoogleClientSummary
import sh.liaison.mobile.R

object GoogleClientTags {
    const val VIEW = "settings-google-client"
    const val SOURCE = "settings-google-client-source"
    const val CLIENT_ID = "settings-google-client-id"
    const val OPEN = "settings-google-client-open"
    const val REMOVE = "settings-google-client-remove"
    const val REMOVE_DIALOG = "settings-google-client-remove-dialog"
}

/**
 * Mail's "Google credentials" section (web GoogleClientCard) for an org admin: the source line
 * and the client id's tail; setting or replacing the client (a secret pasted from the Google
 * console) opens the server's own page; Remove stays here behind a confirm.
 */
@Composable
internal fun GoogleClientView(client: GoogleClientSectionClient, enabled: Boolean, onOpenWeb: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var summary by remember { mutableStateOf<GoogleClientSummary?>(null) }
    var failed by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    LaunchedEffect(client) { runCatching { client.load() }.onSuccess { summary = it }.onFailure { failed = true } }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(GoogleClientTags.VIEW), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(R.string.mail_1GoogleCredentials), style = MaterialTheme.typography.titleSmall)
        val s = summary
        when {
            s != null -> {
                Text(catalogString(context, s.sourceKey) ?: s.sourceKey, Modifier.testTag(GoogleClientTags.SOURCE), style = MaterialTheme.typography.bodyMedium)
                s.clientIdHint?.let { Text("${stringResource(R.string.mail_currentClientId)} $it", Modifier.testTag(GoogleClientTags.CLIENT_ID), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
            failed -> Text(stringResource(R.string.kernel_settingsPage_statusUnavailable), style = MaterialTheme.typography.bodyMedium)
        }
        TextButton(onClick = onOpenWeb, modifier = Modifier.testTag(GoogleClientTags.OPEN)) { Text(stringResource(R.string.kernel_settingsPage_fallbackOpen)) }
        if (s?.removable == true) {
            TextButton(onClick = { confirming = true }, enabled = enabled, modifier = Modifier.testTag(GoogleClientTags.REMOVE)) { Text(stringResource(R.string.mail_removeGoogleClient)) }
        }
    }
    if (confirming) {
        ConfirmDialog(
            title = stringResource(R.string.mail_removeGoogleClient),
            body = stringResource(R.string.native_appSettings_googleClientRemoveBody),
            action = stringResource(R.string.mail_removeGoogleClient),
            testTag = GoogleClientTags.REMOVE_DIALOG,
            onConfirm = {
                confirming = false
                scope.launch { runCatching { client.remove() }.onSuccess { summary = it } }
            },
            onDismiss = { confirming = false },
        )
    }
}
