// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

// The calendar app's tool answers (`/api/app-tools/calendar/*`) as the native apps read
// them: the shapes the web reads (apps/web/src/modules/calendar/calendar-api.ts). Every
// field the server may leave out has a default and unknown fields are ignored
// ([CalendarJson]), so a newer server never breaks an older app.

/** Reads the calendar app's answers: unknown fields ignored, absent ones defaulted. */
val CalendarJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
}

/** Google's `{ date }` (all-day) / `{ dateTime, timeZone }` (timed) event point. */
@Serializable
data class CalendarPoint(
    /** `YYYY-MM-DD`: an all-day point (a calendar date, no zone). */
    val date: String? = null,
    /** An ISO instant: a timed point. */
    val dateTime: String? = null,
    /** The IANA zone of a timed point (Google sets it on recurring series). */
    val timeZone: String? = null,
) {
    val isDate: Boolean get() = dateTime == null && date != null

    /** The point as an instant: `dateTime` as given, an all-day `date` at UTC midnight (as the web). */
    val epochMs: Long?
        get() = dateTime?.let { TimeZones.parseInstant(it) } ?: CivilDate.parse(date)?.let { it.epochDay * DAY_MS }

    companion object {
        fun ofDate(date: CivilDate): CalendarPoint = CalendarPoint(date = date.iso)

        fun ofInstant(epochMs: Long, timeZone: String? = null): CalendarPoint = CalendarPoint(dateTime = TimeZones.isoUtc(epochMs), timeZone = timeZone)
    }
}

/** One guest of an event. */
@Serializable
data class CalendarAttendee(
    val email: String,
    val displayName: String? = null,
    /** Google's `needsAction`, `accepted`, `declined`, `tentative`. */
    val responseStatus: String? = null,
    val organizer: Boolean = false,
    /** The signed-in account's own entry. */
    val self: Boolean = false,
    val optional: Boolean = false,
) {
    /** [self] under a name Swift can read (`x.self` is Swift's own expression). */
    val isSelf: Boolean get() = self

    companion object {
        const val ACCEPTED: String = "accepted"
        const val DECLINED: String = "declined"
        const val TENTATIVE: String = "tentative"
        const val NEEDS_ACTION: String = "needsAction"
    }
}

/** An event row of `list_events` / `get_event`: a plain event, a recurring series (master) or one of its exceptions. */
@Serializable
data class CalendarEvent(
    val eventId: String,
    /** Google's id; on a series it is what its exception rows carry in [recurringEventId]. */
    val googleEventId: String? = null,
    val calendarId: String = "",
    val title: String? = null,
    val description: String? = null,
    val location: String? = null,
    val start: CalendarPoint? = null,
    val end: CalendarPoint? = null,
    val allDay: Boolean = false,
    /** RRULE / EXDATE lines of a series. */
    val recurrence: List<String>? = null,
    /** On an exception row: the Google id of its series. */
    val recurringEventId: String? = null,
    /** On an exception row: the occurrence it replaces. */
    val originalStartTime: CalendarPoint? = null,
    /** `confirmed`, `tentative`, `cancelled`. */
    val status: String = "confirmed",
    val hangoutLink: String? = null,
    val attendees: List<CalendarAttendee> = emptyList(),
    /** False when Google would not apply a guest-list change from this account. */
    val attendeesEditable: Boolean = true,
    /** Google's message when it refused this event's last change from Liaison. */
    val pushError: String? = null,
    /** Why a delete Google refused brought this event back. */
    val pushNotice: String? = null,
    /** Google's per-event colour id ("1".."11"); null: the calendar's colour. */
    val colorId: String? = null,
) {
    /** A recurring series (not one of its exceptions). */
    val isRecurringMaster: Boolean get() = recurringEventId == null && !recurrence.isNullOrEmpty()

    /** Part of a recurring meeting: its series or one of its edited occurrences. */
    val isRecurring: Boolean get() = isRecurringMaster || recurringEventId != null

    val isCancelled: Boolean get() = status == "cancelled"

    /** The account's own guest entry when someone else invited it (it answers Going?). */
    val ownInvite: CalendarAttendee? get() = attendees.firstOrNull { it.self }?.takeIf { !it.organizer }

    /** The account declined: drawn struck through and faded. */
    val declined: Boolean get() = attendees.any { it.self && it.responseStatus == CalendarAttendee.DECLINED }

    /**
     * Whether this account may change the guest list: only the organizer, and only when
     * Google applies such a change from it.
     */
    val guestsEditable: Boolean
        get() = attendeesEditable && (attendees.isEmpty() || attendees.none { it.self } || attendees.any { it.self && it.organizer })
}

/** A calendar of a connected account (`list_calendars`). */
@Serializable
data class CalendarInfo(
    val id: String,
    val name: String = "",
    /** `#rrggbb`, null for the default colour. */
    val color: String? = null,
    /** Google's `owner`, `writer`, `reader`, `freeBusyReader`; null for a local calendar. */
    val accessRole: String? = null,
    /** Synced and shown. */
    val selected: Boolean = true,
) {
    /** The signed-in user may write to it: Google's owner or writer, or a local calendar. */
    val writable: Boolean get() = accessRole == null || accessRole == "owner" || accessRole == "writer"
}

/** A connected calendar account (`list_accounts`): personal (`user`) or org-wide (`org`). */
@Serializable
data class CalendarAccount(
    /** The calendar app's account id (retry_import). */
    val id: String,
    /** The kernel connection id. */
    val connectedAccountId: String = "",
    /** The account's address (shown). */
    val identifier: String = "",
    val displayName: String? = null,
    val ownerType: String = "user",
    /** `active`, `syncing`, `pre-sync`, `reauth-required`, `error`, `cancelled`. */
    val status: String = "active",
    val lastSyncError: String? = null,
    val createdAt: String? = null,
) {
    val isOrg: Boolean get() = ownerType == "org"

    val importing: Boolean get() = status == "syncing" || status == "pre-sync"

    val failed: Boolean get() = status == "error"

    val needsReconnect: Boolean get() = status == "reauth-required"
}

/** One guest's availability as `find_free_slots` reports it. */
@Serializable
data class FreeSlotsAttendee(
    val email: String,
    /** `checked`, `unknown`, `needs_consent`, `no_account`. */
    val status: String = "checked",
    val reason: String? = null,
)

@Serializable
data class FreeSlot(val start: String, val end: String) {
    val startMs: Long? get() = TimeZones.parseInstant(start)
    val endMs: Long? get() = TimeZones.parseInstant(end)
}

@Serializable
data class FreeSlotsConsent(val needed: Boolean = false, val scope: String = "", val message: String = "")

@Serializable
data class FreeSlotsResult(
    val timeZone: String = "",
    val durationMinutes: Long = 30,
    val slots: List<FreeSlot> = emptyList(),
    val attendees: List<FreeSlotsAttendee> = emptyList(),
    val consent: FreeSlotsConsent? = null,
) {
    /** Guests whose busy times Google does not show. */
    val unknownEmails: List<String> get() = attendees.filter { it.status == "unknown" }.map { it.email }

    /** Only the user's own calendar could be read (the guests need the user's own connection). */
    val noAccount: Boolean get() = attendees.any { it.status == "no_account" }
}

/** Which occurrences of a recurring meeting a change applies to. */
enum class SeriesScope(val wire: String) {
    OCCURRENCE("occurrence"),
    FOLLOWING("following"),
    SERIES("series"),
}

/** An invitation answer. */
enum class RsvpResponse(val wire: String) {
    ACCEPTED("accepted"),
    TENTATIVE("tentative"),
    DECLINED("declined"),
}
