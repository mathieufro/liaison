// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.crypto

import kotlin.io.encoding.Base64

// The mailbox protocol, ported from packages/mailbox-crypto (spec sections 3.1
// to 3.6). Every byte layout, label and check order below mirrors a named TS
// function; the comment above each says which. Nothing here is new: a change
// to a layout is a change to the web and the server first, then here, and the
// shared vectors prove both sides still agree.

/** One sealed object's binding (aad.ts `MailboxAadContext`). */
data class MailboxAadContext(val context: String, val fieldName: String, val entityId: String)

/** aad.ts `mailboxAad`: the eleven contexts, written once. */
object MailboxAad {
    private fun ctx(context: String, fieldName: String, entityId: String) = MailboxAadContext(context, fieldName, entityId)

    fun messageTextBody(messageId: String) = ctx("mail.message:text_body:$messageId", "message.text_body", messageId)
    fun messageHtmlBody(messageId: String) = ctx("mail.message:html_body:$messageId", "message.html_body", messageId)
    fun messageSubject(messageId: String) = ctx("mail.message:subject:$messageId", "message.subject", messageId)
    fun messageSnippet(messageId: String) = ctx("mail.message:snippet:$messageId", "message.snippet", messageId)
    fun messageHeaders(messageId: String) = ctx("mail.message:headers:$messageId", "message.headers", messageId)
    fun conversationSubject(conversationId: String) =
        ctx("mail.conversation:subject:$conversationId", "conversation.subject", conversationId)
    fun conversationSnippet(conversationId: String) =
        ctx("mail.conversation:snippet:$conversationId", "conversation.snippet", conversationId)
    fun attachment(fileId: String) = ctx("mail.attachment:$fileId", "attachment", fileId)
    fun draftBody(draftId: String) = ctx("mail.draft:body:$draftId", "draft.body", draftId)
    fun draftSubject(draftId: String) = ctx("mail.draft:subject:$draftId", "draft.subject", draftId)
    fun index(userId: String, shardId: String) = ctx("mail.index:$userId:$shardId", "index", "$userId:$shardId")

    /** aad.ts `keyringWrapAad`: the identity private halves under the Account Key. */
    fun keyringWrap(userId: String, keyId: Int, part: String) =
        ctx("liaison.mailbox.keyring:$userId:$keyId:$part", "keyring.$part", "$userId:$keyId")
}

/** Errors that are not one of the web's coded `MailboxCryptoError`s (a failed open, a bad keyring). */
class MailboxProtocolException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** bytes.ts, plus the base64 the wire uses (standard alphabet, padded, as `btoa`). */
object MailboxBytes {
    val ZERO: ByteArray = byteArrayOf(0)

    fun utf8(value: String): ByteArray = value.encodeToByteArray()

    fun concat(vararg parts: ByteArray): ByteArray {
        var total = 0
        for (part in parts) total += part.size
        val out = ByteArray(total)
        var offset = 0
        for (part in parts) {
            part.copyInto(out, offset)
            offset += part.size
        }
        return out
    }

    fun u8(value: Int): ByteArray {
        if (value !in 0..255) throw MailboxProtocolException("u8 out of range: $value")
        return byteArrayOf(value.toByte())
    }

    fun u32be(value: Long): ByteArray {
        if (value !in 0L..0xffffffffL) throw MailboxProtocolException("u32 out of range: $value")
        return byteArrayOf((value ushr 24).toByte(), (value ushr 16).toByte(), (value ushr 8).toByte(), value.toByte())
    }

    fun u64be(value: Long): ByteArray {
        if (value < 0) throw MailboxProtocolException("u64 out of range: $value")
        return ByteArray(8) { i -> (value ushr (56 - 8 * i)).toByte() }
    }

    /** bytes.ts `bytesEqual`: length is not secret, contents are. */
    fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean {
        if (a.size != b.size) return false
        var diff = 0
        for (i in a.indices) diff = diff or (a[i].toInt() xor b[i].toInt())
        return diff == 0
    }

    fun zero(bytes: ByteArray?) {
        bytes?.fill(0)
    }

