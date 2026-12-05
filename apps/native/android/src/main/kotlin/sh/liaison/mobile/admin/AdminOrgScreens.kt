// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.admin

import sh.liaison.core.api.Timestamps
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.admin.CreditLevel
import sh.liaison.core.admin.CreditsCard
import sh.liaison.core.admin.ExportRow
import sh.liaison.core.admin.ExportState
import sh.liaison.core.admin.ImportRunRow
import sh.liaison.core.admin.OrgDraft
import sh.liaison.core.admin.RuleDraft
import sh.liaison.core.admin.RuleWords
import sh.liaison.core.admin.TemplateList
import sh.liaison.core.admin.StorageLine
import sh.liaison.core.admin.TransactionKind
import sh.liaison.core.admin.UsageChart
import sh.liaison.core.admin.UsageFilters
import sh.liaison.core.admin.UsageRange
import sh.liaison.core.contract.ListDocumentRecordTypesDataItem
import sh.liaison.core.contract.ListDocumentTemplatesDataItem
import sh.liaison.core.contract.ListDocumentTemplatesDataItemKind
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader

/** A date-time as the phone writes it (the device's zone and locale), from an ISO instant. */
internal fun dateText(iso: String?): String {
    iso ?: return ""
    return runCatching {
        val instant = java.time.Instant.ofEpochMilli(Timestamps.epochMs(iso)!!)
        java.time.format.DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.MEDIUM).withZone(java.time.ZoneId.systemDefault()).format(instant)
    }.getOrDefault(iso)
}

internal fun sizeText(bytes: Long?): String {
    bytes ?: return ""
    val units = listOf("B", "KB", "MB", "GB", "TB")
    var v = bytes.toDouble()
    var i = 0
    while (v >= 1024 && i < units.lastIndex) { v /= 1024; i++ }
    return if (i == 0) "$bytes B" else String.format(java.util.Locale.getDefault(), "%.1f %s", v, units[i])
}

// ---- organization ---------------------------------------------------------------------------

class OrgActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onEdit: (OrgDraft) -> Unit,
    val onSave: () -> Unit,
    val onStartExport: () -> Unit,
    val onDownload: (ExportRow) -> Unit,
    val onUndo: (ImportRunRow) -> Unit,
    val onNewImport: () -> Unit,
)

