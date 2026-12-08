// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import io.ktor.utils.io.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/**
 * What the platform draws or opens for a frame: the user-visible half of each host call. Every
 * entry is Liaison chrome or a browser-equivalent, user-initiated act (4.7.2 guard, rule 3);
 * none reaches a device capability.
 */
interface AppHostChrome {
    /** Moves Liaison to [path] (already limited by [FramePaths.navigationTarget]). */
    fun navigate(path: String)

    /** Opens a tab type's view; false when this build knows no such tab type. */
    fun openTab(type: String, entityId: String, label: String): Boolean

    fun toast(message: String, variant: String)

    /** The record this view shows (`<app>:<entity>`, id), or null when none. */
    fun setOpenRecord(tabType: String, entityId: String?)

    /**
     * Opens an https page (already checked against the manifest's link hosts, and right after
     * the person tapped in the frame) in an in-app browser that never leaves Liaison.
     */
    fun openExternal(url: String)

    /**
     * A tapped https link to a host the app does not declare (D31): the host's own dialog shows
     * [host] ("Open alerts.example.com in your browser?", Open / Cancel); true only on Open.
     */
    suspend fun confirmOpenLink(app: String, host: String): Boolean

    /** The app's own connection's connect flow, in the system's web auth session. */
    suspend fun openConnect(app: String, connectionName: String?, params: Map<String, String>): JsonElement

    /** The host's own credentials dialog for the app's connection; the frame never sees the secret. */
    suspend fun openConnectDialog(app: String, connectionName: String?, identifier: String?, fields: List<String>?): JsonElement

    /**
     * Shows bytes the host fetched (system viewer / share sheet). [filename] already carries the
     * extension of the server's [contentType] ([HostFileTypes.fileName]), never the app's own.
     */
    suspend fun showFile(bytes: ByteArray, contentType: String, filename: String)

    /**
     * The host's own approval dialog ([ApprovalConfirmGate]): the fingerprint of the prompt the
     * person confirmed, or null (cancelled, or another dialog was open).
     */
    suspend fun confirmApproval(prompt: ApprovalPrompt): String?

    /** Another app's record in its own view (the person's session decides what it shows). */
    fun openRecord(app: String, entity: String, id: String)

    fun openApprovals()

    /** The legacy bridge's `closeTab`: closes the view the frame is in. */
    fun closeView()

    // Host API 1.6. A platform that does not draw one yet answers `unsupported`.

    /** `tabLabel`: the view's native title (already trimmed, 1 to 200 characters). */
    fun setTitle(label: String): Unit = throw FrameUnsupportedException(HostMethod.TAB_LABEL.wire)

    /** `confirm`: a yes/no dialog the host draws, naming [app]; true only on confirm. */
    suspend fun confirm(app: String, message: String, destructive: Boolean, confirmLabel: String?): Boolean =
        throw FrameUnsupportedException(HostMethod.CONFIRM.wire)

    /**
     * `openBlob`: bytes the app holds. [contentType] is already the one a viewer may render
     * ([HostFileTypes.blobType]), [filename] carries its extension; [download] saves (or shares)
     * instead of opening.
     */
    suspend fun openBlob(bytes: ByteArray, contentType: String, filename: String, download: Boolean): Unit =
        throw FrameUnsupportedException(HostMethod.OPEN_BLOB.wire)

    /** `copyText`, right after a tap in the frame: true when the clipboard took it. */
    fun copyText(text: String): Boolean = throw FrameUnsupportedException(HostMethod.COPY_TEXT.wire)
}

/** An approval request as far as the host reads it. */
data class HostApproval(
    val id: String,
    val toolName: String,
    val status: String?,
    val payloadHash: String?,
    val title: String?,
    val lines: List<String>,
)

/** The kernel calls a frame's typed host calls make with the person's session (not `/api/apps`). */
interface AppHostKernel {
    suspend fun listMyApprovals(app: String): List<JsonElement>

    suspend fun getApproval(id: String): HostApproval

    /** Sends the decision (approve binds to [payloadHash]). */
    suspend fun decide(id: String, approve: Boolean, payloadHash: String?, title: String): JsonElement

    suspend fun editApproval(id: String, fields: JsonObject): JsonElement

    /** The app a file is attached to, or null when unreadable. */
    suspend fun fileApp(fileId: String): String?

    suspend fun listDocumentTemplates(app: String, entity: String): JsonElement

    suspend fun printDocuments(app: String, entity: String, id: String, templateIds: List<String>, merge: Boolean): JsonElement
}