    fun toBase64(bytes: ByteArray): String = Base64.Default.encode(bytes)

    /** `atob`: refuses anything that is not base64. */
    fun fromBase64(value: String): ByteArray =
        try {
            Base64.Default.decode(value)
        } catch (error: IllegalArgumentException) {
            throw MailboxProtocolException("not base64", error)
        }

    /**
     * The web's two UTF-8 decoders (crypto-session.ts `openTextField`): the
     * exact one (`ignoreBOM: true`) when field keys go along (a verifier
     * re-seals these bytes, so nothing may change), the default one otherwise,
     * which drops one leading byte order mark. Malformed sequences become U+FFFD.
     */
    fun decodeUtf8(bytes: ByteArray, exact: Boolean): String {
        val text = bytes.decodeToString()
        return if (!exact && text.startsWith('﻿')) text.substring(1) else text
    }
}

/** blob.ts: `version:u8 || key_id:u8 || iv:12 || ciphertext || tag:16`. */
class DecodedBlob(val version: Int, val keyId: Int, val iv: ByteArray, val body: ByteArray, val header: ByteArray)

object MailboxBlob {
    const val ENC_VERSION = 1
    const val HEADER_BYTES = 2
    const val IV_BYTES = 12
    const val TAG_BYTES = 16
    const val MIN_BYTES = HEADER_BYTES + IV_BYTES + TAG_BYTES

    fun header(version: Int, keyId: Int): ByteArray {
        if (version !in 0..255) throw MailboxProtocolException("version must be a single byte, got $version")
        if (keyId !in 0..255) throw MailboxProtocolException("key id must be a single byte, got $keyId")
        return byteArrayOf(version.toByte(), keyId.toByte())
    }

    /** Like the web, the version is NOT checked here: it is bound by the AAD, so a flipped byte fails the tag. */
    fun decode(bytes: ByteArray): DecodedBlob {
        if (bytes.size < MIN_BYTES) throw MailboxProtocolException("blob must be at least $MIN_BYTES bytes, got ${bytes.size}")
        return DecodedBlob(
            version = bytes[0].toInt() and 0xff,
            keyId = bytes[1].toInt() and 0xff,
            iv = bytes.copyOfRange(HEADER_BYTES, HEADER_BYTES + IV_BYTES),
            body = bytes.copyOfRange(HEADER_BYTES + IV_BYTES, bytes.size),
            header = bytes.copyOfRange(0, HEADER_BYTES),
        )
    }

    /** aad.ts `buildAad`: `header || 0x00 || utf8(context)`. */
    fun aad(header: ByteArray, context: MailboxAadContext): ByteArray =
        MailboxBytes.concat(header, MailboxBytes.ZERO, MailboxBytes.utf8(context.context))
}

/** kdf.ts: the `info` strings D1..D9. Exactly the TS byte strings, separators visible. */
object MailboxKdfInfo {
    private fun utf8(value: String) = MailboxBytes.utf8(value)
    private val Z = MailboxBytes.ZERO

    fun sealKek(userId: String, keyId: Int, recipientSpki: ByteArray, epkSpki: ByteArray): ByteArray =
        MailboxBytes.concat(
            utf8("liaison.mailbox.seal.v1"), Z, utf8("A256KW"), Z, utf8(userId), Z,
            MailboxBytes.u8(keyId), Z, recipientSpki, Z, epkSpki,
        )

    fun passkeyWrapKek(userId: String, credentialId: ByteArray): ByteArray =
        MailboxBytes.concat(utf8("liaison.mailbox.wrap.passkey.v1"), Z, utf8(userId), Z, credentialId)

    fun recoveryWrapKek(userId: String): ByteArray = MailboxBytes.concat(utf8("liaison.mailbox.wrap.recovery.v1"), Z, utf8(userId))

    fun recoveryVerifierKey(userId: String): ByteArray =
        MailboxBytes.concat(utf8("liaison.mailbox.recovery.verifier.v1"), Z, utf8(userId))