/** Settings > Organization: one scrolling page of sections (web order), each loading and failing on its own. */
@Composable
fun OrgScreen(state: OrgState, offline: Boolean, actions: OrgActions) {
    var undo by rememberSaveable { mutableStateOf<String?>(null) }
    val writable = !offline
    AdminScaffold(stringResource(R.string.kernel_nav_section_org), AdminTags.ORG, offline, state.org.stale, actions.onBack) {
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "org") {
                SectionHeader(stringResource(R.string.kernel_nav_section_org))
                Loaded(state.org, actions.onRetry) { _ ->
                    val d = state.draft ?: return@Loaded
                    Column {
                        OutlinedTextField(d.name, { actions.onEdit(d.copy(name = it)) }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(AdminTags.orgField("name")), label = { Text(stringResource(R.string.kernel_settingsUi_organizationName)) }, singleLine = true, enabled = writable)
                        OutlinedTextField(d.timezone, { actions.onEdit(d.copy(timezone = it)) }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(AdminTags.orgField("timezone")), label = { Text(stringResource(R.string.kernel_timezone)) }, singleLine = true, enabled = writable)
                        OutlinedTextField(d.defaultLocale, { actions.onEdit(d.copy(defaultLocale = it)) }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(AdminTags.orgField("locale")), label = { Text(stringResource(R.string.kernel_settingsUi_defaultLocale)) }, singleLine = true, enabled = writable)
                        PrimaryButton(stringResource(R.string.kernel_common_save), actions.onSave, Modifier.padding(16.dp), enabled = writable && !state.saving, testTag = AdminTags.ORG_SAVE)
                    }
                }
            }
            item(key = "usage") {
                SectionHeader(stringResource(R.string.kernel_orgUsage_storageEstimate))
                Loaded(state.usage, actions.onRetry) { u ->
                    val e = u.storageEstimate
                    if (e == null) {
                        Muted(stringResource(R.string.native_admin_none))
                    } else {
                        val line = StorageLine.of(e)
                        Column {
                            Text(
                                if (line.limitGb != null) stringResource(R.string.kernel_orgUsage_storageEstimateValue, line.usedGb, line.limitGb!!) else stringResource(R.string.kernel_orgUsage_storageEstimateValueUnlimited, line.usedGb),
                                Modifier.padding(horizontal = 16.dp),
                            )
                            // Calm: a word, never an alarm colour (S14 keeps no plan control here).
                            if (line.over) Muted(stringResource(R.string.kernel_orgUsage_storageEstimateOver))
                            Muted(stringResource(if (line.partial) R.string.kernel_orgUsage_storageEstimatePartial else R.string.kernel_orgUsage_storageEstimateMeasured, dateText(line.measuredAt)))
                        }
                    }
                }
            }
            item(key = "exports") {
                SectionHeader(stringResource(R.string.kernel_orgExport_title))
                Muted(stringResource(R.string.kernel_orgExport_help))
                SecondaryButton(
                    stringResource(if (state.starting) R.string.kernel_orgExport_starting else R.string.kernel_orgExport_start), actions.onStartExport,
                    Modifier.padding(horizontal = 16.dp, vertical = 8.dp), enabled = writable && !state.starting, testTag = AdminTags.EXPORT_START,
                )
            }
            val exports = state.exports.value
            when {
                exports == null -> item(key = "exports-state") { Loaded(state.exports, actions.onRetry, notFound = R.string.kernel_orgExport_loadFailed) {} }
                exports.isEmpty() -> item(key = "exports-empty") { Muted(stringResource(R.string.kernel_orgExport_empty)) }
                else -> items(exports, key = { "x-${it.id}" }) { x -> ExportRowView(x, writable && state.downloading != x.id) { actions.onDownload(x) } }
            }
            item(key = "imports") {
                SectionHeader(stringResource(R.string.kernel_imports_title))
                Muted(stringResource(R.string.kernel_imports_help))
                if (state.rights.runImports) {
                    SecondaryButton(stringResource(R.string.kernel_imports_new_title), actions.onNewImport, Modifier.padding(horizontal = 16.dp, vertical = 8.dp), enabled = writable, testTag = AdminTags.NEW_IMPORT_BUTTON)
                }
            }
            val runs = state.imports.value
            when {
                runs == null -> item(key = "imports-state") { Loaded(state.imports, actions.onRetry) {} }
                runs.isEmpty() -> item(key = "imports-empty") { Muted(stringResource(R.string.kernel_imports_empty)) }
                else -> items(runs, key = { "i-${it.id}" }) { r ->
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            ListRow(
                                r.sourceLabel,
                                supporting = stringResource(R.string.kernel_imports_counts, r.created.toString(), r.skipped.toString(), r.failed.toString()),
                                meta = importStatus(r.statusKey),
                                testTag = AdminTags.importRun(r.id),
                            )
                        }
                        if (r.undoable && state.rights.undoImports) {
                            TextButton(onClick = { undo = r.id }, enabled = writable && state.undoing == null, modifier = Modifier.testTag(AdminTags.importUndo(r.id))) {
                                Text(stringResource(if (state.undoing == r.id) R.string.kernel_imports_undoing else R.string.kernel_imports_undo))
                            }
                        }
                    }
                }
            }
        }
    }
    undo?.let { id ->
        val run = state.imports.value?.firstOrNull { it.id == id }
        if (run != null) {
            ConfirmDialog(
                stringResource(R.string.native_admin_undoTitle, run.sourceLabel), stringResource(R.string.kernel_imports_undoConfirm),
                stringResource(R.string.kernel_imports_undoConfirmAction), { actions.onUndo(run) }, { undo = null },
            )
        }
    }
}

@Composable
private fun importStatus(key: String): String = stringResource(
    when (key) {
        "kernel.imports.status.running" -> R.string.kernel_imports_status_running
        "kernel.imports.status.done" -> R.string.kernel_imports_status_done
        "kernel.imports.status.failed" -> R.string.kernel_imports_status_failed
        "kernel.imports.status.cancelled" -> R.string.kernel_imports_status_cancelled
        "kernel.imports.status.undoing" -> R.string.kernel_imports_status_undoing
        "kernel.imports.status.undone" -> R.string.kernel_imports_status_undone
        else -> R.string.kernel_imports_status_queued
    },
)

