// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.files

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ConfirmFileUploadData
import sh.liaison.core.contract.ConfirmFileUploadRequest
import sh.liaison.core.contract.ConfirmFileUploadRequestDisposition
import sh.liaison.core.contract.CreateUploadSessionRequest
import sh.liaison.core.contract.ListFilesDataItem
import sh.liaison.core.contract.MarkAttentionReadRequest
import sh.liaison.core.contract.MoveFilesToParentRequest
import sh.liaison.core.contract.RequestFileUploadDataUploadMode
import sh.liaison.core.contract.RequestFileUploadRequest

/** How a file is drawn: its icon and whether it previews inline (web `files/file-icons.ts`). */
enum class FileKind { IMAGE, VIDEO, AUDIO, PDF, DOCUMENT, SPREADSHEET, PRESENTATION, ARCHIVE, CODE, TEXT, OTHER;

    companion object {
        fun extension(filename: String): String = filename.lowercase().substringAfterLast('.', "").takeIf { filename.contains('.') } ?: ""

        fun of(filename: String, mimeType: String): FileKind {
            val mime = mimeType.lowercase()
            val ext = extension(filename)
            return when {
                mime.startsWith("image/") -> IMAGE
                mime.startsWith("video/") -> VIDEO
                mime.startsWith("audio/") -> AUDIO
                mime == "application/pdf" || ext == "pdf" -> PDF
                mime.contains("wordprocessingml") || mime == "application/msword" || ext in setOf("doc", "docx", "rtf") -> DOCUMENT
                mime.contains("spreadsheetml") || mime.contains("excel") || mime == "text/csv" || ext in setOf("csv", "xls", "xlsx") -> SPREADSHEET
                mime.contains("presentationml") || ext in setOf("ppt", "pptx", "key") -> PRESENTATION
                mime.contains("zip") || mime.contains("compressed") || mime.contains("tar") || ext in setOf("zip", "rar", "7z", "tar", "gz") -> ARCHIVE
                mime.contains("json") || mime.contains("javascript") || mime.contains("xml") ||
                    ext in setOf("js", "ts", "tsx", "jsx", "json", "py", "rb", "go", "rs", "java", "kt", "swift", "html", "css", "xml", "yml", "yaml", "sh") -> CODE
                mime.startsWith("text/") || ext in setOf("txt", "md") -> TEXT
                else -> OTHER
            }
        }

        fun isImage(mimeType: String?): Boolean = mimeType?.lowercase()?.startsWith("image/") == true
    }
}

/**
 * Why a file was not added, as the web words it (`knowledge/page-files.ts` `uploadRefusal`,
 * `files/file-service.ts`): the app picks the string (`knowledge.files.*`, `kernel.filesUi.*`).
 */
sealed interface UploadRefusal {
    /** Over the size limit for one file; [limitMb] when the server named it. */
    data class TooLarge(val limitMb: String?) : UploadRefusal

    /** The organization's storage is full ([code]: the server's cap code, e.g. a plan cap). */
    data class StorageFull(val code: String?) : UploadRefusal

    /** File storage does not answer (503): try again in a moment. */
    data object StorageDown : UploadRefusal

    /** 403/404: this person may not add files here. */
    data object NotAllowed : UploadRefusal

    /** No connection: an upload refuses offline (S17). */
    data object Offline : UploadRefusal

    /** Anything else; [reason] the server's words when it gave some. */
    data class Failed(val reason: String?) : UploadRefusal

    companion object {
        private val LIMIT = Regex("(\\d+(?:\\.\\d+)?)\\s*MB", RegexOption.IGNORE_CASE)

        fun of(error: Throwable): UploadRefusal = when (error) {
            is UploadRefused -> error.refusal
            is ApiError.Offline -> Offline
            is ApiError.Http -> when {
                error.code == "FILE_TOO_LARGE" -> TooLarge(LIMIT.find(error.serverMessage)?.groupValues?.get(1))
                error.status == 413 || error.code == "STORAGE_QUOTA_EXCEEDED" -> StorageFull(error.code)
                error.status == 503 -> StorageDown
                error.status == 403 || error.status == 404 -> NotAllowed
                else -> Failed(error.serverMessage.takeIf { it.isNotBlank() })
            }
            else -> Failed(null)
        }
    }
}

