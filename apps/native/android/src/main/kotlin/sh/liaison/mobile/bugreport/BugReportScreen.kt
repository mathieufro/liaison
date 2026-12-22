// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.bugreport

import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import sh.liaison.mobile.R
import sh.liaison.mobile.assist.AssistControls
import sh.liaison.mobile.assist.DictationController
import sh.liaison.core.contract.ListBugReportDraftsDataItemData
import sh.liaison.mobile.assist.DictationInsert
import sh.liaison.mobile.assist.Proofreader
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.P3Icons
import sh.liaison.mobile.designsystem.LiaisonCard

object BugReportTags {
    const val SCREEN = "bugReport.screen"
    const val FIELD = "bugReport.field"
    const val ATTACH_PHOTO = "bugReport.attachPhoto"
    const val ATTACH_FILE = "bugReport.attachFile"
    const val ATTACHED = "bugReport.attached"
    const val ATTACHED_TOGGLE = "bugReport.attached.toggle"
    const val FORWARD = "bugReport.forward"
    const val EMAIL = "bugReport.email"
    const val PREVIEW = "bugReport.preview"
    const val PREVIEW_LOADING = "bugReport.preview.loading"
    const val TEAM_ONLY = "bugReport.teamOnly"
    const val SEND = "bugReport.send"
    const val CANCEL = "bugReport.cancel"
    const val OUTCOME = "bugReport.outcome"
    const val REFUSAL = "bugReport.refusal"
    const val DISCARD_CONFIRM = "bugReport.discard.confirm"
    const val DISCARD_KEEP = "bugReport.discard.keep"
    fun remove(i: Int) = "bugReport.attachment.$i.remove"
    fun forwardFile(i: Int) = "bugReport.attachment.$i.forward"
    fun draftSend(id: String) = "bugReport.draft.$id.send"
    fun draft(id: String) = "bugReport.draft.$id"
}

@Composable
private fun outcomeText(o: ReportOutcome): String =
    when (o) {
        ReportOutcome.Sent -> stringResource(R.string.kernel_bugReport_sent)
        ReportOutcome.SentAndQueued -> stringResource(R.string.kernel_bugReport_forwardQueued)
        is ReportOutcome.SentToTeam -> stringResource(R.string.kernel_bugReport_teamOnlySent, o.reference)
        ReportOutcome.SentSomeSkipped -> stringResource(R.string.kernel_bugReport_attachmentsSkipped)
        ReportOutcome.Failed -> stringResource(R.string.kernel_bugReport_failed)
        ReportOutcome.Changed -> stringResource(R.string.kernel_bugReport_forwardChanged)
        ReportOutcome.ForwardUnavailable -> stringResource(R.string.kernel_bugReport_forwardUnavailable)
    }

private val ReportOutcome.done: Boolean get() = this is ReportOutcome.Sent || this is ReportOutcome.SentAndQueued || this is ReportOutcome.SentToTeam || this is ReportOutcome.SentSomeSkipped

