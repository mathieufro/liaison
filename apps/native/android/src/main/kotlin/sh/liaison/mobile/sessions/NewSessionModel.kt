// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.sessions

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.CreateNodeSessionRequest
import sh.liaison.core.contract.ListMyNodesDataNodesItem
import sh.liaison.mobile.UnlockResult
import sh.liaison.mobile.app.DeviceAuthenticator
import sh.liaison.mobile.app.GatedAction

/** One of the user's computers, as the start form needs it. */
data class ComputerNode(
    val id: String,
    val name: String,
    val online: Boolean,
    val enabled: Boolean,
    /** The models it offers (id to label), in its order. */
    val models: List<Pair<String, String>>,
    /** The names of the folders it shares (never a path). */
    val folders: List<String>,
) {
    companion object {
        fun of(n: ListMyNodesDataNodesItem) = ComputerNode(
            id = n.id,
            name = n.name,
            online = n.online,
            enabled = n.enabled,
            models = n.models.orEmpty().map { it.id to it.label.ifBlank { it.id } },
            folders = n.sharedFolderNames.orEmpty(),
        )
    }
}

/** Why a start was refused: the server's code (said through its string when the app knows it) and its words. */
data class StartRefusal(val code: String?, val message: String)

/**
 * A start whose answer never came (SES-3): it may have reached the server. Start stays off
 * until the sessions list was read again: [CHECKING] while it is read, [FAILED] when that
 * read failed too (Check again), [NOT_STARTED] when the list holds no such session (Start
 * is back). Found, the session opens instead.
 */
enum class StartCheck { CHECKING, FAILED, NOT_STARTED }

data class NewSessionState(
    /** The user's computers; null until they answered. */
    val nodes: List<ComputerNode>? = null,
    val loadFailed: Boolean = false,
    val prompt: String = "",
    val nodeId: String? = null,
    val model: String? = null,
    /** null: no folder. */
    val folder: String? = null,
    val starting: Boolean = false,
    val refusal: StartRefusal? = null,
    val check: StartCheck? = null,
    /** The phone has no screen lock: starting from it is refused (SES-4). */
    val noScreenLock: Boolean = false,
) {
    /** The computers a session can start on: turned on, offering at least one model. */
    val usable: List<ComputerNode> get() = nodes.orEmpty().filter { it.enabled && it.models.isNotEmpty() }
    val node: ComputerNode? get() = usable.firstOrNull { it.id == nodeId }

    /** The form is off while a start is on its way or its fate is unknown. */
    val locked: Boolean get() = starting || (check != null && check != StartCheck.NOT_STARTED)
    val canStart: Boolean get() = prompt.isNotBlank() && node != null && model != null && !locked
}

/**
 * "New session" (D17, web NewSessionDialog): a prompt, one of the user's computers, a model
 * it offers and optionally one of its shared folders; started through the route the web
 * uses (POST /api/me/node-sessions) on THAT computer (`nodeId`, the server refuses one that
 * is not the user's own). The device check comes first (SES-4); a refusal is said in words
 * and keeps what was typed; a lost answer re-reads the sessions before Start is back (SES-3).
 */
