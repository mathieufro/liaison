// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

// The event editor's logic, shared by both apps (web event-form.ts and series-edit.ts):
// the form's values read from an event or from defaults, its validation, the payload a
// save sends, and what a change to a recurring meeting sends for the scope chosen.
//
// A timed event is edited as wall-clock times in the device's zone and sent as instants;
// an all-day event is calendar DATES end to end: the form shows the inclusive last day,
// Google stores the exclusive day after it.

/** How an event belongs to a recurring meeting, from the screen that opened it. */
sealed interface SeriesContext {
    /** The series itself, opened at one of its occurrences ([occurrence]: its original start). */
    data class Master(val occurrence: CalendarPoint) : SeriesContext

    /** An occurrence already edited, with its own row. */
    data object Exception : SeriesContext

    companion object {
        /** Null for an event that is not part of a recurring meeting. */
        fun of(event: CalendarEvent, occurrence: CalendarPoint?): SeriesContext? = when {
            event.recurringEventId != null -> Exception
            event.isRecurringMaster -> (occurrence ?: event.start)?.let(::Master)
            else -> null
        }
    }
}

/** The id and scope fields a change to a recurring meeting sends. */
data class ScopeTarget(val eventId: String, val scope: SeriesScope, val occurrenceStart: String?)

object SeriesEdit {
    /** The series shown at one occurrence: the master's fields at that occurrence's time. */
    fun occurrenceView(master: CalendarEvent, occurrence: CalendarPoint): CalendarEvent {
        val startMs = master.start?.epochMs ?: return master
        val endMs = master.end?.epochMs ?: return master
        val atMs = occurrence.epochMs ?: return master
        val duration = endMs - startMs
        if (master.allDay || occurrence.isDate) {
            val start = CivilDate.parse(occurrence.date) ?: CivilDate.ofEpochDay(floorDiv(atMs, DAY_MS))
            return master.copy(start = CalendarPoint(date = start.iso), end = CalendarPoint(date = start.plusDays(kotlin.math.round(duration.toDouble() / DAY_MS).toLong()).iso))
        }
        return master.copy(
            start = (master.start ?: CalendarPoint()).copy(dateTime = TimeZones.isoUtc(atMs)),
            end = (master.end ?: CalendarPoint()).copy(dateTime = TimeZones.isoUtc(atMs + duration)),
        )
    }

    /** The occurrence's original start as the API takes it: a date (all-day series) or an ISO instant. */
    fun occurrenceStartParam(occurrence: CalendarPoint): String =
        occurrence.date?.takeIf { occurrence.dateTime == null } ?: TimeZones.isoUtc(occurrence.epochMs ?: 0)

    fun scopeTarget(event: CalendarEvent, context: SeriesContext, scope: SeriesScope): ScopeTarget =
        if (context is SeriesContext.Master && scope != SeriesScope.SERIES) {
            ScopeTarget(event.eventId, scope, occurrenceStartParam(context.occurrence))
        } else {
            ScopeTarget(event.eventId, scope, null)
        }

    /**
     * The times a whole-series save sends when the form moved the occurrence it was opened
     * at: the series' first occurrence moves by the same amount, with the form's length.
     * Empty when the times did not change (the series keeps its own).
     */
    fun seriesTimes(master: CalendarEvent, occurrence: CalendarPoint, next: EventTimes): EventTimes? {
        val shown = occurrenceView(master, occurrence)
        if (next.allDay != master.allDay) return next
        if (next.allDay) {
            val from = CivilDate.parse(shown.start?.date) ?: return next
            val first = CivilDate.parse(master.start?.date) ?: return next
            val nextStart = CivilDate.parse(next.start) ?: return next
            val nextEnd = CivilDate.parse(next.end) ?: return next
            if (next.start == shown.start?.date && next.end == shown.end?.date) return null
            val start = first.plusDays(nextStart.epochDay - from.epochDay)
            return EventTimes(start.iso, start.plusDays(nextEnd.epochDay - nextStart.epochDay).iso, true)
        }
        val fromMs = shown.start?.epochMs ?: return next
        val firstMs = master.start?.epochMs ?: return next
        val nextStart = TimeZones.parseInstant(next.start) ?: return next
        val nextEnd = TimeZones.parseInstant(next.end) ?: return next
        if (nextStart == fromMs && nextEnd == shown.end?.epochMs) return null
        val start = firstMs + (nextStart - fromMs)
        return EventTimes(TimeZones.isoUtc(start), TimeZones.isoUtc(start + (nextEnd - nextStart)), false)
    }