@Composable
private fun ExportRowView(x: ExportRow, enabled: Boolean, onDownload: () -> Unit) {
    val status = stringResource(
        when (x.state) {
            ExportState.QUEUED -> R.string.kernel_orgExport_statusQueued
            ExportState.RUNNING -> R.string.kernel_orgExport_statusRunning
            ExportState.READY -> R.string.kernel_orgExport_statusCompleted
            ExportState.FAILED -> R.string.kernel_orgExport_statusFailed
            ExportState.EXPIRED -> R.string.kernel_orgExport_statusExpired
        },
    )
    val who = if (x.byOperator) stringResource(R.string.kernel_orgExport_operator) else x.requester.orEmpty()
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            ListRow(
                dateText(x.createdAt),
                supporting = listOfNotNull(
                    who.ifEmpty { null },
                    sizeText(x.bytes).ifEmpty { null },
                    x.expiresAt?.let { stringResource(R.string.kernel_orgExport_colExpires) + " " + dateText(it) },
                    x.failureKey?.let { stringResource(if (it == "kernel.orgExport.failedTooLarge") R.string.kernel_orgExport_failedTooLarge else R.string.kernel_orgExport_failedGeneric) },
                ).joinToString(" · "),
                meta = status,
                testTag = AdminTags.export(x.id),
            )
        }
        if (x.canDownload) {
            TextButton(onClick = onDownload, enabled = enabled, modifier = Modifier.testTag(AdminTags.exportDownload(x.id))) { Text(stringResource(R.string.kernel_orgExport_download)) }
        }
    }
}

// ---- new import -----------------------------------------------------------------------------

class NewImportActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onPickFile: () -> Unit,
    val onTransform: (String) -> Unit,
    val onEdit: (String, Boolean) -> Unit,
    val onPreview: () -> Unit,
    val onStart: () -> Unit,
)

@Composable
fun NewImportScreen(state: NewImportState, offline: Boolean, actions: NewImportActions) {
    val writable = !offline && !state.busy && state.progress == null
    AdminScaffold(stringResource(R.string.kernel_imports_new_title), AdminTags.NEW_IMPORT, offline, false, actions.onBack) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            Muted(stringResource(R.string.kernel_imports_new_help), Modifier.padding(top = 8.dp))
            SectionHeader(stringResource(R.string.kernel_imports_new_transform))
            Loaded(state.transforms, actions.onRetry) { ts ->
                if (ts.isEmpty()) {
                    Muted(stringResource(R.string.kernel_imports_new_noTransforms))
                } else {
                    Column {
                        for (t in ts) {
                            Row(
                                Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = writable) { actions.onTransform(t.id) }.padding(horizontal = 16.dp).testTag(AdminTags.transform(t.id)),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                RadioButton(selected = state.transformId == t.id, onClick = null)
                                Text(t.name, Modifier.padding(start = 12.dp))
                            }
                        }
                    }
                }
            }
            val transform = state.transforms.value?.firstOrNull { it.id == state.transformId }
            if (transform?.sourceType == "upload") {
                SectionHeader(stringResource(R.string.kernel_imports_new_files))
                state.fileName?.let { Text(it, Modifier.padding(horizontal = 16.dp)) }
                state.progress?.let { p ->
                    Muted(stringResource(R.string.kernel_imports_new_uploading, state.fileName.orEmpty(), (p * 100).toInt()))
                    LinearProgressIndicator(progress = { p.toFloat() }, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp))
                }
                SecondaryButton(stringResource(R.string.native_admin_pickFile), actions.onPickFile, Modifier.padding(16.dp), enabled = writable, testTag = AdminTags.IMPORT_PICK)
            }
            OutlinedTextField(
                state.sourceLabel, { actions.onEdit(it, state.placeholders) }, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(AdminTags.IMPORT_LABEL),
                label = { Text(stringResource(R.string.kernel_imports_new_sourceLabel)) }, singleLine = true, enabled = writable,
            )
            Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(state.placeholders, enabled = writable, role = Role.Checkbox) { actions.onEdit(state.sourceLabel, it) }.padding(horizontal = 16.dp).testTag(AdminTags.IMPORT_PLACEHOLDERS),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(state.placeholders, null)
                Text(stringResource(R.string.kernel_imports_new_placeholders), Modifier.padding(start = 12.dp))
            }
            state.problem?.let { ProblemLine(stringResource(it)) }
            PrimaryButton(
                stringResource(if (state.busy && state.preview == null) R.string.kernel_imports_new_previewing else R.string.kernel_imports_new_preview), actions.onPreview,
                Modifier.padding(16.dp), enabled = writable && transform != null && (transform.sourceType != "upload" || state.fileId != null), testTag = AdminTags.IMPORT_PREVIEW,
            )
            state.preview?.let { p ->
                for ((kind, c) in p.counts) Muted("$kind: " + stringResource(R.string.kernel_imports_counts, c.created.toString(), c.skipped.toString(), c.failed.toString()))
                val refusedPct = (p.errorRate * 100).toInt()
                if (p.errorRate > 0.05) Muted(stringResource(R.string.kernel_imports_new_tooManyRefused, refusedPct))
                PrimaryButton(
                    stringResource(if (state.busy) R.string.kernel_imports_new_starting else R.string.kernel_imports_new_start), actions.onStart,
                    Modifier.padding(16.dp), enabled = writable && p.errorRate <= 0.05, testTag = AdminTags.IMPORT_START,
                )
            }
        }
    }
}

