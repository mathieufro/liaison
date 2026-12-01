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
import sh.liaison.core.contract.InvitePortalPersonRequest
import sh.liaison.core.contract.ListCompaniesDataItem
import sh.liaison.core.contract.ListContactGroupMembersDataItem
import sh.liaison.core.contract.ListContactsDataItem
import sh.liaison.core.contract.ListPortalAccessLogDataItem
import sh.liaison.core.contract.ListPortalPeopleDataItem
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.server.ServerConnection

/** The company's client-access admin panel (web CompanyPortalSection), read with its own scopes. */
data class PortalState(
    val people: List<ListPortalPeopleDataItem>? = null,
    val failed: Boolean = false,
    val log: List<ListPortalAccessLogDataItem>? = null,
)

data class CompanyDetailState(
    val company: ListCompaniesDataItem? = null,
    val loading: Boolean = true,
    val noAccess: Boolean = false,
    val failed: Boolean = false,
    val fromCache: Boolean = false,
    val mainContact: ListContactGroupMembersDataItem? = null,
    val activity: ActivityState = ActivityState(),
    val portal: PortalState = PortalState(),
    val busy: Boolean = false,
    val gone: Boolean = false,
)

/**
 * One company (web CompanyDetail + company-store): overview (visibility, main contact,
 * people count, open deal), timeline, discussion, the client-access admin panel for people
 * with its scopes, linking people, delete. Read from the device cache first; company
 * events reload it. Writes are refused offline, one at a time, never queued.
 */
