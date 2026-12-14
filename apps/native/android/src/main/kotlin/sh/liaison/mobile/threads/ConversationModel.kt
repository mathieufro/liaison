// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import java.time.Instant
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.AddMessageReactionRequest
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.CreateThreadRequestInitialMessage
import sh.liaison.core.contract.GetThreadDataMember
import sh.liaison.core.contract.GetThreadDataMemberParticipantsItemAgent
import sh.liaison.core.contract.GetThreadDataMemberParticipantsItemUser
import sh.liaison.core.contract.ListThreadMessagesDataItem
import sh.liaison.core.contract.ListThreadMessagesDataItemAttachmentsItem
import sh.liaison.core.contract.ListThreadMessagesDataItemReactionsItem
import sh.liaison.core.contract.ListThreadMessagesDataItemReactionsItemUsersItem
import sh.liaison.core.contract.MarkThreadReadRequest
import sh.liaison.core.contract.PostThreadMessageData
import sh.liaison.core.contract.PostThreadMessageRequest
import sh.liaison.core.contract.PostThreadMessageRequestClientSurface
import sh.liaison.core.contract.PostThreadMessageRequestQuote
import sh.liaison.core.contract.UpdateThreadStateRequest
import sh.liaison.core.realtime.AgentStreamPhase
import sh.liaison.core.realtime.LandedMessage
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.realtime.RealtimeStatus
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.LiaisonHaptics

/** The conversation's head: its name, kind, the user's own settings in it, and who is in it. */
data class ThreadHeader(
    val name: ConversationName,
    val isChannel: Boolean,
    val isMuted: Boolean,
    val isPinned: Boolean,
    val topic: String?,
    val description: String?,
    val userIds: List<String>,
    /** Thread admin: may delete anyone's message (web ThreadView). */
    val isAdmin: Boolean,
    /** The thread's type (`thread`, `agent_chat`, …) and whether it is a hidden anchor thread (calls). */
    val type: String = "thread",
    val hiddenFromList: Boolean = false,
    /** Everyone in the conversation, people and agents (the call surfaces). */
    val people: List<sh.liaison.mobile.calls.CallPerson> = emptyList(),
)

/** A file staged for the next message: uploading (with progress), uploaded, or failed. */
data class PendingAttachment(
    val localId: String,
    val name: String,
    val mimeType: String,
    val sizeBytes: Long,
    val progress: Float = 0f,
    val uploaded: ListThreadMessagesDataItemAttachmentsItem? = null,
    /** Set when the upload failed; null reason: the generic "upload error". */
    val failed: Boolean = false,
    val failureReason: String? = null,
) {
    val uploading: Boolean get() = uploaded == null && !failed
}

data class ConversationState(
    val header: ThreadHeader? = null,
    val messages: List<ChatMessage>? = null,
    /** The replies screen's root message. */
    val root: ChatMessage? = null,
    val loading: Boolean = true,
    val failed: Boolean = false,
    val loadingOlder: Boolean = false,
    val hasOlder: Boolean = false,
    /** Where the unread marker sits (the first message unread when the conversation opened). */
    val firstUnreadId: String? = null,
    val unreadAtOpen: Int = 0,
    /** Who is typing (names), newest last. */
    val typing: List<String> = emptyList(),
    val attachments: List<PendingAttachment> = emptyList(),
    /** Text waiting for the uploads to finish before it goes. */
    val queuedText: String? = null,
    val quote: ChatMessage? = null,
    val editingId: String? = null,
    /** The agent working in this conversation now, by its raw name, else null. */
    val agentWorking: String? = null,
    /** The conversation's agents by id (raw names), for the live turn blocks. */
    val agentNames: Map<String, String> = emptyMap(),
    val reconnecting: Boolean = false,
    val onlineCount: Int = 0,
    /** Removed files still being deleted from the upload session: a send waits for them. */
    val discarding: Int = 0,
)

/** Something the screen says once (a calm toast) or does (put the text back). */
sealed interface ConversationNotice {
    /** The send failed ([offline]: the server could not be reached): the text goes back into the composer. */
    data class SendFailed(val text: String, val offline: Boolean = false) : ConversationNotice

    /** Offline: nothing is queued silently; the text stays in the composer. */
    data object OfflineRefused : ConversationNotice

    /** Edit, delete, reaction, mute, pin, archive or leave did not go through (rolled back). */
    data object ActionFailed : ConversationNotice

    /** The user left or archived the conversation: the screen goes back to Chats. */
    data object Closed : ConversationNotice
}

/**
 * One conversation (web ThreadView + message-store), or the replies under one message
 * when [replyRootId] is set (web ReplyThreadPanel): the messages read from the server and
 * kept live from the socket, optimistic sends that never show twice, edit, delete,
 * reactions, read marks, typing both ways, and the files staged for the next message.
 */