// ---- usage ----------------------------------------------------------------------------------

class UsageActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onRange: (UsageRange) -> Unit,
    val onFilters: (UsageFilters) -> Unit,
    val onLoadMore: () -> Unit,
    val onAiModels: () -> Unit,
)

/**
 * Settings > Usage (charter settings:kernel:usage): credits left on a managed workspace or
 * the computed-spend note, activity bars, transactions with Load more. S14: no plan,
 * upgrade, top-up, billing or purchase control or link: purchases are history, as text.
 */
@Composable
fun UsageScreen(state: UsageState, offline: Boolean, nowMs: Long, actions: UsageActions) {
    AdminScaffold(stringResource(R.string.kernel_usage_title), AdminTags.USAGE, offline, state.balance.stale, actions.onBack) {
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "balance") {
                val b = state.balance.value
                when {
                    b != null -> {
                        val card = CreditsCard.of(b, nowMs)
                        if (card != null) CreditsCardView(card) else Muted(stringResource(R.string.kernel_usage_computedUsageDisclaimer), Modifier.padding(top = 8.dp))
                    }
                    state.balance.failed != null -> Column(Modifier.padding(16.dp)) {
                        Text(stringResource(R.string.kernel_usage_billingStateUnavailable), style = MaterialTheme.typography.titleSmall)
                        Muted(stringResource(R.string.kernel_usage_billingStateUnavailableHint))
                        TextButton(onClick = actions.onRetry, modifier = Modifier.testTag(AdminTags.RETRY)) { Text(stringResource(R.string.kernel_usage_retry)) }
                    }
                    else -> Loaded(state.balance, actions.onRetry) {}
                }
            }
            item(key = "activity") {
                SectionHeader(stringResource(R.string.kernel_usage_activity))
                Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (r in UsageRange.entries) {
                        FilterChip(state.range == r, { actions.onRange(r) }, { Text(stringResource(R.string.native_admin_lastDays, r.days)) }, Modifier.testTag(AdminTags.range(r.days)))
                    }
                }
                Loaded(state.activity, actions.onRetry) { u ->
                    val bars = UsageChart.bars(u)
                    if (bars.isEmpty()) Muted(stringResource(R.string.kernel_usage_noUsageData)) else UsageBars(bars.map { it.fraction }, stringResource(R.string.native_admin_chartDescription, bars.size))
                }
            }
            item(key = "txn-head") {
                SectionHeader(stringResource(R.string.kernel_usage_transactions))
                Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(state.filters.type == null, { actions.onFilters(state.filters.copy(type = null)) }, { Text(stringResource(R.string.kernel_usage_allTypes)) }, Modifier.testTag(AdminTags.typeFilter("all")))
                    for ((wire, key) in TransactionKind.FILTERS) {
                        FilterChip(state.filters.type == wire, { actions.onFilters(state.filters.copy(type = wire)) }, { Text(stringResource(typeFilterRes(key))) }, Modifier.testTag(AdminTags.typeFilter(wire)))
                    }
                }
            }
            val pages = state.transactions.value
            if (pages == null) {
                item(key = "txn-state") {
                    if (state.transactions.failed != null) {
                        Column(Modifier.padding(16.dp)) {
                            Text(stringResource(R.string.kernel_usage_couldNotLoadTransactions))
                            TextButton(onClick = actions.onRetry, modifier = Modifier.testTag(AdminTags.RETRY)) { Text(stringResource(R.string.kernel_usage_retry)) }
                        }
                    } else {
                        Loaded(state.transactions, actions.onRetry) {}
                    }
                }
            } else {
                if (pages.rows.isEmpty()) item(key = "txn-empty") { Muted(stringResource(R.string.kernel_usage_noTransactions)) }
                items(pages.rows, key = { "t-${it.id}" }) { t ->
                    ListRow(
                        listOfNotNull(TransactionKind.key(t.type)?.let { stringResource(txnRes(it)) } ?: if (t.type == "byok_usage") "BYOK" else t.type, t.model).joinToString(" · "),
                        supporting = listOfNotNull(t.userName, dateText(t.createdAt)).joinToString(" · "),
                        meta = t.amount,
                        testTag = AdminTags.transaction(t.id),
                    )
                }
                if (pages.hasMore) item(key = "txn-more") {
                    SecondaryButton(stringResource(R.string.kernel_usage_loadMore), actions.onLoadMore, Modifier.padding(16.dp), enabled = !state.loadingMore && !offline, testTag = AdminTags.LOAD_MORE)
                }
            }
            item(key = "keys") {
                HorizontalDivider(Modifier.padding(vertical = 8.dp))
                ListRow(stringResource(R.string.kernel_usage_manageKeys), onClick = actions.onAiModels, testTag = AdminTags.AI_MODELS)
            }
        }
    }
}

