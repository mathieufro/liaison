// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.contacts

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.liaison.core.api.ApiError
import sh.liaison.core.auth.TokenScopes
import sh.liaison.core.contract.AddContactGroupMembersRequest
import sh.liaison.core.contract.CreateCompanyRequest
import sh.liaison.core.contract.CreateContactGroupRequest
import sh.liaison.core.contract.ListCompaniesDataItem
import sh.liaison.core.contract.ListContactGroupsDataItem
import sh.liaison.core.contract.ListContactsDataItem
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.server.ServerConnection

/** A notice the contacts screens show once (a calm line or a toast): what did not go through, or what did. */
sealed interface ContactsNotice {
    /** A write refused offline: nothing was sent (S17). */
    data object Offline : ContactsNotice
    data object Failed : ContactsNotice
    data class AddedToGroup(val group: String) : ContactsNotice
    data object GroupCreateFailed : ContactsNotice
}

/** Who sees the list: the person and the filter (web contact-list-store). */
data class ContactFilter(val query: String = "", val all: Boolean = false, val groupId: String? = null, val groupName: String? = null) {
    /** The cache list this filter reads offline: only the plain list is kept. */
    val cacheKey: String? get() = if (query.isBlank() && !all && groupId == null) "" else null

    /** A search, a group or All senders narrows the list: only then does "N of M" mean something. */
    val narrowed: Boolean get() = query.isNotBlank() || all || groupId != null
}

data class ContactListState(
    val filter: ContactFilter = ContactFilter(),
    val items: List<ListContactsDataItem>? = null,
    val total: Long = 0,
    val loading: Boolean = true,
    val failed: Boolean = false,
    val loadingMore: Boolean = false,
    val pagesLoaded: Int = 0,
    /** The rows came from the device (offline or before the server answered). */
    val fromCache: Boolean = false,
) {
    val hasMore: Boolean get() = (items?.size ?: 0) < total
}

data class CompanyListState(
    val query: String = "",
    val items: List<ListCompaniesDataItem>? = null,
    val total: Long = 0,
    val loading: Boolean = true,
    val failed: Boolean = false,
    val loadingMore: Boolean = false,
    val pagesLoaded: Int = 0,
    /** The companies feature is off on this server, or the user may not read companies. */
    val unavailable: Boolean = false,
) {
    val hasMore: Boolean get() = (items?.size ?: 0) < total
}

/**
 * Contacts and companies for one workspace (web contact-list-store + company-store): the
 * lists, read from the device cache first (S17) then the server, paged to the end;
 * realtime contact and company events reload what is shown (S16) without losing the rows
 * already there. Writes never run offline and are never queued.
 */
