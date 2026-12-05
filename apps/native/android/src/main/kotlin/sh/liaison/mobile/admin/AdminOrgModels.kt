// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.admin

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.admin.AdminRights
import sh.liaison.core.admin.ExportDownload
import sh.liaison.core.admin.ExportRow
import sh.liaison.core.admin.ImportRunRow
import sh.liaison.core.admin.ImportSource
import sh.liaison.core.admin.ImportUploadInterrupted
import sh.liaison.core.admin.ImportUploader
import sh.liaison.core.admin.OrgDraft
import sh.liaison.core.admin.RuleDraft
import sh.liaison.core.admin.TransactionPages
import sh.liaison.core.admin.UndoOutcome
import sh.liaison.core.admin.UsageFilters
import sh.liaison.core.admin.UsageRange
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.contract.GetCreditBalanceData
import sh.liaison.core.contract.GetCreditUsageData
import sh.liaison.core.contract.GetDocumentTemplateData
import sh.liaison.core.contract.ListDocumentRecordTypesDataItem
import sh.liaison.core.contract.GetOrgData
import sh.liaison.core.contract.GetOrgUsageData
import sh.liaison.core.contract.GetSystemHealthResponse
import sh.liaison.core.contract.GetVersionCheckData
import sh.liaison.core.contract.ListDocumentTemplateRulesDataItem
import sh.liaison.core.contract.ListDocumentTemplatesDataItem
import sh.liaison.core.contract.ListImportTransformsDataItem
import sh.liaison.core.contract.PreviewImportData
import sh.liaison.mobile.R

// ---- organization ---------------------------------------------------------------------------

data class OrgState(
    val org: Load<GetOrgData> = Load(),
    val draft: OrgDraft? = null,
    val usage: Load<GetOrgUsageData> = Load(),
    val exports: Load<List<ExportRow>> = Load(),
    val imports: Load<List<ImportRunRow>> = Load(),
    val rights: AdminRights = AdminRights(emptyList()),
    val saving: Boolean = false,
    val starting: Boolean = false,
    val downloading: String? = null,
    val undoing: String? = null,
)

/**
 * Settings > Organization: name, zone and locale; storage use; the org export (start keyed,
 * statuses re-read while one is built, a fresh link at each Download, the archive to the
 * share sheet); imports with Undo. Each section loads and fails on its own.
 */
