// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.designsystem

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R

/**
 * An agent asks a person to approve an action. The card says who asks
 * (the agent's name, e.g. "Claire's agent", with the agent avatar), what it
 * wants to do and the effect; Approve is the one filled action; Edit and Deny are text actions. Deny asks a
 * one-line confirm (a trivial confirm, the only kind of dialog the kit uses).
 * Edit opens the caller's full screen editor (never a dialog). The order is
 * Approve, Edit, Deny on both apps (the iOS kit's). Buttons flow to
 * a second line when the font is large.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ApprovalCard(
    title: String,
    agentName: String,
    onApprove: () -> Unit,
    onDeny: () -> Unit,
    modifier: Modifier = Modifier,
    summary: String? = null,
    onEdit: (() -> Unit)? = null,
    enabled: Boolean = true,
    testTag: String = KitTags.APPROVAL_CARD,
) {
    var confirmingDeny by rememberSaveable { mutableStateOf(false) }
    Card(
        modifier = modifier.fillMaxWidth().testTag(testTag),
        // M3 Expressive: a light container with a 24 dp corner, not a heavy slab.
        shape = androidx.compose.foundation.shape.RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Avatar(agentName, kind = AvatarKind.Agent, size = 32.dp)
                Text(
                    agentName,
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Text(title, style = MaterialTheme.typography.titleMedium)
            if (summary != null) {
                Text(
                    summary,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.padding(top = 4.dp),
            ) {
                PrimaryButton(
                    stringResource(R.string.native_kit_approve),
                    onApprove,
                    enabled = enabled,
                    testTag = KitTags.APPROVAL_APPROVE,
                )
                if (onEdit != null) {
                    TextButton(
                        onClick = onEdit,
                        enabled = enabled,
                        modifier = Modifier.testTag(KitTags.APPROVAL_EDIT),
                    ) { Text(stringResource(R.string.native_kit_edit)) }
                }
                // Deny is a plain text action beside Edit: Approve stays the one weighted choice.
                TextButton(
                    onClick = { confirmingDeny = true },
                    enabled = enabled,
                    modifier = Modifier.testTag(KitTags.APPROVAL_DENY),
                ) { Text(stringResource(R.string.native_kit_deny)) }
            }
        }
    }
    if (confirmingDeny) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmingDeny = false },
            title = { Text(stringResource(R.string.native_kit_denyConfirmTitle)) },
            text = { Text(stringResource(R.string.native_kit_denyConfirmMessage)) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmingDeny = false
                        onDeny()
                    },
                    modifier = Modifier.testTag(KitTags.APPROVAL_DENY_CONFIRM),
                ) { Text(stringResource(R.string.native_kit_deny)) }
            },
            dismissButton = {
                TextButton(
                    onClick = { confirmingDeny = false },
                    modifier = Modifier.testTag(KitTags.APPROVAL_DENY_CANCEL),
                ) { Text(stringResource(R.string.native_kit_cancel)) }
            },
        )
    }
}
