// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put

// The tickets app's two custom settings blocks, as the web draws them
// (apps/web/src/modules/tickets/TicketsIdSegments.tsx, TicketsInboxRouting.tsx).

/** The field whose value prefixes ticket ids (`@liaison/shared` TICKET_ID_SEGMENT_FIELDS). */
enum class IdSegmentBy(val wire: String) {
    NONE("none"),
    AUDIENCE("audience"),
    TEAM("team"),
    CATEGORY("category"),
    INBOX("inbox"),
    ;

    companion object {
        fun of(wire: String?): IdSegmentBy = entries.firstOrNull { it.wire == wire } ?: NONE
    }
}

/** A value a code can be set for: the key it is stored under, and its label. */
data class IdSegmentValue(val key: String, val label: String)

/** Why the codes cannot be saved. */
enum class IdSegmentProblem { BAD_CODE, DUPLICATE_CODE }

/** The ID prefix setting being edited (`settings.tickets.idSegment`). */
data class IdSegmentDraft(val by: IdSegmentBy, val codes: Map<String, String>) {
    /** Changing the field clears the codes: another field's keys mean nothing. */
    fun withBy(next: IdSegmentBy): IdSegmentDraft = if (next == by) this else IdSegmentDraft(next, emptyMap())

    /** Sets the code of [key], trimmed and upper-cased; empty removes it. */
    fun withCode(key: String, raw: String): IdSegmentDraft {
        val code = raw.trim().uppercase()
        return copy(codes = if (code.isEmpty()) codes - key else codes + (key to code))
    }

    /** What the server would refuse (web `ticketIdSegmentSchema`), or null. */
    val problem: IdSegmentProblem?
        get() {
            if (codes.values.any { !CODE.matches(it) }) return IdSegmentProblem.BAD_CODE
            if (codes.values.toSet().size != codes.size) return IdSegmentProblem.DUPLICATE_CODE
            return null
        }

    /** `ticket-B2B-123` from the first shown value with a code (web `preview`). */
    fun preview(values: List<IdSegmentValue>): String {
        val code = if (by == IdSegmentBy.NONE) null else values.firstNotNullOfOrNull { codes[it.key] }
        return if (code != null) "ticket-$code-$PREVIEW_NUMBER" else "ticket-$PREVIEW_NUMBER"
    }

    /** `idSegment.set`'s params. */
    fun params(): JsonObject = buildJsonObject {
        put("by", by.wire)
        put("codes", JsonObject(if (by == IdSegmentBy.NONE) emptyMap() else codes.mapValues { JsonPrimitive(it.value) }))
    }

    companion object {
        private val CODE = Regex("^[A-Z0-9]{1,8}$")
        const val PREVIEW_NUMBER: Int = 123

        /** The stored setting out of `idSegment.get`'s answer (`{ idSegment }`); `none` when unset. */
        fun of(data: JsonElement?): IdSegmentDraft {
            val o = (data as? JsonObject)?.get("idSegment") as? JsonObject
            val by = IdSegmentBy.of((o?.get("by") as? JsonPrimitive)?.contentOrNull)
            val codes = (o?.get("codes") as? JsonObject).orEmpty()
                .mapNotNull { (k, v) -> (v as? JsonPrimitive)?.contentOrNull?.let { k to it } }.toMap()
            return IdSegmentDraft(by, if (by == IdSegmentBy.NONE) emptyMap() else codes)
        }

        /** The audiences (fixed values). Teams, categories and inboxes come from their list tools. */
        val AUDIENCE_VALUES: List<IdSegmentValue> = listOf(IdSegmentValue("b2b", "B2B"), IdSegmentValue("b2c", "B2C"))

        /** Values out of `teams.list` (`[{ team }]`). */
        fun teamValues(data: JsonElement?): List<IdSegmentValue> =
            (data as? JsonArray).orEmpty().mapNotNull { e ->
                val t = ((e as? JsonObject)?.get("team") as? JsonPrimitive)?.contentOrNull?.takeIf(String::isNotEmpty)
                t?.let { IdSegmentValue(it, it) }
            }

        /** Values out of `categories.list` or `inboxes.list` (`[{ id, name }]`, archived left out). */
        fun namedValues(data: JsonElement?): List<IdSegmentValue> =
            SettingsValues.rowsOf(data).mapNotNull { r ->
                val id = SettingsValues.rowId(r) ?: return@mapNotNull null
                if ((r["archived_at"] ?: r["archivedAt"]).let { it != null && it !is JsonNull }) return@mapNotNull null
                IdSegmentValue(id, (r["name"] as? JsonPrimitive)?.contentOrNull ?: id)
            }
    }
}

