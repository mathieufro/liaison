// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import sh.liaison.core.platform.SecureStore

/** Where an unpaid Cloud signup stands (D10, A9: held in Control only until it is paid). */
enum class SignupState {
    AWAITING_CODE,
    WAITING_ACTIVATION,
    ACTIVATED,
    EXPIRED,
}

/** A signup Control holds. [secret] proves this device started it; it never leaves the app. */
@Serializable
data class PendingSignup(
    val signupId: String,
    val secret: String,
    val email: String,
    val resendAfterSeconds: Int,
    /** The emailed code was verified: the signup waits for its activation on the web. */
    val verified: Boolean = false,
)

/** The attestation could not be done and the person did not finish the spam check. */
class HumanCheckNotFinishedException : Exception("The spam check did not finish")

/**
 * Android only (D10): create a Liaison Cloud workspace. Control keeps the signup unpaid
 * (no cell org) and emails the activation link; the app shows only "We've emailed you
 * how to activate your workspace" (S13b, S14: no price, plan, button or link). Shapes:
 * the site worker's `/api/native/signup/` routes ([ControlCloudSignup]). A signup Control
 * no longer knows (expired, cancelled, removed) answers [SignupState.EXPIRED].
 */
interface CloudSignup {
    suspend fun start(company: String, name: String, email: String, locale: String): PendingSignup

    /** The emailed code: [SignupState.WAITING_ACTIVATION] once it was right. */
    suspend fun verify(signup: PendingSignup, code: String): SignupState

    /** Sends the code (before verification) or the activation email (after) again. */
    suspend fun resend(signup: PendingSignup, locale: String): SignupState

    suspend fun status(signup: PendingSignup): SignupState

    /** Ends the unpaid signup now (S15): the address is released, nothing is kept. */
    suspend fun cancel(signup: PendingSignup)
}

object UnavailableCloudSignup : CloudSignup {
    override suspend fun start(company: String, name: String, email: String, locale: String): PendingSignup =
        throw CloudUnavailableException()

    override suspend fun verify(signup: PendingSignup, code: String): SignupState = throw CloudUnavailableException()

    override suspend fun resend(signup: PendingSignup, locale: String): SignupState = throw CloudUnavailableException()

    override suspend fun status(signup: PendingSignup): SignupState = throw CloudUnavailableException()

    override suspend fun cancel(signup: PendingSignup) = throw CloudUnavailableException()
}

/**
 * The one signup this device started and has not finished, kept across restarts so the
 * waiting screen (resend, cancel, status on resume) comes back. Its secret is a
 * credential for that signup only: it lives in the secure store.
 */
interface SignupMemory {
    fun load(): PendingSignup?

    fun save(signup: PendingSignup)

    fun clear()

    class InMemory : SignupMemory {
        @Volatile private var value: PendingSignup? = null

        override fun load(): PendingSignup? = value

        override fun save(signup: PendingSignup) {
            value = signup
        }

        override fun clear() {
            value = null
        }
    }

    class Stored(private val store: SecureStore) : SignupMemory {
        override fun load(): PendingSignup? =
            store.get(KEY)?.let { runCatching { Json.decodeFromString(PendingSignup.serializer(), it) }.getOrNull() }

        override fun save(signup: PendingSignup) = store.set(KEY, Json.encodeToString(PendingSignup.serializer(), signup))

        override fun clear() = store.remove(KEY)

        private companion object {
            const val KEY = "cloud.signup.pending"
        }
    }
}
