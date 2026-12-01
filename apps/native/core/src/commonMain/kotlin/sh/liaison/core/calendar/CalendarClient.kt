// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.AppToolAnswer
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.auth.TokenScopes
import sh.liaison.core.contract.RouteSpec
import sh.liaison.core.contract.Routes
import sh.liaison.core.realtime.RealtimeEvent

/**
 * What a calendar write did: it ran, or it waits for an approval ([approvalRequestId]) and
 * nothing happened yet (never shown as saved).
 */
sealed interface CalendarWrite {
    data class Done(val data: JsonElement) : CalendarWrite

    data class Pending(val approvalRequestId: String?) : CalendarWrite
}

/** What a person may do on the calendar, read from their token (to SHOW only that; the server decides). */
data class CalendarPermissions(val read: Boolean = false, val write: Boolean = false, val manageOrgAccounts: Boolean = false) {
    companion object {
        fun of(granted: List<String>): CalendarPermissions {
            fun has(s: String) = TokenScopes.granted(s, granted)
            return CalendarPermissions(
                read = has("calendar:events:read"),
                write = has("calendar:events:write"),
                manageOrgAccounts = has("calendar:accounts:admin"),
            )
        }
    }
}

/** A person to invite: a member of the workspace. */
data class AttendeeSuggestion(val email: String, val name: String)

/** The fields an event save sends (null: unchanged on an update). */
data class EventInput(
    val title: String? = null,
    val description: String? = null,
    val location: String? = null,
    val times: EventTimes? = null,
    val attendees: List<String>? = null,
    val recurrence: List<String>? = null,
    /** `google_meet`, `liaison_call` (new events), `none`. */
    val conference: String? = null,
    /** Google emails the guests. */
    val notifyGuests: Boolean = false,
)

/**
 * The calendar app as the native apps call it: one typed call per tool route
 * (`/api/app-tools/calendar/<tool>`), the same tools, scopes and approvals as the web.
 * Every write takes the request key the screen's model keeps for that action
 * ([sh.liaison.core.api.RequestKeys]): a save repeated after a lost answer answers the
 * first run instead of creating the event twice.
 */
class CalendarClient(private val api: LiaisonApi) {

    suspend fun permissions(): CalendarPermissions = CalendarPermissions.of(TokenScopes.of(api.auth.currentAccessToken()))

    // ---- reads ---------------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun calendars(): List<CalendarInfo> = read(Routes.appToolCalendarListCalendars, JsonObject(emptyMap()), ListSerializer(CalendarInfo.serializer()))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun accounts(): List<CalendarAccount> = read(Routes.appToolCalendarListAccounts, JsonObject(emptyMap()), ListSerializer(CalendarAccount.serializer()))

