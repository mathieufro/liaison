// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.crypto

import kotlin.coroutines.cancellation.CancellationException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.cinterop.BetaInteropApi
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.convert
import kotlinx.cinterop.usePinned
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import platform.Foundation.NSData
import platform.Foundation.NSMutableData
import platform.Foundation.appendBytes
import platform.Foundation.create
import platform.posix.memcpy
import platform.posix.memset
import sh.liaison.core.mail.AlarmClearOutcome
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mail.MailboxEnrollmentDraft
import sh.liaison.core.mail.MailboxEnrollmentProblem
import sh.liaison.core.mail.MailboxEnrollmentRefusal
import sh.liaison.core.mail.MailboxKeyChange
import sh.liaison.core.mail.MailboxPasskeyCeremonyResult
import sh.liaison.core.mail.MailboxUnlockOption
import sh.liaison.core.mailbox.agent.AgentMailAccess

/**
 * The person's answer to an unlock prompt, given back to the core by the Swift app: the
 * passphrase as typed, or the passkey ceremony's PRF output in base64; [failed] when the
 * ceremony was cancelled or gave no PRF output.
 */
interface MailboxSecretReply {
    fun secret(value: String)

    fun failed()
}

/**
 * Where the Swift app asks the person for the wrap's secret: a Kotlin suspend lambda cannot
 * be written in Swift, so the controller's `resolveSecret` crosses as this callback.
 */
interface MailboxSecretSource {
    fun resolve(wrap: WrapBlobPayload, reply: MailboxSecretReply)
}

/** The Swift app's passkey ceremony for a new mailbox passkey (register with PRF, then evaluate it under [salt]). */
interface MailboxPasskeyCeremony {
    fun run(salt: String, reply: MailboxPasskeyCeremonyReply)
}

interface MailboxPasskeyCeremonyReply {
    fun done(credentialIdBase64: String, prfSecretBase64: String)

    /** The authenticator gave no PRF (no row is saved for it). */
    fun noPrf()

    /** The prompt was cancelled or failed. */
    fun failed()
}

/** [SwiftMailbox.beginEnrollment]'s answer: the draft, or the refusal ([problem] null: it failed). */
class MailboxEnrollmentStart(val draft: MailboxEnrollmentDraft?, val problem: MailboxEnrollmentProblem?)

/**
 * For Swift: the mailbox controller's unlock and alarm clearing over a [MailboxSecretSource],
 * and bytes across the boundary without one Objective-C call per byte (a `ByteArray`
 * reaches Swift as `KotlinByteArray`). The protocol stays the core's: this only adapts.
 */
object SwiftMailbox {
    private class Failed : Exception("the unlock prompt gave no secret")

    private suspend fun ask(source: MailboxSecretSource, wrap: WrapBlobPayload): String =
        suspendCancellableCoroutine { continuation ->
            var answered = false
            source.resolve(
                wrap,
                object : MailboxSecretReply {
                    override fun secret(value: String) {
                        if (answered) return
                        answered = true
                        if (continuation.isActive) continuation.resume(value)
                    }

                    override fun failed() {
                        if (answered) return
                        answered = true
                        if (continuation.isActive) continuation.resumeWithException(Failed())
                    }
                },
            )
        }

    /** [MailboxController.unlock] with the secret from [source]. */
    @Throws(CancellationException::class)
    suspend fun unlock(controller: MailboxController, option: MailboxUnlockOption, source: MailboxSecretSource): Boolean =
        controller.unlock(option) { wrap -> ask(source, wrap) }

    /** [MailboxController.clearAlarm] with the secret from [source]. */
    @Throws(CancellationException::class)
    suspend fun clearAlarm(controller: MailboxController, option: MailboxUnlockOption, source: MailboxSecretSource): AlarmClearOutcome =
        controller.clearAlarm(option) { wrap -> ask(source, wrap) }

    /** [MailboxController.beginEnrollment] without a thrown refusal: the draft, or why not. */
    @Throws(CancellationException::class)
    suspend fun beginEnrollment(controller: MailboxController, passphrase: String): MailboxEnrollmentStart = try {
        MailboxEnrollmentStart(controller.beginEnrollment(passphrase), null)
    } catch (e: MailboxEnrollmentRefusal) {
        MailboxEnrollmentStart(null, e.problem)
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        MailboxEnrollmentStart(null, null)
    }