/** Why an inbox needs a reconnect, as the web words it (`reconnectCopy`). */
enum class InboxHealthReason { MISSING_SCOPES, EXPIRED_NO_REFRESH, OTHER }

data class InboxHealth(
    val needsReconnect: Boolean,
    val reason: InboxHealthReason,
    val connection: String,
    val missingScopes: List<String>,
    val statusMessage: String?,
)

/** One inbox with everything its routing form edits (`tickets:inboxes.list`, snake or camel case). */
data class InboxSettings(
    val id: String,
    val name: String,
    val isApi: Boolean,
    val emailAddress: String?,
    val isDefaultForCreate: Boolean,
    val defaultTeam: String?,
    val defaultSensitivity: String?,
    val fromDisplayName: String?,
    val replyToEmail: String?,
    val replyViaInboxId: String?,
    val replyFromEmail: String?,
    val signatureHtml: String?,
    val signatureText: String?,
    val ackEnabled: Boolean,
    val ackBodyText: String?,
    val slaPromisePhrase: String,
    val suppressAttention: Boolean,
    val notifyNewTicket: Boolean,
    val slaExempt: Boolean,
    val closeSilentEnabled: Boolean,
    val closeSilentNudgeDays: Int,
    val closeSilentCloseDays: Int,
    val closeSilentNudgeText: String?,
    val health: InboxHealth?,
) {
    /** `inboxes.update`'s params for this form (web InboxRow `save`): blanks are sent as null. */
    fun updateParams(): JsonObject = buildJsonObject {
        put("id", id)
        put("name", name.trim().ifEmpty { "" })
        putText("defaultTeam", defaultTeam)
        putText("defaultSensitivity", defaultSensitivity)
        putText("fromDisplayName", fromDisplayName)
        put("isDefaultForCreate", isDefaultForCreate)
        putText("replyToEmail", replyToEmail)
        putText("signatureHtml", signatureHtml)
        putText("signatureText", signatureText)
        put("ackEnabled", ackEnabled)
        putText("ackBodyText", ackBodyText)
        put("slaPromisePhrase", slaPromisePhrase.trim().ifEmpty { DEFAULT_SLA_PROMISE })
        put("suppressAttention", suppressAttention)
        put("notifyNewTicket", notifyNewTicket)
        put("slaExempt", slaExempt)
        put("closeSilentEnabled", closeSilentEnabled)
        if (closeSilentEnabled) {
            put("closeSilentNudgeDays", closeSilentNudgeDays.coerceIn(1, MAX_DAYS))
            put("closeSilentCloseDays", closeSilentCloseDays.coerceIn(1, MAX_DAYS))
            putText("closeSilentNudgeText", closeSilentNudgeText)
        }
        if (isApi) {
            putText("replyViaInboxId", replyViaInboxId)
            putText("replyFromEmail", replyFromEmail)
        }
    }

    companion object {
        const val DEFAULT_SLA_PROMISE: String = "within 2 business days"
        const val DEFAULT_NUDGE_DAYS: Int = 7
        const val DEFAULT_CLOSE_DAYS: Int = 5
        const val MAX_DAYS: Int = 90

        /** A typed day count (web `parseCloseSilentDays`): clamped to 1..90, else [fallback]. */
        fun parseDays(raw: String, fallback: Int): Int = raw.trim().toIntOrNull()?.coerceIn(1, MAX_DAYS) ?: fallback

        /** The live inboxes of `inboxes.list` (disconnected ones are archived and left out). */
        fun list(data: JsonElement?): List<InboxSettings> = SettingsValues.rowsOf(data).mapNotNull(::of)

        fun of(r: JsonObject): InboxSettings? {
            fun s(camel: String, snake: String): String? =
                ((r[camel] ?: r[snake]) as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull
            fun b(camel: String, snake: String): Boolean? = ((r[camel] ?: r[snake]) as? JsonPrimitive)?.booleanOrNull
            fun days(camel: String, snake: String, fallback: Int): Int =
                ((r[camel] ?: r[snake]) as? JsonPrimitive)?.intOrNull?.takeIf { it >= 1 } ?: fallback
            val id = SettingsValues.rowId(r) ?: return null
            if (s("archivedAt", "archived_at") != null) return null
            val health = (r["connectionHealth"] ?: r["connection_health"]) as? JsonObject
            return InboxSettings(
                id = id,
                name = (r["name"] as? JsonPrimitive)?.contentOrNull ?: id,
                isApi = s("kind", "kind") == "api",
                emailAddress = s("emailAddress", "email_address"),
                isDefaultForCreate = b("isDefaultForCreate", "is_default_for_create") == true,
                defaultTeam = s("defaultTeam", "default_team"),
                defaultSensitivity = s("defaultSensitivity", "default_sensitivity"),
                fromDisplayName = s("fromDisplayName", "from_display_name"),
                replyToEmail = s("replyToEmail", "reply_to_email"),
                replyViaInboxId = s("replyViaInboxId", "reply_via_inbox_id"),
                replyFromEmail = s("replyFromEmail", "reply_from_email"),
                signatureHtml = s("signatureHtml", "signature_html"),
                signatureText = s("signatureText", "signature_text"),
                ackEnabled = b("ackEnabled", "ack_enabled") != false,
                ackBodyText = s("ackBodyText", "ack_body_text"),
                slaPromisePhrase = s("slaPromisePhrase", "sla_promise_phrase") ?: DEFAULT_SLA_PROMISE,
                suppressAttention = b("suppressAttention", "suppress_attention") == true,
                notifyNewTicket = b("notifyNewTicket", "notify_new_ticket") == true,
                slaExempt = b("slaExempt", "sla_exempt") == true,
                closeSilentEnabled = b("closeSilentEnabled", "close_silent_enabled") == true,
                closeSilentNudgeDays = days("closeSilentNudgeDays", "close_silent_nudge_days", DEFAULT_NUDGE_DAYS),
                closeSilentCloseDays = days("closeSilentCloseDays", "close_silent_close_days", DEFAULT_CLOSE_DAYS),
                closeSilentNudgeText = s("closeSilentNudgeText", "close_silent_nudge_text"),
                health = health?.let { h ->
                    fun hs(k: String) = (h[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull
                    InboxHealth(
                        needsReconnect = hs("status") == "needs_reconnect",
                        reason = when (hs("reason")) {
                            "missing_scopes" -> InboxHealthReason.MISSING_SCOPES
                            "expired_no_refresh" -> InboxHealthReason.EXPIRED_NO_REFRESH
                            else -> InboxHealthReason.OTHER
                        },
                        connection = hs("connection") ?: "gmail",
                        missingScopes = (h["missingScopes"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull },
                        statusMessage = hs("statusMessage"),
                    )
                },
            )
        }

        /** `inboxes.create`'s params for a new API inbox (a receiving bucket with no mailbox). */
        fun apiInboxParams(
            name: String,
            replyViaInboxId: String?,
            replyFromEmail: String?,
            defaultTeam: String?,
            restricted: Boolean,
        ): JsonObject = buildJsonObject {
            put("kind", "api")
            put("name", name.trim())
            putText("replyViaInboxId", replyViaInboxId)
            putText("replyFromEmail", replyFromEmail)
            putText("defaultTeam", defaultTeam)
            put("defaultSensitivity", if (restricted) JsonPrimitive("restricted") else JsonNull)
        }

        /** The inbox's public ingest address (web `ingestUrl`): webhooks live at the server root, not under /api. */
        fun ingestUrl(serverOrigin: String, orgId: String, inboxId: String): String =
            "${serverOrigin.trimEnd('/')}/webhooks/$orgId/inboxes/$inboxId/tickets/create"

        private fun JsonObjectBuilder.putText(key: String, value: String?) {
            val v = value?.trim()
            put(key, if (v.isNullOrEmpty()) JsonNull else JsonPrimitive(v))
        }
    }
}
