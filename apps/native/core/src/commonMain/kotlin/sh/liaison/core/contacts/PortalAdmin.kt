// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.contacts

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.EndPortalAccessData
import sh.liaison.core.contract.EndPortalAccessRequest
import sh.liaison.core.contract.InvitePortalPersonRequest
import sh.liaison.core.contract.SetPortalSignInRequest

/**
 * A company page's "Client portal" controls (web CompanyPortalSection): invite someone, remove a
 * person or cancel their invitation, reset a person's second step, the company's sign-in rule
 * (second step required or optional), end everyone's access with an optional reason, and give it
 * again. Every act is a person's tap and the server says what it did: each answer comes back as
 * the web's line ([PortalLine]: a catalog key and its values), never a guess. What the company
 * sees (shares) and the preview stay on the web for now.
 */
class PortalAdminClient(private val api: LiaisonApi) {
    /** Whether this company's people need a second step to sign in, or null when it could not be read. */
    @Throws(CancellationException::class)
    suspend fun signInRequired(companyId: String): Boolean? =
        try {
            api.getPortalSignIn(companyId).required
        } catch (e: ApiError) {
            null
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setRequireTotp(companyId: String, require: Boolean): PortalLine {
        api.setPortalSignIn(companyId, SetPortalSignInRequest(require))
        return PortalLine(if (require) "portal.staff.totpRequired" else "portal.staff.totpOptional")
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun invite(companyId: String, name: String, email: String): PortalLine {
        val r = api.invitePortalPerson(companyId, InvitePortalPersonRequest(email = email.trim(), name = name.trim()))
        return PortalLine("portal.staff.invited", mapOf("name" to r.name, "email" to r.email))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun remove(companyId: String, userId: String, name: String): PortalLine {
        api.removePortalPerson(companyId, userId)
        return PortalLine("portal.staff.removed", mapOf("name" to name))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun resetTotp(companyId: String, userId: String, name: String): PortalLine {
        api.resetPortalPersonTotp(companyId, userId)
        return PortalLine("portal.staff.totpReset", mapOf("name" to name))
    }

    /** Everyone signed out, open links cancelled, shares closed; the reason is optional. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun end(companyId: String, reason: String?): PortalLine = ended(api.endPortalAccess(companyId, EndPortalAccessRequest(reason?.trim()?.ifEmpty { null })))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun restore(companyId: String): PortalLine {
        val r = api.restorePortalAccess(companyId)
        return PortalLine("portal.staff.restored", mapOf("people" to r.people.toString()))
    }

    companion object {
        fun ended(r: EndPortalAccessData): PortalLine =
            PortalLine(
                "portal.staff.ended",
                mapOf("people" to r.signedOut.toString(), "links" to r.cancelledLinks.toString(), "shares" to r.closedShares.toString()),
            )
    }
}

/** What a portal act did, as the web says it: a `portal.staff.*` key and its `{{values}}`. */
data class PortalLine(val key: String, val values: Map<String, String> = emptyMap()) {
    /** The values in the line's order (a platform string with positional placeholders). */
    val args: List<String> get() = values.values.toList()

    /** The line with its values put in a template read from the platform's catalog. */
    fun fill(template: String): String = values.entries.fold(template) { t, (k, v) -> t.replace("{{$k}}", v) }
}