private fun typeFilterRes(key: String): Int = when (key) {
    "kernel.usage.typeTopUp" -> R.string.kernel_usage_typeTopUp
    "kernel.usage.typeReset" -> R.string.kernel_usage_typeReset
    else -> R.string.kernel_usage_typeUsage
}

private fun txnRes(key: String): Int = when (key) {
    "kernel.settingsUi.txn.tool" -> R.string.kernel_settingsUi_txn_tool
    "kernel.settingsUi.txn.topUp" -> R.string.kernel_settingsUi_txn_topUp
    "kernel.settingsUi.txn.reset" -> R.string.kernel_settingsUi_txn_reset
    "kernel.settingsUi.txn.refund" -> R.string.kernel_settingsUi_txn_refund
    else -> R.string.kernel_settingsUi_txn_usage
}

@Composable
private fun CreditsCardView(card: CreditsCard) {
    Column(Modifier.fillMaxWidth().padding(16.dp).testTag(AdminTags.CREDITS), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(R.string.kernel_usage_creditsLeft), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(stringResource(R.string.kernel_usage_creditsAmount, card.total), style = MaterialTheme.typography.headlineSmall)
        Text(stringResource(R.string.kernel_usage_creditsBreakdown, card.included, card.purchased), style = MaterialTheme.typography.bodyMedium)
        LinearProgressIndicator(progress = { (card.usedPercent / 100).toFloat() }, modifier = Modifier.fillMaxWidth())
        Text(stringResource(R.string.kernel_usage_periodAvailable, card.used, card.available), style = MaterialTheme.typography.bodySmall)
        card.resetsInDays?.let { Text(stringResource(R.string.kernel_usage_resetsInDays, it), style = MaterialTheme.typography.bodySmall) }
        // Calm UI: the level is a plain word, never an alarm colour or banner.
        when (card.level) {
            CreditLevel.RUNNING_LOW -> Text(stringResource(R.string.kernel_usage_runningLow), style = MaterialTheme.typography.bodySmall)
            CreditLevel.DEPLETED -> Text(stringResource(R.string.kernel_usage_depleted), style = MaterialTheme.typography.bodySmall)
            CreditLevel.OK -> {}
        }
    }
}

