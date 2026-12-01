// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.tickets

import kotlin.coroutines.cancellation.CancellationException
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.AppToolAnswer
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.DecideApprovalDataPending
import sh.liaison.core.contract.DecideApprovalRequestApprove
import sh.liaison.core.contract.ListApprovalsDataItemStatus
import sh.liaison.core.contract.RouteSpec
import sh.liaison.core.contract.Routes

/** Reads the tickets app's answers: unknown fields ignored, absent ones defaulted. */
val TicketsJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
}

/** The inbox's smart views (web `SmartFilter`), each with the params the web sends for it. */
enum class TicketView(val key: String) {
    NEEDS_ATTENTION("needs-attention"),
    AWAITING_CUSTOMER("awaiting-customer"),
    FOLLOW_UPS("follow-ups"),
    CLOSED("closed"),
    ALL_OPEN("all-open"),
    ;

    companion object {
        /** The view the inbox opens on (web `DEFAULT_TICKET_FILTER`). */
        val DEFAULT: TicketView = ALL_OPEN

        /** The order of the chips. */
        val CHIPS: List<TicketView> = listOf(NEEDS_ATTENTION, AWAITING_CUSTOMER, FOLLOW_UPS, CLOSED, ALL_OPEN)

        fun of(key: String?): TicketView? = entries.firstOrNull { it.key == key }
    }
}

/**
 * What the inbox lists: a smart view, optionally narrowed to one inbox, or a free-text
 * search. A search looks across ALL tickets (open and closed): it drops the view's
 * narrowing, as the web does (`effectiveParams`), so it never misses a ticket.
 */
data class TicketQuery(
    val view: TicketView = TicketView.DEFAULT,
    val inboxId: String? = null,
    val categoryId: String? = null,
    val text: String = "",
) {
    val isSearch: Boolean get() = text.isNotBlank()

    /** A stable key for this list (the cache keeps one list per key). */
    val cacheKey: String
        get() = if (isSearch) "q:${text.trim().lowercase()}" else "v:${view.key}:${inboxId.orEmpty()}:${categoryId.orEmpty()}"

    internal fun params(cursor: String?, limit: Int, countOnly: Boolean = false): JsonObject = buildJsonObject {
        if (isSearch) {
            put("query", text.trim())
            put("sort", "activity_newest")
        } else {
            viewParams(view)
            inboxId?.let {
                put("inboxId", it)
                put("sourceInboxId", it)
            }
        }
        categoryId?.let { put("categoryId", it) }
        if (countOnly) put("countOnly", true) else put("limit", limit)
        cursor?.let { put("cursor", it) }
    }

    companion object {
        /** web `paramsForSmartFilter`; the closed view keeps the last 30 days. */
        @OptIn(kotlin.time.ExperimentalTime::class)
        internal fun JsonObjectBuilder.viewParams(view: TicketView, nowMillis: Long = kotlin.time.Clock.System.now().toEpochMilliseconds()) {
            put("smartFilter", view.key)
            put("sort", "activity_newest")
            fun statuses(vararg s: String) = put("status", JsonArray(s.map { JsonPrimitive(it) }))
            when (view) {
                TicketView.NEEDS_ATTENTION -> Unit
                TicketView.AWAITING_CUSTOMER -> statuses(Ticket.STATUS_AWAITING_CUSTOMER)
                TicketView.FOLLOW_UPS -> statuses(Ticket.STATUS_AWAITING_FOLLOWUP)
                TicketView.CLOSED -> {
                    statuses(Ticket.STATUS_CLOSED)
                    put("closedAfter", kotlin.time.Instant.fromEpochMilliseconds(nowMillis - 30L * 24 * 3600 * 1000).toString())
                    put("includeMergedSources", true)
                }
                TicketView.ALL_OPEN -> {
                    statuses(Ticket.STATUS_OPEN, Ticket.STATUS_AWAITING_CUSTOMER, Ticket.STATUS_AWAITING_FOLLOWUP)
                    put("excludeMergedSources", true)
                }
            }
        }
    }
}

