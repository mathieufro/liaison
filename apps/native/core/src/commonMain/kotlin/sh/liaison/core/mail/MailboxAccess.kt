// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.GetRoleDataMembersItemStatus
import sh.liaison.core.contract.GetUserDimensionGrantsData
import sh.liaison.core.contract.GrantUserDimensionRequest
import sh.liaison.core.contract.ListAdminUsersDataItem

/**
 * One person on an organization mailbox's "Manage access" page. [direct]: granted to the person
 * (the switch); [viaRoles]: the roles that grant it too (named, not switchable here).
 */
data class MailboxAccessRow(
    val userId: String,
    val name: String,
    val email: String,
    val direct: Boolean,
    val viaRoles: List<String>,
    /** Deactivated or suspended: the grant stays visible and editable (`thisTeammateIsDeactivated...`). */
    val inactive: Boolean,
) {
    val hasAccess: Boolean get() = direct || viaRoles.isNotEmpty()
}

/**
 * "Manage access" of an organization-owned mailbox on both apps (the web's dimension grant page
 * filtered to `mail:inbox` = the mailbox): who reads it, directly or through a role, and the
 * switch that grants or revokes it to one person. The values a person holds for other mailboxes
 * are kept: the switch adds or removes only this one.
 */
object MailboxAccess {
    /** The row of [user] for [mailboxId], from their grants. */
    fun row(user: ListAdminUsersDataItem, grants: GetUserDimensionGrantsData, mailboxId: String): MailboxAccessRow {
        val dim = MailAccountsSettings.INBOX_DIMENSION
        val roleNames = user.roles.associate { it.id to it.name }
        val via = grants.derived[dim].orEmpty()
            .filter { mailboxId in it.values || WILDCARD in it.values }
            .map { roleNames[it.roleId] ?: it.roleId }
            .distinct()
        val direct = grants.direct[dim].orEmpty()
        return MailboxAccessRow(
            userId = user.id,
            name = user.name.ifBlank { user.email },
            email = user.email,
            direct = mailboxId in direct || WILDCARD in direct,
            viaRoles = via,
            inactive = user.status != GetRoleDataMembersItemStatus.ACTIVE,
        )
    }

    /** The person's direct `mail:inbox` values after the switch: this mailbox added or removed, the others kept. */
    fun nextValues(grants: GetUserDimensionGrantsData, mailboxId: String, on: Boolean): List<String> {
        val current = grants.direct[MailAccountsSettings.INBOX_DIMENSION].orEmpty()
        return if (on) (current + mailboxId).distinct() else current.filter { it != mailboxId }
    }

    /** The page's order: people with access first, then by name. */
    fun sorted(rows: List<MailboxAccessRow>): List<MailboxAccessRow> =
        rows.sortedWith(compareBy<MailboxAccessRow>({ !it.hasAccess }, { it.name.lowercase() }))

    /** A grant of every value: a switch cannot take one mailbox out of it. */
    const val WILDCARD = "*"
}

/** The reads and writes of "Manage access" (admin roles routes; the server checks the scope). */
class MailboxAccessClient(private val api: LiaisonApi) {
    /** The people of the last [people] read, by id (their roles name the role grants). */
    private val known = mutableMapOf<String, ListAdminUsersDataItem>()

    /** Everyone in the organization with their access to [mailboxId]. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun people(mailboxId: String): List<MailboxAccessRow> {
        val users = mutableListOf<ListAdminUsersDataItem>()
        var page = 1
        while (true) {
            val answer = api.listAdminUsers(page = page.toString(), limit = PAGE_SIZE.toString())
            users += answer.data.filter { u -> users.none { it.id == u.id } }
            val total = answer.meta?.total ?: users.size.toLong()
            if (answer.data.isEmpty() || users.size >= total || page >= MAX_PAGES) break
            page++
        }
        users.forEach { known[it.id] = it }
        val rows = coroutineScope {
            users.chunked(PARALLEL).flatMap { chunk ->
                chunk.map { u -> async { MailboxAccess.row(u, api.getUserDimensionGrants(u.id), mailboxId) } }.awaitAll()
            }
        }
        return MailboxAccess.sorted(rows)
    }

    /**
     * Grants ([on]) or revokes [mailboxId] to [userId] directly, read from the person's grants of
     * now (another admin's change is kept). The person's row after it.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun set(userId: String, mailboxId: String, on: Boolean): MailboxAccessRow {
        val user = requireNotNull(known[userId]) { "person $userId is not on the page: read people() first" }
        val dim = MailAccountsSettings.INBOX_DIMENSION
        val next = MailboxAccess.nextValues(api.getUserDimensionGrants(user.id), mailboxId, on)
        if (next.isEmpty()) {
            try {
                api.revokeUserDimension(user.id, dim)
            } catch (e: ApiError.Http) {
                if (e.status != 404) throw e
            }
        } else {
            api.grantUserDimension(user.id, GrantUserDimensionRequest(dim, next))
        }
        return MailboxAccess.row(user, api.getUserDimensionGrants(user.id), mailboxId)
    }

    private companion object {
        const val PAGE_SIZE = 100
        const val MAX_PAGES = 20
        const val PARALLEL = 8
    }
}
