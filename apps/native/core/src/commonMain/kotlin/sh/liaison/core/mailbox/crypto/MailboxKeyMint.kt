// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.crypto

import kotlinx.serialization.Serializable

// What a phone writes when it sets a mailbox up or adds an unlock method: the
// Account Key, one keyring entry, the password and passkey wraps, the keyring
// attestation. A port of packages/mailbox-crypto `account-key.ts`,
// `keyring.ts` (`generateIdentityKey`), `wraps.ts` (`wrapWithPassphrase`,
// `wrapWithPrfSecret`) and `keyring-attestation.ts` (`signKeyringAttestation`),
// byte for byte: AES-KW, AES-GCM, HKDF, PBKDF2-HMAC-SHA256 at 600 000
// iterations, P-256, Ed25519, nothing else. Every deterministic step is held to
// the web's own output by the shared vectors (a wrap of the vectors' Account
// Key under their salt and secret is the vectors' wrap, bytes for bytes), and
// the random steps (the keys, the salts, the IVs) come from the platform.

/**
 * crypto-protocol.ts `MintedWrap`: one new unlock method, base64, in the shape
 * POST /api/mailbox-keys/wraps (and the enrollment's `wraps`) takes.
 */
@Serializable
data class MintedWrap(
    /** `passphrase` | `passkey_prf`. */
    val wrapType: String,
    val wrappedAccountKey: String,
    val kdfParams: WrapKdfParamsPayload,
)

/** One minted key id: its keyring entry (public halves, wrapped private halves) and its private halves for the session. */
class GeneratedIdentity(val entry: KeyringEntryPayload, val identity: UnwrappedIdentity)

/** crypto-protocol.ts `MintWrapRequest`: the new secret for [MailboxSession.mintWrap]. */
sealed class MintWrapRequest {
    /** A new mailbox password, as typed. Never logged, never stored. */
    class Passphrase(val passphrase: String) : MintWrapRequest()

    /** This device's passkey: its PRF output under [salt], all base64. */
    class PasskeyPrf(val prfSecret: String, val credentialId: String, val salt: String) : MintWrapRequest()
}

class MailboxKeyMint(private val crypto: MailboxCrypto) {
    private val protocol = MailboxProtocol(crypto)

    /** account-key.ts `generateAccountKey`: 32 CSPRNG bytes that never leave the device. The caller zeroes them. */
    fun generateAccountKey(): ByteArray = crypto.randomBytes(MailboxProtocol.ACCOUNT_KEY_BYTES)

    /**
     * keyring.ts `generateIdentityKey`: a P-256 ECDH pair and an Ed25519 pair,
     * both private halves AES-GCM wrapped under the Account Key with their bound
     * AAD and a fresh IV each, then unwrapped again (the web returns the unwrapped
     * handles too, so a wrap that would not open is never stored).
     */
    fun generateIdentity(accountKey: ByteArray, userId: String, keyId: Int, status: String = "active"): GeneratedIdentity {
        val pair = crypto.p256GenerateKeyPair()
        val seed = crypto.randomBytes(32)
        var ecdhPkcs8: ByteArray? = null
        try {
            if (pair.privateScalar.size != 32 || pair.publicXy.size != 64) {
                throw MailboxProtocolException("the platform made a P-256 key of the wrong size")
            }
            ecdhPkcs8 = MailboxDer.p256Pkcs8(pair.privateScalar, pair.publicXy)
            val entry = wrapIdentity(
                accountKey = accountKey,
                userId = userId,
                keyId = keyId,
                status = status,
                ecdhPkcs8 = ecdhPkcs8,
                ecdhSpki = MailboxDer.p256Spki(pair.publicXy),
                signSeed = seed,
                signSpki = MailboxDer.ed25519Spki(crypto.ed25519PublicKey(seed)),
                ecdhIv = crypto.randomBytes(MailboxBlob.IV_BYTES),
                signIv = crypto.randomBytes(MailboxBlob.IV_BYTES),
            )
            return GeneratedIdentity(entry, protocol.unwrapIdentity(accountKey, userId, entry))
        } finally {
            pair.privateScalar.fill(0)
            ecdhPkcs8?.fill(0)
            seed.fill(0)
        }
    }

    /**
     * The deterministic half of [generateIdentity], given the keys and the IVs: the
     * vectors re-wrap the web's own keys under the web's IVs with it and compare.
     */
    fun wrapIdentity(
        accountKey: ByteArray,
        userId: String,
        keyId: Int,
        status: String,
        ecdhPkcs8: ByteArray,
        ecdhSpki: ByteArray,
        signSeed: ByteArray,
        signSpki: ByteArray,
        ecdhIv: ByteArray,
        signIv: ByteArray,
    ): KeyringEntryPayload {
        if (accountKey.size != MailboxProtocol.ACCOUNT_KEY_BYTES) throw MailboxProtocolException("account key must be 32 bytes")
        if (ecdhIv.size != MailboxBlob.IV_BYTES || signIv.size != MailboxBlob.IV_BYTES) {
            throw MailboxProtocolException("a keyring wrap IV is ${MailboxBlob.IV_BYTES} bytes")
        }
        if (status != "active" && status != "retired") throw MailboxProtocolException("unknown key status $status")
        val header = MailboxBlob.header(MailboxBlob.ENC_VERSION, keyId)
        fun seal(part: String, pkcs8: ByteArray, iv: ByteArray): ByteArray =
            crypto.aesGcmEncrypt(accountKey, iv, MailboxBlob.aad(header, MailboxAad.keyringWrap(userId, keyId, part)), pkcs8)
        val signPkcs8 = MailboxDer.ed25519Pkcs8(signSeed)
        try {
            return KeyringEntryPayload(
                keyId = keyId,
                status = status,
                ecdhSpki = MailboxBytes.toBase64(ecdhSpki),
                signSpki = MailboxBytes.toBase64(signSpki),
                wrappedEcdhPrivate = MailboxBytes.toBase64(seal("ecdh", ecdhPkcs8, ecdhIv)),
                wrappedSignPrivate = MailboxBytes.toBase64(seal("sign", signPkcs8, signIv)),
                ecdhWrapIv = MailboxBytes.toBase64(ecdhIv),
                signWrapIv = MailboxBytes.toBase64(signIv),
            )
        } finally {
            signPkcs8.fill(0)
        }
    }

