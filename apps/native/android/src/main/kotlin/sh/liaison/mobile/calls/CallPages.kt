// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.contract.GetCallSettingsDataTranscriptionReasonsItem
import sh.liaison.core.contract.GetCallsCapabilityDataReason
import sh.liaison.mobile.R
import sh.liaison.mobile.agent.MarkdownText
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.QuietAction

/**
 * A call's transcript or summary (ui:call-card), a pushed screen: the Knowledge document the
 * server wrote for the people in the call, read-only and selectable. Someone the document is
 * not shared with sees "Summary visible to the people in the call", never an error.
 */
@Composable
fun CallDocumentScreen(summary: Boolean, state: CallDocumentState, onBack: () -> Unit, onRetry: () -> Unit) {
    val label = stringResource(if (summary) R.string.calls_ui_summary else R.string.calls_ui_transcript)
    val title = (state as? CallDocumentState.Ready)?.title?.ifBlank { null } ?: label
    CallPage(title = title, onBack = onBack, testTag = CallTags.DOCUMENT) {
        when (state) {
            CallDocumentState.Loading -> Text(
                stringResource(if (summary) R.string.calls_ui_summaryLoading else R.string.calls_ui_transcriptLoading),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(16.dp).testTag(CallTags.DOCUMENT_LOADING),
            )
            CallDocumentState.Failed -> ErrorState(
                stringResource(if (summary) R.string.calls_ui_summaryFailed else R.string.calls_ui_transcriptFailed),
                onRetry = onRetry,
                testTag = CallTags.DOCUMENT_FAILED,
            )
            CallDocumentState.MembersOnly -> EmptyState(stringResource(R.string.calls_ui_summaryMembersOnly), icon = CallIcons.Transcript, testTag = CallTags.DOCUMENT_MEMBERS_ONLY)
            is CallDocumentState.Ready -> SelectionContainer {
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp).testTag(CallTags.DOCUMENT_BODY)) {
                    MarkdownText(state.body)
                }
            }
        }
    }
}

/**
 * Workspace > Calls (settings:kernel:calls, admins only): the organization switch with the
 * media server's health line, the push note, the transcripts switch and its reasons. Every
 * switch shows what the server answered; calm text, no warning colour.
 */