/** The activity bars (D23: drawn on a Canvas, no chart library). */
@Composable
private fun UsageBars(fractions: List<Double>, description: String) {
    val color = MaterialTheme.colorScheme.primary
    Canvas(Modifier.fillMaxWidth().height(120.dp).padding(horizontal = 16.dp, vertical = 8.dp).semantics { contentDescription = description }) {
        val n = fractions.size
        if (n == 0) return@Canvas
        val slot = size.width / n
        val bar = (slot * 0.7f).coerceAtLeast(1f)
        fractions.forEachIndexed { i, f ->
            val h = (size.height * f.toFloat()).coerceAtLeast(1f)
            drawRoundRect(color, Offset(i * slot + (slot - bar) / 2, size.height - h), Size(bar, h), CornerRadius(2f, 2f))
        }
    }
}

// ---- system ---------------------------------------------------------------------------------

/** Settings > System (self-hosted): running and latest version, channel, update availability, release notes, update checks, health. */
@Composable
fun SystemScreen(state: SystemState, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit, onReleaseNotes: (String) -> Unit, onUpdateChecks: (Boolean) -> Unit) {
    AdminScaffold(stringResource(R.string.kernel_settingsUi_system), AdminTags.SYSTEM, offline, state.version.stale, onBack) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            Loaded(state.version, onRetry) { v ->
                Column {
                    ListRow(stringResource(R.string.kernel_settingsUi_running), supporting = v.running)
                    ListRow(stringResource(R.string.kernel_settingsUi_channel), supporting = stringResource(if (v.channel == "nightly") R.string.kernel_settingsUi_channelNightly else R.string.kernel_settingsUi_channelRelease))
                    v.latest?.let { ListRow(stringResource(R.string.kernel_settingsUi_latest), supporting = it + if (v.stale == true) " " + stringResource(R.string.kernel_settingsUi_stale) else "") }
                    if (v.securityUpdateAvailable()) {
                        ListRow(stringResource(R.string.kernel_settingsUi_securityUpdateAvailable), supporting = v.latest)
                    } else if (v.updateAvailable) {
                        ListRow(stringResource(R.string.kernel_settingsUi_updateAvailable), supporting = v.latest)
                    }
                    v.latestUrl?.let { url -> ListRow(stringResource(R.string.kernel_settingsUi_releaseNotes), onClick = { onReleaseNotes(url) }, testTag = AdminTags.RELEASE_NOTES) }
                }
            }
            state.updateChecks?.let { on ->
                SectionHeader(stringResource(R.string.kernel_settingsUi_updateChecks))
                ToggleRow(stringResource(R.string.kernel_settingsUi_updateChecks), on, AdminTags.UPDATE_CHECKS, stringResource(R.string.kernel_settingsUi_periodicallyCheckGithubForNewerLiaison), enabled = !offline && !state.saving, onChange = onUpdateChecks)
            }
            state.health.value?.let { h ->
                SectionHeader(stringResource(R.string.kernel_settingsUi_dependencies))
                ListRow("db", meta = h.dependencies.db.wire)
                ListRow("redis", meta = h.dependencies.redis.wire)
                ListRow("meilisearch", meta = h.dependencies.meilisearch.wire)
                ListRow("objectStorage", meta = h.dependencies.objectStorage.wire)
                Muted(stringResource(R.string.kernel_settingsUi_migrationHead) + " " + h.migrationHead)
            }
        }
    }
}

private fun sh.liaison.core.contract.GetVersionCheckData.securityUpdateAvailable(): Boolean = updateAvailable && securityUpdate

// ---- documents ------------------------------------------------------------------------------

@Composable
internal fun kindText(kind: ListDocumentTemplatesDataItemKind): String = stringResource(
    if (kind == ListDocumentTemplatesDataItemKind.PDF_FORM) R.string.kernel_documentsUi_kindPdfForm else R.string.kernel_documentsUi_kindRichText,
)

