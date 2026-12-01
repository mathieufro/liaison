// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.agent

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.contract.GetFileMetadataData
import sh.liaison.core.mailbox.crypto.MailboxBytes
import sh.liaison.core.mailbox.crypto.SealedAttachmentPayload

/** attachment-opener.ts `AttachmentOpenFailure`. */
enum class AttachmentOpenFailure { MAILBOX_LOCKED, METADATA_UNREADABLE, BYTES_UNREADABLE, TOO_LARGE }

/** attachment-opener.ts `AttachmentOpenError`: every failure refuses the whole request. */
class AttachmentOpenException(val code: AttachmentOpenFailure, val fileId: String, message: String) : Exception(message)

/**
 * The phone's port of the web's attachment-opener.ts `createAttachmentOpener`,
 * for the responder's `mail.attachment` answers: ALL the named files or none.
 *
 *  - locked: refused before anything is fetched;
 *  - per file: the metadata first, and the declared plaintext length counts
 *    against [maxBytes] (25 MiB, the server's own ceiling) BEFORE the download;
 *  - an unsealed file passes through (the server already holds it in the clear);
 *  - a sealed file opens whole, every chunk and the tail authenticated; anything
 *    that does not open refuses the request.
 *
 * It returns `(fileId, base64)` pairs; the decrypted bytes are zeroed once encoded,
 * and nothing is stored.
 */
class AgentAttachmentOpener(
    private val isUnlocked: () -> Boolean,
    private val fetchMetadata: suspend (fileId: String) -> GetFileMetadataData,
    private val fetchStored: suspend (fileId: String) -> ByteArray,
    private val openSealed: suspend (SealedAttachmentPayload) -> ByteArray,
    private val maxBytes: Long = ATTACHMENT_OPEN_MAX_BYTES,
) {
    suspend fun open(fileIds: List<String>): List<Pair<String, String>> {
        if (fileIds.isEmpty()) return emptyList()
        if (!isUnlocked()) {
            throw AttachmentOpenException(
                AttachmentOpenFailure.MAILBOX_LOCKED,
                fileIds.first(),
                "this mailbox is locked, so its attachments cannot be made readable to send",
            )
        }
        val opened = mutableListOf<Pair<String, String>>()
        var total = 0L
        for (fileId in fileIds) {
            val metadata = guard(AttachmentOpenFailure.METADATA_UNREADABLE, fileId, { "this attachment could not be read ($it), so nothing was opened" }) {
                fetchMetadata(fileId)
            }
            val encryption = metadata.encryption
            val declared = encryption?.plaintextLength ?: 0L
            if (declared > maxBytes || total + declared > maxBytes) throw tooLarge(fileId)
            val stored = guard(AttachmentOpenFailure.BYTES_UNREADABLE, fileId, { "this attachment's bytes could not be read ($it), so nothing was opened" }) {
                fetchStored(fileId)
            }
            if (encryption == null) {
                if (total + stored.size > maxBytes) {
                    stored.fill(0)
                    throw tooLarge(fileId)
                }
                total += stored.size
                opened += fileId to MailboxBytes.toBase64(stored)
                stored.fill(0)
                continue
            }
            val sealed = SealedAttachmentPayload(
                fileId = fileId,
                encVersion = encryption.encVersion.toInt(),
                encKeyId = encryption.keyId.toInt(),
                contentKeyWrapped = encryption.contentKeyWrappedBase64,
                contentKeyEpk = encryption.contentKeyEpkBase64,
                chunkSize = encryption.chunkSize,
                chunkCount = encryption.chunkCount,
                plaintextLength = encryption.plaintextLength,
                noncePrefix = encryption.noncePrefixBase64,
                ciphertext = MailboxBytes.toBase64(stored),
            )
            stored.fill(0)
            val bytes = guard(AttachmentOpenFailure.BYTES_UNREADABLE, fileId, { "this attachment did not decrypt ($it), so nothing was opened" }) {
                openSealed(sealed)
            }
            total += encryption.plaintextLength
            opened += fileId to MailboxBytes.toBase64(bytes)
            bytes.fill(0)
        }
        return opened
    }

    private fun tooLarge(fileId: String) = AttachmentOpenException(
        AttachmentOpenFailure.TOO_LARGE,
        fileId,
        "these attachments are larger than one send may carry, so nothing was opened",
    )

    private suspend fun <T> guard(code: AttachmentOpenFailure, fileId: String, message: (String) -> String, body: suspend () -> T): T =
        try {
            body()
        } catch (e: CancellationException) {
            throw e
        } catch (e: AttachmentOpenException) {
            throw e
        } catch (e: Exception) {
            throw AttachmentOpenException(code, fileId, message(e.message ?: e::class.simpleName ?: "error"))
        }

    companion object {
        /** attachment-opener.ts `ATTACHMENT_OPEN_MAX_BYTES`, the server's fulfilment ceiling. */
        const val ATTACHMENT_OPEN_MAX_BYTES: Long = 25L * 1024 * 1024
    }
}
