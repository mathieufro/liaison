// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calls

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull

/**
 * The call card's metadata (api calls service `cardMetadata`, `metadata.type === "call"`),
 * read defensively like the web's `callCardMeta`: an older card lacks fields. It never
 * carries summary or transcript text (D16): once the call is over they are two Knowledge
 * documents shared with the call members, named here by id (D64).
 */
data class CallCardMeta(
    val callId: String,
    /** The call's status on the wire (`ringing`, `active`, `ended`, `missed`, `declined`, `failed`, `scheduled`). */
    val status: String,
    val startedBy: String?,
    val startedAt: String?,
    val endedAt: String?,
    val durationSec: Long?,
    /** Everyone who joined: the call members. */
    val participantIds: List<String>,
    /** Who is in the call now (null on a card written before the field existed). */
    val inCallIds: List<String>?,
    val transcriptionOffAt: String?,
    val hasSummary: Boolean,
    /** pending | available | off (null on an older card). */
    val transcript: String?,
    /** The transcript's Knowledge document (null until it exists, or on an older card). */
    val transcriptDocumentId: String? = null,
    /** The summary's Knowledge document (null until it exists, or on an older card). */
    val summaryDocumentId: String? = null,
) {
    /** Ringing or in progress. */
    val live: Boolean get() = status == "ringing" || status == "active"
}

/** The status line's kind; each app maps it to its `calls.ui.card*` string. */
enum class CallCardLine { RINGING, IN_PROGRESS, DURATION, TITLE, MISSED, DECLINED, FAILED }

/**
 * What a card shows to one viewer (web CallCard.tsx), decided once for both apps: the
 * status line, the people (who is in the call while it is live, else who joined), and the
 * document links. Transcript and Summary are for call members only and only once the call is
 * over; a thread member who was not in the call sees "Summary visible to the people in the
 * call" when there is something to see. The server is the authority on the documents' sharing.
 */
data class CallCardView(
    val line: CallCardLine,
    /** "4:07" for [CallCardLine.DURATION], else null. */
    val duration: String?,
    /** The missed-call icon (missed or declined), never an alarm colour. */
    val missedIcon: Boolean,
    val peopleIds: List<String>,
    val transcriptionOffAt: String?,
    val membersOnly: Boolean,
    val transcriptDocumentId: String?,
    val summaryDocumentId: String?,
)

object CallCards {
    private val json = Json { ignoreUnknownKeys = true }

    private fun JsonElement?.str(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

    private fun JsonElement?.strings(): List<String>? =
        (this as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }

    private val STATUSES = setOf("scheduled", "ringing", "active", "ended", "missed", "declined", "failed")

    /** The card a message carries, or null when it is not a call card. */
    fun card(metadata: Map<String, JsonElement>?): CallCardMeta? {
        val m = metadata ?: return null
        if (m["type"].str() != "call") return null
        val callId = m["callId"].str() ?: return null
        val status = m["status"].str()?.takeIf { it in STATUSES } ?: "ended"
        return CallCardMeta(
            callId = callId,
            status = status,
            startedBy = m["startedBy"].str(),
            startedAt = m["startedAt"].str(),
            endedAt = m["endedAt"].str(),
            durationSec = (m["durationSec"] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull,
            participantIds = m["participantIds"].strings().orEmpty(),
            inCallIds = m["inCallIds"].strings(),
            transcriptionOffAt = m["transcriptionOffAt"].str(),
            hasSummary = (m["hasSummary"] as? JsonPrimitive)?.contentOrNull == "true",
            transcript = m["transcript"].str(),
            transcriptDocumentId = m["transcriptDocumentId"].str()?.ifEmpty { null },
            summaryDocumentId = m["summaryDocumentId"].str()?.ifEmpty { null },
        )
    }

    /** The card in a message's metadata JSON (the iOS app's message model keeps it as text). */
    fun cardOfJson(metadataJson: String?): CallCardMeta? {
        if (metadataJson.isNullOrBlank()) return null
        val obj = runCatching { json.parseToJsonElement(metadataJson) }.getOrNull() as? JsonObject ?: return null
        return card(obj)
    }

    /** "4:07", "1:02:03". */
    fun duration(totalSeconds: Long): String {
        val s = totalSeconds.coerceAtLeast(0)
        val h = s / 3600
        val m = (s % 3600) / 60
        val sec = (s % 60).toString().padStart(2, '0')
        return if (h > 0) "$h:${m.toString().padStart(2, '0')}:$sec" else "$m:$sec"
    }

    /** What [meta] shows to the signed-in user [me]. */
    fun view(meta: CallCardMeta, me: String): CallCardView {
        val live = meta.live
        val member = me in meta.participantIds
        val line = when (meta.status) {
            "ringing" -> CallCardLine.RINGING
            "active" -> CallCardLine.IN_PROGRESS
            "missed" -> CallCardLine.MISSED
            "declined" -> CallCardLine.DECLINED
            "failed" -> CallCardLine.FAILED
            else -> if (meta.durationSec != null) CallCardLine.DURATION else CallCardLine.TITLE
        }
        val docsExist = !live && (meta.hasSummary || meta.transcript == "available")
        return CallCardView(
            line = line,
            duration = if (line == CallCardLine.DURATION) meta.durationSec?.let(::duration) else null,
            missedIcon = meta.status == "missed" || meta.status == "declined",
            peopleIds = (if (live && meta.inCallIds != null) meta.inCallIds else meta.participantIds).take(6),
            transcriptionOffAt = meta.transcriptionOffAt,
            membersOnly = docsExist && !member,
            transcriptDocumentId = if (member && !live) meta.transcriptDocumentId else null,
            summaryDocumentId = if (member && !live) meta.summaryDocumentId else null,
        )
    }
}
