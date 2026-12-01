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
import sh.liaison.core.contract.AddTrustedSenderRequest
import sh.liaison.core.contract.ListAdminUsersDataItemRolesItem
import sh.liaison.core.contract.GetContactSharingData
import sh.liaison.core.contract.ListCompaniesDataItemOrgAccess
import sh.liaison.core.contract.SetCompanySharingRequest
import sh.liaison.core.contract.SetCompanySharingRequestDimensionsItem
import sh.liaison.core.contract.SetCompanySharingRequestRolesItem
import sh.liaison.core.contract.SetCompanySharingRequestUsersItem
import sh.liaison.core.contract.GetCompanyActivityDataItemsItem
import sh.liaison.core.contract.GetCompanyActivityDataUnavailableItem
import sh.liaison.core.contract.ListContactAddressesDataItem
import sh.liaison.core.contract.ListContactAddressesDataItemSource
import sh.liaison.core.contract.ListContactGroupMembersDataItem
import sh.liaison.core.contract.ListContactsDataItem
import sh.liaison.core.contract.ListTrustedSendersDataItem
import sh.liaison.core.contract.ListTrustedSendersDataItemKind
import sh.liaison.core.contract.MarkContactAddressStaleRequest
import sh.liaison.core.contract.MergeContactsRequest
import sh.liaison.core.contract.MergeContactsRequestResolvedFields
import sh.liaison.core.contract.UpdateContactRequest
import sh.liaison.core.contract.VerifyContactAddressRequest
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.server.ServerConnection

/** The timeline of a contact or a company: newest first, paged back with `before`. */
data class ActivityState(
    val items: List<GetCompanyActivityDataItemsItem>? = null,
    val unavailable: List<GetCompanyActivityDataUnavailableItem> = emptyList(),
    val nextBefore: String? = null,
    val loading: Boolean = true,
    val failed: Boolean = false,
    val loadingOlder: Boolean = false,
)

data class ContactDetailState(
    val contact: ListContactGroupMembersDataItem? = null,
    val loading: Boolean = true,
    val notFound: Boolean = false,
    val failed: Boolean = false,
    val fromCache: Boolean = false,
    val addresses: List<ListContactAddressesDataItem>? = null,
    val canEditAddresses: Boolean = false,
    val groups: List<ListAdminUsersDataItemRolesItem> = emptyList(),
    val trusted: List<ListTrustedSendersDataItem> = emptyList(),
    val activity: ActivityState = ActivityState(),
    /** A write is on its way: one at a time. */
    val busy: Boolean = false,
    /** Deleted or merged away: the screen goes back. */
    val gone: Boolean = false,
)

/**
 * One contact (web ContactDetail + contact-detail-store): identity, addresses (verify, mark
 * stale, archive), groups, trusted sender, activity, discussion, merge and delete. Read from
 * the device cache first; realtime contact events reload it. Writes are refused offline,
 * one at a time, and never queued.
 */
