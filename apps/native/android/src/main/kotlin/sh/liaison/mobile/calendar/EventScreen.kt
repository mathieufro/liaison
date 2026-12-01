// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calendar

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.calendar.CalendarEvent
import sh.liaison.core.calendar.CalendarInfo
import sh.liaison.core.calendar.CalendarPermissions
import sh.liaison.core.calendar.CivilDate
import sh.liaison.core.calendar.RepeatEnd
import sh.liaison.core.calendar.RepeatFreq
import sh.liaison.core.calendar.RepeatRule
import sh.liaison.core.calendar.RsvpResponse
import sh.liaison.core.calendar.SeriesEdit
import sh.liaison.core.calendar.SeriesScope
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.Toast
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.P3Icons

/** What the event screen does, wired by its host. */
class EventActions(
    val onBack: () -> Unit,
    val onEdit: () -> Unit,
    val onRespond: (RsvpResponse, SeriesScope?) -> Unit,
    val onDelete: (SeriesScope?, Boolean) -> Unit,
    val onJoin: (String) -> Unit,
    val onRetry: () -> Unit,
    val onDismissNotice: () -> Unit,
)

/**
 * One event (charter app-tab:calendar:event), a pushed screen above the calendar: when and
 * where in the device's zone (with the event's own zone named when it differs), the
 * calendar, the repeat rule, Meet, the guests with their answers, Going? for an invited
 * account, Edit and Delete for whoever may write it. A recurring meeting asks which
 * occurrences an answer or a delete is for.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun EventScreen(
    state: EventState,
    calendars: List<CalendarInfo>,
    permissions: CalendarPermissions,
    zone: String,
    offline: Boolean,
    actions: EventActions,
) {
    val event = state.event
    val canWrite = permissions.write && event != null && (calendars.firstOrNull { it.id == event.calendarId }?.writable ?: false)
    var confirmDelete by rememberSaveable { mutableStateOf(false) }
    var notifyGuests by rememberSaveable { mutableStateOf(false) }
    var askDelete by rememberSaveable { mutableStateOf(false) }
    var askRsvp by rememberSaveable { mutableStateOf<String?>(null) }
    Scaffold(
        modifier = Modifier.testTag(CalendarTags.EVENT),
        topBar = {
            TopAppBar(
                title = {},
                navigationIcon = {
                    IconButton(onClick = actions.onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                        Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                    }
                },
                actions = {
                    if (canWrite && !state.gone) {
                        IconButton(onClick = actions.onEdit, enabled = !state.busy, modifier = Modifier.testTag(CalendarTags.EVENT_EDIT)) {
                            Icon(CalendarIcons.Edit, contentDescription = stringResource(R.string.calendar_editEvent))
                        }
                        IconButton(
                            onClick = { if (state.series != null) askDelete = true else confirmDelete = true },
                            enabled = !state.busy,
                            modifier = Modifier.testTag(CalendarTags.EVENT_DELETE),
                        ) {
                            Icon(P3Icons.Delete, contentDescription = stringResource(R.string.calendar_deleteEvent))
                        }
                    }
                },
            )
        },
    ) { insets ->
        Box(Modifier.fillMaxSize().padding(insets)) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (offline) OfflineBanner()
                when {
                    state.gone -> Text(stringResource(R.string.calendar_eventNotFound), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(CalendarTags.EVENT_GONE))
                    event == null && state.failed -> ErrorState(stringResource(R.string.native_calendar_eventLoadFailed), onRetry = actions.onRetry, testTag = CalendarTags.EVENT_FAILED)
                    event != null -> EventBody(event, state.row ?: event, calendars, zone, state.busy, actions) { r -> if (state.series != null) askRsvp = r.wire else actions.onRespond(r, null) }
                }
            }
            state.notice?.let { n ->
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
                    Toast(message = noticeText(n), onDismiss = actions.onDismissNotice, testTag = CalendarTags.NOTICE)
                }
            }
        }
    }
    if (confirmDelete && event != null) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmDelete = false },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    actions.onDelete(null, notifyGuests)
                }, modifier = Modifier.testTag(CalendarTags.DELETE_CONFIRM)) { Text(stringResource(R.string.calendar_deleteEvent)) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }, modifier = Modifier.testTag(CalendarTags.DELETE_CONFIRM + ".cancel")) { Text(stringResource(R.string.calendar_cancel)) } },
            title = { Text(stringResource(R.string.calendar_deleteConfirmTitle)) },
            text = {
                Column {
                    Text(stringResource(R.string.calendar_deleteConfirmBody, event.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.calendar_untitledEvent)))
                    if (event.attendees.isNotEmpty()) NotifyCancellation(notifyGuests) { notifyGuests = it }
                }
            },
        )
    }
    if (askDelete) {
        // A recurring meeting: the same "Email the guests" choice (off until ticked), then which occurrences.
        val guests = event?.attendees?.isNotEmpty() == true
        ScopeDialog(stringResource(R.string.calendar_scopeDeleteTitle), SeriesScope.entries, onPick = { s ->
            askDelete = false
            actions.onDelete(s, guests && notifyGuests)
        }, onDismiss = { askDelete = false }, above = if (guests) ({ NotifyCancellation(notifyGuests) { notifyGuests = it } }) else null)
    }
    askRsvp?.let { wire ->
        ScopeDialog(stringResource(R.string.calendar_scopeRsvpTitle), listOf(SeriesScope.OCCURRENCE, SeriesScope.SERIES), onPick = { s ->
            askRsvp = null
            actions.onRespond(RsvpResponse.entries.first { it.wire == wire }, s)
        }, onDismiss = { askRsvp = null })
    }
}

/** "Email the guests that it is cancelled" (a delete of an event with guests). */
@Composable
private fun NotifyCancellation(checked: Boolean, onChange: (Boolean) -> Unit) {
    val notifyLabel = stringResource(R.string.calendar_notifyCancellation)
    Row(verticalAlignment = Alignment.CenterVertically) {
        Checkbox(checked = checked, onCheckedChange = onChange, modifier = Modifier.testTag(CalendarTags.DELETE_NOTIFY).semantics { contentDescription = notifyLabel })
        Text(notifyLabel)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EventBody(event: CalendarEvent, row: CalendarEvent, calendars: List<CalendarInfo>, zone: String, busy: Boolean, actions: EventActions, respond: (RsvpResponse) -> Unit) {
    val locale = calendarLocale()
    val allDay = event.allDay || event.start?.isDate == true
    val startMs = event.start?.epochMs ?: 0
    val endMs = event.end?.epochMs ?: startMs
    Text(
        event.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.calendar_untitledEvent),
        style = MaterialTheme.typography.headlineSmall,
        modifier = Modifier.semantics { heading() }.testTag(CalendarTags.EVENT_TITLE),
    )
    val startDate = CivilDate.parse(event.start?.date)
    val lastDate = CivilDate.parse(event.end?.date)?.plusDays(-1)
    Text(
        rangeLabel(startMs, endMs, allDay, startDate, lastDate, zone, locale, stringResource(R.string.calendar_allDay)),
        style = MaterialTheme.typography.bodyLarge,
        modifier = Modifier.testTag(CalendarTags.EVENT_TIME),
    )
    val eventZone = event.start?.timeZone
    if (!allDay && eventZone != null && eventZone != zone) {
        Text(
            stringResource(R.string.calendar_eventZoneNote, zoneName(zone, locale), eventZone.replace('_', ' ')),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.testTag(CalendarTags.EVENT_ZONE),
        )
    }
    calendars.firstOrNull { it.id == event.calendarId }?.let { c ->
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.size(10.dp).background(calendarColor(c.color, MaterialTheme.colorScheme.primary), CircleShape))
            Text(c.name, style = MaterialTheme.typography.bodyMedium)
        }
    }
    if (row.isRecurringMaster) {
        val rule = RepeatRule.parse(row.recurrence, SeriesEdit.ruleZone(row, zone))
        Text(
            if (rule == null) stringResource(R.string.calendar_recurrenceKept) else repeatSummary(rule),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    event.pushError?.takeIf { it.isNotBlank() }?.let { Text(stringResource(R.string.calendar_pushRejected, it), color = MaterialTheme.colorScheme.error) }
    event.location?.takeIf { it.isNotBlank() }?.let { Labeled(stringResource(R.string.calendar_location), it) }
    event.hangoutLink?.let { link ->
        TextButton(onClick = { actions.onJoin(link) }, modifier = Modifier.testTag(CalendarTags.EVENT_MEET)) { Text(stringResource(R.string.calendar_joinMeet)) }
    }
    event.description?.takeIf { it.isNotBlank() }?.let { Labeled(stringResource(R.string.calendar_description), it) }
    event.ownInvite?.let { invite ->
        Text(stringResource(R.string.calendar_rsvpQuestion), style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for ((r, label) in listOf(RsvpResponse.ACCEPTED to R.string.native_calendar_rsvpYes, RsvpResponse.TENTATIVE to R.string.native_calendar_rsvpMaybe, RsvpResponse.DECLINED to R.string.native_calendar_rsvpNo)) {
                FilterChip(
                    selected = invite.responseStatus == r.wire,
                    onClick = { respond(r) },
                    enabled = !busy,
                    label = { Text(stringResource(label)) },
                    modifier = Modifier.testTag(CalendarTags.rsvp(r.wire)),
                )
            }
        }
    }
    if (event.attendees.isNotEmpty()) {
        Text(stringResource(R.string.calendar_attendees), style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
        for (a in event.attendees) {
            Column(Modifier.fillMaxWidth().testTag(CalendarTags.attendee(a.email))) {
                Text(a.displayName?.takeIf { it.isNotBlank() } ?: a.email, style = MaterialTheme.typography.bodyLarge)
                val status = attendeeStatus(a)
                Text(
                    if (a.organizer) stringResource(R.string.calendar_organizer) else status,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun Labeled(label: String, value: String) {
    Column {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodyLarge)
    }
}

/** The zone's short name in the locale ("CET"), else its id. */
fun zoneName(zone: String, locale: java.util.Locale): String =
    runCatching { java.time.ZoneId.of(zone).getDisplayName(java.time.format.TextStyle.SHORT, locale) }.getOrDefault(zone)

/** "Weekly · Every 2 · Mon, Fri · Ends: On Mar 30, 2026" from catalogue words only. */
@Composable
fun repeatSummary(rule: RepeatRule): String {
    if (rule.freq == RepeatFreq.NONE) return stringResource(R.string.native_calendar_repeatNone)
    val locale = calendarLocale()
    val parts = mutableListOf(freqLabel(rule.freq))
    if (rule.interval > 1) parts.add("${stringResource(R.string.calendar_repeatEvery)} ${rule.interval} ${unitLabel(rule.freq)}")
    if (rule.byDay.isNotEmpty()) parts.add(RepeatRule.WEEKDAY_CODES.filter { it in rule.byDay }.joinToString(", ") { weekdayName(it, locale) })
    when (val end = rule.end) {
        is RepeatEnd.Until -> parts.add("${stringResource(R.string.calendar_repeatEnds)}: ${stringResource(R.string.native_calendar_endsOn)} ${dateLabel(end.date, locale)}")
        is RepeatEnd.Count -> parts.add("${stringResource(R.string.calendar_repeatEnds)}: ${stringResource(R.string.native_calendar_endsAfter)} ${end.count}")
        RepeatEnd.Never -> Unit
    }
    return parts.joinToString(" · ")
}