/**
 * The tickets actions a person's scopes allow (web `hasScope`), to SHOW only what they may
 * do; the server still decides every call. Note, assign, status, priority, category, team,
 * follow-up, merge, move and convert need `write`; Reply and Nudge `reply`; Close `close`.
 */
data class TicketPermissions(
    val read: Boolean = false,
    val write: Boolean = false,
    val reply: Boolean = false,
    val close: Boolean = false,
) {
    companion object {
        val NONE: TicketPermissions = TicketPermissions()

        fun of(granted: List<String>): TicketPermissions {
            fun has(s: String) = sh.liaison.core.auth.TokenScopes.granted(s, granted)
            return TicketPermissions(
                read = has("tickets:tickets:read"),
                write = has("tickets:tickets:write"),
                reply = has("tickets:tickets:reply"),
                close = has("tickets:tickets:close"),
            )
        }
    }
}

/** `tickets:search` refused a free-text query because the search index is down (the views still work). */
fun ApiError.isSearchUnavailable(): Boolean = this is ApiError.Http && (code == "SEARCH_UNAVAILABLE" || status == 503)

/** What approving an agent's reply draft did. */
enum class DraftDecision {
    /** Approved: the reply is sent. */
    APPROVED,

    /** Approved by this person; the organization requires a second approver before it is sent. */
    AWAITING_SECOND,

    /** The draft changed since the card showed it: nothing was approved. */
    CHANGED,

    /** Already decided, withdrawn or expired: nothing to approve. */
    GONE,
}

/**
 * What a ticket write did: it ran, or it waits for an approval ([approvalRequestId]) and
 * nothing happened yet (never shown as sent).
 */
sealed interface TicketWrite {
    data class Done(val data: JsonElement) : TicketWrite

    data class Pending(val approvalRequestId: String?, val blocked: JsonElement) : TicketWrite
}

/**
 * The tickets app as the native apps call it: one typed call per tool route
 * (`/api/app-tools/tickets/<tool>`), the same tools, scopes and approvals as the web.
 *
 * Writes a person can retry (reply, note, create, convert, close, nudge, ...) take a
 * request key ([newRequestKey]): the caller keeps it from the first press until an
 * answer arrives, so a send repeated after a lost answer answers the first one instead
 * of posting twice (Idempotency-Key, SES-2).
 */
class TicketsClient(private val api: LiaisonApi) {

    /** What the signed-in person may do on tickets, read from their token (to show actions only). */
    suspend fun permissions(): TicketPermissions =
        TicketPermissions.of(sh.liaison.core.auth.TokenScopes.of(api.auth.currentAccessToken()))

    // ---- reads ---------------------------------------------------------------------------

    /** One page of [query] (25 by default, the server's page); `nextCursor` null at the end. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun search(query: TicketQuery, cursor: String? = null, limit: Int = PAGE): TicketPage =
        read(Routes.appToolTicketsSearch, query.params(cursor, limit), TicketPage.serializer())

    /** How many tickets [view] holds (the chip count; only once counted). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun count(view: TicketView): Long =
        read(Routes.appToolTicketsSearch, TicketQuery(view).params(null, PAGE, countOnly = true), TicketPage.serializer()).totalCount ?: 0

    /** Unread tickets per inbox and in all. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun inboxCounts(): InboxCounts = read(Routes.appToolTicketsInboxCounts, JsonObject(emptyMap()), InboxCounts.serializer())

    /**
     * The ticket and one page of its conversation, newest first ([messagesCursor]: the
     * page before). Bodies come as text with quoted history stripped, plus the HTML.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun get(ticketId: String, messagesLimit: Int = MESSAGES_PAGE, messagesCursor: String? = null): TicketDetail =
        read(
            Routes.appToolTicketsGet,
            buildJsonObject {
                put("ticketId", ticketId)
                put("messagesLimit", messagesLimit)
                messagesCursor?.let { put("messagesCursor", it) }
                put("includeHtml", true)
                put("stripQuoted", true)
            },
            TicketDetail.serializer(),
        )

    /** One message with its full body (quoted text included): "Show quoted text". */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun fullMessage(ticketId: String, messageId: String): TicketMessage? =
        read(
            Routes.appToolTicketsGet,
            buildJsonObject {
                put("ticketId", ticketId)
                put("messageId", messageId)
                put("includeHtml", true)
                put("stripQuoted", false)
            },
            TicketDetail.serializer(),
        ).messages.items.firstOrNull { it.id == messageId }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun inboxes(): List<TicketInbox> = read(Routes.appToolTicketsInboxesList, JsonObject(emptyMap()), ListSerializer(TicketInbox.serializer()))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun categories(): List<TicketCategory> =
        read(Routes.appToolTicketsCategoriesList, JsonObject(emptyMap()), ListSerializer(TicketCategory.serializer()))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun templates(): List<ReplyTemplate> =
        read(Routes.appToolTicketsTemplatesList, JsonObject(emptyMap()), ListSerializer(ReplyTemplate.serializer()))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun teams(): List<TicketTeam> = read(Routes.appToolTicketsTeamsList, JsonObject(emptyMap()), ListSerializer(TicketTeam.serializer()))

