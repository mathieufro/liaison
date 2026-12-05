// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ConfirmPasswordResetRequest
import sh.liaison.core.contract.DeleteAccountRequest
import sh.liaison.core.contract.DeleteWorkspaceAndAccountDataClosed
import sh.liaison.core.contract.DeleteWorkspaceAndAccountDataDeleting
import sh.liaison.core.contract.JoinWithInviteRequest
import sh.liaison.core.contract.LoginRequest
import sh.liaison.core.contract.LogoutRequest
import sh.liaison.core.contract.RequestMagicLinkData
import sh.liaison.core.contract.RequestMagicLinkRequest
import sh.liaison.core.contract.RequestStepUpCodeData
import sh.liaison.core.contract.RequestStepUpCodeRequest
import sh.liaison.core.contract.RequestStepUpCodeRequestPurpose
import sh.liaison.core.contract.VerifyMagicLinkRequest
import sh.liaison.core.contract.VerifyTotpRequest
import sh.liaison.core.log.TraceId

/**
 * Seconds before "Send a new code" comes back when the server names no wait (a self-hosted
 * server's emailed code never does; Liaison Cloud sends `resendAfterSeconds`). One value
 * for both apps (P2W-16).
 */
const val DEFAULT_CODE_RESEND_SECONDS: Int = 60

/** Where a sign-in step landed. A session is already stored when [Session] comes back. */
sealed interface SignInResult {
    /** Signed in: the tokens are in the [AuthStore]. */
    data object Session : SignInResult

    /** The account has TOTP: ask for a code (or a recovery code), then [SignIn.verifyTotp]. */
    data class TotpRequired(val challengeToken: String) : SignInResult

    /**
     * A handoff link from another device: show the workspace and account, then repeat the
     * same verify with `confirm = true`.
     */
    data class ConfirmRequired(
        val workspaceName: String,
        val workspaceSlug: String,
        val accountEmail: String,
        val accountName: String,
    ) : SignInResult
}

/** What an in-app deletion (S15) did. The local session is already gone when it returns. */
sealed interface AccountDeletion {
    /** The account is deleted; the workspace stays with its other members. */
    data object AccountDeleted : AccountDeletion

    /**
     * Liaison Cloud: the workspace is closed now and deleted at [deleteAfter] (ISO 8601,
     * UTC): the screen states that date.
     */
    data class WorkspaceClosed(val deleteAfter: String) : AccountDeletion

    /** Self-hosted: the workspace's deletion started now. */
    data object WorkspaceDeleting : AccountDeletion
}

/** The `data` of login / magic-link verify, decoded (it is a union the contract leaves as JSON). */
internal sealed interface ParsedSignIn {
    data class Tokens(val accessToken: String, val refreshToken: String?) : ParsedSignIn

    data class Step(val result: SignInResult) : ParsedSignIn
}

/** Decodes a sign-in `data`; null when it is none of the three shapes. */
internal fun parseSignIn(data: JsonElement): ParsedSignIn? {
    val obj = data as? JsonObject ?: return null
    fun str(o: JsonObject?, key: String): String? = (o?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotEmpty() }
    fun flag(key: String): Boolean = (obj[key] as? JsonPrimitive)?.booleanOrNull == true
    if (flag("totpRequired")) {
        return str(obj, "challengeToken")?.let { ParsedSignIn.Step(SignInResult.TotpRequired(it)) }
    }
    if (flag("confirmRequired")) {
        val workspace = obj["workspace"] as? JsonObject
        val account = obj["account"] as? JsonObject
        val name = str(workspace, "name") ?: return null
        val slug = str(workspace, "slug") ?: return null
        val email = str(account, "email") ?: return null
        val accountName = (account?.get("name") as? JsonPrimitive)?.contentOrNull ?: return null
        return ParsedSignIn.Step(SignInResult.ConfirmRequired(name, slug, email, accountName))
    }
    val access = str(obj, "accessToken") ?: return null
    return ParsedSignIn.Tokens(access, str(obj, "refreshToken"))
}

/**
 * The sign-in flows of one server (S12 core part): email code (primary), the link token,
 * password (the alternate), TOTP step, and logout. Each step's [traceId] is the request's.
 */
