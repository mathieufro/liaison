// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.CreateImportUploadDataMode
import sh.liaison.core.contract.CreateImportUploadDataStatus
import sh.liaison.core.contract.CreateImportUploadRequest
import sh.liaison.core.contract.SignImportUploadPartsRequest
import sh.liaison.core.files.FileTransport
import sh.liaison.core.files.FilesClient

/** A file the person picked, read a slice at a time (an import file may be large: never all in memory). */
interface ImportSource {
    val name: String
    val mimeType: String
    val size: Long

    @Throws(CancellationException::class, Exception::class)
    suspend fun read(offset: Long, length: Int): ByteArray
}

/** An upload that stopped after its retries: picking the same file again continues it ([uploadId]). */
class ImportUploadInterrupted(val uploadId: String, cause: Throwable?) : Exception("The upload kept failing and stopped.", cause)

/** An upload the store or the relay refused outright (size, permission). */
class ImportUploadRefused(val status: Int) : Exception("The upload was refused (HTTP $status).")

/**
 * Import files to the server (web `imports/upload-client.ts`), through `/api/imports/uploads`:
 * multipart parts PUT straight to object storage under presigned URLs (no bearer ever goes
 * there, checklist 5), signed a batch at a time, each part retried; after repeated failures
 * the upload stops with its id, and the same file picked again (same size) continues with
 * only the parts the store is missing. A server that relays uploads gets one PUT to its own
 * origin (the only place the bearer goes). The create carries the screen's request key: a
 * create pressed again after a lost answer makes one upload.
 */
class ImportUploader(
    private val api: LiaisonApi,
    private val transport: FileTransport,
    private val attempts: Int = 4,
    private val sleep: suspend (Long) -> Unit = { kotlinx.coroutines.delay(it) },
) {
    private val origin: String get() = api.server.origin

    /** Uploads [source] and answers the file id an import reads; [resumeId] continues a stopped upload of the same file. */
    @Throws(ApiError::class, ImportUploadInterrupted::class, ImportUploadRefused::class, CancellationException::class)
    suspend fun upload(source: ImportSource, idempotencyKey: String?, resumeId: String? = null, onProgress: (Double) -> Unit = {}): String {
        var resumed: sh.liaison.core.contract.GetImportUploadData? = null
        if (resumeId != null) {
            val state = runCatching { api.getImportUpload(resumeId) }.getOrNull()
            if (state?.status == CreateImportUploadDataStatus.COMPLETE && state.fileId != null) return state.fileId
            if (state?.status == CreateImportUploadDataStatus.UPLOADING && state.mode == CreateImportUploadDataMode.MULTIPART && state.size == source.size) resumed = state
        }
        val id: String
        val partSize: Long
        val partCount: Int
        val urls = HashMap<Long, String>()
        var todo: List<Long>
        val held = HashSet<Long>()
        if (resumed != null) {
            id = resumed.id
            partSize = resumed.partSize
            partCount = resumed.partCount.toInt()
            todo = resumed.missing
            resumed.received.forEach { held.add(it.partNumber) }
        } else {
            val created = api.createImportUpload(CreateImportUploadRequest(source.name, source.mimeType.ifEmpty { OCTET }, source.size), idempotencyKey)
            if (created.mode == CreateImportUploadDataMode.RELAY) return relay(created.id, created.uploadUrl, source, onProgress)
            id = created.id
            // A replayed create answers no part URLs: what the store holds decides what is sent.
            val state = if (created.parts != null) null else api.getImportUpload(created.id)
            partSize = state?.partSize ?: created.partSize
            partCount = (state?.partCount ?: created.partCount).toInt()
            created.parts.orEmpty().forEach { urls[it.partNumber] = it.url }
            todo = state?.missing ?: (1L..partCount.toLong()).toList()
        }
        fun report() = onProgress(if (partCount == 0) 1.0 else held.size.toDouble() / partCount)
        report()
        var failures = 0
        while (true) {
            try {
                for ((i, n) in todo.withIndex()) {
                    if (n in held) continue
                    val url = urls[n] ?: sign(id, todo.drop(i).take(SIGN_BATCH), urls).let { urls[n] ?: throw ImportUploadRefused(0) }
                    val start = (n - 1) * partSize
                    val bytes = source.read(start, minOf(partSize, source.size - start).toInt())
                    // Storage only: no bearer, no app headers.
                    val status = transport.put(url, bytes, OCTET, emptyMap()) {}
                    if (status !in 200..299) throw PartFailed(status)
                    held.add(n)
                    failures = 0
                    report()
                }
                return complete(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                if (!recoverable(e)) throw if (e is PartFailed) ImportUploadRefused(e.status) else e
                failures++
                if (failures > attempts) throw ImportUploadInterrupted(id, e)
                sleep(BACKOFF_MS * (1L shl (failures - 1)).coerceAtMost(8))
                // What the store holds now decides what is sent next, each part freshly signed.
                val state = try { api.getImportUpload(id) } catch (x: CancellationException) { throw x } catch (x: Throwable) {
                    if (recoverable(x)) continue else throw x
                }
                if (state.status == CreateImportUploadDataStatus.COMPLETE && state.fileId != null) return state.fileId
                if (state.status != CreateImportUploadDataStatus.UPLOADING) throw e
                held.clear()
                state.received.forEach { held.add(it.partNumber) }
                todo = state.missing
                todo.forEach { urls.remove(it) }
                report()
            }
        }
    }

    private suspend fun sign(id: String, wanted: List<Long>, into: HashMap<Long, String>) {
        api.signImportUploadParts(id, SignImportUploadPartsRequest(wanted)).parts.forEach { into[it.partNumber] = it.url }
    }

    private suspend fun relay(id: String, uploadUrl: String?, source: ImportSource, onProgress: (Double) -> Unit): String {
        val target = uploadUrl?.let { if (it.startsWith("/")) origin + it else it } ?: throw ImportUploadRefused(0)
        // The relay is the server's own origin: the bearer may go there, and only there.
        if (!FilesClient.sameOrigin(target, origin)) throw ImportUploadRefused(0)
        if (source.size > Int.MAX_VALUE) throw ImportUploadRefused(413)
        val bytes = source.read(0, source.size.toInt())
        var status = transport.put(target, bytes, source.mimeType.ifEmpty { OCTET }, api.authorizedHeaders(), onProgress)
        if (status == 401) {
            api.refreshAccessToken()
            status = transport.put(target, bytes, source.mimeType.ifEmpty { OCTET }, api.authorizedHeaders(), onProgress)
        }
        if (status !in 200..299) throw ImportUploadRefused(status)
        onProgress(1.0)
        return complete(id)
    }

    private suspend fun complete(id: String): String =
        api.completeImportUpload(id).fileId ?: throw ImportUploadRefused(0)

    private class PartFailed(val status: Int) : Exception("part refused ($status)")

    private fun recoverable(e: Throwable): Boolean = when (e) {
        is PartFailed -> e.status >= 500 || e.status == 403 || e.status == 408 || e.status == 429 || e.status == 0
        is ApiError.Offline, is ApiError.RateLimited -> true
        is ApiError.Http -> e.isServerError
        is ApiError -> false
        else -> true
    }

    companion object {
        private const val OCTET = "application/octet-stream"
        private const val SIGN_BATCH = 20
        private const val BACKOFF_MS = 1_000L
    }
}
