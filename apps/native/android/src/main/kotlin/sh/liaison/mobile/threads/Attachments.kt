// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.provider.Settings
import android.util.LruCache
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonAlertDialog

/** Loads an image attachment for the conversation (tests provide their own). */
fun interface AttachmentImages {
    /** The picture of file [fileId], or null when it cannot be shown. */
    suspend fun load(fileId: String): ImageBitmap?
}

/** The loader the conversation's images use; null shows them as file rows. */
val LocalAttachmentImages = staticCompositionLocalOf<AttachmentImages?> { null }

/** Images of one server, downscaled to [maxSide] and kept in memory (an LRU of decoded bitmaps). */
class CachedAttachmentImages(private val files: ThreadFiles, private val maxSide: Int = 1280) : AttachmentImages {
    private val cache = object : LruCache<String, ImageBitmap>(32 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ImageBitmap): Int = value.width * value.height * 4
    }

    override suspend fun load(fileId: String): ImageBitmap? {
        cache.get(fileId)?.let { return it }
        val bytes = runCatching { files.download(fileId, thumbnail = true).bytes }.getOrNull() ?: return null
        val bitmap = withContext(Dispatchers.Default) { decode(bytes, maxSide) } ?: return null
        cache.put(fileId, bitmap)
        return bitmap
    }

    private fun decode(bytes: ByteArray, maxSide: Int): ImageBitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sample = 1
        while (bounds.outWidth / (sample * 2) >= maxSide || bounds.outHeight / (sample * 2) >= maxSide) sample *= 2
        val options = BitmapFactory.Options().apply { inSampleSize = sample }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
    }
}

/**
 * Opened attachments on disk: one folder per server and user under [root], so a
 * signed-out session's files are deleted with it ([clearServer]) and never shown to the
 * next person on a shared device.
 */
class AttachmentStore(private val root: File) {
    /** Where file [fileId] named [name] (as its uploader typed it) is written for this user. */
    fun target(server: String, userId: String, fileId: String, name: String): File =
        File(File(File(serverDir(server), digest(userId)), safeSegment(fileId, "file")), safeName(name, fileId))

    /** Deletes every file of [server] (its session ended, or the server was removed). */
    fun clearServer(server: String) {
        serverDir(server).deleteRecursively()
    }

    /** Deletes the folders of every server not in [servers] (a session that ended while the app was away). */
    fun keepOnly(servers: Collection<String>) {
        val keep = servers.map(::digest).toSet()
        root.listFiles()?.forEach { if (it.name !in keep) it.deleteRecursively() }
    }

    private fun serverDir(server: String) = File(root, digest(server))

    companion object {
        /** The app's store, in its cache directory. */
        fun of(context: Context): AttachmentStore = AttachmentStore(File(context.cacheDir, "attachments"))

        /** A file name safe to write: no path, no `.` or `..`, nothing reserved; else [fallback]. */
        fun safeName(name: String, fallback: String): String {
            val base = name.substringAfterLast('/').substringAfterLast('\\')
            return safeSegment(base.replace(Regex("""[:*?"<>|\u0000-\u001f]"""), "_"), fallback)
        }

        private fun safeSegment(segment: String, fallback: String): String {
            val s = segment.trim()
            val ok = s.isNotEmpty() && s != "." && s != ".." && '/' !in s && '\\' !in s
            return if (ok) s else fallback.filter { it.isLetterOrDigit() || it == '-' || it == '_' }.ifEmpty { "file" }
        }

        private fun digest(value: String): String =
            java.security.MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).take(12).joinToString("") { "%02x".format(it) }
    }
}

/** The app's file provider: attachments to open in another app, and camera shots. */
object AttachmentFiles {
    fun authority(context: Context): String = "${context.packageName}.attachments"

