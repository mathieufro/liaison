// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calendar

import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import sh.liaison.core.calendar.CalendarAttendee
import sh.liaison.core.calendar.CivilDate
import sh.liaison.core.calendar.Occurrence
import sh.liaison.core.calendar.RepeatFreq
import sh.liaison.core.calendar.SeriesScope
import sh.liaison.core.calendar.TimeZones
import sh.liaison.core.calendar.WallTime
import sh.liaison.mobile.R

// Dates and times as the person reads them: formatted from wall-clock values the core
// computed in the device's zone (never the JVM's default zone), in the app's locale.

/** The locale the screens format in. */
@Composable
@ReadOnlyComposable
fun calendarLocale(): Locale = LocalConfiguration.current.locales[0] ?: Locale.ROOT

private fun pattern(locale: Locale, skeleton: String): DateTimeFormatter =
    DateTimeFormatter.ofPattern(android.text.format.DateFormat.getBestDateTimePattern(locale, skeleton), locale)

fun CivilDate.local(): LocalDate = LocalDate.of(year, month, day)

/** "10:30" or "10:30 AM", per locale. */
fun timeLabel(wall: WallTime, locale: Locale): String =
    LocalTime.of(wall.hour, wall.minute).format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale))

/** "Sunday, March 29". */
fun dayLabel(date: CivilDate, locale: Locale): String = date.local().format(pattern(locale, "EEEEMMMMd"))

/** "Sun 29" (the day strip). */
fun shortDayLabel(date: CivilDate, locale: Locale): String = date.local().format(pattern(locale, "EEEd"))

/** "S" (the week strip's weekday letter). */
fun weekdayNarrow(date: CivilDate, locale: Locale): String = date.local().format(pattern(locale, "EEEEE"))

/** "Sun" */
fun weekdayShort(date: CivilDate, locale: Locale): String = date.local().format(pattern(locale, "EEE"))

/** "March 2026". */
fun monthLabel(date: CivilDate, locale: Locale): String = date.local().format(pattern(locale, "MMMMyyyy"))

/** "Mar 29, 2026". */
fun dateLabel(date: CivilDate, locale: Locale): String = date.local().format(pattern(locale, "yMMMd"))

/** A weekday code ("MO") as the locale names it ("Mon"). */
fun weekdayName(code: String, locale: Locale): String {
    val dow = java.time.DayOfWeek.entries[listOf("MO", "TU", "WE", "TH", "FR", "SA", "SU").indexOf(code).coerceAtLeast(0)]
    return dow.getDisplayName(java.time.format.TextStyle.SHORT, locale)
}

/** The occurrence's time column: "All day", or its start time in [zone]. */
@Composable
fun occurrenceTime(o: Occurrence, zone: String): String =
    if (o.allDay) stringResource(R.string.calendar_allDay) else timeLabel(TimeZones.wallClock(o.startMs, zone), calendarLocale())

/** The agenda's time column: "All day" alone, or the start and the end. */
@Composable
fun occurrenceTimes(o: Occurrence, zone: String): Pair<String, String?> {
    if (o.allDay) return stringResource(R.string.calendar_allDay) to null
    val locale = calendarLocale()
    return timeLabel(TimeZones.wallClock(o.startMs, zone), locale) to timeLabel(TimeZones.wallClock(o.endMs, zone), locale)
}

/** The event's whole time range: "Sunday, March 29 · 10:00 – 11:00", or the dates for all-day. */
fun rangeLabel(startMs: Long, endMs: Long, allDay: Boolean, startDate: CivilDate?, lastDate: CivilDate?, zone: String, locale: Locale, allDayText: String): String {
    if (allDay) {
        val f = startDate ?: TimeZones.dateOf(startMs, zone)
        val l = lastDate ?: f
        return if (l == f) "${dayLabel(f, locale)} · $allDayText" else "${dateLabel(f, locale)} – ${dateLabel(l, locale)} · $allDayText"
    }
    val s = TimeZones.wallClock(startMs, zone)
    val e = TimeZones.wallClock(endMs, zone)
    return if (s.date == e.date) {
        "${dayLabel(s.date, locale)} · ${timeLabel(s, locale)} – ${timeLabel(e, locale)}"
    } else {
        "${dateLabel(s.date, locale)} ${timeLabel(s, locale)} – ${dateLabel(e.date, locale)} ${timeLabel(e, locale)}"
    }
}

