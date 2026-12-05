// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ApplyMailboxTransparentBatchRequest
import sh.liaison.core.contract.ApplyMailboxTransparentBatchRequestConversationsItem
import sh.liaison.core.contract.ApplyMailboxTransparentBatchRequestConversationsItemFieldKeys
import sh.liaison.core.contract.ListMailboxTransparentPendingDataItemsItem
import sh.liaison.core.contract.RequestStepUpCodeRequest
import sh.liaison.core.contract.RequestStepUpCodeRequestPurpose
import sh.liaison.core.contract.StartMailboxTransparentRequest
import sh.liaison.core.mailbox.crypto.MailboxBytes
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.SealedApprovalDraft
import sh.liaison.core.mailbox.crypto.SealedAttachmentPayload
import sh.liaison.core.mailbox.crypto.SealedConversationPayload
import sh.liaison.core.mailbox.crypto.SealedMessagePayload

/** mail-encryption-store.ts `MakeTransparentResult`. */
data class MakeTransparentResult(
    val done: Boolean,
    val converted: Long,
    /** Items this device could not open; they keep the mailbox from finishing. */
    val failed: Int,
    val remaining: Long,
)

/** The step-up that starts a move (none to resume one under way). */
sealed class MakeTransparentOutcome {
    data class Moved(val result: MakeTransparentResult) : MakeTransparentOutcome()

    /** The mailbox is locked on this device: the conversion needs it open. */
    data object NeedsUnlock : MakeTransparentOutcome()

    /** The server refused the start (a wrong or used code: [message] its words) or a step. */
    data class Refused(val message: String) : MakeTransparentOutcome()
}

/**
 * The port of mail-encryption-store.ts `makeMailboxTransparent`: the server
 * cannot open a private mailbox, so THIS device (unlocked) opens every row still
 * sealed to the owner (messages with their extra headers, drafts, conversations,
 * attachments) and hands the server the plaintext, a batch at a time, to seal
 * under the mailbox's own key. With each row go the field subkeys it was opened
 * with, so the server can check the plaintext against what the row holds. The
 * mailbox stays private until nothing is left; then the server flips it. Safe to
 * stop and run again. Same routes, same bodies, same order as the web.
 *
 * Plaintext lives here only for one batch: nothing is written to disk, and an
 * attachment's bytes are zeroed once sent.
 */
