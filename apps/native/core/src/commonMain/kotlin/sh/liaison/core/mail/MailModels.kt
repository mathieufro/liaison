// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import kotlinx.serialization.Serializable
import sh.liaison.core.auth.TokenScopes
import sh.liaison.core.contract.GetMailConversationDataConversation
import sh.liaison.core.contract.GetMailConversationDataMessagesItem
import sh.liaison.core.contract.GetMailConversationDataMessagesItemBccAddressesItem
import sh.liaison.core.contract.ListMailAccountsDataItem
import sh.liaison.core.contract.ListMailConversationsDataItem
import sh.liaison.core.mailbox.crypto.SealedConversationPayload
import sh.liaison.core.mailbox.crypto.SealedMessagePayload

/**
 * The folders of the mail list (web mail-conversation-store.ts `ViewType`), each
 * with the query the web sends for it (`viewToQueryParams`) and the rule a row
 * must meet to stay in it (`matchesView`).
 */
sealed interface MailFolder {
    /** A stable key: the cache keeps one list per folder. */
    val key: String

    /** Every account's open mail. */
    data object Inbox : MailFolder {
        override val key = "inbox"
    }

    /** One shared or personal account's open mail. */
    data class Account(val accountId: String) : MailFolder {
        override val key = "inbox:$accountId"
    }

    data object AssignedToMe : MailFolder {
        override val key = "assigned-to-me"
    }

    data object Starred : MailFolder {
        override val key = "starred"
    }

    data object Sent : MailFolder {
        override val key = "sent"
    }

    data object Trash : MailFolder {
        override val key = "trash"
    }

    companion object {
        val FIXED: List<MailFolder> = listOf(Inbox, AssignedToMe, Starred, Sent, Trash)
    }
}

/** web `viewToQueryParams`: status / account / assignee / starred, as the list route takes them. */
data class MailListQuery(
    val status: String? = null,
    val accountId: String? = null,
    val assignedTo: String? = null,
    val isStarred: Boolean? = null,
)

fun MailFolder.query(currentUserId: String): MailListQuery = when (this) {
    MailFolder.Inbox -> MailListQuery(status = "open")
    is MailFolder.Account -> MailListQuery(status = "open", accountId = accountId)
    MailFolder.AssignedToMe -> MailListQuery(status = "open", assignedTo = currentUserId)
    MailFolder.Starred -> MailListQuery(isStarred = true)
    MailFolder.Sent -> MailListQuery()
    MailFolder.Trash -> MailListQuery(status = "trashed")
}

/** web `matchesView`: does [row] belong in this folder (after an edit or a realtime change)? */
fun MailFolder.holds(row: MailRow, currentUserId: String): Boolean = when (this) {
    MailFolder.Inbox -> row.status == "open"
    is MailFolder.Account -> row.status == "open" && row.accountId == accountId
    MailFolder.AssignedToMe -> row.status == "open" && row.assignedTo == currentUserId
    MailFolder.Starred -> row.isStarred
    MailFolder.Sent -> row.labels.contains("SENT")
    MailFolder.Trash -> row.status == "trashed"
}

/**
 * One row of the mail list. [sealed] is set when the server holds the subject and
 * snippet as ciphertext only (a private mailbox): the row then shows a placeholder
 * until the mailbox is unlocked, and the opened text lives in the screen's memory,
 * never in this row and never in the device cache ([forCache]).
 */
@Serializable
data class MailRow(
    val id: String,
    val accountId: String,
    val subject: String? = null,
    val snippet: String? = null,
    val senderName: String? = null,
    val senderEmail: String? = null,
    val lastMessageAt: String? = null,
    val isRead: Boolean = true,
    val isStarred: Boolean = false,
    val labels: List<String> = emptyList(),
    val status: String = "open",
    val messageCount: Long = 0,
    val assignedTo: String? = null,
    val escalatedTicketId: String? = null,
    val isSealed: Boolean = false,
    /** The envelope that opens the row's subject and snippet. Never cached. */
    @kotlinx.serialization.Transient val sealed: SealedConversationPayload? = null,
) {
    /** What the device cache keeps: metadata only, nothing a private mailbox sealed. */
    fun forCache(): MailRow = if (isSealed) copy(subject = null, snippet = null, sealed = null) else copy(sealed = null)

    companion object {
        fun of(item: ListMailConversationsDataItem): MailRow {
            val isSealed = item.encVersion > 0
            return MailRow(
                id = item.id,
                accountId = item.accountId,
                subject = if (isSealed) null else item.subject,
                snippet = if (isSealed) null else item.snippet,
                senderName = item.senderName,
                senderEmail = item.senderEmail,
                lastMessageAt = item.lastMessageAt,
                isRead = item.isRead,
                isStarred = item.isStarred,
                labels = item.labels,
                status = item.status.wire,
                messageCount = item.messageCount,
                assignedTo = item.assignedTo,
                escalatedTicketId = item.escalatedTicketId,
                isSealed = isSealed,
                sealed = sealedConversation(item.id, item.snippetSourceMessageId, item.encVersion, item.encKeyId, item.contentKeyWrapped, item.contentKeyEpk, item.subjectCiphertext, item.snippetCiphertext),
            )
        }

        fun of(c: GetMailConversationDataConversation, sender: MailAddress?): MailRow {
            val isSealed = c.encVersion > 0
            return MailRow(
                id = c.id,
                accountId = c.accountId,
                subject = if (isSealed) null else c.subject,
                snippet = if (isSealed) null else c.snippet,
                senderName = sender?.name,
                senderEmail = sender?.email,
                lastMessageAt = c.lastMessageAt,
                isRead = c.isRead,
                isStarred = c.isStarred,
                labels = c.labels,
                status = c.status.wire,
                messageCount = c.messageCount,
                assignedTo = c.assignedTo,
                escalatedTicketId = c.escalatedTicketId,
                isSealed = isSealed,
                sealed = sealedConversation(c.id, c.snippetSourceMessageId, c.encVersion, c.encKeyId, c.contentKeyWrapped, c.contentKeyEpk, c.subjectCiphertext, c.snippetCiphertext),
            )
        }
    }
}

