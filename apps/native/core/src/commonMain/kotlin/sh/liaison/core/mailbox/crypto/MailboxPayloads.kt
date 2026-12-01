// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.crypto

import kotlinx.serialization.Serializable

// The wire shapes the web's crypto worker speaks (crypto-protocol.ts), base64
// throughout, so the same JSON feeds the web session, this port, and the shared
// test vectors.

/** crypto-protocol.ts `MailboxErrorCode`: the coded failures the UI explains. */
enum class MailboxErrorCode {
    MAILBOX_LOCKED,
    MAILBOX_UNLOCK_REFUSED,
    MAILBOX_DEVICE_PRF_MISMATCH,
    MAILBOX_KEYRING_UNAVAILABLE,
    MAILBOX_PASSKEY_CEREMONY_FAILED,
    MAILBOX_PASSWORD_FORMAT_UNSUPPORTED,
    MAILBOX_RUNTIME_FAILED,
    MAILBOX_RESET_ELSEWHERE,
}

/** crypto-protocol.ts `MailboxCryptoError`. */
class MailboxCryptoException(val code: MailboxErrorCode, detail: String? = null) :
    Exception(if (detail != null) "${code.name}: $detail" else code.name)

@Serializable
data class WrapKdfParamsPayload(
    val salt: String? = null,
    val credentialId: String? = null,
    val kdf: String? = null,
    val iterations: Long? = null,
)

@Serializable
data class WrapBlobPayload(
    val id: String,
    /** `passkey_prf` | `recovery_phrase` | `passphrase`. */
    val wrapType: String,
    val wrappedAccountKey: String,
    val kdfParams: WrapKdfParamsPayload? = null,
    val verifier: String? = null,
)

@Serializable
data class KeyringEntryPayload(
    val keyId: Int,
    val status: String,
    val ecdhSpki: String,
    val signSpki: String,
    val wrappedEcdhPrivate: String,
    val wrappedSignPrivate: String,
    val ecdhWrapIv: String,
    val signWrapIv: String,
)

@Serializable
data class SealedMessagePayload(
    val id: String,
    val encVersion: Int,
    val encKeyId: Int,
    val contentKeyWrapped: String,
    val contentKeyEpk: String,
    val subjectCiphertext: String? = null,
    val textBodyCiphertext: String? = null,
    val htmlBodyCiphertext: String? = null,
    val snippetCiphertext: String? = null,
    val rawHeadersCiphertext: String? = null,
)

@Serializable
data class SealedConversationPayload(
    val id: String,
    val sourceMessageId: String? = null,
    val encVersion: Int,
    val encKeyId: Int,
    val contentKeyWrapped: String,
    val contentKeyEpk: String,
    val subjectCiphertext: String? = null,
    val snippetCiphertext: String? = null,
)

@Serializable
data class SealedApprovalDraft(
    val approvalRequestId: String,
    val encVersion: Int,
    val encKeyId: Int,
    val contentKeyWrapped: String,
    val contentKeyEpk: String,
    val subjectCiphertext: String? = null,
    val bodyCiphertext: String? = null,
    val htmlBodyCiphertext: String? = null,
    val noteCiphertext: String? = null,
)

@Serializable
data class SealedAttachmentPayload(
    val fileId: String,
    val encVersion: Int,
    val encKeyId: Int,
    val contentKeyWrapped: String,
    val contentKeyEpk: String,
    val chunkSize: Long,
    val chunkCount: Long,
    val plaintextLength: Long,
    val noncePrefix: String,
    val ciphertext: String,
)

@Serializable
data class OpenedMessage(
    val id: String,
    val subject: String?,
    val textBody: String?,
    val htmlBody: String?,
    val snippet: String?,
    val rawHeaders: String? = null,
    /** Present only when asked for (`withFieldKeys`): base64 D5 subkeys, for a verifier. */
    val fieldKeys: Map<String, String>? = null,
)

@Serializable
data class OpenedConversation(
    val id: String,
    val subject: String?,
    val snippet: String?,
    val fieldKeys: Map<String, String>? = null,
)

@Serializable
data class OpenedApprovalDraft(
    val approvalRequestId: String,
    val subject: String?,
    val textBody: String?,
    val htmlBody: String?,
    val note: String?,
    val fieldKeys: Map<String, String>? = null,
)

/** The opened attachment's bytes: the caller zeroes them once shown or saved. */
class OpenedAttachment(val fileId: String, val bytes: ByteArray, val fieldKey: String? = null)

@Serializable
data class SealVerdict(val id: String, val sealed: Boolean, val opens: Boolean, val keyId: Int)

@Serializable
data class MailboxAckRequest(
    val accountId: String,
    val nonce: String,
    val count: Long,
    val idSetDigest: String,
    val backfillCursor: String,
)

@Serializable
data class MailboxAckSigned(val keyId: Int, val signature: String)

/** How the phone unlocks: the secret methods the web's `unlock` accepts. */
enum class MailboxUnlockMethod(val wire: String) {
    PASSPHRASE("passphrase"),
    PASSKEY_PRF("passkey_prf"),
}

/** crypto-protocol.ts `UnlockRequest`, without the device lease (the phones keep nothing on disk). */
class MailboxUnlockRequest(
    val userId: String,
    val method: MailboxUnlockMethod,
    /** The passphrase, or the passkey PRF output in base64. Never logged, never stored. */
    val secret: String,
    val wrap: WrapBlobPayload,
    val keyring: List<KeyringEntryPayload>,
)
