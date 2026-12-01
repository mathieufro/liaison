// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.tickets

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.realtime.RealtimeEvent

/**
 * What a realtime frame means for the tickets screens (the tickets app's emits:
 * ticket, message, note, sla, category, team, inbox). The screens patch what they show
 * from it: a ticket row in place, a conversation reloaded, the inbox's chips recounted.
 */
sealed interface TicketChange {
    /** A ticket changed (created, updated, merged, reopened, converted, summary): [patch] holds its new fields when the event carried them. */
    data class TicketChanged(val ticketId: String, val action: String, val patch: JsonObject?) : TicketChange

    /** A message or note of [ticketId] was added, edited or removed. */
    data class Conversation(val ticketId: String, val messageId: String?, val action: String) : TicketChange

    /** An SLA breach on [ticketId]. */
    data class Sla(val ticketId: String) : TicketChange

    /** Categories, teams or inboxes changed: the pickers and the navigator reload. */
    data class Lists(val entity: String) : TicketChange

    /** The socket resumed without the events it missed: every screen refetches. */
    data object Resync : TicketChange

    companion object {
        const val APP: String = "tickets"

        /** The tickets meaning of [event], or null when it is not the tickets app's. */
        fun of(event: RealtimeEvent): TicketChange? {
            if (event is RealtimeEvent.ResyncRequired) return Resync
            if (event !is RealtimeEvent.Event) return null
            val p = event.payload
            if (p.app != APP) return null
            val data = p.data as? JsonObject
            fun str(key: String) = (data?.get(key) as? JsonPrimitive)?.contentOrNull
            return when (p.entity) {
                "ticket" -> (p.entityId ?: str("id") ?: str("ticketId"))?.let { TicketChanged(it, p.action, data) }
                "message", "note" -> (str("ticketId") ?: str("ticket_id"))?.let { Conversation(it, p.entityId ?: str("id"), p.action) }
                "sla" -> (p.entityId ?: str("ticketId"))?.let { Sla(it) }
                "category", "team", "inbox" -> Lists(p.entity)
                else -> null
            }
        }
    }
}
