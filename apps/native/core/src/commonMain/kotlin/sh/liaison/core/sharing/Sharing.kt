// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.sharing

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.GetCompanySharingDataDimensionsItemRole
import sh.liaison.core.contract.GetCompanySharingDataDimensionsItem
import sh.liaison.core.contract.GetCompanySharingDataRolesItem
import sh.liaison.core.contract.GetCompanySharingDataUsersItem
import sh.liaison.core.contract.ListCompaniesDataItemOrgAccess
import sh.liaison.core.contract.SetCompanySharingRequest
import sh.liaison.core.contract.SetCompanySharingRequestDimensionsItem
import sh.liaison.core.contract.SetCompanySharingRequestRolesItem
import sh.liaison.core.contract.SetCompanySharingRequestUsersItem
import sh.liaison.core.contract.SetDashboardTableSharingRequest
import sh.liaison.core.contract.SetDashboardTableSharingRequestRolesItem
import sh.liaison.core.contract.SetDashboardTableSharingRequestUsersItem
import sh.liaison.core.contract.SetKnowledgeDocumentSharingRequest
import sh.liaison.core.contract.SetKnowledgeDocumentSharingRequestRoleSharesItem
import sh.liaison.core.contract.SetKnowledgeDocumentSharingRequestSharesItem

/** What a share sheet shares: each has its own routes and general-access options (web callers of `ShareDialog`). */
enum class ShareResource { KNOWLEDGE_DOCUMENT, DASHBOARD, DASHBOARD_TABLE, CONTACT, COMPANY }

enum class ShareRole(val wire: String) { VIEWER("viewer"), EDITOR("editor") }

/** Who in the organization has access without being named. */
enum class OrgAccess(val wire: String) { NONE("none"), VIEWER("viewer"), EDITOR("editor") }

/**
 * One choice of "General access": an [orgAccess] and, for knowledge, a [variant] (its
 * `editScope`, e.g. `clevel`: everyone views, only that scope edits). [label] and [hint]
 * are the web's i18n keys, which the native catalogs carry.
 */
data class GeneralAccessOption(val key: String, val orgAccess: OrgAccess, val variant: String?, val label: String, val hint: String)

data class UserShare(val userId: String, val role: ShareRole, val name: String? = null)

data class RoleShare(val roleId: String, val role: ShareRole, val name: String? = null)

/**
 * A grant to everyone holding a dimension value (web `DimensionShare`), e.g. a shared
 * mailbox's members for the senders found in it. [name] is the mailbox's name when known.
 */
data class DimensionShare(val key: String, val value: String, val role: ShareRole, val name: String? = null)

/** How a dimension grant reads under "Also shared with" (web `describeDimension`). */
sealed interface DimensionLabel {
    /** `contacts.sharing.mailboxMembers`: "Everyone with access to {name}". */
    data class Mailbox(val name: String) : DimensionLabel

    /** `contacts.sharing.sharedMailboxMembers`: the mailbox's name is not readable. */
    data object SharedMailbox : DimensionLabel

    /** Any other grant, as the web writes it: `key = value`. */
    data class Raw(val text: String) : DimensionLabel
}

data class ShareMember(val userId: String, val name: String, val email: String)

data class ShareRoleTarget(val roleId: String, val name: String, val memberCount: Long)

/** A resource's sharing as loaded, and as the sheet edits it before Done. */
data class ShareState(
    val orgAccess: OrgAccess,
    val variant: String?,
    val users: List<UserShare>,
    val roles: List<RoleShare>,
    /** False: the person may see who has access but not change it (the owner-only line). */
    val canManage: Boolean,
    val ownerName: String? = null,
    val ownerUserId: String? = null,
    /** Dimension grants (contacts and companies): kept on save, removable by a manager. */
    val dimensions: List<DimensionShare> = emptyList(),
)

/**
 * The share sheet's edits (web `ShareDialog`): add people and roles (as Viewer), set
 * Viewer / Editor, remove, pick the general access. Every edit is refused when the
 * person may not manage the sharing. [toSave] is the WHOLE sharing (one set-style PUT:
 * a retry after a failure resends the same full sharing, never a partial one).
 */
data class ShareDraft(val loaded: ShareState, val current: ShareState = loaded) {
    val changed: Boolean get() = current != loaded
    val canManage: Boolean get() = loaded.canManage

    fun addPerson(userId: String): ShareDraft = edit { s ->
        if (s.users.any { it.userId == userId }) s else s.copy(users = s.users + UserShare(userId, ShareRole.VIEWER))
    }

