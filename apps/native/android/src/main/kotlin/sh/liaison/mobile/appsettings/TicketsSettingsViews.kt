// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.appsettings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.appsettings.FieldState
import sh.liaison.core.appsettings.FieldStatus
import sh.liaison.core.appsettings.IdSegmentBy
import sh.liaison.core.appsettings.IdSegmentDraft
import sh.liaison.core.appsettings.IdSegmentProblem
import sh.liaison.core.appsettings.IdSegmentValue
import sh.liaison.core.appsettings.InboxHealthReason
import sh.liaison.core.appsettings.InboxSettings
import sh.liaison.core.appsettings.ToolOutcome
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.LiaisonOutlinedCard

/**
 * Tickets: the field whose value prefixes ticket ids, a code per value and a preview
 * (web TicketsIdSegments). The form shows once the stored setting is read, so a choice
 * made before it arrives is never overwritten.
 */
@Composable
fun IdSegmentsView(backend: SettingsBackend, enabled: Boolean) {
    val scope = rememberCoroutineScope()
    var draft by remember { mutableStateOf<IdSegmentDraft?>(null) }
    var loadFailed by remember { mutableStateOf<ToolOutcome.Failed?>(null) }
    var values by remember { mutableStateOf<List<IdSegmentValue>>(emptyList()) }
    var state by remember { mutableStateOf(FieldState.IDLE) }
    var reload by remember { mutableIntStateOf(0) }
    var typed by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    LaunchedEffect(reload) {
        when (val out = backend.run("idSegment.get")) {
            is ToolOutcome.Ok -> {
                draft = IdSegmentDraft.of(out.data)
                loadFailed = null
            }
            is ToolOutcome.Failed -> loadFailed = out
            is ToolOutcome.Pending -> loadFailed = ToolOutcome.Failed(202, "pending", "")
        }
    }
    val by = draft?.by
    LaunchedEffect(by) {
        values = emptyList()
        values = when (by) {
            null, IdSegmentBy.NONE -> emptyList()
            IdSegmentBy.AUDIENCE -> IdSegmentDraft.AUDIENCE_VALUES
            IdSegmentBy.TEAM -> (backend.run("teams.list") as? ToolOutcome.Ok)?.let { IdSegmentDraft.teamValues(it.data) }.orEmpty()
            IdSegmentBy.CATEGORY -> (backend.run("categories.list") as? ToolOutcome.Ok)?.let { IdSegmentDraft.namedValues(it.data) }.orEmpty()
            IdSegmentBy.INBOX -> (backend.run("inboxes.list") as? ToolOutcome.Ok)?.let { IdSegmentDraft.namedValues(it.data) }.orEmpty()
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag(SettingsTags.ID_SEGMENTS), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.tickets_idSegment_hint), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        val failed = loadFailed
        val d = draft
        if (failed != null) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.kernel_settingsPage_loadFailed), color = MaterialTheme.colorScheme.error, modifier = Modifier.weight(1f))
                TextButton(onClick = { reload++ }, modifier = Modifier.testTag("tickets-settings-retry")) { Text(stringResource(R.string.kernel_settingsPage_retry)) }
            }
            return@Column
        }
        if (d == null) return@Column
        Text(stringResource(R.string.tickets_idSegment_by))
        Picker(
            current = d.by.wire,
            choices = IdSegmentBy.entries.map { it.wire to segmentFieldLabel(it) },
            enabled = enabled,
            testTag = SettingsTags.ID_SEGMENTS_BY,
            label = stringResource(R.string.tickets_idSegment_by),
        ) { picked ->
            draft = d.withBy(IdSegmentBy.entries.first { it.wire == picked })
            typed = emptyMap()
            state = FieldState.IDLE
        }
        if (d.by != IdSegmentBy.NONE && values.isEmpty()) {
            Text(stringResource(R.string.tickets_idSegment_noValues), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        for (v in values) {
            Column {
                Text(v.label)
                // What the person typed stays as typed (the stored code is its upper case): a field
                // whose value is rewritten under the cursor fights the keyboard.
                OutlinedTextField(
                    value = typed[v.key] ?: d.codes[v.key].orEmpty(),
                    onValueChange = {
                        typed = typed + (v.key to it)
                        draft = d.withCode(v.key, it)
                        state = FieldState.IDLE
                    },
                    singleLine = true,
                    enabled = enabled,
                    label = { Text(stringResource(R.string.tickets_idSegment_codePlaceholder)) },
                    modifier = Modifier.fillMaxWidth().testTag(SettingsTags.idSegmentCode(v.key)),
                )
            }
        }
        Text(stringResource(R.string.tickets_idSegment_preview), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(d.preview(values), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.testTag(SettingsTags.ID_SEGMENTS_PREVIEW))
        when (d.problem) {
            IdSegmentProblem.BAD_CODE -> Text(stringResource(R.string.tickets_idSegment_invalid), color = MaterialTheme.colorScheme.error)
            IdSegmentProblem.DUPLICATE_CODE -> Text(stringResource(R.string.native_appSettings_idSegmentDuplicate), color = MaterialTheme.colorScheme.error)
            null -> Unit
        }
        PrimaryButton(
            text = stringResource(if (state.status == FieldStatus.SAVING) R.string.kernel_common_saving else R.string.kernel_common_save),
            onClick = {
                state = FieldState(FieldStatus.SAVING, null, null)
                scope.launch {
                    state = when (val out = backend.run("idSegment.set", d.params(), write = true)) {
                        is ToolOutcome.Ok -> FieldState(FieldStatus.SAVED, null, null)
                        is ToolOutcome.Pending -> FieldState(FieldStatus.PENDING, null, null)
                        is ToolOutcome.Failed -> FieldState(FieldStatus.FAILED, null, if (out.isOffline) null else out.message)
                    }
                }
            },
            enabled = enabled && d.problem == null && state.status != FieldStatus.SAVING,
            testTag = SettingsTags.ID_SEGMENTS_SAVE,
        )
        if (state.status == FieldStatus.SAVED) {
            Text(stringResource(R.string.tickets_idSegment_saved), color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            FieldStatusLine("idSegment", state, null) { }
        }
    }
}

@Composable
private fun segmentFieldLabel(by: IdSegmentBy): String = when (by) {
    IdSegmentBy.NONE -> stringResource(R.string.tickets_idSegment_field_none)
    IdSegmentBy.AUDIENCE -> stringResource(R.string.tickets_idSegment_field_audience)
    IdSegmentBy.TEAM -> stringResource(R.string.tickets_idSegment_field_team)
    IdSegmentBy.CATEGORY -> stringResource(R.string.tickets_idSegment_field_category)
    IdSegmentBy.INBOX -> stringResource(R.string.tickets_idSegment_field_inbox)
}

/**
 * Tickets: every inbox with its health, Reconnect (in the browser), Configure (the
 * routing and reply identity form, a full-height sheet), Disconnect behind a confirm, and
 * for an API inbox its ingest address and Generate API key (shown once); Create API inbox
 * (web TicketsInboxRouting). Connecting a mailbox is the connections block above it.
 */
@Composable
fun InboxRoutingView(backend: SettingsBackend, enabled: Boolean, onOpenWeb: (String) -> Unit, sectionId: String) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var reload by remember { mutableIntStateOf(0) }
    var inboxes by remember { mutableStateOf<List<InboxSettings>?>(null) }
    var loadFailed by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<InboxSettings?>(null) }
    var creatingApi by remember { mutableStateOf(false) }
    var disconnecting by remember { mutableStateOf<InboxSettings?>(null) }
    var secret by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var formState by remember { mutableStateOf(FieldState.IDLE) }
    var busy by remember { mutableStateOf(false) }
    LaunchedEffect(reload) {
        when (val out = backend.run("inboxes.list")) {
            is ToolOutcome.Ok -> {
                inboxes = InboxSettings.list(out.data)
                loadFailed = false
            }
            else -> loadFailed = true
        }
    }
    val failedText = stringResource(R.string.native_appSettings_notSavedOffline)
    fun write(tool: String, params: JsonObject, onDone: (ToolOutcome) -> Unit) {
        if (busy) return
        busy = true
        scope.launch {
            val out = backend.run(tool, params, write = true)
            busy = false
            if (out is ToolOutcome.Ok) reload++
            onDone(out)
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag(SettingsTags.INBOXES), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(onClick = { creatingApi = true }, enabled = enabled && !busy, modifier = Modifier.testTag(SettingsTags.INBOXES_CREATE_API)) {
            Text(stringResource(R.string.tickets_createApiInbox))
        }
        val list = inboxes
        when {
            loadFailed -> Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.kernel_settingsPage_listFailed), color = MaterialTheme.colorScheme.error, modifier = Modifier.weight(1f))
                TextButton(onClick = { reload++ }, modifier = Modifier.testTag("tickets-settings-retry")) { Text(stringResource(R.string.kernel_settingsPage_retry)) }
            }
            list == null -> Unit
            list.isEmpty() -> Text(stringResource(R.string.tickets_connectAnEmailAccountFromThe), color = MaterialTheme.colorScheme.onSurfaceVariant)
            else -> for (inbox in list) {
                LiaisonOutlinedCard(Modifier.fillMaxWidth().testTag(SettingsTags.inboxRow(inbox.id))) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(inbox.name, style = MaterialTheme.typography.titleSmall)
                        val subtitle = if (inbox.isApi) inbox.emailAddress else inbox.emailAddress ?: stringResource(R.string.tickets_mailbox)
                        subtitle?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        val health = inbox.health
                        if (health != null && health.needsReconnect) {
                            val (badge, hint) = when (health.reason) {
                                InboxHealthReason.MISSING_SCOPES -> stringResource(R.string.tickets_reconnectCopy_reauthBadge) to
                                    stringResource(R.string.tickets_reconnectCopy_reauthHint, health.missingScopes.joinToString(", "))
                                InboxHealthReason.EXPIRED_NO_REFRESH -> stringResource(R.string.tickets_reconnectCopy_badge) to stringResource(R.string.tickets_reconnectCopy_expiredHint)
                                InboxHealthReason.OTHER -> stringResource(R.string.tickets_reconnectCopy_badge) to (health.statusMessage ?: stringResource(R.string.tickets_reconnectCopy_revokedHint))
                            }
                            Text(badge, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelMedium)
                            Text(hint, style = MaterialTheme.typography.bodySmall)
                            val imapNote = stringResource(R.string.tickets_settingsPage_inboxes_imapReconnect)
                            TextButton(
                                onClick = {
                                    // IMAP has no sign-in to redo: its credentials are replaced in the connections block.
                                    if (health.connection == "imap") message = imapNote else onOpenWeb(settingsWebPath(backend.app, sectionId))
                                },
                                enabled = enabled,
                                modifier = Modifier.testTag(SettingsTags.inboxReconnect(inbox.id)),
                            ) { Text(stringResource(R.string.tickets_reconnect)) }
                        }
                        if (inbox.isApi) {
                            val org = backend.orgId
                            if (org != null) {
                                val url = InboxSettings.ingestUrl(backend.webUrl(""), org, inbox.id)
                                Text(stringResource(R.string.native_appSettings_ingestUrl), style = MaterialTheme.typography.labelSmall)
                                Text(url, style = MaterialTheme.typography.bodySmall)
                                TextButton(onClick = { copyToClipboard(context, url) }, modifier = Modifier.testTag(SettingsTags.inboxIngest(inbox.id))) {
                                    Text(stringResource(R.string.kernel_settingsPage_copy))
                                }
                            }
                        }
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            TextButton(onClick = {
                                formState = FieldState.IDLE
                                editing = inbox
                            }, enabled = enabled, modifier = Modifier.testTag(SettingsTags.inboxConfigure(inbox.id))) {
                                Text(stringResource(R.string.tickets_configure))
                            }
                            if (inbox.isApi) {
                                val label = stringResource(R.string.native_appSettings_inboxApiKeyLabel, inbox.name)
                                TextButton(onClick = {
                                    write("apiKeys.create", JsonObject(mapOf("label" to JsonPrimitive(label), "inboxId" to JsonPrimitive(inbox.id)))) { out ->
                                        when (out) {
                                            is ToolOutcome.Ok -> secret = ((out.data as? JsonObject)?.get("key") as? JsonPrimitive)?.contentOrNull
                                            is ToolOutcome.Pending -> message = null
                                            is ToolOutcome.Failed -> message = if (out.isOffline) failedText else out.message
                                        }
                                    }
                                }, enabled = enabled && !busy, modifier = Modifier.testTag(SettingsTags.inboxGenerateKey(inbox.id))) {
                                    Text(stringResource(R.string.tickets_generateApiKey))
                                }
                            }
                            TextButton(onClick = { disconnecting = inbox }, enabled = enabled && !busy, modifier = Modifier.testTag(SettingsTags.inboxDisconnect(inbox.id))) {
                                Text(stringResource(R.string.kernel_common_disconnect), color = MaterialTheme.colorScheme.error)
                            }
                        }
                    }
                }
            }
        }
        message?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
    }
    editing?.let { inbox ->
        InboxFormSheet(
            inbox = inbox,
            mailboxInboxes = inboxes.orEmpty().filter { !it.isApi },
            state = formState,
            onDismiss = { editing = null },
        ) { updated ->
            formState = FieldState(FieldStatus.SAVING, null, null)
            write("inboxes.update", updated.updateParams()) { out ->
                formState = when (out) {
                    is ToolOutcome.Ok -> {
                        editing = null
                        FieldState(FieldStatus.SAVED, null, null)
                    }
                    is ToolOutcome.Pending -> FieldState(FieldStatus.PENDING, null, null)
                    // A refused save keeps the form open: nothing typed is lost.
                    is ToolOutcome.Failed -> FieldState(FieldStatus.FAILED, null, if (out.isOffline) null else out.message)
                }
            }
        }
    }
    if (creatingApi) {
        ApiInboxSheet(mailboxInboxes = inboxes.orEmpty().filter { !it.isApi }, busy = busy, onDismiss = { creatingApi = false }) { params ->
            write("inboxes.create", params) { out ->
                creatingApi = false
                message = (out as? ToolOutcome.Failed)?.let { if (it.isOffline) failedText else it.message }
            }
        }
    }
    disconnecting?.let { inbox ->
        ConfirmDialog(
            title = inbox.name,
            body = stringResource(if (inbox.isApi) R.string.tickets_disconnectApiInboxConfirmBody else R.string.tickets_disconnectConfirmBody),
            action = stringResource(R.string.kernel_common_disconnect),
            testTag = "tickets-inboxes-disconnect-dialog",
            onConfirm = {
                disconnecting = null
                write("inboxes.disconnect", JsonObject(mapOf("id" to JsonPrimitive(inbox.id)))) { out ->
                    message = (out as? ToolOutcome.Failed)?.let { if (it.isOffline) failedText else it.message }
                }
            },
            onDismiss = { disconnecting = null },
        )
    }
    secret?.let { RevealOnceDialog(it) { secret = null } }
}