class OrgModel(
    private val deps: AdminDeps,
    private val scope: CoroutineScope,
    private val notify: (Notice) -> Unit,
    private val now: () -> Long = { System.currentTimeMillis() },
    private val validZone: (String) -> Boolean = { runCatching { java.time.ZoneId.of(it) }.isSuccess },
) {
    private val org = MutableStateFlow(Load<GetOrgData>())
    private val usage = MutableStateFlow(Load<GetOrgUsageData>())
    private val exports = MutableStateFlow(Load<List<ExportRow>>())
    private val imports = MutableStateFlow(Load<List<ImportRunRow>>())
    private val _state = MutableStateFlow(OrgState())
    val state: StateFlow<OrgState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private val busy = MutableStateFlow(false)

    fun start() {
        scope.launch { _state.update { it.copy(rights = deps.rights()) } }
        scope.launch {
            loadInto(deps, org, { deps.cached { it.org() } }, { v -> deps.store { it.putOrg(v) } }) { deps.client.org() }
            _state.update { s -> s.copy(org = org.value, draft = s.draft ?: org.value.value?.let { OrgDraft(it.name, it.timezone, it.defaultLocale) }) }
        }
        scope.launch {
            loadInto(deps, usage, { deps.cached { it.usage() } }, { v -> deps.store { it.putUsage(v) } }) { deps.client.usage() }
            _state.update { it.copy(usage = usage.value) }
        }
        loadExports()
        loadImports()
    }

    private fun loadExports(): kotlinx.coroutines.Job = scope.launch {
        val cached = deps.cached { it.exports() }
        exports.value = Load(cached?.value?.map { ExportRow.of(it, now()) }, loading = true, stale = cached?.stale ?: false)
        try {
            val raw = deps.client.exports(now())
            exports.value = Load(raw, loading = false)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            deps.handle(e)
            exports.update { Load(it.value, loading = false, failed = problemOf(e), stale = it.value != null) }
        }
        _state.update { it.copy(exports = exports.value) }
        // While an archive is being built, its row follows (the web polls the same way).
        if (exports.value.value?.let(ExportRow::anyRunning) == true && !deps.offline()) {
            delay(POLL_MS)
            loadExports()
        }
    }

    private fun loadImports(): kotlinx.coroutines.Job = scope.launch {
        loadInto(deps, imports, null, null) { deps.client.importRuns() }
        _state.update { it.copy(imports = imports.value) }
    }

    fun edit(draft: OrgDraft) = _state.update { it.copy(draft = draft) }

    fun save() {
        val before = _state.value.org.value ?: return
        val draft = _state.value.draft ?: return
        draft.problem(validZone)?.let { key ->
            notify(Notice.Text(if (key == "kernel.settingsUi.invalidTimezone") R.string.kernel_settingsUi_invalidTimezone else R.string.native_admin_nameRequired))
            return
        }
        scope.write(deps, notify, busy) {
            _state.update { it.copy(saving = true) }
            try {
                val v = deps.client.saveOrg(before, draft)
                org.value = Load(v, loading = false)
                _state.update { it.copy(org = org.value, draft = OrgDraft(v.name, v.timezone, v.defaultLocale)) }
                deps.store { it.putOrg(v) }
                notify(Notice.Text(R.string.kernel_settingsUi_organizationUpdated))
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    fun startExport() = scope.write(deps, notify, busy) {
        _state.update { it.copy(starting = true) }
        try {
            val key = keys.key("export")
            try {
                deps.client.startExport(key)
            } catch (e: sh.liaison.core.api.ApiError.Http) {
                keys.failed("export", e)
                // One already running: it is the export the person asked for.
                if (e.code != "ORG_EXPORT_RUNNING") throw e
            } catch (e: Throwable) {
                keys.failed("export", e)
                throw e
            }
            keys.answered("export")
            loadExports()
        } finally {
            _state.update { it.copy(starting = false) }
        }
    }

    /** Fetches a fresh link for [row] and hands it to [deliver] (the platform streams it to a file and the share sheet). */
    fun download(row: ExportRow, deliver: suspend (ExportDownload, Map<String, String>) -> Boolean) {
        if (!row.canDownload) return
        scope.write(deps, notify) {
            _state.update { it.copy(downloading = row.id) }
            try {
                val link = deps.client.exportDownload(row.id, now())
                if (!deliver(link, deps.client.headersFor(link))) notify(Notice.Text(R.string.kernel_orgExport_downloadFailed))
            } finally {
                _state.update { it.copy(downloading = null) }
            }
        }
    }

    fun undo(row: ImportRunRow) = scope.write(deps, notify) {
        _state.update { it.copy(undoing = row.id) }
        try {
            when (val r = deps.client.undoImport(row.id)) {
                is UndoOutcome.Done -> notify(Notice.Text(R.string.kernel_imports_card_undone, listOf(r.deleted.toString(), r.kept.toString())))
                is UndoOutcome.Refused -> notify(Notice.Text(undoRes(r.key)))
            }
            loadImports().join()
        } finally {
            _state.update { it.copy(undoing = null) }
        }
    }

    fun refreshImports() {
        loadImports()
    }

    private fun undoRes(key: String): Int = when (key) {
        "kernel.imports.errors.forbidden" -> R.string.kernel_imports_errors_forbidden
        "kernel.imports.errors.locked" -> R.string.kernel_imports_errors_locked
        "kernel.imports.errors.not_final" -> R.string.kernel_imports_errors_not_final
        "kernel.imports.errors.already_undone" -> R.string.kernel_imports_errors_already_undone
        "kernel.imports.errors.not_found" -> R.string.kernel_imports_errors_not_found
        "kernel.imports.errors.rate_limited" -> R.string.kernel_imports_errors_rate_limited
        else -> R.string.kernel_imports_undoFailed
    }

    companion object {
        const val POLL_MS = 5_000L
    }
}

// ---- new import -----------------------------------------------------------------------------

data class NewImportState(
    val transforms: Load<List<ListImportTransformsDataItem>> = Load(),
    val transformId: String? = null,
    val fileName: String? = null,
    val fileId: String? = null,
    /** Upload progress 0..1 while sending; null when idle. */
    val progress: Double? = null,
    val sourceLabel: String = "",
    val placeholders: Boolean = false,
    val preview: PreviewImportData? = null,
    val busy: Boolean = false,
    val problem: Int? = null,
    val started: Boolean = false,
)

/**
 * New import (web NewImport): a file from the document picker uploaded in presigned parts
 * (resumable: picking the same file again continues), a transform, a source label, a
 * preview with counts, then a keyed start.
 */
class NewImportModel(private val deps: AdminDeps, private val uploader: ImportUploader, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val transforms = MutableStateFlow(Load<List<ListImportTransformsDataItem>>())
    private val _state = MutableStateFlow(NewImportState())
    val state: StateFlow<NewImportState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private val busy = MutableStateFlow(false)
    /** A stopped upload per file (name and size): the same file picked again continues it. */
    private val interrupted = HashMap<String, String>()

    fun start() = scope.launch {
        loadInto(deps, transforms, null, null) { deps.client.transforms() }
        _state.update { it.copy(transforms = transforms.value) }
    }

    fun pickTransform(id: String) = _state.update { it.copy(transformId = id, preview = null, problem = null) }

    fun edit(label: String, placeholders: Boolean) = _state.update { it.copy(sourceLabel = label, placeholders = placeholders, preview = null) }

    fun upload(source: ImportSource) {
        val fileKey = "${source.name}|${source.size}"
        scope.write(deps, notify, busy) {
            _state.update { it.copy(fileName = source.name, fileId = null, progress = 0.0, preview = null, problem = null) }
            try {
                val id = uploader.upload(source, keys.key("upload", fileKey), interrupted[fileKey]) { p -> _state.update { it.copy(progress = p) } }
                keys.answered("upload")
                interrupted.remove(fileKey)
                _state.update { it.copy(fileId = id, progress = null) }
            } catch (e: ImportUploadInterrupted) {
                interrupted[fileKey] = e.uploadId
                _state.update { it.copy(progress = null, problem = R.string.kernel_imports_errors_upload_interrupted) }
            } catch (e: Throwable) {
                _state.update { it.copy(progress = null, problem = R.string.native_admin_uploadFailed) }
                if (e is CancellationException) throw e
            }
        }
    }

    fun preview() {
        val s = _state.value
        val t = s.transforms.value?.firstOrNull { it.id == s.transformId } ?: return
        if (t.sourceType == "upload" && s.fileId == null) return
        scope.write(deps, notify, busy) {
            _state.update { it.copy(busy = true, problem = null) }
            try {
                val p = deps.client.previewImport(t, listOfNotNull(s.fileId), s.sourceLabel, s.placeholders)
                _state.update { it.copy(preview = p) }
            } catch (e: sh.liaison.core.api.ApiError.Http) {
                _state.update { it.copy(problem = R.string.kernel_imports_new_failed) }
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun startImport(onStarted: () -> Unit) {
        val p = _state.value.preview ?: return
        scope.write(deps, notify, busy) {
            _state.update { it.copy(busy = true) }
            try {
                val key = keys.key("start", p.previewId)
                try {
                    deps.client.startImport(p.previewId, key)
                } catch (e: Throwable) {
                    keys.failed("start", e)
                    if (e is sh.liaison.core.api.ApiError.Http) {
                        _state.update { it.copy(problem = R.string.kernel_imports_new_failed) }
                        return@write
                    }
                    throw e
                }
                keys.answered("start")
                _state.update { it.copy(started = true) }
                onStarted()
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }
}

// ---- usage ----------------------------------------------------------------------------------

data class UsageState(
    val balance: Load<GetCreditBalanceData> = Load(),
    val range: UsageRange = UsageRange.MONTH,
    val activity: Load<GetCreditUsageData> = Load(),
    val filters: UsageFilters = UsageFilters(),
    val transactions: Load<TransactionPages> = Load(),
    val loadingMore: Boolean = false,
)

/** Settings > Usage: read only (S14: no plan, upgrade, top-up or billing control anywhere). */
class UsageModel(private val deps: AdminDeps, private val scope: CoroutineScope, private val now: () -> Long = { System.currentTimeMillis() }) {
    private val balance = MutableStateFlow(Load<GetCreditBalanceData>())
    private val activity = MutableStateFlow(Load<GetCreditUsageData>())
    private val transactions = MutableStateFlow(Load<TransactionPages>())
    private val _state = MutableStateFlow(UsageState())
    val state: StateFlow<UsageState> = _state.asStateFlow()

    fun start() {
        scope.launch {
            loadInto(deps, balance, { deps.cached { it.balance() } }, { v -> deps.store { it.putBalance(v) } }) { deps.client.balance() }
            _state.update { it.copy(balance = balance.value) }
        }
        loadActivity()
        loadTransactions()
    }

    fun setRange(r: UsageRange) {
        _state.update { it.copy(range = r) }
        loadActivity()
    }

    fun setFilters(f: UsageFilters) {
        _state.update { it.copy(filters = f) }
        loadTransactions()
    }

    private fun loadActivity() = scope.launch {
        val s = _state.value
        loadInto(deps, activity, null, null) { deps.client.activity(s.range, now(), s.filters.userId) }
        _state.update { it.copy(activity = activity.value) }
    }

    private fun loadTransactions() = scope.launch {
        transactions.value = Load()
        loadInto(deps, transactions, null, null) { deps.client.nextTransactions(TransactionPages(), _state.value.filters) }
        _state.update { it.copy(transactions = transactions.value) }
    }

    fun loadMore() {
        val current = _state.value.transactions.value ?: return
        if (!current.hasMore || _state.value.loadingMore || deps.offline()) return
        _state.update { it.copy(loadingMore = true) }
        scope.launch {
            try {
                val next = deps.client.nextTransactions(current, _state.value.filters)
                _state.update { it.copy(transactions = Load(next, loading = false), loadingMore = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                deps.handle(e)
                _state.update { it.copy(loadingMore = false, transactions = it.transactions.copy(failed = problemOf(e))) }
            }
        }
    }

    fun retry() = start()
}

// ---- system ---------------------------------------------------------------------------------

data class SystemState(
    val version: Load<GetVersionCheckData> = Load(),
    val health: Load<GetSystemHealthResponse> = Load(),
    val updateChecks: Boolean? = null,
    val saving: Boolean = false,
)

class SystemModel(private val deps: AdminDeps, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val version = MutableStateFlow(Load<GetVersionCheckData>())
    private val health = MutableStateFlow(Load<GetSystemHealthResponse>())
    private val _state = MutableStateFlow(SystemState())
    val state: StateFlow<SystemState> = _state.asStateFlow()
    private val busy = MutableStateFlow(false)

    fun start() {
        scope.launch {
            loadInto(deps, version, { deps.cached { it.version() } }, { v -> deps.store { it.putVersion(v) } }) { deps.client.versionCheck() }
            _state.update { it.copy(version = version.value, updateChecks = version.value.value?.enabled) }
        }
        scope.launch {
            loadInto(deps, health, null, null) { deps.client.health() }
            _state.update { it.copy(health = health.value) }
        }
    }

    fun setUpdateChecks(on: Boolean) = scope.write(deps, notify, busy) {
        _state.update { it.copy(saving = true) }
        try {
            val org = deps.client.setUpdateChecks(on)
            _state.update { it.copy(updateChecks = org.updateChecksEnabled) }
            notify(Notice.Text(if (org.updateChecksEnabled) R.string.kernel_settingsUi_updateChecksEnabled else R.string.kernel_settingsUi_updateChecksDisabled))
            start()
        } finally {
            _state.update { it.copy(saving = false) }
        }
    }
}

// ---- documents ------------------------------------------------------------------------------

class TemplatesModel(private val deps: AdminDeps, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(Load<List<ListDocumentTemplatesDataItem>>())
    val state: StateFlow<Load<List<ListDocumentTemplatesDataItem>>> = _state.asStateFlow()
    private val _recordTypes = MutableStateFlow<List<ListDocumentRecordTypesDataItem>>(emptyList())
    /** The labelled record types; empty until read (a row then shows the key). */
    val recordTypes: StateFlow<List<ListDocumentRecordTypesDataItem>> = _recordTypes.asStateFlow()

    fun start() = scope.launch {
        if (_recordTypes.value.isEmpty()) runCatching { deps.client.recordTypes() }.onSuccess { _recordTypes.value = it }
        loadInto(deps, _state, { deps.cached { it.templates() } }, { v -> deps.store { it.putTemplates(v) } }) { deps.client.templates() }
    }
}

data class TemplateState(
    val template: Load<GetDocumentTemplateData> = Load(),
    val rules: Load<List<ListDocumentTemplateRulesDataItem>> = Load(),
    /** The rule being edited ("" a new one) and its form. */
    val editing: Pair<String, RuleDraft>? = null,
    val previewing: Boolean = false,
    val saving: Boolean = false,
    /** After a create whose answer was lost: the rules are re-read before Create is offered again. */
    val rereading: Boolean = false,
    /** The labelled record types; empty until read (the key shows then). */
    val recordTypes: List<ListDocumentRecordTypesDataItem> = emptyList(),
)

class TemplateModel(private val deps: AdminDeps, private val templateId: String, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val template = MutableStateFlow(Load<GetDocumentTemplateData>())
    private val rules = MutableStateFlow(Load<List<ListDocumentTemplateRulesDataItem>>())
    private val _state = MutableStateFlow(TemplateState())
    val state: StateFlow<TemplateState> = _state.asStateFlow()
    private val busy = MutableStateFlow(false)

    fun start() = scope.launch {
        loadInto(deps, template, null, null) { deps.client.template(templateId) }
        _state.update { it.copy(template = template.value) }
        if (_state.value.recordTypes.isEmpty()) runCatching { deps.client.recordTypes() }.onSuccess { types -> _state.update { it.copy(recordTypes = types) } }
        loadRules()
    }

    private suspend fun loadRules() {
        val t = template.value.value ?: return
        loadInto(deps, rules, null, null) {
            deps.client.rules(t.recordType).filter { r -> r.recordType == t.recordType && templateId in r.templateIds }
        }
        _state.update { it.copy(rules = rules.value, rereading = false) }
    }

    fun editRule(rule: ListDocumentTemplateRulesDataItem?) = _state.update { it.copy(editing = (rule?.id ?: "") to (rule?.let(RuleDraft::of) ?: RuleDraft())) }

    fun changeRule(d: RuleDraft) = _state.update { s -> s.copy(editing = s.editing?.let { it.first to d }) }

    fun cancelRule() = _state.update { it.copy(editing = null) }

    fun saveRule() {
        val (id, draft) = _state.value.editing ?: return
        val t = template.value.value ?: return
        if (draft.problem() != null) {
            notify(Notice.Text(R.string.native_admin_nameRequired))
            return
        }
        val recordType = t.recordType ?: return
        scope.write(deps, notify, busy) {
            _state.update { it.copy(saving = true) }
            try {
                if (id.isEmpty()) {
                    try {
                        deps.client.createRule(templateId, recordType, draft)
                    } catch (e: sh.liaison.core.api.ApiError) {
                        // Not keyed on the server: after a lost answer, read the rules before offering Create again.
                        if (e !is sh.liaison.core.api.ApiError.Http || e.isServerError) {
                            _state.update { it.copy(rereading = true, editing = null) }
                            loadRules()
                        }
                        throw e
                    }
                } else {
                    deps.client.updateRule(id, draft)
                }
                _state.update { it.copy(editing = null) }
                loadRules()
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    fun setRuleEnabled(rule: ListDocumentTemplateRulesDataItem, on: Boolean) = scope.write(deps, notify) {
        deps.client.setRuleEnabled(rule.id, on)
        loadRules()
    }

    fun deleteRule(rule: ListDocumentTemplateRulesDataItem) = scope.write(deps, notify) {
        deps.client.deleteRule(rule.id)
        loadRules()
    }

    fun archive(onDone: () -> Unit) = scope.write(deps, notify, busy) {
        deps.client.archiveTemplate(templateId)
        onDone()
    }

    /** Renders the template with sample values; [deliver] opens the PDF in the system viewer. */
    fun preview(deliver: suspend (String, ByteArray) -> Boolean) = scope.write(deps, notify) {
        _state.update { it.copy(previewing = true) }
        try {
            val p = deps.client.preview(templateId)
            @OptIn(kotlin.io.encoding.ExperimentalEncodingApi::class)
            val bytes = kotlin.io.encoding.Base64.decode(p.pdfBase64)
            if (!deliver(p.filename, bytes)) notify(Notice.Text(R.string.kernel_documentsUi_previewFailed))
        } finally {
            _state.update { it.copy(previewing = false) }
        }
    }
}
