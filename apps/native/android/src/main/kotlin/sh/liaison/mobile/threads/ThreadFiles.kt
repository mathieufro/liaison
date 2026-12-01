// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.ConfirmFileUploadData
import sh.liaison.core.contract.ConfirmFileUploadRequest
import sh.liaison.core.contract.ConfirmFileUploadRequestDisposition
import sh.liaison.core.contract.CreateUploadSessionRequest
import sh.liaison.core.contract.RequestFileUploadDataUploadMode
import sh.liaison.core.contract.RequestFileUploadRequest
import sh.liaison.core.server.ServerConnection

/** A file the user picked (photo, camera shot, document), read into memory. */
class PickedFile(val name: String, val mimeType: String, val bytes: ByteArray) {
    val isImage: Boolean get() = mimeType.startsWith("image/")
}

/** A file read back: its bytes and what the server says it is. */
class DownloadedFile(val name: String, val mimeType: String, val bytes: ByteArray)

/** The bytes of a file, to or from a URL (object store or the API relay). */
interface FileTransport {
    /** PUTs [bytes]; [onProgress] gets 0..1 as they go. Returns the HTTP status. */
    suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Float) -> Unit): Int

    /** GETs [url]: the status and the body (empty unless 2xx). */
    suspend fun get(url: String, headers: Map<String, String>): Pair<Int, ByteArray>
}

/** [FileTransport] over HttpURLConnection, streamed in fixed-length chunks so progress is real. */
object UrlConnectionTransport : FileTransport {
    private const val CHUNK = 64 * 1024

    override suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Float) -> Unit): Int =
        withContext(Dispatchers.IO) {
            val conn = URL(url).openConnection() as HttpURLConnection
            try {
                conn.requestMethod = "PUT"
                conn.doOutput = true
                conn.instanceFollowRedirects = false
                conn.setFixedLengthStreamingMode(bytes.size)
                conn.setRequestProperty("Content-Type", contentType)
                headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
                conn.outputStream.use { out ->
                    var sent = 0
                    while (sent < bytes.size) {
                        val n = minOf(CHUNK, bytes.size - sent)
                        out.write(bytes, sent, n)
                        sent += n
                        onProgress(sent.toFloat() / bytes.size)
                    }
                }
                conn.responseCode
            } finally {
                conn.disconnect()
            }
        }

    override suspend fun get(url: String, headers: Map<String, String>): Pair<Int, ByteArray> =
        withContext(Dispatchers.IO) {
            val conn = URL(url).openConnection() as HttpURLConnection
            try {
                // Never followed: a redirect would carry the bearer elsewhere. A 3xx is a failure.
                conn.instanceFollowRedirects = false
                headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
                val status = conn.responseCode
                status to (if (status in 200..299) conn.inputStream.use { it.readBytes() } else ByteArray(0))
            } finally {
                conn.disconnect()
            }
        }
}

/** Why an upload did not finish, in the words the screen shows after "Attachment failed: ". */
class UploadFailed(val reason: String?) : Exception(reason)

/**
 * Files of a conversation on one server (web file-service.ts): uploads stage onto an
 * upload session (upload-url, the bytes, confirm), the message then carries the session;
 * downloads ask for a download URL and read it. Bytes go to the object store directly
 * when the server says so, through the API relay otherwise (or when direct fails); only
 * the server's own host ever gets the bearer token.
 */
class ThreadFiles(private val connection: ServerConnection, private val transport: FileTransport) {
    private val api get() = connection.api

    /** A staging parent for the files of the next message (they move onto it when it is sent). */
    suspend fun createSession(): String =
        api.createUploadSession(CreateUploadSessionRequest(targetApp = "kernel", targetEntityType = "message")).id

    /** A staging parent bound to one entity (a ticket: its reply or note carries the files). */
    suspend fun createSessionFor(targetApp: String, targetEntityType: String, targetEntityId: String): String =
        api.createUploadSession(CreateUploadSessionRequest(targetApp = targetApp, targetEntityId = targetEntityId, targetEntityType = targetEntityType)).id

