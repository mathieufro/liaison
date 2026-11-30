// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

/**
 * Every way a core call fails. Each carries the call's [traceId] (S31): the same id the
 * request sent as `X-Request-Id`, so an error the app shows is findable in server logs.
 */
sealed class ApiError(message: String, val traceId: String?, cause: Throwable? = null) : Exception(message, cause) {
    /** Any other non-success answer, from the `{error:{code,message}}` envelope when there is one. */
    class Http(
        val status: Int,
        val code: String?,
        val serverMessage: String,
        traceId: String?,
        /**
         * 409 `SOLE_MEMBER` of the account deletion: when deleting the workspace takes
         * effect on this server (`error.workspaceDeletion`); null when the server sent none.
         */
        val workspaceDeletion: WorkspaceDeletionTiming? = null,
        /**
         * The refusal's `error.details`, its text values only (409 `connection_held_by_member`
         * names the member as `memberName`); empty when it has none. Never a secret: the
         * server words refusals without the values sent.
         */
        val details: Map<String, String> = emptyMap(),
    ) : ApiError("HTTP $status${code?.let { " $it" } ?: ""}: $serverMessage", traceId) {
        /** 5xx: the server is failing; show the cached view with the offline indicator. */
        val isServerError: Boolean get() = status >= 500
    }

    /** 426: this app is below the server's minimum (S10); the app shows "Update required". */
    class ClientUpdateRequired(
        val minimum: String?,
        val serverMessage: String,
        traceId: String?,
    ) : ApiError("Client update required (minimum ${minimum ?: "unknown"})", traceId)

    /** 429 with a wait longer than the core retries by itself. */
    class RateLimited(
        val retryAfterSeconds: Long?,
        traceId: String?,
        /** The refusal's `error.code` (`STEP_UP_CODES_EXHAUSTED`: the day's wrong-code ceiling). */
        val code: String? = null,
    ) :
        ApiError("Rate limited${retryAfterSeconds?.let { ", retry after $it s" } ?: ""}", traceId)

    /** No answer: offline, DNS, TLS, timeout. */
    class Offline(traceId: String?, cause: Throwable?) : ApiError("Server unreachable", traceId, cause)

    /** This server has no session on this device, or it just ended (refresh refused, reuse revoked). */
    class SignedOut(traceId: String?) : ApiError("Signed out of this server", traceId)

    /** The server answered without the native token channel (S11): it predates native mode. */
    class ServerUpdateRequired(message: String, traceId: String?) : ApiError(message, traceId)

    /** A success body the contract models could not decode. */
    class Decode(message: String, traceId: String?, cause: Throwable?) : ApiError(message, traceId, cause)
}

/**
 * When deleting a workspace takes effect on a server, as that server states it (never
 * guessed from the host name): the account deletion's SOLE_MEMBER refusal carries it.
 */
sealed interface WorkspaceDeletionTiming {
    /** Closed now, deleted with its data [afterDays] days later (Liaison Cloud). */
    data class Deferred(val afterDays: Int) : WorkspaceDeletionTiming

    /** Deleted at once (a self-hosted server). */
    data object Immediate : WorkspaceDeletionTiming
}
