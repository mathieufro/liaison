// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.app

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.GetOwnProfileData
import sh.liaison.core.contract.ListAttentionItemsDataItemsItem
import sh.liaison.core.contract.ListThreadMessagesDataItem
import sh.liaison.core.contract.ListThreadsDataItem
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.routing.Destination
import sh.liaison.core.server.ServerConnection
import sh.liaison.core.server.SessionScope
import kotlinx.coroutines.CoroutineDispatcher

/** The signed-in user as the You tab shows them. */
@Serializable
data class ProfileSummary(
    val userId: String,
    val orgId: String,
    val name: String,
    val email: String,
    val avatarUrl: String? = null,
    val totpEnabled: Boolean = false,
)

/** One Home row: an attention item. Urgency is the sort order only (calm UI). */
data class AttentionRow(
    val id: String,
    val title: String,
    val app: String,
    val occurredAt: String,
    val destination: Destination,
)

data class ThreadRow(
    val id: String,
    /** null: the screen shows the untitled fallback. */
    val title: String?,
    val preview: String?,
    val unreadCount: Long,
    val updatedAt: String,
)

data class MessageRow(val id: String, val author: String?, val text: String, val createdAt: String)

/** A list a screen shows: what is known (cached or fetched) and whether the last fetch failed. */
data class ListState<T>(
    val items: List<T>? = null,
    val loading: Boolean = true,
    val failed: Boolean = false,
)

/**
 * The signed-in user's workspace on one server: profile, Home's attention rows and the
 * thread list, each read from the cache first (S17) and then from the server; a cache
 * write (a fetch, a realtime event) re-reads the lists.
 */