class SignIn(private val api: LiaisonApi, private val auth: AuthStore) {
    /** Sends the 6-digit code. The answer is uniform whether or not the email has an account. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun requestCode(email: String, orgSlug: String? = null, traceId: String = TraceId.next()): RequestMagicLinkData =
        api.requestMagicLink(RequestMagicLinkRequest(email = email, orgSlug = orgSlug), traceId)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun verifyCode(
        challengeId: String,
        code: String,
        confirm: Boolean = false,
        traceId: String = TraceId.next(),
    ): SignInResult =
        settle(
            api.verifyMagicLink(VerifyMagicLinkRequest(challengeId = challengeId, code = code, confirm = confirm.takeIf { it }), traceId),
            traceId,
        )

    /** The token of an emailed sign-in link (opened in the app). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun verifyLinkToken(
        challengeId: String,
        token: String,
        confirm: Boolean = false,
        traceId: String = TraceId.next(),
    ): SignInResult =
        settle(
            api.verifyMagicLink(VerifyMagicLinkRequest(challengeId = challengeId, token = token, confirm = confirm.takeIf { it }), traceId),
            traceId,
        )

    /**
     * The one-time token Liaison Cloud's Control minted for the chosen workspace, redeemed
     * at that workspace with the PKCE [codeVerifier] whose challenge Control got ([Pkce]).
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun verifyCloudToken(
        challengeId: String,
        token: String,
        codeVerifier: String,
        traceId: String = TraceId.next(),
    ): SignInResult =
        settle(
            api.verifyMagicLink(VerifyMagicLinkRequest(challengeId = challengeId, token = token, codeVerifier = codeVerifier), traceId),
            traceId,
        )

    @Throws(ApiError::class, CancellationException::class)
    suspend fun password(
        email: String,
        password: String,
        orgSlug: String? = null,
        traceId: String = TraceId.next(),
    ): SignInResult = settle(api.login(LoginRequest(email = email, orgSlug = orgSlug, password = password), traceId), traceId)

    /**
     * Whether an invitation link is still good (S13a), before the join form: false for a
     * spent, expired or unknown one (404), so the form says so instead of asking for a name.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun inviteIsValid(token: String, traceId: String = TraceId.next()): Boolean =
        try {
            api.validateInvite(token, traceId).valid
        } catch (e: ApiError.Http) {
            if (e.status == 404 || e.status == 400) false else throw e
        }

    /**
     * Accept an invitation with the new member's [name] (web Register): passwordless, the
     * invitation proved the address. Signed in on success; a refusal is a [JoinProblem].
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun join(token: String, name: String, traceId: String = TraceId.next()): JoinOutcome {
        val trimmed = name.trim()
        if (trimmed.isEmpty()) return JoinOutcome.Refused(JoinProblem.NAME_REQUIRED)
        return try {
            val session = api.joinWithInvite(JoinWithInviteRequest(inviteToken = token, name = trimmed), traceId)
            store(ParsedSignIn.Tokens(session.accessToken, session.refreshToken), traceId)
            JoinOutcome.Joined
        } catch (e: ApiError.Http) {
            JoinOutcome.Refused(JoinProblem.of(e.status) ?: throw e)
        } catch (_: ApiError.RateLimited) {
            JoinOutcome.Refused(JoinProblem.RATE_LIMITED)
        }
    }

    /**
     * Email a reset link (web ResetPassword). The answer is the same for every address; only
     * the server's own mail outage is said ([PasswordResetRequest.MailUnavailable]).
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun requestPasswordReset(email: String, orgSlug: String? = null, traceId: String = TraceId.next()): PasswordResetRequest =
        try {
            api.requestPasswordReset(RequestMagicLinkRequest(email = email.trim(), orgSlug = orgSlug), traceId)
            PasswordResetRequest.Sent
        } catch (_: ApiError.RateLimited) {
            PasswordResetRequest.RateLimited
        } catch (e: ApiError.Http) {
            when {
                e.code == EMAIL_PROVIDER_UNAVAILABLE -> PasswordResetRequest.MailUnavailable
                e.status == 429 -> PasswordResetRequest.RateLimited
                // Anything else reads as sent, so the screen never tells addresses apart.
                e.status in 400..499 -> PasswordResetRequest.Sent
                else -> throw e
            }
        }

    /** Set the new password with the emailed link's [token] (web ResetPasswordConfirm). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun confirmPasswordReset(token: String, password: String, confirm: String, traceId: String = TraceId.next()): PasswordResetOutcome {
        PasswordRules.problem(password, confirm)?.let { return PasswordResetOutcome.Refused(it) }
        return try {
            api.confirmPasswordReset(ConfirmPasswordResetRequest(newPassword = password, token = token), traceId)
            PasswordResetOutcome.Done
        } catch (_: ApiError.RateLimited) {
            PasswordResetOutcome.Refused(PasswordProblem.RATE_LIMITED)
        } catch (e: ApiError.Http) {
            PasswordResetOutcome.Refused(
                when (e.status) {
                    400, 404 -> PasswordProblem.LINK_INVALID
                    410 -> PasswordProblem.LINK_USED
                    429 -> PasswordProblem.RATE_LIMITED
                    else -> throw e
                },
            )
        }
    }

    /** Exactly one of [code] and [recoveryCode]. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun verifyTotp(
        challengeToken: String,
        code: String? = null,
        recoveryCode: String? = null,
        traceId: String = TraceId.next(),
    ): SignInResult {
        require((code == null) != (recoveryCode == null)) { "Pass exactly one of code and recoveryCode" }
        val session = api.verifyTotp(VerifyTotpRequest(challengeToken = challengeToken, code = code, recoveryCode = recoveryCode), traceId)
        return store(ParsedSignIn.Tokens(session.accessToken, session.refreshToken), traceId)
    }

    /**
     * Ends this server's session: the server revokes it and, with [deviceId], drops this
     * device's push row and receipt credential. The local tokens are cleared whatever the
     * server answered (offline included): the user asked to be signed out. The token is
     * read and presented under the refresh lock (P1C-3): a refresh in flight finishes
     * first, and logout presents its successor, never the token it spent.
     */
    @Throws(CancellationException::class)
    suspend fun logout(deviceId: String? = null, traceId: String = TraceId.next()) {
        auth.endSession { refreshToken ->
            if (refreshToken != null || deviceId != null) {
                try {
                    api.logout(LogoutRequest(deviceId = deviceId, refreshToken = refreshToken), traceId)
                } catch (_: ApiError) {
                    // Signed out locally all the same; the server's session expires on its own.
                }
            }
        }
    }

