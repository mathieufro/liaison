// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.auth.TokenScopes
import sh.liaison.core.contract.AllowMailSenderImagesRequest
import sh.liaison.core.contract.CheckMailComposeData
import sh.liaison.core.contract.CheckMailComposeRequest
import sh.liaison.core.contract.CreateMailDraftRequest
import sh.liaison.core.contract.CreateMailDraftRequestCcItem
import sh.liaison.core.contract.GetFileMetadataData
import sh.liaison.core.contract.ListSealedMailboxMessagesDataItemsItemSealed
import sh.liaison.core.contract.ListMailConversationsDataItemStatus
import sh.liaison.core.contract.SearchMailConversationsRequest
import sh.liaison.core.contract.SendMailDraftRequest
import sh.liaison.core.contract.UpdateMailConversationRequest
import sh.liaison.core.mailbox.crypto.SealedMessagePayload
import sh.liaison.core.tickets.TicketsClient

/**
 * One row of the sealed listing: the message's ciphertext ([sealed]; null when
 * the row carries no usable envelope, so it cannot be opened) and the cleartext
 * envelope the server holds anyway (accounts, conversation, date, correspondents).
 */
data class SealedListingRow(
    val id: String,
    val sealed: SealedMessagePayload?,
    val accountId: String,
    val conversationId: String,
    val sentAt: String?,
    val metadata: String,
)

/** One page of the sealed walk: [cursor] resumes it, [done] on a short page. */
data class SealedListingPage(val rows: List<SealedListingRow>, val cursor: String, val done: Boolean, val total: Long)

/** One page of a folder; [nextCursor] null at the end. */
data class MailPage(val rows: List<MailRow>, val nextCursor: String?, val total: Long?)

/** A conversation with one page of its messages (oldest first) and the cursor to older ones. */
data class MailConversation(
    val row: MailRow,
    val messages: List<MailMessage>,
    val olderCursor: String?,
    val contactName: String?,
)

/** What a draft's send did. */
sealed interface MailSendResult {
    /**
     * It went. [conversationId] is null when the answer was an idempotent replay (the first
     * send's answer was lost): the message went, the list shows where.
     */
    data class Sent(val conversationId: String?, val messageId: String?) : MailSendResult

    /** 409 `mail_send_outcome_unknown`: it may have been delivered; send again only once the person confirms. */
    data object MaybeSent : MailSendResult

    /** 409 `mail_send_in_progress`: another request is sending it right now. */
    data object InProgress : MailSendResult
}

/**
 * Mail as the native apps call it: the same REST routes as the web's mail
 * screens (`/api/mail/...`), the person's scopes. Content of a private mailbox
 * stays ciphertext here: [MailRow.sealed] / [MailMessage.sealed] are opened by
 * the [MailboxController] in memory.
 *
 * A send is made of two calls, as on the web: a draft (recipients only; its
 * content never rests on the server as plaintext, which a private mailbox
 * refuses), then its send with the content. The draft is the send's
 * idempotency key (the server sends a draft at most once), so the composer keeps
 * the draft id from the first press until an answer arrives and a press after a
 * lost answer sends the same draft again, never a second message.
 */
class MailClient(private val api: LiaisonApi) {
    suspend fun permissions(): MailPermissions = MailPermissions.of(TokenScopes.of(api.auth.currentAccessToken()))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun accounts(): List<MailAccount> = api.listMailAccounts().map(MailAccount::of)

