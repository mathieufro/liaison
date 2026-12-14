// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import sh.liaison.core.api.Timestamps
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import java.time.Instant
import java.time.ZoneId
import sh.liaison.core.tickets.Ticket
import sh.liaison.core.tickets.TicketMessage
import sh.liaison.core.tickets.TicketView
import sh.liaison.mobile.R
import sh.liaison.mobile.threads.agentDisplayName

/** The tickets screens' test tags (the iOS app uses the same ids). */
object TicketTags {
    const val INBOX = "tickets.inbox"
    const val NAVIGATOR = "tickets.navigator"
    const val SEARCH = "tickets.search"
    const val SEARCH_HINT = "tickets.search.hint"
    const val SEARCH_UNAVAILABLE = "tickets.search.unavailable"
    const val EMPTY = "tickets.empty"
    const val FAILED = "tickets.failed"
    const val LOAD_MORE = "tickets.loadMore"
    const val SELECT = "tickets.select"
    const val NEW = "tickets.new"
    const val BULK_BAR = "tickets.bulk"
    const val NOTICE = "tickets.notice"
    fun chip(view: TicketView) = "tickets.chip.${view.key}"
    fun row(id: String) = "tickets.row.$id"
    fun swipeAssign(id: String) = "tickets.row.$id.assign"
    fun swipeClose(id: String) = "tickets.row.$id.close"
    fun inbox(id: String?) = "tickets.navigator.${id ?: "all"}"
    fun bulk(action: String) = "tickets.bulk.$action"

    const val TICKET = "ticket.screen"
    const val TICKET_GONE = "ticket.gone"
    const val TICKET_FAILED = "ticket.failed"
    const val STREAM = "ticket.stream"
    const val STREAM_FAILED = "ticket.stream.failed"
    const val OLDER = "ticket.stream.older"
    const val META = "ticket.meta"
    const val REQUESTER = "ticket.meta.requester"
    const val ASSIGNEE = "ticket.meta.assignee"
    const val THREAD_MAP = "ticket.threadMap"
    fun threadMapRow(id: String) = "ticket.threadMap.row.$id"
    const val SUMMARY = "ticket.summary"
    const val SUMMARY_RUN = "ticket.summary.run"
    const val READ_BY = "ticket.readBy"
    const val ACTION_NOTE = "ticket.action.note"
    const val ACTION_REPLY = "ticket.action.reply"
    const val ACTION_MORE = "ticket.action.more"
    const val ACTION_BAR = "ticket.action.bar"
    const val COMPOSER = "ticket.composer"
    const val COMPOSER_TEXT = "ticket.composer.text"
    const val COMPOSER_SEND = "ticket.composer.send"
    const val COMPOSER_CC = "ticket.composer.cc"
    const val COMPOSER_TEMPLATES = "ticket.composer.templates"
    const val COMPOSER_ATTACH = "ticket.composer.attach"
    const val COMPOSER_ERROR = "ticket.composer.error"
    const val AWAITING_SECOND = "ticket.composer.awaitingSecond"
    const val MORE_SHEET = "ticket.more"
    const val TICKET_NOTICE = "ticket.notice"
    const val DRAFT = "ticket.draft"
    fun message(id: String) = "ticket.message.$id"
    fun attachment(id: String) = "ticket.attachment.$id"
    fun more(action: String) = "ticket.more.$action"
    fun pick(id: String) = "ticket.pick.$id"
    fun noteEdit(id: String) = "ticket.message.$id.edit"
    fun noteDelete(id: String) = "ticket.message.$id.delete"
}

@Composable
fun viewLabel(view: TicketView): String = stringResource(
    when (view) {
        TicketView.NEEDS_ATTENTION -> R.string.kernel_ticketViewNeedsAttention
        TicketView.AWAITING_CUSTOMER -> R.string.kernel_ticketViewAwaitingCustomer
        TicketView.FOLLOW_UPS -> R.string.kernel_ticketViewFollowUps
        TicketView.CLOSED -> R.string.kernel_ticketViewClosed
        TicketView.ALL_OPEN -> R.string.kernel_ticketViewAllOpen
    },
)

@Composable
fun statusLabel(status: String): String = when (status) {
    Ticket.STATUS_OPEN -> stringResource(R.string.tickets_status_open)
    Ticket.STATUS_AWAITING_CUSTOMER -> stringResource(R.string.tickets_status_awaiting_customer)
    Ticket.STATUS_AWAITING_FOLLOWUP -> stringResource(R.string.tickets_status_awaiting_followup)
    Ticket.STATUS_CLOSED -> stringResource(R.string.tickets_status_closed)
    else -> status
}