@Composable
fun TemplatesScreen(
    state: Load<List<ListDocumentTemplatesDataItem>>,
    offline: Boolean,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    recordTypes: List<ListDocumentRecordTypesDataItem> = emptyList(),
    onOpen: (String) -> Unit,
) {
    AdminScaffold(stringResource(R.string.kernel_nav_section_documents), AdminTags.TEMPLATES, offline, state.stale, onBack) {
        Loaded(state, onRetry, notFound = R.string.kernel_documentsUi_loadFailed) { ts ->
            LazyColumn(Modifier.fillMaxSize()) {
                item(key = "intro") { Muted(stringResource(R.string.kernel_documentsUi_intro), Modifier.padding(top = 8.dp)) }
                if (ts.isEmpty()) item(key = "empty") { EmptyState(stringResource(R.string.kernel_documentsUi_empty)) }
                items(ts, key = { it.id }) { t ->
                    ListRow(
                        t.name,
                        supporting = listOfNotNull(kindText(t.kind), TemplateList.recordTypeLabel(t.recordType, recordTypes) ?: stringResource(R.string.kernel_documentsUi_noRecordType)).joinToString(" · "),
                        meta = stringResource(if (t.enabled) R.string.kernel_documentsUi_on else R.string.kernel_documentsUi_off),
                        onClick = { onOpen(t.id) },
                        testTag = AdminTags.template(t.id),
                    )
                }
            }
        }
    }
}

class TemplateActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onPreview: () -> Unit,
    val onArchive: () -> Unit,
    val onOpenWeb: () -> Unit,
    val onEditRule: (sh.liaison.core.contract.ListDocumentTemplateRulesDataItem?) -> Unit,
    val onChangeRule: (RuleDraft) -> Unit,
    val onSaveRule: () -> Unit,
    val onCancelRule: () -> Unit,
    val onRuleEnabled: (sh.liaison.core.contract.ListDocumentTemplateRulesDataItem, Boolean) -> Unit,
    val onDeleteRule: (sh.liaison.core.contract.ListDocumentTemplateRulesDataItem) -> Unit,
)

/** A template: what it is, Preview (sample values, the system viewer), Archive, Edit on desktop or web (D22), its rules. */
@Composable
fun TemplateScreen(state: TemplateState, offline: Boolean, actions: TemplateActions) {
    var confirm by rememberSaveable { mutableStateOf<String?>(null) }
    val t = state.template.value
    val writable = !offline
    AdminScaffold(t?.name ?: stringResource(R.string.kernel_nav_section_documents), AdminTags.TEMPLATE, offline, false, actions.onBack) {
        Loaded(state.template, actions.onRetry, notFound = R.string.kernel_documentsUi_loadFailed) { tpl ->
            LazyColumn(Modifier.fillMaxSize()) {
                item(key = "meta") {
                    ListRow(stringResource(R.string.kernel_documentsUi_kind), supporting = kindText(tpl.kind))
                    ListRow(stringResource(R.string.kernel_documentsUi_recordType), supporting = TemplateList.recordTypeLabel(tpl.recordType, state.recordTypes) ?: stringResource(R.string.kernel_documentsUi_noRecordType))
                    ListRow(stringResource(R.string.kernel_documentsUi_status), supporting = stringResource(if (tpl.enabled) R.string.kernel_documentsUi_on else R.string.kernel_documentsUi_off))
                    Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        PrimaryButton(stringResource(R.string.kernel_documentsUi_previewRun), actions.onPreview, enabled = writable && !state.previewing, testTag = AdminTags.PREVIEW)
                        SecondaryButton(stringResource(R.string.kernel_documentsUi_archive), { confirm = "archive" }, enabled = writable, testTag = AdminTags.ARCHIVE)
                    }
                    Muted(stringResource(R.string.kernel_documentsUi_previewSampleNote))
                    EditOnWebRow(actions.onOpenWeb)
                }
                item(key = "rules-head") {
                    SectionHeader(stringResource(R.string.kernel_documentsUi_tabRules))
                    if (tpl.recordType == null) Muted(stringResource(R.string.kernel_documentsUi_rulesNeedRecordType)) else Muted(stringResource(R.string.kernel_documentsUi_rulesIntro))
                }
                val rules = state.rules.value
                if (tpl.recordType != null) {
                    when {
                        rules == null -> item(key = "rules-state") { Loaded(state.rules, actions.onRetry) {} }
                        else -> {
                            if (rules.isEmpty()) item(key = "rules-empty") { Muted(stringResource(R.string.kernel_documentsUi_noRules)) }
                            items(rules, key = { "r-${it.id}" }) { r ->
                                val words = RuleWords.parts(r).map { (key, values) -> stringResource(ruleWordRes(key), values) }
                                Column(Modifier.testTag(AdminTags.rule(r.id))) {
                                    ToggleRow(r.name, r.enabled, "admin.rule.${r.id}.enabled", words.joinToString(" · ").ifEmpty { null }, enabled = writable) { actions.onRuleEnabled(r, it) }
                                    Row(Modifier.padding(horizontal = 8.dp)) {
                                        TextButton(onClick = { actions.onEditRule(r) }, enabled = writable, modifier = Modifier.testTag(AdminTags.ruleEdit(r.id))) { Text(stringResource(R.string.kernel_documentsUi_edit)) }
                                        TextButton(onClick = { confirm = "rule:${r.id}" }, enabled = writable, modifier = Modifier.testTag(AdminTags.ruleDelete(r.id))) { Text(stringResource(R.string.kernel_documentsUi_delete)) }
                                    }
                                }
                            }
                            item(key = "rule-add") {
                                // Not keyed on the server: one create at a time, and none while the list is re-read after a lost answer.
                                SecondaryButton(stringResource(R.string.kernel_documentsUi_addRule), { actions.onEditRule(null) }, Modifier.padding(16.dp), enabled = writable && !state.rereading && state.editing == null, testTag = AdminTags.ADD_RULE)
                            }
                        }
                    }
                }
                state.editing?.let { (_, d) -> item(key = "rule-form") { RuleForm(d, writable && !state.saving, actions) } }
            }
            when {
                confirm == "archive" -> ConfirmDialog(
                    stringResource(R.string.native_admin_archiveTitle, tpl.name), stringResource(R.string.kernel_documentsUi_archiveConfirm),
                    stringResource(R.string.kernel_documentsUi_archive), actions.onArchive, { confirm = null },
                )
                confirm?.startsWith("rule:") == true -> {
                    val rule = state.rules.value?.firstOrNull { it.id == confirm!!.removePrefix("rule:") }
                    if (rule != null) {
                        ConfirmDialog(stringResource(R.string.native_admin_deleteRuleTitle, rule.name), null, stringResource(R.string.kernel_documentsUi_delete), { actions.onDeleteRule(rule) }, { confirm = null })
                    }
                }
            }
        }
    }
}

