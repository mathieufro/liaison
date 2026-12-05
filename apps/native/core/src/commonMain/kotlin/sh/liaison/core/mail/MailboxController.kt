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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import sh.liaison.core.contract.EnrollMailboxKeyringRequest
import sh.liaison.core.contract.EnrollMailboxKeyringRequestWrapsItem
import sh.liaison.core.contract.EnrollMailboxKeyringRequestWrapsItemWrapType
import sh.liaison.core.mailbox.crypto.AttestedIdentity
import sh.liaison.core.mailbox.crypto.MailboxKeyMint
import sh.liaison.core.mailbox.crypto.MintWrapRequest
import sh.liaison.core.mailbox.crypto.MintedWrap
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
data class MailboxUnlockOption(
    val wrapId: String,
    val method: MailboxUnlockMethod,
    val label: String?,
    /** When the method was added (the security panel's "added {date}"); empty when unknown. */
    val createdAt: String = "",
)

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
    private val crypto: MailboxCrypto,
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
                EnrollMailboxKeyringDataWrapsItemType.PASSPHRASE -> MailboxUnlockOption(w.id, MailboxUnlockMethod.PASSPHRASE, w.label, w.createdAt)
                EnrollMailboxKeyringDataWrapsItemType.PASSKEY_PRF -> MailboxUnlockOption(w.id, MailboxUnlockMethod.PASSKEY_PRF, w.label, w.createdAt)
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
    suspend fun unlock(
        option: MailboxUnlockOption,
        mintWraps: Boolean = false,
        /**
         * MailboxUnlock: a keyring with no mailbox password keeps the session able to add one
         * right after this unlock (the set-password step, which ends the window either way).
         * False where no such step follows (the alarm clearing).
         */
        offerSetPassword: Boolean = true,
        resolveSecret: suspend (WrapBlobPayload) -> String,
    ): Boolean {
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
            val freshView = try {
                api.getMailboxKeyring().also { keyring = it }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                null
            }
            val view = freshView ?: keyring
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
                // Decided from the keyring just read from the server, never from a cached list.
                val noPassword = freshView != null && freshView.wraps.none { it.type == EnrollMailboxKeyringDataWrapsItemType.PASSPHRASE }
                session.unlock(MailboxUnlockRequest(userId, option.method, secret, wrap, entries), mintWraps || (offerSetPassword && noPassword))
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
        if (!unlock(option, offerSetPassword = false, resolveSecret = resolveSecret)) return AlarmClearOutcome.REFUSED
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

    // ---------------------------------------------------------------------
    // Setup and unlock methods (web MailboxEnrollment, MailboxUnlock's
    // set-password and passkey steps, MailboxSecuritySettings). The keys are
    // made and wrapped here, on the device; the server only ever receives the
    // public halves, the wrapped private halves and the wrapped Account Key.
    // ---------------------------------------------------------------------

    private val mint = MailboxKeyMint(crypto)

    /** A fresh PRF salt (32 CSPRNG bytes, base64) for a passkey this device is about to register. */
    fun freshPasskeySalt(): String = MailboxBytes.toBase64(primitives.randomBytes(MailboxKeyMint.PASSKEY_SALT_BYTES))

    /** crypto-session.ts `endMinting`: the set-password step was skipped or is done. */
    fun endMinting() = session.endMinting()

    /** The newest mailbox password row: the one the unlock screen uses (MailboxSecuritySettings `currentPasswordWrap`). */
    fun currentPasswordOption(): MailboxUnlockOption? =
        _state.value.options.filter { it.method == MailboxUnlockMethod.PASSPHRASE }.maxByOrNull { it.createdAt }

    /**
     * MailboxEnrollment `acceptPassword` + `ensureKeys`: a new Account Key, key id 1
     * (P-256 + Ed25519, wrapped under it), and the mailbox password wrap (PBKDF2,
     * 600 000 iterations: seconds on a phone). Nothing is sent: abandoning the draft
     * ([MailboxEnrollmentDraft.discard]) leaves no trace. [MailboxEnrollmentRefusal]
     * when the person already has a keyring or the password is refused by the check.
     */
    @Throws(MailboxEnrollmentRefusal::class, CancellationException::class)
    suspend fun beginEnrollment(passphrase: String): MailboxEnrollmentDraft {
        // The keyring itself decides (a person with a keyring and only transparent mailboxes reads
        // NOT_ENROLLED too): read fresh, and refuse when it cannot be read.
        val current = try {
            api.getMailboxKeyring().also { keyring = it }
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            throw MailboxEnrollmentRefusal(MailboxEnrollmentProblem.UNAVAILABLE)
        }
        if (current.identities.isNotEmpty() || current.wraps.isNotEmpty()) throw MailboxEnrollmentRefusal(MailboxEnrollmentProblem.ALREADY_SET_UP)
        MailboxPasswordCheck.check(primitives, passphrase)?.let { throw MailboxEnrollmentRefusal(MailboxEnrollmentProblem.of(it)) }
        return withContext(Dispatchers.Default) {
            val accountKey = mint.generateAccountKey()
            try {
                val generated = mint.generateIdentity(accountKey, userId, FIRST_KEY_ID)
                val salt = primitives.randomBytes(MailboxKeyMint.PASSPHRASE_SALT_BYTES)
                val passwordWrap = mint.wrapWithPassphrase(accountKey, passphrase, salt, userId)
                MailboxEnrollmentDraft(accountKey, generated, passwordWrap)
            } catch (e: Throwable) {
                accountKey.fill(0)
                throw e
            }
        }
    }

    /**
     * MailboxEnrollment `addPasskey`: the passkey this device just registered, its
     * PRF output under [saltBase64] (both from the platform ceremony). The wrap is
     * proven (unwrapped again) before it joins the draft. False when it does not
     * reproduce the Account Key (no row is saved for it).
     */
    @Throws(CancellationException::class)
    suspend fun addPasskeyToDraft(draft: MailboxEnrollmentDraft, prfSecretBase64: String, credentialIdBase64: String, saltBase64: String): Boolean =
        withContext(Dispatchers.Default) {
            val accountKey = draft.accountKey ?: return@withContext false
            val prf = MailboxBytes.fromBase64(prfSecretBase64)
            try {
                draft.passkeyWrap = mint.provenPasskeyWrap(
                    accountKey, prf, MailboxBytes.fromBase64(saltBase64), userId, MailboxBytes.fromBase64(credentialIdBase64),
                )
                true
            } catch (_: MailboxCryptoException) {
                false
            } finally {
                prf.fill(0)
            }
        }

    /**
     * MailboxEnrollment `finish`: the attestation (Ed25519 over the keyring
     * statement), then the one write, POST /api/mailbox-keys/enroll, then the
     * mailbox OPEN on this device with the keys it just made (no prompt for the
     * password just chosen). The draft is spent either way: its Account Key moves
     * into the session on success and is zeroed on failure. True when saved.
     */
    @Throws(CancellationException::class)
    suspend fun finishEnrollment(draft: MailboxEnrollmentDraft): Boolean {
        if (draft.finishing) return false
        // The Account Key is this call's from here: a discard of the draft meanwhile (the sheet
        // closing) no longer touches it or the signing seed.
        val accountKey = draft.accountKey ?: return false
        draft.accountKey = null
        draft.finishing = true
        var adopted = false
        val started = generation
        try {
            val entry = draft.generated.entry
            val attestation = withContext(Dispatchers.Default) {
                mint.signKeyringAttestation(
                    draft.generated.identity.signSeed,
                    userId,
                    listOf(
                        AttestedIdentity(
                            entry.keyId, entry.status, MailboxBytes.fromBase64(entry.ecdhSpki), MailboxBytes.fromBase64(entry.signSpki),
                        ),
                    ),
                )
            }
            val wraps = listOfNotNull(wrapInput(draft.passwordWrap, PASSWORD_LABEL), draft.passkeyWrap?.let { wrapInput(it, PASSKEY_LABEL) })
            api.enrollMailboxKeyring(
                EnrollMailboxKeyringRequest(
                    attestation = MailboxBytes.toBase64(attestation),
                    ecdhPublicKey = entry.ecdhSpki,
                    ecdhWrapIv = entry.ecdhWrapIv,
                    keyId = entry.keyId.toLong(),
                    signPublicKey = entry.signSpki,
                    signWrapIv = entry.signWrapIv,
                    wrappedEcdhPrivate = entry.wrappedEcdhPrivate,
                    wrappedSignPrivate = entry.wrappedSignPrivate,
                    wraps = wraps,
                ),
            )
            if (generation != started) return false
            // The keyring this device just made is the person's own: pin its signing key.
            pins?.set(pinKey, entry.signSpki)
            // The session takes the Account Key (it zeroes it on failure); not cancellable, so
            // ownership never falls between the two.
            adopted = true
            try {
                withContext(NonCancellable) { session.adopt(userId, accountKey, listOf(entry)) }
            } catch (_: Exception) {
                // Saved, but not opened here: the mailbox asks for the password on first read.
            }
            session.endMinting()
            load()
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return false
        } finally {
            if (!adopted) accountKey.fill(0)
            draft.finishing = false
            draft.discard()
        }
    }

    /**
     * MailboxSecuritySettings `changePassword`: the current password is proven by
     * opening the mailbox with it (minting), the new row is added BEFORE the old
     * ones are deleted (no failure leaves the mailbox without a password), and the
     * minting window closes whatever happens.
     */
    @Throws(CancellationException::class)
    suspend fun changePassword(current: String, next: String): MailboxKeyChange {
        val option = currentPasswordOption() ?: return MailboxKeyChange.FAILED
        MailboxPasswordCheck.check(primitives, next)?.let { return MailboxKeyChange.of(it) }
        if (!unlock(option, mintWraps = true) { current }) {
            return if (_state.value.lastError == MailboxErrorCode.MAILBOX_UNLOCK_REFUSED) MailboxKeyChange.CURRENT_WRONG else MailboxKeyChange.FAILED
        }
        return try {
            val added = api.addMailboxWrap(wrapInput(session.mintWrap(MintWrapRequest.Passphrase(next)), PASSWORD_LABEL))
            for (o in _state.value.options) {
                if (o.method == MailboxUnlockMethod.PASSPHRASE && o.wrapId != added.id) api.deleteMailboxWrap(o.wrapId)
            }
            MailboxKeyChange.DONE
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            MailboxKeyChange.FAILED
        } finally {
            session.endMinting()
            load()
        }
    }

    /**
     * MailboxUnlock `setMailboxPassword`: a keyring with no mailbox password (made
     * with a passkey and a retired recovery phrase), just opened with its passkey in
     * a minting unlock, gains the method that works everywhere.
     */
    @Throws(CancellationException::class)
    suspend fun setPassword(next: String): MailboxKeyChange {
        MailboxPasswordCheck.check(primitives, next)?.let { return MailboxKeyChange.of(it) }
        return try {
            api.addMailboxWrap(wrapInput(session.mintWrap(MintWrapRequest.Passphrase(next)), PASSWORD_LABEL))
            MailboxKeyChange.DONE
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            MailboxKeyChange.FAILED
        } finally {
            session.endMinting()
            load()
        }
    }

    /**
     * MailboxUnlock `addThisComputersPasskey`, from the security panel: the person
     * proves the mailbox with [proof] (a minting unlock), then [ceremony] registers
     * a passkey with PRF on this device and evaluates it under the fresh salt it is
     * given; the wrap is proven before it is saved. The ceremony answers null when
     * the authenticator has no PRF (no row, on purpose).
     */
    @Throws(CancellationException::class)
    suspend fun addPasskey(
        proof: MailboxUnlockOption,
        resolveSecret: suspend (WrapBlobPayload) -> String,
        ceremony: suspend (saltBase64: String) -> MailboxPasskeyCeremonyResult?,
    ): MailboxKeyChange {
        if (!unlock(proof, mintWraps = true, resolveSecret = resolveSecret)) {
            return if (_state.value.lastError == MailboxErrorCode.MAILBOX_UNLOCK_REFUSED) MailboxKeyChange.CURRENT_WRONG else MailboxKeyChange.FAILED
        }
        try {
            val salt = MailboxBytes.toBase64(primitives.randomBytes(MailboxKeyMint.PASSKEY_SALT_BYTES))
            val result = try {
                ceremony(salt)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return MailboxKeyChange.PASSKEY_CANCELLED
            } ?: return MailboxKeyChange.PASSKEY_NO_PRF
            val minted = try {
                session.mintWrap(MintWrapRequest.PasskeyPrf(result.prfSecretBase64, result.credentialIdBase64, salt))
            } catch (_: MailboxCryptoException) {
                return MailboxKeyChange.PASSKEY_NO_PRF
            }
            api.addMailboxWrap(wrapInput(minted, PASSKEY_LABEL))
            return MailboxKeyChange.DONE
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return MailboxKeyChange.FAILED
        } finally {
            session.endMinting()
            load()
        }
    }

    /**
     * MailboxSecuritySettings `removePasskey`: only while a mailbox password remains
     * to open the mailbox everywhere. True when removed.
     */
    @Throws(CancellationException::class)
    suspend fun removePasskey(wrapId: String): Boolean {
        val options = _state.value.options
        if (options.none { it.method == MailboxUnlockMethod.PASSPHRASE }) return false
        if (options.none { it.wrapId == wrapId && it.method == MailboxUnlockMethod.PASSKEY_PRF }) return false
        return try {
            api.deleteMailboxWrap(wrapId)
            true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        } finally {
            load()
        }
    }

    /** MailboxEnrollment `wrapInput`: the row as the enroll and add-wrap routes take it. */
    private fun wrapInput(wrap: MintedWrap, label: String): EnrollMailboxKeyringRequestWrapsItem {
        val p = wrap.kdfParams
        val params = buildMap<String, JsonElement> {
            p.salt?.let { put("salt", JsonPrimitive(it)) }
            p.credentialId?.let { put("credentialId", JsonPrimitive(it)) }
            p.kdf?.let { put("kdf", JsonPrimitive(it)) }
            p.iterations?.let { put("iterations", JsonPrimitive(it)) }
        }
        return EnrollMailboxKeyringRequestWrapsItem(
            credentialId = p.credentialId,
            kdfParams = params,
            label = label,
            verifier = null,
            wrapType = if (wrap.wrapType == MailboxUnlockMethod.PASSKEY_PRF.wire) {
                EnrollMailboxKeyringRequestWrapsItemWrapType.PASSKEY_PRF
            } else {
                EnrollMailboxKeyringRequestWrapsItemWrapType.PASSPHRASE
            },
            wrappedAccountKey = wrap.wrappedAccountKey,
        )
    }

    @kotlinx.serialization.Serializable
    private class AlarmBlob(val version: Int = 1, val findings: List<MailboxFinding> = emptyList())

    companion object {
        private val alarmJson = kotlinx.serialization.json.Json { ignoreUnknownKeys = true; encodeDefaults = true }

        /** MailboxEnrollment.tsx `FIRST_KEY_ID`. */
        const val FIRST_KEY_ID = 1

        /** The labels the web gives the rows it adds. */
        const val PASSWORD_LABEL = "Mailbox password"
        const val PASSKEY_LABEL = "Passkey"

        /** web attachment-opener.ts `ATTACHMENT_OPEN_MAX_BYTES`. */
        const val ATTACHMENT_OPEN_MAX_BYTES: Long = 25L * 1024 * 1024

        /** A personal mailbox's states whose content is sealed to the keyring (zero-access). */
        private val ZERO_ACCESS_STATES = setOf("ready", "blocked", "paused")
    }
}
