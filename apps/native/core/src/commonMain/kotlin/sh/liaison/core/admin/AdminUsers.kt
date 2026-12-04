// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.admin

import kotlinx.serialization.Serializable
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.GetRoleDataMembersItemStatus
import sh.liaison.core.contract.ListAdminUsersDataItem

/** The two views of the people list (web AdminUsers): real accounts, or import placeholders. */
enum class UsersView(val wire: String?) {
    PEOPLE(null),
    IMPORTED("imported"),
}

/** A person's status chip: the catalog key of its word (`kernel.settingsUi.userStatus.<x>`). */
enum class UserStatus(val key: String) {
    ACTIVE("kernel.settingsUi.userStatus.active"),
    SUSPENDED("kernel.settingsUi.userStatus.suspended"),
    DEACTIVATED("kernel.settingsUi.userStatus.deactivated"),
    IMPORTED("kernel.settingsUi.userStatus.imported"),
    ;

    companion object {
        /** An import placeholder reads Imported whatever its stored status (it cannot sign in). */
        fun of(status: GetRoleDataMembersItemStatus, email: String): UserStatus = when {
            ImportPlaceholder.isPlaceholder(email) -> IMPORTED
            status == GetRoleDataMembersItemStatus.SUSPENDED -> SUSPENDED
            status == GetRoleDataMembersItemStatus.DEACTIVATED -> DEACTIVATED
            else -> ACTIVE
        }
    }
}

/** `@liaison/shared` isImportPlaceholderEmail: the reserved domain import placeholders carry. */
object ImportPlaceholder {
    private const val DOMAIN = "@import.invalid"

    fun isPlaceholder(email: String): Boolean = email.trim().lowercase().endsWith(DOMAIN)

    /** Reactivation is offered to real people only, never to an import placeholder. */
    fun canReactivate(row: ListAdminUsersDataItem): Boolean =
        row.status == GetRoleDataMembersItemStatus.DEACTIVATED && !isPlaceholder(row.email)
}

/**
 * The people list as loaded so far (checklist 4, S21): the server pages it (active first,
 * then by name) and reports the total, so the list says how many are not loaded yet and
 * "Load more" reaches the last person. Never presented as complete while [hasMore].
 */
@Serializable
data class PeoplePage(
    val rows: List<ListAdminUsersDataItem> = emptyList(),
    val total: Long = 0,
    /** The last page read (1-based); 0 before the first. */
    val page: Int = 0,
) {
    val hasMore: Boolean get() = rows.size < total

    /** [rows] plus the next page's rows (an id already listed keeps its first place). */
    fun plus(next: List<ListAdminUsersDataItem>, total: Long, page: Int): PeoplePage {
        val seen = rows.mapTo(HashSet()) { it.id }
        // A page shorter than asked ends the list even when the total said more (rows left meanwhile).
        val fresh = next.filter { seen.add(it.id) }
        val end = if (next.isEmpty()) rows.size.toLong() + fresh.size else total
        return PeoplePage(rows + fresh, end, page)
    }

    /** The rows whose name or email holds [query] (case and accent insensitive), over what is loaded. */
    fun matching(query: String): List<ListAdminUsersDataItem> {
        val q = fold(query.trim())
        if (q.isEmpty()) return rows
        return rows.filter { fold(it.name).contains(q) || fold(it.email).contains(q) }
    }

    companion object {
        const val PAGE_SIZE = 100

        internal fun fold(s: String): String = buildString(s.length) {
            for (c in s.lowercase()) append(ACCENTS[c] ?: c)
        }

        private val ACCENTS: Map<Char, Char> = buildMap {
            "àáâãäå".forEach { put(it, 'a') }
            "çć".forEach { put(it, 'c') }
            "èéêë".forEach { put(it, 'e') }
            "ìíîï".forEach { put(it, 'i') }
            "ñ".forEach { put(it, 'n') }
            "òóôõöø".forEach { put(it, 'o') }
            "ùúûü".forEach { put(it, 'u') }
            "ýÿ".forEach { put(it, 'y') }
        }
    }
}

/** What stops an invite before sending (web AdminUsers.handleInvite), as catalog keys. */
enum class InviteProblem(val key: String) {
    NO_EMAIL("kernel.settingsUi.pleaseEnterAnEmailAddress"),
    BAD_EMAIL("kernel.settingsUi.pleaseEnterAValidEmailAddress"),
    NO_ROLE("kernel.settingsUi.pleaseSelectARole"),
}

/** The Invite user form. */
data class InviteDraft(val email: String = "", val roleId: String? = null) {
    /** The first thing that stops a send, or null. */
    fun problem(): InviteProblem? {
        val e = email.trim()
        return when {
            e.isEmpty() -> InviteProblem.NO_EMAIL
            !EMAIL.matches(e) -> InviteProblem.BAD_EMAIL
            roleId.isNullOrEmpty() -> InviteProblem.NO_ROLE
            else -> null
        }
    }

    /** The request key's payload: the same email and role after a lost answer reuse the key. */
    val payload: String get() = "${email.trim().lowercase()}|$roleId"

    companion object {
        private val EMAIL = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")
    }
}

/** How an invite ended. */
sealed interface InviteOutcome {
    /** Sent: "Invitation sent to {email}". */
    data class Sent(val email: String) : InviteOutcome

    /** The address is a member already: "View existing user" (when the server named them). */
    data class Exists(val message: String, val existingUserId: String?) : InviteOutcome

    /** The role grants more than the admin holds (403): "You can't assign a role that grants more…". */
    data object Outranked : InviteOutcome

    /** Any other refusal, with the server's own words (seat cap, portal user, pending invite). */
    data class Refused(val code: String?, val message: String) : InviteOutcome
}

/**
 * How a deactivation ended: done, refused with the server's words (the last admin), or
 * the one question: who takes over the companies and open deals the person manages.
 */
sealed interface DeactivateOutcome {
    data object Done : DeactivateOutcome

    /** 409 `accounts_to_required`: ask who takes them over (a person, or nobody), then send again. */
    data class AskAccountsTo(val companies: Int, val deals: Int) : DeactivateOutcome

    /** 409 `last_admin` and any other refusal: shown as the server words it. */
    data class Refused(val code: String?, val message: String) : DeactivateOutcome

    companion object {
        internal fun of(e: ApiError.Http): DeactivateOutcome {
            if (e.status == 409 && e.code == "accounts_to_required") {
                val companies = COMPANIES.find(e.serverMessage)?.let { wordCount(it.groupValues[1]) } ?: 0
                val deals = DEALS.find(e.serverMessage)?.let { wordCount(it.groupValues[1]) } ?: 0
                // A question the server asked always has something to hand over.
                return AskAccountsTo(if (companies == 0 && deals == 0) 1 else companies, deals)
            }
            return Refused(e.code, e.serverMessage)
        }

        private val COMPANIES = Regex("manages (\\d+|one|a) compan")
        private val DEALS = Regex("owns (\\d+|one|an?) open deal")

        private fun wordCount(w: String): Int = w.toIntOrNull() ?: 1
    }
}

/** The deactivation's answer to "who takes them over": a person's id, or nobody. */
sealed interface AccountsTo {
    data class Person(val userId: String) : AccountsTo

    data object Nobody : AccountsTo
}
