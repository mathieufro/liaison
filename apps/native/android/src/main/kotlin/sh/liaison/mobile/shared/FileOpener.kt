// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shared

import android.content.Context
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import java.io.File
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.liaison.core.api.ApiError
import sh.liaison.core.files.FileBytes
import sh.liaison.core.files.FilesClient
import sh.liaison.mobile.R
import sh.liaison.mobile.threads.AttachmentFiles
import sh.liaison.mobile.threads.AttachmentStore
import sh.liaison.mobile.threads.DownloadedFile
import sh.liaison.mobile.tickets.TicketPrint

/** Why a file action did nothing: the host shows it as a calm toast. */
enum class FileProblem { OFFLINE, DOWNLOAD_FAILED, NO_VIEWER }

/**
 * Fetches a saved file for an action (charter ui:attachments): a fresh download URL each
 * time ([FilesClient.download]); the bytes land in the person's attachment folder of this
 * server ([AttachmentStore], wiped at sign-out and server switch). Offline, a file opened
 * before opens from that folder; any other refuses with the offline message.
 */
class FileOpener(
    private val context: Context,
    private val files: FilesClient,
    private val server: String,
    private val userId: String,
) {
    private val store = AttachmentStore.of(context)

    fun target(item: AttachmentItem): File = store.target(server, userId, item.id, item.name)

    /** The file's bytes, from the server or (offline) from the folder; null with the [FileProblem]. */
    suspend fun fetch(item: AttachmentItem): Pair<FileBytes?, FileProblem?> {
        val cached = target(item)
        return try {
            files.download(item.id) to null
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError.Offline) {
            val bytes = withContext(Dispatchers.IO) { cached.takeIf { it.isFile }?.readBytes() }
            if (bytes != null) FileBytes(item.name, item.mimeType, bytes) to null else null to FileProblem.OFFLINE
        } catch (_: Exception) {
            null to FileProblem.DOWNLOAD_FAILED
        }
    }

    suspend fun open(item: AttachmentItem): FileProblem? {
        val (bytes, problem) = fetch(item)
        bytes ?: return problem
        return if (AttachmentFiles.open(context, target(item), bytes.toDownloaded())) null else FileProblem.NO_VIEWER
    }

    suspend fun share(item: AttachmentItem): FileProblem? {
        val (bytes, problem) = fetch(item)
        bytes ?: return problem
        val target = target(item)
        if (!write(target, bytes)) return FileProblem.DOWNLOAD_FAILED
        val uri = FileProvider.getUriForFile(context, AttachmentFiles.authority(context), target)
        val send = Intent(Intent.ACTION_SEND).setType(bytes.mimeType).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return null
    }

    suspend fun print(item: AttachmentItem): FileProblem? {
        val (bytes, problem) = fetch(item)
        bytes ?: return problem
        return if (TicketPrint.print(context, target(item), bytes.toDownloaded())) null else FileProblem.NO_VIEWER
    }

    /** Writes the file to the place the person picked in the system's save dialog. */
    suspend fun saveTo(item: AttachmentItem, uri: android.net.Uri): FileProblem? {
        val (bytes, problem) = fetch(item)
        bytes ?: return problem
        val ok = withContext(Dispatchers.IO) { runCatching { context.contentResolver.openOutputStream(uri)?.use { it.write(bytes.bytes) } != null }.getOrDefault(false) }
        return if (ok) null else FileProblem.DOWNLOAD_FAILED
    }

    private suspend fun write(target: File, bytes: FileBytes): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            target.parentFile?.mkdirs()
            target.writeBytes(bytes.bytes)
        }.isSuccess
    }

    private fun FileBytes.toDownloaded() = DownloadedFile(name, mimeType, bytes)
}

/** The toast text of a [FileProblem]. */
fun fileProblemText(context: Context, problem: FileProblem): String = when (problem) {
    FileProblem.OFFLINE -> context.getString(R.string.native_sharedFiles_offlineDownload)
    FileProblem.DOWNLOAD_FAILED -> context.getString(R.string.kernel_filesUi_downloadFailed)
    FileProblem.NO_VIEWER -> context.getString(R.string.native_sharedFiles_noViewer)
}

/**
 * The [FileActions] of a surface over [opener]: Save goes through the system's save dialog
 * (Storage Access Framework: no storage permission); [onProblem] gets what went wrong.
 */
@Composable
fun rememberFileActions(opener: FileOpener, onProblem: (String) -> Unit, delete: ((AttachmentItem) -> Unit)? = null): FileActions {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val problem = rememberUpdatedState(onProblem)
    val saving = remember { arrayOfNulls<AttachmentItem>(1) }
    val saver = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        val item = saving[0]
        saving[0] = null
        if (uri != null && item != null) scope.act(context, problem.value) { opener.saveTo(item, uri) }
    }
    return remember(opener, delete) {
        FileActions(
            open = { item -> scope.act(context, problem.value) { opener.open(item) } },
            share = { item -> scope.act(context, problem.value) { opener.share(item) } },
            save = { item ->
                saving[0] = item
                saver.launch(item.name)
            },
            print = { item -> scope.act(context, problem.value) { opener.print(item) } },
            delete = delete,
        )
    }
}

private fun CoroutineScope.act(context: Context, onProblem: (String) -> Unit, action: suspend () -> FileProblem?) {
    launch { action()?.let { onProblem(fileProblemText(context, it)) } }
}