    /**
     * wraps.ts `wrapWithPassphrase`: NFKC, UTF-8, PBKDF2-HMAC-SHA256 at
     * [MailboxSession.PBKDF2_ITERATIONS] into 32 bytes, HKDF under D9 with the same salt, AES-KW
     * of the Account Key. The row records `kdf` and `iterations`.
     */
    fun wrapWithPassphrase(accountKey: ByteArray, passphrase: String, salt: ByteArray, userId: String): MintedWrap {
        val password = MailboxBytes.utf8(crypto.normalizeNfkc(passphrase))
        val pbkdf2 = crypto.pbkdf2Sha256(password, salt, MailboxSession.PBKDF2_ITERATIONS, 32)
        password.fill(0)
        val kek = try {
            protocol.hkdf(pbkdf2, salt, MailboxKdfInfo.passphrasePbkdf2WrapKek(userId))
        } finally {
            pbkdf2.fill(0)
        }
        return MintedWrap(
            wrapType = "passphrase",
            wrappedAccountKey = wrapUnder(kek, accountKey),
            kdfParams = WrapKdfParamsPayload(
                salt = MailboxBytes.toBase64(salt),
                kdf = MailboxSession.PASSPHRASE_KDF,
                iterations = MailboxSession.PBKDF2_ITERATIONS.toLong(),
            ),
        )
    }

    /** wraps.ts `wrapWithPrfSecret`: HKDF of the PRF output under D2 (salt, user, credential id), AES-KW of the Account Key. */
    fun wrapWithPrfSecret(accountKey: ByteArray, prfSecret: ByteArray, salt: ByteArray, userId: String, credentialId: ByteArray): MintedWrap {
        val kek = protocol.hkdf(prfSecret, salt, MailboxKdfInfo.passkeyWrapKek(userId, credentialId))
        return MintedWrap(
            wrapType = "passkey_prf",
            wrappedAccountKey = wrapUnder(kek, accountKey),
            kdfParams = WrapKdfParamsPayload(salt = MailboxBytes.toBase64(salt), credentialId = MailboxBytes.toBase64(credentialId)),
        )
    }

    /**
     * passkey-ceremony.ts `buildPasskeyWrap` / crypto-session.ts `mintWrap`: the
     * wrap is unwrapped again under the same secret and compared with the Account
     * Key; a wrap that does not reproduce it is never returned (a broken row is
     * worse than no row).
     */
    fun provenPasskeyWrap(accountKey: ByteArray, prfSecret: ByteArray, salt: ByteArray, userId: String, credentialId: ByteArray): MintedWrap {
        val wrap = wrapWithPrfSecret(accountKey, prfSecret, salt, userId, credentialId)
        val kek = protocol.hkdf(prfSecret, salt, MailboxKdfInfo.passkeyWrapKek(userId, credentialId))
        val reproduced = try {
            crypto.aesKeyUnwrap(kek, MailboxBytes.fromBase64(wrap.wrappedAccountKey))
        } finally {
            kek.fill(0)
        }
        val same = reproduced != null && MailboxBytes.constantTimeEquals(reproduced, accountKey)
        reproduced?.fill(0)
        if (!same) {
            throw MailboxCryptoException(MailboxErrorCode.MAILBOX_DEVICE_PRF_MISMATCH, "this passkey wrap could not be reproduced, so it was not saved")
        }
        return wrap
    }

    /** keyring-attestation.ts `signKeyringAttestation`: Ed25519 over `encodeKeyringStatement`. */
    fun signKeyringAttestation(signSeed: ByteArray, userId: String, identities: List<AttestedIdentity>): ByteArray =
        crypto.ed25519Sign(signSeed, protocol.encodeKeyringStatement(userId, identities))

    /** wraps.ts `wrapUnder`: AES-KW of the 32 byte Account Key; the KEK is zeroed here. */
    private fun wrapUnder(kek: ByteArray, accountKey: ByteArray): String {
        try {
            if (accountKey.size != MailboxProtocol.ACCOUNT_KEY_BYTES) throw MailboxProtocolException("account key must be 32 bytes")
            return MailboxBytes.toBase64(crypto.aesKeyWrap(kek, accountKey))
        } finally {
            kek.fill(0)
        }
    }

    companion object {
        /** MailboxEnrollment.tsx: a password wrap's salt. */
        const val PASSPHRASE_SALT_BYTES = 16

        /** MailboxEnrollment.tsx / passkey-ceremony.ts: a passkey wrap's PRF salt. */
        const val PASSKEY_SALT_BYTES = 32
    }
}
