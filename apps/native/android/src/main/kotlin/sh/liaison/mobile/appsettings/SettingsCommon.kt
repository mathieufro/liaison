// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.appsettings

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.ContextWrapper
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import kotlinx.serialization.json.JsonObject
import sh.liaison.core.appsettings.AppSettingsClient
import sh.liaison.core.appsettings.SettingsText
import sh.liaison.core.appsettings.ToolOutcome
import sh.liaison.mobile.R
import sh.liaison.mobile.agent.SecureWindowHolds
import sh.liaison.mobile.designsystem.LiaisonAlertDialog

/** What the blocks that call the app's tools reach (lists, trees, options, the tickets blocks). */
interface SettingsBackend {
    val app: String

    /** The workspace id (the tickets ingest address names it); null when unknown. */
    val orgId: String?

    suspend fun run(tool: String, params: JsonObject = JsonObject(emptyMap()), write: Boolean = false): ToolOutcome

    fun hasTool(tool: String): Boolean

    /** A page of the server ([path] starts with `/`), as an absolute address for the browser. */
    fun webUrl(path: String): String
}

/** The live backend: the app's tool routes as the signed-in person. */
class ClientSettingsBackend(
    private val client: AppSettingsClient,
    override val app: String,
    private val origin: String,
    override val orgId: String?,
) : SettingsBackend {
    override suspend fun run(tool: String, params: JsonObject, write: Boolean): ToolOutcome = client.run(app, tool, params, write)

    override fun hasTool(tool: String): Boolean = client.hasTool(app, tool)

    override fun webUrl(path: String): String = origin.trimEnd('/') + path
}

/** The settings page of [app] on the web, opened on [section]. */
fun settingsWebPath(app: String, section: String?): String =
    "/settings/apps/$app" + (section?.let { "?section=$it" } ?: "")

/**
 * The manifest's text in the reader's language: its catalog key when the app's strings carry
 * it (keys.json lists the in-tree manifests' keys), else the manifest's English.
 */
@SuppressLint("DiscouragedApi")
@Composable
fun settingsText(t: SettingsText): String {
    val key = t.key ?: return t.text
    val context = LocalContext.current
    val id = remember(key) { catalogStringId(context, key) }
    return if (id != 0) stringResource(id) else t.text
}

/** The app's string resource for a catalog [key] (`kernel.nav.tickets` -> `kernel_nav_tickets`), or 0. */
@SuppressLint("DiscouragedApi")
fun catalogStringId(context: Context, key: String): Int =
    context.resources.getIdentifier(key.replace(Regex("[.-]"), "_"), "string", context.packageName)

/** The string behind a catalog [key] in the app's language, or null when the app's strings lack it. */
fun catalogString(context: Context, key: String): String? =
    catalogStringId(context, key).takeIf { it != 0 }?.let(context::getString)

/** Copies text that is not a secret (an ingest address). A secret goes through [SecretClipboard]. */
fun copyToClipboard(context: Context, text: String) {
    (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(null, text))
}

/**
 * A secret on the clipboard (a new API key), as iOS does it (local-only, expiring): the clip is
 * marked sensitive, so Android 13+ hides it from the clipboard preview and keyboards keep it out of
 * their history, and it is cleared after [EXPIRY_MS] if it is still ours. A clipboard the app
 * cannot read at that moment (it is in the background) is checked again when it is in front.
 */
object SecretClipboard {
    const val EXPIRY_MS: Long = 120_000L

    /** `ClipDescription.EXTRA_IS_SENSITIVE` (API 33), honoured as this string on every version. */
    const val EXTRA_IS_SENSITIVE: String = "android.content.extra.IS_SENSITIVE"

    private val token = Any()
    private val main = Handler(Looper.getMainLooper())

    /** The secret copied last and when it expires (elapsed realtime), until it is cleared or replaced. */
    private var pending: Pair<String, Long>? = null

    fun copy(context: Context, secret: String) {
        val clip = ClipData.newPlainText(null, secret)
        clip.description.extras = PersistableBundle().apply { putBoolean(EXTRA_IS_SENSITIVE, true) }
        clipboard(context).setPrimaryClip(clip)
        pending = secret to SystemClock.elapsedRealtime() + EXPIRY_MS
        val app = context.applicationContext
        main.removeCallbacksAndMessages(token)
        main.postDelayed({ clearIfExpired(app) }, token, EXPIRY_MS)
    }

    /** Clears the clipboard when the copied secret has expired and is still on it; another copy since is left alone. */
    fun clearIfExpired(context: Context) {
        val (secret, deadline) = pending ?: return
        if (SystemClock.elapsedRealtime() < deadline) return
        val cm = clipboard(context)
        // Unreadable (the app is in the background): checked again when it is in front.
        val clip = runCatching { cm.primaryClip }.getOrNull() ?: return
        if (clip.itemCount > 0 && clip.getItemAt(0).text?.toString() == secret) cm.clearPrimaryClip()
        pending = null
    }

    private fun clipboard(context: Context) = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
}

private tailrec fun Context.activity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.activity()
    else -> null
}

/** The one message line of a tool's refusal: the server's words, or "you're offline". */
@Composable
fun outcomeMessage(out: ToolOutcome.Failed): String =
    if (out.isOffline) stringResource(R.string.native_appSettings_notSavedOffline) else stringResource(R.string.native_appSettings_saveFailed, out.message)

/**
 * A secret shown once (a new API key): selectable, with Copy and Done. The window is secure
 * while it shows, so the secret is never in a screenshot or the recents thumbnail.
 */
