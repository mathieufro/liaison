// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.ListBugReportDraftsDataItem
import sh.liaison.core.contract.SendBugReportDraftRequest
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.LiaisonCard

/** Where a prepared report stands on this device. */
sealed interface DraftPhase {
    data object Loading : DraftPhase

    data class Ready(val draft: ListBugReportDraftsDataItem) : DraftPhase

    data class Sent(val reference: String) : DraftPhase

    /** Sent elsewhere, discarded, expired, or not this person's: the server no longer has it for them. */
    data object Gone : DraftPhase
}

/**
 * The bug report the agent prepared for the Liaison team (web BugReportDraftCard), to its
 * reporter only (the server answers no one else): every field the team receives, read-only,
 * "Send to the Liaison team" and "Discard". Nothing goes without the reporter's own tap on
 * Send, and Send sends the digest of exactly what the card showed. The full report opens in
 * a full-height sheet.
 */
@Composable
fun BugDraftCard(desk: AgentDesk, draftId: String) {
    var phase by remember(draftId) { mutableStateOf<DraftPhase>(DraftPhase.Loading) }
    LaunchedEffect(draftId) {
        phase = try {
            val d = desk.api.getBugReportDraft(draftId).data
            if (d.sentMessageId != null) DraftPhase.Sent(d.sentMessageId!!) else DraftPhase.Ready(d)
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            DraftPhase.Gone
        }
    }
    BugDraftCardView(
        draftId = draftId,
        phase = phase,
        send = { d ->
            try {
                phase = DraftPhase.Sent(desk.api.sendBugReportDraft(d.draftId, SendBugReportDraftRequest(d.digest)).data.messageId)
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                val http = e as? ApiError.Http
                when {
                    e is ApiError.RateLimited || http?.status == 429 -> Say.Res(R.string.kernel_bugReport_draftRateLimited)
                    http?.status == 404 || http?.status == 410 -> {
                        phase = DraftPhase.Gone
                        null
                    }
                    else -> Say.Res(R.string.kernel_bugReport_draftFailed)
                }
            }
        },
        discard = { d ->
            try {
                desk.api.discardBugReportDraft(d.draftId)
                phase = DraftPhase.Gone
                null
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                Say.Res(R.string.kernel_bugReport_draftDiscardFailed)
            }
        },
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BugDraftCardView(
    draftId: String,
    phase: DraftPhase,
    send: suspend (ListBugReportDraftsDataItem) -> Say?,
    discard: suspend (ListBugReportDraftsDataItem) -> Say?,
) {
    if (phase == DraftPhase.Loading) return
    var error by remember(draftId) { mutableStateOf<Say?>(null) }
    var busy by remember(draftId) { mutableStateOf(false) }
    var full by rememberSaveable(draftId) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun act(action: suspend (ListBugReportDraftsDataItem) -> Say?, draft: ListBugReportDraftsDataItem, after: (Boolean) -> Unit = {}) {
        busy = true
        scope.launch {
            error = action(draft)
            busy = false
            after(error == null)
        }
    }
    LiaisonCard(
        modifier = Modifier.fillMaxWidth().testTag(AgentTags.draft(draftId)),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
    ) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(stringResource(R.string.kernel_bugReport_draftTitle), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
            when (phase) {
                is DraftPhase.Sent -> Text(
                    stringResource(R.string.kernel_bugReport_draftSent, phase.reference),
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.testTag(AgentTags.draftStatus(draftId)),
                )
                DraftPhase.Gone -> Text(
                    stringResource(R.string.kernel_bugReport_draftGone),
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.testTag(AgentTags.draftStatus(draftId)),
                )
                is DraftPhase.Ready -> {
                    val cut = previewHides(phase.draft)
                    Text(stringResource(R.string.kernel_bugReport_draftHelp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    DraftFields(phase.draft, preview = true)
                    if (cut) {
                        // The card does not show everything Send would post: Send waits in the full report.
                        Text(stringResource(R.string.native_agent_reviewBeforeSend), style = MaterialTheme.typography.bodyMedium)
                        PrimaryButton(stringResource(R.string.native_agent_readFullReport), { full = true }, testTag = AgentTags.draftOpen(draftId))
                    }
                    error?.let { Text(it.text(), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag(AgentTags.draftStatus(draftId))) }
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (!cut) {
                            PrimaryButton(stringResource(R.string.kernel_bugReport_draftSend), { act(send, phase.draft) }, enabled = !busy, testTag = AgentTags.draftSend(draftId))
                        }
                        TextButton(
                            onClick = { act(discard, phase.draft) },
                            enabled = !busy,
                            modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.draftDiscard(draftId)),
                        ) { Text(stringResource(R.string.kernel_bugReport_draftDiscard)) }
                    }
                }
                DraftPhase.Loading -> Unit
            }
        }
    }
    val ready = phase as? DraftPhase.Ready
    if (full && ready != null) {
        LiaisonBottomSheet(onDismissRequest = { full = false }, modifier = Modifier.testTag(AgentTags.DRAFT_SHEET)) {
            Column(
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 32.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(stringResource(R.string.kernel_bugReport_draftTitle), style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
                Text(stringResource(R.string.kernel_bugReport_draftHelp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                DraftFields(ready.draft, preview = false)
                error?.let { Text(it.text(), style = MaterialTheme.typography.bodyMedium) }
                // Everything Send posts is above it.
                PrimaryButton(
                    stringResource(R.string.kernel_bugReport_draftSend),
                    {
                        act(send, ready.draft) { sent -> if (sent) full = false }
                    },
                    enabled = !busy,
                    testTag = AgentTags.DRAFT_SHEET_SEND,
                )
            }
        }
    }
}

/** The card's preview leaves something out (a long description, more log lines): Send is offered only in the full report. */
internal fun previewHides(draft: ListBugReportDraftsDataItem): Boolean {
    val report = draft.data.report
    val logs = report.logs.takeLast(PREVIEW_LOG_LINES).joinToString("\n")
    return report.description.length > PREVIEW_CHARS || report.logs.size > PREVIEW_LOG_LINES || logs.length > PREVIEW_CHARS
}

@Composable
private fun DraftFields(draft: ListBugReportDraftsDataItem, preview: Boolean) {
    val report = draft.data.report
    fun cut(text: String) = if (preview && text.length > PREVIEW_CHARS) text.take(PREVIEW_CHARS).trimEnd() + "…" else text
    DraftField(stringResource(R.string.kernel_bugReport_draftFieldReport), cut(report.description))
    DraftField(stringResource(R.string.kernel_bugReport_draftFieldPage), report.page)
    DraftField(stringResource(R.string.kernel_bugReport_draftFieldSentFrom), report.userAgent)
    draft.data.reporter?.email?.let { DraftField(stringResource(R.string.kernel_bugReport_draftFieldReporter), it) }
    if (report.attachments.isNotEmpty()) {
        DraftField(stringResource(R.string.kernel_bugReport_draftFieldAttachments), report.attachments.joinToString("\n") { it.filename })
    }
    if (draft.attachmentsNotSent.isNotEmpty()) {
        DraftField(stringResource(R.string.kernel_bugReport_draftFieldNotSent), draft.attachmentsNotSent.joinToString("\n") { it.filename })
    }
    report.serverErrors?.takeIf { it.isNotEmpty() }?.let { errors ->
        DraftField(stringResource(R.string.kernel_bugReport_draftFieldServerErrors), errors.joinToString("\n") { "${it.signature} (${it.count1h})" })
    }
    if (report.logs.isNotEmpty()) {
        val label = stringResource(R.string.kernel_bugReport_draftFieldLogs) +
            if (report.logsTruncated) " (${stringResource(R.string.kernel_bugReport_draftLogsTruncated)})" else ""
        if (preview) {
            DraftField(label, cut(report.logs.takeLast(PREVIEW_LOG_LINES).joinToString("\n")))
        } else {
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Mono(report.logs.joinToString("\n"))
        }
    }
}

@Composable
private fun DraftField(label: String, value: String) {
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodyMedium)
    }
}

private const val PREVIEW_CHARS = 280
private const val PREVIEW_LOG_LINES = 3