    /** The rows overlapping [fromMs, toMs): plain events, series and their exceptions (expand with [CalendarViews.expand]). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun events(fromMs: Long, toMs: Long, calendarId: String? = null): List<CalendarEvent> =
        read(
            Routes.appToolCalendarListEvents,
            buildJsonObject {
                put("timeMin", TimeZones.isoUtc(fromMs))
                put("timeMax", TimeZones.isoUtc(toMs))
                calendarId?.let { put("calendarId", it) }
            },
            ListSerializer(CalendarEvent.serializer()),
        )

    /** One event by id (the local id, or a series' Google id); null when the person cannot see it. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun event(eventId: String): CalendarEvent? =
        read(Routes.appToolCalendarGetEvent, buildJsonObject { put("eventId", eventId) }, CalendarEvent.serializer().nullable)

    /** Free times of [durationMinutes] for the user and [attendees] in [fromMs, toMs), in [zone]'s working hours. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun freeSlots(durationMinutes: Int, attendees: List<String>, fromMs: Long, toMs: Long, zone: String, maxResults: Int = 8, maxPerDay: Int = 3): FreeSlotsResult =
        read(
            Routes.appToolCalendarFindFreeSlots,
            buildJsonObject {
                put("durationMinutes", durationMinutes)
                put("attendees", JsonArray(attendees.map { JsonPrimitive(it) }))
                put("timeMin", TimeZones.isoUtc(fromMs))
                put("timeMax", TimeZones.isoUtc(toMs))
                put("timeZone", zone)
                put("maxResults", maxResults)
                put("maxPerDay", maxPerDay)
            },
            FreeSlotsResult.serializer(),
        )

    /** Workspace members matching [query] (attendee suggestions; contacts join when their route is in the contract). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun suggestAttendees(query: String, limit: Int = 8): List<AttendeeSuggestion> =
        api.listMembers(q = query.trim(), limit = limit).data
            .filter { it.email.isNotBlank() }
            .map { AttendeeSuggestion(it.email, it.name) }

    // ---- writes --------------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun create(calendarId: String, input: EventInput, key: String): CalendarWrite =
        write(Routes.appToolCalendarCreateEvent, key) {
            put("calendarId", calendarId)
            fields(input)
        }

    /** Updates [target] (the event, or a series with its scope and occurrence). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun update(target: ScopeTarget, input: EventInput, key: String): CalendarWrite =
        write(Routes.appToolCalendarUpdateEvent, key) {
            target(target)
            fields(input)
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun update(eventId: String, input: EventInput, key: String): CalendarWrite =
        write(Routes.appToolCalendarUpdateEvent, key) {
            put("eventId", eventId)
            fields(input)
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun delete(target: ScopeTarget?, eventId: String, notifyGuests: Boolean, key: String): CalendarWrite =
        write(Routes.appToolCalendarDeleteEvent, key) {
            if (target != null) target(target) else put("eventId", eventId)
            if (notifyGuests) put("sendUpdates", "all")
        }

    /** The account's own answer; on a series [target] says which occurrences (occurrence or series). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun respond(target: ScopeTarget?, eventId: String, response: RsvpResponse, key: String): CalendarWrite =
        write(Routes.appToolCalendarRespondToInvitation, key) {
            if (target != null) target(target) else put("eventId", eventId)
            put("response", response.wire)
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setSelected(calendarId: String, selected: Boolean, key: String): CalendarWrite =
        write(Routes.appToolCalendarSetSelected, key) {
            put("calendarId", calendarId)
            put("selected", selected)
        }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun retryImport(accountId: String, key: String): CalendarWrite =
        write(Routes.appToolCalendarRetryImport, key) { put("accountId", accountId) }

    // ---- plumbing ------------------------------------------------------------------------

    private fun JsonObjectBuilder.target(t: ScopeTarget) {
        put("eventId", t.eventId)
        put("scope", t.scope.wire)
        t.occurrenceStart?.let { put("occurrenceStart", it) }
    }

    private fun JsonObjectBuilder.fields(input: EventInput) {
        input.title?.let { put("title", it) }
        input.description?.let { put("description", it) }
        input.location?.let { put("location", it) }
        input.times?.let {
            put("start", it.start)
            put("end", it.end)
            put("allDay", it.allDay)
        }
        input.attendees?.let { list -> put("attendees", JsonArray(list.map { JsonPrimitive(it) })) }
        input.recurrence?.let { list -> put("recurrence", JsonArray(list.map { JsonPrimitive(it) })) }
        input.conference?.let { put("conference", it) }
        if (input.notifyGuests) put("sendUpdates", "all")
    }

    private suspend fun <T> read(route: RouteSpec, params: JsonObject, serializer: KSerializer<T>): T =
        when (val answer = api.runAppTool(route, params)) {
            is AppToolAnswer.Done -> try {
                CalendarJson.decodeFromJsonElement(serializer, answer.data)
            } catch (e: kotlinx.serialization.SerializationException) {
                throw ApiError.Decode("${route.operationId}: ${e.message}", null, e)
            } catch (e: IllegalArgumentException) {
                throw ApiError.Decode("${route.operationId}: ${e.message}", null, e)
            }
            is AppToolAnswer.Blocked -> throw ApiError.Decode("a read parked for approval: ${route.operationId}", null, null)
        }

    private suspend fun write(route: RouteSpec, key: String, params: JsonObjectBuilder.() -> Unit): CalendarWrite =
        when (val answer = api.runAppTool(route, buildJsonObject(params), idempotencyKey = key)) {
            is AppToolAnswer.Done -> CalendarWrite.Done(answer.data)
            is AppToolAnswer.Blocked -> CalendarWrite.Pending(((answer.blocked as? JsonObject)?.get("approvalRequestId") as? JsonPrimitive)?.contentOrNull)
        }

    companion object {
        /** The `refusedByGoogle` / push error code the API answers when Google refused a change. */
        fun googleMessage(error: ApiError): String? = (error as? ApiError.Http)?.message?.takeIf { it.isNotBlank() }
    }
}

/**
 * What a realtime frame means for the calendar screens (the calendar app's emits: event,
 * calendar, account). A burst refetches the open window once; a calendar or account
 * change (or a resync) also reloads the calendars and accounts.
 */
sealed interface CalendarChange {
    data class EventChanged(val eventId: String?) : CalendarChange

    /** Calendars or accounts changed (selection, import, connection). */
    data class Lists(val entity: String) : CalendarChange

    /** The socket resumed without the events it missed: everything refetches. */
    data object Resync : CalendarChange

    companion object {
        const val APP: String = "calendar"

        fun of(event: RealtimeEvent): CalendarChange? {
            if (event is RealtimeEvent.ResyncRequired) return Resync
            if (event !is RealtimeEvent.Event) return null
            val p = event.payload
            if (p.app != APP) return null
            return when (p.entity) {
                "event" -> EventChanged(p.entityId ?: ((p.data as? JsonObject)?.get("eventId") as? JsonPrimitive)?.contentOrNull)
                "calendar", "account" -> Lists(p.entity)
                else -> null
            }
        }
    }
}
