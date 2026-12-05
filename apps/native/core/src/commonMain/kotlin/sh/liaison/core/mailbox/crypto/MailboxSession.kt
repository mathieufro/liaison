// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.crypto

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * The unlocked mailbox on this device: a port of the web's crypto worker session
 * (apps/web/src/modules/mailbox/crypto-session.ts) with the phones' key hygiene.
 *
 *  - The decrypted identity private keys live in this object's memory only, for
 *    the unlocked session. Nothing is persisted: there is no device lease, so
 *    every launch asks for the passphrase or the passkey again (the web's
 *    `re-prompt-each-session`). The Android Keystore is therefore not used for
 *    these keys: a Keystore entry would be the persistence the design rules out.
 *  - [lock] zeroes every byte array this session holds. The app calls it on
 *    lock, sign-out and server switch. The Account Key stays in this object's
 *    memory while unlocked, as the web worker keeps its non-extractable HKDF
 *    handle: the D7 index key seals a client job's result under
 *    `client-job:<jobId>` ([sealIndexShard]) and the D8 ledger key MACs the
 *    downgrade ledger and the agent-mail-access switch ([ledgerMac]); both are
 *    derived per call and zeroed after it. It never leaves this object. A new
 *    unlock method is minted from it only inside a MINTING window, as on the
 *    web: an unlock that asked for one (`mintWraps`, the current secret just
 *    proven) or a setup that just made the keys, closed by [endMinting] (or any
 *    lock). Any other session refuses [mintWrap] with MAILBOX_LOCKED.
 *  - [lockNow] bumps an epoch: an unlock still deriving when the session ends
 *    (sign-out, server switch) zeroes what it derived and fails MAILBOX_LOCKED
 *    instead of re-installing the keys.
 *  - Plaintext is returned to the caller and never kept here.
 *  - Legacy (Argon2id) passphrase rows are refused before any derivation with
 *    [MailboxErrorCode.MAILBOX_PASSWORD_FORMAT_UNSUPPORTED], as the web's native
 *    build does (`legacy-passphrase-kdf.native.ts`).
 *
 * Every operation runs on [dispatcher] (PBKDF2 at 600 000 iterations takes
 * seconds on a phone) and one at a time.
 */
