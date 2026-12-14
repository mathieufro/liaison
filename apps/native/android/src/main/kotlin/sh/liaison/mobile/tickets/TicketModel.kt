// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.tickets.MailAccount
import sh.liaison.core.tickets.ReplyTemplate
import sh.liaison.core.tickets.Ticket
import sh.liaison.core.tickets.TicketCategory
import sh.liaison.core.tickets.TicketChange
import sh.liaison.core.tickets.TicketDetail
import sh.liaison.core.tickets.TicketInbox
import sh.liaison.core.tickets.TicketMessage
import sh.liaison.core.tickets.TicketPermissions
import sh.liaison.core.tickets.TicketTeam
import sh.liaison.core.tickets.TicketWrite
import sh.liaison.core.tickets.TicketsClient
import sh.liaison.mobile.threads.PickedFile
import sh.liaison.mobile.designsystem.LiaisonHaptics

/** The composer's mode: a reply to the customer or an internal note. */
enum class ComposerMode { REPLY, NOTE }

/** A file picked for the next reply or note: staged on the ticket's upload session. */
data class StagedFile(
    val localId: String,
    val name: String,
    val mimeType: String,
    val sizeBytes: Long,
    /** The staged file's id once uploaded (null while uploading or failed). */
    val fileId: String? = null,
    val progress: Float = 0f,
    val failed: Boolean = false,
)

data class ComposerState(
    val mode: ComposerMode = ComposerMode.REPLY,
    val text: String = "",
    val cc: List<String> = emptyList(),
    val files: List<StagedFile> = emptyList(),
    val sending: Boolean = false,
    /** Removed files whose removal from the upload session has not answered yet: Send waits. */
    val removing: Int = 0,
    /** Why the last send failed; the text stays in the box. */
    val error: TicketNotice? = null,
    /** A reply parked for a second approver (two-approver policy): it is not sent yet. */
    val awaitingSecond: Boolean = false,
) {
    val uploading: Boolean get() = removing > 0 || files.any { it.fileId == null && !it.failed }
    val canSend: Boolean get() = !sending && !uploading && (text.isNotBlank() || files.any { it.fileId != null })
}

/** The summary card. */
data class SummaryState(val running: Boolean = false, val failed: Boolean = false)

data class TicketScreenState(
    val ticketId: String,
    val ticket: Ticket? = null,
    /** Oldest first. */
    val messages: List<TicketMessage> = emptyList(),
    /** The page before the oldest loaded message ("Load more"), null when the first is loaded. */
    val olderCursor: String? = null,
    val loading: Boolean = true,
    /** The ticket is gone or not readable (404 / 403): "This ticket can't be opened". */
    val gone: Boolean = false,
    /** The load failed otherwise: "Couldn't load this ticket" with Retry. */
    val failed: Boolean = false,
    val olderFailed: Boolean = false,
    val loadingOlder: Boolean = false,
    val signature: String? = null,
    val permissions: TicketPermissions = TicketPermissions.NONE,
    val composer: ComposerState = ComposerState(),
    val summary: SummaryState = SummaryState(),
    val notice: TicketNotice? = null,
    /** An action of the More sheet is running: one at a time (a second tap is ignored). */
    val busy: Boolean = false,
    // Pickers, loaded when a sheet opens.
    val categories: List<TicketCategory>? = null,
    val inboxes: List<TicketInbox>? = null,
    val templates: List<ReplyTemplate>? = null,
    val teams: List<TicketTeam>? = null,
    val mailAccounts: List<MailAccount>? = null,
    /** The ticket was merged away or converted: the screen goes back to the list. */
    val closedOut: Boolean = false,
)

/** Uploads a picked file onto an upload session; the composer's seam (tests fake it). */
interface TicketFileStaging {
    suspend fun session(ticketId: String): String

    suspend fun upload(sessionId: String, file: PickedFile, ordinal: Long, onProgress: (Float) -> Unit): String

    suspend fun remove(fileId: String)
}

/**
 * One ticket: the conversation (cache first, then the server, older pages on demand),
 * the composer (reply or note with request key, staged files, Cc, saved replies), and the
 * ticket's actions. Opening marks it read. Realtime changes reload what they touched.
 * Offline, every write is refused with a message; the cached read stays.
 */