class ConversationModel(
    private val workspace: WorkspaceModel,
    val threadId: String,
    val replyRootId: String? = null,
    private val files: ThreadFiles,
    private val isOffline: () -> Boolean,
    scopeOverride: CoroutineScope? = null,
    private val clock: () -> Long = System::currentTimeMillis,
) : ViewModel() {
    private val scope: CoroutineScope = scopeOverride ?: viewModelScope
    private val api get() = workspace.connection.api
    private val me: String get() = workspace.connection.sessionScope.value?.userId ?: workspace.profile.value?.userId.orEmpty()

    private val _state = MutableStateFlow(ConversationState())
    val state: StateFlow<ConversationState> = _state.asStateFlow()
    private val _notices = MutableSharedFlow<ConversationNotice>(extraBufferCapacity = 8)
    val notices: SharedFlow<ConversationNotice> = _notices.asSharedFlow()

    private var olderCursor: String? = null
    private val typingUntil = LinkedHashMap<String, Pair<String, Long>>()
    private var lastTypingSent = 0L
    /** The upload session of the next message (created once, shared by its files). */
    private var session: Deferred<String>? = null
    /** That session's id once the server made it. */
    private var sessionIdNow: String? = null
    /** Each staged file's current upload: a removed or re-staged file's old upload is stale. */
    private val attempts = mutableMapOf<String, Any>()
    /** A send whose answer was lost: resending the same message reuses its correlation id. */
    private var lostSend: LostSend? = null
    /** Messages the server deleted (an event): a failed local action never brings them back. */
    private val serverDeleted = mutableSetOf<String>()
    private var visible = false
    private var readJob: Job? = null
    private var started = false

    /** Reads the conversation and starts following it; idempotent. */
    fun start() {
        if (started) return
        started = true
        scope.launch { load() }
        scope.launch {
            workspace.realtime.collectLatest { session ->
                if (session == null) {
                    _state.update { it.copy(reconnecting = false) }
                    return@collectLatest
                }
                launch { session.status.collect { s -> _state.update { it.copy(reconnecting = s == RealtimeStatus.RECONNECTING) } } }
                launch {
                    session.agentStreams.streams.collect {
                        val live = session.agentStreams.liveStreams(threadId).firstOrNull { l -> l.stream.state == AgentStreamPhase.STREAMING }
                        val name = live?.agentId?.let { id -> agentName(id) }
                        _state.update { it.copy(agentWorking = if (live != null) name ?: "" else null) }
                    }
                }
                // Open for the session's resync: on every reconnect or `sync` it reloads the
                // messages (their replies end turns that finished meanwhile), then reseeds the turns.
                val open = session.openThread(threadId) {
                    load()
                    _state.value.messages?.filter { it.state == SendState.SENT }?.map { landed(it.item) }
                }
                try {
                    session.events.collect(::onEvent)
                } finally {
                    open.close()
                }
            }
        }
        scope.launch {
            workspace.presence.collect { online -> recountOnline(online) }
        }
    }

    /** The screen is on (true) or gone (false): new messages read while it shows. */
    fun setVisible(on: Boolean) {
        visible = on
        if (on) markRead()
    }

    fun retry() {
        _state.update { it.copy(loading = true, failed = false) }
        scope.launch { load() }
    }

    private suspend fun load() {
        try {
            if (replyRootId == null) {
                loadHeader()
                val page = api.listThreadMessages(threadId, limit = PAGE)
                olderCursor = page.meta?.cursor
                landedPage(page.data)
                val unread = workspace.threads.value.items?.firstOrNull { it.id == threadId }?.unreadCount?.toInt() ?: 0
                val msgs = page.data.map { ChatMessage(it) }
                val firstUnread = if (unread > 0) msgs.sortedWith(ChatLogic.MESSAGE_ORDER).takeLast(unread).firstOrNull { !ChatLogic.isOwn(it.item, me) }?.item?.id else null
                _state.update { s ->
                    s.copy(
                        messages = merge(s.messages.orEmpty().filter { it.state != SendState.SENT }, msgs),
                        loading = false,
                        failed = false,
                        hasOlder = page.meta?.hasMore == true,
                        firstUnreadId = s.firstUnreadId ?: firstUnread,
                        unreadAtOpen = if (s.firstUnreadId != null) s.unreadAtOpen else unread,
                    )
                }
            } else {
                val page = api.listMessageReplies(threadId, replyRootId, limit = PAGE)
                olderCursor = page.meta?.cursor
                landedPage(page.data.replies)
                _state.update { s ->
                    s.copy(
                        root = ChatMessage(page.data.root),
                        messages = merge(s.messages.orEmpty().filter { it.state != SendState.SENT }, page.data.replies.map { ChatMessage(it) }),
                        loading = false,
                        failed = false,
                        hasOlder = page.meta?.hasMore == true,
                    )
                }
                if (_state.value.header == null) runCatching { loadHeader() }
            }
            if (visible) markRead()
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            _state.update { it.copy(loading = false, failed = it.messages == null) }
        }
    }

    private suspend fun loadHeader() {
        val t = api.getThread(threadId) as? GetThreadDataMember ?: return
        val userIds = t.participants.filterIsInstance<GetThreadDataMemberParticipantsItemUser>().map { it.id }
        val mine = t.participants.filterIsInstance<GetThreadDataMemberParticipantsItemUser>().firstOrNull { it.id == me }
        val listItem = workspace.threads.value.items?.firstOrNull { it.id == threadId }
        val name = when {
            listItem != null -> ChatLogic.name(listItem, me)
            t.type != "agent_chat" && !t.title.isNullOrBlank() -> ConversationName.Title(t.title!!)
            else -> {
                val others = t.participants.filter { p -> participantId(p) != me }
                val agent = others.singleOrNull() as? GetThreadDataMemberParticipantsItemAgent
                if (agent?.name != null) ConversationName.Agent(agent.name!!) else if (others.isEmpty()) ConversationName.JustYou
                else ConversationName.People(others.map { p -> participantName(p).split(' ').first() })
            }
        }
        _state.update {
            it.copy(
                header = ThreadHeader(
                    name = name,
                    isChannel = t.type != "agent_chat" && !t.title.isNullOrBlank(),
                    isMuted = t.isMuted,
                    isPinned = t.isPinned || t.isPinnedByUser,
                    topic = t.topic?.takeIf { s -> s.isNotBlank() },
                    description = t.description?.takeIf { s -> s.isNotBlank() },
                    userIds = userIds,
                    isAdmin = mine?.role == "owner" || mine?.role == "admin",
                    type = t.type,
                    hiddenFromList = t.hiddenFromList,
                    people = t.participants.map { p ->
                        when (p) {
                            is GetThreadDataMemberParticipantsItemUser -> sh.liaison.mobile.calls.CallPerson(p.id, p.name.orEmpty(), p.avatarUrl)
                            else -> sh.liaison.mobile.calls.CallPerson(participantId(p), participantName(p), agent = true)
                        }
                    },
                ),
            )
        }
        recountOnline(workspace.presence.value)
        agentNames = t.participants.filterIsInstance<GetThreadDataMemberParticipantsItemAgent>().associate { it.agentId to (it.name ?: "") }
        _state.update { it.copy(agentNames = agentNames) }
    }

    private var agentNames: Map<String, String> = emptyMap()

    private fun agentName(agentId: String): String? = agentNames[agentId]?.takeIf { it.isNotEmpty() }

    private fun recountOnline(presence: Map<String, String>) {
        val ids = _state.value.header?.userIds ?: return
        val count = ids.count { it != me && presence[it].let { s -> s != null && s != "offline" } }
        _state.update { it.copy(onlineCount = count) }
    }

    fun loadOlder() {
        val s = _state.value
        if (s.loadingOlder || !s.hasOlder || olderCursor == null) return
        _state.update { it.copy(loadingOlder = true) }
        scope.launch {
            try {
                val (older, meta) = if (replyRootId == null) {
                    val page = api.listThreadMessages(threadId, limit = PAGE, before = olderCursor)
                    page.data to page.meta
                } else {
                    val page = api.listMessageReplies(threadId, replyRootId, limit = PAGE, before = olderCursor)
                    page.data.replies to page.meta
                }
                olderCursor = meta?.cursor
                landedPage(older)
                _state.update { it.copy(messages = merge(it.messages.orEmpty(), older.map { m -> ChatMessage(m) }), loadingOlder = false, hasOlder = meta?.hasMore == true) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(loadingOlder = false) }
            }
        }
    }

    /** A page loaded: its agent replies end the live blocks of their turns (no finished turn stays live). */
    private fun landedPage(items: List<ListThreadMessagesDataItem>) {
        workspace.realtime.value?.onMessagesLoaded(threadId, items.map { landed(it) })
    }

    // ---- read marks ---------------------------------------------------------------------------

    /** Marks the conversation (or the replies) read on the server; the list's count follows. */
    fun markRead() {
        readJob?.cancel()
        readJob = scope.launch {
            delay(READ_DEBOUNCE_MS)
            val newest = _state.value.messages?.filter { it.state == SendState.SENT }?.maxWithOrNull(ChatLogic.MESSAGE_ORDER)?.item?.id
            try {
                if (replyRootId == null) {
                    api.markThreadRead(threadId, MarkThreadReadRequest(lastReadMessageId = newest))
                    workspace.patchThread(threadId) { it.copy(unreadCount = 0) }
                } else {
                    api.markRepliesRead(threadId, replyRootId)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // The next open or message marks it again.
            }
        }
    }

    // ---- realtime -----------------------------------------------------------------------------

    internal fun onEvent(event: RealtimeEvent) {
        when (event) {
            // A `sync` reloads through the session's resync of this open thread (start()).
            is RealtimeEvent.ResyncRequired -> if (workspace.realtime.value == null) scope.launch { load() }
            is RealtimeEvent.VisibilityInvalidate -> if (threadId in event.threadIds) scope.launch { load() }
            is RealtimeEvent.Event -> {
                val p = event.payload
                if (p.app != "kernel") return
                val data = p.data as? JsonObject ?: return
                if (data.str("threadId") != null && data.str("threadId") != threadId) return
                when (p.entity) {
                    "message" -> onMessageEvent(p.action, data, p.entityId)
                    "reaction" -> onReaction(p.action, data)
                    "typing" -> onTyping(p.action, data)
                    "thread" -> if (data.str("id") == threadId || p.entityId == threadId) scope.launch { runCatching { loadHeader() } }
                    "participant" -> if (p.action == "remove" && data.str("userId") == me) _notices.tryEmit(ConversationNotice.Closed)
                    else -> Unit
                }
            }
            else -> Unit
        }
    }

    private fun onMessageEvent(action: String, data: JsonObject, entityId: String?) {
        val id = data.str("id") ?: entityId ?: return
        when (action) {
            "create" -> {
                val frame = decodeFrame(data) ?: run {
                    scope.launch { load() }
                    return
                }
                if (frame.threadId != threadId) return
                if (replyRootId == null) {
                    val reply = frame.replyRootId != null && frame.replyRootId != frame.id && !frame.alsoInChannel
                    if (reply) {
                        updateMessage(frame.replyRootId!!) { root -> root.copy(replyCount = root.replyCount + 1, lastReplyAt = frame.createdAt) }
                        return
                    }
                } else if (frame.replyRootId != replyRootId) {
                    return
                }
                val correlationId = data.str("correlationId")
                // The same row can arrive twice: an agent reply's outbox copy (written before the
                // turn's metadata) races its low-latency copy (with the timeline and tool cards).
                // Whichever lands second must not drop what the first carried.
                val m = _state.value.messages?.firstOrNull { it.item.id == frame.id }
                    ?.let { held -> frame.copy(metadata = mergeMetadata(held.item.metadata, frame.metadata)) } ?: frame
                _state.update { s ->
                    val pending = correlationId?.let { c -> s.messages.orEmpty().firstOrNull { it.localKey == c && it.item.id != m.id } }
                    if (pending != null) {
                        // The echo of our own send: it takes the optimistic row's place, same key.
                        val rest = s.messages.orEmpty().filterNot { it === pending }
                        s.copy(messages = merge(rest, listOf(ChatMessage(m, SendState.SENT, pending.localKey))))
                    } else {
                        s.copy(messages = merge(s.messages.orEmpty(), listOf(ChatMessage(m))))
                    }
                }
                // Their message ends their typing line.
                typingUntil.remove(m.authorId)
                publishTyping()
                if (visible && !ChatLogic.isOwn(m, me)) markRead()
            }
            "update" -> updateMessage(id) { cached -> patch(cached, data) ?: cached }
            "delete" -> {
                serverDeleted += id
                updateMessage(id) { it.asDeleted(data.str("deletedAt") ?: now()) }
            }
        }
    }

    private fun onReaction(action: String, data: JsonObject) {
        val messageId = data.str("messageId") ?: return
        val emoji = data.str("emoji") ?: return
        val userId = data.str("userId") ?: return
        val mine = userId == me
        updateMessage(messageId) { m ->
            when (action) {
                "add" -> m.withReaction(emoji, userId, data.str("userName"), mine)
                "remove" -> m.withoutReaction(emoji, userId, mine)
                else -> m
            }
        }
    }

    private fun onTyping(action: String, data: JsonObject) {
        val userId = data.str("userId") ?: return
        val isAgent = data.str("authorType") == "agent"
        if (!isAgent && userId == me) return
        if (data.str("replyRootId") != replyRootId && replyRootId != null) return
        if (action == "stop") {
            typingUntil.remove(userId)
        } else {
            val name = data.str("userName")?.takeIf { it.isNotBlank() } ?: return
            typingUntil[userId] = name to clock() + TYPING_TTL_MS
            scope.launch {
                delay(TYPING_TTL_MS)
                publishTyping()
            }
        }
        publishTyping()
    }

    private fun publishTyping() {
        val now = clock()
        typingUntil.entries.removeAll { it.value.second <= now }
        _state.update { it.copy(typing = typingUntil.values.map { v -> v.first }) }
    }

    /** The user typed: teammates see "is typing" (one frame per [TYPING_SEND_MS]). */
    fun onTypingInput() {
        val now = clock()
        if (now - lastTypingSent < TYPING_SEND_MS) return
        lastTypingSent = now
        workspace.realtime.value?.client?.sendTyping(threadId)
    }

    // ---- send ---------------------------------------------------------------------------------

    /**
     * Sends [text] with the staged files. Returns true when the composer may clear: the
     * message went out (optimistically) or waits for its uploads. Offline it is refused
     * (never queued silently) and the text stays; a failed send puts the text back
     * ([ConversationNotice.SendFailed]).
     */
    fun send(text: String): Boolean {
        val content = text.trim()
        val s = _state.value
        if (s.queuedText != null) {
            // Pressed again while queued: cancel, the text goes back.
            _state.update { it.copy(queuedText = null) }
            _notices.tryEmit(ConversationNotice.SendFailed(s.queuedText))
            return false
        }
        val files = s.attachments
        if (content.isEmpty() && files.isEmpty()) return false
        if (isOffline()) {
            _notices.tryEmit(ConversationNotice.OfflineRefused)
            return false
        }
        if (files.any { it.failed }) return false
        if (files.any { it.uploading } || s.discarding > 0) {
            _state.update { it.copy(queuedText = content) }
            return true
        }
        post(content, files)
        return true
    }

    private fun post(content: String, files: List<PendingAttachment>) {
        val quote = _state.value.quote
        val sessionId = if (files.isNotEmpty()) sessionIdNow else null
        // The same message again after a lost answer keeps its correlation id: the server applies it once.
        val again = lostSend?.takeIf { it.content == content && it.sessionId == sessionId && it.quoteId == quote?.item?.id }
        lostSend = null
        val localKey = again?.correlationId ?: "local-${UUID.randomUUID()}"
        val optimistic = ChatMessage(
            item = ListThreadMessagesDataItem(
                alsoInChannel = false,
                attachments = files.mapNotNull { it.uploaded },
                authorId = me,
                authorName = workspace.profile.value?.name,
                authorType = "user",
                content = content,
                createdAt = now(),
                id = localKey,
                reactions = emptyList(),
                replyAuthors = emptyList(),
                replyCount = 0,
                replyRootId = replyRootId,
                threadId = threadId,
            ),
            state = SendState.SENDING,
            localKey = localKey,
        )
        _state.update { it.copy(messages = merge(it.messages.orEmpty(), listOf(optimistic)), attachments = emptyList(), quote = null, queuedText = null) }
        // The next message gets its own session; the sent files' bytes are let go once it lands.
        session = null
        sessionIdNow = null
        val sentBytes = files.associate { it.localId to picked.remove(it.localId) }
        files.forEach { attempts.remove(it.localId) }
        scope.launch {
            try {
                val sent = retryLostSend {
                    api.postThreadMessage(
                        threadId,
                        PostThreadMessageRequest(
                            content = content.takeIf { it.isNotEmpty() },
                            attachmentSessionId = sessionId,
                            clientSurface = PostThreadMessageRequestClientSurface.MOBILE,
                            replyRootId = replyRootId,
                            quote = quote?.let { q -> PostThreadMessageRequestQuote(excerpt = Mentions.plain(q.item.content.orEmpty()).take(QUOTE_MAX), messageId = q.item.id) },
                            correlationId = localKey,
                        ),
                    )
                }
                val server = sent.toItem()
                _state.update { st ->
                    val rest = st.messages.orEmpty().filterNot { it.localKey == localKey || it.item.id == server.id }
                    // The row keeps its local key: the list does not jump when the id changes.
                    st.copy(messages = merge(rest, listOf(ChatMessage(server, SendState.SENT, localKey))))
                }
                workspace.patchThread(threadId) { it.copy(updatedAt = server.createdAt) }
                LiaisonHaptics.play(LiaisonHaptics.Kind.SENT)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                LiaisonHaptics.play(LiaisonHaptics.Kind.ERROR)
                _state.update { st -> st.copy(messages = st.messages.orEmpty().filterNot { it.localKey == localKey }, attachments = files + st.attachments, quote = quote) }
                if (sessionId != null) {
                    session = CompletableDeferred(sessionId)
                    sessionIdNow = sessionId
                }
                sentBytes.forEach { (id, bytes) -> if (bytes != null) picked[id] = bytes }
                // Whether it was stored is unknown when the answer was lost: a resend must dedupe.
                if (e is ApiError.Offline || (e is ApiError.Http && e.code == IN_FLIGHT_CODE)) {
                    lostSend = LostSend(content, sessionId, quote?.item?.id, localKey)
                }
                _notices.tryEmit(ConversationNotice.SendFailed(content, offline = e is ApiError.Offline))
            }
        }
    }

    /**
     * One more try for a send whose answer the network lost, with the same body (the
     * server deduplicates on its correlation id), and patient retries while the server
     * says the first try is still committing (web send-retry.ts).
     */
    private suspend fun <T> retryLostSend(send: suspend () -> T): T {
        var lostRetried = false
        var inFlight = 0
        while (true) {
            try {
                return send()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError.Offline) {
                if (lostRetried) throw e
                lostRetried = true
                delay(LOST_SEND_RETRY_MS)
            } catch (e: ApiError.Http) {
                if (e.status != 409 || e.code != IN_FLIGHT_CODE || inFlight >= MAX_IN_FLIGHT_RETRIES) throw e
                inFlight++
                delay(IN_FLIGHT_RETRY_MS)
            }
        }
    }

    fun setQuote(message: ChatMessage?) = _state.update { it.copy(quote = message) }

    // ---- edit, delete, reactions ----------------------------------------------------------------

    fun canEdit(m: ChatMessage): Boolean = m.state == SendState.SENT && !ChatLogic.isDeleted(m.item) && m.item.authorType == "user" && m.item.authorId == me

    fun canDelete(m: ChatMessage): Boolean =
        m.state == SendState.SENT && !ChatLogic.isDeleted(m.item) && ((m.item.authorType == "user" && m.item.authorId == me) || _state.value.header?.isAdmin == true)

    fun startEdit(id: String?) = _state.update { it.copy(editingId = id) }

    fun saveEdit(id: String, text: String) {
        val content = text.trim()
        val before = find(id) ?: return
        if (content.isEmpty() || content == before.item.content) {
            startEdit(null)
            return
        }
        updateMessage(id) { it.copy(content = content, editedAt = now()) }
        startEdit(null)
        scope.launch {
            try {
                val saved = api.editThreadMessage(threadId, id, CreateThreadRequestInitialMessage(content)).data
                updateMessage(id) { it.copy(content = saved.content, editedAt = saved.editedAt ?: it.editedAt) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // Only the text goes back: reactions or a delete that arrived meanwhile stay.
                updateMessage(id) { now -> if (ChatLogic.isDeleted(now)) now else now.copy(content = before.item.content, editedAt = before.item.editedAt, mentions = before.item.mentions) }
                _notices.tryEmit(ConversationNotice.ActionFailed)
            }
        }
    }

    /** Deletes after the screen's confirm; the row becomes "[message deleted]". */
    fun delete(id: String) {
        val before = find(id) ?: return
        updateMessage(id) { it.asDeleted(now()) }
        scope.launch {
            try {
                api.deleteThreadMessage(threadId, id)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // Never un-delete what the server deleted meanwhile (an admin's delete event).
                if (id !in serverDeleted) {
                    updateMessage(id) { now ->
                        now.copy(
                            deletedAt = before.item.deletedAt,
                            content = before.item.content,
                            attachments = before.item.attachments,
                            mentions = before.item.mentions,
                            metadata = before.item.metadata,
                            reactions = before.item.reactions,
                        )
                    }
                }
                _notices.tryEmit(ConversationNotice.ActionFailed)
            }
        }
    }

    /** Adds the user's [emoji], or removes it when they already reacted with it. */
    fun toggleReaction(id: String, emoji: String) {
        val before = find(id) ?: return
        val reacted = before.item.reactions.any { it.emoji == emoji && it.reacted }
        val name = workspace.profile.value?.name
        updateMessage(id) { if (reacted) it.withoutReaction(emoji, me, true) else it.withReaction(emoji, me, name, true) }
        scope.launch {
            try {
                if (reacted) api.removeMessageReaction(threadId, id, emoji) else api.addMessageReaction(threadId, id, AddMessageReactionRequest(emoji))
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // Undo this one toggle only; a deleted message stays deleted.
                updateMessage(id) { now ->
                    when {
                        ChatLogic.isDeleted(now) -> now
                        reacted -> now.withReaction(emoji, me, name, true)
                        else -> now.withoutReaction(emoji, me, true)
                    }
                }
                _notices.tryEmit(ConversationNotice.ActionFailed)
            }
        }
    }

    // ---- the conversation's own settings ------------------------------------------------------

    fun setMuted(muted: Boolean) = threadState(UpdateThreadStateRequest(isMuted = muted)) { h -> h.copy(isMuted = muted) }

    fun setPinned(pinned: Boolean) = threadState(UpdateThreadStateRequest(isPinned = pinned)) { h -> h.copy(isPinned = pinned) }

    fun archive() {
        scope.launch {
            try {
                api.updateThreadState(threadId, UpdateThreadStateRequest(isArchived = true))
                workspace.removeThread(threadId)
                _notices.tryEmit(ConversationNotice.Closed)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _notices.tryEmit(ConversationNotice.ActionFailed)
            }
        }
    }

    /** Leaves the conversation (after the screen's confirm). */
    fun leave() {
        scope.launch {
            try {
                api.removeThreadParticipant(threadId, me)
                workspace.removeThread(threadId)
                _notices.tryEmit(ConversationNotice.Closed)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _notices.tryEmit(ConversationNotice.ActionFailed)
            }
        }
    }

    private fun threadState(request: UpdateThreadStateRequest, change: (ThreadHeader) -> ThreadHeader) {
        val before = _state.value.header ?: return
        _state.update { it.copy(header = change(before)) }
        val row = workspace.patchThread(threadId) { t ->
            t.copy(isMuted = request.isMuted ?: t.isMuted, isPinnedByUser = request.isPinned ?: t.isPinnedByUser)
        }
        scope.launch {
            try {
                api.updateThreadState(threadId, request)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(header = before) }
                if (row != null) workspace.restoreThread(threadId, row)
                _notices.tryEmit(ConversationNotice.ActionFailed)
            }
        }
    }

    // ---- attachments --------------------------------------------------------------------------

    /** Stages [file] and uploads it at once, with progress. */
    fun attach(file: PickedFile) {
        val pending = PendingAttachment(UUID.randomUUID().toString(), file.name, file.mimeType, file.bytes.size.toLong())
        _state.update { it.copy(attachments = it.attachments + pending) }
        upload(pending.localId, file)
    }

    /** A picked file over [MAX_ATTACHMENT_BYTES]: shown as failed, its bytes never read. */
    fun attachTooLarge(name: String, mimeType: String, sizeBytes: Long, reason: String) {
        _state.update { it.copy(attachments = it.attachments + PendingAttachment(UUID.randomUUID().toString(), name, mimeType, sizeBytes, failed = true, failureReason = reason)) }
    }

    /** The bytes of staged files, kept until their message is sent (a retry or re-stage needs them). */
    private val picked = mutableMapOf<String, PickedFile>()

    /** The session the next message's files go onto, made once even when several files start together. */
    private suspend fun currentSession(): Pair<Deferred<String>, String> {
        val d = session ?: scope.async { files.createSession() }.also { session = it }
        try {
            val id = d.await()
            if (session === d) sessionIdNow = id
            return d to id
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (session === d) session = null
            throw e
        }
    }

    private fun upload(localId: String, file: PickedFile) {
        picked[localId] = file
        val attempt = Any()
        attempts[localId] = attempt
        fun current() = attempts[localId] === attempt
        scope.launch {
            try {
                val (owner, sessionId) = currentSession()
                if (!current()) return@launch
                val ordinal = _state.value.attachments.indexOfFirst { it.localId == localId }.coerceAtLeast(0).toLong()
                val confirmed = files.upload(sessionId, file, ordinal) { p -> if (current()) setAttachment(localId) { it.copy(progress = p) } }
                if (!current() || session !== owner) {
                    // Removed (or re-staged on a new session) while it uploaded: it must not ride along.
                    discard(confirmed.id, sessionId)
                    return@launch
                }
                val item = ListThreadMessagesDataItemAttachmentsItem(
                    contentId = confirmed.contentId,
                    createdAt = confirmed.createdAt,
                    disposition = confirmed.disposition,
                    filename = confirmed.filename,
                    id = confirmed.id,
                    mimeType = confirmed.mimeType,
                    ordinal = confirmed.ordinal,
                    sizeBytes = confirmed.sizeBytes,
                    thumbnailKey = confirmed.thumbnailKey,
                )
                setAttachment(localId) { it.copy(progress = 1f, uploaded = item) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: UploadFailed) {
                if (current()) setAttachment(localId) { it.copy(failed = true, failureReason = e.reason) }
            } catch (_: Exception) {
                if (current()) setAttachment(localId) { it.copy(failed = true, failureReason = null) }
            }
            flushQueued()
        }
    }

    fun retryAttachment(localId: String) {
        val file = picked[localId] ?: return
        setAttachment(localId) { it.copy(failed = false, failureReason = null, progress = 0f) }
        upload(localId, file)
    }

    /**
     * Takes a file off the next message. One already on the upload session is deleted
     * there (the session's files all go with the message); one still uploading is deleted
     * when its upload lands. A send waits for those deletes.
     */
    fun removeAttachment(localId: String) {
        val row = _state.value.attachments.firstOrNull { it.localId == localId }
        picked.remove(localId)
        attempts.remove(localId)
        _state.update { it.copy(attachments = it.attachments.filterNot { a -> a.localId == localId }) }
        val uploaded = row?.uploaded
        val sessionId = sessionIdNow
        if (uploaded != null && sessionId != null) discard(uploaded.id, sessionId)
        flushQueued()
    }

    /**
     * Deletes [fileId] from upload session [sessionId]. When that fails and the session is
     * still the next message's, the session is dropped and the kept files go again onto a
     * new one: a session never goes out holding a file the strip no longer shows.
     */
    private fun discard(fileId: String, sessionId: String) {
        _state.update { it.copy(discarding = it.discarding + 1) }
        scope.launch {
            try {
                files.delete(fileId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError.Http) {
                if (e.status != 404) restageIfCurrent(sessionId)
            } catch (_: Exception) {
                restageIfCurrent(sessionId)
            } finally {
                _state.update { it.copy(discarding = (it.discarding - 1).coerceAtLeast(0)) }
                flushQueued()
            }
        }
    }

    private fun restageIfCurrent(sessionId: String) {
        if (sessionIdNow != sessionId) return
        session = null
        sessionIdNow = null
        for (a in _state.value.attachments) {
            val file = picked[a.localId]
            if (file == null) {
                setAttachment(a.localId) { it.copy(uploaded = null, failed = true, failureReason = null) }
                continue
            }
            setAttachment(a.localId) { it.copy(uploaded = null, failed = false, failureReason = null, progress = 0f) }
            upload(a.localId, file)
        }
    }

    private fun setAttachment(localId: String, change: (PendingAttachment) -> PendingAttachment) =
        _state.update { s -> s.copy(attachments = s.attachments.map { if (it.localId == localId) change(it) else it }) }

    /** A send waiting on uploads goes when they are done; a failed one puts its text back. */
    private fun flushQueued() {
        val s = _state.value
        val text = s.queuedText ?: return
        if (s.attachments.any { it.uploading } || s.discarding > 0) return
        if (s.attachments.any { it.failed }) {
            _state.update { it.copy(queuedText = null) }
            _notices.tryEmit(ConversationNotice.SendFailed(text))
            return
        }
        if (text.isEmpty() && s.attachments.isEmpty()) {
            _state.update { it.copy(queuedText = null) }
            return
        }
        post(text, s.attachments)
    }

    // ---- helpers ------------------------------------------------------------------------------

    private fun find(id: String): ChatMessage? =
        _state.value.messages?.firstOrNull { it.item.id == id } ?: _state.value.root?.takeIf { it.item.id == id }

    private fun updateMessage(id: String, change: (ListThreadMessagesDataItem) -> ListThreadMessagesDataItem) {
        _state.update { s ->
            s.copy(
                messages = s.messages?.map { if (it.item.id == id) it.copy(item = change(it.item)) else it },
                root = s.root?.let { if (it.item.id == id) it.copy(item = change(it.item)) else it },
            )
        }
    }

    private fun now(): String = Instant.ofEpochMilli(clock()).toString()

    private fun patch(cached: ListThreadMessagesDataItem, data: JsonObject): ListThreadMessagesDataItem? {
        val known = listOf("content", "editedAt", "mentions", "metadata", "deletedAt", "replyCount", "lastReplyAt")
        if (known.none { it in data }) return null
        val base = ContractJson.encodeToJsonElement(ListThreadMessagesDataItem.serializer(), cached) as JsonObject
        val merged = JsonObject(base + known.mapNotNull { k -> data[k]?.let { k to it } })
        return decode(merged)
    }

    companion object {
        const val PAGE = 50
        const val TYPING_TTL_MS = 6_000L
        const val TYPING_SEND_MS = 3_000L
        const val READ_DEBOUNCE_MS = 300L
        const val QUOTE_MAX = 280
        const val LOST_SEND_RETRY_MS = 1_000L
        const val IN_FLIGHT_RETRY_MS = 2_000L
        const val MAX_IN_FLIGHT_RETRIES = 10
        const val IN_FLIGHT_CODE = "IDEMPOTENT_IN_FLIGHT"

        /** The most a picked file may weigh: it is read into memory to upload (the server's own limit still applies). */
        const val MAX_ATTACHMENT_BYTES = 100L * 1024 * 1024

        /** Merges [incoming] into [current] by server id (and local key); one row per message. */
        fun merge(current: List<ChatMessage>, incoming: List<ChatMessage>): List<ChatMessage> {
            val byId = LinkedHashMap<String, ChatMessage>()
            for (m in current) byId[m.item.id] = m
            for (m in incoming) {
                val held = byId[m.item.id]
                byId[m.item.id] = if (held != null) m.copy(localKey = held.localKey ?: m.localKey) else m
            }
            return byId.values.sortedWith(ChatLogic.MESSAGE_ORDER)
        }

        /** A `message:create` frame as a row (defaults for what a frame leaves out), else null. */
        /** A message as the agent stream reads it (its author, turn and timeline). */
        fun landed(item: ListThreadMessagesDataItem): LandedMessage =
            LandedMessage.fromJson(ContractJson.encodeToJsonElement(ListThreadMessagesDataItem.serializer(), item) as JsonObject)

        /** Two copies of one row's metadata: every key either carried, the later copy's value on a clash. */
        fun mergeMetadata(held: Map<String, JsonElement>?, incoming: Map<String, JsonElement>?): Map<String, JsonElement>? =
            if (held == null) incoming else if (incoming == null) held else held + incoming

        fun decodeFrame(data: JsonObject): ListThreadMessagesDataItem? {
            if (data.str("id") == null || data.str("threadId") == null || data.str("createdAt") == null) return null
            val withDefaults = buildJsonObject {
                put("attachments", JsonArray(emptyList()))
                put("reactions", JsonArray(emptyList()))
                put("replyAuthors", JsonArray(emptyList()))
                put("replyCount", JsonPrimitive(0))
                put("alsoInChannel", JsonPrimitive(false))
                put("authorType", JsonPrimitive("user"))
                put("authorId", JsonPrimitive(""))
                data.forEach { (k, v) -> if (v !is JsonNull) put(k, v) }
            }
            return decode(withDefaults) ?: decode(JsonObject(withDefaults - "mentions"))
        }

        private fun decode(json: JsonObject): ListThreadMessagesDataItem? =
            try {
                ContractJson.decodeFromJsonElement(ListThreadMessagesDataItem.serializer(), json)
            } catch (_: SerializationException) {
                null
            } catch (_: IllegalArgumentException) {
                null
            }

        private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

        private fun participantId(p: Any): String =
            when (p) {
                is GetThreadDataMemberParticipantsItemUser -> p.id
                is GetThreadDataMemberParticipantsItemAgent -> p.id
                else -> ""
            }

        private fun participantName(p: Any): String =
            when (p) {
                is GetThreadDataMemberParticipantsItemUser -> p.name.orEmpty()
                is GetThreadDataMemberParticipantsItemAgent -> p.name.orEmpty()
                else -> ""
            }
    }
}

/** A send whose answer never came: a resend of the same message reuses [correlationId]. */
private data class LostSend(val content: String, val sessionId: String?, val quoteId: String?, val correlationId: String)

/** A deleted message keeps no text, quote or files. */
fun ListThreadMessagesDataItem.asDeleted(at: String): ListThreadMessagesDataItem =
    copy(deletedAt = at, content = null, attachments = emptyList(), mentions = null, metadata = null, reactions = emptyList())

fun ListThreadMessagesDataItem.withReaction(emoji: String, userId: String, userName: String?, mine: Boolean): ListThreadMessagesDataItem {
    val existing = reactions.firstOrNull { it.emoji == emoji }
    val next = when {
        existing == null -> reactions + ListThreadMessagesDataItemReactionsItem(1, emoji, mine, listOf(ListThreadMessagesDataItemReactionsItemUsersItem(userId, userName)))
        existing.users.any { it.id == userId } -> return this
        else -> reactions.map {
            if (it.emoji == emoji) it.copy(count = it.count + 1, reacted = it.reacted || mine, users = it.users + ListThreadMessagesDataItemReactionsItemUsersItem(userId, userName)) else it
        }
    }
    return copy(reactions = next)
}

fun ListThreadMessagesDataItem.withoutReaction(emoji: String, userId: String, mine: Boolean): ListThreadMessagesDataItem {
    val existing = reactions.firstOrNull { it.emoji == emoji } ?: return this
    val listed = existing.users.any { it.id == userId }
    val unnamedMayInclude = if (mine) existing.reacted else existing.users.size < existing.count
    if (!listed && !unnamedMayInclude) return this
    val next = existing.copy(count = existing.count - 1, users = existing.users.filterNot { it.id == userId }, reacted = if (mine) false else existing.reacted)
    return copy(reactions = if (next.count <= 0) reactions.filterNot { it.emoji == emoji } else reactions.map { if (it.emoji == emoji) next else it })
}

/** The server's answer to a send, as a list row. */
fun PostThreadMessageData.toItem(): ListThreadMessagesDataItem =
    ListThreadMessagesDataItem(
        alsoInChannel = alsoInChannel,
        attachments = attachments,
        authorAgentId = authorAgentId,
        authorAvatarUrl = authorAvatarUrl,
        authorId = authorId,
        authorName = authorName,
        authorType = authorType,
        content = content,
        createdAt = createdAt,
        deletedAt = deletedAt,
        editedAt = editedAt,
        id = id,
        metadata = metadata,
        parentMessageId = parentMessageId,
        reactions = reactions,
        replyAuthors = emptyList(),
        replyCount = 0,
        replyRootId = replyRootId,
        threadId = threadId,
    )