class ContactDetailModel(
    val contactId: String,
    private val connection: ServerConnection,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val isOffline: () -> Boolean,
) {
    private val api get() = connection.api
    private val _state = MutableStateFlow(ContactDetailState())
    val state: StateFlow<ContactDetailState> = _state.asStateFlow()
    private val _notices = MutableSharedFlow<ContactsNotice>(extraBufferCapacity = 8)
    val notices: SharedFlow<ContactsNotice> = _notices.asSharedFlow()
    private var reloadJob: Job? = null

    fun open() {
        scope.launch {
            val bound = connection.sessionScope.value
            if (bound != null && _state.value.contact == null) {
                val cached = withContext(io) { connection.cache?.entity(bound, ContactsModel.KIND_CONTACT_DETAIL, contactId, ListContactGroupMembersDataItem.serializer()) }
                if (cached != null) _state.update { it.copy(contact = cached, fromCache = true) }
            }
            load()
        }
    }

    private suspend fun load() {
        _state.update { it.copy(loading = true, failed = false) }
        try {
            val contact = api.getContact(contactId)
            _state.update { it.copy(contact = contact, loading = false, notFound = false, fromCache = false) }
            connection.sessionScope.value?.let { b -> withContext(io) { connection.cache?.putEntity(b, ContactsModel.KIND_CONTACT_DETAIL, contactId, contact, ListContactGroupMembersDataItem.serializer()) } }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            val gone = e is ApiError.Http && (e.status == 404 || e.status == 403)
            if (gone) connection.sessionScope.value?.let { b -> withContext(io) { connection.cache?.removeEntity(b, ContactsModel.KIND_CONTACT_DETAIL, contactId) } }
            _state.update { it.copy(loading = false, notFound = gone, failed = !gone && it.contact == null, contact = if (gone) null else it.contact) }
            return
        }
        loadParts()
    }

    private suspend fun loadParts() {
        runCatching { api.listContactAddresses(contactId) }.onSuccess { a -> _state.update { it.copy(addresses = a.data, canEditAddresses = a.meta?.canEdit == true) } }
            .onFailure { if (it is CancellationException) throw it }
        runCatching { api.listGroupsOfContact(contactId) }.onSuccess { g -> _state.update { it.copy(groups = g) } }
            .onFailure { if (it is CancellationException) throw it }
        runCatching { api.listTrustedSenders() }.onSuccess { t -> _state.update { it.copy(trusted = t) } }
            .onFailure { if (it is CancellationException) throw it }
        loadActivity(older = false)
    }

    fun retry() = scope.launch { load() }

    fun loadActivity(older: Boolean) {
        val before = if (older) _state.value.activity.nextBefore ?: return else null
        _state.update { it.copy(activity = if (older) it.activity.copy(loadingOlder = true) else it.activity.copy(loading = true, failed = false)) }
        scope.launch {
            try {
                val a = api.getContactActivity(contactId, before)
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


    // ---- writes ----------------------------------------------------------------------------

    /** One write at a time, never offline; [after] runs on success. */
    private fun write(block: suspend () -> Unit, after: suspend () -> Unit = {}) {
        if (isOffline()) return run { _notices.tryEmit(ContactsNotice.Offline) }
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                block()
                after()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _notices.tryEmit(ContactsNotice.Failed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun updateIdentity(name: String?, phone: String?, company: String?, done: () -> Unit) =
        write({
            val c = api.updateContact(contactId, UpdateContactRequest(name = name?.trim(), phone = phone?.trim(), company = company?.trim()))
            _state.update { it.copy(contact = c) }
        }, after = { done() })

    fun verifyAddress(addressId: String, source: ListContactAddressesDataItemSource, note: String?) =
        write({
            val a = api.verifyContactAddress(contactId, addressId, VerifyContactAddressRequest(note = note?.trim()?.ifBlank { null }, source = source))
            replaceAddress(a)
        })

    fun setAddressStale(addressId: String, stale: Boolean) =
        write({ replaceAddress(api.markContactAddressStale(contactId, addressId, MarkContactAddressStaleRequest(stale))) })

    fun archiveAddress(addressId: String) =
        write({
            api.archiveContactAddress(contactId, addressId)
            _state.update { s -> s.copy(addresses = s.addresses?.filterNot { it.id == addressId }) }
        })

    private fun replaceAddress(a: ListContactAddressesDataItem) =
        _state.update { s -> s.copy(addresses = s.addresses?.map { if (it.id == a.id) a else it }) }

    /** Trust the contact's address, or its whole domain; or remove the trust that covers it. */
    fun trust(domain: Boolean) {
        val email = _state.value.contact?.email ?: return
        val value = if (domain) email.substringAfter('@') else email
        write({
            val added = api.addTrustedSender(AddTrustedSenderRequest(if (domain) ListTrustedSendersDataItemKind.DOMAIN else ListTrustedSendersDataItemKind.ADDRESS, value))
            _state.update { it.copy(trusted = it.trusted + added) }
        })
    }

    fun untrust(entry: ListTrustedSendersDataItem) =
        write({
            api.removeTrustedSender(entry.id)
            _state.update { s -> s.copy(trusted = s.trusted.filterNot { it.id == entry.id }) }
        })

    /** The contact's sharing, for the Share sheet (null: not readable). */
    suspend fun sharing(): GetContactSharingData? =
        try {
            api.getContactSharing(contactId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            null
        }

    /** Sets who in the organization sees it; the people, roles and dimensions it is shared with stay. */
    fun setOrgAccess(current: GetContactSharingData, access: ListCompaniesDataItemOrgAccess, done: () -> Unit) =
        write({
            api.setContactSharing(
                contactId,
                SetCompanySharingRequest(
                    dimensions = current.dimensions.map { SetCompanySharingRequestDimensionsItem(it.key, it.role, it.value) },
                    orgAccess = access,
                    roles = current.roles.map { SetCompanySharingRequestRolesItem(it.role, it.roleId) },
                    users = current.users.map { SetCompanySharingRequestUsersItem(it.role, it.userId) },
                ),
            )
            _state.update { s -> s.copy(contact = s.contact?.copy(orgAccess = access)) }
        }, after = { done() })

    fun delete() =
        write({
            api.deleteContact(contactId)
            forget()
            _state.update { it.copy(gone = true) }
        })

    /** Merge [sourceId] into this contact (the survivor), with the fields picked on the compare screen. */
    fun merge(sourceId: String, fields: MergeContactsRequestResolvedFields?, done: () -> Unit) =
        write({
            val merged = api.mergeContacts(MergeContactsRequest(resolvedFields = fields, sourceId = sourceId, targetId = contactId))
            _state.update { it.copy(contact = merged.contact) }
            connection.sessionScope.value?.let { b -> withContext(io) { connection.cache?.removeEntity(b, ContactsModel.KIND_CONTACT, sourceId) } }
        }, after = { done() })

    /** Candidates for a merge: other contacts matching [query]. */
    suspend fun mergeCandidates(query: String): List<ListContactsDataItem> =
        try {
            api.listContacts(1, 20, query.ifBlank { null }, "all", null).data.filter { it.id != contactId }
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            emptyList()
        }

    suspend fun contact(id: String): ListContactGroupMembersDataItem? =
        try {
            api.getContact(id)
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            null
        }

    /** The discussion thread (created the first time), or null when it could not be opened. */
    suspend fun discussion(): String? =
        try {
            api.openContactDiscussion(contactId).threadId
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            null
        }

    private suspend fun forget() {
        connection.sessionScope.value?.let { b ->
            withContext(io) {
                connection.cache?.removeEntity(b, ContactsModel.KIND_CONTACT_DETAIL, contactId)
                connection.cache?.removeEntity(b, ContactsModel.KIND_CONTACT, contactId)
            }
        }
    }

    fun onRealtime(event: RealtimeEvent) {
        val p = (event as? RealtimeEvent.Event)?.payload ?: return
        if ((p.app != "kernel" && p.app != "contacts") || p.entity != "contact") return
        if (p.entityId != null && p.entityId != contactId) return
        reloadJob?.cancel()
        reloadJob = scope.launch {
            delay(ContactsModel.RELOAD_DEBOUNCE_MS)
            load()
        }
    }
}
