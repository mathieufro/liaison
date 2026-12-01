// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.files

import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import platform.Foundation.NSData
import platform.Foundation.create
import platform.posix.memcpy
import sh.liaison.core.api.ApiError

/**
 * For Swift: a [FileTransport] over URLSession. Swift cannot implement a suspend interface,
 * so each call hands Swift the request and a `done` to call once: [put] with the HTTP
 * status (0: the network failed), [get] with the status and the body (null with status 0).
 * Only the first `done` counts. A network failure throws [ApiError.Offline], which the core
 * reads as "offline" (an upload refuses, a download falls back to a file opened before).
 */
class CallbackFileTransport(
    private val putBytes: (url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Double) -> Unit, done: (status: Int) -> Unit) -> Unit,
    private val getBytes: (url: String, headers: Map<String, String>, done: (status: Int, body: ByteArray?) -> Unit) -> Unit,
) : FileTransport {
    override suspend fun put(url: String, bytes: ByteArray, contentType: String, headers: Map<String, String>, onProgress: (Double) -> Unit): Int {
        val answer = CompletableDeferred<Int>()
        putBytes(url, bytes, contentType, headers, onProgress) { status -> answer.complete(status) }
        val status = answer.await()
        if (status == 0) throw ApiError.Offline(null, null)
        return status
    }

    override suspend fun get(url: String, headers: Map<String, String>): TransferAnswer {
        val answer = CompletableDeferred<TransferAnswer?>()
        getBytes(url, headers) { status, body -> answer.complete(if (status == 0) null else TransferAnswer(status, body ?: ByteArray(0))) }
        return answer.await() ?: throw ApiError.Offline(null, null)
    }
}

/**
 * For Swift: a [StagedUploader] answered by callbacks (the UI tests' stand-in server):
 * [upload] calls `done` with the stored file id, or null and the refusal; [discard] with
 * whether the file is gone.
 */
class CallbackStagedUploader(
    private val uploadFile: (file: PickedFile, ordinal: Long, onProgress: (Double) -> Unit, done: (fileId: String?, refusal: UploadRefusal?) -> Unit) -> Unit,
    private val discardFile: (fileId: String, done: (gone: Boolean) -> Unit) -> Unit,
) : StagedUploader {
    override suspend fun upload(file: PickedFile, ordinal: Long, onProgress: (Double) -> Unit): String {
        val answer = CompletableDeferred<Pair<String?, UploadRefusal?>>()
        uploadFile(file, ordinal, onProgress) { id, refusal -> answer.complete(id to refusal) }
        val (id, refusal) = answer.await()
        return id ?: throw UploadRefused(refusal ?: UploadRefusal.Failed(null))
    }

    override suspend fun discard(fileId: String): Boolean {
        val answer = CompletableDeferred<Boolean>()
        discardFile(fileId) { answer.complete(it) }
        return answer.await()
    }

    override fun restart() = Unit
}

/**
 * For Swift: one draft's [StagedUploads] on the main thread. Swift cannot build a Kotlin
 * `CoroutineScope`, so this holds it; [watch] hands every state to Swift, [send] calls
 * `onReady` with the file ids to send once the uploads are done (the rules are the core's:
 * a send waits, a removed file never goes, a failed one stops the send). [close] drops it all.
 */
class StagedUploadsHost(uploader: StagedUploader, maxBytes: Long) {
    private val scope: CoroutineScope = MainScope()
    private var watching: Job? = null

    val uploads: StagedUploads = StagedUploads(scope, uploader, maxBytes)

    fun watch(onChange: (StagedUploadsState) -> Unit) {
        watching?.cancel()
        watching = scope.launch { uploads.state.collect { onChange(it) } }
    }

    fun send(onFailed: () -> Unit, onReady: (List<String>) -> Unit) {
        uploads.send(onFailed) { ids -> onReady(ids) }
    }

    fun close() {
        scope.cancel()
    }

    companion object {
        /** The host of a draft whose files go to [target] (or an upload session made for it) through [files]. */
        fun forFiles(files: FilesClient, target: FileTarget, inline: Boolean): StagedUploadsHost =
            StagedUploadsHost(FilesStagedUploader(files, target, inline), StagedUploads.DEFAULT_MAX_BYTES)
    }
}

/**
 * For Swift: bytes across the boundary in one copy (a `KotlinByteArray` filled from Swift
 * one byte at a time takes seconds for a 25 MB file).
 */
@OptIn(ExperimentalForeignApi::class)
object SwiftBytes {
    fun of(data: NSData): ByteArray {
        val size = data.length.toInt()
        val out = ByteArray(size)
        if (size > 0) out.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
        return out
    }

    fun data(bytes: ByteArray): NSData {
        if (bytes.isEmpty()) return NSData()
        return bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.toULong()) }
    }
}
