// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.contract.UndoImportData
import sh.liaison.core.knowledge.ImportAccess
import sh.liaison.core.knowledge.ImportFile
import sh.liaison.core.knowledge.ImportRunView
import sh.liaison.core.knowledge.KnowledgePermissions
import sh.liaison.core.knowledge.NotionImport
import sh.liaison.core.knowledge.NotionPreview
import sh.liaison.core.knowledge.NotionRefusal
import sh.liaison.core.knowledge.ImportUploadInterrupted

enum class ImportStep { UPLOAD, PREVIEW, IMPORT, REPORT }

data class ImportState(
    val permissions: KnowledgePermissions = KnowledgePermissions.NONE,
    val ready: Boolean = false,
    val step: ImportStep = ImportStep.UPLOAD,
    val fileName: String? = null,
    val fileSize: Long = 0,
    /** Upload progress 0..1 while uploading; null otherwise. */
    val progress: Double? = null,
    /** The upload is done, the server reads the export (preview being made). */
    val reading: Boolean = false,
    val refusal: NotionRefusal? = null,
    /** The upload stopped: choosing the same file again continues it. */
    val uploadFailed: Boolean = false,
    val preview: NotionPreview? = null,
    val access: ImportAccess = ImportAccess.PRIVATE,
    val checking: Boolean = false,
    val starting: Boolean = false,
    val startFailed: Boolean = false,
    val run: ImportRunView? = null,
    val undoing: Boolean = false,
    val undoFailed: Boolean = false,
    val undone: UndoImportData? = null,
)

/**
 * Import from Notion (web `KnowledgeImportView`): Upload (the zip checked on the device,
 * then presigned parts, resumable), Preview (nothing created; the visibility choice
 * re-previews), Import (a keyed start: a retry never starts twice; progress read from the
 * run, which keeps going when the screen is left), Report (what did not come across, Undo).
 */
class ImportModel(
    private val deps: KnowledgeDeps,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (KnowledgeNotice) -> Unit,
) {
    private val notion = NotionImport(deps.client.api, deps.transport)
    private val _state = MutableStateFlow(ImportState())
    val state: StateFlow<ImportState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private var fileId: String? = null
    private var poll: Job? = null

    fun start() {
        scope.launch {
            _state.update { it.copy(permissions = deps.permissions()) }
            // A run of this person still going or finished: back to its progress or report.
            val userId = deps.userId()
            val resumable = if (userId != null && _state.value.permissions.importRun) runCatching { notion.resumable(userId, dismissed[deps.origin]) }.getOrNull() else null
            _state.update { it.copy(ready = true) }
            if (resumable != null) showRun(resumable)
        }
    }

    fun choose(file: ImportFile) {
        if (offline()) return notify(KnowledgeNotice.Offline)
        if (_state.value.progress != null) return
        _state.update { ImportState(permissions = it.permissions, ready = true, fileName = file.name, fileSize = file.size, progress = 0.0) }
        scope.launch {
            val refusal = runCatching { notion.precheck(file) }.getOrElse { NotionRefusal.OTHER }
            if (refusal != null) return@launch _state.update { it.copy(progress = null, refusal = refusal) }
            val resumeKey = "${deps.origin}|${file.name}|${file.size}"
            try {
                val id = notion.upload(
                    file,
                    resumeId = uploads[resumeKey],
                    onUpload = { uploads[resumeKey] = it },
                    onProgress = { p -> _state.update { it.copy(progress = p) } },
                )
                uploads.remove(resumeKey)
                fileId = id
                _state.update { it.copy(progress = null, reading = true) }
                preview()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                val r = NotionImport.refusalOf(e)
                _state.update { it.copy(progress = null, uploadFailed = r == NotionRefusal.OTHER || e is ImportUploadInterrupted, refusal = r.takeIf { x -> x != NotionRefusal.OTHER }) }
            }
        }
    }

    private suspend fun preview() {
        val id = fileId ?: return
        try {
            val p = notion.preview(id, _state.value.access)
            _state.update { it.copy(reading = false, checking = false, preview = p, refusal = p.refusal, step = if (p.refusal == null) ImportStep.PREVIEW else ImportStep.UPLOAD) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            _state.update { it.copy(reading = false, checking = false, refusal = NotionImport.refusalOf(e)) }
        }
    }

    /** Who can see the pages: the preview is made again for this choice ("Checking again…"). */
    fun setAccess(access: ImportAccess) {
        if (_state.value.access == access || _state.value.checking) return
        _state.update { it.copy(access = access, checking = true) }
        scope.launch { preview() }
    }

    fun chooseAnother() {
        fileId = null
        _state.update { ImportState(permissions = it.permissions, ready = true) }
    }

    /** Import: keyed on the preview, so a resend after a lost answer starts one run. */
    fun startImport() {
        val preview = _state.value.preview ?: return
        if (offline()) return notify(KnowledgeNotice.Offline)
        if (_state.value.starting || preview.nothingNew || preview.tooManyRefused) return
        val action = "start:${preview.previewId}"
        val key = keys.key(action)
        _state.update { it.copy(starting = true, startFailed = false) }
        scope.launch {
            try {
                val runId = notion.start(preview.previewId, key)
                keys.answered(action)
                showRun(notion.run(runId))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed(action, e)
                deps.handle(e)
                _state.update { it.copy(startFailed = true) }
            } finally {
                _state.update { it.copy(starting = false) }
            }
        }
    }

    private fun showRun(run: ImportRunView) {
        _state.update { it.copy(run = run, step = if (run.finished) ImportStep.REPORT else ImportStep.IMPORT) }
        if (run.active) follow(run.id)
    }

    private fun follow(id: String) {
        poll?.cancel()
        poll = scope.launch {
            while (true) {
                delay(POLL_MS)
                val run = runCatching { notion.run(id) }.getOrNull() ?: continue
                _state.update { it.copy(run = run, step = if (run.finished) ImportStep.REPORT else ImportStep.IMPORT) }
                if (!run.active) break
            }
        }
    }

    /** Undo the import (the confirm sheet first): what it made goes, changed items are kept. */
    fun undo() {
        val run = _state.value.run ?: return
        if (!_state.value.permissions.importUndo) return
        if (offline()) return notify(KnowledgeNotice.Offline)
        if (_state.value.undoing) return
        _state.update { it.copy(undoing = true, undoFailed = false) }
        scope.launch {
            try {
                val out = notion.undo(run.id)
                _state.update { it.copy(undone = out, run = it.run?.copy(status = "undone")) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                _state.update { it.copy(undoFailed = true) }
            } finally {
                _state.update { it.copy(undoing = false) }
            }
        }
    }

    /** "Import another export": this run is not offered again when the screen opens. */
    fun another() {
        _state.value.run?.let { dismissed[deps.origin] = it.id }
        poll?.cancel()
        chooseAnother()
    }

    companion object {
        const val POLL_MS: Long = 2_000

        /** Uploads that stopped, per server, file name and size: choosing the same file continues it. */
        private val uploads = HashMap<String, String>()

        /** The run the person moved on from, per server (web: dismissed in local storage). */
        private val dismissed = HashMap<String, String>()
    }
}