class MailboxTransparentMove(private val api: LiaisonApi, private val session: MailboxSession) {
    /** `requestMakeTransparentCode`: email the code that starts the move (purpose `mailbox_transparent` only). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun requestCode(): MailResetCode = try {
        val sent = api.requestStepUpCode(RequestStepUpCodeRequest(purpose = RequestStepUpCodeRequestPurpose.MAILBOX_TRANSPARENT))
        MailResetCode.Sent(sent.retryAfterSeconds?.toInt())
    } catch (_: ApiError.RateLimited) {
        MailResetCode.RateLimited
    }

    /**
     * Start (with the emailed [stepUpCode]) or resume (null: a move already under
     * way needs none) and run the conversion. [onProgress] gets the running count.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun run(accountId: String, stepUpCode: String?, onProgress: (Long) -> Unit = {}): MakeTransparentOutcome {
        if (!session.isUnlocked()) return MakeTransparentOutcome.NeedsUnlock
        try {
            api.startMailboxTransparent(accountId, StartMailboxTransparentRequest(stepUpCode = stepUpCode))
        } catch (e: ApiError.Http) {
            if (e.status >= 500) throw e
            return MakeTransparentOutcome.Refused(e.serverMessage)
        }
        var converted = 0L
        val failed = mutableSetOf<String>()
        fun report(n: Long) {
            converted += n
            onProgress(converted)
        }
        // Up to three passes: mail that arrives meanwhile is sealed to the owner too.
        for (pass in 0 until 3) {
            var movedThisPass = 0L
            for (entity in ROW_ENTITIES) {
                var after: String? = null
                while (true) {
                    val page = api.listMailboxTransparentPending(accountId, entity, after, PAGE)
                    val batch = mutableListOf<ApplyMailboxTransparentBatchRequestConversationsItem>()
                    for (item in page.items) {
                        val ck = item.contentKeyWrapped
                        if (ck.isNullOrEmpty()) {
                            failed += item.id
                            continue
                        }
                        val opened = openRow(entity, item, ck)
                        if (opened == null) failed += item.id else batch += opened
                    }
                    if (batch.isNotEmpty()) {
                        val body = when (entity) {
                            "messages" -> ApplyMailboxTransparentBatchRequest(messages = batch)
                            "drafts" -> ApplyMailboxTransparentBatchRequest(drafts = batch)
                            else -> ApplyMailboxTransparentBatchRequest(conversations = batch)
                        }
                        val result = api.applyMailboxTransparentBatch(accountId, body)
                        report(result.resealed)
                        movedThisPass += result.resealed
                    }
                    after = page.next ?: break
                }
            }
            // Attachments, one at a time: each is opened whole, then sealed again.
            var after: String? = null
            while (true) {
                val page = api.listMailboxTransparentPending(accountId, "files", after, PAGE)
                for (item in page.items) {
                    if (convertFile(accountId, item.id)) {
                        report(1)
                        movedThisPass += 1
                    } else {
                        failed += item.id
                    }
                }
                after = page.next ?: break
            }
            val finish = api.finishMailboxTransparent(accountId)
            if (finish.done) return MakeTransparentOutcome.Moved(MakeTransparentResult(true, converted, 0, 0))
            if (movedThisPass == 0L) {
                return MakeTransparentOutcome.Moved(MakeTransparentResult(false, converted, failed.size, finish.remaining))
            }
        }
        val progress = api.getMailboxTransparentProgress(accountId)
        return MakeTransparentOutcome.Moved(MakeTransparentResult(false, converted, failed.size, progress.remaining))
    }

    /** `openPendingRowWith`: the row opened with its field keys, or null (it does not open here). */
    private suspend fun openRow(
        entity: String,
        item: ListMailboxTransparentPendingDataItemsItem,
        contentKeyWrapped: String,
    ): ApplyMailboxTransparentBatchRequestConversationsItem? {
        val encVersion = item.encVersion?.toInt() ?: return null
        val encKeyId = item.encKeyId?.toInt() ?: return null
        val epk = item.contentKeyEpk.orEmpty()
        return try {
            when (entity) {
                "messages" -> {
                    val o = session.openMessage(
                        SealedMessagePayload(
                            item.id, encVersion, encKeyId, contentKeyWrapped, epk,
                            item.subjectCiphertext, item.textBodyCiphertext, item.htmlBodyCiphertext, item.snippetCiphertext,
                            item.rawHeadersCiphertext,
                        ),
                        withFieldKeys = true,
                    )
                    batchItem(item.id, contentKeyWrapped, o.subject, o.textBody, o.htmlBody, o.snippet, o.rawHeaders, o.fieldKeys)
                }
                "conversations" -> {
                    val o = session.openConversation(
                        SealedConversationPayload(
                            item.id, item.sourceMessageId, encVersion, encKeyId, contentKeyWrapped, epk,
                            item.subjectCiphertext, item.snippetCiphertext,
                        ),
                        withFieldKeys = true,
                    )
                    batchItem(item.id, contentKeyWrapped, o.subject, null, null, o.snippet, null, o.fieldKeys)
                }
                else -> {
                    // A draft row is sealed under the draft contexts bound to its own id: the
                    // approval-draft opener opens it.
                    val o = session.openApprovalDraft(
                        SealedApprovalDraft(
                            item.id, encVersion, encKeyId, contentKeyWrapped, epk,
                            item.subjectCiphertext, item.bodyCiphertext, item.htmlBodyCiphertext,
                        ),
                        withFieldKeys = true,
                    )
                    batchItem(item.id, contentKeyWrapped, o.subject, o.textBody, o.htmlBody, null, null, o.fieldKeys)
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    private fun batchItem(
        id: String,
        contentKeyWrapped: String,
        subject: String?,
        textBody: String?,
        htmlBody: String?,
        snippet: String?,
        rawHeaders: String?,
        keys: Map<String, String>?,
    ) = ApplyMailboxTransparentBatchRequestConversationsItem(
        id = id,
        contentKeyWrapped = contentKeyWrapped,
        subject = subject,
        textBody = textBody,
        htmlBody = htmlBody,
        snippet = snippet,
        rawHeaders = rawHeaders,
        fieldKeys = ApplyMailboxTransparentBatchRequestConversationsItemFieldKeys(
            subject = keys?.get("subject"),
            textBody = keys?.get("textBody"),
            htmlBody = keys?.get("htmlBody"),
            snippet = keys?.get("snippet"),
            rawHeaders = keys?.get("rawHeaders"),
        ),
    )

    /** `convertFile`: open the stored attachment whole (every chunk authenticated), send its bytes with `ck` and `fk`. */
    private suspend fun convertFile(accountId: String, fileId: String): Boolean {
        var bytes: ByteArray? = null
        return try {
            val metadata = api.getFileMetadata(fileId)
            val e = metadata.encryption ?: return false
            if (e.plaintextLength > MailboxController.ATTACHMENT_OPEN_MAX_BYTES) return false
            val stored = api.getFileInline(fileId, download = "1").bytes
            val opened = try {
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
                    withFieldKeys = true,
                )
            } finally {
                stored.fill(0)
            }
            bytes = opened.bytes
            val fieldKey = opened.fieldKey ?: return false
            api.applyMailboxTransparentFile(accountId, fileId, e.contentKeyWrappedBase64, fieldKey, opened.bytes).resealed
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        } finally {
            bytes?.fill(0)
        }
    }

    private companion object {
        val ROW_ENTITIES = listOf("messages", "drafts", "conversations")
        const val PAGE = 25
    }
}