    /**
     * [MailboxController.addPasskey]: the proof's secret from [source], the platform ceremony
     * (register with PRF, evaluate it under the core's salt) from [ceremony].
     */
    @Throws(CancellationException::class)
    suspend fun addPasskey(
        controller: MailboxController,
        proof: MailboxUnlockOption,
        source: MailboxSecretSource,
        ceremony: MailboxPasskeyCeremony,
    ): MailboxKeyChange = controller.addPasskey(proof, { wrap -> ask(source, wrap) }) { salt ->
        suspendCancellableCoroutine { continuation ->
            var answered = false
            ceremony.run(
                salt,
                object : MailboxPasskeyCeremonyReply {
                    override fun done(credentialIdBase64: String, prfSecretBase64: String) {
                        if (answered) return
                        answered = true
                        if (continuation.isActive) continuation.resume(MailboxPasskeyCeremonyResult(credentialIdBase64, prfSecretBase64))
                    }

                    override fun noPrf() {
                        if (answered) return
                        answered = true
                        if (continuation.isActive) continuation.resume(null)
                    }

                    override fun failed() {
                        if (answered) return
                        answered = true
                        if (continuation.isActive) continuation.resumeWithException(Failed())
                    }
                },
            )
        }
    }

    /** A session on [crypto], its work off the main thread (PBKDF2 takes seconds). */
    fun session(crypto: MailboxCrypto): MailboxSession = MailboxSession(crypto)

    // The session's own calls with their failures declared: a Kotlin exception that a
    // suspend function does not declare ends the process when it reaches Swift. The app goes
    // through the controller (which answers null / false); these serve the vector tests.

    @Throws(Exception::class)
    suspend fun unlock(session: MailboxSession, request: MailboxUnlockRequest) = session.unlock(request)

    @Throws(Exception::class)
    suspend fun openMessage(session: MailboxSession, sealed: SealedMessagePayload, withFieldKeys: Boolean): OpenedMessage =
        session.openMessage(sealed, withFieldKeys)

    @Throws(Exception::class)
    suspend fun openConversation(session: MailboxSession, sealed: SealedConversationPayload, withFieldKeys: Boolean): OpenedConversation =
        session.openConversation(sealed, withFieldKeys)

    @Throws(Exception::class)
    suspend fun openApprovalDraft(session: MailboxSession, sealed: SealedApprovalDraft, withFieldKeys: Boolean): OpenedApprovalDraft =
        session.openApprovalDraft(sealed, withFieldKeys)

    @Throws(Exception::class)
    suspend fun openAttachment(session: MailboxSession, sealed: SealedAttachmentPayload, withFieldKeys: Boolean): OpenedAttachment =
        session.openAttachment(sealed, withFieldKeys)

    @Throws(Exception::class)
    suspend fun signAck(session: MailboxSession, request: MailboxAckRequest): MailboxAckSigned = session.signAck(request)

    @Throws(Exception::class)
    suspend fun lock(session: MailboxSession) = session.lock()

    @Throws(Exception::class)
    suspend fun sealIndexShard(session: MailboxSession, shardId: String, plaintext: String, iv: ByteArray?): String =
        session.sealIndexShard(shardId, plaintext, iv)

    @Throws(Exception::class)
    suspend fun openIndexShard(session: MailboxSession, shardId: String, blob: String): String = session.openIndexShard(shardId, blob)

    @Throws(Exception::class)
    suspend fun ledgerMac(session: MailboxSession, statements: List<String>): List<String> = session.ledgerMac(statements)

    /** The ledger's canonical encoding and ciphertext digest of a row (MailboxLedgerFormat). */
    fun ledgerCanonical(row: SealedMessagePayload): String = MailboxLedgerFormat.canonical(row)

    fun ledgerDigest(crypto: MailboxCrypto, row: SealedMessagePayload): String = MailboxLedgerFormat.ciphertextDigest(crypto, row)

    @Throws(Exception::class)
    suspend fun verifySyncBatch(
        crypto: MailboxCrypto,
        userId: String,
        identities: List<MailboxIdentityView>,
        trustedSignSpki: String,
        rows: List<SealedMessagePayload>,
        session: MailboxSession,
        detectedAt: String,
    ): MailboxVerifyReport = MailboxIntegrity(crypto).verifySyncBatch(userId, identities, trustedSignSpki, rows, session, detectedAt)

    /**
     * [AgentMailAccess.applyRemote] with the D8 MAC of [session] (null: a locked phone), for
     * the vector tests: a Kotlin suspend lambda cannot be written in Swift.
     */
    @Throws(Exception::class)
    suspend fun applyAgentMailAccess(
        access: AgentMailAccess,
        remoteEnabled: Boolean,
        remoteAt: Long,
        remoteMac: String?,
        userId: String,
        session: MailboxSession?,
    ): Boolean = access.applyRemote(remoteEnabled, remoteAt, remoteMac, userId, session?.let { s -> { statements -> s.ledgerMac(statements) } })

    /** The session's error code of a failure, else null. */
    fun errorCode(error: Throwable): MailboxErrorCode? = (error as? MailboxCryptoException)?.code