class ContactsModel(
    private val connection: ServerConnection,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
) {
    /** The device is offline now (the shell's indicator, set by the screens): writes are refused then. */
    @Volatile var offline: Boolean = false

    fun isOffline(): Boolean = offline

    private val api get() = connection.api
    private val cache get() = connection.cache

    private val _list = MutableStateFlow(ContactListState())
    val list: StateFlow<ContactListState> = _list.asStateFlow()

    private val _companies = MutableStateFlow(CompanyListState())
    val companies: StateFlow<CompanyListState> = _companies.asStateFlow()

    private val _groups = MutableStateFlow<List<ListContactGroupsDataItem>?>(null)
    val groups: StateFlow<List<ListContactGroupsDataItem>?> = _groups.asStateFlow()

    private val _scopes = MutableStateFlow<List<String>>(emptyList())
    val scopes: StateFlow<List<String>> = _scopes.asStateFlow()

    private val _notices = MutableSharedFlow<ContactsNotice>(extraBufferCapacity = 8)
    val notices: SharedFlow<ContactsNotice> = _notices.asSharedFlow()

    private var listJob: Job? = null
    private var companiesJob: Job? = null
    private var reloadJob: Job? = null

    fun can(scope: String): Boolean = TokenScopes.granted(scope, _scopes.value)

    /** Reads the token's scopes (to show only the actions the user may take). */
    fun refreshScopes() {
        scope.launch { _scopes.value = runCatching { api.grantedScopes() }.getOrDefault(emptyList()) }
    }

    // ---- contacts list ---------------------------------------------------------------------

    fun open() {
        refreshScopes()
        if (_list.value.items == null || _list.value.failed) load(_list.value.filter)
        if (_groups.value == null) loadGroups()
    }

    fun search(query: String) = load(_list.value.filter.copy(query = query.take(200)), debounce = true)

    fun setAll(all: Boolean) = load(_list.value.filter.copy(all = all))

    fun filterGroup(group: ListContactGroupsDataItem?) = load(_list.value.filter.copy(groupId = group?.id, groupName = group?.name))

    fun refresh() = load(_list.value.filter)

    /** Loads the first page of [filter]; the cached rows show first when it is the plain list. */
    private fun load(filter: ContactFilter, debounce: Boolean = false, keepPages: Int = 1) {
        listJob?.cancel()
        _list.update { if (it.filter == filter) it.copy(loading = true, failed = false) else ContactListState(filter = filter) }
        listJob = scope.launch {
            if (debounce) delay(SEARCH_DEBOUNCE_MS)
            val bound = connection.sessionScope.value
            val key = filter.cacheKey
            if (bound != null && key != null && _list.value.items == null) {
                val cached = withContext(io) { cache?.entityList(bound, KIND_CONTACT, key, ListContactsDataItem.serializer())?.value }
                if (!cached.isNullOrEmpty()) _list.update { it.copy(items = cached, total = maxOf(it.total, cached.size.toLong()), fromCache = true) }
            }
            try {
                val rows = LinkedHashMap<String, ListContactsDataItem>()
                var total = 0L
                var page = 0
                while (page < keepPages) {
                    page++
                    val answer = api.listContacts(page, PAGE, filter.query.ifBlank { null }, if (filter.all) "all" else null, filter.groupId)
                    answer.data.forEach { rows[it.id] = it }
                    total = answer.meta?.total ?: rows.size.toLong()
                    if (rows.size >= total || answer.data.isEmpty()) break
                }
                val items = rows.values.toList()
                _list.value = ContactListState(filter, items, total, loading = false, pagesLoaded = page)
                if (bound != null && key != null) withContext(io) { cache?.putEntityList(bound, KIND_CONTACT, key, items, ListContactsDataItem.serializer()) { it.id } }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // A failed load is never the empty state: the cached rows stay, else the failure shows.
                _list.update { it.copy(loading = false, failed = it.items == null, fromCache = it.items != null) }
            }
        }
    }

    /** The next page, until every row of the total is loaded (no silent truncation). */
    fun loadMore() {
        val s = _list.value
        if (s.loading || s.loadingMore || !s.hasMore || s.fromCache) return
        _list.update { it.copy(loadingMore = true) }
        scope.launch {
            try {
                val page = s.pagesLoaded + 1
                val answer = api.listContacts(page, PAGE, s.filter.query.ifBlank { null }, if (s.filter.all) "all" else null, s.filter.groupId)
                _list.update { cur ->
                    if (cur.filter != s.filter) return@update cur
                    val merged = LinkedHashMap<String, ListContactsDataItem>()
                    cur.items.orEmpty().forEach { merged[it.id] = it }
                    answer.data.forEach { merged[it.id] = it }
                    // A short page ends the list even when the total moved meanwhile.
                    val total = if (answer.data.isEmpty()) merged.size.toLong() else answer.meta?.total ?: cur.total
                    cur.copy(items = merged.values.toList(), total = total, loadingMore = false, pagesLoaded = page)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _list.update { it.copy(loadingMore = false) }
                _notices.tryEmit(ContactsNotice.Failed)
            }
        }
    }

    // ---- groups ----------------------------------------------------------------------------

    fun loadGroups() {
        scope.launch {
            try {
                _groups.value = api.listContactGroups()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _groups.value = _groups.value ?: emptyList()
            }
        }
    }

    /** Adds [contactIds] to [group] (or to a new group named [newName]). */
    fun addToGroup(contactIds: List<String>, group: ListContactGroupsDataItem?, newName: String? = null, done: () -> Unit = {}) {
        if (isOffline()) return run { _notices.tryEmit(ContactsNotice.Offline) }
        scope.launch {
            val target =
                group ?: try {
                    api.createContactGroup(CreateContactGroupRequest(newName?.trim().orEmpty())).also { loadGroups() }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: ApiError) {
                    _notices.tryEmit(ContactsNotice.GroupCreateFailed)
                    return@launch
                }
            try {
                api.addContactGroupMembers(target.id, AddContactGroupMembersRequest(contactIds))
                _notices.tryEmit(ContactsNotice.AddedToGroup(target.name))
                loadGroups()
                done()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _notices.tryEmit(ContactsNotice.Failed)
            }
        }
    }

    // ---- companies list --------------------------------------------------------------------

    fun openCompanies() {
        refreshScopes()
        if (_companies.value.items == null || _companies.value.failed) loadCompanies(_companies.value.query)
    }

    fun searchCompanies(query: String) = loadCompanies(query.take(200), debounce = true)

    fun refreshCompanies() = loadCompanies(_companies.value.query)

    private fun loadCompanies(query: String, debounce: Boolean = false) {
        companiesJob?.cancel()
        _companies.update { if (it.query == query) it.copy(loading = true, failed = false) else CompanyListState(query = query) }
        companiesJob = scope.launch {
            if (debounce) delay(SEARCH_DEBOUNCE_MS)
            val bound = connection.sessionScope.value
            val key = if (query.isBlank()) "" else null
            if (bound != null && key != null && _companies.value.items == null) {
                val cached = withContext(io) { cache?.entityList(bound, KIND_COMPANY, key, ListCompaniesDataItem.serializer())?.value }
                if (!cached.isNullOrEmpty()) _companies.update { it.copy(items = cached, total = maxOf(it.total, cached.size.toLong())) }
            }
            try {
                val answer = api.listCompanies(1, PAGE, query.ifBlank { null })
                val items = answer.data
                _companies.value = CompanyListState(query, items, answer.meta?.total ?: items.size.toLong(), loading = false, pagesLoaded = 1)
                if (bound != null && key != null) withContext(io) { cache?.putEntityList(bound, KIND_COMPANY, key, items, ListCompaniesDataItem.serializer()) { it.id } }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                val off = e is ApiError.Http && (e.status == 403 || e.status == 404)
                _companies.update { it.copy(loading = false, failed = !off && it.items == null, unavailable = off) }
            }
        }
    }

    fun loadMoreCompanies() {
        val s = _companies.value
        if (s.loading || s.loadingMore || !s.hasMore) return
        _companies.update { it.copy(loadingMore = true) }
        scope.launch {
            try {
                val page = s.pagesLoaded + 1
                val answer = api.listCompanies(page, PAGE, s.query.ifBlank { null })
                _companies.update { cur ->
                    if (cur.query != s.query) return@update cur
                    val merged = LinkedHashMap<String, ListCompaniesDataItem>()
                    cur.items.orEmpty().forEach { merged[it.id] = it }
                    answer.data.forEach { merged[it.id] = it }
                    val total = if (answer.data.isEmpty()) merged.size.toLong() else answer.meta?.total ?: cur.total
                    cur.copy(items = merged.values.toList(), total = total, loadingMore = false, pagesLoaded = page)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _companies.update { it.copy(loadingMore = false) }
                _notices.tryEmit(ContactsNotice.Failed)
            }
        }
    }

    /** New company: answers its id, or null when refused (offline: nothing sent). One submit at a time is the screen's. */
    suspend fun createCompany(name: String, domain: String?): String? {
        if (isOffline()) {
            _notices.tryEmit(ContactsNotice.Offline)
            return null
        }
        return try {
            api.createCompany(CreateCompanyRequest(name = name.trim(), domain = domain?.trim()?.ifBlank { null })).data.id.also { refreshCompanies() }
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            _notices.tryEmit(ContactsNotice.Failed)
            null
        }
    }

    // ---- realtime (S16) --------------------------------------------------------------------

    /** A contact or company changed somewhere: the lists shown reload (debounced), keeping their pages. */
    fun onRealtime(event: RealtimeEvent) {
        when (event) {
            is RealtimeEvent.ResyncRequired -> scheduleReload(contacts = true, companies = true)
            is RealtimeEvent.Event -> {
                val p = event.payload
                if (p.app != "kernel" && p.app != "contacts") return
                when (p.entity) {
                    "contact" -> scheduleReload(contacts = true, companies = false)
                    "company" -> scheduleReload(contacts = false, companies = true)
                }
            }
            else -> Unit
        }
    }

    private fun scheduleReload(contacts: Boolean, companies: Boolean) {
        reloadJob?.cancel()
        reloadJob = scope.launch {
            delay(RELOAD_DEBOUNCE_MS)
            if (contacts && _list.value.items != null) load(_list.value.filter, keepPages = _list.value.pagesLoaded.coerceAtLeast(1))
            if (companies && _companies.value.items != null) loadCompanies(_companies.value.query)
        }
    }

    companion object {
        const val PAGE = 50
        const val SEARCH_DEBOUNCE_MS = 250L
        const val RELOAD_DEBOUNCE_MS = 400L
        const val KIND_CONTACT = "contact"
        const val KIND_COMPANY = "company"
        const val KIND_CONTACT_DETAIL = "contact_detail"
        const val KIND_COMPANY_DETAIL = "company_detail"
    }
}
