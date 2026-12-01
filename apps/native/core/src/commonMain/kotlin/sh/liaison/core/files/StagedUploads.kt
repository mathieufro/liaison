// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.files

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Where a staged file is: uploading (with [StagedFile.progress]), uploaded, or failed. */
enum class StagedState { UPLOADING, UPLOADED, FAILED }

/** A file staged on a draft (a composer, a new page, an import): one chip of the strip. */
data class StagedFile(
    val localId: String,
    val name: String,
    val mimeType: String,
    val sizeBytes: Long,
    val state: StagedState,
    /** 0..1 while uploading. */
    val progress: Double = 0.0,
    /** The server's file id once uploaded. */
    val fileId: String? = null,
    /** Why it failed (the chip's "Attachment failed: {reason}"). */
    val refusal: UploadRefusal? = null,
) {
    val kind: FileKind get() = FileKind.of(name, mimeType)
    val canRetry: Boolean get() = state == StagedState.FAILED && refusal !is UploadRefusal.TooLarge
}

/** What staged files are uploaded onto and deleted from. */
interface StagedUploader {
    /** Uploads [file] as the draft's [ordinal]-th file; answers its file id. */
    @Throws(Exception::class, CancellationException::class)
    suspend fun upload(file: PickedFile, ordinal: Long, onProgress: (Double) -> Unit): String

    /** Deletes an uploaded file the person removed; true when it is gone (a 404 counts). */
    @Throws(Exception::class, CancellationException::class)
    suspend fun discard(fileId: String): Boolean

    /** Starts a fresh staging place (the old one holds a file that could not be removed). */
    fun restart()
}

/** The state a strip draws: the files and whether a send is waiting on them. */
data class StagedUploadsState(
    val files: List<StagedFile> = emptyList(),
    /** Removals still running: a send waits for them (a removed file is never sent). */
    val discarding: Int = 0,
    /** A send was pressed while files were still uploading ("Queued"). */
    val sendQueued: Boolean = false,
) {
    val uploading: Boolean get() = files.any { it.state == StagedState.UPLOADING }
    val failed: Boolean get() = files.any { it.state == StagedState.FAILED }

    /** Every file uploaded and no removal pending: the draft may go with exactly these files. */
    val ready: Boolean get() = !uploading && !failed && discarding == 0

    /** The ids to send, in the strip's order; null while not [ready]. */
    val fileIds: List<String>? get() = if (ready) files.mapNotNull { it.fileId } else null
}

/**
 * The files staged on one draft (web `composer-attachments.ts`, `StagedAttachmentChips`):
 * each picked file uploads at once, shows its progress, fails with a reason it can retry,
 * and can be removed. Sending waits for the uploads ([send] queues until they are done)
 * and never carries a removed file: a removed file still uploading is deleted when its
 * upload lands, and one whose deletion fails moves the draft to a fresh staging place
 * where the kept files go again (checklist 11).
 *
 * The bytes of a picked file stay in memory until the draft is sent or [clear]ed (a retry
 * needs them); [maxBytes] refuses a larger file before reading it ([addTooLarge]).
 */