    suspend fun upload(sessionId: String, file: PickedFile, ordinal: Long, onProgress: (Float) -> Unit): ConfirmFileUploadData =
        uploadTo("kernel", "file_upload_session", sessionId, file, ordinal, onProgress)

    /** A file onto [entityId] of [app] directly (a mail draft: `mail` / `draft`, as the web's attach button). */
    suspend fun uploadTo(app: String, entityType: String, entityId: String, file: PickedFile, ordinal: Long, onProgress: (Float) -> Unit): ConfirmFileUploadData {
        val presign = try {
            api.requestFileUpload(
                RequestFileUploadRequest(app = app, entityId = entityId, entityType = entityType, filename = file.name, mimeType = file.mimeType, sizeBytes = file.bytes.size.toLong()),
            )
        } catch (e: ApiError.Http) {
            throw UploadFailed(e.serverMessage.takeIf { it.isNotBlank() })
        }
        var stored = false
        if (presign.uploadMode == RequestFileUploadDataUploadMode.DIRECT) {
            stored = try {
                transport.put(presign.uploadUrl, file.bytes, file.mimeType, emptyMap(), onProgress) in 200..299
            } catch (e: CancellationException) {
                throw e
            } catch (_: IOException) {
                false
            }
        }
        if (!stored) {
            val relay = absolute("/api/file-relay/${presign.fileToken}")
            val status = authorized { headers -> transport.put(relay, file.bytes, file.mimeType, headers, onProgress) }
            if (status !in 200..299) throw UploadFailed(null)
        }
        return try {
            api.confirmFileUpload(
                ConfirmFileUploadRequest(
                    fileToken = presign.fileToken,
                    // As the web composer (and iOS): every composer file is an attachment.
                    disposition = ConfirmFileUploadRequestDisposition.ATTACHMENT,
                    ordinal = ordinal,
                ),
            )
        } catch (e: ApiError.Http) {
            throw UploadFailed(e.serverMessage.takeIf { it.isNotBlank() })
        }
    }

    /** Deletes a staged file from its upload session (the composer dropped it). */
    suspend fun delete(fileId: String) = api.deleteFile(fileId)

    /** A file's bytes ([thumbnail]: its preview when there is one). */
    suspend fun download(fileId: String, thumbnail: Boolean = false): DownloadedFile {
        val info = api.getFileDownloadUrl(fileId)
        val url = absolute((if (thumbnail) info.thumbnailUrl else null) ?: info.downloadUrl)
        val (status, body) = if (isServerOrigin(url)) authorized { transport.get(url, it) } else transport.get(url, emptyMap())
        if (status !in 200..299) throw IOException("download $status")
        return DownloadedFile(info.filename, info.mimeType, body)
    }

    /** Runs [block] with the bearer headers; a 401 refreshes the token and runs it once more. */
    private suspend fun <T> authorized(block: suspend (Map<String, String>) -> T): T {
        val first = block(api.authorizedHeaders())
        val status = (first as? Int) ?: (first as? Pair<*, *>)?.first as? Int
        if (status != 401) return first
        api.refreshAccessToken()
        return block(api.authorizedHeaders())
    }

    private fun absolute(url: String): String = if (url.startsWith("/")) connection.origin.origin + url else url

    /** Only the server's own origin (scheme, host and port) ever gets the bearer. */
    private fun isServerOrigin(url: String): Boolean = sameOrigin(url, connection.origin.origin)

    companion object {
        fun sameOrigin(url: String, origin: String): Boolean =
            runCatching {
                val a = URI(url)
                val b = URI(origin)
                fun port(u: URI) = if (u.port != -1) u.port else if (u.scheme.equals("https", true)) 443 else if (u.scheme.equals("http", true)) 80 else -1
                a.scheme.equals(b.scheme, true) && a.host.equals(b.host, true) && port(a) == port(b)
            }.getOrDefault(false)
    }
}
