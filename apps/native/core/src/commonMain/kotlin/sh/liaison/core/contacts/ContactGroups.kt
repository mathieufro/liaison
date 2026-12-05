// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.contacts

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.AddContactGroupMembersData
import sh.liaison.core.contract.AddContactGroupMembersRequest

/**
 * "Add to group" on a contact's page (web AddToGroupMenu): the groups the contact is in show
 * ticked, and a tick takes the contact out of that group (`POST /api/contacts/groups/:id/members/remove`);
 * any other group adds it (`.../members`). The web has no group rename, delete or member list.
 */
class ContactGroupsClient(private val api: LiaisonApi) {
    /** [contactIds] leave [groupId] when [isMember], else join it; the server says how many changed. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun toggle(contactIds: List<String>, groupId: String, isMember: Boolean): AddContactGroupMembersData {
        val body = AddContactGroupMembersRequest(contactIds)
        return if (isMember) api.removeContactGroupMembers(groupId, body) else api.addContactGroupMembers(groupId, body)
    }
}