/** What a call is answered with: a JSON value, or bytes (`fetchBlob`), which the host page turns into a Blob. */
sealed interface HostAnswer {
    data class Value(val value: JsonElement) : HostAnswer

    class Bytes(val contentType: String, val bytes: ByteArray) : HostAnswer
}

/** One frame's app and what the host knows of it. */
data class FrameApp(
    val app: String,
    /** The manifest's `externalHosts` (link hosts) for openExternal. */
    val externalHosts: List<String>,
    /** The bound server's origin (openExternal never opens it). */
    val serverOrigin: String,
    /** Whether a path outside `/<app>` opens one of this app's own tab types. */
    val ownTabPath: (String) -> Boolean = { false },
)

/**
 * Answers a frame's call, at parity with the web host's `answerFrameCall` (isolated-app.tsx)
 * and the typed host calls (host-app-calls.ts): same arguments accepted, same limits, same
 * refusals. The `when` is exhaustive over [HostMethod], so a method added to the table without
 * an answer does not compile. A refusal throws [FrameCallException]; its message goes back.
 */
class AppHostDispatcher(
    private val frame: FrameApp,
    private val state: FrameCallState,
    private val http: FrameHttpClient,
    private val kernel: AppHostKernel,
    private val chrome: AppHostChrome,
    /** The app's own store on this device (`storage.*`); null where the platform has none yet. */
    private val storage: AppHostStorage? = null,
) {
    private val app get() = frame.app

    /**
     * Awaited right before a call opens another screen or closes this one (navigate, openTab,
     * openRecord, openApprovals, closeTab), once the call is known to be allowed. The frame's
     * session sets it ([FrameSession]): on a phone that screen covers the frame and closes it, so
     * the session first takes in every post the page made before this call. False when the frame
     * closed meanwhile.
     */
    var beforeLeaving: suspend () -> Boolean = { true }

    /** One `decideApproval` at a time per frame: a second one while a dialog is open is "busy". */
    private val deciding = Mutex()

    /** The person tapped in the frame (seen by the platform's web view, not the page). */
    fun noteUserGesture() = state.gestures.note()

    /** Uses up a tap of the last second, for one page opened outside Liaison; false when none. */
    fun consumeUserGesture(): Boolean = state.gestures.consume()

    suspend fun answer(method: HostMethod, args: List<JsonElement>): HostAnswer = when (method) {
        HostMethod.SET_OPEN_RECORD -> {
            val entity = args.str(0)
            if (entity == null || !ENTITY_NAME.matches(entity)) refuse("setOpenRecord: an entity name of this app is required")
            val id = args.getOrNull(1)
            if (id != null && id !is JsonNull && !(id is JsonPrimitive && id.isString)) refuse("setOpenRecord: id must be a string")
            val entityId = (id as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() }
            chrome.setOpenRecord("$app:$entity", entityId)
            value(JsonNull)
        }
        HostMethod.FETCH -> {
            val path = args.str(0) ?: refuse("fetch: a path is required")
            val init = args.getOrNull(1) as? JsonObject
            val verb = init.str("method") ?: "GET"
            val body = init.str("body")
            value(FrameHttpClient.valueOf(http.appRequest(app, path, verb, body)))
        }
        HostMethod.INVOKE_TOOL -> {
            val tool = args.str(0) ?: refuse("invokeTool: a tool name is required")
            val result = FrameHttpClient.valueOf(http.invokeTool(app, tool, args.getOrNull(1) as? JsonObject ?: JsonObject(emptyMap())))
            state.noteSeenIds(result)
            value(result)
        }
        HostMethod.OPEN_FILE -> {
            val fileId = args.str(0)
            if (fileId == null || !FramePaths.isFileId(fileId)) refuse("openFile: a file id is required")
            // Only a file this frame was shown, or one attached to this app's own records.
            if (fileId !in state.seenFiles && kernel.fileApp(fileId) != app) refuse("openFile: not a file of this app")
            val response = http.entitledFileBytes(fileId)
            if (!response.ok) FrameHttpClient.valueOf(response)
            // The viewer is picked from the server's type, never from the name the app chose.
            if (HostFileTypes.isMarkup(response.contentType)) refuse("openFile: the server answered a web page, not a file")
            val name = HostFileTypes.fileName(args.str(1)?.trim()?.take(200) ?: "document", response.contentType)
            chrome.showFile(response.body, response.contentType, name)
            value(JsonNull)
        }
        HostMethod.LIST_DOCUMENT_TEMPLATES -> {
            val entity = args.str(0)
            if (entity == null || entity !in state.entities || !ENTITY_NAME.matches(entity)) {
                refuse("listDocumentTemplates: one of this app's record types is required")
            }
            value(kernel.listDocumentTemplates(app, entity))
        }
        HostMethod.PRINT_DOCUMENTS -> {
            val request = args.getOrNull(0) as? JsonObject
            val entity = request.str("entity")
            val id = request.str("id")
            val templateIds = (request?.get("templateIds") as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
            if (entity == null || entity !in state.entities || id == null || !KERNEL_ID.matches(id) ||
                templateIds == null || templateIds.any { it == null }
            ) {
                refuse("printDocuments: one of this app's records and template ids are required")
            }
            val ids = templateIds.filterNotNull().filter { KERNEL_ID.matches(it) }.take(50)
            val merge = (request["merge"] as? JsonPrimitive)?.let { !it.isString && it.content == "true" } == true
            val result = kernel.printDocuments(app, entity, id, ids, merge)
            // The printed files are this frame's to open.
            state.noteSeenIds(result)
            value(result)
        }
        HostMethod.LIST_MY_APPROVALS -> value(
            buildJsonArray {
                kernel.listMyApprovals(app).filter { row -> (row as? JsonObject).str("toolName")?.startsWith("$app:") == true }.forEach { add(it) }
            },
        )
        HostMethod.DECIDE_APPROVAL -> {
            val id = args.str(0)
            val decision = args.str(1)
            if (id == null || !KERNEL_ID.matches(id) || (decision != "approve" && decision != "deny")) {
                refuse("decideApproval: an approval id and approve or deny are required")
            }
            if (!deciding.tryLock()) refuse("decideApproval: busy")
            try {
                value(decide(id, decision, args.str(2)?.takeIf { it.isNotEmpty() }))
            } finally {
                deciding.unlock()
            }
        }
        HostMethod.EDIT_APPROVAL -> {
            val id = args.str(0)
            val fields = args.getOrNull(1) as? JsonObject
            if (id == null || !KERNEL_ID.matches(id) || fields == null) {
                refuse("editApproval: an approval id and the fields to change are required")
            }
            val row = ownApproval(id, "editApproval")
            if (row.status != null && row.status != "pending") refuse("editApproval: this approval is no longer pending")
            // The server checks each field against the tool's editable fields.
            value(kernel.editApproval(id, fields))
        }
        HostMethod.OPEN_EXTERNAL -> {
            val url = args.str(0) ?: refuse("openExternal: a URL is required")
            val target = FramePaths.linkTarget(url, frame.serverOrigin)
                ?: refuse("openExternal: only an https page on a host this app declares")
            // Only right after the person tapped in the frame: never on load, never in a loop.
            if (!consumeUserGesture()) refuse("openExternal: only right after a tap in the app")
            // A host the app does not declare opens only once the person saw it and chose Open (D31).
            val declared = FramePaths.hostDeclared(FramePaths.hostOf(target), frame.externalHosts)
            if (declared || chrome.confirmOpenLink(app, FramePaths.hostOf(target))) chrome.openExternal(target)
            value(JsonNull)
        }
        HostMethod.OPEN_RECORD -> {
            val target = args.str(0)
            val entity = args.str(1)
            val id = args.str(2)
            if (target == null || entity == null || id == null || !APP_NAME.matches(target) ||
                !ENTITY_NAME.matches(entity) || !KERNEL_ID.matches(id)
            ) {
                refuse("openRecord: an app, an entity and a record id are required")
            }
            beforeLeaving()
            chrome.openRecord(target, entity, id)
            value(JsonNull)
        }
        HostMethod.OPEN_APPROVALS -> {
            beforeLeaving()
            chrome.openApprovals()
            value(JsonNull)
        }
        HostMethod.OPEN_CONNECT -> {
            val options = args.getOrNull(0) as? JsonObject
            val params = (options?.get("params") as? JsonObject).orEmpty()
                .mapNotNull { (k, v) -> (v as? JsonPrimitive)?.takeIf { it.isString }?.let { k to it.content } }.toMap()
            value(chrome.openConnect(app, options.str("connectionName"), params))
        }
        HostMethod.OPEN_CONNECT_DIALOG -> {
            val options = args.getOrNull(0) as? JsonObject
            val connectionName = options?.get("connectionName")
            val identifier = options?.get("identifier")
            val fields = options?.get("fields")
            if (connectionName != null && !connectionName.isString()) refuse("openConnectDialog: connectionName must be a string")
            if (identifier != null && !identifier.isString()) refuse("openConnectDialog: identifier must be a string")
            val fieldList = fields?.let { f ->
                (f as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: refuse("openConnectDialog: fields must be a list of field names") }
                    ?: refuse("openConnectDialog: fields must be a list of field names")
            }
            value(chrome.openConnectDialog(app, options.str("connectionName"), options.str("identifier"), fieldList))
        }
        HostMethod.FETCH_BLOB -> {
            val path = args.str(0) ?: refuse("fetchBlob unavailable")
            // A file's bytes (host API 1.6, as the web): only a file this frame was shown or one
            // attached to this app's own records; any other path must be the app's own route.
            val fileId = FramePaths.fileRouteId(path)
            val response = when {
                FramePaths.appOwnRoute(app, path) != null -> http.appRequest(app, path, "GET", null)
                fileId != null && (fileId in state.seenFiles || kernel.fileApp(fileId) == app) -> http.entitledFileBytes(fileId)
                else -> refuse("fetchBlob: only this app's own routes (/api/apps/$app/...) and the files it was shown")
            }
            if (!response.ok) FrameHttpClient.valueOf(response)
            if (response.contentType.lowercase().trimStart().startsWith("text/html")) {
                refuse("fetchBlob($path): the server answered a web page, not a file")
            }
            HostAnswer.Bytes(response.contentType, response.body)
        }
        HostMethod.NAVIGATE -> {
            val target = args.str(0)?.let { FramePaths.navigationTarget(app, it, frame.ownTabPath) }
                ?: refuse(
                    "navigate: not allowed (only /$app/..., this app's tabs, /detail/$app/..., /settings/apps/$app, /settings/connectors)",
                )
            beforeLeaving()
            chrome.navigate(target)
            value(JsonNull)
        }
        HostMethod.OPEN_TAB -> {
            val type = args.str(0)
            val entityId = args.str(1)
            if (type == null || entityId == null) refuse("openTab: a registered tab type and an entity are required")
            beforeLeaving()
            if (!chrome.openTab(type, entityId, args.str(2) ?: entityId)) {
                refuse("openTab: a registered tab type and an entity are required")
            }
            value(JsonNull)
        }
        HostMethod.TOAST -> {
            val message = args.str(0)
            if (message != null) {
                val variant = args.str(1)
                chrome.toast(message.take(500), if (variant == "success" || variant == "error") variant else "info")
            }
            value(JsonNull)
        }
        HostMethod.NOTIFY -> {
            args.str(0)?.let { chrome.toast(it.take(500), "info") }
            value(JsonNull)
        }
        HostMethod.CLOSE_TAB -> {
            // A frame already closed (a screen it opened covers it) closes nothing: the view on
            // top is not its own.
            if (beforeLeaving()) chrome.closeView()
            value(JsonNull)
        }
        HostMethod.TAB_LABEL -> {
            // web: a non-string label changes nothing; an empty one neither.
            args.str(0)?.trim()?.take(200)?.takeIf { it.isNotEmpty() }?.let(chrome::setTitle)
            value(JsonNull)
        }
        HostMethod.CONFIRM -> {
            val message = args.str(0)?.takeIf { it.isNotBlank() } ?: refuse("confirm: a message is required")
            val options = args.getOrNull(1) as? JsonObject
            val destructive = (options?.get("destructive") as? JsonPrimitive)?.let { !it.isString && it.content == "true" } == true
            val label = options.str("confirmLabel")?.take(40)
            value(JsonPrimitive(chrome.confirm(app, message.take(1_000), destructive, label)))
        }
        HostMethod.OPEN_BLOB -> {
            // The host page carries the frame's Blob as `{"${'$'}blob": {"type", "b64"}}` (native-host-page.ts).
            val blob = (args.getOrNull(0) as? JsonObject)?.get(BLOB_KEY) as? JsonObject
            val b64 = blob.str("b64") ?: refuse("openBlob: a Blob is required")
            val bytes = decodeBase64(b64) ?: refuse("openBlob: a Blob is required")
            if (bytes.size > OPEN_BLOB_MAX_BYTES) refuse("openBlob: the file is too large")
            val download = (args.getOrNull(2) as? JsonObject).str("disposition") == "download"
            val type = HostFileTypes.blobType(blob.str("type").orEmpty())
            val name = HostFileTypes.fileName(args.str(1)?.trim()?.take(200)?.ifEmpty { null } ?: "document", type)
            chrome.openBlob(bytes, type, name, download || !HostFileTypes.opensInViewer(type))
            value(JsonNull)
        }
        HostMethod.OPEN_PAGE -> {
            val handle = args.str(0)?.takeIf { it.isNotEmpty() && it.length <= 500 } ?: refuse("openPage: a page handle is required")
            // A window the person opened: right after a tap in the frame, as the web's popup.
            if (!consumeUserGesture()) refuse("openPage: only right after a tap in the app")
            val body = buildJsonObject { put("handle", JsonPrimitive(handle)) }
            val link = FrameHttpClient.valueOf(http.appRequest(app, "/api/apps/$app/pages/open", "POST", body.toString())) as? JsonObject
            val url = link.str("url")?.takeIf { it.startsWith("https://") || it.startsWith("http://") } ?: refuse("openPage: no page link")
            chrome.openExternal(url)
            value(JsonNull)
        }
        HostMethod.STORAGE_GET, HostMethod.STORAGE_SET, HostMethod.STORAGE_REMOVE, HostMethod.STORAGE_KEYS -> {
            val store = storage ?: throw FrameUnsupportedException(method.wire)
            if (method == HostMethod.STORAGE_KEYS) {
                value(JsonArray(store.keys(app).map(::JsonPrimitive)))
            } else {
                val key = args.str(0) ?: refuse("storage: a key is required")
                when (method) {
                    HostMethod.STORAGE_GET -> value(store.get(app, key)?.let(::JsonPrimitive) ?: JsonNull)
                    HostMethod.STORAGE_REMOVE -> {
                        store.remove(app, key)
                        value(JsonNull)
                    }
                    else -> {
                        val v = args.str(1) ?: refuse("storage: the value must be a string")
                        store.set(app, key, v)
                        value(JsonNull)
                    }
                }
            }
        }
        HostMethod.COPY_TEXT -> {
            val text = args.str(0) ?: refuse("copyText: a text is required")
            if (text.length > 100_000) refuse("copyText: a text of at most 100,000 characters is required")
            // Only right after the person tapped in the app: never a frame's own timer.
            if (!consumeUserGesture()) refuse("copyText: only from a click or key in the app")
            value(JsonPrimitive(chrome.copyText(text)))
        }
    }

    /** The web's decideApproval: own app, pending, the HOST confirms, bound to the hash the host read. */
    private suspend fun decide(id: String, decision: String, asked: String?): JsonElement {
        val approval = ownApproval(id, "decideApproval")
        if (approval.status != null && approval.status != "pending") refuse("decideApproval: this approval is no longer pending")
        val shown = approval.payloadHash
        val approve = decision == "approve"
        if (approve) {
            if (shown.isNullOrEmpty()) refuse("decideApproval: this approval carries no payload fingerprint")
            if (asked != null && asked != shown) refuse("decideApproval: the approval changed since the app showed it")
        }
        val title = approval.title?.trim()?.takeIf { it.isNotEmpty() } ?: approval.toolName
        val prompt = ApprovalPrompt.of(app, id, decision, title, approval.lines, if (approve) shown else null)
        // The person decides in the host's own dialog: an app's button only asks, and the tap
        // counts only for the content that dialog showed.
        if (chrome.confirmApproval(prompt) != prompt.fingerprint) refuse("decideApproval: cancelled")
        if (approve) {
            // An edit made while the dialog was open: what the person read is not what would run.
            val now = kernel.getApproval(id)
            if (now.payloadHash != shown) refuse("decideApproval: the approval changed while you were deciding")
        }
        return kernel.decide(id, approve, if (approve) shown else null, title)
    }

    private suspend fun ownApproval(id: String, call: String): HostApproval {
        val row = try {
            kernel.getApproval(id)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            refuse("$call: not an approval of this app")
        }
        if (!row.toolName.startsWith("$app:")) refuse("$call: not an approval of this app")
        return row
    }

    companion object {
        /** The key the host page wraps a frame's Blob in. */
        const val BLOB_KEY = "${'$'}blob"

        /** The largest blob `openBlob` takes on a phone: what fits one bridge message as base64. */
        const val OPEN_BLOB_MAX_BYTES: Int = 5 * 1024 * 1024

        @OptIn(ExperimentalEncodingApi::class)
        private fun decodeBase64(text: String): ByteArray? = runCatching { Base64.decode(text) }.getOrNull()

        /** An id as the kernel mints them. */
        val KERNEL_ID = Regex("^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")
        val ENTITY_NAME = Regex("^[a-zA-Z][\\w-]*$")
        val APP_NAME = Regex("^[a-z][a-z0-9-]*$")

        private fun value(v: JsonElement): HostAnswer = HostAnswer.Value(v)

        private fun refuse(message: String): Nothing = throw FrameCallException(message)

        private fun List<JsonElement>.str(i: Int): String? = (getOrNull(i) as? JsonPrimitive)?.takeIf { it.isString }?.content

        private fun JsonObject?.str(key: String): String? = (this?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

        private fun JsonElement.isString(): Boolean = this is JsonPrimitive && isString
    }
}