    fun fieldSubkey(fieldName: String, entityId: String): ByteArray =
        MailboxBytes.concat(utf8("liaison.mailbox.field.v1"), Z, utf8(fieldName), Z, utf8(entityId))

    fun passphrasePbkdf2WrapKek(userId: String): ByteArray =
        MailboxBytes.concat(utf8("liaison.mailbox.wrap.passphrase.v2"), Z, utf8(userId))

    fun indexKey(userId: String, shardId: String): ByteArray =
        MailboxBytes.concat(utf8("liaison.mailbox.index.v1"), Z, utf8(userId), Z, utf8(shardId))

    fun ledgerMacKey(userId: String): ByteArray = MailboxBytes.concat(utf8("liaison.mailbox.ledger.v1"), Z, utf8(userId))
}

/** The fixed DER framings WebCrypto exports, parsed strictly (anything else is refused, as an import would be). */
internal object MailboxDer {
    private val P256_SPKI_PREFIX = hex("3059301306072a8648ce3d020106082a8648ce3d03010703420004")
    private val ED25519_SPKI_PREFIX = hex("302a300506032b6570032100")
    private val ED25519_PKCS8_PREFIX = hex("302e020100300506032b657004220420")

    private fun hex(value: String) = ByteArray(value.length / 2) { value.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    private fun strip(der: ByteArray, prefix: ByteArray, tail: Int): ByteArray? {
        if (der.size != prefix.size + tail) return null
        for (i in prefix.indices) if (der[i] != prefix[i]) return null
        return der.copyOfRange(prefix.size, der.size)
    }

    /** `x || y` of an uncompressed P-256 SPKI. */
    fun p256PublicXy(spki: ByteArray): ByteArray? = strip(spki, P256_SPKI_PREFIX, 64)

    fun ed25519Public(spki: ByteArray): ByteArray? = strip(spki, ED25519_SPKI_PREFIX, 32)

    fun ed25519Seed(pkcs8: ByteArray): ByteArray? = strip(pkcs8, ED25519_PKCS8_PREFIX, 32)

    // The framings below are the exact bytes WebCrypto's `exportKey` writes, so a
    // key minted on a phone is stored, wrapped and attested byte for byte like a
    // key minted in a browser (the vectors check each against a web export).

    /**
     * WebCrypto's P-256 `exportKey("pkcs8")`, 138 bytes: PrivateKeyInfo with the
     * named curve in the algorithm, an RFC 5915 ECPrivateKey (version 1, `d`, the
     * public key in `[1]`, no `[0]` parameters).
     */
    fun p256Pkcs8(privateScalar: ByteArray, publicXy: ByteArray): ByteArray {
        require(privateScalar.size == 32) { "a P-256 private scalar is 32 bytes" }
        require(publicXy.size == 64) { "a P-256 public point is 64 bytes" }
        return MailboxBytes.concat(P256_PKCS8_PREFIX, privateScalar, P256_PKCS8_PUBLIC, publicXy)
    }

    /** WebCrypto's P-256 `exportKey("spki")`: the uncompressed point, 91 bytes. */
    fun p256Spki(publicXy: ByteArray): ByteArray {
        require(publicXy.size == 64) { "a P-256 public point is 64 bytes" }
        return MailboxBytes.concat(P256_SPKI_PREFIX, publicXy)
    }

    /** WebCrypto's Ed25519 `exportKey("pkcs8")`, RFC 8410, 48 bytes. */
    fun ed25519Pkcs8(seed: ByteArray): ByteArray {
        require(seed.size == 32) { "an Ed25519 seed is 32 bytes" }
        return MailboxBytes.concat(ED25519_PKCS8_PREFIX, seed)
    }

    /** WebCrypto's Ed25519 `exportKey("spki")`, RFC 8410, 44 bytes. */
    fun ed25519Spki(publicKey: ByteArray): ByteArray {
        require(publicKey.size == 32) { "an Ed25519 public key is 32 bytes" }
        return MailboxBytes.concat(ED25519_SPKI_PREFIX, publicKey)
    }

    private val P256_PKCS8_PREFIX = hex("308187020100301306072a8648ce3d020106082a8648ce3d030107046d306b0201010420")
    private val P256_PKCS8_PUBLIC = hex("a14403420004")
}

/** The protocol operations, each a port of one TS function, over [MailboxCrypto]. */
class MailboxProtocol(private val crypto: MailboxCrypto) {
    /** RFC 5869 HKDF-SHA-256, L = 32: WebCrypto `deriveBits({name: "HKDF"})`. An empty salt is HashLen zeros. */
    fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray): ByteArray {
        val prk = crypto.hmacSha256(if (salt.isEmpty()) ByteArray(32) else salt, ikm)
        try {
            return crypto.hmacSha256(prk, MailboxBytes.concat(info, byteArrayOf(1))).copyOf(KDF_LENGTH_BYTES)
        } finally {
            prk.fill(0)
        }
    }

