// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calendar

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DatePicker
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import sh.liaison.core.calendar.AttendeeSuggestion
import sh.liaison.core.calendar.CalendarInfo
import sh.liaison.core.calendar.CivilDate
import sh.liaison.core.calendar.EventFormError
import sh.liaison.core.calendar.RepeatEnd
import sh.liaison.core.calendar.RepeatFreq
import sh.liaison.core.calendar.RepeatRule
import sh.liaison.core.calendar.SeriesContext
import sh.liaison.core.calendar.SeriesScope
import sh.liaison.core.calendar.WallTime
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.Toast
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.P3Icons

/** What the editor needs from its host besides the model. */
class EditActions(
    val onBack: () -> Unit,
    val suggest: suspend (String) -> List<AttendeeSuggestion>,
    val onAllow: () -> Unit,
)

private enum class Picking { START_DATE, START_TIME, END_DATE, END_TIME, UNTIL }

/**
 * Create or edit an event (charter app-tab:calendar:event, "Edit event" / "New event"): a
 * pushed full screen, never a popup. Title, All day, Start, End, calendar, the repeat
 * rule (or "kept as it is"), Meet / Liaison call, location, description, guests from the
 * workspace's people or typed addresses (only the organizer changes them), Find a time,
 * Send invitations. A recurring meeting asks which occurrences the save is for.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun EditEventScreen(model: EditModel, calendars: List<CalendarInfo>, offline: Boolean, actions: EditActions) {
    val state by model.state.collectAsStateWithLifecycle()
    val form = state.form
    val locale = calendarLocale()
    var picking by rememberSaveable { mutableStateOf<Picking?>(null) }
    var typed by rememberSaveable { mutableStateOf("") }
    var calendarMenu by remember { mutableStateOf(false) }
    var repeatMenu by remember { mutableStateOf(false) }
    var askScope by rememberSaveable { mutableStateOf(false) }
    var suggestions by remember { mutableStateOf<List<AttendeeSuggestion>>(emptyList()) }
    LaunchedEffect(state.done) { if (state.done) actions.onBack() }
    LaunchedEffect(typed) {
        val q = typed.trim()
        if (q.length < 2 || !model.guestsEditable) {
            suggestions = emptyList()
            return@LaunchedEffect
        }
        delay(250)
        suggestions = runCatching { actions.suggest(q) }.getOrDefault(emptyList()).filter { s -> state.attendees.none { it.equals(s.email, true) } }
    }
    fun save() {
        if (!model.check(typed)) return
        typed = ""
        if (model.series != null) askScope = true else model.save(null)
    }
    val labelEDIT_ALL_DAY = stringResource(R.string.calendar_allDay)
    val labelEDIT_MEET = stringResource(R.string.calendar_addMeet)
    val labelEDIT_CALL = stringResource(R.string.calendar_addLiaisonCall)
    val labelNotify = stringResource(R.string.calendar_sendInvitations)
    Scaffold(
        modifier = Modifier.testTag(CalendarTags.EDIT),
        topBar = {
            TopAppBar(
                title = { Text(stringResource(if (model.isNew) R.string.calendar_newEvent else R.string.calendar_editEvent)) },
                navigationIcon = {
                    IconButton(onClick = actions.onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                        Icon(P3Icons.Close, contentDescription = stringResource(R.string.calendar_cancel))
                    }
                },
                actions = {
                    TextButton(onClick = ::save, enabled = !state.saving, modifier = Modifier.testTag(CalendarTags.EDIT_SAVE)) {
                        Text(stringResource(if (model.isNew) R.string.calendar_create else R.string.calendar_save))
                    }
                },
            )
        },
    ) { insets ->
        Box(Modifier.fillMaxSize().padding(insets).imePadding()) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (offline) OfflineBanner()
                val error = when (state.error) {
                    EventFormError.TITLE_REQUIRED -> stringResource(R.string.calendar_titleRequired)
                    EventFormError.END_BEFORE_START -> stringResource(R.string.calendar_endBeforeStart)
                    null -> state.invalidAttendee?.let { stringResource(R.string.calendar_attendeeInvalid, it) }
                        ?: state.saveError?.let { stringResource(R.string.calendar_pushRejected, it) }
                }
                if (error != null) Text(error, color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(CalendarTags.EDIT_ERROR))
                OutlinedTextField(
                    value = form.title,
                    onValueChange = { v -> model.edit { it.copy(title = v) } },
                    label = { Text(stringResource(R.string.calendar_title)) },
                    placeholder = { Text(stringResource(R.string.calendar_addTitle)) },
                    modifier = Modifier.fillMaxWidth().testTag(CalendarTags.EDIT_TITLE),
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.calendar_allDay), modifier = Modifier.weight(1f))
                    Switch(checked = form.allDay, onCheckedChange = { on -> model.edit { it.withAllDay(on) } }, modifier = Modifier.testTag(CalendarTags.EDIT_ALL_DAY).semantics { contentDescription = labelEDIT_ALL_DAY })
                }
                TimeRow(stringResource(R.string.calendar_start), if (form.allDay) form.startDate else form.start.date, if (form.allDay) null else form.start, { picking = Picking.START_DATE }, { picking = Picking.START_TIME }, CalendarTags.EDIT_START_DATE, CalendarTags.EDIT_START_TIME)
                TimeRow(stringResource(R.string.calendar_end), if (form.allDay) form.endDate else form.end.date, if (form.allDay) null else form.end, { picking = Picking.END_DATE }, { picking = Picking.END_TIME }, CalendarTags.EDIT_END_DATE, CalendarTags.EDIT_END_TIME)
                // Calendar
                val writable = calendars.filter { it.writable && (it.selected || it.id == form.calendarId) }
                Box {
                    OutlinedButton(onClick = { calendarMenu = true }, enabled = model.isNew, modifier = Modifier.fillMaxWidth().testTag(CalendarTags.EDIT_CALENDAR)) {
                        Text(stringResource(R.string.calendar_calendarPicker) + ": " + (calendars.firstOrNull { it.id == form.calendarId }?.name ?: ""))
                    }
                    LiaisonDropdownMenu(expanded = calendarMenu, onDismissRequest = { calendarMenu = false }) {
                        for (c in writable) {
                            androidx.compose.material3.DropdownMenuItem(text = { Text(c.name) }, modifier = Modifier.testTag(CalendarTags.EDIT_CALENDAR + "." + c.id), onClick = {
                                calendarMenu = false
                                model.edit { it.copy(calendarId = c.id) }
                            })
                        }
                    }
                }
                // Repeat
                val repeat = state.repeat
                if (repeat == null || !model.repeatEditable) {
                    if (repeat == null) Text(stringResource(R.string.calendar_recurrenceKept), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(CalendarTags.EDIT_REPEAT_KEPT))
                } else {
                    Box {
                        OutlinedButton(onClick = { repeatMenu = true }, modifier = Modifier.fillMaxWidth().testTag(CalendarTags.EDIT_REPEAT)) {
                            Text(stringResource(R.string.calendar_recurrence) + ": " + freqLabel(repeat.freq))
                        }
                        LiaisonDropdownMenu(expanded = repeatMenu, onDismissRequest = { repeatMenu = false }) {
                            for (f in RepeatFreq.entries) {
                                androidx.compose.material3.DropdownMenuItem(text = { Text(freqLabel(f)) }, modifier = Modifier.testTag(CalendarTags.EDIT_REPEAT + "." + f.name.lowercase()), onClick = {
                                    repeatMenu = false
                                    model.setRepeat(repeat.copy(freq = f, byDay = if (f == RepeatFreq.WEEKLY && repeat.byDay.isEmpty()) listOf(form.startWeekday) else repeat.byDay.takeIf { f == RepeatFreq.WEEKLY } ?: emptyList()))
                                })
                            }
                        }
                    }
                    if (repeat.freq != RepeatFreq.NONE) RepeatDetails(repeat, form.allDay, model, locale) { picking = Picking.UNTIL }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.calendar_addMeet), modifier = Modifier.weight(1f))
                    Switch(checked = form.meet, enabled = !form.liaisonCall, onCheckedChange = { on -> model.edit { it.copy(meet = on) } }, modifier = Modifier.testTag(CalendarTags.EDIT_MEET).semantics { contentDescription = labelEDIT_MEET })
                }
                if (model.isNew) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.calendar_addLiaisonCall), modifier = Modifier.weight(1f))
                        Switch(checked = form.liaisonCall, onCheckedChange = { on -> model.edit { it.copy(liaisonCall = on, meet = if (on) false else it.meet) } }, modifier = Modifier.testTag(CalendarTags.EDIT_CALL).semantics { contentDescription = labelEDIT_CALL })
                    }
                }
                OutlinedTextField(form.location, { v -> model.edit { it.copy(location = v) } }, label = { Text(stringResource(R.string.calendar_location)) }, modifier = Modifier.fillMaxWidth().testTag(CalendarTags.EDIT_LOCATION))
                OutlinedTextField(form.description, { v -> model.edit { it.copy(description = v) } }, label = { Text(stringResource(R.string.calendar_description)) }, minLines = 3, modifier = Modifier.fillMaxWidth().testTag(CalendarTags.EDIT_DESCRIPTION))
                // Guests
                Text(stringResource(R.string.calendar_attendees), style = MaterialTheme.typography.titleSmall)
                if (!model.guestsEditable) {
                    Text(stringResource(R.string.calendar_attendeesReadOnly), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(CalendarTags.EDIT_GUESTS_READONLY))
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (email in state.attendees) {
                        InputChip(
                            selected = false,
                            onClick = { if (model.guestsEditable) model.removeAttendee(email) },
                            label = { Text(email) },
                            trailingIcon = if (model.guestsEditable) ({ Icon(P3Icons.Close, contentDescription = stringResource(R.string.calendar_removeAttendee, email)) }) else null,
                            modifier = Modifier.testTag(CalendarTags.guest(email)),
                        )
                    }
                }
                if (model.guestsEditable) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        OutlinedTextField(
                            typed,
                            { typed = it },
                            placeholder = { Text(stringResource(R.string.calendar_attendeesPlaceholder)) },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                            singleLine = true,
                            modifier = Modifier.weight(1f).testTag(CalendarTags.EDIT_GUEST_INPUT),
                        )
                        TextButton(onClick = { if (model.addAttendees(typed)) typed = "" }, modifier = Modifier.testTag(CalendarTags.EDIT_GUEST_ADD)) { Text(stringResource(R.string.calendar_addAttendee)) }
                    }
                    for (s in suggestions) {
                        Column(
                            Modifier.fillMaxWidth().clickable {
                                model.addAttendees(s.email)
                                typed = ""
                            }.padding(vertical = 8.dp).testTag(CalendarTags.suggestion(s.email)),
                        ) {
                            Text(s.name, style = MaterialTheme.typography.bodyLarge)
                            Text(s.email, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    if (state.attendees.isNotEmpty()) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = state.notify, onCheckedChange = model::setNotify, modifier = Modifier.testTag(CalendarTags.EDIT_NOTIFY).semantics { contentDescription = labelNotify })
                            Text(stringResource(R.string.calendar_sendInvitations))
                        }
                    }
                }
                if (!form.allDay) {
                    OutlinedButton(onClick = model::findTime, modifier = Modifier.testTag(CalendarTags.EDIT_FIND_TIME)) { Text(stringResource(R.string.calendar_findTime)) }
                    FindTime(state.findTime, form.zone, locale, model::pick, actions.onAllow)
                }
            }
            state.notice?.let { n ->
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) { Toast(message = noticeText(n), onDismiss = model::clearNotice, testTag = CalendarTags.NOTICE) }
            }
        }
    }
    picking?.let { p -> PickerSheet(p, state, model) { picking = null } }
    if (askScope) {
        val scopes = when (model.series) {
            is SeriesContext.Exception -> listOf(SeriesScope.OCCURRENCE, SeriesScope.SERIES)
            else -> SeriesScope.entries
        }
        ScopeDialog(stringResource(R.string.calendar_scopeSaveTitle), scopes, onPick = { s ->
            askScope = false
            model.save(s)
        }, onDismiss = { askScope = false })
    }
}

@Composable
private fun TimeRow(label: String, date: CivilDate, time: WallTime?, onDate: () -> Unit, onTime: () -> Unit, dateTag: String, timeTag: String) {
    val locale = calendarLocale()
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, modifier = Modifier.width(64.dp))
        AssistChip(onClick = onDate, label = { Text(dateLabel(date, locale)) }, modifier = Modifier.testTag(dateTag))
        if (time != null) AssistChip(onClick = onTime, label = { Text(timeLabel(time, locale)) }, modifier = Modifier.testTag(timeTag))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RepeatDetails(rule: RepeatRule, allDay: Boolean, model: EditModel, locale: java.util.Locale, onUntil: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.calendar_repeatEvery))
        OutlinedTextField(
            rule.interval.toString(),
            { v -> v.toIntOrNull()?.takeIf { it in 1..99 }?.let { model.setRepeat(rule.copy(interval = it)) } },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.width(72.dp).testTag(CalendarTags.EDIT_INTERVAL),
        )
        Text(unitLabel(rule.freq))
    }
    if (rule.freq == RepeatFreq.WEEKLY) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for (code in RepeatRule.WEEKDAY_CODES) {
                FilterChip(
                    selected = code in rule.byDay,
                    onClick = { model.setRepeat(rule.copy(byDay = if (code in rule.byDay) (rule.byDay - code).ifEmpty { rule.byDay } else rule.byDay + code)) },
                    label = { Text(weekdayName(code, locale)) },
                    modifier = Modifier.testTag(CalendarTags.weekday(code)),
                )
            }
        }
    }
    Text(stringResource(R.string.calendar_repeatEnds), style = MaterialTheme.typography.labelLarge)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.testTag(CalendarTags.EDIT_ENDS)) {
        FilterChip(rule.end == RepeatEnd.Never, { model.setRepeat(rule.copy(end = RepeatEnd.Never)) }, label = { Text(stringResource(R.string.native_calendar_endsNever)) }, modifier = Modifier.testTag(CalendarTags.EDIT_ENDS + ".never"))
        FilterChip(rule.end is RepeatEnd.Until, onUntil, modifier = Modifier.testTag(CalendarTags.EDIT_ENDS + ".on"), label = {
            Text(stringResource(R.string.native_calendar_endsOn) + ((rule.end as? RepeatEnd.Until)?.let { " " + dateLabel(it.date, locale) } ?: ""))
        })
        FilterChip(rule.end is RepeatEnd.Count, { model.setRepeat(rule.copy(end = RepeatEnd.Count((rule.end as? RepeatEnd.Count)?.count ?: 10))) }, label = { Text(stringResource(R.string.native_calendar_endsAfter)) }, modifier = Modifier.testTag(CalendarTags.EDIT_ENDS + ".after"))
    }
    (rule.end as? RepeatEnd.Count)?.let { end ->
        OutlinedTextField(
            end.count.toString(),
            { v -> v.toIntOrNull()?.takeIf { it in 1..999 }?.let { model.setRepeat(rule.copy(end = RepeatEnd.Count(it))) } },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            modifier = Modifier.width(96.dp),
        )
    }
}

@Composable
private fun FindTime(state: FindTimeState, zone: String, locale: java.util.Locale, pick: (Long, Long) -> Unit, onAllow: () -> Unit) {
    when (state) {
        FindTimeState.Idle -> Unit
        FindTimeState.Loading -> Text(stringResource(R.string.calendar_findTimeLoading), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag(CalendarTags.FIND_TIME))
        is FindTimeState.Failed -> Text(stringResource(R.string.calendar_findTimeError, state.message), color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(CalendarTags.FIND_TIME))
        is FindTimeState.Found -> Column(Modifier.testTag(CalendarTags.FIND_TIME), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val r = state.result
            if (r.slots.isEmpty()) {
                Text(stringResource(R.string.calendar_findTimeNone), color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                Text(stringResource(R.string.calendar_findTimeSlots), style = MaterialTheme.typography.titleSmall)
                r.slots.forEachIndexed { i, slot ->
                    val s = slot.startMs ?: return@forEachIndexed
                    val e = slot.endMs ?: return@forEachIndexed
                    TextButton(onClick = { pick(s, e) }, modifier = Modifier.testTag(CalendarTags.slot(i))) {
                        Text(rangeLabel(s, e, false, null, null, zone, locale, ""))
                    }
                }
            }
            if (r.consent?.needed == true) {
                Text(stringResource(R.string.calendar_findTimeConsent), color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = onAllow, modifier = Modifier.testTag(CalendarTags.FIND_TIME + ".allow")) { Text(stringResource(R.string.calendar_findTimeAllow)) }
            }
            if (r.noAccount) Text(stringResource(R.string.calendar_findTimeNoAccount), color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (r.unknownEmails.isNotEmpty()) Text(stringResource(R.string.calendar_findTimeUnknown, r.unknownEmails.joinToString(", ")), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** Date and time pickers in the app's lock-aware sheet. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PickerSheet(p: Picking, state: EditState, model: EditModel, close: () -> Unit) {
    val form = state.form
    LiaisonBottomSheet(onDismissRequest = close) {
        when (p) {
            Picking.START_TIME, Picking.END_TIME -> {
                val w = if (p == Picking.START_TIME) form.start else form.end
                val picker = rememberTimePickerState(w.hour, w.minute, android.text.format.DateFormat.is24HourFormat(androidx.compose.ui.platform.LocalContext.current))
                TimePicker(picker, modifier = Modifier.padding(16.dp))
                TextButton(modifier = Modifier.testTag(CalendarTags.EDIT + ".pickerDone"), onClick = {
                    val next = WallTime.of(w.date, picker.hour, picker.minute)
                    model.edit { if (p == Picking.START_TIME) it.withStart(next) else it.copy(end = next) }
                    close()
                }, ) { Text(stringResource(R.string.native_calendar_done)) }
            }
            else -> {
                val current = when (p) {
                    Picking.START_DATE -> if (form.allDay) form.startDate else form.start.date
                    Picking.END_DATE -> if (form.allDay) form.endDate else form.end.date
                    else -> (state.repeat?.end as? RepeatEnd.Until)?.date ?: form.startDate.plusMonths(1)
                }
                // The picker works in UTC midnights: a date, never shifted by the device's zone.
                val picker = rememberDatePickerState(initialSelectedDateMillis = current.epochDay * 86_400_000L)
                DatePicker(picker)
                TextButton(modifier = Modifier.testTag(CalendarTags.EDIT + ".pickerDone"), onClick = {
                    picker.selectedDateMillis?.let { ms ->
                        val d = CivilDate.ofEpochDay(ms / 86_400_000L)
                        when (p) {
                            Picking.START_DATE -> model.edit { f ->
                                if (f.allDay) f.copy(startDate = d, endDate = maxOf(d, f.endDate.plusDays(d.epochDay - f.startDate.epochDay)))
                                else f.withStart(WallTime.of(d, f.start.hour, f.start.minute))
                            }
                            Picking.END_DATE -> model.edit { f -> if (f.allDay) f.copy(endDate = d) else f.copy(end = WallTime.of(d, f.end.hour, f.end.minute)) }
                            else -> state.repeat?.let { r -> model.setRepeat(r.copy(end = RepeatEnd.Until(d))) }
                        }
                    }
                    close()
                }, ) { Text(stringResource(R.string.native_calendar_done)) }
            }
        }
    }
}