/** The inbox's routing and reply identity (web InboxRow's form), as a full-height sheet. */
@Composable
private fun InboxFormSheet(inbox: InboxSettings, mailboxInboxes: List<InboxSettings>, state: FieldState, onDismiss: () -> Unit, onSave: (InboxSettings) -> Unit) {
    var f by remember(inbox.id) { mutableStateOf(inbox) }
    var nudgeDays by remember(inbox.id) { mutableStateOf(inbox.closeSilentNudgeDays.toString()) }
    var closeDays by remember(inbox.id) { mutableStateOf(inbox.closeSilentCloseDays.toString()) }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(SettingsTags.INBOX_FORM)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            @Composable
            fun text(label: String, value: String?, tag: String, multiline: Boolean = false, onChange: (String) -> Unit) {
                OutlinedTextField(
                    value = value.orEmpty(),
                    onValueChange = onChange,
                    label = { Text(label) },
                    singleLine = !multiline,
                    minLines = if (multiline) 3 else 1,
                    modifier = Modifier.fillMaxWidth().testTag("tickets-inboxes-$tag-${inbox.id}"),
                )
            }

            @Composable
            fun toggle(label: String, on: Boolean, tag: String, onChange: (Boolean) -> Unit) {
                Row(Modifier.fillMaxWidth().clickable { onChange(!on) }.testTag("tickets-inboxes-$tag-row-${inbox.id}"), verticalAlignment = Alignment.CenterVertically) {
                    Text(label, modifier = Modifier.weight(1f))
                    Switch(checked = on, onCheckedChange = onChange, modifier = Modifier.testTag("tickets-inboxes-$tag-${inbox.id}").semantics { contentDescription = label })
                }
            }
            text(stringResource(R.string.kernel_settingsPage_newDateLabel), f.name, "name") { f = f.copy(name = it) }
            text(stringResource(R.string.tickets_defaultTeam), f.defaultTeam, "team") { f = f.copy(defaultTeam = it) }
            Picker(
                current = f.defaultSensitivity ?: "",
                choices = listOf("" to stringResource(R.string.tickets_internal), "restricted" to stringResource(R.string.tickets_restricted), "confidential" to stringResource(R.string.tickets_confidential)),
                enabled = true,
                testTag = "tickets-inboxes-sensitivity-${inbox.id}",
                label = stringResource(R.string.tickets_restricted),
            ) { f = f.copy(defaultSensitivity = it.ifEmpty { null }) }
            text(stringResource(R.string.tickets_fromDisplayName), f.fromDisplayName, "from-name") { f = f.copy(fromDisplayName = it) }
            text(stringResource(R.string.tickets_replyToBaseAddressEG), f.replyToEmail, "reply-to") { f = f.copy(replyToEmail = it) }
            if (f.isApi) {
                Picker(
                    current = f.replyViaInboxId ?: "",
                    choices = listOf("" to stringResource(R.string.tickets_noReplyViaInternalOnly)) + mailboxInboxes.map { it.id to it.name },
                    enabled = true,
                    testTag = "tickets-inboxes-reply-via-${inbox.id}",
                    label = stringResource(R.string.tickets_mailbox),
                ) { f = f.copy(replyViaInboxId = it.ifEmpty { null }) }
                text(stringResource(R.string.tickets_replyFromEmailOptional), f.replyFromEmail, "reply-from") { f = f.copy(replyFromEmail = it) }
            }
            text(stringResource(R.string.tickets_signatureHtml), f.signatureHtml, "signature-html", multiline = true) { f = f.copy(signatureHtml = it) }
            text(stringResource(R.string.tickets_signaturePlainText), f.signatureText, "signature-text", multiline = true) { f = f.copy(signatureText = it) }
            toggle(stringResource(R.string.tickets_sendAcknowledgementEmailOnNewTicket), f.ackEnabled, "ack-enabled") { f = f.copy(ackEnabled = it) }
            text(stringResource(R.string.tickets_within2BusinessDays), f.slaPromisePhrase, "sla-promise") { f = f.copy(slaPromisePhrase = it) }
            text(stringResource(R.string.tickets_acknowledgementBodyTextOptional), f.ackBodyText, "ack-body", multiline = true) { f = f.copy(ackBodyText = it) }
            toggle(stringResource(R.string.tickets_defaultForNewTickets), f.isDefaultForCreate, "default") { f = f.copy(isDefaultForCreate = it) }
            toggle(stringResource(R.string.tickets_monitoringInboxKeepOutOfThe), f.suppressAttention, "suppress-attention") { f = f.copy(suppressAttention = it) }
            toggle(stringResource(R.string.tickets_notifyOnNewTicket), f.notifyNewTicket, "notify-new-ticket") { f = f.copy(notifyNewTicket = it) }
            toggle(stringResource(R.string.tickets_noSlaExemptThisInboxS), f.slaExempt, "sla-exempt") { f = f.copy(slaExempt = it) }
            toggle(stringResource(R.string.tickets_closeSilent_toggle), f.closeSilentEnabled, "close-silent-enabled") { f = f.copy(closeSilentEnabled = it) }
            if (f.closeSilentEnabled) {
                Text(stringResource(R.string.tickets_closeSilent_help), style = MaterialTheme.typography.bodySmall)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = nudgeDays,
                        onValueChange = { nudgeDays = it },
                        label = { Text(stringResource(R.string.tickets_closeSilent_nudgeAfter)) },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f).testTag("tickets-inboxes-close-silent-nudge-days-${inbox.id}"),
                    )
                    OutlinedTextField(
                        value = closeDays,
                        onValueChange = { closeDays = it },
                        label = { Text(stringResource(R.string.tickets_closeSilent_closeAfter)) },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        modifier = Modifier.weight(1f).testTag("tickets-inboxes-close-silent-close-days-${inbox.id}"),
                    )
                }
                text(stringResource(R.string.tickets_closeSilent_nudgeText), f.closeSilentNudgeText, "close-silent-text", multiline = true) { f = f.copy(closeSilentNudgeText = it) }
            }
            if (state.status == FieldStatus.PENDING) {
                Text(stringResource(R.string.native_appSettings_pending), modifier = Modifier.testTag("tickets-inboxes-save-pending-${inbox.id}"))
            }
            if (state.status == FieldStatus.FAILED) {
                Text(
                    state.error?.let { stringResource(R.string.tickets_inboxSaveFailed, it) } ?: stringResource(R.string.native_appSettings_notSavedOffline),
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.testTag("tickets-inboxes-save-error-${inbox.id}"),
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = onDismiss, modifier = Modifier.testTag("tickets-inboxes-cancel")) { Text(stringResource(R.string.kernel_common_cancel)) }
                PrimaryButton(
                    text = stringResource(if (state.status == FieldStatus.SAVING) R.string.kernel_common_saving else R.string.kernel_common_save),
                    onClick = {
                        onSave(
                            f.copy(
                                name = f.name.trim().ifEmpty { inbox.name },
                                closeSilentNudgeDays = InboxSettings.parseDays(nudgeDays, InboxSettings.DEFAULT_NUDGE_DAYS),
                                closeSilentCloseDays = InboxSettings.parseDays(closeDays, InboxSettings.DEFAULT_CLOSE_DAYS),
                            ),
                        )
                    },
                    enabled = state.status != FieldStatus.SAVING,
                    testTag = SettingsTags.INBOX_SAVE,
                )
            }
        }
    }
}