    fun setPersonRole(userId: String, role: ShareRole): ShareDraft = edit { s -> s.copy(users = s.users.map { if (it.userId == userId) it.copy(role = role) else it }) }

    fun removePerson(userId: String): ShareDraft = edit { s -> s.copy(users = s.users.filterNot { it.userId == userId }) }

    fun addRole(roleId: String): ShareDraft = edit { s ->
        if (s.roles.any { it.roleId == roleId }) s else s.copy(roles = s.roles + RoleShare(roleId, ShareRole.VIEWER))
    }

    fun setRoleRole(roleId: String, role: ShareRole): ShareDraft = edit { s -> s.copy(roles = s.roles.map { if (it.roleId == roleId) it.copy(role = role) else it }) }

    fun removeRole(roleId: String): ShareDraft = edit { s -> s.copy(roles = s.roles.filterNot { it.roleId == roleId }) }

    fun removeDimension(key: String, value: String): ShareDraft = edit { s -> s.copy(dimensions = s.dimensions.filterNot { it.key == key && it.value == value }) }

    fun setGeneral(option: GeneralAccessOption): ShareDraft = edit { s -> s.copy(orgAccess = option.orgAccess, variant = option.variant) }

    /** The option the current general access is (an unknown variant: none of them). */
    fun selected(options: List<GeneralAccessOption>): GeneralAccessOption? =
        options.firstOrNull { it.orgAccess == current.orgAccess && it.variant == current.variant }

    /** The people "Add people…" offers: not added yet, not the person sharing, matching [query] by name or email. */
    fun availableMembers(members: List<ShareMember>, query: String, selfId: String?): List<ShareMember> {
        val shared = current.users.map { it.userId }.toSet()
        val q = query.trim().lowercase()
        return members.filter { m ->
            m.userId !in shared && m.userId != selfId && (q.isEmpty() || m.name.lowercase().contains(q) || m.email.lowercase().contains(q))
        }
    }

    fun availableRoles(roles: List<ShareRoleTarget>, query: String): List<ShareRoleTarget> {
        val shared = current.roles.map { it.roleId }.toSet()
        val q = query.trim().lowercase()
        return roles.filter { r -> r.roleId !in shared && (q.isEmpty() || r.name.lowercase().contains(q)) }
    }

    private fun edit(f: (ShareState) -> ShareState): ShareDraft = if (!canManage) this else copy(current = f(current))

    companion object {
        /**
         * The name to show for a person with access: the member list's, else the one the
         * sharing carried; null when neither knows it (the app shows a neutral label, never the id).
         */
        fun personName(share: UserShare, members: List<ShareMember>): String? =
            members.firstOrNull { it.userId == share.userId }?.name?.takeIf { it.isNotBlank() } ?: share.name?.takeIf { it.isNotBlank() }

        /**
         * The "Also shared with" line of a dimension grant: a contact's mailbox grant names
         * the mailbox (or a neutral line when its name is not readable); a company's, and any
         * other key, read `key = value` as on the web.
         */
        fun dimensionLabel(resource: ShareResource, share: DimensionShare): DimensionLabel =
            if (resource == ShareResource.CONTACT && share.key == MAILBOX_DIMENSION) {
                share.name?.takeIf { it.isNotBlank() }?.let { DimensionLabel.Mailbox(it) } ?: DimensionLabel.SharedMailbox
            } else {
                DimensionLabel.Raw("${share.key} = ${share.value}")
            }

        /** The dimension a shared mailbox's grants use. */
        const val MAILBOX_DIMENSION: String = "mail:inbox"

        fun roleName(share: RoleShare, roles: List<ShareRoleTarget>): String? =
            roles.firstOrNull { it.roleId == share.roleId }?.name?.takeIf { it.isNotBlank() } ?: share.name?.takeIf { it.isNotBlank() }
    }
}