/** web sealed-row.ts `canOpenSealedRow` + `openSealedRow`'s payload: null when the row cannot be opened here. */
internal fun sealedConversation(
    id: String,
    sourceMessageId: String?,
    encVersion: Long,
    encKeyId: Long?,
    wrapped: String?,
    epk: String?,
    subject: String?,
    snippet: String?,
): SealedConversationPayload? {
    if (encVersion <= 0 || wrapped.isNullOrEmpty() || epk.isNullOrEmpty() || encKeyId == null) return null
    return SealedConversationPayload(
        id = id,
        sourceMessageId = sourceMessageId,
        encVersion = encVersion.toInt(),
        encKeyId = encKeyId.toInt(),
        contentKeyWrapped = wrapped,
        contentKeyEpk = epk,
        subjectCiphertext = subject,
        snippetCiphertext = snippet,
    )
}

@Serializable
data class MailAddress(val email: String, val name: String? = null) {
    /** "Name <email>" when named, the address alone otherwise. */
    val display: String get() = if (name.isNullOrBlank()) email else name

    companion object {
        fun of(a: GetMailConversationDataMessagesItemBccAddressesItem): MailAddress = MailAddress(a.email, a.name)

        private val ADDRESS = Regex("^[^\\s@<>,;]+@[^\\s@<>,;]+\\.[^\\s@<>,;]{2,}$")

        /** The addresses typed in a To/Cc field (comma, semicolon or space separated); null when one is not an address. */
        fun parseList(text: String): List<MailAddress>? {
            // Commas, semicolons and new lines separate; spaces too, except inside "Name <address>".
            val parts = text.split(',', ';', '\n').map { it.trim() }.filter { it.isNotEmpty() }
                .flatMap { if (it.contains('<')) listOf(it) else it.split(' ', '\t').filter { p -> p.isNotBlank() } }
            val out = parts.map { part ->
                val bracket = Regex("^(.*)<([^>]+)>$").matchEntire(part)
                val email = (bracket?.groupValues?.get(2) ?: part).trim()
                if (!ADDRESS.matches(email)) return null
                MailAddress(email, bracket?.groupValues?.get(1)?.trim()?.trim('"')?.takeIf { it.isNotEmpty() })
            }
            return out.distinctBy { it.email.lowercase() }
        }
    }
}

/** A file attached to a message. [contentId] set for an inline image (`cid:`). */
data class MailAttachment(
    val id: String,
    val filename: String,
    val mimeType: String,
    val sizeBytes: Long,
    val contentId: String?,
    val inline: Boolean,
)

/**
 * One message of a conversation as the read view shows it. A sealed message
 * carries [sealed] (its envelope) and no text until the mailbox opens it; the
 * opened text is held by the screen, never written here or to disk.
 */
data class MailMessage(
    val id: String,
    val conversationId: String,
    val accountId: String,
    val direction: String,
    val from: MailAddress?,
    val to: List<MailAddress>,
    val cc: List<MailAddress>,
    val sentAt: String?,
    val subject: String?,
    val textBody: String?,
    val htmlBody: String?,
    val attachments: List<MailAttachment>,
    val isRead: Boolean,
    /** The teammate who sent it through Liaison (web "Sent by"). */
    val sentBy: String?,
    /** The server holds this message as ciphertext only. */
    val isSealed: Boolean,
    /** Its envelope; null on a sealed row this device cannot open (no key id or wrapped key). */
    val sealed: SealedMessagePayload?,
    /** The provider's Message-ID: what the downgrade ledger records beside the ciphertext digest. */
    val externalMessageId: String? = null,
) {
    companion object {
        fun of(m: GetMailConversationDataMessagesItem): MailMessage {
            val isSealed = m.encVersion > 0
            val sealed = if (isSealed && !m.contentKeyWrapped.isNullOrEmpty() && !m.contentKeyEpk.isNullOrEmpty() && m.encKeyId != null) {
                SealedMessagePayload(
                    id = m.id,
                    encVersion = m.encVersion.toInt(),
                    encKeyId = m.encKeyId!!.toInt(),
                    contentKeyWrapped = m.contentKeyWrapped!!,
                    contentKeyEpk = m.contentKeyEpk!!,
                    subjectCiphertext = m.subjectCiphertext,
                    textBodyCiphertext = m.textBodyCiphertext,
                    htmlBodyCiphertext = m.htmlBodyCiphertext,
                    snippetCiphertext = m.snippetCiphertext,
                )
            } else {
                null
            }
            return MailMessage(
                id = m.id,
                conversationId = m.conversationId,
                accountId = m.accountId,
                direction = m.direction.wire,
                from = m.fromAddress?.let(MailAddress::of),
                to = m.toAddresses.map(MailAddress::of),
                cc = m.ccAddresses.map(MailAddress::of),
                sentAt = m.sentAt,
                subject = if (isSealed) null else m.subject,
                textBody = if (isSealed) null else m.textBody,
                htmlBody = if (isSealed) null else m.htmlBody,
                attachments = m.attachments.sortedBy { it.ordinal }.map {
                    MailAttachment(it.id, it.filename, it.mimeType, it.sizeBytes.toLong(), it.contentId, it.disposition.wire == "inline")
                },
                isRead = m.isRead,
                sentBy = m.sentByUser?.name,
                externalMessageId = m.externalMessageId,
                isSealed = isSealed,
                sealed = sealed,
            )
        }
    }
}