class CompanyDetailModel(
    val companyId: String,
    private val connection: ServerConnection,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val isOffline: () -> Boolean,
) {
    private val api get() = connection.api
    private val _state = MutableStateFlow(CompanyDetailState())
    val state: StateFlow<CompanyDetailState> = _state.asStateFlow()
    private val _notices = MutableSharedFlow<CompanyNotice>(extraBufferCapacity = 8)
    val notices: SharedFlow<CompanyNotice> = _notices.asSharedFlow()
    private var reloadJob: Job? = null

    fun open(portalAdmin: Boolean, portalLogs: Boolean) {
        scope.launch {
            val bound = connection.sessionScope.value
            if (bound != null && _state.value.company == null) {
                val cached = withContext(io) { connection.cache?.entity(bound, ContactsModel.KIND_COMPANY_DETAIL, companyId, ListCompaniesDataItem.serializer()) }
                if (cached != null) _state.update { it.copy(company = cached, fromCache = true) }
            }
            load(portalAdmin, portalLogs)
        }
    }

    private var portalAdmin = false
    private var portalLogs = false

    private suspend fun load(admin: Boolean = portalAdmin, logs: Boolean = portalLogs) {
        portalAdmin = admin
        portalLogs = logs
        _state.update { it.copy(loading = true, failed = false) }
        val company =
            try {
                api.getCompany(companyId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                val hidden = e is ApiError.Http && (e.status == 404 || e.status == 403)
                if (hidden) connection.sessionScope.value?.let { b -> withContext(io) { connection.cache?.removeEntity(b, ContactsModel.KIND_COMPANY_DETAIL, companyId) } }
                _state.update { it.copy(loading = false, noAccess = hidden, failed = !hidden && it.company == null, company = if (hidden) null else it.company) }
                return
            }
        _state.update { it.copy(company = company, loading = false, noAccess = false, fromCache = false) }
        connection.sessionScope.value?.let { b -> withContext(io) { connection.cache?.putEntity(b, ContactsModel.KIND_COMPANY_DETAIL, companyId, company, ListCompaniesDataItem.serializer()) } }
        company.mainContactId?.let { id ->
            runCatching { api.getContact(id) }.onSuccess { c -> _state.update { it.copy(mainContact = c) } }.onFailure { if (it is CancellationException) throw it }
        }
        loadActivity(older = false)
        if (admin) loadPortal(logs)
    }

    fun retry() = scope.launch { load() }

    fun loadActivity(older: Boolean) {
        val before = if (older) _state.value.activity.nextBefore ?: return else null
        _state.update { it.copy(activity = if (older) it.activity.copy(loadingOlder = true) else it.activity.copy(loading = true, failed = false)) }
        scope.launch {
            try {
                val a = api.getCompanyActivity(companyId, before)
                _state.update { s ->
                    val items = if (older) s.activity.items.orEmpty() + a.items.filter { n -> s.activity.items.orEmpty().none { it.id == n.id } } else a.items
                    s.copy(activity = ActivityState(items, a.unavailable, a.nextBefore, loading = false))
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(activity = it.activity.copy(loading = false, loadingOlder = false, failed = it.activity.items == null)) }
            }
        }
    }

    private fun loadPortal(logs: Boolean) {
        scope.launch {
            try {
                val people = api.listPortalPeople(companyId)
                val log = if (logs) runCatching { api.listPortalAccessLog(companyId) }.getOrNull() else null
                _state.update { it.copy(portal = PortalState(people, false, log)) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(portal = it.portal.copy(failed = true)) }
            }
        }
    }

    private fun write(block: suspend () -> Unit) {
        if (isOffline()) return run { _notices.tryEmit(CompanyNotice.Offline) }
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _notices.tryEmit(CompanyNotice.Failed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    /** Link a person: "{name} now works at {company}." */
    fun addPerson(contact: ListContactsDataItem) =
        write {
            api.linkCompanyContacts(companyId, sh.liaison.core.contract.LinkCompanyContactsRequest(listOf(contact.id)))
            _notices.tryEmit(CompanyNotice.PersonAdded(contact.name ?: contact.email.orEmpty(), _state.value.company?.name.orEmpty()))
            load()
        }

    suspend fun peopleCandidates(query: String): List<ListContactsDataItem> =
        try {
            api.listContacts(1, 20, query.ifBlank { null }, null, null).data.filter { it.companyId != companyId }
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            emptyList()
        }

    fun invite(name: String, email: String) =
        write {
            val invited = api.invitePortalPerson(companyId, InvitePortalPersonRequest(email = email.trim(), name = name.trim()))
            _notices.tryEmit(CompanyNotice.Invited(invited.name, invited.email))
            loadPortal(portalLogs)
        }

    /** Ends one person's portal access (web "Remove" / "End access" for a person). */
    fun endAccess(person: ListPortalPeopleDataItem) =
        write {
            api.removePortalPerson(companyId, person.userId)
            _notices.tryEmit(CompanyNotice.Removed(person.name))
            loadPortal(portalLogs)
        }

    fun delete() =
        write {
            api.deleteCompany(companyId)
            connection.sessionScope.value?.let { b ->
                withContext(io) {
                    connection.cache?.removeEntity(b, ContactsModel.KIND_COMPANY_DETAIL, companyId)
                    connection.cache?.removeEntity(b, ContactsModel.KIND_COMPANY, companyId)
                }
            }
            _state.update { it.copy(gone = true) }
        }

    suspend fun discussion(): String? =
        try {
            api.openCompanyDiscussion(companyId).threadId
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            null
        }

    fun onRealtime(event: RealtimeEvent) {
        val p = (event as? RealtimeEvent.Event)?.payload ?: return
        if ((p.app != "kernel" && p.app != "contacts") || (p.entity != "company" && p.entity != "contact")) return
        if (p.entity == "company" && p.entityId != null && p.entityId != companyId) return
        reloadJob?.cancel()
        reloadJob = scope.launch {
            delay(ContactsModel.RELOAD_DEBOUNCE_MS)
            load()
        }
    }
}

sealed interface CompanyNotice {
    data object Offline : CompanyNotice
    data object Failed : CompanyNotice
    data class PersonAdded(val name: String, val company: String) : CompanyNotice
    data class Invited(val name: String, val email: String) : CompanyNotice
    data class Removed(val name: String) : CompanyNotice
}