class WorkspaceModel(
    val connection: ServerConnection,
    private val scope: CoroutineScope,
    private val store: SecureStore,
    private val cacheDispatcher: CoroutineDispatcher,
    /** The fetch could not reach the server (offline or 5xx): the app shows the offline line. */
    private val onUnreachable: (Boolean) -> Unit,
    private val onError: (ApiError) -> Unit,
) {
    private val cache = connection.cache
    private val _profile = MutableStateFlow(rememberedProfile())
    private val _home = MutableStateFlow(ListState<AttentionRow>())
    private val _threads = MutableStateFlow(ListState<ThreadRow>())

    val profile: StateFlow<ProfileSummary?> = _profile.asStateFlow()
    val home: StateFlow<ListState<AttentionRow>> = _home.asStateFlow()
    val threads: StateFlow<ListState<ThreadRow>> = _threads.asStateFlow()

    val server get() = connection.origin

    /**
     * Names the user (the server, else the one remembered from the last launch, so an
     * offline cold start still opens the cached workspace) and loads both lists.
     * Returns the bound scope, or null when no user is known yet.
     */
    suspend fun open(): SessionScope? {
        val remembered = _profile.value
        if (remembered != null) {
            connection.bind(SessionScope(server, remembered.orgId, remembered.userId))
            readCache()
        }
        val bound = try {
            val fresh = connection.loadProfile()
            remember(fresh)
            onUnreachable(false)
            connection.sessionScope.value
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            handle(e)
            connection.sessionScope.value
        }
        if (cache != null) {
            scope.launch { cache.revision.drop(1).collect { readCache() } }
        }
        refreshHome()
        refreshThreads()
        return bound
    }

    fun refreshHome() {
        scope.launch {
            _home.update { it.copy(loading = true) }
            try {
                val items = connection.api.listAttentionItems().items
                val bound = connection.sessionScope.value
                if (cache != null && bound != null) withContext(cacheDispatcher) { cache.putAttentionItems(bound, items) }
                _home.value = ListState(attentionRows(items), loading = false)
                onUnreachable(false)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _home.update { it.copy(loading = false, failed = true) }
                handle(e)
            }
        }
    }

    fun refreshThreads() {
        scope.launch {
            _threads.update { it.copy(loading = true) }
            try {
                val threads = connection.api.listThreads(limit = THREAD_PAGE).data
                val bound = connection.sessionScope.value
                if (cache != null && bound != null) withContext(cacheDispatcher) { cache.putThreads(bound, threads) }
                _threads.value = ListState(threadRows(threads), loading = false)
                onUnreachable(false)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _threads.update { it.copy(loading = false, failed = true) }
                handle(e)
            }
        }
    }

    /** One thread's latest messages, cached first; a minimal reader until P3's thread screen. */
    suspend fun messages(threadId: String): ListState<MessageRow> {
        val bound = connection.sessionScope.value
        val cached = if (cache != null && bound != null) withContext(cacheDispatcher) { cache.messages(bound, threadId).value } else emptyList()
        return try {
            val page = connection.api.listThreadMessages(threadId, limit = THREAD_PAGE).data
            if (cache != null && bound != null) withContext(cacheDispatcher) { cache.putMessages(bound, threadId, page, null, false, newest = true) }
            ListState(messageRows(page), loading = false)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            handle(e)
            ListState(messageRows(cached).takeIf { it.isNotEmpty() }, loading = false, failed = true)
        }
    }

    /** Forgets the remembered user of this server (sign-out, session ended). */
    fun forget() {
        store.remove(profileKey(server.origin))
    }

    private suspend fun readCache() {
        val bound = connection.sessionScope.value ?: return
        val c = cache ?: return
        val (attention, threads) = withContext(cacheDispatcher) { c.attentionItems(bound).value to c.threads(bound).value }
        if (attention.isNotEmpty() || _home.value.items == null) _home.update { it.copy(items = attentionRows(attention)) }
        if (threads.isNotEmpty() || _threads.value.items == null) _threads.update { it.copy(items = threadRows(threads)) }
    }

    private fun handle(e: ApiError) {
        when (e) {
            is ApiError.Offline -> onUnreachable(true)
            is ApiError.Http -> if (e.isServerError) onUnreachable(true)
            else -> onError(e)
        }
    }

    private fun remember(profile: GetOwnProfileData) {
        val summary = ProfileSummary(profile.id, profile.orgId, profile.name, profile.email, profile.avatarUrl, profile.totpEnabled)
        _profile.value = summary
        store.set(profileKey(server.origin), json.encodeToString(ProfileSummary.serializer(), summary))
    }

    private fun rememberedProfile(): ProfileSummary? =
        store.get(profileKey(server.origin))?.let { runCatching { json.decodeFromString(ProfileSummary.serializer(), it) }.getOrNull() }

    companion object {
        const val THREAD_PAGE: Int = 50
        private val json = Json { ignoreUnknownKeys = true }

        fun profileKey(origin: String): String = "liaison.native.profile@$origin"

        /** Most urgent first, then the newest: urgency is order, never colour. */
        fun attentionRows(items: List<ListAttentionItemsDataItemsItem>): List<AttentionRow> =
            items.sortedWith(compareByDescending<ListAttentionItemsDataItemsItem> { it.urgency }.thenByDescending { it.occurredAt })
                .map { AttentionRow(it.id, it.summary, it.app, it.occurredAt, destinationOf(it)) }

        fun destinationOf(item: ListAttentionItemsDataItemsItem): Destination {
            if (item.app == "kernel" && item.entity == "approval_request") return Destination.Approval(item.entityId)
            if (item.entity == "thread") return Destination.Thread(item.entityId)
            val threadId = (item.metadata?.get("threadId") as? JsonPrimitive)?.contentOrNull
            return Destination.AttentionEntity(item.app, item.entity, item.entityId, threadId = threadId)
        }

        fun threadRows(threads: List<ListThreadsDataItem>): List<ThreadRow> =
            threads.map { t ->
                ThreadRow(
                    id = t.id,
                    title = t.title?.takeIf { it.isNotBlank() },
                    preview = t.lastMessage?.content?.takeIf { it.isNotBlank() },
                    unreadCount = t.unreadCount,
                    updatedAt = t.lastMessage?.createdAt ?: t.updatedAt,
                )
            }

        fun messageRows(messages: List<ListThreadMessagesDataItem>): List<MessageRow> =
            // A deleted message reads with no content.
            messages.map { MessageRow(it.id, it.authorName, it.content.orEmpty(), it.createdAt) }
    }
}