@Composable
fun attendeeStatus(a: CalendarAttendee): String = stringResource(
    when (a.responseStatus) {
        CalendarAttendee.ACCEPTED -> R.string.calendar_attendeeStatus_accepted
        CalendarAttendee.DECLINED -> R.string.calendar_attendeeStatus_declined
        CalendarAttendee.TENTATIVE -> R.string.calendar_attendeeStatus_tentative
        else -> R.string.calendar_attendeeStatus_needsAction
    },
)

@Composable
fun scopeLabel(scope: SeriesScope): String = stringResource(
    when (scope) {
        SeriesScope.OCCURRENCE -> R.string.native_calendar_scopeOccurrence
        SeriesScope.FOLLOWING -> R.string.native_calendar_scopeFollowing
        SeriesScope.SERIES -> R.string.native_calendar_scopeSeries
    },
)

@Composable
fun freqLabel(freq: RepeatFreq): String = stringResource(
    when (freq) {
        RepeatFreq.NONE -> R.string.native_calendar_repeatNone
        RepeatFreq.DAILY -> R.string.native_calendar_repeatDaily
        RepeatFreq.WEEKLY -> R.string.native_calendar_repeatWeekly
        RepeatFreq.MONTHLY -> R.string.native_calendar_repeatMonthly
        RepeatFreq.YEARLY -> R.string.native_calendar_repeatYearly
    },
)

@Composable
fun unitLabel(freq: RepeatFreq): String = when (freq) {
    RepeatFreq.DAILY -> stringResource(R.string.native_calendar_unitDays)
    RepeatFreq.WEEKLY -> stringResource(R.string.native_calendar_unitWeeks)
    RepeatFreq.MONTHLY -> stringResource(R.string.native_calendar_unitMonths)
    RepeatFreq.YEARLY -> stringResource(R.string.native_calendar_unitYears)
    RepeatFreq.NONE -> ""
}

/** A calendar's `#rrggbb` colour, else the theme's primary. */
fun calendarColor(hex: String?, fallback: Color): Color =
    hex?.removePrefix("#")?.takeIf { it.length == 6 }?.toLongOrNull(16)?.let { Color(0xFF000000 or it) } ?: fallback

/** Glyphs of the calendar screens (Material Icons path data, Apache 2.0). */
object CalendarIcons {
    val Event = icon("Event", "M17,12h-5v5h5v-5zM16,1v2H8V1H6v2H5c-1.11,0 -1.99,0.9 -1.99,2L3,19c0,1.1 0.89,2 2,2h14c1.1,0 2,-0.9 2,-2V5c0,-1.1 -0.9,-2 -2,-2h-1V1h-2zM19,19H5V8h14v11z")
    val ChevronLeft = icon("ChevronLeft", "M15.41,7.41L14,6l-6,6 6,6 1.41,-1.41L10.83,12z")
    val ChevronRight = icon("ChevronRight", "M10,6L8.59,7.41 13.17,12l-4.58,4.59L10,18l6,-6z")
    val Edit = icon("Edit", "M3,17.25V21h3.75L17.81,9.94l-3.75,-3.75L3,17.25zM20.71,7.04c0.39,-0.39 0.39,-1.02 0,-1.41l-2.34,-2.34c-0.39,-0.39 -1.02,-0.39 -1.41,0l-1.83,1.83 3.75,3.75 1.83,-1.83z")
    val MoreVert = icon("MoreVert", "M12,8c1.1,0 2,-0.9 2,-2s-0.9,-2 -2,-2 -2,0.9 -2,2 0.9,2 2,2zM12,10c-1.1,0 -2,0.9 -2,2s0.9,2 2,2 2,-0.9 2,-2 -0.9,-2 -2,-2zM12,16c-1.1,0 -2,0.9 -2,2s0.9,2 2,2 2,-0.9 2,-2 -0.9,-2 -2,-2z")
    val Tune = icon("Tune", "M3,17v2h6v-2H3zM3,5v2h10V5H3zM13,21v-2h8v-2h-8v-2h-2v6h2zM7,9v2H3v2h4v2h2V9H7zM21,13v-2H11v2h10zM15,9h2V7h4V5h-4V3h-2v6z")

    private fun icon(name: String, pathData: String): ImageVector =
        ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
            .addPath(pathData = addPathNodes(pathData), fill = SolidColor(Color.Black))
            .build()
}