/** A new API inbox: a receiving bucket with no mailbox (web Create API inbox form). */
@Composable
private fun ApiInboxSheet(mailboxInboxes: List<InboxSettings>, busy: Boolean, onDismiss: () -> Unit, onCreate: (JsonObject) -> Unit) {
    var name by remember { mutableStateOf("") }
    var replyVia by remember { mutableStateOf("") }
    var replyFrom by remember { mutableStateOf("") }
    var team by remember { mutableStateOf("") }
    var restricted by remember { mutableStateOf(false) }
    var tried by remember { mutableStateOf(false) }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag("tickets-inboxes-api-form")) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text(stringResource(R.string.tickets_bugReports)) },
                singleLine = true,
                isError = tried && name.isBlank(),
                supportingText = if (tried && name.isBlank()) {
                    { Text(stringResource(R.string.tickets_nameIsRequired)) }
                } else {
                    null
                },
                modifier = Modifier.fillMaxWidth().testTag("tickets-api-inbox-name"),
            )
            Picker(
                current = replyVia,
                choices = listOf("" to stringResource(R.string.tickets_noReplyViaInternalOnly)) + mailboxInboxes.map { it.id to it.name },
                enabled = true,
                testTag = "tickets-api-inbox-reply-via",
                label = stringResource(R.string.tickets_mailbox),
            ) { replyVia = it }
            OutlinedTextField(replyFrom, { replyFrom = it }, label = { Text(stringResource(R.string.tickets_replyFromEmailOptional)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("tickets-api-inbox-reply-from"))
            OutlinedTextField(team, { team = it }, label = { Text(stringResource(R.string.tickets_defaultTeam)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("tickets-api-inbox-team"))
            val restrictedLabel = stringResource(R.string.tickets_restricted)
            Row(Modifier.fillMaxWidth().clickable { restricted = !restricted }.testTag("tickets-api-inbox-sensitivity-row"), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.tickets_restricted), modifier = Modifier.weight(1f))
                Switch(checked = restricted, onCheckedChange = { restricted = it }, modifier = Modifier.testTag("tickets-api-inbox-sensitivity").semantics { contentDescription = restrictedLabel })
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = onDismiss, modifier = Modifier.testTag("tickets-inboxes-cancel")) { Text(stringResource(R.string.kernel_common_cancel)) }
                PrimaryButton(
                    text = stringResource(R.string.kernel_common_create),
                    onClick = {
                        tried = true
                        if (name.isNotBlank()) onCreate(InboxSettings.apiInboxParams(name, replyVia.ifEmpty { null }, replyFrom, team, restricted))
                    },
                    enabled = !busy,
                    testTag = "tickets-api-inbox-create",
                )
            }
        }
    }
}