    /** One page of [folder] (25, the web's page). The Sent folder keeps the rows the web keeps. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun list(folder: MailFolder, currentUserId: String, cursor: String? = null, limit: Int = PAGE): MailPage {
        val q = folder.query(currentUserId)
        val answer = api.listMailConversations(
            limit = limit,
            cursor = cursor,
            accountId = q.accountId,
            status = q.status,
            isStarred = q.isStarred,
            assignedTo = q.assignedTo,
        )
        val rows = answer.data.map(MailRow::of).filter { folder.holds(it, currentUserId) }
        return MailPage(rows, answer.meta?.nextCursor, answer.meta?.total)
    }

    /** web `searchConversations`: the folder's filters, over the accounts the folder covers. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun search(text: String, folder: MailFolder, accounts: List<MailAccount>, currentUserId: String): List<MailRow> {
        val ids = when (folder) {
            is MailFolder.Account -> listOf(folder.accountId)
            else -> accounts.map { it.id }
        }
        if (ids.isEmpty() || text.isBlank()) return emptyList()
        val q = folder.query(currentUserId)
        return api.searchMailConversations(
            SearchMailConversationsRequest(
                accountIds = ids.take(100),
                query = text.trim(),
                status = q.status,
                assignedTo = q.assignedTo,
                isStarred = q.isStarred,
                limit = 50,
            ),
        ).map(MailRow::of).filter { folder.holds(it, currentUserId) }
    }

    /** The conversation and its newest page of messages ([olderCursor]: the page before). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun conversation(id: String, olderCursor: String? = null): MailConversation {
        val data = api.getMailConversation(id, messageCursor = olderCursor, messageLimit = MESSAGES_PAGE)
        val messages = data.messages.map(MailMessage::of).sortedBy { it.sentAt ?: "" }
        val firstInbound = messages.firstOrNull { it.direction == "inbound" }?.from ?: messages.firstOrNull()?.from
        return MailConversation(MailRow.of(data.conversation, firstInbound), messages, data.nextMessageCursor, data.contact?.name)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun markRead(id: String, read: Boolean) {
        api.updateMailConversation(id, UpdateMailConversationRequest(isRead = read))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun star(id: String, starred: Boolean) {
        api.updateMailConversation(id, UpdateMailConversationRequest(isStarred = starred))
    }

    /** Archive, move to Trash, or back to the inbox (`open`). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setStatus(id: String, status: ListMailConversationsDataItemStatus) {
        api.updateMailConversation(id, UpdateMailConversationRequest(status = status))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun assign(id: String, userId: String) {
        api.updateMailConversation(id, UpdateMailConversationRequest(assignedTo = userId))
    }

    /** Show this sender's remote images from now on (the account's allow list). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun allowImagesFrom(accountId: String, senderDomain: String) {
        api.allowMailSenderImages(accountId, AllowMailSenderImagesRequest(senderDomain))
    }

    /** What a message to these recipients will carry (commercial footer, refusal, opted-out line). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun composeCheck(to: List<MailAddress>, cc: List<MailAddress>, bcc: List<MailAddress>): CheckMailComposeData =
        api.checkMailCompose(CheckMailComposeRequest(to = to.map { it.email }, cc = cc.map { it.email }, bcc = bcc.map { it.email }))

    /**
     * A draft to send from [accountId]: a reply when [conversationId] is set (the
     * server answers the person's existing reply draft there), else a new message.
     * Recipients only: the content goes with [send].
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun createDraft(
        accountId: String,
        to: List<MailAddress>,
        cc: List<MailAddress>,
        conversationId: String? = null,
        replyToMessageId: String? = null,
        idempotencyKey: String,
    ): String =
        api.createMailDraftOnce(draftRequest(accountId, to, cc, conversationId, replyToMessageId), idempotencyKey)

    /**
     * Sends draft [draftId] with this content, at most once ([confirmResend] only after the
     * person said so). [idempotencyKey] (the composer's [sh.liaison.core.api.RequestKeys] for
     * this content) makes a press after a lost answer get the first send's answer back.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun send(
        draftId: String,
        subject: String,
        text: String,
        to: List<MailAddress>,
        cc: List<MailAddress>,
        bcc: List<MailAddress>,
        confirmResend: Boolean = false,
        idempotencyKey: String,
    ): MailSendResult =
        try {
            val sent = api.sendMailDraftOnce(draftId, sendRequest(subject, text, to, cc, bcc, confirmResend), idempotencyKey)
            MailSendResult.Sent(sent.conversationId, sent.messageId)
        } catch (e: ApiError.Http) {
            when {
                e.status == 409 && e.code == "mail_send_outcome_unknown" -> MailSendResult.MaybeSent
                e.status == 409 && e.code == "mail_send_in_progress" -> MailSendResult.InProgress
                else -> throw e
            }
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun discardDraft(draftId: String) {
        api.deleteMailDraft(draftId)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun fileMetadata(fileId: String): GetFileMetadataData = api.getFileMetadata(fileId)

    /** The stored bytes of a file: ciphertext for a sealed attachment ([fileMetadata] says). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun fileBytes(fileId: String): ByteArray = api.getFileInline(fileId, download = "1").bytes

    /** A remote image through the server's proxy (https only, images only): never fetched directly. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun proxiedImage(url: String): Pair<ByteArray, String?> = api.getMailProxiedImage(url).let { it.bytes to it.contentType }

    /**
     * web MailboxAgentHost `fetchSealedByIds`: the person's own sealed rows by id,
     * from the owner-scoped sealed listing, 200 ids per request. An id that does not
     * come back (another person's mail, an unsealed row, a deleted one) is absent.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun sealedByIds(ids: List<String>): Map<String, SealedListingRow> {
        val found = LinkedHashMap<String, SealedListingRow>()
        for (chunk in ids.distinct().chunked(SEALED_PAGE_MAX)) {
            for (row in api.listSealedMailboxMessages(ids = chunk).items.map(::rowOf)) found[row.id] = row
        }
        return found
    }

    /** One page of the sealed walk (index-sync.ts `fetchPage`): oldest change first. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun sealedPage(cursor: String?, limit: Int): SealedListingPage {
        val page = api.listSealedMailboxMessages(cursor = cursor?.takeIf { it.isNotEmpty() }, limit = limit.coerceIn(1, SEALED_PAGE_MAX))
        return SealedListingPage(page.items.map(::rowOf), page.cursor, page.done, page.total)
    }

    /** The mailbox's client jobs waiting for an unlocked desktop or web app (pending, claimed), and those that failed or lapsed. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun mailboxJobs(): MailboxJobs = MailboxJobs.of(api.listMailboxClientJobs())

    companion object {
        const val PAGE: Int = 25

        /** sync-cursor.ts `SYNC_CURSOR_MAX_LIMIT`: rows (and named ids) per request. */
        const val SEALED_PAGE_MAX: Int = 200