/** Test tags of the calendar screens. */
object CalendarTags {
    const val SCREEN = "calendar.screen"
    const val AGENDA = "calendar.agenda"
    const val EMPTY = "calendar.empty"
    const val LOAD_FAILED = "calendar.loadFailed"
    const val RETRY = "calendar.retry"
    const val NEW = "calendar.new"
    const val TODAY = "calendar.today"
    const val PREV = "calendar.prev"
    const val NEXT = "calendar.next"
    const val SETTINGS = "calendar.settings"
    const val ACTIONS = "calendar.actions"
    const val STRIP = "calendar.strip"
    const val CONNECT = "calendar.connect"
    const val NO_ACCOUNT = "calendar.noAccount"
    const val IMPORTING = "calendar.importing"
    const val NONE_SELECTED = "calendar.noneSelected"
    const val ACCOUNTS_FAILED = "calendar.accountsFailed"
    const val MONTH_GRID = "calendar.month"
    const val TIME_GRID = "calendar.timeGrid"
    const val NOTICE = "calendar.notice"
    const val SCOPE_DIALOG = "calendar.scope"
    fun view(v: CalendarView) = "calendar.view.${v.name.lowercase()}"
    fun day(date: CivilDate) = "calendar.day.${date.iso}"
    fun strip(date: CivilDate) = "calendar.strip.${date.iso}"
    fun occurrence(o: Occurrence) = "calendar.occ.${o.key}"
    fun scope(s: SeriesScope) = "calendar.scope.${s.wire}"
    fun accountFailed(id: String) = "calendar.account.$id"

    const val EVENT = "calendar.event"
    const val EVENT_TITLE = "calendar.event.title"
    const val EVENT_TIME = "calendar.event.time"
    const val EVENT_ZONE = "calendar.event.zone"
    const val EVENT_GONE = "calendar.event.gone"
    const val EVENT_FAILED = "calendar.event.failed"
    const val EVENT_EDIT = "calendar.event.edit"
    const val EVENT_DELETE = "calendar.event.delete"
    const val EVENT_MEET = "calendar.event.meet"
    const val DELETE_CONFIRM = "calendar.event.deleteConfirm"
    const val DELETE_NOTIFY = "calendar.event.deleteNotify"
    fun rsvp(r: String) = "calendar.event.rsvp.$r"
    fun attendee(email: String) = "calendar.event.attendee.$email"

    const val EDIT = "calendar.edit"
    const val EDIT_LOADING = "calendar.edit.loading"
    const val EDIT_TITLE = "calendar.edit.title"
    const val EDIT_SAVE = "calendar.edit.save"
    const val EDIT_ALL_DAY = "calendar.edit.allDay"
    const val EDIT_START_DATE = "calendar.edit.startDate"
    const val EDIT_START_TIME = "calendar.edit.startTime"
    const val EDIT_END_DATE = "calendar.edit.endDate"
    const val EDIT_END_TIME = "calendar.edit.endTime"
    const val EDIT_CALENDAR = "calendar.edit.calendar"
    const val EDIT_REPEAT = "calendar.edit.repeat"
    const val EDIT_REPEAT_KEPT = "calendar.edit.repeatKept"
    const val EDIT_INTERVAL = "calendar.edit.interval"
    const val EDIT_ENDS = "calendar.edit.ends"
    const val EDIT_MEET = "calendar.edit.meet"
    const val EDIT_CALL = "calendar.edit.liaisonCall"
    const val EDIT_LOCATION = "calendar.edit.location"
    const val EDIT_DESCRIPTION = "calendar.edit.description"
    const val EDIT_GUEST_INPUT = "calendar.edit.guestInput"
    const val EDIT_GUEST_ADD = "calendar.edit.guestAdd"
    const val EDIT_GUESTS_READONLY = "calendar.edit.guestsReadOnly"
    const val EDIT_NOTIFY = "calendar.edit.notify"
    const val EDIT_ERROR = "calendar.edit.error"
    const val EDIT_FIND_TIME = "calendar.edit.findTime"
    const val FIND_TIME = "calendar.findTime"
    fun weekday(code: String) = "calendar.edit.weekday.$code"
    fun guest(email: String) = "calendar.edit.guest.$email"
    fun suggestion(email: String) = "calendar.edit.suggestion.$email"
    fun slot(i: Int) = "calendar.findTime.slot.$i"

    const val CALENDARS = "calendar.calendars"
    fun calendarSwitch(id: String) = "calendar.calendars.switch.$id"
}
