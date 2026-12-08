// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.webkit.WebView
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import sh.liaison.core.apphost.AppHostChrome
import sh.liaison.core.apphost.AppHostDispatcher
import sh.liaison.core.apphost.AppHostKernel
import sh.liaison.core.apphost.AppHostStorage
import sh.liaison.core.apphost.ApprovalConfirmGate
import sh.liaison.core.apphost.ApprovalPrompt
import sh.liaison.core.apphost.EntityChangeSource
import sh.liaison.core.apphost.FrameApp
import sh.liaison.core.apphost.FrameCallState
import sh.liaison.core.apphost.FrameHttpClient
import sh.liaison.core.apphost.FrameInit
import sh.liaison.core.apphost.FrameSession
import sh.liaison.core.apphost.FrameSessionListener
import sh.liaison.mobile.R
import sh.liaison.mobile.platform.BrowserPages

/** What the container shows around (or instead of) the frame. */
enum class AppHostPhase {
    /** The host page is loading, the frame not ready yet. */
    LOADING,

    /** The frame said ready: it is drawn. */
    SHOWN,

    /** No ready within [AppHostController.READY_TIMEOUT_MS], the bundle did not load, or the renderer died. */
    FAILED,

    /** The bundle has no such view. */
    MISSING_EXPORT,

    /** The device's web view lacks the origin-scoped listener: no bridge at all, never a fallback. */
    WEBVIEW_OUTDATED,
}

/** A frame's `confirm`: the host's yes/no dialog, naming the app that asks. */
data class HostConfirmPrompt(val app: String, val message: String, val destructive: Boolean, val confirmLabel: String?)

/** Where Liaison itself goes for a frame's navigation calls (the app's router). */
interface AppHostNavigation {
    fun navigate(path: String)

    /** Opens a tab type's view; false when the app knows no such tab type. */
    fun openTab(type: String, entityId: String, label: String): Boolean

    fun openRecord(app: String, entity: String, id: String)

    fun openApprovals()

    fun setOpenRecord(tabType: String, entityId: String?) {}

    /** A slot anchor of the frame (an invoicing document's Shipment tab): its contribution as a pushed screen. */
    suspend fun openSlot(anchor: sh.liaison.core.apphost.SlotAnchor) {}

    fun close()
}

/**
 * One add-on view on Android: the web view, its bridge, the shared core session
 * ([FrameSession], every rule) and the Android half of each host call ([AppHostChrome]).
 */
