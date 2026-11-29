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
import sh.liaison.core.contract.LoginRequest
import sh.liaison.core.contract.LogoutRequest
import sh.liaison.core.contract.RequestMagicLinkData
import sh.liaison.core.contract.RequestMagicLinkRequest
import sh.liaison.core.contract.VerifyMagicLinkRequest
import sh.liaison.core.contract.VerifyTotpRequest
import sh.liaison.core.log.TraceId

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

    @Throws(ApiError::class, CancellationException::class)
    suspend fun password(
        email: String,
        password: String,
        orgSlug: String? = null,
        traceId: String = TraceId.next(),
    ): SignInResult = settle(api.login(LoginRequest(email = email, orgSlug = orgSlug, password = password), traceId), traceId)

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
