// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.sessions

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ListNodeSessionsDataSessionsItem
import sh.liaison.core.realtime.RealtimeEvent

/** The list's groups, in order (the API's `?group`). */
enum class SessionGroup(val wire: String) {
    NEEDS_YOU("needs_you"),
    RUNNING("running"),
    DONE("done"),
    FAILED("failed"),
    OLDER("older"),
}

/** Why a Needs you row waits, said from the row's own reason (web waitingLine). */
sealed interface WaitingReason {
    data object Question : WaitingReason

    data class Permission(val tool: String) : WaitingReason

    data object Plan : WaitingReason

    companion object {
        fun of(reason: String?): WaitingReason {
            if (reason.isNullOrBlank()) return Question
            val sep = reason.indexOf(':')
            val kind = if (sep > 0) reason.substring(0, sep) else reason
            val rest = if (sep > 0) reason.substring(sep + 1).trim() else ""
            return when (kind) {
                "permission" -> Permission(rest)
                "plan" -> Plan
                else -> Question
            }
        }
    }
}

/** One row of the list. */
data class SessionRow(
    val id: String,
    val title: String,
    /** The row's status (running, waiting, done, stopped, failed, queued, paused). */
    val status: String,
    val folder: String?,
    val model: String,
    val startedAt: String?,
    val endedAt: String?,
    val waiting: WaitingReason?,
    val reasonCode: String?,
) {
    val ended: Boolean get() = endedAt != null || status in ENDED

    companion object {
        val ENDED = setOf("done", "stopped", "failed")

        fun of(s: ListNodeSessionsDataSessionsItem): SessionRow =
            SessionRow(
                id = s.id,
                title = s.title.ifBlank { s.folderName ?: s.repo ?: s.prompt.take(80) },
                status = s.status,
                folder = s.folderName ?: s.repo,
                model = s.model,
                startedAt = s.startedAt ?: s.createdAt,
                endedAt = s.endedAt,
                waiting = if (s.status == "waiting" || s.status == "needs_you" || s.pendingCount > 0) WaitingReason.of(s.waitingReason) else null,
                reasonCode = s.reasonCode,
            )
    }
}

data class GroupState(
    val rows: List<SessionRow>? = null,
    val loading: Boolean = false,
    val failed: Boolean = false,
    val cursor: String? = null,
) {
    val loaded: Boolean get() = rows != null
}

/**
 * The Sessions list (web SessionList, owner only: the API answers the caller's own
 * sessions, an admin included). Groups load on their own; Older on first open. A
 * `node_session*` frame refetches the loaded groups, so a row answered on another device
 * leaves Needs you without a pull to refresh.
 */
class SessionsModel(
    private val api: LiaisonApi,
    private val scope: CoroutineScope,
    private val refreshDebounceMs: Long = 400,
) {
    private val _groups = MutableStateFlow(SessionGroup.entries.associateWith { GroupState() })
    val groups: StateFlow<Map<SessionGroup, GroupState>> = _groups.asStateFlow()
    private var refreshJob: Job? = null
    private val _nodes = MutableStateFlow<List<ComputerNode>?>(null)

    /** The user's computers (the node line, the no-computer state); null until they answered. */
    val nodes: StateFlow<List<ComputerNode>?> = _nodes.asStateFlow()

    /** Every group but Older (opened by hand), and the user's computers. */
    fun refresh() {
        scope.launch {
            try {
                _nodes.value = api.listMyNodes().data.nodes.map(ComputerNode::of)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // The line stays as it was; the groups say when the server is unreachable.
            }
        }
        for (g in SessionGroup.entries) {
            if (g != SessionGroup.OLDER || _groups.value.getValue(g).loaded) load(g, append = false)
        }
    }

    fun openOlder() {
        if (!_groups.value.getValue(SessionGroup.OLDER).loaded) load(SessionGroup.OLDER, append = false)
    }

    fun loadMore(group: SessionGroup) = load(group, append = true)

    private fun load(group: SessionGroup, append: Boolean) {
        val current = _groups.value.getValue(group)
        if (append && current.cursor == null) return
        set(group) { it.copy(loading = true, failed = false) }
        scope.launch {
            try {
                val page = api.listNodeSessions(group.wire, cursor = if (append) current.cursor else null).data
                val rows = page.sessions.map(SessionRow::of)
                set(group) { it.copy(rows = if (append) it.rows.orEmpty() + rows else rows, loading = false, cursor = page.nextCursor) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                set(group) { it.copy(loading = false, failed = true) }
            }
        }
    }

    private fun set(group: SessionGroup, f: (GroupState) -> GroupState) = _groups.update { it + (group to f(it.getValue(group))) }

    fun onRealtime(event: RealtimeEvent) {
        if (!isSessionFrame(event) && event !is RealtimeEvent.ResyncRequired) return
        if (_groups.value.values.none { it.loaded }) return
        refreshJob?.cancel()
        refreshJob = scope.launch {
            delay(refreshDebounceMs)
            refresh()
        }
    }

    companion object {
        /** A `node_session` / `node_session_event` frame. */
        fun isSessionFrame(event: RealtimeEvent): Boolean = event is RealtimeEvent.Event && event.payload.entity.startsWith("node_session")

        /** The session a frame is about (`data.sessionId`, else the entity id). */
        fun sessionOf(event: RealtimeEvent): String? {
            val p = (event as? RealtimeEvent.Event)?.payload ?: return null
            return ((p.data as? JsonObject)?.get("sessionId") as? JsonPrimitive)?.contentOrNull ?: p.entityId
        }
    }
}