object ShareOptions {
    private val KNOWLEDGE = listOf(
        GeneralAccessOption("none", OrgAccess.NONE, null, "knowledge.access.restricted", "knowledge.access.restrictedHint"),
        GeneralAccessOption("viewer", OrgAccess.VIEWER, null, "knowledge.access.orgView", "knowledge.access.orgViewHint"),
        GeneralAccessOption("editor", OrgAccess.EDITOR, null, "knowledge.access.orgEdit", "knowledge.access.orgEditHint"),
        GeneralAccessOption("clevel", OrgAccess.VIEWER, "clevel", "knowledge.access.clevel", "knowledge.access.clevelHint"),
    )
    private val DASHBOARD = listOf(
        GeneralAccessOption("none", OrgAccess.NONE, null, "kernel.dashboards.sharing.restricted", "kernel.dashboards.sharing.restrictedHint"),
        GeneralAccessOption("viewer", OrgAccess.VIEWER, null, "kernel.dashboards.sharing.orgView", "kernel.dashboards.sharing.orgViewHint"),
        GeneralAccessOption("editor", OrgAccess.EDITOR, null, "kernel.dashboards.sharing.orgEdit", "kernel.dashboards.sharing.orgEditHint"),
    )
    private val TABLE = listOf(
        GeneralAccessOption("none", OrgAccess.NONE, null, "kernel.dashboards.tables.access.none", "kernel.dashboards.sharing.restrictedHint"),
        GeneralAccessOption("viewer", OrgAccess.VIEWER, null, "kernel.dashboards.tables.access.viewer", "kernel.dashboards.sharing.orgViewHint"),
        GeneralAccessOption("editor", OrgAccess.EDITOR, null, "kernel.dashboards.tables.access.editor", "kernel.dashboards.sharing.orgEditHint"),
    )
    private val CONTACTS = listOf(
        GeneralAccessOption("none", OrgAccess.NONE, null, "contacts.sharing.private", "contacts.sharing.privateHint"),
        GeneralAccessOption("viewer", OrgAccess.VIEWER, null, "contacts.sharing.orgView", "contacts.sharing.orgViewHint"),
        GeneralAccessOption("editor", OrgAccess.EDITOR, null, "contacts.sharing.orgEdit", "contacts.sharing.orgEditHint"),
    )

    fun of(resource: ShareResource): List<GeneralAccessOption> = when (resource) {
        ShareResource.KNOWLEDGE_DOCUMENT -> KNOWLEDGE
        ShareResource.DASHBOARD -> DASHBOARD
        ShareResource.DASHBOARD_TABLE -> TABLE
        ShareResource.CONTACT, ShareResource.COMPANY -> CONTACTS
    }
}

/**
 * Loads and saves a resource's sharing over its own routes (`GET|PUT .../sharing`), and the
 * people and roles to pick from (`/api/knowledge/{members,roles}` for knowledge,
 * `/api/sharing/{members,roles}` otherwise). [save] sends the whole sharing (set-style),
 * a contact's or company's dimension grants included.
 */
class SharingClient(private val api: LiaisonApi) {
    @Throws(ApiError::class, CancellationException::class)
    suspend fun load(resource: ShareResource, id: String): ShareState = when (resource) {
        ShareResource.KNOWLEDGE_DOCUMENT -> api.getKnowledgeDocumentSharing(id).let { s ->
            ShareState(
                orgAccess = org(s.orgAccess),
                variant = s.editScope,
                users = s.shares.map { UserShare(it.userId, role(it.role)) },
                roles = s.roleShares.orEmpty().map { RoleShare(it.roleId, role(it.role)) },
                canManage = true,
            )
        }
        ShareResource.DASHBOARD, ShareResource.DASHBOARD_TABLE -> (if (resource == ShareResource.DASHBOARD) api.getDashboardSharing(id) else api.getDashboardTableSharing(id)).let { s ->
            ShareState(
                orgAccess = org(s.orgAccess),
                variant = null,
                users = s.users.map { UserShare(it.userId, role(it.role), it.name) },
                roles = s.roles.map { RoleShare(it.roleId, role(it.role), it.name) },
                canManage = s.canManage,
                ownerName = s.ownerName,
                ownerUserId = s.ownerUserId,
            )
        }
        ShareResource.CONTACT -> api.getContactSharing(id).let { s ->
            people(s.orgAccess, s.users, s.roles, s.dimensions, s.canManage, s.ownerUserId, mailboxNames())
        }
        ShareResource.COMPANY -> api.getCompanySharing(id).let { s ->
            people(s.orgAccess, s.users, s.roles, s.dimensions, s.canManage, s.createdBy, emptyMap())
        }
    }

    private fun people(
        orgAccess: ListCompaniesDataItemOrgAccess,
        users: List<GetCompanySharingDataUsersItem>,
        roles: List<GetCompanySharingDataRolesItem>,
        dimensions: List<GetCompanySharingDataDimensionsItem>,
        canManage: Boolean,
        ownerUserId: String?,
        mailboxes: Map<String, String>,
    ) = ShareState(
        orgAccess = org(orgAccess),
        variant = null,
        users = users.map { UserShare(it.userId, role(it.role)) },
        roles = roles.map { RoleShare(it.roleId, role(it.role)) },
        canManage = canManage,
        ownerUserId = ownerUserId,
        dimensions = dimensions.map { DimensionShare(it.key, it.value, role(it.role), if (it.key == ShareDraft.MAILBOX_DIMENSION) mailboxes[it.value] else null) },
    )