        private fun rowOf(item: sh.liaison.core.contract.ListSealedMailboxMessagesDataItemsItem): SealedListingRow =
            SealedListingRow(
                id = item.sealed.id,
                sealed = sealedOf(item.sealed),
                accountId = item.envelope.accountId,
                conversationId = item.envelope.conversationId,
                sentAt = item.envelope.sentAt,
                metadata = item.envelope.metadata,
            )

        /** The row's envelope as the session opens it; null when a part of it is missing. */
        fun sealedOf(s: ListSealedMailboxMessagesDataItemsItemSealed): SealedMessagePayload? {
            val keyId = s.encKeyId ?: return null
            val wrapped = s.contentKeyWrapped?.takeIf { it.isNotEmpty() } ?: return null
            val epk = s.contentKeyEpk?.takeIf { it.isNotEmpty() } ?: return null
            if (s.encVersion <= 0) return null
            return SealedMessagePayload(
                id = s.id,
                encVersion = s.encVersion.toInt(),
                encKeyId = keyId.toInt(),
                contentKeyWrapped = wrapped,
                contentKeyEpk = epk,
                subjectCiphertext = s.subjectCiphertext,
                textBodyCiphertext = s.textBodyCiphertext,
                htmlBodyCiphertext = s.htmlBodyCiphertext,
                snippetCiphertext = s.snippetCiphertext,
            )
        }

        /** The draft request (recipients only: the content goes with the send). */
        fun draftRequest(accountId: String, to: List<MailAddress>, cc: List<MailAddress>, conversationId: String?, replyToMessageId: String?): CreateMailDraftRequest =
            CreateMailDraftRequest(
                accountId = accountId,
                conversationId = conversationId,
                replyToMessageId = replyToMessageId,
                to = to.map { CreateMailDraftRequestCcItem(it.email, it.name) }.ifEmpty { null },
                cc = cc.map { CreateMailDraftRequestCcItem(it.email, it.name) }.ifEmpty { null },
            )

        /** The send's body: exactly what the composer showed. */
        fun sendRequest(subject: String, text: String, to: List<MailAddress>, cc: List<MailAddress>, bcc: List<MailAddress>, confirmResend: Boolean): SendMailDraftRequest =
            SendMailDraftRequest(
                subject = subject,
                textBody = text,
                htmlBody = TicketsClient.textToHtml(text),
                to = to.map { CreateMailDraftRequestCcItem(it.email, it.name) },
                cc = cc.map { CreateMailDraftRequestCcItem(it.email, it.name) },
                bcc = bcc.map { CreateMailDraftRequestCcItem(it.email, it.name) },
                confirmResend = confirmResend.takeIf { it },
            )
        const val MESSAGES_PAGE: Int = 30

        fun replySubject(subject: String?): String {
            val s = subject.orEmpty().trim()
            return if (s.startsWith("re:", ignoreCase = true)) s else "Re: $s".trim()
        }

        fun forwardSubject(subject: String?): String {
            val s = subject.orEmpty().trim()
            return if (s.startsWith("fwd:", ignoreCase = true)) s else "Fwd: $s".trim()
        }
    }
}