    /** Writes [file] to [target] and opens it in the app the system picks; false when none can (or the write failed). */
    suspend fun open(context: Context, target: File, file: DownloadedFile): Boolean {
        val written = withContext(Dispatchers.IO) {
            runCatching {
                target.parentFile?.mkdirs()
                target.writeBytes(file.bytes)
            }.isSuccess
        }
        if (!written) return false
        val uri = FileProvider.getUriForFile(context, authority(context), target)
        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, file.mimeType).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            context.startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
    }

    /** A fresh file for the camera to write into, and its content URI. */
    fun cameraTarget(context: Context): Pair<File, Uri> {
        val dir = File(context.cacheDir, "camera").apply { mkdirs() }
        val file = File(dir, "photo-${System.currentTimeMillis()}.jpg")
        return file to FileProvider.getUriForFile(context, authority(context), file)
    }

    /** A picked document or photo: its bytes, or only its size when it is over [maxBytes] (never read then). */
    sealed interface Picked {
        class File(val file: PickedFile) : Picked
        class TooLarge(val name: String, val mimeType: String, val sizeBytes: Long) : Picked
    }

    /** Reads a picked document or photo: its name, type and bytes, checking its size first. */
    suspend fun read(context: Context, uri: Uri, maxBytes: Long = ConversationModel.MAX_ATTACHMENT_BYTES): Picked? =
        withContext(Dispatchers.IO) {
            val resolver = context.contentResolver
            var name: String? = null
            var size = -1L
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    name = c.getString(0)
                    if (!c.isNull(1)) size = c.getLong(1)
                }
            }
            val shown = name ?: uri.lastPathSegment ?: "file"
            val type = resolver.getType(uri) ?: "application/octet-stream"
            if (size > maxBytes) return@withContext Picked.TooLarge(shown, type, size)
            val bytes = resolver.openInputStream(uri)?.use { readAtMost(it, maxBytes) } ?: return@withContext null
            if (bytes.size > maxBytes) Picked.TooLarge(shown, type, bytes.size.toLong()) else Picked.File(PickedFile(shown, type, bytes))
        }

    /** Reads up to [max] + 1 bytes: one more than allowed says the file is too large, without reading it all. */
    fun readAtMost(input: java.io.InputStream, max: Long): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(64 * 1024)
        while (out.size() <= max) {
            val n = input.read(buf, 0, minOf(buf.size.toLong(), max + 1 - out.size()).toInt())
            if (n < 0) break
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    /** Whether this build declares the camera permission (then it must be granted before a shot). */
    fun cameraPermissionNeeded(context: Context): Boolean {
        val declared = runCatching {
            context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions?.contains(Manifest.permission.CAMERA) == true
        }.getOrDefault(false)
        return declared && ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
    }
}

/** The three ways to attach, each launched at use time (no permission asked up front). */
class AttachLaunchers(val camera: () -> Unit, val photos: () -> Unit, val files: () -> Unit)

/**
 * The system pickers: the photo picker (no permission), the documents picker, and the
 * camera app writing into the app's cache (the camera permission is asked at that
 * moment, only when this build declares it). [onPicked] gets what the user chose.
 */
@Composable
fun rememberAttachLaunchers(onPicked: (Uri) -> Unit, onCameraShot: (File) -> Unit): AttachLaunchers {
    val context = LocalContext.current
    val pending = remember { arrayOfNulls<File>(1) }
    val photo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> uri?.let(onPicked) }
    val doc = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> uri?.let(onPicked) }
    val shot = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val file = pending[0]
        pending[0] = null
        if (ok && file != null) onCameraShot(file) else file?.delete()
    }
    val takeShot = {
        val (file, uri) = AttachmentFiles.cameraTarget(context)
        pending[0] = file
        shot.launch(uri)
    }
    // A refusal is said, with the way to undo it: after "Don't allow" twice the system no
    // longer asks, and the button would otherwise do nothing at all.
    var cameraOff by remember { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) takeShot() else cameraOff = true
    }
    if (cameraOff) CameraOffDialog(onDismiss = { cameraOff = false })
    return remember(photo, doc, shot, permission) {
        AttachLaunchers(
            camera = { if (AttachmentFiles.cameraPermissionNeeded(context)) permission.launch(Manifest.permission.CAMERA) else takeShot() },
            photos = { photo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)) },
            files = { doc.launch(arrayOf("*/*")) },
        )
    }
}

/** The camera was refused: why the shot did not start, and the app's settings to allow it. */
@Composable
private fun CameraOffDialog(onDismiss: () -> Unit) {
    val context = LocalContext.current
    LiaisonAlertDialog(
        onDismissRequest = onDismiss,
        text = { Text(stringResource(R.string.native_conversation_cameraOff)) },
        confirmButton = {
            TextButton(
                onClick = {
                    onDismiss()
                    context.startActivity(
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                },
                modifier = Modifier.testTag(ThreadTags.CAMERA_OFF_SETTINGS),
            ) { Text(stringResource(R.string.native_settings_openSystemSettings)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.native_kit_dismiss)) } },
        modifier = Modifier.testTag(ThreadTags.CAMERA_OFF),
    )
}

/** The quick reactions (web DEFAULT_FAVORITE_EMOJI) and the full picker's set. */
object EmojiSets {
    val FAVORITES = listOf("👍", "❤️", "😂", "😮", "😢", "🔥", "🎉", "🙏", "🚀")
    val ALL = listOf(
        "👍", "👎", "❤️", "😂", "😮", "😢", "🔥", "🎉", "🙏", "🚀", "👀", "✅", "❌", "💯", "👏", "🙌",
        "😀", "😄", "😁", "😊", "😉", "😍", "🥰", "😘", "😎", "🤔", "🤨", "😐", "😴", "🤯", "😅", "🤣",
        "🙂", "🙃", "😇", "🥳", "😬", "😱", "😡", "🤝", "💪", "👌", "✌️", "🤞", "👋", "☝️", "💡", "📌",
        "📎", "📝", "📅", "⏰", "⚠️", "❓", "❗", "💬", "☕", "🍕", "🎂", "🌟", "⭐", "☀️", "🌧️", "🌈",
    )
}
