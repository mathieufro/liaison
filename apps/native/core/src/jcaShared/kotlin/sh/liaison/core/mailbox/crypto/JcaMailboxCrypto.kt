// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.crypto

import com.google.crypto.tink.subtle.Ed25519Sign
import com.google.crypto.tink.subtle.Ed25519Verify
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.GeneralSecurityException
import java.security.InvalidKeyException
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.NoSuchAlgorithmException
import java.security.SecureRandom
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.text.Normalizer
import javax.crypto.AEADBadTagException
import javax.crypto.BadPaddingException
import javax.crypto.Cipher
import javax.crypto.IllegalBlockSizeException
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * [MailboxCrypto] on the Java Cryptography Architecture: the Android app's
 * provider (Conscrypt / the platform providers) and the JVM the core's tests run
 * on. One source file, compiled into both targets (src/jcaShared), so the vectors
 * the JVM tests check exercise the code the phone runs.
 *
 * Ed25519: the platform's `Ed25519` KeyFactory/Signature where it exists (JDK 15+,
 * recent Android), else Tink's Ed25519 (`tink-android`), the library decision D9
 * names for Android below API 33. Both are deterministic RFC 8032 Ed25519, so the
 * signatures are the same bytes.
 *
 * Every ECDH public point is validated here, explicitly, before the private key
 * touches it (range, on-curve; P-256 has cofactor 1), whatever the provider's own
 * checks: WebCrypto's validating `importKey("spki")` is what the web relies on.
 */