@Composable
fun RevealOnceDialog(secret: String, onDone: () -> Unit) {
    val context = LocalContext.current
    DisposableEffect(Unit) {
        // The app's window too (recents): held, and given back as it was (the app lock, or an
        // agent's secret card, may already hold it secure).
        val activity = context.activity()
        activity?.let(SecureWindowHolds::acquire)
        onDispose { activity?.let(SecureWindowHolds::release) }
    }
    LiaisonAlertDialog(
        onDismissRequest = {},
        // The dialog's own window is secure from its first frame (it would only inherit the
        // app window's flag as it was when the dialog was made).
        properties = DialogProperties(securePolicy = SecureFlagPolicy.SecureOn),
        modifier = Modifier.testTag(SettingsTags.REVEAL),
        title = { Text(stringResource(R.string.kernel_settingsPage_revealTitle)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SelectionContainer {
                    Text(
                        secret,
                        style = MaterialTheme.typography.bodyLarge.copy(fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace),
                        modifier = Modifier.fillMaxWidth().testTag(SettingsTags.REVEAL_SECRET),
                    )
                }
                Text(stringResource(R.string.tickets_thisIsTheOnlyTimeThis), style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = {
            TextButton(onClick = onDone, modifier = Modifier.testTag(SettingsTags.REVEAL_DONE)) {
                Text(stringResource(R.string.tickets_iCopiedIt))
            }
        },
        dismissButton = {
            TextButton(onClick = { SecretClipboard.copy(context, secret) }, modifier = Modifier.testTag(SettingsTags.REVEAL_COPY)) {
                Text(stringResource(R.string.kernel_settingsPage_copy))
            }
        },
    )
}

/** A trivial confirm (archive, revoke, disconnect): says what happens, one destructive button. */
@Composable
fun ConfirmDialog(title: String, body: String?, action: String, testTag: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    LiaisonAlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag(testTag),
        title = { Text(title) },
        text = body?.let { { Text(it) } },
        confirmButton = {
            TextButton(onClick = onConfirm, modifier = Modifier.testTag("$testTag.confirm")) {
                Text(action, color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag("$testTag.cancel")) { Text(stringResource(R.string.kernel_settingsPage_cancel)) }
        },
    )
}

/** Test tags: the web's `data-testid`s where one exists. */
object SettingsTags {
    const val SCREEN = "appSettings"
    const val INDEX = "appSettings.index"
    const val INDEX_LIST = "appSettings.index.list"
    const val LOADING = "appSettings.loading"
    const val FAILED = "appSettings.failed"
    const val EMPTY = "appSettings.empty"
    const val REVEAL = "settings-reveal"
    const val REVEAL_SECRET = "settings-reveal-secret"
    const val REVEAL_COPY = "settings-reveal-copy"
    const val REVEAL_DONE = "settings-reveal-done"

    fun indexRow(app: String) = "appSettings.index.$app"
    fun section(id: String) = "settings-section-$id"
    fun badge(id: String) = "settings-section-badge-$id"
    fun input(key: String) = "settings-input-$key"
    fun status(key: String) = "settings-status-$key"
    fun retry(key: String) = "settings-retry-$key"
    fun problem(key: String) = "settings-problem-$key"
    fun unitSave(section: String) = "settings-unit-save-$section"
    fun unitDiscard(section: String) = "settings-unit-discard-$section"
    fun unsupported(section: String, index: Int) = "settings-unsupported-$section-$index"
    fun openWeb(section: String, index: Int) = "settings-open-web-$section-$index"
    fun list(section: String) = "settings-list-$section"
    fun listRow(id: String) = "settings-list-row-$id"
    fun listAdd(section: String) = "settings-list-add-$section"
    fun listArchive(id: String) = "settings-list-archive-$id"
    fun tree(section: String) = "settings-tree-$section"
    fun treeRow(key: String) = "settings-tree-row-$key"
    fun treeMenu(key: String) = "settings-tree-menu-$key"
    const val TREE_NEW = "settings-tree-new"
    const val TREE_SAVE = "settings-tree-save"
    const val TREE_DISCARD = "settings-tree-discard"
    const val CONNECTIONS = "settings-connections"
    const val CALENDAR_CHOICES = "settings-calendar-choices"
    const val MAIL_ACCOUNTS = "settings-mail-accounts"
    const val ID_SEGMENTS = "tickets-id-segment-settings"
    const val ID_SEGMENTS_BY = "tickets-id-segment-by"
    fun idSegmentCode(key: String) = "tickets-id-segment-code-$key"
    const val ID_SEGMENTS_PREVIEW = "tickets-id-segment-preview"
    const val ID_SEGMENTS_SAVE = "tickets-id-segment-save"
    const val INBOXES = "tickets-inbox-routing"
    const val INBOXES_CREATE_API = "tickets-inboxes-connect-api"
    fun inboxRow(id: String) = "tickets-inboxes-row-$id"
    fun inboxConfigure(id: String) = "tickets-inboxes-configure-$id"
    fun inboxDisconnect(id: String) = "tickets-inboxes-disconnect-$id"
    fun inboxReconnect(id: String) = "tickets-inboxes-reconnect-$id"
    fun inboxIngest(id: String) = "tickets-inboxes-copy-ingest-url-$id"
    fun inboxGenerateKey(id: String) = "tickets-inboxes-generate-key-$id"
    const val INBOX_FORM = "tickets-inboxes-config"
    const val INBOX_SAVE = "tickets-inboxes-save"
}
