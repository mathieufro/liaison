// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64

/**
 * The PKCE pair of one Cloud sign-in (S12, RFC 7636 S256): Control gets [challenge],
 * the workspace's `magic-link/verify` gets [verifier]. 32 random bytes, base64url
 * without padding (43 characters, the shape Control checks).
 */
class Pkce private constructor(val verifier: String) {
    val challenge: String = challengeOf(verifier)

    companion object {
        private val encoder = Base64.getUrlEncoder().withoutPadding()

        fun create(random: SecureRandom = SecureRandom()): Pkce {
            val bytes = ByteArray(32).also(random::nextBytes)
            return Pkce(encoder.encodeToString(bytes))
        }

        fun challengeOf(verifier: String): String =
            encoder.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))
    }
}
