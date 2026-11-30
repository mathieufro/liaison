// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import sh.liaison.core.cloud.DeviceAttestation
import sh.liaison.core.cloud.DeviceProof

/**
 * Liaison Cloud's email-first sign-in (S12) is the core's one client for both apps
 * ([sh.liaison.core.cloud.ControlCloudSignIn]); these names keep the app's flow on it.
 */
typealias CloudSignIn = sh.liaison.core.cloud.CloudSignIn
typealias CloudWorkspace = sh.liaison.core.cloud.CloudWorkspace
typealias CloudCodeSent = sh.liaison.core.cloud.CloudCodeSent
typealias CloudVerified = sh.liaison.core.cloud.CloudVerified
typealias CloudSignInToken = sh.liaison.core.cloud.CloudSignInToken

/** Liaison Cloud did not answer (the signup calls). */
class CloudUnavailableException(cause: Throwable? = null) : Exception("Liaison Cloud is unreachable", cause)

/** Control refused the step (a wrong code, too many attempts). [retryAfterSeconds]: when to try again. */
class CloudRefusedException(val retryAfterSeconds: Long? = null) : Exception("Liaison Cloud refused the step")

/**
 * The Android proof for the Cloud code send (S12, S13): Play Integrity's standard token
 * whose requestHash is the hex SHA-256 of the payload text, and the Turnstile check in a
 * Custom Tab ([CustomTabHumanCheck], state-bound, P2F-11) when Play gives none or the
 * site refuses it. Play Integrity has no fresh key to retry with: after a refusal it
 * answers null and the check takes over.
 */
class AndroidDeviceAttestation(private val integrity: IntegrityTokens, private val check: HumanCheck) : DeviceAttestation {
    override suspend fun platformProof(payload: String, afterRefusal: Boolean): DeviceProof? {
        if (afterRefusal) return null
        return integrity.token(ControlCloudSignup.sha256Hex(payload))?.let { DeviceProof.PlayIntegrity(it) }
    }

    override suspend fun humanCheck(locale: String): String? = check.token(locale)

    override fun proofSettled(proof: DeviceProof, accepted: Boolean) = Unit
}