/** An upload that the storage or the relay refused. */
class UploadRefused(val refusal: UploadRefusal) : Exception(refusal.toString())

/** A file the person picked: its name, type and bytes (read once, kept until it is sent). */
class PickedFile(val name: String, val mimeType: String, val bytes: ByteArray) {
    val sizeBytes: Long get() = bytes.size.toLong()
}

/** A downloaded file: name, type, bytes. */
class FileBytes(val name: String, val mimeType: String, val bytes: ByteArray)

/** The answer of a byte transfer: the HTTP status and the body. */
class TransferAnswer(val status: Int, val body: ByteArray)

/**
 * Bytes to and from a URL (object store or the API relay), on the platform's own stack
 * (Android URLConnection / WorkManager, iOS URLSession): the core decides WHERE and with
 * which headers, the platform moves the bytes. [put] reports progress from 0 to 1.
 */
interface FileTransport {
    @Throws(CancellationException::class, Exception::class)
    suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Double) -> Unit): Int

    @Throws(CancellationException::class, Exception::class)
    suspend fun get(url: String, headers: Map<String, String>): TransferAnswer
}

/** Where uploaded files belong: an app's entity (`knowledge` / `document` / id), or a staging session. */
data class FileTarget(val app: String, val entityType: String, val entityId: String?)

/**
 * The files of one server (web `files/file-service.ts`), shared by every surface: upload
 * (a presigned PUT straight to storage, or the API relay when storage is not reachable
 * directly), confirm, list an entity's files to the end, a fresh download URL per open,
 * delete, and re-parenting staged files onto the entity they were staged for.
 *
 * Only the server's own origin (scheme, host, port) ever receives the bearer: a storage
 * URL gets the bytes and nothing else (charter "Storage URLs never receive the bearer").
 * Download URLs are fetched per open and never cached past their use.
 */
class FilesClient(private val api: LiaisonApi, private val transport: FileTransport) {
    private val origin: String get() = api.server.origin

    /** A staging parent for files of something not created yet (a message, a new page). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun createSession(target: FileTarget): String =
        api.createUploadSession(CreateUploadSessionRequest(targetApp = target.app, targetEntityId = target.entityId, targetEntityType = target.entityType)).id

    /**
     * Uploads [file] onto [target] (or onto upload session [sessionId] when set) and confirms
     * it. [disposition]: `attachment` for a strip file, `inline` for an image in a page body.
     */
    @Throws(Exception::class, CancellationException::class)
    suspend fun upload(
        file: PickedFile,
        target: FileTarget?,
        sessionId: String?,
        ordinal: Long,
        inline: Boolean,
        onProgress: (Double) -> Unit,
    ): ConfirmFileUploadData {
        val request = if (sessionId != null) {
            RequestFileUploadRequest(app = "kernel", entityId = sessionId, entityType = "file_upload_session", filename = file.name, mimeType = file.mimeType, sizeBytes = file.sizeBytes)
        } else {
            val t = requireNotNull(target) { "a target or an upload session" }
            RequestFileUploadRequest(app = t.app, entityId = requireNotNull(t.entityId) { "a target entity id" }, entityType = t.entityType, filename = file.name, mimeType = file.mimeType, sizeBytes = file.sizeBytes)
        }
        val presign = try {
            api.requestFileUpload(request)
        } catch (e: ApiError.Http) {
            throw UploadRefused(UploadRefusal.of(e))
        }
        var stored = false
        if (presign.uploadMode == RequestFileUploadDataUploadMode.DIRECT && !sameOrigin(presign.uploadUrl, origin)) {
            stored = try {
                transport.put(presign.uploadUrl, file.bytes, file.mimeType, emptyMap(), onProgress) in 200..299
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                false
            }
        }
        if (!stored) {
            // The relay: the server's own origin, so the bearer may go with it.
            val relay = "$origin/api/file-relay/${presign.fileToken}"
            val status = authorized { headers -> transport.put(relay, file.bytes, file.mimeType, headers, onProgress) }
            if (status !in 200..299) throw UploadRefused(statusRefusal(status))
        }
        return try {
            api.confirmFileUpload(
                ConfirmFileUploadRequest(
                    fileToken = presign.fileToken,
                    disposition = if (inline) ConfirmFileUploadRequestDisposition.INLINE else ConfirmFileUploadRequestDisposition.ATTACHMENT,
                    ordinal = ordinal,
                ),
            )
        } catch (e: ApiError.Http) {
            throw UploadRefused(UploadRefusal.of(e))
        }
    }

