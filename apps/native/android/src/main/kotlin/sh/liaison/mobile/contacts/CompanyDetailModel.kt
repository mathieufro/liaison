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
import sh.liaison.core.contacts.CompanyDuplicate
import sh.liaison.core.contacts.CompanyDuplicatesClient
import sh.liaison.core.contacts.CompanyMerge
import sh.liaison.core.contacts.CompanyWrite
import sh.liaison.core.contacts.MergeCandidate
import sh.liaison.core.contacts.PortalAdminClient
import sh.liaison.core.contacts.PortalLine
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
    /** The company's sign-in rule: a second step required (true), optional (false), or not read. */
    val signInRequired: Boolean? = null,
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
    /** The companies this one looks like (the duplicate finder's pairs); the panel shows the first. */
    val duplicates: List<CompanyDuplicate> = emptyList(),
    /** The first duplicate as read, for the merge's choice of the company kept and its line. */
    val duplicateOther: ListCompaniesDataItem? = null,
    /** "Merge into" waiting its few seconds with Undo: the company merged away, and the one kept. */
    val holding: Pair<MergeCandidate, MergeCandidate>? = null,
    /** The pair just kept apart, for Undo. */
    val keptApart: CompanyDuplicate? = null,
    /** Set after a merge that kept the other company: the host opens it in place of this one. */
    val mergedInto: String? = null,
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
    private var holdJob: Job? = null
    private val duplicatesClient get() = CompanyDuplicatesClient(api)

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
        loadDuplicates()
    }

    /** The duplicate panel's pairs (web loadCompanyDuplicates); a failure shows no panel. */
    private suspend fun loadDuplicates() {
        val pairs = try {
            duplicatesClient.find()[companyId].orEmpty()
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            return
        }
        val first = pairs.firstOrNull()
        val other = first?.let { d -> runCatching { api.getCompany(d.id) }.onFailure { if (it is CancellationException) throw it }.getOrNull() }
        _state.update { it.copy(duplicates = pairs, duplicateOther = other) }
    }

    /** The company a duplicate merge keeps and the one it merges away (web DuplicatePanel). */
    fun mergePlan(): Pair<MergeCandidate, MergeCandidate>? {
        val s = _state.value
        val here = s.company?.let(MergeCandidate::of) ?: return null
        val dup = s.duplicates.firstOrNull() ?: return null
        val other = s.duplicateOther?.let(MergeCandidate::of)
        val keep = CompanyMerge.survivor(here, other)
        val away = if (keep.id == here.id) (other ?: MergeCandidate(dup.id, dup.name, null, false, 0, null)) else here
        return away to keep
    }

    /** "Merge into": waits [CompanyMerge.HOLD_MS] with Undo, then merges; leaving the page merges nothing. */
    fun startMerge() {
        if (isOffline()) return run { _notices.tryEmit(CompanyNotice.Offline) }
        val plan = mergePlan() ?: return
        if (_state.value.holding != null) return
        _state.update { it.copy(holding = plan, keptApart = null) }
        holdJob = scope.launch {
            delay(CompanyMerge.HOLD_MS)
            merge(plan.first, plan.second)
        }
    }

    fun undoMerge() {
        holdJob?.cancel()
        holdJob = null
        _state.update { it.copy(holding = null) }
    }

    /** "Merge with…": merges this company into [keep] (the page then opens [keep]). */
    fun mergeInto(keep: MergeCandidate, done: () -> Unit) {
        val here = _state.value.company?.let(MergeCandidate::of) ?: return
        if (isOffline()) return run { _notices.tryEmit(CompanyNotice.Offline) }
        scope.launch { if (merge(here, keep)) done() }
    }

    private suspend fun merge(away: MergeCandidate, keep: MergeCandidate): Boolean {
        _state.update { it.copy(busy = true) }
        try {
            when (val w = duplicatesClient.merge(away.id, keep.id)) {
                is CompanyWrite.Pending -> {
                    _notices.tryEmit(CompanyNotice.MergePending)
                    return false
                }
                CompanyWrite.Done -> {
                    _notices.tryEmit(CompanyNotice.Merged(away.name, keep.name))
                    if (keep.id == companyId) {
                        _state.update { it.copy(duplicates = it.duplicates.filterNot { d -> d.id == away.id }, duplicateOther = null) }
                        load()
                    } else {
                        _state.update { it.copy(mergedInto = keep.id) }
                    }
                    return true
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            _notices.tryEmit(CompanyNotice.MergeFailed)
            return false
        } finally {
            _state.update { it.copy(busy = false, holding = null) }
        }
    }

    /** "Merge with…" search: the companies matching [query], this one left out. */
    suspend fun mergeCandidates(query: String): List<MergeCandidate> =
        try {
            duplicatesClient.search(query, companyId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            emptyList()
        }

    /** "Keep them separate" (and its Undo): the pair is no longer suggested. */
    fun keepSeparate(dup: CompanyDuplicate, undo: Boolean = false) {
        if (isOffline()) return run { _notices.tryEmit(CompanyNotice.Offline) }
        scope.launch {
            try {
                when (duplicatesClient.markNotSame(companyId, dup.id, undo)) {
                    is CompanyWrite.Pending -> _notices.tryEmit(CompanyNotice.MergePending)
                    CompanyWrite.Done -> _state.update { s ->
                        if (undo) s.copy(duplicates = listOf(dup) + s.duplicates.filterNot { it.id == dup.id }, keptApart = null)
                        else s.copy(duplicates = s.duplicates.filterNot { it.id == dup.id }, duplicateOther = null, keptApart = dup)
                    }
                }
                if (undo) loadDuplicates()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _notices.tryEmit(CompanyNotice.NotSameFailed)
            }
        }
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
                val signIn = portal.signInRequired(companyId)
                _state.update { it.copy(portal = PortalState(people, false, log, signIn)) }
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

    private val portal get() = PortalAdminClient(api)

    /** A Client portal act (web CompanyPortalSection): the server's answer said as the web says it. */
    private fun portalAct(reloadCompany: Boolean = false, block: suspend () -> PortalLine) =
        write {
            _notices.tryEmit(CompanyNotice.Portal(block()))
            if (reloadCompany) load()
            loadPortal(portalLogs)
        }

    fun invite(name: String, email: String) = portalAct { portal.invite(companyId, name, email) }

    /** Ends one person's portal access (web "Remove", or "Cancel invitation" before they signed in). */
    fun endAccess(person: ListPortalPeopleDataItem) = portalAct { portal.remove(companyId, person.userId, person.name) }

    /** "Reset second step": they set it up again at their next sign-in. */
    fun resetTotp(person: ListPortalPeopleDataItem) = portalAct { portal.resetTotp(companyId, person.userId, person.name) }

    /** The company's sign-in rule: "Require it" / "Make it optional". */
    fun setRequireTotp(require: Boolean) = portalAct { portal.setRequireTotp(companyId, require) }

    /** "End access" for the whole company, with an optional reason. */
    fun endPortal(reason: String) = portalAct(reloadCompany = true) { portal.end(companyId, reason) }

    /** "Give access again" after an end. */
    fun restorePortal() = portalAct(reloadCompany = true) { portal.restore(companyId) }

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
    /** A Client portal act's line (`portal.staff.*`, with its values). */
    data class Portal(val line: PortalLine) : CompanyNotice

    data class Merged(val source: String, val target: String) : CompanyNotice

    data object MergeFailed : CompanyNotice

    data object MergePending : CompanyNotice

    data object NotSameFailed : CompanyNotice
}
