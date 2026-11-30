// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/**
 * The PKCE pair of one Liaison Cloud sign-in (S12, RFC 7636 S256): Control gets
 * [challenge] with the code request, the workspace's `magic-link/verify` gets [verifier]
 * with the one-time token ([SignIn.verifyCloudToken]). 32 bytes from the platform's
 * secure random, base64url without padding: a 43-character verifier and challenge.
 */
class Pkce private constructor(val verifier: String) {
    val challenge: String = challengeOf(verifier)

    companion object {
        /** A fresh pair: one per code request (a resend makes a new one). */
        fun create(): Pkce = Pkce(base64Url(secureRandomBytes(VERIFIER_BYTES)))

        /** base64url(SHA-256(ASCII verifier)), no padding. */
        fun challengeOf(verifier: String): String = base64Url(sha256(verifier.encodeToByteArray()))

        private const val VERIFIER_BYTES = 32

        @OptIn(ExperimentalEncodingApi::class)
        private fun base64Url(bytes: ByteArray): String =
            Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT).encode(bytes)
    }
}

/** [size] bytes from the platform's cryptographically secure random source. */
internal expect fun secureRandomBytes(size: Int): ByteArray

/** The SHA-256 digest of [bytes]. */
internal expect fun sha256(bytes: ByteArray): ByteArray