class StagedUploads(
    private val scope: CoroutineScope,
    private val uploader: StagedUploader,
    val maxBytes: Long = DEFAULT_MAX_BYTES,
) {
    private val _state = MutableStateFlow(StagedUploadsState())
    val state: StateFlow<StagedUploadsState> = _state.asStateFlow()

    private val picked = HashMap<String, PickedFile>()
    private val attempts = HashMap<String, Any>()
    private val removedWhileUploading = HashSet<String>()
    private var queuedSend: (suspend (List<String>) -> Unit)? = null
    private var queuedFailed: (() -> Unit)? = null

    private var generation = 0
    private var counter = 0

    /** Stages [file] and starts its upload; answers its local id. */
    fun add(file: PickedFile): String {
        val id = "staged-${++counter}"
        if (file.sizeBytes > maxBytes) {
            _state.update { it.copy(files = it.files + StagedFile(id, file.name, file.mimeType, file.sizeBytes, StagedState.FAILED, refusal = UploadRefusal.TooLarge(null))) }
            return id
        }
        _state.update { it.copy(files = it.files + StagedFile(id, file.name, file.mimeType, file.sizeBytes, StagedState.UPLOADING)) }
        start(id, file)
        return id
    }

    /** A picked file over [maxBytes]: shown as failed, its bytes never read. */
    fun addTooLarge(name: String, mimeType: String, sizeBytes: Long): String {
        val id = "staged-${++counter}"
        _state.update { it.copy(files = it.files + StagedFile(id, name, mimeType, sizeBytes, StagedState.FAILED, refusal = UploadRefusal.TooLarge(null))) }
        return id
    }

    fun retry(localId: String) {
        val file = picked[localId] ?: return
        set(localId) { it.copy(state = StagedState.UPLOADING, progress = 0.0, refusal = null, fileId = null) }
        start(localId, file)
    }

    /** Takes a file off the draft; an uploaded one is deleted from the staging place. */
    fun remove(localId: String) {
        val row = _state.value.files.firstOrNull { it.localId == localId } ?: return
        picked.remove(localId)
        attempts.remove(localId)
        // One still uploading counts as a removal until it lands and is deleted: a send
        // waits for it, so the staging place never goes out holding it.
        val landing = row.state == StagedState.UPLOADING
        _state.update { it.copy(files = it.files.filterNot { f -> f.localId == localId }, discarding = it.discarding + if (landing) 1 else 0) }
        if (landing) removedWhileUploading += localId
        row.fileId?.let { discard(it) }
        flush()
    }

    /**
     * Sends with the staged files: at once when [StagedUploadsState.ready], else when the
     * uploads finish (the strip shows "Queued"). [onFailed] runs when a file failed meanwhile:
     * nothing is sent without it. Pressing again while queued cancels ([cancelSend]).
     */
    fun send(onFailed: () -> Unit, onReady: suspend (List<String>) -> Unit) {
        queuedSend = onReady
        queuedFailed = onFailed
        _state.update { it.copy(sendQueued = true) }
        flush()
    }

    fun cancelSend() {
        queuedSend = null
        queuedFailed = null
        _state.update { it.copy(sendQueued = false) }
    }

    /** Forgets the draft's files (sent, or the draft was discarded); bytes dropped. */
    fun clear() {
        generation++
        picked.clear()
        attempts.clear()
        removedWhileUploading.clear()
        queuedSend = null
        queuedFailed = null
        _state.value = StagedUploadsState()
    }

    private fun start(localId: String, file: PickedFile) {
        picked[localId] = file
        val attempt = Any()
        attempts[localId] = attempt
        val gen = generation
        fun current() = attempts[localId] === attempt && gen == generation
        scope.launch {
            try {
                val ordinal = _state.value.files.indexOfFirst { it.localId == localId }.coerceAtLeast(0).toLong()
                val fileId = uploader.upload(file, ordinal) { p -> if (current()) set(localId) { it.copy(progress = p.coerceIn(0.0, 1.0)) } }
                if (!current()) {
                    // Removed (or the draft restarted) while it uploaded: it must not ride along.
                    if (gen == generation) discard(fileId)
                    landed(localId)
                    return@launch
                }
                set(localId) { it.copy(state = StagedState.UPLOADED, progress = 1.0, fileId = fileId) }
            } catch (e: CancellationException) {
                landed(localId)
                throw e
            } catch (e: Exception) {
                if (current()) set(localId) { it.copy(state = StagedState.FAILED, refusal = UploadRefusal.of(e)) }
                landed(localId)
            }
            flush()
        }
    }

    /** A file removed while it uploaded has landed (and its deletion, if any, started). */
    private fun landed(localId: String) {
        if (removedWhileUploading.remove(localId)) _state.update { it.copy(discarding = (it.discarding - 1).coerceAtLeast(0)) }
    }

    private fun discard(fileId: String) {
        _state.update { it.copy(discarding = it.discarding + 1) }
        val gen = generation
        scope.launch {
            val gone = try {
                uploader.discard(fileId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                false
            }
            _state.update { it.copy(discarding = (it.discarding - 1).coerceAtLeast(0)) }
            if (!gone && gen == generation) restage()
            flush()
        }
    }

    /** The staging place holds a file the strip no longer shows: every kept file goes again onto a fresh one. */
    private fun restage() {
        generation++
        uploader.restart()
        attempts.clear()
        for (f in _state.value.files) {
            val file = picked[f.localId]
            if (file == null) {
                set(f.localId) { it.copy(state = StagedState.FAILED, fileId = null, refusal = UploadRefusal.Failed(null)) }
                continue
            }
            set(f.localId) { it.copy(state = StagedState.UPLOADING, progress = 0.0, fileId = null, refusal = null) }
            start(f.localId, file)
        }
    }

    private fun set(localId: String, change: (StagedFile) -> StagedFile) =
        _state.update { s -> s.copy(files = s.files.map { if (it.localId == localId) change(it) else it }) }

    private fun flush() {
        val s = _state.value
        val send = queuedSend ?: return
        if (s.uploading || s.discarding > 0) return
        if (s.failed) {
            val failed = queuedFailed
            cancelSend()
            failed?.invoke()
            return
        }
        val ids = s.fileIds ?: return
        queuedSend = null
        queuedFailed = null
        _state.update { it.copy(sendQueued = false) }
        scope.launch { send(ids) }
    }

    companion object {
        /** The web composer's cap for one file (25 MB); the server's own limit still applies. */
        const val DEFAULT_MAX_BYTES: Long = 25L * 1024 * 1024
    }
}

/**
 * A [StagedUploader] over [FilesClient]: straight onto [target] when it exists (a page's
 * files), else onto an upload session made once for the draft (a message, a new entity:
 * [FilesClient.moveToParent] moves the files once it is created).
 */
class FilesStagedUploader(
    private val files: FilesClient,
    private val target: FileTarget,
    private val inline: Boolean = false,
) : StagedUploader {
    private val mutex = Mutex()
    private var session: String? = null

    /** The upload session the draft's files are on (null while none was made, or for a direct target). */
    val sessionId: String? get() = session

    override suspend fun upload(file: PickedFile, ordinal: Long, onProgress: (Double) -> Unit): String {
        if (target.entityId != null) return files.upload(file, target, null, ordinal, inline, onProgress).id
        val id = mutex.withLock { session ?: files.createSession(target).also { session = it } }
        return files.upload(file, null, id, ordinal, inline, onProgress).id
    }

    override suspend fun discard(fileId: String): Boolean = try {
        files.delete(fileId)
        true
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    }

    override fun restart() {
        session = null
    }
}