@Composable
fun CallSettingsScreen(state: CallSettingsState, onBack: () -> Unit, onRetry: () -> Unit, onEnabled: (Boolean) -> Unit, onTranscriptionDefault: (Boolean) -> Unit, onDocs: () -> Unit) {
    CallPage(title = stringResource(R.string.calls_settings_title), onBack = onBack, testTag = CallTags.SETTINGS) {
        val settings = state.settings
        when {
            settings == null && state.failed -> ErrorState(stringResource(R.string.calls_settings_loadFailed), onRetry = onRetry, testTag = CallTags.SETTINGS_FAILED)
            settings == null -> Unit
            else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val quiet = MaterialTheme.colorScheme.onSurfaceVariant
                Text(stringResource(R.string.calls_settings_intro), style = MaterialTheme.typography.bodyMedium, color = quiet, modifier = Modifier.padding(horizontal = 16.dp))
                if (state.saveFailed) {
                    Text(stringResource(R.string.calls_settings_saveFailed), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 16.dp).testTag(CallTags.SETTINGS_SAVE_FAILED))
                }
                SectionHeader(stringResource(R.string.calls_settings_callsTitle))
                SwitchRow(stringResource(R.string.calls_settings_enabled), settings.settings.enabled, !state.saving, CallTags.SETTINGS_ENABLED, onEnabled)
                val health = healthLine(settings.available, settings.reason, settings.healthReason)
                Text(health, style = MaterialTheme.typography.bodyMedium, color = quiet, modifier = Modifier.padding(horizontal = 16.dp).testTag(CallTags.SETTINGS_HEALTH))
                if (!settings.available && settings.reason != GetCallsCapabilityDataReason.DISABLED_BY_ADMIN) {
                    QuietAction(stringResource(R.string.calls_settings_docsLink), onDocs, testTag = CallTags.SETTINGS_DOCS)
                }
                if (!settings.ringing.apns && !settings.ringing.fcm) {
                    Text(stringResource(R.string.calls_settings_phonesWillNotRing), style = MaterialTheme.typography.bodyMedium, color = quiet, modifier = Modifier.padding(horizontal = 16.dp).testTag(CallTags.SETTINGS_NO_RING))
                }
                SectionHeader(stringResource(R.string.calls_settings_transcriptsTitle))
                Text(stringResource(R.string.calls_settings_transcriptsHelp), style = MaterialTheme.typography.bodyMedium, color = quiet, modifier = Modifier.padding(horizontal = 16.dp))
                SwitchRow(stringResource(R.string.calls_settings_transcriptionDefault), settings.settings.transcriptionDefault, !state.saving, CallTags.SETTINGS_TRANSCRIPTION, onTranscriptionDefault)
                // One place for the model (AI > Models), not native yet: named, never a dead link.
                Text(
                    stringResource(R.string.calls_settings_modelHelp) + " " + stringResource(R.string.calls_settings_modelLink),
                    style = MaterialTheme.typography.bodyMedium,
                    color = quiet,
                    modifier = Modifier.padding(horizontal = 16.dp),
                )
                for (r in settings.transcription.reasons) {
                    val text = when (r) {
                        GetCallSettingsDataTranscriptionReasonsItem.NO_TRANSCRIPTION_MODEL -> stringResource(R.string.calls_settings_transcriptNoModel)
                        GetCallSettingsDataTranscriptionReasonsItem.KNOWLEDGE_APP_OFF -> stringResource(R.string.calls_settings_transcriptNoKnowledge)
                        GetCallSettingsDataTranscriptionReasonsItem.OFF_BY_DEFAULT -> stringResource(R.string.calls_settings_transcriptOffDefault)
                        GetCallSettingsDataTranscriptionReasonsItem.UNKNOWN -> null
                    }
                    if (text != null) Text(text, style = MaterialTheme.typography.bodyMedium, color = quiet, modifier = Modifier.padding(horizontal = 16.dp).testTag("${CallTags.SETTINGS}.reason.${r.wire}"))
                }
            }
        }
    }
}

@Composable
private fun SwitchRow(label: String, checked: Boolean, enabled: Boolean, tag: String, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(label, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = onChange, enabled = enabled, modifier = Modifier.testTag(tag).semantics { contentDescription = label })
    }
}

/** The health line from GET /api/settings/calls (web CallsSettings). */
@Composable
fun healthLine(available: Boolean, reason: GetCallsCapabilityDataReason?, healthReason: String?): String = when {
    available -> stringResource(R.string.calls_settings_healthOk)
    reason == GetCallsCapabilityDataReason.NOT_CONFIGURED -> stringResource(R.string.calls_settings_healthNotConfigured)
    reason == GetCallsCapabilityDataReason.NEEDS_TLS -> stringResource(R.string.calls_settings_healthNeedsTls)
    reason == GetCallsCapabilityDataReason.MEDIA_SERVER_UNHEALTHY -> stringResource(
        R.string.calls_settings_healthUnhealthy,
        healthReason?.takeIf { it.isNotBlank() } ?: stringResource(R.string.calls_settings_healthReasonUnknown),
    )
    reason == GetCallsCapabilityDataReason.DISABLED_BY_ADMIN -> stringResource(R.string.calls_settings_healthDisabled)
    else -> stringResource(R.string.calls_settings_healthUnknown)
}

/** A pushed page whose content scrolls by itself (a long transcript is a lazy list). */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
private fun CallPage(title: String, onBack: () -> Unit, testTag: String, content: @Composable () -> Unit) {
    androidx.compose.material3.Scaffold(
        modifier = Modifier.testTag(testTag),
        topBar = {
            androidx.compose.material3.TopAppBar(
                title = { Text(title) },
                navigationIcon = {
                    androidx.compose.material3.IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                        androidx.compose.material3.Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                    }
                },
            )
        },
    ) { insets ->
        androidx.compose.foundation.layout.Box(Modifier.fillMaxSize().padding(insets)) { content() }
    }
}
