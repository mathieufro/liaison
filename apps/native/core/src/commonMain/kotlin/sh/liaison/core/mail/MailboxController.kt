// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.EnrollMailboxKeyringDataIdentitiesItemStatus
import sh.liaison.core.contract.EnrollMailboxKeyringDataWrapsItemType
import sh.liaison.core.contract.GetFileMetadataData
import sh.liaison.core.contract.GetMailboxKeyringData
import sh.liaison.core.contract.RecordMailboxIntegrityAlarmClearedRequest
import sh.liaison.core.contract.RecordMailboxIntegrityAlarmClearedRequestFindingsItem
import sh.liaison.core.mailbox.crypto.KeyringEntryPayload
import sh.liaison.core.mailbox.crypto.LedgerMeta
import sh.liaison.core.mailbox.crypto.MailboxLedger
import sh.liaison.core.mailbox.crypto.MailboxLedgerFormat
import sh.liaison.core.mailbox.crypto.MailboxLedgerStore
import sh.liaison.core.mailbox.crypto.MailboxBytes
import sh.liaison.core.mailbox.crypto.MailboxCrypto
import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxErrorCode
import sh.liaison.core.mailbox.crypto.MailboxFinding
import sh.liaison.core.mailbox.crypto.MailboxIdentityView
import sh.liaison.core.mailbox.crypto.MailboxIntegrity
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.core.mailbox.crypto.MailboxUnlockRequest
import sh.liaison.core.mailbox.crypto.OpenedConversation
import sh.liaison.core.mailbox.crypto.OpenedMessage
import sh.liaison.core.mailbox.crypto.SealedAttachmentPayload
import sh.liaison.core.mailbox.crypto.SealedMessagePayload
import sh.liaison.core.mailbox.crypto.WrapBlobPayload
import sh.liaison.core.mailbox.crypto.WrapKdfParamsPayload
import sh.liaison.core.platform.SecureStore

/** Where the person's private mailbox stands on this device. */
enum class MailboxStatus {
    /** Not read yet (or the read failed: [MailboxState.loadFailed]). */
    UNKNOWN,

    /**
     * Nothing to unlock: no keyring (not enrolled yet), or a keyring but none of the
     * person's own mailboxes is zero-access (made transparent: the server reads it, P8-F40).
     */
    NOT_ENROLLED,

    LOCKED,
    UNLOCKED,
}

/** One way to unlock, from the person's enrolled wraps (a recovery phrase is not one on a phone). */
data class MailboxUnlockOption(val wrapId: String, val method: MailboxUnlockMethod, val label: String?)

data class MailboxState(
    val status: MailboxStatus = MailboxStatus.UNKNOWN,
    val loadFailed: Boolean = false,
    val options: List<MailboxUnlockOption> = emptyList(),
    /** The last unlock or open failure, as the web's codes (the screen words it). */
    val lastError: MailboxErrorCode? = null,
    /** The downgrade alarm: what the checks found, until the owner clears it with proof. */
    val findings: List<MailboxFinding> = emptyList(),
    val unlocking: Boolean = false,
) {
    val hasPassphrase: Boolean get() = options.any { it.method == MailboxUnlockMethod.PASSPHRASE }
    val hasPasskey: Boolean get() = options.any { it.method == MailboxUnlockMethod.PASSKEY_PRF }
}

/** What clearing the alarm did (web alarm-clear.ts `AlarmClearOutcome`). */
enum class AlarmClearOutcome { CLEARED, REFUSED, NOT_RECORDED }

/**
 * The private mailbox of the signed-in person on one server: the port of the
 * web's mailbox-store (load the keyring, unlock with a wrap, lock, open sealed
 * rows) and of its downgrade alarm host. Holds one [MailboxSession]: the keys are
 * in its memory only, for this unlocked session.
 *
 * [pins] keeps one PUBLIC value per server and person: the signing key of the
 * keyring that last unlocked here (the web's cached keyring), against which every
 * later keyring listing must be attested. Trust on first unlock, as on the web.
 * [wipe] (sign-out, server switch) locks and forgets it.
 */
