// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.tickets

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNames
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

// The tickets app's tool answers (`/api/app-tools/tickets/*`) as the native apps read
// them: the camelCase projection the web reads too (apps/web/src/modules/tickets/
// ticket-types.ts). Every field the server may leave out has a default, and unknown
// fields are ignored ([TicketsJson]), so a newer server never breaks an older app.

/** A ticket: a search row (`tickets:search`) or the ticket of `tickets:get`. */
@Serializable
data class Ticket(
    val id: String,
    /** The ticket's reference with the organization's prefix: the only id ever shown. */
    val handle: String = "",
    val subject: String = "",
    /** `open`, `awaiting_customer`, `awaiting_followup`, `closed`. */
    val status: String = "open",
    /** `low`, `normal`, `high`, `urgent`. */
    val priority: String = "normal",
    val team: String? = null,
    val audience: String? = null,
    val categoryId: String? = null,
    val categoryName: String? = null,
    val contactId: String? = null,
    val assignedTo: String? = null,
    val assigneeName: String? = null,
    val sourceInboxId: String? = null,
    val convertedToMailConversationId: String? = null,
    val mergedIntoTicketId: String? = null,
    val closedReason: String? = null,
    val firstResponseAt: String? = null,
    val slaTargetSeconds: Long = 0,
    val slaDeadline: String? = null,
    val slaPausedAt: String? = null,
    val slaBreachedAt: String? = null,
    val lastInboundAt: String? = null,
    val lastOutboundAt: String? = null,
    val lastMessageAt: String? = null,
    val messageCount: Long = 0,
    val nudgeSentAt: String? = null,
    val followupAt: String? = null,
    val followupReason: String? = null,
    val summaryText: String? = null,
    val summaryAt: String? = null,
    /** `none`, `pending`, `ready`, `failed` (summary.ts). */
    val summaryStatus: String? = null,
    val summaryError: String? = null,
    val createdAt: String? = null,
    val updatedAt: String? = null,
    val unread: Boolean = false,
    val readByCount: Long = 0,
    val readByRecent: List<TicketReader> = emptyList(),
    val snippet: String? = null,
    val contact: TicketContact? = null,
    /** Who wrote in when no contact is linked (search rows). */
    val requester: TicketRequester? = null,
    val participantEmail: String? = null,
    val assignee: TicketPerson? = null,
    val category: TicketCategoryRef? = null,
) {
    val isClosed: Boolean get() = status == STATUS_CLOSED

    /** The row's "who": the linked contact, else who wrote in, else null (web `ticketPartyLabel`). */
    val party: String?
        get() = contact?.name?.takeIf { it.isNotBlank() }
            ?: contact?.email?.takeIf { it.isNotBlank() }
            ?: requester?.name?.takeIf { it.isNotBlank() }
            ?: requester?.email?.takeIf { it.isNotBlank() }

    /** The assignee's name, when assigned. */
    val assigneeLabel: String? get() = assignee?.name ?: assigneeName

    /** The category's name, when one is set. */
    val categoryLabel: String? get() = category?.name ?: categoryName

    /** The last customer message waits for our first or next answer. */
    val waitingOnUs: Boolean
        get() = !isClosed && lastInboundAt != null && (lastOutboundAt == null || lastOutboundAt < lastInboundAt)

    companion object {
        const val STATUS_OPEN: String = "open"
        const val STATUS_AWAITING_CUSTOMER: String = "awaiting_customer"
        const val STATUS_AWAITING_FOLLOWUP: String = "awaiting_followup"
        const val STATUS_CLOSED: String = "closed"
        val STATUSES: List<String> = listOf(STATUS_OPEN, STATUS_AWAITING_CUSTOMER, STATUS_AWAITING_FOLLOWUP, STATUS_CLOSED)
        val PRIORITIES: List<String> = listOf("low", "normal", "high", "urgent")
        val CLOSE_REASONS: List<String> = listOf("resolved", "duplicate", "spam", "no_response")
    }
}

@Serializable
data class TicketReader(val userId: String, val name: String? = null, val readAt: String? = null)

@Serializable
data class TicketContact(val id: String, val name: String? = null, val email: String? = null, val avatarUrl: String? = null)

@Serializable
data class TicketRequester(val name: String? = null, val email: String = "")

@Serializable
data class TicketPerson(val id: String, val name: String? = null, val avatarUrl: String? = null)

@Serializable
data class TicketCategoryRef(val id: String, val name: String? = null)

@Serializable
data class TicketAttachment(
    val id: String,
    val filename: String = "",
    val mimeType: String = "application/octet-stream",
    val sizeBytes: Long = 0,
    val thumbnailUrl: String? = null,
    /** `inline` (a picture in the body) or `attachment`. */
    val disposition: String? = null,
    val contentId: String? = null,
    val ordinal: Long? = null,
)