    /** kdf.ts `deriveFieldSubkey` (D5). */
    fun fieldSubkey(contentKey: ByteArray, context: MailboxAadContext): ByteArray =
        hkdf(contentKey, ByteArray(0), MailboxKdfInfo.fieldSubkey(context.fieldName, context.entityId))

    /**
     * field-open.ts `openField`: decode, rebuild the AAD from the DECODED header,
     * derive D5, decrypt. Throws when the blob does not authenticate.
     */
    fun openField(contentKey: ByteArray, context: MailboxAadContext, blob: ByteArray): ByteArray {
        val decoded = MailboxBlob.decode(blob)
        val subkey = fieldSubkey(contentKey, context)
        try {
            return crypto.aesGcmDecrypt(subkey, decoded.iv, MailboxBlob.aad(decoded.header, context), decoded.body)
                ?: throw MailboxProtocolException("sealed field did not authenticate under ${context.context}")
        } finally {
            subkey.fill(0)
        }
    }

    /**
     * field-seal.ts `sealField`: header(version, keyId), a fresh 12 byte IV, D5 of
     * [contentKey] under [context], AES-GCM over `header || 0x00 || context`.
     * [iv] is a test seam only (the vectors replay the web's IV); production
     * passes none and gets the platform CSPRNG.
     */
    fun sealField(
        contentKey: ByteArray,
        context: MailboxAadContext,
        keyId: Int,
        plaintext: ByteArray,
        iv: ByteArray = crypto.randomBytes(MailboxBlob.IV_BYTES),
        version: Int = MailboxBlob.ENC_VERSION,
    ): ByteArray {
        if (iv.size != MailboxBlob.IV_BYTES) throw MailboxProtocolException("a field IV is ${MailboxBlob.IV_BYTES} bytes")
        val header = MailboxBlob.header(version, keyId)
        val subkey = fieldSubkey(contentKey, context)
        try {
            val body = crypto.aesGcmEncrypt(subkey, iv, MailboxBlob.aad(header, context), plaintext)
            return MailboxBytes.concat(header, iv, body)
        } finally {
            subkey.fill(0)
        }
    }

    /**
     * unseal.ts `unsealContentKey`: validate the server-supplied ephemeral point
     * FIRST, ECDH, D1, AES-KW unwrap. The content key comes back as bytes the
     * caller zeroes (WebCrypto keeps it as a non-extractable HKDF handle; here a
     * byte array that lives for one open).
     */
    fun unsealContentKey(
        privatePkcs8: ByteArray,
        recipientEcdhSpki: ByteArray,
        userId: String,
        keyId: Int,
        wrapped: ByteArray,
        epkSpki: ByteArray,
    ): ByteArray {
        val point = MailboxDer.p256PublicXy(epkSpki) ?: throw MailboxProtocolException("the ephemeral key is not a P-256 SPKI")
        val shared = crypto.p256Agree(privatePkcs8, point) ?: throw MailboxProtocolException("the ephemeral key is not a valid P-256 point")
        val kek = hkdf(shared, ByteArray(0), MailboxKdfInfo.sealKek(userId, keyId, recipientEcdhSpki, epkSpki))
        shared.fill(0)
        try {
            return crypto.aesKeyUnwrap(kek, wrapped)
                ?: throw MailboxProtocolException("wrapped content key did not unwrap under this keyring, key id or recipient key")
        } finally {
            kek.fill(0)
        }
    }