    /** Emails the step-up code account and workspace deletion ask for. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun requestDeletionCode(traceId: String = TraceId.next()): RequestStepUpCodeData =
        api.requestStepUpCode(RequestStepUpCodeRequest(purpose = RequestStepUpCodeRequestPurpose.ACCOUNT_DELETE), traceId)

    /**
     * Deletes the account in this workspace, confirmed by the emailed [stepUpCode]; then
     * forgets this server's session here. A refusal throws [ApiError.Http] and keeps the
     * session: [ApiError.Http.code] `LAST_ADMIN` (other members remain: make one an admin)
     * or `SOLE_MEMBER` (offer [deleteWorkspaceAndAccount] instead, stating
     * [ApiError.Http.workspaceDeletion], this server's timing). A wrong code is a 422
     * (`STEP_UP_CODE_VOIDED`: ask for a new one); the day's wrong-code ceiling is
     * [ApiError.RateLimited] with code `STEP_UP_CODES_EXHAUSTED`.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteAccount(stepUpCode: String, traceId: String = TraceId.next()): AccountDeletion =
        deleteAccountWith(DeleteAccountRequest(stepUpCode = stepUpCode), traceId)

    /**
     * [deleteAccount] confirmed by the account's password instead of the emailed code, for
     * a profile whose `passwordConfirmsDeletion` is true. A wrong password is a 422; the
     * sign-in's limits apply ([ApiError.RateLimited]: offer the emailed code).
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteAccountWithPassword(password: String, traceId: String = TraceId.next()): AccountDeletion =
        deleteAccountWith(DeleteAccountRequest(currentPassword = password), traceId)

    private suspend fun deleteAccountWith(body: DeleteAccountRequest, traceId: String): AccountDeletion {
        api.deleteAccount(body, traceId)
        auth.signOutLocally(SignOutReason.ACCOUNT_DELETED)
        return AccountDeletion.AccountDeleted
    }

    /**
     * The sole member deletes the workspace with their account, confirmed by the emailed
     * [stepUpCode]; then forgets this server's session here. Refusals (`NOT_SOLE_MEMBER`,
     * `OPERATOR_ORG`, `WORKSPACE_BUSY`) throw [ApiError.Http] and keep the session.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteWorkspaceAndAccount(stepUpCode: String, traceId: String = TraceId.next()): AccountDeletion =
        deleteWorkspaceWith(DeleteAccountRequest(stepUpCode = stepUpCode), traceId)

    /** [deleteWorkspaceAndAccount] confirmed by the account's password (see [deleteAccountWithPassword]). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteWorkspaceAndAccountWithPassword(password: String, traceId: String = TraceId.next()): AccountDeletion =
        deleteWorkspaceWith(DeleteAccountRequest(currentPassword = password), traceId)

    private suspend fun deleteWorkspaceWith(body: DeleteAccountRequest, traceId: String): AccountDeletion {
        val result = when (val data = api.deleteWorkspaceAndAccount(body, traceId)) {
            is DeleteWorkspaceAndAccountDataClosed -> AccountDeletion.WorkspaceClosed(data.deleteAfter)
            is DeleteWorkspaceAndAccountDataDeleting -> AccountDeletion.WorkspaceDeleting
        }
        auth.signOutLocally(SignOutReason.ACCOUNT_DELETED)
        return result
    }

    private suspend fun settle(data: JsonElement, traceId: String): SignInResult =
        when (val parsed = parseSignIn(data) ?: throw ApiError.Decode("Unknown sign-in answer", traceId, null)) {
            is ParsedSignIn.Step -> parsed.result
            is ParsedSignIn.Tokens -> store(parsed, traceId)
        }

    private suspend fun store(tokens: ParsedSignIn.Tokens, traceId: String): SignInResult {
        val refresh = tokens.refreshToken
            ?: throw ApiError.ServerUpdateRequired("The server returned no refresh token to a native client", traceId)
        auth.saveSession(tokens.accessToken, refresh)
        return SignInResult.Session
    }
}
