// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.crypto

/**
 * The cryptographic primitives the mailbox protocol runs on, provided by the
 * platform: Android and the JVM tests use [JcaMailboxCrypto] (JCA, plus Tink's
 * Ed25519 where the platform has none); iOS implements this interface in Swift
 * (CryptoKit + CommonCrypto) and injects it.
 *
 * Everything ABOVE these primitives (the byte layouts, the `info` and AAD
 * strings, HKDF, the order of every check) lives in the shared core
 * ([MailboxProtocol], [MailboxSession]), so both apps run one implementation of
 * the protocol and only the primitives differ. The protocol is a port of
 * `packages/mailbox-crypto` and the web session, byte for byte: no algorithm and
 * no parameter here is new (gate T4.3, owner-signed). The shared test vectors
 * (`commonTest/resources/mailbox-crypto-vectors.json`, generated from the web
 * code) hold every implementation of this interface to WebCrypto's output.
 *
 * No method throws on an authentication failure: it answers `null` (or `false`),
 * so a Swift implementation never has to raise a Kotlin exception. A misuse (a
 * wrong key length) may throw, and a platform that cannot run a primitive at all
 * (no AES-KW provider) throws [MailboxPrimitiveUnavailable]: that is a runtime
 * failure, never a wrong secret.
 *
 * Key material arrives as bytes the CALLER owns and zeroes; an implementation
 * keeps no copy beyond the call.
 */
interface MailboxCrypto {
    /** `n` bytes from the platform CSPRNG. */
    fun randomBytes(size: Int): ByteArray

    fun sha256(data: ByteArray): ByteArray

    /** HMAC-SHA-256. An empty key is valid (it is the all-zero block, as in WebCrypto). */
    fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray

    /** PBKDF2-HMAC-SHA-256 over the exact password bytes (no charset conversion). */
    fun pbkdf2Sha256(password: ByteArray, salt: ByteArray, iterations: Int, lengthBytes: Int): ByteArray

    /** Unicode NFKC, as JavaScript's `String.prototype.normalize("NFKC")`. */
    fun normalizeNfkc(value: String): String

    /** AES-256-GCM, 128 bit tag: `ciphertext || tag`. */
    fun aesGcmEncrypt(key: ByteArray, iv: ByteArray, aad: ByteArray, plaintext: ByteArray): ByteArray

    /** AES-256-GCM, 128 bit tag. `null` when the tag does not authenticate. */
    fun aesGcmDecrypt(key: ByteArray, iv: ByteArray, aad: ByteArray, ciphertextWithTag: ByteArray): ByteArray?

    /** RFC 3394 AES key wrap (WebCrypto "AES-KW"), default IV. */
    fun aesKeyWrap(kek: ByteArray, key: ByteArray): ByteArray

    /**
     * RFC 3394 AES key unwrap. `null` when the integrity check fails or the input is
     * malformed; throws (never `null`) when the platform cannot run AES-KW.
     */
    fun aesKeyUnwrap(kek: ByteArray, wrapped: ByteArray): ByteArray?

    /**
     * True when `pkcs8` is a P-256 private key the platform can use for ECDH
     * (what WebCrypto's `unwrapKey("pkcs8", ..., ECDH P-256)` accepts).
     */
    fun p256PrivateKeyIsValid(pkcs8: ByteArray): Boolean

    /**
     * ECDH on P-256: the 32 byte shared secret (the x coordinate), or `null` when
     * the public point `x || y` (64 bytes, big endian) is not a valid point on the
     * curve. The point MUST be validated before the private key touches it: on
     * unseal the private key is long-lived and the point comes from the server.
     */
    fun p256Agree(privatePkcs8: ByteArray, publicXy: ByteArray): ByteArray?

    /** Ed25519 signature of `message` under the 32 byte private seed. */
    fun ed25519Sign(seed: ByteArray, message: ByteArray): ByteArray

    /** Ed25519 verification under the 32 byte public key. False on any malformed input. */
    fun ed25519Verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean

    /**
     * A fresh P-256 key pair from the platform's own key generator (WebCrypto
     * `generateKey({name: "ECDH", namedCurve: "P-256"})`): the private scalar and
     * the public point. The caller builds the PKCS#8 and SPKI framings
     * ([MailboxDer]) and zeroes [P256KeyPair.privateScalar].
     */
    fun p256GenerateKeyPair(): P256KeyPair

    /**
     * The 32 byte Ed25519 public key of a 32 byte private seed (RFC 8032 section
     * 5.1.5). An Ed25519 key pair is a CSPRNG seed and this derivation, exactly
     * what WebCrypto's `generateKey({name: "Ed25519"})` does.
     */
    fun ed25519PublicKey(seed: ByteArray): ByteArray
}

/**
 * A generated P-256 key pair: [privateScalar] is `d`, 32 bytes big endian (the
 * caller zeroes it), [publicXy] the uncompressed point without its 0x04 prefix,
 * `x || y`, 64 bytes.
 */
class P256KeyPair(val privateScalar: ByteArray, val publicXy: ByteArray)

/** The platform has no working implementation of [primitive]: MAILBOX_RUNTIME_FAILED, not a refusal. */
class MailboxPrimitiveUnavailable(val primitive: String, cause: Throwable? = null) :
    Exception("the platform cannot run $primitive", cause)
