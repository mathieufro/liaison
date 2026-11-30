// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.CreateAgentDmRequest
import sh.liaison.core.contract.CreateThreadRequest
import sh.liaison.core.contract.ListThreadsDataItem
import sh.liaison.core.contract.MarkThreadReadRequest
import sh.liaison.core.contract.UpdateThreadStateRequest
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.app.WorkspaceModel

/** What the Chats screens say once: an action that did not go through (rolled back). */
sealed interface ChatsNotice {
    data object ActionFailed : ChatsNotice
}

/**
 * The Chats list's actions (web ChatsList + thread-store): read, pin, mute and archive a
 * row (optimistic, rolled back with a calm notice when refused), the archived list, and
 * opening a new message or channel without ever duplicating an existing DM.
 */
class ChatsModel(private val workspace: WorkspaceModel, private val scope: CoroutineScope) {
    private val api get() = workspace.connection.api
    val me: String get() = workspace.connection.sessionScope.value?.userId ?: workspace.profile.value?.userId.orEmpty()

    private val _notices = MutableSharedFlow<ChatsNotice>(extraBufferCapacity = 8)
    val notices: SharedFlow<ChatsNotice> = _notices.asSharedFlow()

    private val _archived = MutableStateFlow(ListState<ListThreadsDataItem>())
    val archived: StateFlow<ListState<ListThreadsDataItem>> = _archived.asStateFlow()

    fun refresh() = workspace.refreshThreads()

    fun markRead(threadId: String) =
        optimistic(threadId, { it.copy(unreadCount = 0) }) { api.markThreadRead(threadId, MarkThreadReadRequest()) }

    fun setPinned(threadId: String, pinned: Boolean) =
        optimistic(threadId, { it.copy(isPinnedByUser = pinned) }) { api.updateThreadState(threadId, UpdateThreadStateRequest(isPinned = pinned)) }

    fun setMuted(threadId: String, muted: Boolean) =
        optimistic(threadId, { it.copy(isMuted = muted) }) { api.updateThreadState(threadId, UpdateThreadStateRequest(isMuted = muted)) }

    fun archive(threadId: String) {
        val row = workspace.threads.value.items?.firstOrNull { it.id == threadId } ?: return
        workspace.removeThread(threadId)
        scope.launch {
            try {
                api.updateThreadState(threadId, UpdateThreadStateRequest(isArchived = true))
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                workspace.restoreThread(threadId, row)
                _notices.tryEmit(ChatsNotice.ActionFailed)
            }
        }
    }

    fun loadArchived() {
        _archived.update { it.copy(loading = true, failed = false) }
        scope.launch {
            try {
                val items = LinkedHashMap<String, ListThreadsDataItem>()
                var cursor: String? = null
                for (page in 0 until ARCHIVED_PAGES_MAX) {
                    val answer = api.listThreads(limit = ARCHIVED_PAGE, cursor = cursor, archived = true)
                    answer.data.forEach { items[it.id] = it }
                    cursor = answer.meta?.cursor
                    if (answer.meta?.hasMore != true || cursor == null) break
                }
                _archived.value = ListState(items.values.toList(), loading = false)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _archived.update { it.copy(loading = false, failed = true) }
            }
        }
    }

    fun unarchive(threadId: String) {
        val before = _archived.value
        _archived.update { s -> s.copy(items = s.items?.filterNot { it.id == threadId }) }
        scope.launch {
            try {
                api.updateThreadState(threadId, UpdateThreadStateRequest(isArchived = false))
                workspace.refreshThreads()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _archived.value = before
                _notices.tryEmit(ChatsNotice.ActionFailed)
            }
        }
    }

    private fun optimistic(threadId: String, change: (ListThreadsDataItem) -> ListThreadsDataItem, call: suspend () -> Unit) {
        val before = workspace.patchThread(threadId, change) ?: return
        scope.launch {
            try {
                call()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                workspace.restoreThread(threadId, before)
                _notices.tryEmit(ChatsNotice.ActionFailed)
            }
        }
    }

    // ---- new message / new channel ----------------------------------------------------------

    /** People and agents matching [query] (the "To" field and the "@" picker), never the user. */
    suspend fun searchPeople(query: String): List<MentionCandidate> =
        api.searchMentions(query, limit = SEARCH_LIMIT).data
            .filter { (it.type == "user" || it.type == "agent") && it.id != me }
            .map { MentionCandidate(it.id, it.label, it.type, it.secondaryLabel) }

    /**
     * The conversation with [to]: an agent alone opens (or creates) its DM; people open
     * their existing DM when there is one with exactly them, else a new one; a [title]
     * makes a channel. Returns the thread id, or null when the server refused.
     */
    suspend fun open(to: List<MentionCandidate>, title: String? = null): String? {
        val threads = workspace.threads.value.items.orEmpty()
        val channelName = title?.trim()?.takeIf { it.isNotEmpty() }
        try {
            if (channelName == null) {
                val agent = to.singleOrNull()?.takeIf { it.kind == "agent" }
                if (agent != null) {
                    ChatLogic.agentDm(threads, agent.id, me)?.let { return it.id }
                    return api.createAgentDm(CreateAgentDmRequest(agentId = agent.id)).id.also { workspace.refreshThreads() }
                }
                val people = to.filter { it.kind != "agent" }.map { it.id }
                ChatLogic.findExistingPeopleDm(threads, me, people)?.let { return it.id }
            }
            val created = api.createThread(
                CreateThreadRequest(
                    participantIds = to.map { it.id },
                    title = channelName,
                    discoverable = if (channelName != null) false else null,
                ),
            )
            workspace.refreshThreads()
            return ((created.data as? JsonObject)?.get("id") as? JsonPrimitive)?.contentOrNull
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            return null
        }
    }

    companion object {
        const val ARCHIVED_PAGE = 100
        const val ARCHIVED_PAGES_MAX = 25
        const val SEARCH_LIMIT = 20
    }
}