/** One message of a ticket's conversation (`tickets:get` `messages.items`). */
@Serializable
data class TicketMessage(
    val id: String,
    val ticketId: String = "",
    /** `inbound`, `outbound`, `outbound-pending`, `note`. */
    val kind: String = KIND_INBOUND,
    val fromEmail: String? = null,
    val fromName: String? = null,
    /** The Liaison user (or agent) who wrote it, as the server names them. */
    val authorName: String? = null,
    val approvedBy: String? = null,
    val approverName: String? = null,
    /** A routine's label ("Routine: {name}"): shown instead of [authorName]. */
    val authorLabel: String? = null,
    val toEmails: JsonElement? = null,
    val ccEmails: JsonElement? = null,
    val subject: String? = null,
    val htmlBody: String? = null,
    val textBody: String? = null,
    val snippet: String? = null,
    val sentAt: String? = null,
    val createdBy: String? = null,
    val createdAt: String? = null,
    val updatedAt: String? = null,
    val attachments: List<TicketAttachment> = emptyList(),
    val approvalRequestId: String? = null,
    val isAcknowledgement: Boolean = false,
    /** The receiving provider's verdict on an inbound sender: `pass`, `fail`, `none`. */
    val senderAuth: String? = null,
) {
    val isNote: Boolean get() = kind == KIND_NOTE
    val isInbound: Boolean get() = kind == KIND_INBOUND
    val isOutbound: Boolean get() = kind == KIND_OUTBOUND || kind == KIND_PENDING

    /** When it happened: sent, else written. */
    val at: String? get() = sentAt ?: createdAt

    /** The recipients of an outbound message ([toEmails]). */
    val to: List<String> get() = if (isOutbound) addresses(toEmails) else emptyList()

    /** The Cc of a reply or of an inbound message (never of a note). */
    val cc: List<String> get() = if (isNote) emptyList() else addresses(ccEmails)

    companion object {
        const val KIND_INBOUND: String = "inbound"
        const val KIND_OUTBOUND: String = "outbound"
        const val KIND_PENDING: String = "outbound-pending"
        const val KIND_NOTE: String = "note"

        /** An address list as the server stores it: strings, or `{ email, name }` objects. */
        fun addresses(value: JsonElement?): List<String> =
            (value as? JsonArray).orEmpty().mapNotNull { item ->
                when (item) {
                    is JsonPrimitive -> item.contentOrNull
                    is JsonObject -> (item["email"] as? JsonPrimitive)?.contentOrNull ?: (item["address"] as? JsonPrimitive)?.contentOrNull
                    else -> null
                }?.takeIf { it.isNotBlank() }
            }
    }
}

/** One page of a ticket's conversation, newest first as the server pages it. */
@Serializable
data class TicketMessagePage(val items: List<TicketMessage> = emptyList(), val nextCursor: String? = null)

/** `tickets:get`: the ticket, a page of its messages, and the composer's signature. */
@Serializable
data class TicketDetail(
    val ticket: Ticket? = null,
    val messages: TicketMessagePage = TicketMessagePage(),
    val composeSignatureText: String? = null,
    /** Replies drafted for this ticket and waiting for approval (oldest first): approval cards in the stream. */
    val pendingReplyDrafts: List<TicketReplyDraft> = emptyList(),
)

/** A reply drafted on the ticket that waits for a person's approval (`tickets:get` `pendingReplyDrafts`). */
@Serializable
data class TicketReplyDraft(
    val approvalId: String,
    val textBody: String = "",
    val requestedBy: TicketDraftPerson? = null,
    /** The agent that drafted it (its display name, e.g. "Elodie's agent"); null for a person's draft. */
    val agent: TicketDraftPerson? = null,
    val createdAt: String? = null,
)

/** Who drafted a reply: a person (`userId`) or an agent (`id`), with the name the server stores. */
@Serializable
data class TicketDraftPerson(val userId: String? = null, val id: String? = null, val name: String? = null)

/** `tickets:search`: one page and the view's total. */
@Serializable
data class TicketPage(val items: List<Ticket> = emptyList(), val nextCursor: String? = null, val totalCount: Long? = null)

/** An inbox (`tickets:inboxes.list`: the admin row, snake_case; camelCase read too). */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class TicketInbox(
    val id: String,
    val name: String = "",
    val kind: String? = null,
    @JsonNames("email_address") val emailAddress: String? = null,
    @JsonNames("connected_account_id") val connectedAccountId: String? = null,
    @JsonNames("is_default_for_create") val isDefaultForCreate: Boolean = false,
    @JsonNames("archived_at") val archivedAt: String? = null,
)

@Serializable
data class InboxUnread(val inboxId: String, val unread: Long = 0)

/** `tickets:inboxCounts`: unread tickets per inbox, and in all (without an inbox filter). */
@Serializable
data class InboxCounts(val counts: List<InboxUnread> = emptyList(), val totalUnread: Long? = null)

/** A category (`tickets:categories.list`: the admin row, snake_case; camelCase read too). */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class TicketCategory(
    val id: String,
    @JsonNames("parent_id") val parentId: String? = null,
    val name: String = "",
    @JsonNames("sort_order") val sortOrder: Long = 0,
    @JsonNames("archived_at") val archivedAt: String? = null,
)

/** A saved reply (`tickets:templates.list`, snake_case off the admin row). */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class ReplyTemplate(
    val id: String,
    val name: String = "",
    val category: String? = null,
    @JsonNames("body_text") val bodyText: String = "",
)

/** A team label (`tickets:teams.list`). */
@Serializable
data class TicketTeam(val team: String, val openCount: Long = 0, val totalCount: Long = 0)

/** A mailbox (`mail:listAccounts`). */
@Serializable
data class MailAccount(
    val id: String,
    val emailAddress: String? = null,
    val displayName: String? = null,
    val provider: String? = null,
    val syncStatus: String? = null,
    /** `user` (a person's own) or `org` (shared). */
    val ownerType: String? = null,
)

@Serializable
data class MailAccounts(val accounts: List<MailAccount> = emptyList())