/** What the signed-in person may do in mail (web `hasScope`), to SHOW only what they may do. */
data class MailPermissions(val read: Boolean = false, val write: Boolean = false) {
    companion object {
        val NONE = MailPermissions()

        fun of(granted: List<String>): MailPermissions = MailPermissions(
            read = TokenScopes.granted("mail:conversations:read", granted),
            write = TokenScopes.granted("mail:conversations:write", granted),
        )
    }
}

/** One account the person can read, with the line the list shows. */
data class MailAccount(
    val id: String,
    val emailAddress: String,
    val displayName: String?,
    val personal: Boolean,
    val unreadCount: Long,
    val syncStatus: String,
    val lastSyncError: String?,
    val needsReconnect: Boolean,
    /** `ready`: a private (end to end encrypted) mailbox; `pending_enrollment`: waiting for the keys. */
    val encryptionState: String?,
    val allowedImageSenderDomains: List<String>,
) {
    val isPrivate: Boolean get() = encryptionState == "ready" || encryptionState == "paused" || encryptionState == "blocked"

    companion object {
        fun of(a: ListMailAccountsDataItem): MailAccount = MailAccount(
            id = a.id,
            emailAddress = a.emailAddress,
            displayName = a.displayName,
            personal = a.ownerType.wire == "user",
            unreadCount = a.unreadCount,
            syncStatus = a.syncStatus,
            lastSyncError = a.lastSyncError,
            needsReconnect = a.connectionHealth?.status?.wire == "needs_reconnect",
            encryptionState = a.encryptionState?.wire,
            allowedImageSenderDomains = a.allowedImageSenderDomains,
        )
    }
}

/**
 * The private mailbox's client jobs as a phone shows them (web MailboxPendingJobs): the
 * work still to do ([waiting]: pending or claimed) and the jobs that failed or lapsed
 * ([needsAttention]). [runningHere]: this phone runs them now (unlocked, in the
 * foreground), so the row shows them progressing; otherwise they finish on the desktop
 * or web app, or here once the mailbox is unlocked again.
 */
data class MailboxJobs(val waiting: Int, val needsAttention: Int, val runningHere: Boolean = false) {
    val isEmpty: Boolean get() = waiting == 0 && needsAttention == 0

    companion object {
        val NONE: MailboxJobs = MailboxJobs(0, 0)

        /** From the phone's own drainer: [active] while it runs jobs, [running] the job in hand. */
        fun ofAgent(jobs: List<sh.liaison.core.mailbox.agent.ClientJob>, running: String?, active: Boolean): MailboxJobs {
            val waiting = jobs.count { it.status == sh.liaison.core.mailbox.agent.ClientJob.PENDING || it.status == sh.liaison.core.mailbox.agent.ClientJob.CLAIMED }
            val attention = jobs.count { it.status == sh.liaison.core.mailbox.agent.ClientJob.FAILED || it.status == sh.liaison.core.mailbox.agent.ClientJob.EXPIRED }
            val busy = running != null
            return MailboxJobs(maxOf(waiting, if (busy) 1 else 0), attention, runningHere = active && (busy || waiting > 0))
        }

        fun of(jobs: List<sh.liaison.core.contract.ListMailboxClientJobsDataItem>): MailboxJobs = MailboxJobs(
            waiting = jobs.count {
                it.status == sh.liaison.core.contract.ListMailboxClientJobsDataItemStatus.PENDING ||
                    it.status == sh.liaison.core.contract.ListMailboxClientJobsDataItemStatus.CLAIMED
            },
            needsAttention = jobs.count {
                it.status == sh.liaison.core.contract.ListMailboxClientJobsDataItemStatus.FAILED ||
                    it.status == sh.liaison.core.contract.ListMailboxClientJobsDataItemStatus.EXPIRED
            },
        )
    }
}
