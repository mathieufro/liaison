// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.app

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.attention.AttentionSources
import sh.liaison.core.contract.GetOwnProfileData
import sh.liaison.core.contract.ListAttentionItemsDataItemsItem
import sh.liaison.core.contract.ListAttentionItemsDataItemsItemActionDecideApproval
import sh.liaison.core.contract.ListThreadMessagesDataItem
import sh.liaison.core.contract.ListThreadsDataItem
import sh.liaison.core.platform.SecureStore
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.mobile.home.HomeModel
import sh.liaison.mobile.search.RecentSearches
import sh.liaison.mobile.search.SearchModel
import sh.liaison.mobile.sessions.SessionModel
import sh.liaison.mobile.sessions.SessionsModel
import sh.liaison.core.realtime.RealtimeSession
import kotlinx.coroutines.Job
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
    /** The deletion may be confirmed with the account's password (server says so; false when unknown). */
    val passwordConfirmsDeletion: Boolean = false,
)

/** One Home row: an attention item. Urgency is the sort order only (calm UI). */
data class AttentionRow(
    val id: String,
    val title: String,
    val app: String,
    val occurredAt: String,
    val destination: Destination,
    val kind: String = "",
    val entity: String = "",
    val entityId: String = "",
    val urgency: Double = 0.0,
    /** An approval the row decides inline: the hash of the payload the card shows. */
    val decision: AttentionDecision? = null,
    /** Approvals one run (or one batch) staged for this viewer: Home lists them as one row. */
    val runGroup: RunGroup? = null,
)

/** web run-group.ts: the cards of one run, or the same action for the same people on one day. */
data class RunGroup(val key: String, val count: Int, val basis: String, val label: String?, val toolName: String?)