class JcaMailboxCrypto(
    private val forceTinkEd25519: Boolean = false,
    /** The AES-KW cipher (a seam: tests stand in a provider that has none). */
    private val keyWrapCipher: () -> Cipher = ::defaultKeyWrapCipher,
) : MailboxCrypto {
    private val random = SecureRandom()

    override fun randomBytes(size: Int): ByteArray = ByteArray(size).also(random::nextBytes)

    override fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    private fun mac(key: ByteArray): Mac =
        Mac.getInstance("HmacSHA256").apply {
            // HMAC pads the key with zeros to the block size, so an empty key is the
            // one-zero-byte key; SecretKeySpec refuses an empty array.
            init(SecretKeySpec(if (key.isEmpty()) ByteArray(1) else key, "HmacSHA256"))
        }

    override fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray = mac(key).doFinal(data)

    override fun pbkdf2Sha256(password: ByteArray, salt: ByteArray, iterations: Int, lengthBytes: Int): ByteArray {
        require(iterations >= 1) { "iterations must be positive" }
        // RFC 8018 over the exact bytes: PBEKeySpec would take a char[] and the
        // provider would pick the encoding.
        val prf = mac(password)
        val blocks = (lengthBytes + 31) / 32
        val out = ByteArray(blocks * 32)
        for (block in 1..blocks) {
            prf.update(salt)
            prf.update(byteArrayOf((block ushr 24).toByte(), (block ushr 16).toByte(), (block ushr 8).toByte(), block.toByte()))
            var u = prf.doFinal()
            val t = u.copyOf()
            for (i in 1 until iterations) {
                val next = prf.doFinal(u)
                u.fill(0)
                u = next
                for (j in t.indices) t[j] = (t[j].toInt() xor u[j].toInt()).toByte()
            }
            u.fill(0)
            t.copyInto(out, (block - 1) * 32)
            t.fill(0)
        }
        return if (out.size == lengthBytes) out else out.copyOf(lengthBytes).also { out.fill(0) }
    }

    override fun normalizeNfkc(value: String): String = Normalizer.normalize(value, Normalizer.Form.NFKC)

    private fun gcm(mode: Int, key: ByteArray, iv: ByteArray, aad: ByteArray): Cipher =
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
            updateAAD(aad)
        }

    override fun aesGcmEncrypt(key: ByteArray, iv: ByteArray, aad: ByteArray, plaintext: ByteArray): ByteArray =
        gcm(Cipher.ENCRYPT_MODE, key, iv, aad).doFinal(plaintext)

    override fun aesGcmDecrypt(key: ByteArray, iv: ByteArray, aad: ByteArray, ciphertextWithTag: ByteArray): ByteArray? {
        if (ciphertextWithTag.size < 16 || iv.isEmpty()) return null
        return try {
            gcm(Cipher.DECRYPT_MODE, key, iv, aad).doFinal(ciphertextWithTag)
        } catch (_: AEADBadTagException) {
            null
        } catch (_: GeneralSecurityException) {
            null
        }
    }

    override fun aesKeyWrap(kek: ByteArray, key: ByteArray): ByteArray =
        keyWrapCipher().run {
            init(Cipher.WRAP_MODE, SecretKeySpec(kek, "AES"))
            wrap(SecretKeySpec(key, "AES"))
        }

    /**
     * `null` ONLY when the RFC 3394 integrity check fails (or the input is not a
     * wrap at all): the wrong secret. A provider that has no AES-KW, or refuses the
     * key, THROWS [MailboxPrimitiveUnavailable] instead, so the session reports
     * MAILBOX_RUNTIME_FAILED and never "wrong password" (crypto-session.ts
     * `isUnwrapRefusal`): a person told their password is wrong may reset a mailbox
     * they did not need to.
     */
    override fun aesKeyUnwrap(kek: ByteArray, wrapped: ByteArray): ByteArray? {
        // RFC 3394: at least two 64 bit blocks after the integrity block.
        if (wrapped.size < 24 || wrapped.size % 8 != 0) return null
        val cipher = try {
            keyWrapCipher().apply { init(Cipher.UNWRAP_MODE, SecretKeySpec(kek, "AES")) }
        } catch (e: GeneralSecurityException) {
            throw MailboxPrimitiveUnavailable("AES-KW", e)
        }
        return try {
            cipher.unwrap(wrapped, "AES", Cipher.SECRET_KEY).encoded
        } catch (_: InvalidKeyException) {
            null
        } catch (_: BadPaddingException) {
            null
        } catch (_: IllegalBlockSizeException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        } catch (e: GeneralSecurityException) {
            throw MailboxPrimitiveUnavailable("AES-KW", e)
        }
    }

    private fun ecPrivate(pkcs8: ByteArray): ECPrivateKey? =
        try {
            val key = KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(pkcs8)) as? ECPrivateKey
            key?.takeIf { it.params.order == P256.order && it.params.curve.b == P256_B && it.params.curve.field.fieldSize == 256 }
        } catch (_: GeneralSecurityException) {
            null
        } catch (_: ClassCastException) {
            null
        }

    override fun p256PrivateKeyIsValid(pkcs8: ByteArray): Boolean = ecPrivate(pkcs8) != null

    override fun p256Agree(privatePkcs8: ByteArray, publicXy: ByteArray): ByteArray? {
        if (publicXy.size != 64) return null
        val x = BigInteger(1, publicXy.copyOfRange(0, 32))
        val y = BigInteger(1, publicXy.copyOfRange(32, 64))
        if (!onCurve(x, y)) return null
        val private = ecPrivate(privatePkcs8) ?: return null
        return try {
            val public = KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(ECPoint(x, y), P256))
            KeyAgreement.getInstance("ECDH").run {
                init(private)
                doPhase(public, true)
                generateSecret()
            }
        } catch (_: GeneralSecurityException) {
            null
        }
    }

    private fun onCurve(x: BigInteger, y: BigInteger): Boolean {
        if (x.signum() < 0 || x >= P256_P || y.signum() < 0 || y >= P256_P) return false
        val left = y.multiply(y).mod(P256_P)
        val right = x.multiply(x).multiply(x).subtract(x.multiply(THREE)).add(P256_B).mod(P256_P)
        return left == right
    }

    private val jcaEd25519: Boolean by lazy {
        !forceTinkEd25519 &&
            try {
                KeyFactory.getInstance("Ed25519")
                java.security.Signature.getInstance("Ed25519")
                true
            } catch (_: NoSuchAlgorithmException) {
                false
            }
    }

    override fun ed25519Sign(seed: ByteArray, message: ByteArray): ByteArray {
        require(seed.size == 32) { "an Ed25519 seed is 32 bytes" }
        if (!jcaEd25519) return Ed25519Sign(seed).sign(message)
        val pkcs8 = ED25519_PKCS8_PREFIX + seed
        try {
            val key = KeyFactory.getInstance("Ed25519").generatePrivate(PKCS8EncodedKeySpec(pkcs8))
            return java.security.Signature.getInstance("Ed25519").run {
                initSign(key)
                update(message)
                sign()
            }
        } catch (_: GeneralSecurityException) {
            // Android resolves "Ed25519" to the Android Keystore, which imports no PKCS#8
            // (InvalidKeySpecException): Tink's RFC 8032 signer gives the same deterministic bytes.
            return Ed25519Sign(seed).sign(message)
        } finally {
            pkcs8.fill(0)
        }
    }

    override fun ed25519Verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
        if (publicKey.size != 32 || signature.size != 64) return false
        return try {
            if (!jcaEd25519) {
                Ed25519Verify(publicKey).verify(signature, message)
                true
            } else {
                val key = try {
                    KeyFactory.getInstance("Ed25519").generatePublic(X509EncodedKeySpec(ED25519_SPKI_PREFIX + publicKey))
                } catch (_: GeneralSecurityException) {
                    // The Android Keystore imports no SPKI either: verify with Tink.
                    null
                }
                if (key == null) {
                    Ed25519Verify(publicKey).verify(signature, message)
                    true
                } else {
                    java.security.Signature.getInstance("Ed25519").run {
                        initVerify(key)
                        update(message)
                        verify(signature)
                    }
                }
            }
        } catch (_: GeneralSecurityException) {
            false
        } catch (_: IllegalArgumentException) {
            false
        }
    }

    override fun p256GenerateKeyPair(): P256KeyPair {
        val pair = KeyPairGenerator.getInstance("EC").run {
            initialize(ECGenParameterSpec("secp256r1"), random)
            generateKeyPair()
        }
        val private = pair.private as ECPrivateKey
        val public = pair.public as ECPublicKey
        val d = unsigned32(private.s)
        val x = unsigned32(public.w.affineX)
        val y = unsigned32(public.w.affineY)
        return P256KeyPair(d, x + y).also { x.fill(0); y.fill(0) }
    }

    /** A non-negative integer below 2^256 as exactly 32 big endian bytes. */
    private fun unsigned32(value: BigInteger): ByteArray {
        val raw = value.toByteArray()
        val out = ByteArray(32)
        val start = maxOf(0, raw.size - 32)
        require(raw.size - start <= 32 && raw.copyOfRange(0, start).all { it == 0.toByte() }) { "not a 256 bit value" }
        raw.copyInto(out, 32 - (raw.size - start), start, raw.size)
        raw.fill(0)
        return out
    }

    /** RFC 8032 public key of [seed], through Tink's Ed25519 (the platform JCA has no seed-to-public call). */
    override fun ed25519PublicKey(seed: ByteArray): ByteArray {
        require(seed.size == 32) { "an Ed25519 seed is 32 bytes" }
        return Ed25519Sign.KeyPair.newKeyPairFromSeed(seed).publicKey
    }

    private companion object {
        val P256: ECParameterSpec =
            AlgorithmParameters.getInstance("EC").run {
                init(ECGenParameterSpec("secp256r1"))
                getParameterSpec(ECParameterSpec::class.java)
            }
        val P256_P = BigInteger("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff", 16)
        val P256_B = BigInteger("5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b", 16)
        val THREE: BigInteger = BigInteger.valueOf(3)
        val ED25519_PKCS8_PREFIX = byteArrayOf(0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20)
        val ED25519_SPKI_PREFIX = byteArrayOf(0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00)
    }
}

/** wraps.ts: `AESWrap` on the JDK and Conscrypt, `AES/KW/NoPadding` where only that name exists. */
private fun defaultKeyWrapCipher(): Cipher =
    try {
        Cipher.getInstance("AESWrap")
    } catch (_: NoSuchAlgorithmException) {
        Cipher.getInstance("AES/KW/NoPadding")
    }
