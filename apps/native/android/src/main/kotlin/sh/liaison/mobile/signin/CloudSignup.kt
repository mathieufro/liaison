// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

/** Where an unpaid Cloud signup stands (D10, A9: held in Control only until it is paid). */
enum class SignupState {
    AWAITING_CODE,
    WAITING_ACTIVATION,
    ACTIVATED,
    EXPIRED,
}

/** A signup Control holds. [secret] proves this device started it; it never leaves the app. */
data class PendingSignup(val signupId: String, val secret: String, val email: String, val resendAfterSeconds: Int)

/**
 * Android only (D10): create a Liaison Cloud workspace. Control keeps the signup unpaid
 * (no cell org) and emails the activation link; the app shows only "We've emailed you
 * how to activate your workspace" (S13b, S14: no price, plan, button or link). Shapes:
 * Control's `/api/native/signup/` routes. The attested client is T2.8;
 * this build ships [UnavailableCloudSignup].
 */
interface CloudSignup {
    suspend fun start(company: String, name: String, email: String, locale: String): PendingSignup

    /** The emailed code was right: the signup now waits for its activation. */
    suspend fun verify(signup: PendingSignup, code: String): SignupState

    /** Sends the code (before verification) or the activation email (after) again. */
    suspend fun resend(signup: PendingSignup)

    suspend fun status(signup: PendingSignup): SignupState
}

object UnavailableCloudSignup : CloudSignup {
    override suspend fun start(company: String, name: String, email: String, locale: String): PendingSignup =
        throw CloudUnavailableException()

    override suspend fun verify(signup: PendingSignup, code: String): SignupState = throw CloudUnavailableException()

    override suspend fun resend(signup: PendingSignup) = throw CloudUnavailableException()

    override suspend fun status(signup: PendingSignup): SignupState = throw CloudUnavailableException()
}