class MailboxController(
    private val api: LiaisonApi,
    crypto: MailboxCrypto,
    userId: String,
    private val pins: SecureStore?,
    private val nowIso: () -> String,
    val session: MailboxSession = MailboxSession(crypto),
) {
    /**
     * Whose mailbox. Every key of it is derived with this id, so a controller made before
     * the app knew its user (Android made it right after sign-in, before the profile
     * arrived) refused the right password (P8-F36): an empty id is read from the server
     * at the first load or unlock instead.
     */
    private var userId: String = userId

    /** The user id, from the server when the app did not know it yet. */
    private suspend fun ensureUserId(): Boolean {
        if (userId.isNotBlank()) return true
        userId = try {
            api.getOwnProfile().id
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            return false
        }
        return userId.isNotBlank()
    }

    private val integrity = MailboxIntegrity(crypto)
    private val primitives = crypto

    /** Bumped by [wipe]: an unlock still running when the session ends installs nothing. */
    @kotlin.concurrent.Volatile
    private var generation = 0

    /** The downgrade records (alarm, ledger) in the private store, per server and person. */
    private val records: MailboxLedgerStore? = pins?.let { store ->
        object : MailboxLedgerStore {
            override fun get(key: String): String? = store.get("$key|${api.server.origin}")

            override fun put(key: String, value: String) = store.set("$key|${api.server.origin}", value)
        }
    }
    private val alarmKey: String get() = "mailbox-alarm:$userId"
    private var ledger: MailboxLedger? = null
    private val _state = MutableStateFlow(MailboxState())
    val state: StateFlow<MailboxState> = _state.asStateFlow()
    private var keyring: GetMailboxKeyringData? = null

    private val pinKey: String get() = "mailbox.signPin|${api.server.origin}|$userId"

    /** web `loadMailboxKeyring`: enrolled when an identity is active. */
    @Throws(CancellationException::class)
    suspend fun load() {
        ensureUserId()
        restoreAlarm()
        val view = try {
            api.getMailboxKeyring()
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            _state.update { it.copy(loadFailed = true) }
            return
        }
        keyring = view
        val enrolled = view.identities.any { it.status == EnrollMailboxKeyringDataIdentitiesItemStatus.ACTIVE }
        val options = view.wraps.mapNotNull { w ->
            when (w.type) {
                EnrollMailboxKeyringDataWrapsItemType.PASSPHRASE -> MailboxUnlockOption(w.id, MailboxUnlockMethod.PASSPHRASE, w.label)
                EnrollMailboxKeyringDataWrapsItemType.PASSKEY_PRF -> MailboxUnlockOption(w.id, MailboxUnlockMethod.PASSKEY_PRF, w.label)
                else -> null
            }
        }
        // The keyring outlives "Make transparent": what decides whether there is anything to
        // unlock is the mode of the person's own mailboxes, read on every load (P8-F40).
        val needsUnlock = if (enrolled) ownMailboxNeedsUnlock() else false
        _state.update {
            it.copy(
                status = when {
                    !enrolled || needsUnlock == false -> MailboxStatus.NOT_ENROLLED
                    session.isUnlocked() -> MailboxStatus.UNLOCKED
                    else -> MailboxStatus.LOCKED
                },
                loadFailed = false,
                options = options,
            )
        }
    }

    /**
     * Whether any of the person's own personal mailboxes is zero-access (web
     * `ownMailboxNeedsUnlock`): private (`ready`, `blocked`, `paused`) or moving between
     * modes (its content may still be sealed to the keyring). Null when the list cannot be
     * read: the keyring alone decides then, as before.
     */
    private suspend fun ownMailboxNeedsUnlock(): Boolean? {
        // Whose mailboxes: unknown when the profile could not be read, and then nothing hides the unlock.
        if (!ensureUserId()) return null
        val accounts = try {
            api.listMailAccounts()
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            return null
        }
        return accounts.any { a ->
            a.ownerType.wire == "user" && a.ownerId == userId &&
                (a.encryptionState?.wire in ZERO_ACCESS_STATES || a.encryptionConversion != null)
        }
    }

    /** The key ids of the active identities: the unlock assertion's `keyIds` (metadata, never key material). */
    fun activeKeyIds(): List<Int> =
        keyring?.identities.orEmpty()
            .filter { it.status == EnrollMailboxKeyringDataIdentitiesItemStatus.ACTIVE }
            .map { it.keyId.toInt() }

    private fun entries(view: GetMailboxKeyringData): List<KeyringEntryPayload> =
        view.identities.mapNotNull { i ->
            val ecdh = i.wrappedEcdhPrivate ?: return@mapNotNull null
            val sign = i.wrappedSignPrivate ?: return@mapNotNull null
            val ecdhIv = i.ecdhWrapIv ?: return@mapNotNull null
            val signIv = i.signWrapIv ?: return@mapNotNull null
            KeyringEntryPayload(i.keyId.toInt(), i.status.wire, i.ecdhPublicKey, i.signPublicKey, ecdh, sign, ecdhIv, signIv)
        }

    /**
     * web `unlockMailbox`: the wrap's blob, the keyring fresh from the server, the
     * secret ([resolveSecret]: the passphrase as typed, or the passkey ceremony's PRF
     * output in base64), then the session. True when unlocked. A ceremony that
     * throws is `MAILBOX_PASSKEY_CEREMONY_FAILED`; nothing is retried by itself.
     */
    @Throws(CancellationException::class)
    suspend fun unlock(option: MailboxUnlockOption, resolveSecret: suspend (WrapBlobPayload) -> String): Boolean {
        val started = generation
        _state.update { it.copy(unlocking = true, lastError = null) }
        try {
            // Every key is derived with the user's id: without it the right password would
            // read as a wrong one. Say the keyring is not ready instead (P8-F36).
            if (!ensureUserId()) return fail(MailboxErrorCode.MAILBOX_KEYRING_UNAVAILABLE)
            val blob = try {
                api.getMailboxWrapBlob(option.wrapId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                return fail(MailboxErrorCode.MAILBOX_KEYRING_UNAVAILABLE)
            }
            val view = try {
                api.getMailboxKeyring().also { keyring = it }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                keyring
            }
            val entries = view?.let(::entries).orEmpty()
            if (entries.isEmpty()) return fail(MailboxErrorCode.MAILBOX_KEYRING_UNAVAILABLE)
            val wrap = WrapBlobPayload(
                id = option.wrapId,
                wrapType = option.method.wire,
                wrappedAccountKey = blob.wrappedAccountKey,
                kdfParams = blob.kdfParams?.let { p ->
                    WrapKdfParamsPayload(
                        salt = (p["salt"] as? JsonPrimitive)?.contentOrNull,
                        credentialId = (p["credentialId"] as? JsonPrimitive)?.contentOrNull,
                        kdf = (p["kdf"] as? JsonPrimitive)?.contentOrNull,
                        iterations = (p["iterations"] as? JsonPrimitive)?.longOrNull,
                    )
                },
            )
            val secret = try {
                resolveSecret(wrap)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return fail(MailboxErrorCode.MAILBOX_PASSKEY_CEREMONY_FAILED)
            }
            try {
                session.unlock(MailboxUnlockRequest(userId, option.method, secret, wrap, entries))
            } catch (e: MailboxCryptoException) {
                if (generation != started) return false
                return fail(e.code)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (generation != started) return false
                return fail(MailboxErrorCode.MAILBOX_RUNTIME_FAILED)
            }
            // Wiped (sign-out, server switch) while the secret was being derived: the
            // keys this unlock installed go at once, and nothing is written back.
            if (generation != started) {
                session.lockNow()
                return false
            }
            // The keyring just opened under the person's own Account Key: it is theirs.
            val active = entries.firstOrNull { it.status == "active" } ?: entries.maxBy { it.keyId }
            pins?.set(pinKey, active.signSpki)
            _state.update { it.copy(status = MailboxStatus.UNLOCKED, lastError = null) }
            return true
        } finally {
            if (generation == started) _state.update { it.copy(unlocking = false) }
        }
    }

    private fun fail(code: MailboxErrorCode): Boolean {
        _state.update { it.copy(lastError = code, status = if (session.isUnlocked()) MailboxStatus.UNLOCKED else it.status) }
        return false
    }

    /** Lock: every key byte zeroed. The opened text the screens hold goes with it (they watch [state]). */
    suspend fun lock() {
        session.lock()
        _state.update { if (it.status == MailboxStatus.UNLOCKED) it.copy(status = MailboxStatus.LOCKED) else it }
    }

    /**
     * Sign-out or server switch: lock at once and forget the pinned key. The
     * persisted alarm and ledger stay (downgrade-detector.ts): a session the
     * SERVER ends must not be a way to silence an alarm; only [clearAlarm], with
     * proof, takes findings back.
     */
    fun wipe() {
        generation++
        session.lockNow()
        pins?.remove(pinKey)
        keyring = null
        ledger = null
        _state.value = MailboxState()
    }

    private fun opened(code: MailboxErrorCode) {
        _state.update {
            it.copy(lastError = code, status = if (code == MailboxErrorCode.MAILBOX_LOCKED && it.status == MailboxStatus.UNLOCKED) MailboxStatus.LOCKED else it.status)
        }
    }

    /** The row's subject and snippet, or null (locked, or this keyring does not open it). */
    @Throws(CancellationException::class)
    suspend fun open(row: MailRow): OpenedConversation? {
        val sealed = row.sealed ?: return null
        if (!session.isUnlocked()) return null
        return try {
            session.openConversation(sealed)
        } catch (e: MailboxCryptoException) {
            opened(e.code)
            null
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    /** The message's text, or null (locked, or it does not authenticate: shown as "could not be opened"). */
    @Throws(CancellationException::class)
    suspend fun open(message: MailMessage): OpenedMessage? {
        val sealed = message.sealed ?: return null
        if (!session.isUnlocked()) return null
        return try {
            session.openMessage(sealed)
        } catch (e: MailboxCryptoException) {
            opened(e.code)
            null
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    /**
     * An attachment's bytes: as stored when it is not sealed, else opened (every
     * chunk authenticated). Null when locked or when it does not open. The caller
     * zeroes the bytes once shown or saved; nothing here writes them anywhere.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun attachmentBytes(metadata: GetFileMetadataData, stored: ByteArray): ByteArray? {
        val e = metadata.encryption ?: return stored
        if (!session.isUnlocked()) return null
        if (e.plaintextLength > ATTACHMENT_OPEN_MAX_BYTES) return null
        return try {
            session.openAttachment(
                SealedAttachmentPayload(
                    fileId = metadata.id,
                    encVersion = e.encVersion.toInt(),
                    encKeyId = e.keyId.toInt(),
                    contentKeyWrapped = e.contentKeyWrappedBase64,
                    contentKeyEpk = e.contentKeyEpkBase64,
                    chunkSize = e.chunkSize,
                    chunkCount = e.chunkCount,
                    plaintextLength = e.plaintextLength,
                    noncePrefix = e.noncePrefixBase64,
                    ciphertext = MailboxBytes.toBase64(stored),
                ),
            ).bytes
        } catch (err: MailboxCryptoException) {
            opened(err.code)
            null
        } catch (err: CancellationException) {
            throw err
        } catch (_: Exception) {
            null
        } finally {
            stored.fill(0)
        }
    }

    /**
     * The downgrade checks over the sealed rows the screen just read (web
     * `runDowngradeSweep`): attestation of the listed keyring against the pinned
     * signing key, a seal on every row of a private mailbox that this keyring
     * opens, then the per-device MAC ledger: each newly verified row is recorded
     * once ([meta]: its Message-ID and date), the chain is re-checked, and every
     * recorded row the screen read again must carry the same ciphertext. The
     * screen's rows are a page, never an authoritative listing, so absence is
     * not a deletion. New findings join the alarm and are persisted.
     */
    @Throws(CancellationException::class)
    suspend fun verify(rows: List<SealedMessagePayload>, meta: Map<String, LedgerMeta> = emptyMap()) {
        val pinned = pins?.get(pinKey) ?: return
        val view = keyring ?: return
        val identities = view.identities.map {
            MailboxIdentityView(it.keyId.toInt(), it.status.wire, it.ecdhPublicKey, it.signPublicKey, it.attestation)
        }
        val found = mutableListOf<MailboxFinding>()
        try {
            val report = integrity.verifySyncBatch(userId, identities, pinned, rows, session, nowIso())
            found += report.findings
            val records = records
            if (records != null && session.isUnlocked()) {
                val open = ledger ?: MailboxLedger.open(primitives, records, userId, nowIso()) { session.ledgerMac(it) }
                    .also { ledger = it; found += it.openFindings }
                val known = open.knownIds()
                val byId = rows.associateBy { it.id }
                val toRecord = report.verifiedIds.filter { it !in known }.mapNotNull { id ->
                    byId[id]?.let { MailboxLedgerFormat.rowFromSealed(primitives, it, meta[id] ?: LedgerMeta("", "")) }
                }
                open.append(toRecord)
                found += open.verifyChain(nowIso())
                found += open.verifyAgainstServer(rows, authoritative = false, detectedAt = nowIso())
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // A check that could not run is not a finding (locked mid-way, a store error).
        }
        raise(found)
    }

    /**
     * MSEC2-4: the ledger against an AUTHORITATIVE listing of its own rows. Every
     * message the ledger recorded is asked for by id from the sealed listing
     * ([fetchByIds]: the owner-scoped `sync-cursor?ids=`), so the answer is the
     * complete server-side set for exactly the range the ledger covers. A recorded
     * message that does not come back was deleted (or unsealed) by the server:
     * `ledger-row-missing`; one that comes back changed: `ledger-ciphertext-changed`.
     * Runs only while unlocked; a check that cannot run (offline, a store error) is
     * not a finding.
     */
    @Throws(CancellationException::class)
    suspend fun verifyLedgerAgainstServer(fetchByIds: suspend (List<String>) -> Map<String, SealedMessagePayload>) {
        if (pins?.get(pinKey) == null) return
        val records = records ?: return
        if (!session.isUnlocked()) return
        val found = mutableListOf<MailboxFinding>()
        try {
            val open = ledger ?: MailboxLedger.open(primitives, records, userId, nowIso()) { session.ledgerMac(it) }
                .also { ledger = it; found += it.openFindings }
            val known = open.knownIds().sorted()
            if (known.isEmpty()) {
                raise(found)
                return
            }
            val rows = fetchByIds(known)
            found += open.verifyAgainstServer(known.mapNotNull { rows[it] }, authoritative = true, detectedAt = nowIso())
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Not a finding: the listing could not be read in full.
        }
        raise(found)
    }

    private fun raise(found: List<MailboxFinding>) {
        if (found.isEmpty()) return
        var changed = false
        _state.update { s ->
            val seen = s.findings.map { it.kind to it.subject }.toSet()
            val added = found.distinctBy { it.kind to it.subject }.filter { (it.kind to it.subject) !in seen }
            changed = added.isNotEmpty()
            if (changed) s.copy(findings = s.findings + added) else s
        }
        if (changed) persistAlarm()
    }

    /** downgrade-detector.ts `persistAlarm`: the web's `{version, findings}` blob. */
    private fun persistAlarm() {
        val records = records ?: return
        try {
            records.put(alarmKey, alarmJson.encodeToString(AlarmBlob.serializer(), AlarmBlob(1, _state.value.findings)))
        } catch (_: Exception) {
            // Losing the persisted copy weakens the memory, never the detection.
        }
    }

    /** downgrade-detector.ts `loadDowngradeAlarm`: a restart cannot be a way to silence the alarm. */
    private fun restoreAlarm() {
        val raw = try {
            records?.get(alarmKey)
        } catch (_: Exception) {
            null
        } ?: return
        val stored = try {
            alarmJson.decodeFromString(AlarmBlob.serializer(), raw).findings
        } catch (_: Exception) {
            return
        }
        raise(stored)
    }

    /**
     * web `clearDowngradeAlarmWithProof`: the owner proves the mailbox is theirs by
     * unlocking it, the server records exactly the findings shown, then they go.
     */
    @Throws(CancellationException::class)
    suspend fun clearAlarm(option: MailboxUnlockOption, resolveSecret: suspend (WrapBlobPayload) -> String): AlarmClearOutcome {
        val shown = _state.value.findings
        if (!unlock(option, resolveSecret)) return AlarmClearOutcome.REFUSED
        try {
            api.recordMailboxIntegrityAlarmCleared(
                RecordMailboxIntegrityAlarmClearedRequest(shown.map { RecordMailboxIntegrityAlarmClearedRequestFindingsItem(it.detectedAt, it.kind, it.subject) }),
            )
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            return AlarmClearOutcome.NOT_RECORDED
        }
        _state.update { s -> s.copy(findings = s.findings.filterNot { f -> shown.any { it.kind == f.kind && it.subject == f.subject } }) }
        persistAlarm()
        // alarm-clear.ts `forgetDowngradeRecords`: the ledger (and a kept damaged copy)
        // goes with it, and the next read starts a fresh chain.
        ledger = null
        records?.let { r ->
            val key = MailboxLedgerFormat.storeKey(userId)
            try {
                r.put(key, "")
                r.put("$key:damaged", "")
            } catch (_: Exception) {
                // Nothing kept to forget.
            }
        }
        return AlarmClearOutcome.CLEARED
    }

    @kotlinx.serialization.Serializable
    private class AlarmBlob(val version: Int = 1, val findings: List<MailboxFinding> = emptyList())

    companion object {
        private val alarmJson = kotlinx.serialization.json.Json { ignoreUnknownKeys = true; encodeDefaults = true }

        /** web attachment-opener.ts `ATTACHMENT_OPEN_MAX_BYTES`. */
        const val ATTACHMENT_OPEN_MAX_BYTES: Long = 25L * 1024 * 1024

        /** A personal mailbox's states whose content is sealed to the keyring (zero-access). */
        private val ZERO_ACCESS_STATES = setOf("ready", "blocked", "paused")
    }
}