class TicketModel(
    val ticketId: String,
    private val tickets: TicketsClient,
    private val scope: CoroutineScope,
    private val isOffline: () -> Boolean,
    private val staging: TicketFileStaging? = null,
    private val cache: TicketsCache? = null,
    private val onError: (ApiError) -> Unit = {},
) {
    private val _state = MutableStateFlow(TicketScreenState(ticketId))
    val state: StateFlow<TicketScreenState> = _state.asStateFlow()
    private var loadJob: Job? = null
    private var sessionId: String? = null
    /**
     * The request key of each write a person may press again (the send, Close, Nudge,
     * Convert, Merge, ...), kept until it has an answer: a retry after a lost answer, or
     * while the first run is still going, reuses it, so nothing posts twice.
     */
    private val keys = RequestKeys()
    /** The picked files of the composer, kept to stage them again on a new session. */
    private val picked = HashMap<String, PickedFile>()

    fun open() {
        scope.launch { _state.update { it.copy(permissions = tickets.permissions()) } }
        load(markRead = true)
    }

    fun retry() = load(markRead = false)

    private fun load(markRead: Boolean) {
        loadJob?.cancel()
        loadJob = scope.launch {
            readCached()
            _state.update { it.copy(loading = true, failed = false, gone = false) }
            try {
                val detail = tickets.get(ticketId)
                apply(detail)
                writeCached(detail)
                if (markRead && detail.ticket?.unread == true && !isOffline()) {
                    runCatching { tickets.markRead(ticketId) }
                    _state.update { s -> s.copy(ticket = s.ticket?.copy(unread = false)) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                val gone = e is ApiError.Http && (e.status == 404 || e.status == 403)
                if (gone) {
                    // Deleted or no longer readable: never the cached conversation, and the
                    // cache forgets it.
                    _state.update { it.copy(loading = false, gone = true, failed = false, ticket = null, messages = emptyList(), olderCursor = null) }
                    forgetCached()
                } else {
                    _state.update { it.copy(loading = false, failed = true) }
                    onError(e)
                }
            }
        }
    }

    private fun apply(detail: TicketDetail) {
        val ticket = detail.ticket
        _state.update {
            it.copy(
                ticket = ticket ?: it.ticket,
                messages = visible(detail.messages.items).reversed(),
                olderCursor = detail.messages.nextCursor,
                loading = false,
                failed = false,
                gone = ticket == null,
                signature = detail.composeSignatureText,
                closedOut = ticket?.mergedIntoTicketId != null,
            )
        }
    }

    /** "Load more": the page before the oldest message. */
    fun loadOlder() {
        val cursor = _state.value.olderCursor ?: return
        if (_state.value.loadingOlder) return
        _state.update { it.copy(loadingOlder = true, olderFailed = false) }
        scope.launch {
            try {
                val page = tickets.get(ticketId, messagesCursor = cursor).messages
                _state.update { s ->
                    val known = s.messages.map { it.id }.toSet()
                    s.copy(messages = visible(page.items).reversed().filterNot { it.id in known } + s.messages, olderCursor = page.nextCursor, loadingOlder = false)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _state.update { it.copy(loadingOlder = false, olderFailed = true) }
                onError(e)
            }
        }
    }

    /** A realtime change of this ticket: the conversation and header reload in place. */
    fun onChange(change: TicketChange) {
        val mine = when (change) {
            is TicketChange.TicketChanged -> change.ticketId == ticketId
            is TicketChange.Conversation -> change.ticketId == ticketId
            is TicketChange.Sla -> change.ticketId == ticketId
            TicketChange.Resync -> true
            is TicketChange.Lists -> false
        }
        if (!mine) return
        if (change is TicketChange.TicketChanged && change.action == "delete") {
            _state.update { it.copy(gone = true, ticket = null, messages = emptyList(), olderCursor = null) }
            scope.launch { forgetCached() }
            return
        }
        refreshQuietly()
    }

    private var refreshJob: Job? = null

    private fun refreshQuietly() {
        refreshJob?.cancel()
        refreshJob = scope.launch {
            try {
                val loaded = _state.value.messages.size.coerceAtLeast(TicketsClient.MESSAGES_PAGE)
                val detail = tickets.get(ticketId, messagesLimit = loaded.coerceAtMost(MAX_MESSAGES))
                apply(detail)
                writeCached(detail)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
            }
        }
    }

    /** "Show quoted text": the message's full body, quoted history included. */
    fun showQuoted(messageId: String) {
        scope.launch {
            try {
                val full = tickets.fullMessage(ticketId, messageId) ?: return@launch
                _state.update { s -> s.copy(messages = s.messages.map { if (it.id == messageId) it.copy(textBody = full.textBody ?: it.textBody) else it }) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(notice = TicketNotice.FAILED) }
            }
        }
    }

    // ---- composer -----------------------------------------------------------------------

    fun setMode(mode: ComposerMode) = _state.update { it.copy(composer = it.composer.copy(mode = mode, error = null)) }

    fun setText(text: String) = _state.update { it.copy(composer = it.composer.copy(text = text, error = null)) }

    /** Adds a Cc address; false when it is not an address. */
    fun addCc(address: String): Boolean {
        val a = address.trim()
        if (!EMAIL.matches(a)) return false
        _state.update { s -> s.copy(composer = s.composer.copy(cc = (s.composer.cc + a).distinct())) }
        return true
    }

    fun removeCc(address: String) = _state.update { s -> s.copy(composer = s.composer.copy(cc = s.composer.cc - address)) }

    fun insertTemplate(template: ReplyTemplate) = _state.update { s ->
        val t = s.composer.text
        s.copy(composer = s.composer.copy(text = if (t.isBlank()) template.bodyText else t.trimEnd() + "\n\n" + template.bodyText))
    }

    /** A picked file: uploaded at once onto the ticket's upload session, with progress. */
    fun attach(file: PickedFile) {
        val stager = staging ?: return
        if (isOffline()) {
            _state.update { it.copy(composer = it.composer.copy(error = TicketNotice.OFFLINE)) }
            return
        }
        val local = StagedFile(java.util.UUID.randomUUID().toString(), file.name, file.mimeType, file.bytes.size.toLong())
        picked[local.localId] = file
        _state.update { it.copy(composer = it.composer.copy(files = it.composer.files + local)) }
        scope.launch { stage(stager, local.localId, file) }
    }

    /** Uploads [file] onto the ticket's current upload session (made on the first file). */
    private suspend fun stage(stager: TicketFileStaging, localId: String, file: PickedFile) {
        try {
            val session = sessionId ?: stager.session(ticketId).also { sessionId = it }
            val ordinal = _state.value.composer.files.indexOfFirst { it.localId == localId }.toLong()
            val fileId = stager.upload(session, file, ordinal) { p -> patchFile(localId) { it.copy(progress = p) } }
            // Removed while it uploaded: it leaves the session too, never sent.
            if (_state.value.composer.files.none { it.localId == localId }) {
                removeStaged(stager, fileId)
                return
            }
            if (session != sessionId) {
                // The session was replaced while this uploaded (a removal failed): the file
                // goes onto the new one instead, so the old one is never sent.
                stage(stager, localId, file)
                return
            }
            patchFile(localId) { it.copy(fileId = fileId, progress = 1f) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            patchFile(localId) { it.copy(failed = true) }
        }
    }

    /**
     * Removes a staged file: it leaves the upload session, so it is never sent. Send waits
     * until the server answered the removal; when the removal fails, the kept files move to a
     * new upload session (the old one, which still holds the removed file, is never sent).
     */
    fun removeFile(localId: String) {
        val file = _state.value.composer.files.firstOrNull { it.localId == localId } ?: return
        picked.remove(localId)
        _state.update { it.copy(composer = it.composer.copy(files = it.composer.files.filterNot { f -> f.localId == localId })) }
        val id = file.fileId ?: return
        val stager = staging ?: return
        scope.launch { removeStaged(stager, id) }
    }

    private suspend fun removeStaged(stager: TicketFileStaging, fileId: String) {
        _state.update { it.copy(composer = it.composer.copy(removing = it.composer.removing + 1)) }
        val removed = try {
            stager.remove(fileId)
            true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
        if (!removed) restageOnNewSession(stager)
        _state.update { it.copy(composer = it.composer.copy(removing = it.composer.removing - 1)) }
    }

    /** The old session still holds a removed file: every kept file is uploaded again onto a new one. */
    private suspend fun restageOnNewSession(stager: TicketFileStaging) {
        sessionId = null
        // Files still uploading notice the new session themselves; failed ones stay failed.
        val kept = _state.value.composer.files.filter { it.fileId != null }
        val ids = kept.map { it.localId }.toSet()
        _state.update { s -> s.copy(composer = s.composer.copy(files = s.composer.files.map { if (it.localId in ids) it.copy(fileId = null, progress = 0f) else it })) }
        for (f in kept) {
            val file = picked[f.localId]
            if (file == null) patchFile(f.localId) { it.copy(failed = true) } else stage(stager, f.localId, file)
        }
    }

    private fun patchFile(localId: String, change: (StagedFile) -> StagedFile) = _state.update { s ->
        s.copy(composer = s.composer.copy(files = s.composer.files.map { if (it.localId == localId) change(it) else it }))
    }

    /**
     * Sends the reply or note: one at a time, with the request key of this text (a retry
     * after a lost answer reuses it, so nothing posts twice). A gated reply is pending,
     * never "sent". The text stays in the box when the send fails.
     */
    fun send(): Job? {
        val c = _state.value.composer
        if (!c.canSend) return null
        if (isOffline()) {
            _state.update { it.copy(composer = it.composer.copy(error = TicketNotice.OFFLINE)) }
            return null
        }
        val text = c.text.trim()
        val action = "send:" + c.mode.name
        val key = keys.key(action, text + "\u0000" + c.files.mapNotNull { it.fileId }.joinToString(",") + "\u0000" + c.cc.joinToString(","))
        val session = sessionId?.takeIf { c.files.any { f -> f.fileId != null } }
        _state.update { it.copy(composer = it.composer.copy(sending = true, error = null)) }
        return scope.launch {
            try {
                val answer = when (c.mode) {
                    ComposerMode.REPLY -> tickets.reply(ticketId, text, key, cc = c.cc, attachmentSessionId = session)
                    ComposerMode.NOTE -> tickets.addNote(ticketId, text, key, attachmentSessionId = session)
                }
                keys.answered(action)
                LiaisonHaptics.play(LiaisonHaptics.Kind.SENT)
                if (session != null) sessionId = null
                picked.clear()
                _state.update {
                    it.copy(
                        composer = ComposerState(mode = c.mode, awaitingSecond = answer is TicketWrite.Pending && c.mode == ComposerMode.REPLY),
                        notice = if (answer is TicketWrite.Pending) TicketNotice.PENDING else null,
                    )
                }
                refreshQuietly()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                keys.failed(action, e)
                LiaisonHaptics.play(LiaisonHaptics.Kind.ERROR)
                val notice = if (e is ApiError.Offline) TicketNotice.OFFLINE else TicketNotice.FAILED
                _state.update { it.copy(composer = it.composer.copy(sending = false, error = notice)) }
            }
        }
    }

    // ---- the ticket's actions -----------------------------------------------------------

    /**
     * Runs one action of the More sheet, one at a time ([TicketScreenState.busy]: a second
     * tap while one runs is ignored). [action] names it with its content (`close:resolved|text`):
     * its request key is kept until an answer arrives, so pressing it again after a lost
     * answer reuses the key and the customer never gets a second mail. [optimistic] patches
     * the header at once and is undone when the server refuses. A gated action reads
     * "Submitted for approval.".
     */
    fun act(action: String, optimistic: ((Ticket) -> Ticket)? = null, run: suspend (TicketsClient, key: String) -> TicketWrite): Job? {
        if (isOffline()) {
            _state.update { it.copy(notice = TicketNotice.OFFLINE) }
            return null
        }
        if (_state.value.busy) return null
        val before = _state.value.ticket
        val key = keys.key(action)
        _state.update { it.copy(busy = true) }
        if (optimistic != null && before != null) _state.update { it.copy(ticket = optimistic(before)) }
        return scope.launch {
            try {
                val answer = run(tickets, key)
                keys.answered(action)
                _state.update { it.copy(busy = false, notice = if (answer is TicketWrite.Pending) TicketNotice.PENDING else null) }
                if (answer is TicketWrite.Pending && before != null) _state.update { it.copy(ticket = before) }
                refreshQuietly()
            } catch (e: CancellationException) {
                _state.update { it.copy(busy = false) }
                throw e
            } catch (e: ApiError) {
                keys.failed(action, e)
                _state.update { it.copy(busy = false, ticket = before ?: it.ticket, notice = TicketNotice.FAILED) }
                onError(e)
            }
        }
    }

    fun clearNotice() = _state.update { it.copy(notice = null) }

    fun summary(regenerate: Boolean) {
        if (isOffline()) {
            _state.update { it.copy(notice = TicketNotice.OFFLINE) }
            return
        }
        _state.update { it.copy(summary = SummaryState(running = true)) }
        scope.launch {
            try {
                val answer = tickets.summary(ticketId, regenerate)
                val data = (answer as? TicketWrite.Done)?.data as? kotlinx.serialization.json.JsonObject
                val text = (data?.get("summaryText") as? kotlinx.serialization.json.JsonPrimitive)?.content
                _state.update { s ->
                    s.copy(summary = SummaryState(), ticket = s.ticket?.copy(summaryText = text ?: s.ticket.summaryText, summaryStatus = if (text != null) "ready" else s.ticket.summaryStatus))
                }
                refreshQuietly()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(summary = SummaryState(failed = true)) }
            }
        }
    }

    /** Loads what a picker sheet lists (once per screen). */
    fun loadPickers() {
        scope.launch {
            fun <T> attempt(block: suspend () -> T, set: (T) -> Unit) = scope.launch {
                try {
                    set(block())
                } catch (e: CancellationException) {
                    throw e
                } catch (_: ApiError) {
                }
            }
            if (_state.value.categories == null) attempt({ tickets.categories().filter { it.archivedAt == null } }) { v -> _state.update { it.copy(categories = v) } }
            if (_state.value.inboxes == null) attempt({ tickets.inboxes().filter { it.archivedAt == null } }) { v -> _state.update { it.copy(inboxes = v) } }
            if (_state.value.teams == null) attempt({ tickets.teams() }) { v -> _state.update { it.copy(teams = v) } }
        }
    }

    fun loadTemplates() {
        if (_state.value.templates != null) return
        scope.launch {
            try {
                val list = tickets.templates()
                _state.update { it.copy(templates = list) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(templates = emptyList()) }
            }
        }
    }

    fun loadMailAccounts() {
        scope.launch {
            try {
                val list = tickets.ownMailAccounts()
                _state.update { it.copy(mailAccounts = list) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(mailAccounts = emptyList()) }
            }
        }
    }

    /** Marks the screen to close (merged away, converted). */
    fun closeOut() = _state.update { it.copy(closedOut = true) }

    private suspend fun readCached() {
        val c = cache ?: return
        val bound = c.scope() ?: return
        if (_state.value.ticket != null) return
        val cached = withContext(c.dispatcher) { c.cache.entity(bound, DETAIL_KIND, ticketId, TicketDetail.serializer()) } ?: return
        _state.update {
            if (it.ticket != null) it else it.copy(ticket = cached.ticket, messages = visible(cached.messages.items).reversed(), olderCursor = cached.messages.nextCursor)
        }
    }

    private suspend fun forgetCached() {
        val c = cache ?: return
        val bound = c.scope() ?: return
        withContext(c.dispatcher) {
            c.cache.removeEntity(bound, DETAIL_KIND, ticketId)
            c.cache.removeEntity(bound, TicketsModel.KIND, ticketId)
        }
    }

    private suspend fun writeCached(detail: TicketDetail) {
        val c = cache ?: return
        val bound = c.scope() ?: return
        withContext(c.dispatcher) { c.cache.putEntity(bound, DETAIL_KIND, ticketId, detail, TicketDetail.serializer()) }
    }

    companion object {
        const val DETAIL_KIND: String = "ticket_detail"

        /** A stream shows at most this many messages (S21, the 500-row budget). */
        const val MAX_MESSAGES: Int = 500
        private val EMAIL = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

        /** The acknowledgement mail is boilerplate: the conversation hides it (web). */
        fun visible(items: List<TicketMessage>): List<TicketMessage> = items.filterNot { it.isAcknowledgement }
    }
}
