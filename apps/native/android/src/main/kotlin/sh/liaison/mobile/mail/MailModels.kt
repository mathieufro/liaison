// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.liaison.core.api.ApiError
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.ListMailConversationsDataItemStatus
import sh.liaison.core.mail.MailAccount
import sh.liaison.core.mail.MailClient
import sh.liaison.core.mail.MailFolder
import sh.liaison.core.mail.MailPermissions
import sh.liaison.core.mail.MailRow
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mail.MailboxJobs
import sh.liaison.core.mailbox.agent.MailboxAgentRuntime
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.core.mail.holds
import sh.liaison.core.mailbox.crypto.OpenedConversation
import sh.liaison.core.server.SessionScope

/** Where the mail list keeps its rows between launches: metadata only (MailRow.forCache). */
class MailCache(val cache: LiaisonCache, val scope: () -> SessionScope?, val dispatcher: CoroutineDispatcher = Dispatchers.IO) {
    suspend fun rows(folder: MailFolder): List<MailRow>? {
        val bound = scope() ?: return null
        return withContext(dispatcher) { cache.entityList(bound, KIND, folder.key, MailRow.serializer()).value.takeIf { it.isNotEmpty() } }
    }

    suspend fun put(folder: MailFolder, rows: List<MailRow>) {
        val bound = scope() ?: return
        withContext(dispatcher) { cache.putEntityList(bound, KIND, folder.key, rows.map(MailRow::forCache), MailRow.serializer()) { it.id } }
    }

    companion object {
        const val KIND = "mail.conversation"
    }
}

/** A short line after an action: never "done" for a write that did not happen. */
enum class MailNotice { OFFLINE, FAILED }

data class MailListState(
    val folder: MailFolder = MailFolder.Inbox,
    val accounts: List<MailAccount> = emptyList(),
    /** The rows in the server's order; null until something (cache or server) is known. */
    val rows: List<MailRow>? = null,
    val loading: Boolean = true,
    /** The first page failed: never shown as "No conversations". */
    val failed: Boolean = false,
    val nextCursor: String? = null,
    val loadingMore: Boolean = false,
    val loadMoreFailed: Boolean = false,
    val search: String = "",
    val searchRows: List<MailRow>? = null,
    val searchFailed: Boolean = false,
    /** Subjects and snippets of sealed rows, opened in memory while unlocked. Never cached. */
    val opened: Map<String, OpenedConversation> = emptyMap(),
    val permissions: MailPermissions = MailPermissions.NONE,
    val notice: MailNotice? = null,
    /** The private mailbox's client jobs: what waits for a desktop or web app, what failed. */
    val jobs: MailboxJobs = MailboxJobs.NONE,
) {
    val isSearch: Boolean get() = search.isNotBlank()
    val shown: List<MailRow>? get() = if (isSearch) searchRows else rows
    val hasPrivateMailbox: Boolean get() = accounts.any { it.personal && it.isPrivate } || rows.orEmpty().any { it.isSealed }
}

/**
 * The mail list (charter app-tab:mail:inbox): a folder read from the cache first,
 * then page after page from the server to the end; search over the folder's
 * accounts; star / archive / trash with the row moving at once and coming back if
 * the server refuses. Sealed rows open in memory while the mailbox is unlocked;
 * they show a calm placeholder otherwise, and their text is dropped on lock.
 */