private fun ruleWordRes(key: String): Int = when (key) {
    "kernel.documentsUi.ruleWhenSku" -> R.string.kernel_documentsUi_ruleWhenSku
    "kernel.documentsUi.ruleWhenCountry" -> R.string.kernel_documentsUi_ruleWhenCountry
    else -> R.string.kernel_documentsUi_ruleWhenCarrier
}

@Composable
private fun RuleForm(d: RuleDraft, enabled: Boolean, actions: TemplateActions) {
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag(AdminTags.RULE_FORM)) {
        @Composable
        fun field(value: String, label: Int, hint: Int? = null, change: (String) -> Unit) {
            OutlinedTextField(value, change, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(AdminTags.ruleField(label.toString())), label = { Text(stringResource(label)) }, singleLine = true, enabled = enabled,
                supportingText = hint?.let { { Text(stringResource(it)) } })
        }
        field(d.name, R.string.kernel_documentsUi_ruleName) { actions.onChangeRule(d.copy(name = it)) }
        field(d.sku, R.string.kernel_documentsUi_ruleSku, R.string.kernel_documentsUi_ruleValuesHint) { actions.onChangeRule(d.copy(sku = it)) }
        field(d.countryIso2, R.string.kernel_documentsUi_ruleCountries, R.string.kernel_documentsUi_ruleCountriesHint) { actions.onChangeRule(d.copy(countryIso2 = it)) }
        field(d.carrier, R.string.kernel_documentsUi_ruleCarriers) { actions.onChangeRule(d.copy(carrier = it)) }
        field(d.note, R.string.kernel_documentsUi_ruleNote) { actions.onChangeRule(d.copy(note = it)) }
        Row(Modifier.padding(horizontal = 8.dp)) {
            TextButton(onClick = actions.onCancelRule, modifier = Modifier.testTag(AdminTags.RULE_CANCEL)) { Text(stringResource(R.string.kernel_documentsUi_cancel)) }
            TextButton(onClick = actions.onSaveRule, enabled = enabled, modifier = Modifier.testTag(AdminTags.RULE_SAVE)) { Text(stringResource(R.string.kernel_documentsUi_save)) }
        }
    }
}