class AppHostController(
    private val context: Context,
    private val frame: FrameApp,
    private val init: FrameInit,
    private val bundleSource: suspend () -> String,
    private val http: FrameHttpClient,
    private val kernel: AppHostKernel,
    private val entityChanges: EntityChangeSource?,
    private val entities: List<String>,
    private val navigation: AppHostNavigation,
    private val clock: () -> Long = System::currentTimeMillis,
    private val webViewSupported: () -> Boolean = AppHostWebView::supported,
    /** The app's own store on this device (`storage.*`, scoped to server, org and person). */
    private val storage: AppHostStorage? = null,
    /** Bridges and loads a view (seam for tests: Robolectric has no web message listener). */
    private val attach: (WebView, AppHostWebEvents) -> (String) -> Unit = AppHostWebView::attach,
    /** Opens a record's discussion (a discussion anchor); null: the anchor offers nothing. */
    private val discussions: sh.liaison.core.apphost.EntityDiscussions? = null,
) : AppHostChrome, AppHostWebEvents {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val _phase = MutableStateFlow(AppHostPhase.LOADING)
    val phase: StateFlow<AppHostPhase> = _phase.asStateFlow()
    private val _height = MutableStateFlow(0.0)

    /** The frame's reported content height (inline frames size to it). */
    val height: StateFlow<Double> = _height.asStateFlow()
    private val _empty = MutableStateFlow(false)

    /** The view drew nothing once it settled: the screen says so instead of a blank page. */
    val empty: StateFlow<Boolean> = _empty.asStateFlow()
    /** The one open approval dialog (ACS-1: never replaced while open, taps bound to its content). */
    private val gate = ApprovalConfirmGate(clock)
    private val _decision = MutableStateFlow<ApprovalPrompt?>(null)

    /** The approval dialog to draw, or null. */
    val decision: StateFlow<ApprovalPrompt?> = _decision.asStateFlow()

    private val _discussion = MutableStateFlow<sh.liaison.core.apphost.DiscussionAnchor?>(null)

    /** The record's discussion the frame shows (its Discussion action), or null. */
    val discussion: StateFlow<sh.liaison.core.apphost.DiscussionAnchor?> = _discussion.asStateFlow()

    /** The Discussion action: the record's thread opens (created the first time); a refusal is a toast. */
    fun openDiscussion() {
        val anchor = _discussion.value ?: return
        val client = discussions ?: return
        scope.launch {
            when (val r = runCatching { client.open(anchor) }.getOrNull()) {
                is sh.liaison.core.apphost.DiscussionOpen.Thread -> navigation.navigate("/threads/${r.threadId}")
                is sh.liaison.core.apphost.DiscussionOpen.Refused -> _toasts.tryEmit((sh.liaison.mobile.appsettings.catalogString(context, r.problem.key) ?: r.problem.key) to "error")
                null -> _toasts.tryEmit((sh.liaison.mobile.appsettings.catalogString(context, "native.discussion.notVisible") ?: "") to "error")
            }
        }
    }

    private val _title = MutableStateFlow<String?>(null)

    /** The frame's own tab label (`tabLabel`), or null: the view's title stays. */
    val title: StateFlow<String?> = _title.asStateFlow()

    private val _confirmation = MutableStateFlow<HostConfirmPrompt?>(null)
    private var confirmAnswer: CompletableDeferred<Boolean>? = null

    /** The frame's `confirm` dialog to draw, or null. */
    val confirmation: StateFlow<HostConfirmPrompt?> = _confirmation.asStateFlow()
    private val _toasts = MutableSharedFlow<Pair<String, String>>(extraBufferCapacity = 8)

    /** `(message, variant)` for the screen's toast host. */
    val toasts: SharedFlow<Pair<String, String>> = _toasts

    private var session: FrameSession? = null
    private var send: ((String) -> Unit)? = null

    /** The frame's look now (the init's until the screen says otherwise): each attempt starts with it. */
    private var theme: String? = init.theme
    private var fontScale: Double = init.fontScale

    /** The app's theme or the system font scale changed: the running frame follows at once. */
    fun setAppearance(theme: String, fontScale: Double) {
        this.theme = theme
        this.fontScale = fontScale
        session?.setAppearance(theme, fontScale)
    }
    private var timeout: Job? = null
    var refusedRequests: Int = 0
        private set

    val metrics get() = session?.metrics

    /** Starts the frame in [view] (a fresh one from the pool). */
    fun start(view: WebView) {
        if (!webViewSupported()) {
            _phase.value = AppHostPhase.WEBVIEW_OUTDATED
            return
        }
        _phase.value = AppHostPhase.LOADING
        _empty.value = false
        session?.close()
        val listener = object : FrameSessionListener {
            override fun onReady() {
                timeout?.cancel()
                _phase.value = AppHostPhase.SHOWN
            }

            override fun onHeight(height: Double) {
                _height.value = height
            }

            override fun onEmpty(empty: Boolean) {
                _empty.value = empty
            }

            override fun onMissingExport() {
                _phase.value = AppHostPhase.MISSING_EXPORT
            }

            override fun onLoadFailed(message: String) {
                _phase.value = AppHostPhase.FAILED
            }

            override fun onCloseRequested() = navigation.close()

            override fun onSlotAnchor(anchor: sh.liaison.core.apphost.SlotAnchor) {
                scope.launch { navigation.openSlot(anchor) }
            }

            override fun onDiscussionAnchor(anchor: sh.liaison.core.apphost.DiscussionAnchor?) {
                _discussion.value = anchor.takeIf { discussions != null }
            }
        }
        val dispatcher = AppHostDispatcher(frame, FrameCallState(entities), http, kernel, this, storage)
        session = FrameSession(
            frame, init.copy(theme = theme, fontScale = fontScale), bundleSource, dispatcher, entityChanges,
            CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate), clock,
            { text -> send?.invoke(text) }, listener,
        )
        send = attach(view, this)
        timeout?.cancel()
        timeout = scope.launch {
            delay(READY_TIMEOUT_MS)
            if (_phase.value == AppHostPhase.LOADING) _phase.value = AppHostPhase.FAILED
        }
    }

    /** Retry asked: the next attempt's view is loading. */
    fun prepareRetry() {
        session?.close()
        session = null
        _phase.value = AppHostPhase.LOADING
    }

    /**
     * The person tapped Confirm or Cancel on the dialog drawn for [fingerprint]. A tap on content
     * that is not the open dialog's, or a confirm in its first half second, does nothing.
     */
    fun decide(fingerprint: String, confirm: Boolean) {
        gate.tap(fingerprint, confirm)
        _decision.value = gate.current
    }

    /** How long the open dialog's confirm button stays inert, in ms. */
    fun msUntilArmed(): Long = gate.msUntilArmed()

    /** The person answered the frame's `confirm` dialog. */
    fun answerConfirm(confirmed: Boolean) {
        confirmAnswer?.complete(confirmed)
    }

    /** Ends the frame: session closed, pending dialog cancelled. The caller releases the view. */
    fun close() {
        gate.cancel()
        _decision.value = null
        confirmAnswer?.complete(false)
        session?.close()
        session = null
        send = null
        scope.coroutineContext[Job]?.cancel()
    }

    // ---- AppHostWebEvents ------------------------------------------------------------

    override fun onHostMessage(text: String) {
        session?.onPageMessage(text)
    }

    override fun onRendererGone() {
        session?.close()
        _phase.value = AppHostPhase.FAILED
    }

    override fun onRefused(url: String) {
        refusedRequests++
    }

    override fun onUserGesture() {
        session?.noteUserGesture()
    }

    // ---- AppHostChrome ---------------------------------------------------------------

    override fun navigate(path: String) = navigation.navigate(path)

    override fun openTab(type: String, entityId: String, label: String): Boolean = navigation.openTab(type, entityId, label)

    override fun toast(message: String, variant: String) {
        _toasts.tryEmit(message to variant)
    }

    override fun setOpenRecord(tabType: String, entityId: String?) = navigation.setOpenRecord(tabType, entityId)

    override fun openExternal(url: String) {
        BrowserPages.open(context, url)
    }

    /** D31: the frame's own yes/no dialog, its message naming the host the link goes to. */
    override suspend fun confirmOpenLink(app: String, host: String): Boolean = confirm(
        app,
        context.getString(R.string.app_frame_openLink_message, host),
        false,
        context.getString(R.string.app_frame_openLink_open),
    )

    /** The app's own connection is connected from its settings page, where the host draws every step. */
    override suspend fun openConnect(app: String, connectionName: String?, params: Map<String, String>): JsonElement {
        navigation.navigate("/settings/apps/$app")
        return JsonNull
    }

    /** The host's credentials form lives on the app's settings page: the frame never sees the secret. */
    override suspend fun openConnectDialog(app: String, connectionName: String?, identifier: String?, fields: List<String>?): JsonElement {
        navigation.navigate("/settings/apps/$app")
        return JsonNull
    }

    /** [filename] comes from the core with the server type's extension ([HostFileTypes.fileName]). */
    override suspend fun showFile(bytes: ByteArray, contentType: String, filename: String) =
        handOn(bytes, contentType, filename, Intent.ACTION_VIEW)

    override fun setTitle(label: String) {
        _title.value = label
    }

    /** One dialog at a time: a second `confirm` while one (or an approval) is open answers false. */
    override suspend fun confirm(app: String, message: String, destructive: Boolean, confirmLabel: String?): Boolean {
        if (_confirmation.value != null || _decision.value != null) return false
        val answer = CompletableDeferred<Boolean>()
        confirmAnswer = answer
        _confirmation.value = HostConfirmPrompt(app, message, destructive, confirmLabel)
        return try {
            answer.await()
        } finally {
            confirmAnswer = null
            _confirmation.value = null
        }
    }

    /** A viewable type opens in the system viewer; anything else (or a download) goes to the share sheet. */
    override suspend fun openBlob(bytes: ByteArray, contentType: String, filename: String, download: Boolean) =
        handOn(bytes, contentType, filename, if (download) Intent.ACTION_SEND else Intent.ACTION_VIEW)

    override fun copyText(text: String): Boolean {
        val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return false
        clipboard.setPrimaryClip(ClipData.newPlainText("", text))
        return true
    }

    private suspend fun handOn(bytes: ByteArray, contentType: String, filename: String, action: String) {
        val dir = AppHostFiles.fileDir(context)
        val target = File(dir, filename)
        val written = withContext(Dispatchers.IO) {
            runCatching {
                // One shown file at a time: the previous copy goes.
                dir.deleteRecursively()
                dir.mkdirs()
                target.writeBytes(bytes)
            }.isSuccess
        }
        if (!written) {
            _toasts.tryEmit(FILE_FAILED to "error")
            return
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.attachments", target)
        val type = contentType.substringBefore(';').trim().ifEmpty { "application/octet-stream" }
        val intent = if (action == Intent.ACTION_SEND) {
            Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, uri)
        } else {
            Intent(Intent.ACTION_VIEW).setDataAndType(uri, type)
        }.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(Intent.createChooser(intent, filename).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            _toasts.tryEmit(FILE_FAILED to "error")
        }
    }

    override suspend fun confirmApproval(prompt: ApprovalPrompt): String? {
        val answer = CompletableDeferred<Boolean>()
        // Another dialog open: refused, the open one stays as the person reads it.
        if (!gate.open(prompt) { answer.complete(it) }) return null
        _decision.value = prompt
        return try {
            if (answer.await()) prompt.fingerprint else null
        } finally {
            if (gate.current === prompt) gate.cancel()
            _decision.value = gate.current
        }
    }

    override fun openRecord(app: String, entity: String, id: String) = navigation.openRecord(app, entity, id)

    override fun openApprovals() = navigation.openApprovals()

    override fun closeView() = navigation.close()

    companion object {
        /** No `ready` within this: the error view with Retry. */
        const val READY_TIMEOUT_MS: Long = 10_000

        /** Marker the screen maps to its own "file could not be opened" string. */
        const val FILE_FAILED: String = "\u0000file-failed"
    }
}