    /**
     * The times an edit's save sends for [scope]. The whole series ([SeriesScope.SERIES])
     * moves its first occurrence by what the form moved the occurrence it was opened at; an
     * occurrence already changed (its own row) sends none then: the server applies a series
     * change to the series, and its times would set the series' first occurrence (every
     * earlier one would be gone).
     */
    fun saveTimes(event: CalendarEvent, context: SeriesContext?, scope: SeriesScope?, times: EventTimes): EventTimes? = when {
        scope != SeriesScope.SERIES -> times
        context is SeriesContext.Master -> seriesTimes(event, context.occurrence, times)
        context is SeriesContext.Exception -> null
        else -> times
    }

    /** The series row of an occurrence already changed ([exception]) among [rows], null when not loaded. */
    fun masterOf(exception: CalendarEvent, rows: List<CalendarEvent>): CalendarEvent? {
        val series = exception.recurringEventId ?: return null
        return rows.firstOrNull { it.isRecurringMaster && it.calendarId == exception.calendarId && series in CalendarViews.seriesKeys(it) }
    }

    /**
     * The scopes a drag of [event] offers: none for a one-off event; all three for a series;
     * for an occurrence already changed, All events only when its series row ([master]) is
     * known (the series then moves by the drag, see [movedTimes]).
     */
    fun moveScopes(event: CalendarEvent, master: CalendarEvent?): List<SeriesScope> = when {
        event.isRecurringMaster -> SeriesScope.entries.toList()
        event.recurringEventId != null ->
            if (master != null) SeriesScope.entries.toList() else SeriesScope.entries.filter { it != SeriesScope.SERIES }
        else -> emptyList()
    }

    /**
     * A move of [occurrence] by drag (tablets): the new start and end it sends for [scope].
     * The whole series moves its first occurrence by the same amount, with the dragged
     * length: for an occurrence of the series itself from [event]'s first occurrence, for an
     * occurrence already changed from its series row [master]. Null when nothing is to be
     * sent: no change, or All events on a changed occurrence whose series is not known
     * (never that occurrence's own times as the series' start).
     */
    fun movedTimes(event: CalendarEvent, occurrence: Occurrence, newStartMs: Long, newEndMs: Long, scope: SeriesScope?, master: CalendarEvent? = null): EventTimes? {
        val next = EventTimes(TimeZones.isoUtc(newStartMs), TimeZones.isoUtc(newEndMs), false)
        if (scope != SeriesScope.SERIES) return next
        if (event.isRecurringMaster) return seriesTimes(event, occurrence.start, next)
        if (event.recurringEventId == null) return next
        val series = master?.takeIf { it.isRecurringMaster && !it.allDay } ?: return null
        val firstMs = series.start?.epochMs ?: return null
        val delta = newStartMs - occurrence.startMs
        if (delta == 0L && newEndMs - newStartMs == occurrence.endMs - occurrence.startMs) return null
        val start = firstMs + delta
        return EventTimes(TimeZones.isoUtc(start), TimeZones.isoUtc(start + (newEndMs - newStartMs)), false)
    }

    /** The zone a series' rule is read and written in: its start's zone, else [fallback] (the form's). */
    fun ruleZone(event: CalendarEvent?, fallback: String): String =
        event?.start?.timeZone?.takeIf { TimeZones.isValid(it) } ?: fallback
}

/**
 * Whether a save emails the guests ("Send invitations"): the person's choice when they made
 * one, else only when the guest list changed (a new event's guests, a guest added or
 * removed); never for an event without guests. A typo fixed in the description emails nobody.
 */
object GuestUpdates {
    fun notify(choice: Boolean?, attendeesChanged: Boolean, attendees: List<String>): Boolean =
        attendees.isNotEmpty() && (choice ?: attendeesChanged)

    /** The toggle's state before the person touches it. */
    fun initial(attendeesChanged: Boolean, attendees: List<String>): Boolean = notify(null, attendeesChanged, attendees)
}

/** The start / end / allDay a save sends: dates (exclusive end) for all-day, ISO instants otherwise. */
data class EventTimes(val start: String, val end: String, val allDay: Boolean)

/** Why a form cannot be saved. */
enum class EventFormError { TITLE_REQUIRED, END_BEFORE_START }

/**
 * The event form. Timed: [start] / [end] are wall-clock times in [zone]. All-day: [startDate]
 * and [endDate] (the LAST day shown, inclusive).
 */