/**
 * Report a bug (charter ui:bug-report-dialog) as a pushed full-height screen: the report
 * (with dictation and the magic wand), attachments, exactly what is attached about the
 * device and the app's recent logs, and the Liaison team's preview when forwarding is on.
 * Back with typed text asks before discarding; offline, Send is refused in words.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun BugReportScreen(
    state: BugReportState,
    model: BugReportModel?,
    clientLogs: List<String>,
    device: DeviceDetails,
    offline: Boolean,
    onClose: () -> Unit,
    dictation: DictationController? = null,
    dictationAvailable: Boolean = false,
    proofreader: Proofreader? = null,
    onOpenSettings: () -> Unit = {},
    showAttached: Boolean = false,
) {
    var field by remember { mutableStateOf(TextFieldValue(state.description)) }
    var confirmDiscard by rememberSaveable { mutableStateOf(false) }
    var attachedOpen by rememberSaveable { mutableStateOf(showAttached) }
    var wandBusy by remember { mutableStateOf(false) }
    var wandFailed by remember { mutableStateOf(false) }
    var heldCaret by remember { mutableStateOf(0) }
    var heldText by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val close: () -> Unit = {
        if (state.description.isNotBlank() && state.outcome?.done != true) {
            confirmDiscard = true
        } else {
            onClose()
        }
    }
    BackHandler(onBack = close)
    val onPicked: (List<Uri>) -> Unit = { uris ->
        uris.forEach { uri ->
            when (val picked = readAttachment(context, uri)) {
                null -> Unit
                is Picked.TooLarge -> model?.refuse(AttachRefusal.FILE_TOO_LARGE)
                is Picked.File -> model?.attach(picked.attachment)
            }
        }
    }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(BugReportModel.MAX_FILES), onPicked)
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments(), onPicked)
    val setText: (TextFieldValue) -> Unit = { v ->
        field = v
        model?.describe(v.text)
    }
    val wand: (() -> Unit)? = proofreader?.let { pr ->
        {
            wandBusy = true
            wandFailed = false
            scope.launch {
                try {
                    pr.proofread(field.text, field.selection.start, field.selection.end)?.let { fix ->
                        // The field is read-only while the wand runs; the fix still applies only to what it sent.
                        val out = Proofreader.applyToField(field, fix)
                        if (out != null) setText(out) else wandFailed = true
                    }
                } catch (_: Proofreader.ProofreadFailed) {
                    wandFailed = true
                } finally {
                    wandBusy = false
                }
            }
            Unit
        }
    }
    Scaffold(
        modifier = Modifier.testTag(BugReportTags.SCREEN),
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.kernel_bugReport_title)) },
                navigationIcon = {
                    IconButton(onClick = close, modifier = Modifier.testTag(AppTags.BACK)) {
                        Icon(P3Icons.Close, contentDescription = stringResource(R.string.kernel_bugReport_cancel))
                    }
                },
            )
        },
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0.dp),
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets).imePadding().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (offline) OfflineBanner()
            Text(stringResource(R.string.kernel_bugReport_description), style = MaterialTheme.typography.bodyMedium)
            if (state.teamOnly) Text(stringResource(R.string.kernel_bugReport_teamOnlyLine), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag(BugReportTags.TEAM_ONLY))
            OutlinedTextField(
                value = field,
                onValueChange = setText,
                // Locked while the wand runs, like the web: its answer replaces what it was sent.
                readOnly = wandBusy,
                placeholder = { Text(stringResource(R.string.kernel_bugReport_placeholder)) },
                modifier = Modifier.fillMaxWidth().heightIn(min = 140.dp).testTag(BugReportTags.FIELD),
            )
            AssistControls(
                dictation = dictation,
                dictationAvailable = dictationAvailable,
                // Into the field, at the caret held when the take began (the current one if the text changed).
                onInsert = { text -> setText(DictationInsert.into(field, heldCaret, heldText, text)) },
                onStart = {
                    heldCaret = field.selection.start
                    heldText = field.text
                },
                onWand = wand,
                wandBusy = wandBusy,
                wandFailed = wandFailed,
                onOpenSettings = onOpenSettings,
            )
            Text(stringResource(R.string.kernel_bugReport_attachHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SecondaryButton(stringResource(R.string.native_bugReport_attachPhoto), { photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)) }, testTag = BugReportTags.ATTACH_PHOTO)
                SecondaryButton(stringResource(R.string.native_bugReport_attachFile), { files.launch(arrayOf("*/*")) }, testTag = BugReportTags.ATTACH_FILE)
            }
            state.refusal?.let {
                Text(
                    stringResource(
                        when (it) {
                            AttachRefusal.TOO_MANY -> R.string.kernel_bugReport_tooManyFiles
                            AttachRefusal.FILE_TOO_LARGE -> R.string.kernel_bugReport_fileTooLarge
                            AttachRefusal.TOTAL_TOO_LARGE -> R.string.kernel_bugReport_totalTooLarge
                        },
                    ),
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.testTag(BugReportTags.REFUSAL),
                )
            }
            state.attachments.forEachIndexed { i, a ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (state.previewed) {
                        Checkbox(checked = i in state.forwardIndexes, onCheckedChange = { on -> model?.setForwardFile(i, on) }, modifier = Modifier.testTag(BugReportTags.forwardFile(i)))
                    }
                    Column(Modifier.weight(1f)) {
                        Text(a.name)
                        Text(android.text.format.Formatter.formatShortFileSize(context, a.bytes.size.toLong()), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    TextButton(onClick = { model?.remove(i) }, modifier = Modifier.testTag(BugReportTags.remove(i))) { Text(stringResource(R.string.kernel_bugReport_removeFile)) }
                }
            }
            HorizontalDivider()
            Text(stringResource(R.string.kernel_bugReport_logsNotice), style = MaterialTheme.typography.bodySmall)
            TextButton(onClick = { attachedOpen = !attachedOpen }, modifier = Modifier.testTag(BugReportTags.ATTACHED_TOGGLE)) {
                Text(stringResource(if (attachedOpen) R.string.native_kit_hideDetails else R.string.native_bugReport_showAttached))
            }
            if (attachedOpen) Attached(device, clientLogs)
            if (state.forwardingAvailable && !state.teamOnly) {
                CheckRow(stringResource(R.string.kernel_bugReport_forward), state.forward, BugReportTags.FORWARD) { model?.setForward(it) }
            }
            if (state.previewed) {
                CheckRow(stringResource(R.string.kernel_bugReport_forwardEmail), state.includeEmail, BugReportTags.EMAIL, enabled = !state.teamOnly) { model?.setIncludeEmail(it) }
                Preview(state)
            }
            if (state.teamOnly && state.drafts.isNotEmpty()) {
                Text(stringResource(R.string.kernel_bugReport_draftsTitle), style = MaterialTheme.typography.titleSmall)
                for (d in state.drafts) {
                    // Everything the draft's digest covers is on the card before its Send.
                    LiaisonCard(Modifier.fillMaxWidth().testTag(BugReportTags.draft(d.draftId))) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(stringResource(R.string.kernel_bugReport_draftTitle), style = MaterialTheme.typography.labelLarge)
                            Text(stringResource(R.string.kernel_bugReport_draftHelp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            PayloadLines(d.data, d.data.report.attachments.map { it.filename }, d.attachmentsNotSent.map { it.filename })
                            PrimaryButton(
                                stringResource(R.string.kernel_bugReport_draftSend),
                                { model?.sendDraft(d) },
                                enabled = d.draftId !in state.sendingDrafts && !offline,
                                testTag = BugReportTags.draftSend(d.draftId),
                            )
                        }
                    }
                }
            }
            state.outcome?.let { Text(outcomeText(it), modifier = Modifier.testTag(BugReportTags.OUTCOME), style = MaterialTheme.typography.bodyMedium) }
            if (offline) Text(stringResource(R.string.native_bugReport_offline), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (state.outcome?.done == true) {
                    PrimaryButton(stringResource(R.string.native_kit_dismiss), onClose, testTag = BugReportTags.CANCEL)
                } else {
                    PrimaryButton(stringResource(R.string.kernel_bugReport_send), { model?.send() }, enabled = state.canSend && !offline, testTag = BugReportTags.SEND)
                    SecondaryButton(stringResource(R.string.kernel_bugReport_cancel), close, testTag = BugReportTags.CANCEL)
                }
            }
        }
    }
    if (confirmDiscard) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmDiscard = false },
            title = { Text(stringResource(R.string.native_bugReport_discardTitle)) },
            text = { Text(stringResource(R.string.native_bugReport_discardBody)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmDiscard = false
                    onClose()
                }, modifier = Modifier.testTag(BugReportTags.DISCARD_CONFIRM)) { Text(stringResource(R.string.kernel_bugReport_draftDiscard)) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDiscard = false }, modifier = Modifier.testTag(BugReportTags.DISCARD_KEEP)) { Text(stringResource(R.string.kernel_unsavedWork_keep)) }
            },
        )
    }
}