    /** Every file of an entity, following the pages to the end (checklist 4). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun list(target: FileTarget, pageSize: Int = 100): List<ListFilesDataItem> {
        val out = ArrayList<ListFilesDataItem>()
        var offset = 0L
        while (true) {
            val page = api.listFiles(app = target.app, entityType = target.entityType, entityId = target.entityId, limit = pageSize.toString(), offset = offset.toString())
            out += page.data
            offset += page.data.size
            val total = page.meta?.total
            if (page.data.isEmpty() || (total != null && offset >= total) || (total == null && page.data.size < pageSize)) return out
        }
    }

    /** A file's bytes: a fresh download URL each time ([thumbnail]: its preview when there is one). */
    @Throws(Exception::class, CancellationException::class)
    suspend fun download(fileId: String, thumbnail: Boolean = false): FileBytes {
        val info = api.getFileDownloadUrl(fileId)
        val url = absolute((if (thumbnail) info.thumbnailUrl else null) ?: info.downloadUrl)
        val answer = if (sameOrigin(url, origin)) authorized { transport.get(url, it) } else transport.get(url, emptyMap())
        if (answer.status !in 200..299) throw ApiError.Http(answer.status, null, "download ${answer.status}", null)
        return FileBytes(info.filename, info.mimeType, answer.body)
    }

    /** Deletes a file; an answer of 404 counts as done (it is already gone). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun delete(fileId: String) {
        try {
            api.deleteFile(fileId)
        } catch (e: ApiError.Http) {
            if (e.status != 404) throw e
        }
    }

    /** Moves staged files from upload session [sessionId] onto the entity just created. Set-style: resend safe. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun moveToParent(sessionId: String, fileIds: List<String>, target: FileTarget): Long =
        api.moveFilesToParent(
            MoveFilesToParentRequest(fileIds = fileIds, sourceSessionId = sessionId, target = MarkAttentionReadRequest(app = target.app, entityId = requireNotNull(target.entityId), entityType = target.entityType)),
        ).data.moved

    /** Runs [block] with the bearer headers; a 401 refreshes the token and runs it once more. */
    private suspend fun <T> authorized(block: suspend (Map<String, String>) -> T): T {
        val first = block(api.authorizedHeaders())
        val status = (first as? Int) ?: (first as? TransferAnswer)?.status
        if (status != 401) return first
        api.refreshAccessToken()
        return block(api.authorizedHeaders())
    }

    private fun absolute(url: String): String = if (url.startsWith("/")) origin + url else url

    private fun statusRefusal(status: Int): UploadRefusal = when (status) {
        413 -> UploadRefusal.StorageFull(null)
        503 -> UploadRefusal.StorageDown
        403, 404 -> UploadRefusal.NotAllowed
        else -> UploadRefusal.Failed(null)
    }

    companion object {
        private val URL = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*)://([^/?#:@]+(?:@[^/?#:]+)?)(?::(\\d+))?(?:[/?#].*)?$")

        /** Whether [url] is on [origin] exactly: scheme, host and port (default ports filled in). */
        fun sameOrigin(url: String, origin: String): Boolean {
            val a = URL.matchEntire(url) ?: return false
            val b = URL.matchEntire(origin) ?: return false
            fun port(m: MatchResult): Int {
                m.groupValues[3].toIntOrNull()?.let { return it }
                return when (m.groupValues[1].lowercase()) {
                    "https" -> 443
                    "http" -> 80
                    else -> -1
                }
            }
            val hostA = a.groupValues[2]
            val hostB = b.groupValues[2]
            // A user-info part (`user@host`) is never the server's origin.
            if (hostA.contains('@') || hostB.contains('@')) return false
            return a.groupValues[1].equals(b.groupValues[1], true) && hostA.equals(hostB, true) && port(a) == port(b)
        }
    }
}