    /** keyring.ts `unwrapIdentityKey`: both private halves, AES-GCM under the Account Key with their bound AAD. */
    fun unwrapIdentity(accountKey: ByteArray, userId: String, entry: KeyringEntryPayload): UnwrappedIdentity {
        if (accountKey.size != ACCOUNT_KEY_BYTES) throw MailboxProtocolException("account key must be $ACCOUNT_KEY_BYTES bytes")
        val header = MailboxBlob.header(MailboxBlob.ENC_VERSION, entry.keyId)
        fun open(part: String, wrapped: String, iv: String): ByteArray =
            crypto.aesGcmDecrypt(
                accountKey,
                MailboxBytes.fromBase64(iv),
                MailboxBlob.aad(header, MailboxAad.keyringWrap(userId, entry.keyId, part)),
                MailboxBytes.fromBase64(wrapped),
            ) ?: throw MailboxProtocolException("keyring entry ${entry.keyId} did not unwrap under this account key and user id")
        val ecdh = open("ecdh", entry.wrappedEcdhPrivate, entry.ecdhWrapIv)
        if (!crypto.p256PrivateKeyIsValid(ecdh)) {
            ecdh.fill(0)
            throw MailboxProtocolException("keyring entry ${entry.keyId} holds no P-256 private key")
        }
        val signPkcs8 = open("sign", entry.wrappedSignPrivate, entry.signWrapIv)
        val seed = MailboxDer.ed25519Seed(signPkcs8)
        signPkcs8.fill(0)
        if (seed == null) {
            ecdh.fill(0)
            throw MailboxProtocolException("keyring entry ${entry.keyId} holds no Ed25519 private key")
        }
        return UnwrappedIdentity(ecdhPkcs8 = ecdh, signSeed = seed, ecdhSpki = MailboxBytes.fromBase64(entry.ecdhSpki))
    }

    /** stream-seal.ts `streamChunkCount`: a zero byte file is one final, empty chunk. */
    fun streamChunkCount(plaintextLength: Long, chunkSize: Long): Long {
        if (chunkSize <= 0) throw MailboxProtocolException("chunk size must be a positive integer, got $chunkSize")
        if (plaintextLength < 0) throw MailboxProtocolException("plaintext length must be a non negative integer")
        return if (plaintextLength == 0L) 1 else (plaintextLength + chunkSize - 1) / chunkSize
    }

    /** stream-seal.ts `streamNonce`: prefix(7) || u32be(index) || final flag. */
    fun streamNonce(noncePrefix: ByteArray, index: Long, isFinal: Boolean): ByteArray {
        if (noncePrefix.size != STREAM_NONCE_PREFIX_BYTES) {
            throw MailboxProtocolException("nonce prefix must be $STREAM_NONCE_PREFIX_BYTES bytes, got ${noncePrefix.size}")
        }
        return MailboxBytes.concat(noncePrefix, MailboxBytes.u32be(index), byteArrayOf(if (isFinal) 1 else 0))
    }

    /** stream-seal.ts `streamChunkAad`: chunk 0 binds the whole stream, every other chunk only the file. */
    fun streamChunkAad(header: AttachmentStreamHeader, fileId: String, index: Long): ByteArray {
        val base = MailboxBlob.aad(MailboxBlob.header(header.version, header.keyId), MailboxAad.attachment(fileId))
        if (index != 0L) return base
        return MailboxBytes.concat(
            base, MailboxBytes.ZERO, MailboxBytes.u32be(header.chunkCount),
            MailboxBytes.ZERO, MailboxBytes.u64be(header.plaintextLength),
        )
    }