@Composable
private fun CheckRow(label: String, checked: Boolean, tag: String, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().toggleable(value = checked, enabled = enabled, role = Role.Checkbox, onValueChange = onChange).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = checked, onCheckedChange = null, enabled = enabled)
        Text(label, modifier = Modifier.padding(start = 8.dp))
    }
}

/** Every device detail and log line the report carries, as sent. */
@Composable
private fun Attached(device: DeviceDetails, logs: List<String>) {
    LiaisonCard(Modifier.fillMaxWidth().testTag(BugReportTags.ATTACHED), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(stringResource(R.string.native_bugReport_deviceTitle), style = MaterialTheme.typography.labelLarge)
            Text(stringResource(R.string.native_settings_appVersion) + ": " + device.appVersion, style = MaterialTheme.typography.bodySmall)
            Text(stringResource(R.string.native_settings_coreVersion) + ": " + device.coreVersion, style = MaterialTheme.typography.bodySmall)
            Text(stringResource(R.string.native_bugReport_osVersion) + ": " + device.osVersion, style = MaterialTheme.typography.bodySmall)
            Text(stringResource(R.string.native_bugReport_deviceModel) + ": " + device.deviceModel, style = MaterialTheme.typography.bodySmall)
            Text(stringResource(R.string.native_settings_server) + ": " + device.serverHost, style = MaterialTheme.typography.bodySmall)
            Text(stringResource(R.string.kernel_bugReport_draftFieldLogs), style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(top = 8.dp))
            if (logs.isEmpty()) Text(stringResource(R.string.native_bugReport_noLogs), style = MaterialTheme.typography.bodySmall)
            for (line in logs) Text(line, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun Preview(state: BugReportState) {
    LiaisonCard(Modifier.fillMaxWidth().testTag(BugReportTags.PREVIEW), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(stringResource(R.string.kernel_bugReport_forwardPreviewTitle), style = MaterialTheme.typography.labelLarge)
            val p = state.preview
            when {
                state.previewLoading -> Text(stringResource(R.string.kernel_bugReport_forwardPreviewLoading), modifier = Modifier.testTag(BugReportTags.PREVIEW_LOADING))
                state.previewFailed -> Text(stringResource(R.string.kernel_bugReport_forwardPreviewFailed))
                p != null -> PayloadLines(p.data, p.attachments.map { it.filename }, emptyList())

            }
        }
    }
}

/** Every field of a payload the Liaison team receives, as its digest covers it. */
@Composable
private fun PayloadLines(data: ListBugReportDraftsDataItemData, attachments: List<String>, notSent: List<String>) {
    val small = MaterialTheme.typography.bodySmall
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(R.string.kernel_bugReport_draftFieldReport) + ": " + data.report.description, style = small)
        if (data.report.page.isNotBlank()) Text(stringResource(R.string.kernel_bugReport_draftFieldPage) + ": " + data.report.page, style = small)
        if (data.report.userAgent.isNotBlank()) Text(stringResource(R.string.kernel_bugReport_draftFieldSentFrom) + ": " + data.report.userAgent, style = small)
        data.reporter?.let { Text(stringResource(R.string.kernel_bugReport_draftFieldReporter) + ": " + it.email, style = small) }
        if (attachments.isNotEmpty()) Text(stringResource(R.string.kernel_bugReport_draftFieldAttachments) + ": " + attachments.joinToString(), style = small)
        if (notSent.isNotEmpty()) Text(stringResource(R.string.kernel_bugReport_draftFieldNotSent) + ": " + notSent.joinToString(), style = small)
        data.report.serverErrors?.takeIf { it.isNotEmpty() }?.let { errors ->
            Text(stringResource(R.string.kernel_bugReport_draftFieldServerErrors), style = MaterialTheme.typography.labelMedium)
            for (e in errors) Text(stringResource(R.string.native_bugReport_serverErrorLine, e.signature, e.count1h.toString()), style = small)
        }
        Text(stringResource(R.string.kernel_bugReport_draftFieldLogs), style = MaterialTheme.typography.labelMedium)
        if (data.report.logsTruncated) Text(stringResource(R.string.kernel_bugReport_draftLogsTruncated), style = small, color = MaterialTheme.colorScheme.onSurfaceVariant)
        for (line in data.report.logs) Text(line, style = small)
        Text(stringResource(R.string.kernel_bugReport_forwardEnvelopeNote), style = small, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private sealed interface Picked {
    data class File(val attachment: Attachment) : Picked

    data object TooLarge : Picked
}

/** A picked file's name, type and bytes (never read past the per-file cap), or null when it cannot be read. */
private fun readAttachment(context: android.content.Context, uri: Uri): Picked? {
    val resolver = context.contentResolver
    var name = "attachment"
    var size = -1L
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst()) {
            name = c.getString(0)?.let { java.io.File(it).name } ?: name
            size = if (c.isNull(1)) -1 else c.getLong(1)
        }
    }
    val mime = resolver.getType(uri) ?: "application/octet-stream"
    if (size > BugReportModel.MAX_FILE_BYTES) return Picked.TooLarge
    val bytes = runCatching { resolver.openInputStream(uri)?.use { readAtMost(it, BugReportModel.MAX_FILE_BYTES + 1) } }.getOrNull() ?: return null
    if (bytes.size > BugReportModel.MAX_FILE_BYTES) return Picked.TooLarge
    return Picked.File(Attachment(name, mime, bytes))
}

/** At most [limit] bytes of [input] (a file past the cap is never read whole). */
private fun readAtMost(input: java.io.InputStream, limit: Int): ByteArray {
    val out = java.io.ByteArrayOutputStream()
    val buf = ByteArray(64 * 1024)
    while (out.size() < limit) {
        val n = input.read(buf, 0, minOf(buf.size, limit - out.size()))
        if (n < 0) break
        out.write(buf, 0, n)
    }
    return out.toByteArray()
}
