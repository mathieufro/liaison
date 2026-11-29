// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

/** One Liaison Cloud workspace the verified email belongs to. */
data class CloudWorkspace(val slug: String, val host: String, val name: String)

/** The code was sent (the answer is the same whether or not the email has an account). */
data class CloudCodeSent(val requestId: String, val resendAfterSeconds: Int)

/** The code was right: the workspaces of that email, and what selects one of them. */
data class CloudVerified(val workspaces: List<CloudWorkspace>, val selectToken: String)

/** A one-time sign-in token the app redeems on the workspace's own host (S12, A8). */
data class CloudSignInToken(val host: String, val challengeId: String, val token: String, val expiresAt: String)

/** Liaison Cloud did not answer (or this build has no Cloud client yet). */
class CloudUnavailableException(cause: Throwable? = null) : Exception("Liaison Cloud is unreachable", cause)

/** Control refused the step (a wrong code, too many attempts). [retryAfterSeconds]: when to try again. */
class CloudRefusedException(val retryAfterSeconds: Long? = null) : Exception("Liaison Cloud refused the step")

/**
 * Liaison Cloud's email-first sign-in (S12): Control sends one code, returns the email's
 * workspaces only once that code is verified, and hands out a one-time token for the
 * chosen one. Shapes: Control's `/api/native/signin/` routes. The
 * attested client (Play Integrity) is T2.7; until then the app ships
 * [UnavailableCloudSignIn] and the self-hosted path.
 */
interface CloudSignIn {
    /** [codeChallenge]: base64url SHA-256 of the app's PKCE verifier ([Pkce]). */
    suspend fun requestCode(email: String, codeChallenge: String, locale: String): CloudCodeSent

    suspend fun verifyCode(requestId: String, email: String, code: String): CloudVerified

    suspend fun select(requestId: String, selectToken: String, slug: String): CloudSignInToken
}

/** No Cloud client in this build: every call says Liaison Cloud is unreachable. */
object UnavailableCloudSignIn : CloudSignIn {
    override suspend fun requestCode(email: String, codeChallenge: String, locale: String): CloudCodeSent =
        throw CloudUnavailableException()

    override suspend fun verifyCode(requestId: String, email: String, code: String): CloudVerified =
        throw CloudUnavailableException()

    override suspend fun select(requestId: String, selectToken: String, slug: String): CloudSignInToken =
        throw CloudUnavailableException()
}