    /** The mailboxes' names for a contact's mailbox grants; a reader without the mail app gets none. */
    private suspend fun mailboxNames(): Map<String, String> =
        try {
            api.listMailAccounts().associate { it.id to (it.displayName?.takeIf { n -> n.isNotBlank() } ?: it.emailAddress) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            emptyMap()
        }

    /** Saves [state] whole; answers the sharing as the server stored it. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun save(resource: ShareResource, id: String, state: ShareState): ShareState {
        when (resource) {
            ShareResource.KNOWLEDGE_DOCUMENT -> api.setKnowledgeDocumentSharing(
                id,
                SetKnowledgeDocumentSharingRequest(
                    editScope = state.variant,
                    orgAccess = wire(state.orgAccess),
                    roleShares = state.roles.map { SetKnowledgeDocumentSharingRequestRoleSharesItem(wire(it.role), it.roleId) },
                    shares = state.users.map { SetKnowledgeDocumentSharingRequestSharesItem(wire(it.role), it.userId) },
                ),
            )
            ShareResource.DASHBOARD, ShareResource.DASHBOARD_TABLE -> {
                val body = SetDashboardTableSharingRequest(
                    orgAccess = wire(state.orgAccess),
                    roles = state.roles.map { SetDashboardTableSharingRequestRolesItem(wire(it.role), it.roleId) },
                    users = state.users.map { SetDashboardTableSharingRequestUsersItem(wire(it.role), it.userId) },
                )
                if (resource == ShareResource.DASHBOARD) api.setDashboardSharing(id, body) else api.setDashboardTableSharing(id, body)
            }
            ShareResource.CONTACT, ShareResource.COMPANY -> {
                val body = SetCompanySharingRequest(
                    dimensions = state.dimensions.map { SetCompanySharingRequestDimensionsItem(it.key, wire(it.role), it.value) },
                    orgAccess = wire(state.orgAccess),
                    roles = state.roles.map { SetCompanySharingRequestRolesItem(wire(it.role), it.roleId) },
                    users = state.users.map { SetCompanySharingRequestUsersItem(wire(it.role), it.userId) },
                )
                if (resource == ShareResource.CONTACT) api.setContactSharing(id, body) else api.setCompanySharing(id, body)
            }
        }
        return load(resource, id)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun members(resource: ShareResource): List<ShareMember> =
        (if (resource == ShareResource.KNOWLEDGE_DOCUMENT) api.listKnowledgeShareMembers() else api.listShareMembers()).map { ShareMember(it.userId, it.name, it.email) }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun roles(resource: ShareResource): List<ShareRoleTarget> =
        (if (resource == ShareResource.KNOWLEDGE_DOCUMENT) api.listKnowledgeShareRoles() else api.listShareRoles()).map { ShareRoleTarget(it.roleId, it.name, it.memberCount) }

    companion object {
        /** A load refused with 403/404: "You don't have permission to change sharing". */
        fun isForbidden(error: Throwable): Boolean = error is ApiError.Http && (error.status == 403 || error.status == 404)

        internal fun org(a: ListCompaniesDataItemOrgAccess): OrgAccess = when (a) {
            ListCompaniesDataItemOrgAccess.VIEWER -> OrgAccess.VIEWER
            ListCompaniesDataItemOrgAccess.EDITOR -> OrgAccess.EDITOR
            else -> OrgAccess.NONE
        }

        internal fun role(r: GetCompanySharingDataDimensionsItemRole): ShareRole =
            if (r == GetCompanySharingDataDimensionsItemRole.EDITOR) ShareRole.EDITOR else ShareRole.VIEWER

        internal fun wire(a: OrgAccess): ListCompaniesDataItemOrgAccess = when (a) {
            OrgAccess.NONE -> ListCompaniesDataItemOrgAccess.NONE
            OrgAccess.VIEWER -> ListCompaniesDataItemOrgAccess.VIEWER
            OrgAccess.EDITOR -> ListCompaniesDataItemOrgAccess.EDITOR
        }

        internal fun wire(r: ShareRole): GetCompanySharingDataDimensionsItemRole =
            if (r == ShareRole.EDITOR) GetCompanySharingDataDimensionsItemRole.EDITOR else GetCompanySharingDataDimensionsItemRole.VIEWER
    }
}
