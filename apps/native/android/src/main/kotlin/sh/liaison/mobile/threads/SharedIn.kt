// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.getAndUpdate
import sh.liaison.mobile.R

/**
 * Files (and text) another app shared into Liaison through the system share sheet, waiting
 * for the person to pick the conversation they go to. The files were read when they arrived
 * (the sender's grant lasts only as long as that), so nothing here touches the sender again.
 */
class SharedIn(val files: List<AttachmentFiles.Picked>, val text: String?) {
    val isEmpty: Boolean get() = files.isEmpty() && text.isNullOrBlank()
}

/**
 * The one pending share, in memory only: Chats shows a banner while it waits, the next
 * conversation opened takes it into its composer ([take]), Cancel or a sign-out drops it.
 */
object SharedInbox {
    /** At most this many files from one share; the rest are left out (the composer's own limit is per file). */
    const val MAX_FILES = 10

    private val _pending = MutableStateFlow<SharedIn?>(null)
    val pending: StateFlow<SharedIn?> = _pending.asStateFlow()

    fun offer(shared: SharedIn) {
        _pending.value = shared.takeUnless { it.isEmpty }
    }

    /** The pending share, handed over once. */
    fun take(): SharedIn? = _pending.getAndUpdate { null }

    fun cancel() {
        _pending.value = null
    }

    /** Whether [intent] is a share into the app (one item or several). */
    fun isShare(intent: Intent?): Boolean = intent?.action == Intent.ACTION_SEND || intent?.action == Intent.ACTION_SEND_MULTIPLE

    /**
     * Reads what [intent] shares: its streams (content URIs only, never the app's own
     * provider, so a sender cannot make the app attach its private files) and its text.
     */
    suspend fun read(context: Context, intent: Intent): SharedIn {
        val uris = streams(intent).filter { acceptable(context, it) }.distinct().take(MAX_FILES)
        val files = uris.mapNotNull { uri -> runCatching { AttachmentFiles.read(context, uri) }.getOrNull() }
        val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.takeIf { it.isNotBlank() }
        return SharedIn(files, text)
    }

    private fun streams(intent: Intent): List<Uri> =
        when (intent.action) {
            Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
            Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty().filterNotNull()
            else -> emptyList()
        }

    /** A content URI of another app: `file://` and the app's own authorities are refused. */
    internal fun acceptable(context: Context, uri: Uri): Boolean = acceptable(uri, context.packageName)

    internal fun acceptable(uri: Uri, packageName: String): Boolean {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) return false
        val authority = uri.authority ?: return false
        return authority != packageName && !authority.startsWith("$packageName.")
    }
}

/** Chats' banner while a share waits: what it holds and a Cancel. */
@Composable
fun SharedInBanner(shared: SharedIn, onCancel: () -> Unit, modifier: Modifier = Modifier) {
    val count = shared.files.size
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = MaterialTheme.shapes.medium, modifier = modifier.fillMaxWidth().testTag(ThreadTags.SHARE_BANNER)) {
        Row(Modifier.padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                if (count > 0) pluralStringResource(R.plurals.native_shareIn_pickFiles, count, count) else stringResource(R.string.native_shareIn_pickText),
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = onCancel, modifier = Modifier.testTag(ThreadTags.SHARE_CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) }
        }
    }
}