    /**
     * stream-open.ts `decryptAttachmentStream` over the stored object, cut as the
     * web session cuts it (`splitStreamChunks`). Every chunk authenticates under
     * its index, its final flag and the file; a truncated, reordered, extended or
     * cross-file stream throws. The plaintext comes back whole; the caller zeroes it.
     */
    fun decryptAttachment(contentKey: ByteArray, fileId: String, header: AttachmentStreamHeader, stored: ByteArray): ByteArray {
        val expected = streamChunkCount(header.plaintextLength, header.chunkSize)
        if (header.chunkCount != expected) {
            throw MailboxProtocolException(
                "header claims ${header.chunkCount} chunks but ${header.plaintextLength} bytes at ${header.chunkSize} is $expected",
            )
        }
        if (header.plaintextLength > Int.MAX_VALUE - 1) throw MailboxProtocolException("attachment too large to open on this device")
        val subkey = fieldSubkey(contentKey, MailboxAad.attachment(fileId))
        val out = ByteArray(header.plaintextLength.toInt())
        try {
            val sealedChunk = header.chunkSize + STREAM_TAG_BYTES
            var offset = 0L
            var produced = 0L
            for (index in 0 until header.chunkCount) {
                val isFinal = index == header.chunkCount - 1
                val start = minOf(offset, stored.size.toLong())
                val end = if (isFinal) stored.size.toLong() else minOf(offset + sealedChunk, stored.size.toLong())
                val chunk = stored.copyOfRange(start.toInt(), maxOf(start, end).toInt())
                offset += if (isFinal) chunk.size.toLong() else sealedChunk
                if (chunk.size < STREAM_TAG_BYTES) throw MailboxProtocolException("chunk $index is shorter than the tag")
                val plaintext = crypto.aesGcmDecrypt(
                    subkey,
                    streamNonce(header.noncePrefix, index, isFinal),
                    streamChunkAad(header, fileId, index),
                    chunk,
                ) ?: throw MailboxProtocolException("attachment chunk $index did not authenticate")
                try {
                    if (!isFinal && plaintext.size.toLong() != header.chunkSize) {
                        throw MailboxProtocolException("non final chunk $index decrypted to ${plaintext.size} bytes, expected ${header.chunkSize}")
                    }
                    if (produced + plaintext.size > header.plaintextLength) {
                        throw MailboxProtocolException("attachment decrypted past its authenticated length ${header.plaintextLength}")
                    }
                    plaintext.copyInto(out, produced.toInt())
                    produced += plaintext.size
                } finally {
                    plaintext.fill(0)
                }
            }
            if (produced != header.plaintextLength) {
                throw MailboxProtocolException("attachment decrypted to $produced bytes, authenticated length is ${header.plaintextLength}")
            }
            return out
        } catch (error: Throwable) {
            out.fill(0)
            throw error
        } finally {
            subkey.fill(0)
        }
    }

    /**
     * keyring-attestation.ts `encodeKeyringStatement`: sorted by key id, every
     * variable-length run length-prefixed. A duplicate key id throws.
     */
    fun encodeKeyringStatement(userId: String, identities: List<AttestedIdentity>): ByteArray {
        val sorted = identities.sortedBy { it.keyId }
        for (i in 1 until sorted.size) {
            if (sorted[i].keyId == sorted[i - 1].keyId) throw MailboxProtocolException("duplicate key id ${sorted[i].keyId} in keyring statement")
        }
        val parts = mutableListOf(
            MailboxBytes.utf8(KEYRING_ATTESTATION_LABEL), MailboxBytes.ZERO, MailboxBytes.utf8(userId), MailboxBytes.ZERO,
            MailboxBytes.u32be(sorted.size.toLong()),
        )
        for (identity in sorted) {
            parts += listOf(
                MailboxBytes.ZERO, MailboxBytes.u8(identity.keyId), MailboxBytes.ZERO, MailboxBytes.utf8(identity.status), MailboxBytes.ZERO,
                MailboxBytes.u32be(identity.ecdhSpki.size.toLong()), identity.ecdhSpki,
                MailboxBytes.u32be(identity.signSpki.size.toLong()), identity.signSpki,
            )
        }
        return MailboxBytes.concat(*parts.toTypedArray())
    }