    /** A copy of [data] as a Kotlin byte array (the caller zeroes it when it held a secret). */
    @OptIn(ExperimentalForeignApi::class)
    fun bytes(data: NSData): ByteArray {
        val size = data.length.toInt()
        val out = ByteArray(size)
        if (size > 0) out.usePinned { memcpy(it.addressOf(0), data.bytes, data.length) }
        return out
    }

    /**
     * A copy of [bytes] in a buffer the Swift side can overwrite in place: secrets cross this
     * way, and Swift zeroes this very buffer when done (an immutable NSData cannot be zeroed:
     * Swift's `Data` would copy it first and zero the copy).
     */
    @OptIn(ExperimentalForeignApi::class)
    fun mutableData(bytes: ByteArray): NSMutableData {
        val out = NSMutableData()
        if (bytes.isNotEmpty()) bytes.usePinned { out.appendBytes(it.addressOf(0), bytes.size.convert()) }
        return out
    }

    /**
     * A copy of [buffer] as a Kotlin byte array: a secret result from Swift, read from the
     * buffer itself (an `NSData` parameter reaches Swift as `Data`, which would copy it first).
     */
    @OptIn(ExperimentalForeignApi::class)
    fun bytesOf(buffer: NSMutableData): ByteArray {
        val size = buffer.length.toInt()
        val out = ByteArray(size)
        if (size > 0) out.usePinned { memcpy(it.addressOf(0), buffer.mutableBytes, buffer.length) }
        return out
    }

    /** A copy of [bytes] as NSData, for public values (secrets: [mutableData]). */
    @OptIn(ExperimentalForeignApi::class, BetaInteropApi::class)
    fun data(bytes: ByteArray): NSData {
        if (bytes.isEmpty()) return NSData()
        return bytes.usePinned { NSData.create(bytes = it.addressOf(0), length = bytes.size.convert()) }
    }

    /** Overwrites [bytes] with zeros. */
    @OptIn(ExperimentalForeignApi::class)
    fun zero(bytes: ByteArray) {
        if (bytes.isNotEmpty()) bytes.usePinned { memset(it.addressOf(0), 0, bytes.size.convert()) }
    }
}

/**
 * The protocol's JSON shapes (crypto-protocol.ts) read from text, for Swift: the shared
 * test vectors feed the session through these, as the JVM tests decode them.
 */
object SwiftMailboxJson {
    private val json = Json { ignoreUnknownKeys = true }

    /**
     * The JSON text of the element at [path] in [text] (object keys, or list indices as
     * numbers): Kotlin's own parser picks it, so no string goes through another JSON library
     * on the way (a leading U+FEFF inside a value must survive).
     */
    fun select(text: String, path: List<String>): String {
        var element: kotlinx.serialization.json.JsonElement = json.parseToJsonElement(text)
        for (segment in path) {
            element = when (element) {
                is kotlinx.serialization.json.JsonObject -> element[segment] ?: kotlinx.serialization.json.JsonNull
                is kotlinx.serialization.json.JsonArray -> segment.toIntOrNull()?.let { element.getOrNull(it) } ?: kotlinx.serialization.json.JsonNull
                else -> kotlinx.serialization.json.JsonNull
            }
        }
        return element.toString()
    }

    fun wrap(text: String): WrapBlobPayload = json.decodeFromString(WrapBlobPayload.serializer(), text)

    fun keyring(text: String): List<KeyringEntryPayload> = json.decodeFromString(ListSerializer(KeyringEntryPayload.serializer()), text)

    fun sealedMessage(text: String): SealedMessagePayload = json.decodeFromString(SealedMessagePayload.serializer(), text)

    fun sealedMessages(text: String): List<SealedMessagePayload> = json.decodeFromString(ListSerializer(SealedMessagePayload.serializer()), text)

    fun sealedConversation(text: String): SealedConversationPayload = json.decodeFromString(SealedConversationPayload.serializer(), text)

    fun sealedApprovalDraft(text: String): SealedApprovalDraft = json.decodeFromString(SealedApprovalDraft.serializer(), text)

    fun sealedAttachment(text: String): SealedAttachmentPayload = json.decodeFromString(SealedAttachmentPayload.serializer(), text)

    fun openedMessage(text: String): OpenedMessage = json.decodeFromString(OpenedMessage.serializer(), text)

    fun openedConversation(text: String): OpenedConversation = json.decodeFromString(OpenedConversation.serializer(), text)

    fun openedApprovalDraft(text: String): OpenedApprovalDraft = json.decodeFromString(OpenedApprovalDraft.serializer(), text)

    fun identities(text: String): List<MailboxIdentityView> = json.decodeFromString(ListSerializer(MailboxIdentityView.serializer()), text)

    fun ackRequest(text: String): MailboxAckRequest = json.decodeFromString(MailboxAckRequest.serializer(), text)

    fun ackSigned(text: String): MailboxAckSigned = json.decodeFromString(MailboxAckSigned.serializer(), text)
}