class MailListModel(
    private val client: MailClient,
    private val mailbox: MailboxController,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val cache: MailCache?,
    private val userId: () -> String,
    private val onError: (ApiError) -> Unit = {},
    /** The phone's own client-job drainer, when the mailbox has one (it then drives the jobs row). */
    private val agent: MailboxAgentRuntime? = null,
) {
    private val _state = MutableStateFlow(MailListState())
    val state: StateFlow<MailListState> = _state.asStateFlow()
    private var loadJob: Job? = null
    private var searchJob: Job? = null
    private var reloadJob: Job? = null

    init {
        scope.launch {
            mailbox.state.collect { s ->
                if (s.status == MailboxStatus.UNLOCKED) openSealed() else _state.update { it.copy(opened = emptyMap()) }
            }
        }
        if (agent != null) {
            scope.launch {
                combine(agent.jobs, agent.running, agent.active) { jobs, running, active -> MailboxJobs.ofAgent(jobs, running, active) }
                    .drop(1)
                    .collect { jobs -> _state.update { it.copy(jobs = jobs) } }
            }
        }
    }

    fun open() {
        scope.launch {
            _state.update { it.copy(permissions = client.permissions()) }
            mailbox.load()
            loadJobs()
        }
        scope.launch {
            try {
                val accounts = client.accounts()
                _state.update { it.copy(accounts = accounts) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
            }
        }
        reload()
    }

    /**
     * A private mailbox's client jobs. With the phone's own drainer the row follows it
     * (running here while unlocked in front); without one, the listing says where they finish.
     */
    private suspend fun loadJobs() {
        val status = mailbox.state.value.status
        if (status != MailboxStatus.LOCKED && status != MailboxStatus.UNLOCKED) return
        try {
            val jobs = client.mailboxJobs()
            _state.update { if (agent != null && it.jobs.runningHere) it else it.copy(jobs = jobs) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            // Unknown is not "none": the last known count stays.
        }
    }

    fun setFolder(folder: MailFolder) {
        if (folder == _state.value.folder) return
        _state.update { MailListState(folder = folder, accounts = it.accounts, permissions = it.permissions, search = "", jobs = it.jobs) }
        reload()
    }

    /**
     * Pull to refresh: the list, and the mailbox's lock state with it. The mode can change
     * elsewhere (made transparent or private on the web); the unlock banner follows it (P8-F40).
     */
    fun refresh() {
        scope.launch { mailbox.load() }
        reload()
    }

    fun reload() {
        loadJob?.cancel()
        val folder = _state.value.folder
        loadJob = scope.launch {
            if (_state.value.rows == null) cache?.rows(folder)?.let { cached -> _state.update { it.copy(rows = cached) } }
            _state.update { it.copy(loading = true, failed = false) }
            try {
                val page = client.list(folder, userId())
                _state.update { it.copy(rows = page.rows, nextCursor = page.nextCursor, loading = false, loadMoreFailed = false) }
                cache?.put(folder, page.rows)
                openSealed()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _state.update { it.copy(loading = false, failed = it.rows == null) }
                if (e !is ApiError.Offline) onError(e)
            }
        }
    }

    /** The next page (the list follows the cursor to the end as the person scrolls). */
    fun loadMore() {
        val s = _state.value
        val cursor = s.nextCursor ?: return
        if (s.loadingMore || s.isSearch) return
        _state.update { it.copy(loadingMore = true, loadMoreFailed = false) }
        scope.launch {
            try {
                val page = client.list(s.folder, userId(), cursor)
                _state.update { st ->
                    val known = st.rows.orEmpty().map { it.id }.toSet()
                    st.copy(rows = st.rows.orEmpty() + page.rows.filter { it.id !in known }, nextCursor = page.nextCursor, loadingMore = false)
                }
                openSealed()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(loadingMore = false, loadMoreFailed = true) }
            }
        }
    }

    /**
     * A realtime mail event: one reload a moment later, however many arrive. An account
     * event may be a mode switch (made transparent or private elsewhere): the mailbox's
     * lock state is read again with it, so the unlock banner follows (P8-F40).
     */
    fun onMailEvent(entity: String? = null) {
        if (entity == "account") scope.launch { mailbox.load() }
        reloadJob?.cancel()
        reloadJob = scope.launch {
            delay(400)
            reload()
        }
    }

    fun search(text: String) {
        _state.update { it.copy(search = text, searchRows = if (text.isBlank()) null else it.searchRows, searchFailed = false) }
        searchJob?.cancel()
        if (text.isBlank()) return
        searchJob = scope.launch {
            delay(300)
            val s = _state.value
            try {
                // A search is never cached: its terms are not kept on the device.
                val rows = client.search(text, s.folder, s.accounts, userId())
                _state.update { it.copy(searchRows = rows) }
                openSealed()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(searchFailed = true, searchRows = it.searchRows ?: emptyList()) }
            }
        }
    }

    private suspend fun openSealed() {
        if (!mailbox.session.isUnlocked()) return
        val s = _state.value
        val pending = (s.rows.orEmpty() + s.searchRows.orEmpty()).filter { it.isSealed && it.id !in s.opened }
        for (row in pending) {
            val opened = mailbox.open(row) ?: continue
            // Locked while this open ran: drop it, so no subject outlives the lock on screen.
            if (!mailbox.session.isUnlocked()) return
            _state.update { if (mailbox.session.isUnlocked()) it.copy(opened = it.opened + (row.id to opened)) else it }
        }
    }

    private fun patch(id: String, change: (MailRow) -> MailRow) {
        _state.update { s ->
            s.copy(rows = s.rows?.map { if (it.id == id) change(it) else it }, searchRows = s.searchRows?.map { if (it.id == id) change(it) else it })
        }
    }

    /** The row changed by the conversation screen (read, star, archive): kept in its folder only if it still belongs. */
    fun onRowChanged(row: MailRow) {
        _state.update { s ->
            val keep = s.folder.holds(row, userId())
            s.copy(rows = s.rows?.mapNotNull { if (it.id == row.id) row.takeIf { keep } else it })
        }
    }

    private fun write(id: String, optimistic: (MailRow) -> MailRow, call: suspend () -> Unit) {
        if (offline()) {
            _state.update { it.copy(notice = MailNotice.OFFLINE) }
            return
        }
        val before = _state.value
        val row = before.shown?.firstOrNull { it.id == id } ?: return
        val changed = optimistic(row)
        val folder = before.folder
        _state.update { s -> s.copy(rows = s.rows?.mapNotNull { if (it.id == id) changed.takeIf { folder.holds(it, userId()) } else it }) }
        patch(id) { changed }
        scope.launch {
            try {
                call()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(rows = before.rows, searchRows = before.searchRows, notice = MailNotice.FAILED) }
            }
        }
    }

    fun star(id: String, starred: Boolean) = write(id, { it.copy(isStarred = starred) }) { client.star(id, starred) }

    fun markRead(id: String, read: Boolean) = write(id, { it.copy(isRead = read) }) { client.markRead(id, read) }

    fun archive(id: String) = write(id, { it.copy(status = "archived") }) { client.setStatus(id, ListMailConversationsDataItemStatus.ARCHIVED) }

    fun trash(id: String) = write(id, { it.copy(status = "trashed") }) { client.setStatus(id, ListMailConversationsDataItemStatus.TRASHED) }

    fun clearNotice() = _state.update { it.copy(notice = null) }
}