    /** keyring-attestation.ts `verifyKeyringAttestation`. False, never a throw, on malformed input. */
    fun verifyKeyringAttestation(signPublicSpki: ByteArray, userId: String, identities: List<AttestedIdentity>, attestation: ByteArray): Boolean {
        val publicKey = MailboxDer.ed25519Public(signPublicSpki) ?: return false
        val statement = try {
            encodeKeyringStatement(userId, identities)
        } catch (_: MailboxProtocolException) {
            return false
        }
        return crypto.ed25519Verify(publicKey, statement, attestation)
    }

    /** ack.ts `computeIdSetDigest`: SHA-256 of the sorted ids joined by "\n" (no trailing newline). */
    fun idSetDigest(messageIds: List<String>): ByteArray {
        val sorted = messageIds.sorted()
        for (i in 1 until sorted.size) {
            if (sorted[i] == sorted[i - 1]) throw MailboxProtocolException("duplicate message id ${sorted[i]} in acknowledgement id set")
        }
        return crypto.sha256(MailboxBytes.utf8(sorted.joinToString("\n")))
    }

    /** ack.ts `encodeAckStatement`. THE FIELD ORDER IS THE WIRE CONTRACT. */
    fun encodeAckStatement(
        userId: String,
        accountId: String,
        keyId: Int,
        nonce: String,
        count: Long,
        idSetDigest: ByteArray,
        backfillCursor: String,
    ): ByteArray = MailboxBytes.concat(
        MailboxBytes.utf8(MAILBOX_ACK_LABEL), MailboxBytes.ZERO, MailboxBytes.utf8(userId), MailboxBytes.ZERO,
        MailboxBytes.utf8(accountId), MailboxBytes.ZERO, MailboxBytes.u8(keyId), MailboxBytes.ZERO,
        MailboxBytes.utf8(nonce), MailboxBytes.ZERO, MailboxBytes.u64be(count), MailboxBytes.ZERO,
        idSetDigest, MailboxBytes.ZERO, MailboxBytes.utf8(backfillCursor),
    )

    /**
     * field-verify.ts `sealedFieldMatches`: true only when `plaintext` sealed under
     * `fieldKey` with the blob's IV and header reproduces the blob byte for byte.
     */
    fun sealedFieldMatches(fieldKey: ByteArray, context: MailboxAadContext, blob: ByteArray, plaintext: ByteArray): Boolean {
        if (fieldKey.size != KDF_LENGTH_BYTES) return false
        val decoded = try {
            MailboxBlob.decode(blob)
        } catch (_: MailboxProtocolException) {
            return false
        }
        val resealed = crypto.aesGcmEncrypt(fieldKey, decoded.iv, MailboxBlob.aad(decoded.header, context), plaintext)
        val matches = MailboxBytes.constantTimeEquals(resealed, decoded.body)
        resealed.fill(0)
        return matches
    }

    companion object {
        const val KDF_LENGTH_BYTES = 32
        const val ACCOUNT_KEY_BYTES = 32
        const val STREAM_NONCE_PREFIX_BYTES = 7
        const val STREAM_TAG_BYTES = 16
        const val KEYRING_ATTESTATION_LABEL = "liaison.mailbox.keyring.v1"
        const val MAILBOX_ACK_LABEL = "liaison.mailbox.ack.v1"
    }
}

/** One key id's private halves for the unlocked session: zeroed on lock. */
class UnwrappedIdentity(val ecdhPkcs8: ByteArray, val signSeed: ByteArray, val ecdhSpki: ByteArray) {
    fun wipe() {
        ecdhPkcs8.fill(0)
        signSeed.fill(0)
    }
}

/** keyring-attestation.ts `AttestedIdentity`: public halves only. */
class AttestedIdentity(val keyId: Int, val status: String, val ecdhSpki: ByteArray, val signSpki: ByteArray)

/** stream-seal.ts `AttachmentStreamHeader`. */
class AttachmentStreamHeader(
    val version: Int,
    val keyId: Int,
    val noncePrefix: ByteArray,
    val chunkSize: Long,
    val chunkCount: Long,
    val plaintextLength: Long,
)