/** What an inline Approve or Deny needs: the approval and the payload hash it was shown with. */
data class AttentionDecision(val approvalId: String, val payloadHash: String?, val stepPayloadHashes: Map<String, String>? = null)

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
    /** The device check before a start, an Allow or a plan approval; none: every one refused. */
    val deviceAuth: DeviceAuthenticator = DeviceAuthenticator.REFUSE,
    /** The phone's call: this workspace's socket feeds it rings and call events. */
    val calls: sh.liaison.mobile.calls.CallsController? = null,
) {
    private val cache = connection.cache
    private val _profile = MutableStateFlow(rememberedProfile())
    private val _home = MutableStateFlow(ListState<AttentionRow>())
    private val _homeErrors = MutableStateFlow<List<String>>(emptyList())
    private val _threads = MutableStateFlow(ListState<ListThreadsDataItem>())
    private val _mentionedThreads = MutableStateFlow<Set<String>>(emptySet())
    private val _realtime = MutableStateFlow<RealtimeSession?>(null)
    private val _presence = MutableStateFlow<Map<String, String>>(emptyMap())
    private var presenceJob: Job? = null
    /** When each attention source was first seen being recomputed (AttentionSources.split). */
    private var attentionUpdatingSince: Map<String, Long> = emptyMap()
    private var attentionRecheck: Job? = null

    val profile: StateFlow<ProfileSummary?> = _profile.asStateFlow()
    val home: StateFlow<ListState<AttentionRow>> = _home.asStateFlow()

    /** The apps whose part of the feed failed on the last fetch (the rest still renders). */
    val homeErrors: StateFlow<List<String>> = _homeErrors.asStateFlow()
    /** The thread list as the server sends it; the Chats model derives its sections. */
    val threads: StateFlow<ListState<ListThreadsDataItem>> = _threads.asStateFlow()

    /** Threads where an attention item says the user was mentioned (the "@" on a row). */
    val mentionedThreads: StateFlow<Set<String>> = _mentionedThreads.asStateFlow()

    /** The live socket while one is open (events, typing, agent streams), else null. */
    val realtime: StateFlow<RealtimeSession?> = _realtime.asStateFlow()

    /** Who is online (`presence_sync` and presence events): user id to status. */
    val presence: StateFlow<Map<String, String>> = _presence.asStateFlow()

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
                val feed = connection.api.listAttentionItems()
                val items = feed.items
                val bound = connection.sessionScope.value
                if (cache != null && bound != null) withContext(cacheDispatcher) { cache.putAttentionItems(bound, items) }
                _home.value = ListState(attentionRows(items), loading = false)
                // A source the server is recomputing (its reader was away) is updating, not failed:
                // read the feed again shortly so its items show; past the grace it fails.
                val split = AttentionSources.split(
                    feed.errors.map { AttentionSources.SourceError(it.app, it.message) },
                    attentionUpdatingSince, System.currentTimeMillis(),
                )
                attentionUpdatingSince = split.since
                _homeErrors.value = split.failed
                attentionRecheck?.cancel()
                attentionRecheck = if (split.updating.isEmpty()) null else scope.launch {
                    delay(AttentionSources.UPDATING_RECHECK_MS)
                    refreshHome()
                }
                _mentionedThreads.value = mentionedThreadIds(items)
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
                val threads = allThreads()
                val bound = connection.sessionScope.value
                if (cache != null && bound != null) withContext(cacheDispatcher) { cache.putThreads(bound, threads) }
                _threads.value = ListState(threads, loading = false)
                onUnreachable(false)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _threads.update { it.copy(loading = false, failed = true) }
                handle(e)
            }
        }
    }

    /**
     * Every page of the thread list (the server pages with a cursor), up to
     * [THREAD_PAGES_MAX] pages: conversations past the first page are in Chats and its search.
     */
    private suspend fun allThreads(): List<ListThreadsDataItem> {
        val all = LinkedHashMap<String, ListThreadsDataItem>()
        var cursor: String? = null
        for (page in 0 until THREAD_PAGES_MAX) {
            val answer = connection.api.listThreads(limit = THREAD_PAGE, cursor = cursor)
            answer.data.forEach { all[it.id] = it }
            cursor = answer.meta?.cursor
            if (answer.meta?.hasMore != true || cursor == null) break
        }
        return all.values.toList()
    }

    /**
     * Changes one thread row in place (an optimistic pin, mute or read); returns the row
     * before. The cache gets the same row, so a cache read never brings the old one back.
     */
    fun patchThread(threadId: String, change: (ListThreadsDataItem) -> ListThreadsDataItem): ListThreadsDataItem? {
        var before: ListThreadsDataItem? = null
        var after: ListThreadsDataItem? = null
        _threads.update { state ->
            val items = state.items ?: return@update state
            state.copy(items = items.map { if (it.id == threadId) change(it).also { c -> before = it; after = c } else it })
        }
        after?.let { row -> writeCache { c, bound -> c.putThread(bound, row) } }
        return before
    }

    /** Puts a row back as it was (a failed action), or drops [threadId] when [row] is null. */
    fun restoreThread(threadId: String, row: ListThreadsDataItem?) {
        _threads.update { state ->
            val items = state.items ?: return@update state
            val rest = items.filterNot { it.id == threadId }
            state.copy(items = if (row == null) rest else if (items.any { it.id == threadId }) items.map { if (it.id == threadId) row else it } else listOf(row) + rest)
        }
        writeCache { c, bound -> if (row == null) c.removeThread(bound, threadId) else c.putThread(bound, row) }
    }

    /** Drops a row from the list (archived, left), in the cache too. */
    fun removeThread(threadId: String) {
        _threads.update { state -> state.copy(items = state.items?.filterNot { it.id == threadId }) }
        writeCache { c, bound -> c.removeThread(bound, threadId) }
    }

    /** Writes through to the cache, in order (one writer: the cache dispatcher, serialized). */
    private fun writeCache(write: (sh.liaison.core.cache.LiaisonCache, SessionScope) -> Unit) {
        val c = cache ?: return
        val bound = connection.sessionScope.value ?: return
        cacheWrites.trySend { write(c, bound) }
    }

    private val cacheWrites = kotlinx.coroutines.channels.Channel<() -> Unit>(kotlinx.coroutines.channels.Channel.UNLIMITED).also { ch ->
        if (connection.cache != null) scope.launch { for (w in ch) withContext(cacheDispatcher) { w() } }
    }

    private var reloadJob: Job? = null

    /** A message, thread or membership changed: the list is fetched again, once per burst. */
    private fun scheduleThreadsReload() {
        reloadJob?.cancel()
        reloadJob = scope.launch {
            kotlinx.coroutines.delay(THREADS_RELOAD_DEBOUNCE_MS)
            refreshThreads()
        }
    }

    /**
     * The app opened (or closed, null) the socket of this workspace: screens read its
     * events from [realtime]; presence and other devices' reads are followed here.
     */
    fun attachRealtime(session: RealtimeSession?) {
        _realtime.value = session
        presenceJob?.cancel()
        presenceJob = session?.let { s ->
            scope.launch {
                // Each (re)open of the socket carries no mailbox assertion until one is sent.
                launch { s.client.opened.collect { synchronized(this@WorkspaceModel) { mailboxRuntime }?.onSocketOpened() } }
                s.events.collect(::onRealtime)
            }
        }
    }

    internal fun onRealtime(event: RealtimeEvent) {
        synchronized(this) { mailboxRuntime }?.onRealtimeEvent(event)
        fanOutP3(event)
        callsHere.onRealtime(event)
        when (event) {
            is RealtimeEvent.PresenceSync -> _presence.value = event.users
            is RealtimeEvent.ResyncRequired -> {
                refreshThreads()
                refreshHome()
            }
            is RealtimeEvent.Event -> {
                val p = event.payload
                if (p.app != "kernel") return
                val data = p.data as? kotlinx.serialization.json.JsonObject
                fun str(key: String) = (data?.get(key) as? JsonPrimitive)?.contentOrNull
                when (p.entity) {
                    "presence" -> {
                        val user = str("userId") ?: return
                        val status = str("status")
                        _presence.update { if (status == null) it - user else it + (user to status) }
                    }
                    // Another device read a conversation: its count follows at once (no refetch).
                    "read_state" -> if (str("kind") == "thread") {
                        val threadId = str("threadId") ?: return
                        val count = str("unreadCount")?.toLongOrNull()?.coerceAtLeast(0) ?: 0
                        patchThread(threadId) { it.copy(unreadCount = count) }
                    }
                    // Previews, order and counts move live, with a device cache or without.
                    "message", "thread", "participant" -> scheduleThreadsReload()
                    else -> Unit
                }
            }
            else -> Unit
        }
    }

    private var mailboxController: sh.liaison.core.mail.MailboxController? = null
    private var mailboxRuntime: sh.liaison.core.mailbox.agent.MailboxAgentRuntime? = null

    /** The process is in the foreground: the only time this phone runs mailbox client jobs. */
    @Volatile
    private var mailboxForeground = false

    /**
     * The signed-in person's private mailbox on this server (T4.3): its keys live in
     * memory only while it is unlocked. [forget] (sign-out, server switch) zeroes them.
     */
    val mailbox: sh.liaison.core.mail.MailboxController
        get() = synchronized(this) {
            mailboxController ?: run {
                val userId = _profile.value?.userId ?: connection.sessionScope.value?.userId.orEmpty()
                val controller = sh.liaison.core.mail.MailboxController(
                    api = connection.api,
                    crypto = sh.liaison.core.mailbox.crypto.JcaMailboxCrypto(),
                    userId = userId,
                    pins = store,
                    nowIso = { java.time.Instant.now().toString() },
                )
                mailboxController = controller
                // The client jobs on this phone (T4.3 follow-up): run while unlocked in the foreground.
                mailboxRuntime = sh.liaison.core.mailbox.agent.MailboxAgentRuntime(
                    api = connection.api,
                    mail = sh.liaison.core.mail.MailClient(connection.api),
                    mailbox = controller,
                    access = sh.liaison.core.mailbox.agent.AgentMailAccess(store, "mailbox.agentMailAccess|${server.origin}|$userId"),
                    sendStatus = { frame -> _realtime.value?.client?.sendMailboxStatus(frame) ?: false },
                    scope = scope,
                    now = { System.currentTimeMillis() },
                ).also {
                    it.start()
                    it.setForeground(mailboxForeground)
                }
                controller
            }
        }

    /** The mailbox's client jobs as this phone runs them (null until the mailbox was first read). */
    val mailboxAgent: sh.liaison.core.mailbox.agent.MailboxAgentRuntime?
        get() = synchronized(this) {
            mailbox
            mailboxRuntime
        }

    /** The app came to (true) or left (false) the foreground: client jobs run or pause. */
    fun setMailboxForeground(foreground: Boolean) {
        mailboxForeground = foreground
        synchronized(this) { mailboxRuntime }?.setForeground(foreground)
    }

    /** Leaving this server (a switch, onboarding): the mailbox locks, its keys zeroed; the pinned key stays. */
    fun lockMailbox() {
        synchronized(this) {
            mailboxRuntime?.stop()
            mailboxRuntime = null
            mailboxController?.session?.lockNow()
            mailboxController = null
        }
    }

    /** Forgets the remembered user of this server (sign-out, session ended). */
    fun forget() {
        synchronized(this) {
            mailboxRuntime?.stop()
            mailboxRuntime = null
            mailboxController?.wipe()
            mailboxController = null
        }
        _profile.value?.let { RecentSearches.clear(store, server, it.userId) }
        store.remove(profileKey(server.origin))
        // A later report to another server, or after the next sign-in, never carries these lines.
        sh.liaison.mobile.bugreport.RecentLogs.clear(server.origin)
    }

    // ---- P3 surfaces: Home's feed, Search, Sessions -----------------------------------------

    /** Home: sections, mark read with undo, decisions, the brief. */
    val homeFeed: HomeModel by lazy { HomeModel(this, scope) }

    /** The Search tab; recent searches are kept per server and user. */
    val search: SearchModel by lazy {
        SearchModel(connection.api, scope, RecentSearches(store, server) { _profile.value?.userId }, onError = ::handle)
    }

    private val _dictation = MutableStateFlow(false)

    /** The server offers dictation (the mic control renders); asked once per workspace. */
    val dictationAvailable: StateFlow<Boolean> = _dictation.asStateFlow()
    private var assistAsked = false

    fun loadAssist() {
        if (assistAsked) return
        assistAsked = true
        scope.launch {
            try {
                _dictation.value = connection.api.getAssistCapabilities().data.dictation
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                assistAsked = false
            }
        }
    }

    /** Calls in this workspace: the capability, the calls running per thread, the socket's rings. */
    val callsHere: sh.liaison.mobile.calls.WorkspaceCalls by lazy {
        sh.liaison.mobile.calls.WorkspaceCalls(connection.api, server.origin, calls, scope, me = { _profile.value?.userId })
    }

    /** The Sessions list (the user's own sessions on their computers). */
    val sessions: SessionsModel by lazy { SessionsModel(connection.api, scope) }

    /** The add-ons this person sees and what their views need (P6 T6.3). */
    val addOns: sh.liaison.mobile.apphost.AddOnsModel by lazy { sh.liaison.mobile.apphost.AddOnsModel(this, scope) }

    /** Contacts and companies (P4): lists from the cache then the server, realtime-reloaded. */
    val contacts: sh.liaison.mobile.contacts.ContactsModel by lazy { sh.liaison.mobile.contacts.ContactsModel(connection, scope, cacheDispatcher) }

    /** The sessions opened lately (at most [OPEN_SESSIONS], the oldest dropped with its transcript). */
    private val openSessions = LinkedHashMap<String, SessionModel>()

    /** One session's screen model; its transcript lives in memory only, for this workspace. */
    fun session(id: String): SessionModel {
        synchronized(openSessions) {
            val kept = openSessions.remove(id)
            val model = kept ?: SessionModel(id, connection.api, scope, auth = deviceAuth, onError = ::handle)
            openSessions[id] = model
            while (openSessions.size > OPEN_SESSIONS) {
                val oldest = openSessions.keys.first()
                openSessions.remove(oldest)?.close()
            }
            return model
        }
    }

    /** A realtime frame: Home and Sessions refetch what it touched (the cache only marks it stale). */
    private fun fanOutP3(event: RealtimeEvent) {
        homeFeed.onRealtime(event)
        sessions.onRealtime(event)
        contacts.onRealtime(event)
        synchronized(openSessions) { openSessions.values.toList() }.forEach { it.onRealtime(event) }
    }

    private suspend fun readCache() {
        val bound = connection.sessionScope.value ?: return
        val c = cache ?: return
        val (attention, threads) = withContext(cacheDispatcher) { c.attentionItems(bound).value to c.threads(bound).value }
        if (attention.isNotEmpty() || _home.value.items == null) _home.update { it.copy(items = attentionRows(attention)) }
        if (threads.isNotEmpty() || _threads.value.items == null) _threads.update { it.copy(items = threads) }
        if (attention.isNotEmpty()) _mentionedThreads.value = mentionedThreadIds(attention)
    }

    internal fun handle(e: ApiError) {
        when (e) {
            is ApiError.Offline -> onUnreachable(true)
            is ApiError.Http -> if (e.isServerError) onUnreachable(true)
            else -> onError(e)
        }
    }

    private fun remember(profile: GetOwnProfileData) {
        val summary = ProfileSummary(
            profile.id, profile.orgId, profile.name, profile.email, profile.avatarUrl, profile.totpEnabled,
            passwordConfirmsDeletion = profile.passwordConfirmsDeletion == true,
        )
        _profile.value = summary
        store.set(profileKey(server.origin), json.encodeToString(ProfileSummary.serializer(), summary))
    }

    private fun rememberedProfile(): ProfileSummary? =
        store.get(profileKey(server.origin))?.let { runCatching { json.decodeFromString(ProfileSummary.serializer(), it) }.getOrNull() }

    companion object {
        const val THREAD_PAGE: Int = 50
        /** At most this many pages (2,500 conversations) are read into the list. */
        const val THREAD_PAGES_MAX: Int = 50
        const val THREADS_RELOAD_DEBOUNCE_MS: Long = 300
        const val OPEN_SESSIONS: Int = 3
        private val json = Json { ignoreUnknownKeys = true }

        fun profileKey(origin: String): String = "liaison.native.profile@$origin"

        /** Most urgent first, then the newest: urgency is order, never colour. */
        fun attentionRows(items: List<ListAttentionItemsDataItemsItem>): List<AttentionRow> =
            items.sortedWith(compareByDescending<ListAttentionItemsDataItemsItem> { it.urgency }.thenByDescending { it.occurredAt })
                .map {
                    AttentionRow(
                        id = it.id,
                        title = it.summary,
                        app = it.app,
                        occurredAt = it.occurredAt,
                        destination = destinationOf(it),
                        kind = it.kind,
                        entity = it.entity,
                        entityId = it.entityId,
                        urgency = it.urgency,
                        decision = decisionOf(it),
                        runGroup = runGroupOf(it),
                    )
                }

        /** `metadata.runGroup` of a pending approval (approvals/attention.ts), else null. */
        fun runGroupOf(item: ListAttentionItemsDataItemsItem): RunGroup? {
            if (item.kind != "approval_pending") return null
            val g = item.metadata?.get("runGroup") as? kotlinx.serialization.json.JsonObject ?: return null
            fun str(k: String) = (g[k] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotEmpty() }
            val key = str("key") ?: return null
            return RunGroup(key, str("count")?.toDoubleOrNull()?.toInt() ?: 0, if (str("basis") == "batch") "batch" else "run", str("label"), str("toolName"))
        }

        /** The inline decision of an approval row: its hash comes from the feed, never guessed. */
        fun decisionOf(item: ListAttentionItemsDataItemsItem): AttentionDecision? =
            when (val action = item.action) {
                is ListAttentionItemsDataItemsItemActionDecideApproval -> AttentionDecision(action.approvalId, action.payloadHash, action.stepPayloadHashes)
                else -> null
            }

        fun destinationOf(item: ListAttentionItemsDataItemsItem): Destination {
            if (item.app == "kernel" && item.entity == "approval_request") return Destination.Approval(item.entityId)
            // An access request is decided where the approvals are (Grant / Deny), never on the web.
            if (item.app == "kernel" && item.entity == "scope_request") return Destination.ApprovalsList
            if (item.entity == "thread") return Destination.Thread(item.entityId)
            val threadId = (item.metadata?.get("threadId") as? JsonPrimitive)?.contentOrNull
            if (item.app == "kernel" || item.app == "contacts") {
                when (item.entity) {
                    "client_action" -> if (item.app == "kernel") return Destination.ClientAction(item.entityId)
                    // A mention in a contact's or company's discussion lands on that discussion.
                    "contact" -> return if (threadId != null) Destination.Thread(threadId) else Destination.Contact(item.entityId)
                    "company" -> return if (threadId != null) Destination.Thread(threadId) else Destination.Company(item.entityId)
                }
            }
            return Destination.AttentionEntity(item.app, item.entity, item.entityId, threadId = threadId)
        }

        /** Threads an attention item names as a mention of the user (web `mentionedThreadIds`). */
        fun mentionedThreadIds(items: List<ListAttentionItemsDataItemsItem>): Set<String> =
            items.filter { it.app == "kernel" && it.entity == "thread" && (it.kind == "mention" || it.alsoKinds?.contains("mention") == true) }
                .map { it.entityId }
                .toSet()
    }
}