class NewSessionModel(
    private val api: LiaisonApi,
    private val scope: CoroutineScope,
    private val auth: DeviceAuthenticator,
    private val onError: (ApiError) -> Unit = {},
    /** The device clock in ms (tests pin it). */
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    private val _state = MutableStateFlow(NewSessionState())
    val state: StateFlow<NewSessionState> = _state.asStateFlow()

    /** The start whose answer was lost: what it asked and when. */
    private var lost: Pair<String, Long>? = null
    private var onStartedLost: ((String) -> Unit)? = null

    fun load() {
        _state.update { it.copy(loadFailed = false) }
        scope.launch {
            try {
                val nodes = api.listMyNodes().data.nodes.map(ComputerNode::of)
                _state.update { it.copy(nodes = nodes) }
                val s = _state.value
                if (s.node == null) pick(s.usable.firstOrNull { it.online }?.id ?: s.usable.firstOrNull()?.id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _state.update { it.copy(loadFailed = true) }
                onError(e)
            }
        }
    }

    fun setPrompt(text: String) = _state.update { if (it.locked) it else it.copy(prompt = text) }

    /** Another computer: its first model unless it offers the one picked; a folder it does not share is dropped. */
    fun pick(nodeId: String?) = _state.update { s ->
        if (s.locked) return@update s
        val node = s.usable.firstOrNull { it.id == nodeId }
        s.copy(
            nodeId = node?.id,
            model = if (node != null && node.models.none { it.first == s.model }) node.models.firstOrNull()?.first else s.model,
            folder = if (node != null && s.folder != null && s.folder !in node.folders) null else s.folder,
        )
    }

    fun setModel(id: String) = _state.update { if (it.locked) it else it.copy(model = id) }

    fun setFolder(name: String?) = _state.update { if (it.locked) it else it.copy(folder = name) }

    /**
     * Starts the session once, after the device check; [onStarted] gets its id (the screen
     * opens it). A second tap, or one while a lost start is being checked, does nothing.
     */
    fun start(onStarted: (String) -> Unit) {
        val s = _state.value
        if (!s.canStart) return
        val node = s.node ?: return
        val prompt = s.prompt.trim()
        _state.update { it.copy(starting = true, refusal = null, check = null, noScreenLock = false) }
        scope.launch {
            val passed = auth.confirm(GatedAction.START_SESSION)
            if (passed != UnlockResult.PASSED) {
                _state.update { it.copy(starting = false, noScreenLock = passed == UnlockResult.NO_SCREEN_LOCK) }
                return@launch
            }
            val sentAt = nowMs()
            try {
                val row = api.createNodeSession(CreateNodeSessionRequest(folderName = s.folder, model = s.model!!, nodeId = node.id, prompt = prompt)).data
                _state.update { it.copy(starting = false) }
                onStarted(row.id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError.Http) {
                if (e.isServerError) {
                    // A 5xx may come after the session was made: as unknown as no answer.
                    lostStart(prompt, sentAt, onStarted)
                } else {
                    _state.update { it.copy(starting = false, refusal = StartRefusal(e.code, e.serverMessage)) }
                }
                onError(e)
            } catch (e: ApiError.Offline) {
                lostStart(prompt, sentAt, onStarted)
                onError(e)
            } catch (e: ApiError) {
                _state.update { it.copy(starting = false, refusal = StartRefusal(null, "")) }
                onError(e)
            }
        }
    }

    private suspend fun lostStart(prompt: String, sentAt: Long, onStarted: (String) -> Unit) {
        lost = prompt to sentAt
        onStartedLost = onStarted
        _state.update { it.copy(starting = false, check = StartCheck.CHECKING) }
        check()
    }

    /** Check again (the read after a lost start failed too). */
    fun checkAgain() {
        if (_state.value.check != StartCheck.FAILED) return
        _state.update { it.copy(check = StartCheck.CHECKING) }
        scope.launch { check() }
    }

    /**
     * Reads the user's sessions (running and queued, needs you, then those that already ended): one with the same
     * prompt created since a little before the send is the lost start, and it opens.
     */
    private suspend fun check() {
        val (prompt, sentAt) = lost ?: return
        try {
            val since = sentAt - CLOCK_SLACK_MS
            val found = listOf("running", "needs_you", "failed", "done").firstNotNullOfOrNull { group ->
                api.listNodeSessions(group).data.sessions.firstOrNull { row ->
                    row.source == "app" && row.prompt.trim() == prompt && createdMs(row.createdAt)?.let { it >= since } == true
                }
            }
            if (found != null) {
                lost = null
                _state.update { it.copy(check = null) }
                onStartedLost?.invoke(found.id)
            } else {
                lost = null
                _state.update { it.copy(check = StartCheck.NOT_STARTED) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            _state.update { it.copy(check = StartCheck.FAILED) }
            onError(e)
        }
    }

    private fun createdMs(at: String): Long? = runCatching { java.time.Instant.parse(at).toEpochMilli() }.getOrNull()

    companion object {
        /** How far the server's clock may be behind the phone's when matching a lost start. */
        const val CLOCK_SLACK_MS = 10 * 60 * 1000L
    }
}