class MailboxSession(
    crypto: MailboxCrypto,
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val protocol = MailboxProtocol(crypto)
    private val mint = MailboxKeyMint(crypto)
    private val primitives = crypto
    private val mutex = Mutex()
    @kotlin.concurrent.Volatile
    private var state: Unlocked? = null
    private val unlockedFlow = MutableStateFlow(false)

    /** True while the keyring is in memory. */
    val unlocked: StateFlow<Boolean> = unlockedFlow.asStateFlow()

    /**
     * Read from the keys themselves, never from [unlocked]: a flag can lag a
     * [lockNow] by an instant, the keys cannot (MSEC2-2).
     */
    fun isUnlocked(): Boolean = state != null

    /** The signed-in user the session was unlocked for, while unlocked. */
    fun unlockedUserId(): String? = state?.userId

    private class Unlocked(
        val userId: String,
        val identities: Map<Int, UnwrappedIdentity>,
        val activeKeyId: Int,
        val accountKey: ByteArray,
        /** crypto-session.ts `accountKeyBytes != null`: this session may mint a wrap. */
        @kotlin.concurrent.Volatile var minting: Boolean = false,
    ) {
        fun wipe() {
            identities.values.forEach { it.wipe() }
            accountKey.fill(0)
        }
    }

    /** Test seam: runs between the unlock's epoch check and the flag (MSEC2-2's window). */
    internal var beforeUnlockedFlag: (() -> Unit)? = null

    /** Bumped by every lock: an unlock that began before it may not install its keys. */
    @kotlin.concurrent.Volatile
    private var epoch = 0

    /**
     * crypto-session.ts `unlock`. [mintWraps]: keep the session able to mint a new
     * unlock method ([mintWrap]) until [endMinting]; only right after the person
     * proved the current secret, as the web's `mintWraps: true`.
     */
    suspend fun unlock(request: MailboxUnlockRequest, mintWraps: Boolean = false) {
        val startEpoch = epoch
        withContext(dispatcher) {
            mutex.withLock {
                if (request.keyring.isEmpty()) {
                    throw MailboxCryptoException(MailboxErrorCode.MAILBOX_KEYRING_UNAVAILABLE, "no keyring entry to unwrap")
                }
                val accountKey = openAccountKey(request)
                val identities = linkedMapOf<Int, UnwrappedIdentity>()
                try {
                    for (entry in request.keyring) {
                        identities[entry.keyId] = protocol.unwrapIdentity(accountKey, request.userId, entry)
                    }
                } catch (error: Throwable) {
                    identities.values.forEach { it.wipe() }
                    accountKey.fill(0)
                    throw error
                }
                wipeState()
                val next = Unlocked(request.userId, identities, activeKeyIdOf(request.keyring), accountKey, mintWraps)
                install(next, startEpoch)
            }
        }
    }

    /**
     * Open the session on a keyring this device has just made (setup): the Account
     * Key is the one the keys were generated under, so the entries are unwrapped
     * with it (the same check an unlock makes) without a second password
     * derivation. The session takes ownership of [accountKey] (zeroed on lock or
     * on failure). Opens in the minting window, as the web's setup does, for the
     * passkey offer that follows; the caller ends it with [endMinting].
     */
    suspend fun adopt(userId: String, accountKey: ByteArray, keyring: List<KeyringEntryPayload>) {
        val startEpoch = epoch
        withContext(dispatcher) {
            mutex.withLock {
                if (keyring.isEmpty() || accountKey.size != MailboxProtocol.ACCOUNT_KEY_BYTES) {
                    accountKey.fill(0)
                    throw MailboxCryptoException(MailboxErrorCode.MAILBOX_KEYRING_UNAVAILABLE, "no keyring entry to open")
                }
                val identities = linkedMapOf<Int, UnwrappedIdentity>()
                try {
                    for (entry in keyring) identities[entry.keyId] = protocol.unwrapIdentity(accountKey, userId, entry)
                } catch (error: Throwable) {
                    identities.values.forEach { it.wipe() }
                    accountKey.fill(0)
                    throw error
                }
                wipeState()
                install(Unlocked(userId, identities, activeKeyIdOf(keyring), accountKey, minting = true), startEpoch)
            }
        }
    }

    /** Installs [next] under the epoch checks (MSEC2-2): a lock during the unlock wins. */
    private fun install(next: Unlocked, startEpoch: Int) {
        state = next
        // Checked AFTER the keys are installed: a lockNow() bumps the epoch before it
        // wipes, so either its wipe runs after this assignment, or this sees its bump.
        if (epoch != startEpoch) {
            if (state === next) state = null
            next.wipe()
            unlockedFlow.value = false
            throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED, "the session ended during the unlock")
        }
        beforeUnlockedFlag?.invoke()
        unlockedFlow.value = true
        // A lockNow() between the check above and the flag (it runs without the
        // mutex) set the flag to false first: this read of its epoch bump puts it
        // back, so the flag never says UNLOCKED over wiped keys (MSEC2-2).
        if (epoch != startEpoch) {
            if (state === next) state = null
            next.wipe()
            unlockedFlow.value = false
            throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED, "the session ended during the unlock")
        }
    }

    /**
     * crypto-session.ts `mintWrap`: a new unlock method for the mailbox open right
     * now, under its own Account Key, which never leaves this object. Only inside
     * the minting window (else MAILBOX_LOCKED, as the web). A password wrap gets a
     * fresh 16 byte salt; a passkey wrap is unwrapped again under the same PRF
     * output and compared before it is returned (MAILBOX_DEVICE_PRF_MISMATCH if not).
     */
    suspend fun mintWrap(request: MintWrapRequest): MintedWrap = locked { current ->
        if (!current.minting) {
            throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED, "this session cannot add an unlock method: unlock again first")
        }
        when (request) {
            is MintWrapRequest.Passphrase -> {
                val salt = primitives.randomBytes(MailboxKeyMint.PASSPHRASE_SALT_BYTES)
                mint.wrapWithPassphrase(current.accountKey, request.passphrase, salt, current.userId)
            }
            is MintWrapRequest.PasskeyPrf -> {
                val prf = MailboxBytes.fromBase64(request.prfSecret)
                try {
                    mint.provenPasskeyWrap(
                        current.accountKey, prf, MailboxBytes.fromBase64(request.salt), current.userId,
                        MailboxBytes.fromBase64(request.credentialId),
                    )
                } finally {
                    prf.fill(0)
                }
            }
        }
    }

    /** crypto-session.ts `endMinting`: the session can no longer mint. Idempotent. */
    fun endMinting() {
        state?.minting = false
    }

    private fun openAccountKey(request: MailboxUnlockRequest): ByteArray {
        val wrap = request.wrap
        val params = wrap.kdfParams
        val salt = params?.salt?.let(MailboxBytes::fromBase64)
            ?: throw MailboxCryptoException(MailboxErrorCode.MAILBOX_UNLOCK_REFUSED, "this wrap is missing its salt")
        val wrapped = MailboxBytes.fromBase64(wrap.wrappedAccountKey)
        val kek: ByteArray = when (request.method) {
            MailboxUnlockMethod.PASSPHRASE -> {
                val kdf = params.kdf
                    ?: throw MailboxCryptoException(
                        MailboxErrorCode.MAILBOX_PASSWORD_FORMAT_UNSUPPORTED,
                        "this mailbox password row is in a format this app cannot open",
                    )
                if (kdf != PASSPHRASE_KDF) runtimeFailed("this passphrase wrap names a KDF this client does not know")
                val iterations = params.iterations
                if (iterations == null || iterations < 1 || iterations > PBKDF2_MAX_ITERATIONS) {
                    runtimeFailed("this passphrase wrap carries an invalid iteration count")
                }
                val password = MailboxBytes.utf8(primitives.normalizeNfkc(request.secret))
                val pbkdf2 = primitives.pbkdf2Sha256(password, salt, iterations.toInt(), 32)
                password.fill(0)
                try {
                    protocol.hkdf(pbkdf2, salt, MailboxKdfInfo.passphrasePbkdf2WrapKek(request.userId))
                } finally {
                    pbkdf2.fill(0)
                }
            }
            MailboxUnlockMethod.PASSKEY_PRF -> {
                val credentialId = params.credentialId?.let(MailboxBytes::fromBase64)
                    ?: runtimeFailed("passkey wrap is missing its credential id")
                val prf = MailboxBytes.fromBase64(request.secret)
                try {
                    protocol.hkdf(prf, salt, MailboxKdfInfo.passkeyWrapKek(request.userId, credentialId))
                } finally {
                    prf.fill(0)
                }
            }
        }
        val accountKey = try {
            primitives.aesKeyUnwrap(kek, wrapped)
        } catch (e: MailboxPrimitiveUnavailable) {
            // The platform could not run AES-KW: never reported as a wrong secret.
            runtimeFailed(e.message ?: "the platform cannot run AES-KW")
        } finally {
            kek.fill(0)
        }
        if (accountKey == null) {
            throw when (request.method) {
                MailboxUnlockMethod.PASSKEY_PRF ->
                    MailboxCryptoException(MailboxErrorCode.MAILBOX_DEVICE_PRF_MISMATCH, "this device's passkey cannot unlock this mailbox")
                MailboxUnlockMethod.PASSPHRASE ->
                    MailboxCryptoException(MailboxErrorCode.MAILBOX_UNLOCK_REFUSED, "that secret does not unlock this mailbox")
            }
        }
        if (accountKey.size != MailboxProtocol.ACCOUNT_KEY_BYTES) {
            accountKey.fill(0)
            runtimeFailed("the unwrapped account key has the wrong length")
        }
        return accountKey
    }

    private fun runtimeFailed(detail: String): Nothing =
        throw MailboxCryptoException(MailboxErrorCode.MAILBOX_RUNTIME_FAILED, detail)

    private fun activeKeyIdOf(keyring: List<KeyringEntryPayload>): Int =
        keyring.firstOrNull { it.status == "active" }?.keyId ?: keyring.maxOf { it.keyId }

    private fun requireUnlocked(): Unlocked = state ?: throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED)

    private fun identityFor(current: Unlocked, keyId: Int): UnwrappedIdentity =
        current.identities[keyId]
            ?: throw MailboxCryptoException(MailboxErrorCode.MAILBOX_KEYRING_UNAVAILABLE, "this keyring has no key id $keyId")

    private fun contentKey(current: Unlocked, keyId: Int, wrapped: String, epk: String): ByteArray {
        val identity = identityFor(current, keyId)
        return protocol.unsealContentKey(
            privatePkcs8 = identity.ecdhPkcs8,
            recipientEcdhSpki = identity.ecdhSpki,
            userId = current.userId,
            keyId = keyId,
            wrapped = MailboxBytes.fromBase64(wrapped),
            epkSpki = MailboxBytes.fromBase64(epk),
        )
    }

    /** crypto-session.ts `openTextField`. */
    private fun openText(
        contentKey: ByteArray,
        blob: String?,
        context: MailboxAadContext,
        keys: MutableMap<String, String>?,
        field: String,
    ): String? {
        if (blob.isNullOrEmpty()) return null
        val bytes = protocol.openField(contentKey, context, MailboxBytes.fromBase64(blob))
        val text = MailboxBytes.decodeUtf8(bytes, exact = keys != null)
        bytes.fill(0)
        if (keys != null) {
            val subkey = protocol.fieldSubkey(contentKey, context)
            keys[field] = MailboxBytes.toBase64(subkey)
            subkey.fill(0)
        }
        return text
    }

    /**
     * One operation under the keys. [lockNow] zeroes them at once, without the
     * mutex, so a body already running may read half-zeroed bytes: whatever it
     * produced (a seal under a wrong key, a MAC, an error) is discarded when the
     * epoch moved meanwhile, and the caller gets MAILBOX_LOCKED (MSEC2-2).
     */
    private suspend fun <T> locked(body: (Unlocked) -> T): T = withContext(dispatcher) {
        mutex.withLock {
            val startEpoch = epoch
            val current = requireUnlocked()
            val result = try {
                body(current)
            } catch (e: Throwable) {
                if (epoch != startEpoch) throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED, "the mailbox locked during the operation")
                throw e
            }
            if (epoch != startEpoch) throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED, "the mailbox locked during the operation")
            result
        }
    }

    /** crypto-session.ts `openMessage`. */
    suspend fun openMessage(sealed: SealedMessagePayload, withFieldKeys: Boolean = false): OpenedMessage = locked { current ->
        val key = contentKey(current, sealed.encKeyId, sealed.contentKeyWrapped, sealed.contentKeyEpk)
        try {
            val keys = if (withFieldKeys) linkedMapOf<String, String>() else null
            val id = sealed.id
            val subject = openText(key, sealed.subjectCiphertext, MailboxAad.messageSubject(id), keys, "subject")
            val textBody = openText(key, sealed.textBodyCiphertext, MailboxAad.messageTextBody(id), keys, "textBody")
            val htmlBody = openText(key, sealed.htmlBodyCiphertext, MailboxAad.messageHtmlBody(id), keys, "htmlBody")
            val snippet = openText(key, sealed.snippetCiphertext, MailboxAad.messageSnippet(id), keys, "snippet")
            val rawHeaders = if (!sealed.rawHeadersCiphertext.isNullOrEmpty()) {
                openText(key, sealed.rawHeadersCiphertext, MailboxAad.messageHeaders(id), keys, "rawHeaders")
            } else {
                null
            }
            OpenedMessage(id, subject, textBody, htmlBody, snippet, rawHeaders, keys)
        } finally {
            key.fill(0)
        }
    }

    /** crypto-session.ts `openConversation`: a row pointing at a message opens under that message's contexts. */
    suspend fun openConversation(sealed: SealedConversationPayload, withFieldKeys: Boolean = false): OpenedConversation = locked { current ->
        val key = contentKey(current, sealed.encKeyId, sealed.contentKeyWrapped, sealed.contentKeyEpk)
        try {
            val keys = if (withFieldKeys) linkedMapOf<String, String>() else null
            val source = sealed.sourceMessageId
            val subject = openText(
                key, sealed.subjectCiphertext,
                if (source != null) MailboxAad.messageSubject(source) else MailboxAad.conversationSubject(sealed.id),
                keys, "subject",
            )
            val snippet = openText(
                key, sealed.snippetCiphertext,
                if (source != null) MailboxAad.messageSnippet(source) else MailboxAad.conversationSnippet(sealed.id),
                keys, "snippet",
            )
            OpenedConversation(sealed.id, subject, snippet, keys)
        } finally {
            key.fill(0)
        }
    }

    /** crypto-session.ts `openApprovalDraft`. */
    suspend fun openApprovalDraft(sealed: SealedApprovalDraft, withFieldKeys: Boolean = false): OpenedApprovalDraft = locked { current ->
        val key = contentKey(current, sealed.encKeyId, sealed.contentKeyWrapped, sealed.contentKeyEpk)
        try {
            val keys = if (withFieldKeys) linkedMapOf<String, String>() else null
            val id = sealed.approvalRequestId
            OpenedApprovalDraft(
                approvalRequestId = id,
                subject = openText(key, sealed.subjectCiphertext, MailboxAad.draftSubject(id), keys, "subject"),
                textBody = openText(key, sealed.bodyCiphertext, MailboxAad.draftBody(id), keys, "textBody"),
                htmlBody = openText(key, sealed.htmlBodyCiphertext, MailboxAad.draftBody("$id:html"), keys, "htmlBody"),
                note = openText(key, sealed.noteCiphertext, MailboxAad.draftBody("$id:note"), keys, "note"),
                fieldKeys = keys,
            )
        } finally {
            key.fill(0)
        }
    }

    /** crypto-session.ts `openAttachment`: the whole STREAM, every chunk authenticated, nothing past its length. */
    suspend fun openAttachment(sealed: SealedAttachmentPayload, withFieldKeys: Boolean = false): OpenedAttachment = locked { current ->
        val key = contentKey(current, sealed.encKeyId, sealed.contentKeyWrapped, sealed.contentKeyEpk)
        try {
            val header = AttachmentStreamHeader(
                version = sealed.encVersion,
                keyId = sealed.encKeyId,
                noncePrefix = MailboxBytes.fromBase64(sealed.noncePrefix),
                chunkSize = sealed.chunkSize,
                chunkCount = sealed.chunkCount,
                plaintextLength = sealed.plaintextLength,
            )
            val bytes = protocol.decryptAttachment(key, sealed.fileId, header, MailboxBytes.fromBase64(sealed.ciphertext))
            val fieldKey = if (withFieldKeys) {
                val subkey = protocol.fieldSubkey(key, MailboxAad.attachment(sealed.fileId))
                MailboxBytes.toBase64(subkey).also { subkey.fill(0) }
            } else {
                null
            }
            OpenedAttachment(sealed.fileId, bytes, fieldKey)
        } finally {
            key.fill(0)
        }
    }

    /** crypto-session.ts `verifySeals`: does each row carry a seal this keyring opens? */
    suspend fun verifySeals(rows: List<SealedMessagePayload>): List<SealVerdict> = locked { current ->
        rows.map { row ->
            val sealed = row.encVersion == MailboxBlob.ENC_VERSION && row.contentKeyWrapped.isNotEmpty() && row.contentKeyEpk.isNotEmpty()
            if (!sealed) return@map SealVerdict(row.id, sealed = false, opens = false, keyId = row.encKeyId)
            if (current.identities[row.encKeyId] == null) return@map SealVerdict(row.id, sealed = true, opens = false, keyId = row.encKeyId)
            val opens = try {
                contentKey(current, row.encKeyId, row.contentKeyWrapped, row.contentKeyEpk).fill(0)
                true
            } catch (_: Exception) {
                false
            }
            SealVerdict(row.id, sealed = true, opens = opens, keyId = row.encKeyId)
        }
    }

    /** crypto-session.ts `signAck`, under the active identity. */
    suspend fun signAck(statement: MailboxAckRequest): MailboxAckSigned = locked { current ->
        val identity = current.identities[current.activeKeyId]
            ?: throw MailboxCryptoException(MailboxErrorCode.MAILBOX_KEYRING_UNAVAILABLE, "no active identity")
        val bytes = protocol.encodeAckStatement(
            userId = current.userId,
            accountId = statement.accountId,
            keyId = current.activeKeyId,
            nonce = statement.nonce,
            count = statement.count,
            idSetDigest = MailboxBytes.fromBase64(statement.idSetDigest),
            backfillCursor = statement.backfillCursor,
        )
        MailboxAckSigned(current.activeKeyId, MailboxBytes.toBase64(primitives.ed25519Sign(identity.signSeed, bytes)))
    }

    /** Zero every key byte and forget the keyring. Safe to call when locked. */
    suspend fun lock() {
        epoch++
        mutex.withLock { wipeState() }
    }

    /**
     * [lock] without waiting for an operation in flight (sign-out, server switch, the
     * app leaving the screen for good): the keys are zeroed at once; an open that was
     * running then fails to authenticate instead of finishing.
     */
    fun lockNow() {
        epoch++
        wipeState()
    }

    private fun wipeState() {
        val current = state
        state = null
        unlockedFlow.value = false
        current?.wipe()
    }

    /** kdf.ts `deriveIndexKey` (D7) for one shard, zeroed after [body]. */
    private fun <T> withIndexKey(current: Unlocked, shardId: String, body: (ByteArray) -> T): T {
        val indexKey = protocol.hkdf(current.accountKey, ByteArray(0), MailboxKdfInfo.indexKey(current.userId, shardId))
        try {
            return body(indexKey)
        } finally {
            indexKey.fill(0)
        }
    }

    /**
     * crypto-session.ts `sealIndexShard`: D7 under [shardId], sealed as a field of
     * context `mail.index:<userId>:<shardId>` under the active key id. A client
     * job's result is sealed under `client-job:<jobId>`, so the server stores a
     * blob only this person's keyring opens. [iv] is the vectors' seam.
     */
    suspend fun sealIndexShard(shardId: String, plaintext: String, iv: ByteArray? = null): String = locked { current ->
        withIndexKey(current, shardId) { indexKey ->
            val bytes = MailboxBytes.utf8(plaintext)
            try {
                val context = MailboxAad.index(current.userId, shardId)
                val blob = if (iv != null) {
                    protocol.sealField(indexKey, context, current.activeKeyId, bytes, iv)
                } else {
                    protocol.sealField(indexKey, context, current.activeKeyId, bytes)
                }
                MailboxBytes.toBase64(blob)
            } finally {
                bytes.fill(0)
            }
        }
    }

    /** crypto-session.ts `openIndexShard`. Throws when the blob does not authenticate under [shardId]. */
    suspend fun openIndexShard(shardId: String, blob: String): String = locked { current ->
        withIndexKey(current, shardId) { indexKey ->
            val bytes = protocol.openField(indexKey, MailboxAad.index(current.userId, shardId), MailboxBytes.fromBase64(blob))
            try {
                MailboxBytes.decodeUtf8(bytes, exact = false)
            } finally {
                bytes.fill(0)
            }
        }
    }

    /**
     * crypto-session.ts `ledgerMac`: HMAC-SHA-256 under D8 over each statement's
     * UTF-8, base64. The downgrade ledger and the agent-mail-access switch.
     */
    suspend fun ledgerMac(statements: List<String>): List<String> = locked { current ->
        val macKey = protocol.hkdf(current.accountKey, ByteArray(0), MailboxKdfInfo.ledgerMacKey(current.userId))
        try {
            statements.map { MailboxBytes.toBase64(primitives.hmacSha256(macKey, MailboxBytes.utf8(it))) }
        } finally {
            macKey.fill(0)
        }
    }

    companion object {
        /** wraps.ts `PASSPHRASE_KDF`. */
        const val PASSPHRASE_KDF = "pbkdf2-sha256"

        /** wraps.ts `PBKDF2_MAX_ITERATIONS`: a hostile row cannot hang the unlock. */
        const val PBKDF2_MAX_ITERATIONS = 10_000_000L

        /** wraps.ts `PBKDF2_ITERATIONS`: what every new password wrap uses (the OWASP figure). */
        const val PBKDF2_ITERATIONS = 600_000
    }
}