    /** The person's own mailboxes ("Convert to Mail" sends from one): personal, not disconnected. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun ownMailAccounts(): List<MailAccount> =
        read(Routes.appToolMailListAccounts, JsonObject(emptyMap()), MailAccounts.serializer()).accounts.filter { it.ownerType == "user" }

    /** Marks the ticket read for the team (opening it does). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun markRead(ticketId: String) {
        api.runAppTool(Routes.appToolTicketsMarkRead, buildJsonObject { put("ticketId", ticketId) })
    }

    /** The summary, generated when missing (`ensureSummary`) or again ([regenerate]). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun summary(ticketId: String, regenerate: Boolean, key: String = newRequestKey()): TicketWrite =
        write(if (regenerate) Routes.appToolTicketsRegenerateSummary else Routes.appToolTicketsEnsureSummary, key) { put("ticketId", ticketId) }

    // ---- composer ------------------------------------------------------------------------

    /**
     * A reply to the customer. [text] is what the person typed (sent as the text part, and
     * as simple HTML). [attachmentSessionId]: the upload session holding the staged files
     * (only when files are attached). The answer may be [TicketWrite.Pending] (a gated
     * reply, a two-approver policy): it is not sent until approved.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun reply(
        ticketId: String,
        text: String,
        key: String,
        cc: List<String> = emptyList(),
        attachmentSessionId: String? = null,
    ): TicketWrite = write(Routes.appToolTicketsReply, key) {
        put("ticketId", ticketId)
        put("textBody", text)
        put("htmlBody", textToHtml(text))
        if (cc.isNotEmpty()) put("cc", JsonArray(cc.map { JsonPrimitive(it) }))
        attachmentSessionId?.let { put("attachmentSessionId", it) }
    }

    /** An internal note (never sent to the customer). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun addNote(ticketId: String, text: String, key: String, attachmentSessionId: String? = null): TicketWrite =
        write(Routes.appToolTicketsAddNote, key) {
            put("ticketId", ticketId)
            put("text", text)
            put("idempotencyKey", key)
            attachmentSessionId?.let { put("attachmentSessionId", it) }
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun editNote(ticketId: String, messageId: String, text: String, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsEditNote, key) {
            put("ticketId", ticketId)
            put("messageId", messageId)
            put("text", text)
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteNote(ticketId: String, messageId: String, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsDeleteNote, key) {
            put("ticketId", ticketId)
            put("messageId", messageId)
        }

    /** A new ticket ([initialMessage]: its first message, from the customer). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun create(
        subject: String,
        key: String,
        contactEmail: String? = null,
        contactName: String? = null,
        priority: String? = null,
        sourceInboxId: String? = null,
        initialMessage: String? = null,
    ): TicketWrite = write(Routes.appToolTicketsCreate, key) {
        put("subject", subject)
        put("idempotencyKey", key)
        contactEmail?.takeIf { it.isNotBlank() }?.let { put("contactEmail", it) }
        contactName?.takeIf { it.isNotBlank() }?.let { put("contactName", it) }
        priority?.let { put("priority", it) }
        sourceInboxId?.let { put("sourceInboxId", it) }
        initialMessage?.takeIf { it.isNotBlank() }?.let { put("initialMessage", it) }
    }

    // ---- the ticket's actions ------------------------------------------------------------

    /** Assigns to [userId], or unassigns (null). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun assign(ticketId: String, userId: String?, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsAssign, key) {
            put("ticketId", ticketId)
            put("assignedTo", userId?.let { JsonPrimitive(it) } ?: JsonNull)
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setStatus(ticketId: String, status: String, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsSetStatus, key) {
            put("ticketId", ticketId)
            put("status", status)
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setPriority(ticketId: String, priority: String, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsSetPriority, key) {
            put("ticketId", ticketId)
            put("priority", priority)
        }

    /** Sets the category, or clears it (null: "No category"). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setCategory(ticketId: String, categoryId: String?, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsSetCategory, key) {
            put("ticketId", ticketId)
            put("categoryId", categoryId?.let { JsonPrimitive(it) } ?: JsonNull)
        }

    /** Sets the team label, or clears it (null). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setTeam(ticketId: String, team: String?, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsSetTeam, key) {
            put("ticketId", ticketId)
            put("team", team?.let { JsonPrimitive(it) } ?: JsonNull)
        }

    /** Schedules a follow-up at [atIso] (an ISO instant). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setFollowup(ticketId: String, atIso: String, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsSetFollowup, key) {
            put("ticketId", ticketId)
            put("at", atIso)
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun clearFollowup(ticketId: String, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsClearFollowup, key) { put("ticketId", ticketId) }

    /** Closes with [reason] (one of [Ticket.CLOSE_REASONS]) and an optional final reply. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun close(ticketId: String, reason: String, key: String, finalReply: String? = null): TicketWrite =
        write(Routes.appToolTicketsClose, key) {
            put("ticketId", ticketId)
            put("closedReason", reason)
            finalReply?.takeIf { it.isNotBlank() }?.let {
                put("textBody", it)
                put("htmlBody", textToHtml(it))
            }
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun reopen(ticketId: String, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsReopen, key) { put("ticketId", ticketId) }

    /** A nudge to the customer ([text]: the edited prefilled message). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun nudge(ticketId: String, text: String, key: String): TicketWrite =
        write(Routes.appToolTicketsNudge, key) {
            put("ticketId", ticketId)
            put("textBody", text)
            put("htmlBody", textToHtml(text))
        }

    /** Turns the ticket into a mail conversation of the connected account [accountId]. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun convertToMail(ticketId: String, accountId: String, key: String, note: String? = null): TicketWrite =
        write(Routes.appToolTicketsConvertToMail, key) {
            put("ticketId", ticketId)
            put("accountId", accountId)
            put("idempotencyKey", key)
            note?.takeIf { it.isNotBlank() }?.let { put("note", it) }
        }

    /** Merges [ticketId] into [targetTicket] (a uuid or a handle): the target survives. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun mergeInto(ticketId: String, targetTicket: String, key: String, note: String? = null): TicketWrite =
        write(Routes.appToolTicketsMerge, key) {
            put("targetTicketId", targetTicket)
            put("sourceTicketIds", JsonArray(listOf(JsonPrimitive(ticketId))))
            note?.takeIf { it.isNotBlank() }?.let { put("note", it) }
        }

    /**
     * Sets which side wrote: [audience] "b2b" (a partner) or "b2c" (an end customer), or
     * clears it (null). The inbox's bulk "Set B2B / B2C…" runs it per ticket, as the web.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setAudience(ticketId: String, audience: String?, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsSetAudience, key) {
            put("ticketId", ticketId)
            put("audience", audience?.let { JsonPrimitive(it) } ?: JsonNull)
        }

    /** Moves the ticket into the inbox [inboxId]. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun moveToInbox(ticketId: String, inboxId: String, key: String = newRequestKey()): TicketWrite =
        write(Routes.appToolTicketsTicketsMove, key) {
            put("toInboxId", inboxId)
            put("ticketIds", JsonArray(listOf(JsonPrimitive(ticketId))))
        }

    // ---- agent drafts --------------------------------------------------------------------

    /**
     * Approves the agent's reply draft [approvalId] only if it still says [seenText], the
     * text the card showed: the request is read again, and when its `textBody` changed
     * since (a colleague or the agent rewrote it in place) nothing is approved
     * ([DraftDecision.CHANGED]; the screen reloads and shows the new text). The approve
     * is bound to the hash of that same read, so a rewrite in between is refused by the
     * server (409 `payload_changed`), never sent unseen.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun approveDraft(approvalId: String, seenText: String): DraftDecision {
        val approval = api.getApproval(approvalId)
        if (approval.status != ListApprovalsDataItemStatus.PENDING) return DraftDecision.GONE
        val current = (approval.currentPayload["textBody"] as? JsonPrimitive)?.contentOrNull.orEmpty()
        if (current != seenText) return DraftDecision.CHANGED
        return try {
            when (api.decideApproval(approvalId, DecideApprovalRequestApprove(payloadHash = approval.payloadHash))) {
                is DecideApprovalDataPending -> DraftDecision.AWAITING_SECOND
                else -> DraftDecision.APPROVED
            }
        } catch (e: ApiError.Http) {
            if (e.status == 409 && e.code == PAYLOAD_CHANGED) DraftDecision.CHANGED else throw e
        }
    }

    // ---- plumbing ------------------------------------------------------------------------

    private suspend fun <T> read(route: RouteSpec, params: JsonObject, serializer: KSerializer<T>): T =
        when (val answer = api.runAppTool(route, params)) {
            is AppToolAnswer.Done -> try {
                TicketsJson.decodeFromJsonElement(serializer, answer.data)
            } catch (e: kotlinx.serialization.SerializationException) {
                throw ApiError.Decode("${route.operationId}: ${e.message}", null, e)
            } catch (e: IllegalArgumentException) {
                throw ApiError.Decode("${route.operationId}: ${e.message}", null, e)
            }
            is AppToolAnswer.Blocked -> throw ApiError.Decode("a read parked for approval: ${route.operationId}", null, null)
        }

    private suspend fun write(route: RouteSpec, key: String, params: JsonObjectBuilder.() -> Unit): TicketWrite =
        when (val answer = api.runAppTool(route, buildJsonObject(params), idempotencyKey = key)) {
            is AppToolAnswer.Done -> TicketWrite.Done(answer.data)
            is AppToolAnswer.Blocked -> TicketWrite.Pending(
                ((answer.blocked as? JsonObject)?.get("approvalRequestId") as? JsonPrimitive)?.contentOrNull,
                answer.blocked,
            )
        }

    companion object {
        /** The inbox page (the server's default; at most 100). */
        const val PAGE: Int = 25

        /** 409 of an approve whose payloadHash is not the request's current one. */
        const val PAYLOAD_CHANGED: String = "payload_changed"

        /** The audiences a ticket can have (the database allows only these two). */
        val AUDIENCES: List<String> = listOf("b2b", "b2c")

        /** Messages per conversation page. */
        const val MESSAGES_PAGE: Int = 50

        /** A new request key: kept from the first press until an answer arrives. */
        @OptIn(ExperimentalUuidApi::class)
        fun newRequestKey(): String = Uuid.random().toString()

        /** Plain text as the simple HTML the mail part carries: escaped, paragraphs and line breaks. */
        fun textToHtml(text: String): String =
            text.trim().split(Regex("\\n{2,}")).filter { it.isNotBlank() }.joinToString("") { para ->
                "<p>" + para.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("\n", "<br>") + "</p>"
            }
    }
}