@Composable
fun priorityLabel(priority: String): String = when (priority) {
    "low" -> stringResource(R.string.tickets_low)
    "normal" -> stringResource(R.string.tickets_normal)
    "high" -> stringResource(R.string.tickets_high)
    "urgent" -> stringResource(R.string.tickets_urgent)
    else -> priority
}

@Composable
fun closeReasonLabel(reason: String): String = when (reason) {
    "resolved" -> stringResource(R.string.tickets_resolved)
    "duplicate" -> stringResource(R.string.tickets_duplicate)
    "spam" -> stringResource(R.string.tickets_spam)
    "no_response" -> stringResource(R.string.tickets_noResponse)
    else -> reason
}

@Composable
fun audienceLabel(audience: String): String = when (audience) {
    "b2b" -> stringResource(R.string.tickets_b2bPartner)
    "b2c" -> stringResource(R.string.tickets_b2cCustomer)
    else -> audience
}

/**
 * Who wrote a message, as the reader says it: the customer's name or address for inbound
 * mail; for ours, a routine's label, else the author (a personal agent read as "{User}'s
 * agent" in the reader's language), else the mail identity.
 */
@Composable
fun messageAuthor(m: TicketMessage): String {
    if (m.isInbound) return m.fromName?.takeIf { it.isNotBlank() } ?: m.fromEmail?.takeIf { it.isNotBlank() } ?: stringResource(R.string.tickets_unknownSender)
    m.authorLabel?.takeIf { it.isNotBlank() }?.let { label ->
        val routine = ROUTINE.matchEntire(label)?.groupValues?.get(1)
        return if (routine != null) stringResource(R.string.native_tickets_routine, routine) else label
    }
    m.authorName?.takeIf { it.isNotBlank() }?.let { return agentDisplayName(it) }
    return m.fromName?.takeIf { it.isNotBlank() } ?: m.fromEmail?.takeIf { it.isNotBlank() }
        ?: stringResource(if (m.isNote) R.string.tickets_internalNote else R.string.tickets_support)
}

/** The message's kind line ("From customer", "Sent to customer", "Sending", "Internal note"). */
@Composable
fun messageKind(m: TicketMessage): String = stringResource(
    when (m.kind) {
        TicketMessage.KIND_INBOUND -> R.string.native_tickets_kindFromCustomer
        TicketMessage.KIND_PENDING -> R.string.native_tickets_kindSending
        TicketMessage.KIND_NOTE -> R.string.tickets_internalNote
        else -> R.string.native_tickets_kindSentToCustomer
    },
)

private val ROUTINE = Regex("^Routine: (.+)$")

/** The SLA pill of a ticket: breached, at risk (deadline within [RISK_MS]), or none. */
enum class SlaPill { BREACHED, RISK }

fun slaPill(t: Ticket, now: Long): SlaPill? {
    if (t.isClosed || t.firstResponseAt != null || t.slaPausedAt != null) return null
    if (t.slaBreachedAt != null) return SlaPill.BREACHED
    val deadline = Timestamps.epochMs(t.slaDeadline) ?: return null
    return if (deadline - now <= RISK_MS) SlaPill.RISK else null
}

const val RISK_MS: Long = 2 * 3600 * 1000

/**
 * When a ticket message was sent: the time alone today ("9:41 PM"), the day and time before
 * ("30 Nov, 11:45 PM"), with the year when it is not this year; the locale's hour cycle.
 */
fun messageStamp(iso: String?, now: Instant, zone: ZoneId, locale: java.util.Locale = java.util.Locale.getDefault()): String {
    val at = Timestamps.epochMs(iso)?.let(Instant::ofEpochMilli) ?: return ""
    val d = at.atZone(zone)
    val today = now.atZone(zone).toLocalDate()
    val skeleton = when {
        d.toLocalDate() == today -> "jm"
        d.year == today.year -> "dMMMjm"
        else -> "dMMMyjm"
    }
    return java.time.format.DateTimeFormatter.ofPattern(android.text.format.DateFormat.getBestDateTimePattern(locale, skeleton), locale).format(d)
}

/** A short relative time for a row ("09:41", "Mon", "28 Nov"). */
fun shortTime(iso: String?, now: Instant, zone: ZoneId): String {
    val at = Timestamps.epochMs(iso)?.let(Instant::ofEpochMilli) ?: return ""
    val d = at.atZone(zone)
    val today = now.atZone(zone).toLocalDate()
    val loc = java.util.Locale.getDefault()
    return when {
        d.toLocalDate() == today -> java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT).withLocale(loc).format(d)
        d.toLocalDate().isAfter(today.minusDays(6)) -> d.dayOfWeek.getDisplayName(java.time.format.TextStyle.SHORT, loc)
        else -> java.time.format.DateTimeFormatter.ofPattern("d MMM", loc).format(d)
    }
}