data class EventForm(
    val title: String = "",
    val description: String = "",
    val location: String = "",
    val allDay: Boolean = false,
    val start: WallTime,
    val end: WallTime,
    val startDate: CivilDate,
    val endDate: CivilDate,
    val calendarId: String = "",
    val meet: Boolean = false,
    /** A new event with a Liaison call. */
    val liaisonCall: Boolean = false,
    val zone: String,
) {
    fun validate(): EventFormError? {
        if (title.isBlank()) return EventFormError.TITLE_REQUIRED
        if (allDay) return if (endDate < startDate) EventFormError.END_BEFORE_START else null
        return if (TimeZones.instantOf(end, zone) <= TimeZones.instantOf(start, zone)) EventFormError.END_BEFORE_START else null
    }

    fun times(): EventTimes =
        if (allDay) {
            EventTimes(startDate.iso, endDate.plusDays(1).iso, true)
        } else {
            EventTimes(TimeZones.isoUtc(TimeZones.instantOf(start, zone)), TimeZones.isoUtc(TimeZones.instantOf(end, zone)), false)
        }

    /** Ticking All day keeps the day the event was on; unticking keeps the times or 09:00-09:30. */
    fun withAllDay(on: Boolean): EventForm {
        if (on == allDay) return this
        if (on) {
            val sd = start.date
            val ed = maxOf(sd, end.date)
            return copy(allDay = true, startDate = sd, endDate = ed)
        }
        val s = WallTime.of(startDate, start.hour, start.minute)
        var e = WallTime.of(startDate, end.hour, end.minute)
        if (e.minuteOfDay <= s.minuteOfDay) e = WallTime.of(startDate, s.hour, s.minute)
        return copy(allDay = false, start = s, end = e)
    }

    /** A new start keeps the event's length (the end moves with it). */
    fun withStart(next: WallTime): EventForm {
        val length = TimeZones.instantOf(end, zone) - TimeZones.instantOf(start, zone)
        return copy(start = next, end = TimeZones.wallClock(TimeZones.instantOf(next, zone) + maxOf(0, length), zone))
    }

    /** The weekday code ("MO".."SU") of the start day (a weekly rule's default). */
    val startWeekday: String get() = RepeatRule.codeOf((if (allDay) startDate else start.date).weekday)

    companion object {
        /** The next half hour from [nowMs] in [zone] (a new event starts on the grid). */
        fun nextHalfHour(nowMs: Long, zone: String): WallTime {
            val w = TimeZones.wallClock(nowMs, zone)
            val onMark = w.second == 0 && w.millis == 0 && (w.minute == 0 || w.minute == 30)
            if (onMark) return w.copy(second = 0, millis = 0)
            val base = WallTime.of(w.date, w.hour, 0)
            val at = TimeZones.instantOf(base, zone) + (if (w.minute < 30) 30 else 60) * 60_000L
            return TimeZones.wallClock(at, zone)
        }

        /** The form of an existing [event] (shown in [zone]). */
        fun of(event: CalendarEvent, zone: String): EventForm {
            val allDay = event.allDay || event.start?.isDate == true
            val startMs = event.start?.epochMs ?: 0
            val endMs = event.end?.epochMs ?: (startMs + 30 * 60_000L)
            val startDate = CivilDate.parse(event.start?.date) ?: TimeZones.dateOf(startMs, zone)
            val endEx = CivilDate.parse(event.end?.date)
            return EventForm(
                title = event.title.orEmpty(),
                description = event.description.orEmpty(),
                location = event.location.orEmpty(),
                allDay = allDay,
                start = TimeZones.wallClock(startMs, zone),
                end = TimeZones.wallClock(endMs, zone),
                startDate = startDate,
                endDate = endEx?.plusDays(-1)?.let { maxOf(startDate, it) } ?: startDate,
                calendarId = event.calendarId,
                meet = event.hangoutLink != null,
                zone = zone,
            )
        }

        /** A new event's form: at [startMs] (the tapped slot, else the next half hour), 30 minutes, on the first writable calendar. */
        fun blank(calendars: List<CalendarInfo>, zone: String, nowMs: Long, startMs: Long? = null, allDayOn: CivilDate? = null, calendarId: String? = null): EventForm {
            val start = startMs?.let { TimeZones.wallClock(it, zone) } ?: nextHalfHour(nowMs, zone)
            val end = TimeZones.wallClock(TimeZones.instantOf(start, zone) + 30 * 60_000L, zone)
            val day = allDayOn ?: start.date
            val calendar = calendarId ?: calendars.firstOrNull { it.selected && it.writable }?.id ?: calendars.firstOrNull()?.id.orEmpty()
            return EventForm(allDay = allDayOn != null, start = start, end = end, startDate = day, endDate = day, calendarId = calendar, zone = zone)
        }
    }
}

/**
 * The attendee list as typed: addresses split on spaces, commas and semicolons; the first
 * one that is not an address is named, nothing is added then.
 */
object Attendees {
    private val EMAIL = Regex("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")

    fun isEmail(value: String): Boolean = EMAIL.matches(value.trim())

    /** The addresses [typed] adds to [current] (no duplicates, case-insensitive), or the first invalid one. */
    fun add(current: List<String>, typed: String): Pair<List<String>, String?> {
        val parts = typed.split(Regex("[\\s,;]+")).map { it.trim() }.filter { it.isNotEmpty() }
        parts.firstOrNull { !isEmail(it) }?.let { return current to it }
        val known = current.map { it.lowercase() }.toMutableSet()
        val added = parts.filter { known.add(it.lowercase()) }
        return (current + added) to null
    }
}
