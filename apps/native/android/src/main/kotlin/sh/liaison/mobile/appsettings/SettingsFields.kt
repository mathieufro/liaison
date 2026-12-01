// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.appsettings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.appsettings.DatesValue
import sh.liaison.core.appsettings.DurationUnit
import sh.liaison.core.appsettings.DurationValue
import sh.liaison.core.appsettings.FieldProblem
import sh.liaison.core.appsettings.FieldState
import sh.liaison.core.appsettings.FieldStatus
import sh.liaison.core.appsettings.ListRowForm
import sh.liaison.core.appsettings.SettingsField
import sh.liaison.core.appsettings.SettingsFieldType
import sh.liaison.core.appsettings.SettingsReadError
import sh.liaison.core.appsettings.SettingsValues
import sh.liaison.core.appsettings.TimeWindow
import sh.liaison.core.appsettings.ToolOption
import sh.liaison.core.appsettings.ToolOutcome
import sh.liaison.core.appsettings.WeekDay
import sh.liaison.core.appsettings.WeeklySchedule
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonDatePickerDialog
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu

/**
 * How the field controls below behave: on a settings page each saves itself when it loses
 * focus (or on Done); in a list row's form ([live]) every change reaches its form at once, which
 * sends nothing until Create. [tagPrefix] keeps the form's test tags apart from the page's.
 */
data class FieldForm(val live: Boolean, val tagPrefix: String)

val LocalFieldForm = staticCompositionLocalOf { FieldForm(live = false, tagPrefix = "settings-input-") }

/** A control's test tag (the page's `settings-input-<key>`, or its form's). */
@Composable
fun inputTag(key: String): String = LocalFieldForm.current.tagPrefix + key

/**
 * One declared field that saves itself (web FieldBlock): its label, the control for its
 * type, its help, and its state beside it: Saving…, Saved, Waiting for approval, or Not
 * saved with the server's message and Retry. A value that could not be read disables the
 * control and says why.
 */
@Composable
fun FieldBlockView(
    field: SettingsField,
    value: JsonElement,
    state: FieldState,
    readError: SettingsReadError?,
    enabled: Boolean,
    backend: SettingsBackend?,
    onCommit: (JsonElement) -> Unit,
    onRetry: () -> Unit,
) {
    val label = settingsText(field.label)
    val disabled = !enabled || readError != null
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (field.type == SettingsFieldType.TOGGLE) {
            val on = SettingsValues.toggle(value)
            Row(
                Modifier.fillMaxWidth().clickable(enabled = !disabled) { onCommit(JsonPrimitive(!on)) }.testTag("${inputTag(field.key)}-row"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(label, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                Switch(
                    checked = on,
                    onCheckedChange = { onCommit(JsonPrimitive(it)) },
                    enabled = !disabled,
                    modifier = Modifier.testTag(inputTag(field.key)).semantics { contentDescription = label },
                )
            }
        } else {
            Text(label, style = MaterialTheme.typography.bodyLarge)
            FieldControl(field, value, disabled, backend, onCommit)
        }
        field.help?.let { Text(settingsText(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        FieldStatusLine(field.key, state, readError, onRetry)
    }
}

@Composable
fun FieldStatusLine(key: String, state: FieldState, readError: SettingsReadError?, onRetry: () -> Unit) {
    val text = when {
        readError?.isPending == true -> stringResource(R.string.kernel_settingsPage_waitingApproval)
        readError != null -> stringResource(R.string.kernel_settingsPage_fieldUnavailable, readError.message)
        state.status == FieldStatus.SAVING -> stringResource(R.string.kernel_settingsPage_saving)
        state.status == FieldStatus.SAVED -> stringResource(R.string.kernel_settingsPage_saved)
        state.status == FieldStatus.PENDING -> stringResource(R.string.kernel_settingsPage_waitingApproval)
        state.status == FieldStatus.FAILED -> state.error?.let { stringResource(R.string.native_appSettings_saveFailed, it) }
            ?: stringResource(R.string.native_appSettings_notSavedOffline)
        else -> null
    } ?: return
    val failed = state.status == FieldStatus.FAILED && readError == null
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            text,
            style = MaterialTheme.typography.labelMedium,
            color = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f, fill = false).testTag(SettingsTags.status(key)).semantics { liveRegion = LiveRegionMode.Polite },
        )
        if (failed) {
            TextButton(onClick = onRetry, modifier = Modifier.testTag(SettingsTags.retry(key))) { Text(stringResource(R.string.kernel_settingsPage_retry)) }
        }
    }
}

@Composable
private fun FieldControl(field: SettingsField, value: JsonElement, disabled: Boolean, backend: SettingsBackend?, onCommit: (JsonElement) -> Unit) {
    when (field.type) {
        SettingsFieldType.TEXT, SettingsFieldType.URL, SettingsFieldType.EMAIL, SettingsFieldType.TEXTAREA ->
            TextControl(field, SettingsValues.text(value), disabled, onCommit)
        SettingsFieldType.DATE -> DateControl(field, value, disabled, onCommit)
        SettingsFieldType.NUMBER -> NumberControl(field, value, disabled, onCommit)
        SettingsFieldType.DURATION -> DurationControl(field, value, disabled, onCommit)
        SettingsFieldType.SELECT -> SelectControl(field, value, disabled, backend, onCommit)
        SettingsFieldType.MULTISELECT -> MultiSelectControl(field, value, disabled, backend, onCommit)
        SettingsFieldType.DATES -> DatesControl(field, value, disabled, onCommit)
        SettingsFieldType.SCHEDULE -> ScheduleControl(field, value, disabled, onCommit)
        SettingsFieldType.TOGGLE -> Unit
    }
}

/** The message for a value the server would refuse; null when it is fine. */
@Composable
fun problemText(field: SettingsField, problem: FieldProblem?): String? = when (problem) {
    null -> null
    FieldProblem.REQUIRED -> stringResource(R.string.native_appSettings_problemRequired)
    FieldProblem.NOT_A_NUMBER -> stringResource(R.string.native_appSettings_problemNumber)
    FieldProblem.TOO_SMALL -> stringResource(R.string.native_appSettings_problemTooSmall, plainNumber(field.validation?.min))
    FieldProblem.TOO_LARGE -> stringResource(R.string.native_appSettings_problemTooLarge, plainNumber(field.validation?.max))
    FieldProblem.PATTERN -> stringResource(R.string.native_appSettings_problemPattern)
    FieldProblem.BAD_TIME -> stringResource(R.string.native_appSettings_problemTime)
}

private fun plainNumber(d: Double?): String = when {
    d == null -> ""
    d == kotlin.math.floor(d) -> d.toLong().toString()
    else -> d.toString()
}

/** A typed value saved when the field loses focus or on Done (web: on blur). */
@Composable
private fun TextControl(field: SettingsField, stored: String, disabled: Boolean, onCommit: (JsonElement) -> Unit) {
    val name = settingsText(field.label)
    val live = LocalFieldForm.current.live
    var draft by rememberSaveable(field.key, if (live) null else stored) { mutableStateOf(stored) }
    var focused by remember { mutableStateOf(false) }
    val multiline = field.type == SettingsFieldType.TEXTAREA
    val problem = problemText(field, SettingsValues.problem(field, JsonPrimitive(draft)))
    fun commit() {
        if (draft != stored && problem == null) onCommit(JsonPrimitive(draft))
    }
    OutlinedTextField(
        value = draft,
        onValueChange = {
            draft = it
            if (live) onCommit(JsonPrimitive(it))
        },
        enabled = !disabled,
        singleLine = !multiline,
        minLines = if (multiline) 3 else 1,
        isError = problem != null,
        supportingText = problem?.let { { Text(it, modifier = Modifier.testTag(SettingsTags.problem(field.key))) } },
        keyboardOptions = KeyboardOptions(
            keyboardType = when (field.type) {
                SettingsFieldType.URL -> KeyboardType.Uri
                SettingsFieldType.EMAIL -> KeyboardType.Email
                else -> KeyboardType.Text
            },
            imeAction = if (multiline) ImeAction.Default else ImeAction.Done,
        ),
        keyboardActions = KeyboardActions(onDone = { commit() }),
        modifier = Modifier.fillMaxWidth().testTag(inputTag(field.key)).semantics { contentDescription = name }.onFocusChanged {
            if (focused && !it.isFocused) commit()
            focused = it.isFocused
        },
    )
}

@Composable
private fun NumberControl(field: SettingsField, value: JsonElement, disabled: Boolean, onCommit: (JsonElement) -> Unit) {
    val name = settingsText(field.label)
    val stored = SettingsValues.number(value)
    val live = LocalFieldForm.current.live
    var draft by rememberSaveable(field.key, if (live) null else stored) { mutableStateOf(stored) }
    var focused by remember { mutableStateOf(false) }
    val typed = SettingsValues.numberValue(draft)
    val problem = if (draft.isBlank() && field.validation?.required != true) null else problemText(field, SettingsValues.problem(field, typed))
    fun commit() {
        if (draft != stored && problem == null) onCommit(typed)
    }
    OutlinedTextField(
        value = draft,
        onValueChange = {
            draft = it
            if (live) onCommit(SettingsValues.numberValue(it))
        },
        enabled = !disabled,
        singleLine = true,
        isError = problem != null,
        supportingText = problem?.let { { Text(it, modifier = Modifier.testTag(SettingsTags.problem(field.key))) } },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { commit() }),
        modifier = Modifier.fillMaxWidth().testTag(inputTag(field.key)).semantics { contentDescription = name }.onFocusChanged {
            if (focused && !it.isFocused) commit()
            focused = it.isFocused
        },
    )
}

/**
 * A day, `yyyy-MM-dd`, picked on the calendar (never typed: a free text box would send any
 * form). The button reads the day in the reader's own format; "Choose…" when none is set.
 */
@Composable
private fun DateControl(field: SettingsField, value: JsonElement, disabled: Boolean, onCommit: (JsonElement) -> Unit) {
    val name = settingsText(field.label)
    val iso = SettingsValues.text(value).takeIf { ListRowForm.isIsoDate(it) }
    val day = iso?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
    var picking by remember { mutableStateOf(false) }
    val tag = inputTag(field.key)
    OutlinedButton(
        onClick = { picking = true },
        enabled = !disabled,
        modifier = Modifier.testTag(tag).semantics { stateDescription = name },
    ) {
        Text(day?.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)) ?: stringResource(R.string.kernel_settingsPage_choose))
    }
    if (picking) {
        LiaisonDatePickerDialog(
            // The calendar opens on the field's day, else on today.
            initialUtcMillis = (day ?: LocalDate.now()).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
            confirmLabel = stringResource(R.string.kernel_settingsPage_done),
            dismissLabel = stringResource(R.string.kernel_settingsPage_cancel),
            testTag = "$tag-picker",
            onDismissRequest = { picking = false },
        ) { millis ->
            picking = false
            onCommit(JsonPrimitive(Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).toLocalDate().toString()))
        }
    }
}

/** Seconds, typed as a count of minutes, hours or days (web DurationControl). */
@Composable
private fun DurationControl(field: SettingsField, value: JsonElement, disabled: Boolean, onCommit: (JsonElement) -> Unit) {
    val name = settingsText(field.label)
    var unit by rememberSaveable(field.key) { mutableStateOf(DurationValue.unitOf(value)) }
    val stored = DurationValue.count(value, unit)
    val live = LocalFieldForm.current.live
    var draft by rememberSaveable(field.key, if (live) null else stored) { mutableStateOf(stored) }
    var focused by remember { mutableStateOf(false) }
    val problem = problemText(field, SettingsValues.problem(field, DurationValue.toValue(draft, unit)))
    fun commit(u: DurationUnit) {
        if ((draft != stored || u != unit) && problem == null && draft.isNotBlank()) onCommit(DurationValue.toValue(draft, u))
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
        OutlinedTextField(
            value = draft,
            onValueChange = {
                draft = it
                if (live) onCommit(DurationValue.toValue(it, unit))
            },
            enabled = !disabled,
            singleLine = true,
            isError = problem != null,
            supportingText = problem?.let { { Text(it, modifier = Modifier.testTag(SettingsTags.problem(field.key))) } },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { commit(unit) }),
            modifier = Modifier.weight(1f).testTag(inputTag(field.key)).semantics { contentDescription = name }.onFocusChanged {
                if (focused && !it.isFocused) commit(unit)
                focused = it.isFocused
            },
        )
        val units = DurationUnit.entries.map { it.wire to unitLabel(it) }
        Picker(
            current = unit.wire,
            choices = units,
            enabled = !disabled,
            testTag = "${inputTag(field.key)}-unit",
            label = stringResource(R.string.kernel_settingsPage_durationUnit),
        ) { picked ->
            val next = DurationUnit.entries.first { it.wire == picked }
            commit(next)
            unit = next
        }
    }
}

@Composable
private fun unitLabel(u: DurationUnit): String = when (u) {
    DurationUnit.MINUTES -> stringResource(R.string.kernel_settingsPage_unit_minutes)
    DurationUnit.HOURS -> stringResource(R.string.kernel_settingsPage_unit_hours)
    DurationUnit.DAYS -> stringResource(R.string.kernel_settingsPage_unit_days)
}

/** The choices of a select: declared, or read once from its options tool. */
@Composable
private fun rememberChoices(field: SettingsField, backend: SettingsBackend?): List<ToolOption> {
    var answer by remember(field.key) { mutableStateOf<JsonElement?>(null) }
    val tool = field.optionsTool
    if (field.options.isEmpty() && tool != null && backend != null) {
        LaunchedEffect(field.key, tool) {
            val out = backend.run(tool)
            if (out is ToolOutcome.Ok) answer = out.data
        }
    }
    val choices = SettingsValues.choices(field, answer)
    return choices.map { o -> field.options.firstOrNull { it.valueText == o.valueText }?.let { ToolOption(o.value, settingsText(it.label)) } ?: o }
}

@Composable
private fun SelectControl(field: SettingsField, value: JsonElement, disabled: Boolean, backend: SettingsBackend?, onCommit: (JsonElement) -> Unit) {
    val choices = rememberChoices(field, backend)
    val current = (value as? JsonPrimitive)?.takeIf { it !is kotlinx.serialization.json.JsonNull }?.content
    Picker(
        current = current,
        choices = choices.map { it.valueText to it.label },
        enabled = !disabled,
        testTag = inputTag(field.key),
        label = settingsText(field.label),
    ) { picked -> onCommit(SettingsValues.choiceValue(choices, picked)) }
}

@Composable
private fun MultiSelectControl(field: SettingsField, value: JsonElement, disabled: Boolean, backend: SettingsBackend?, onCommit: (JsonElement) -> Unit) {
    val choices = rememberChoices(field, backend)
    val chosen = SettingsValues.multi(value)
    Column(Modifier.testTag(inputTag(field.key))) {
        for (c in choices) {
            val on = c.valueText in chosen
            Row(
                Modifier.fillMaxWidth().clickable(enabled = !disabled) {
                    val next = if (on) chosen - c.valueText else chosen + c.valueText
                    onCommit(JsonArray(choices.filter { it.valueText in next }.map { it.value }))
                }.testTag("${inputTag(field.key)}-option-${c.valueText}"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(checked = on, onCheckedChange = null, enabled = !disabled)
                Text(c.label, modifier = Modifier.padding(start = 8.dp))
            }
        }
    }
}

/** Named dates (holidays): a row per date with Remove, and an add row (web DatesControl). */
@Composable
private fun DatesControl(field: SettingsField, value: JsonElement, disabled: Boolean, onCommit: (JsonElement) -> Unit) {
    val list = DatesValue.of(value)
    var newDate by rememberSaveable(field.key) { mutableStateOf("") }
    var newLabel by rememberSaveable(field.key) { mutableStateOf("") }
    val tag = inputTag(field.key)
    Column(Modifier.testTag(tag), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (list.isEmpty()) {
            Text(stringResource(R.string.kernel_settingsPage_noDates), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        list.forEachIndexed { i, d ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(d.label)
                    Text(d.date, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                TextButton(
                    onClick = { onCommit(DatesValue.toJson(list.filterIndexed { j, _ -> j != i })) },
                    enabled = !disabled,
                    modifier = Modifier.testTag("$tag-remove-$i"),
                ) { Text(stringResource(R.string.kernel_settingsPage_remove)) }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            OutlinedTextField(
                value = newDate,
                onValueChange = { newDate = it },
                enabled = !disabled,
                singleLine = true,
                label = { Text(stringResource(R.string.kernel_settingsPage_newDate)) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                modifier = Modifier.testTag("$tag-new-date"),
            )
            OutlinedTextField(
                value = newLabel,
                onValueChange = { newLabel = it },
                enabled = !disabled,
                singleLine = true,
                label = { Text(stringResource(R.string.kernel_settingsPage_newDateLabel)) },
                modifier = Modifier.testTag("$tag-new-label"),
            )
            val added = DatesValue.adding(list, newDate.trim(), newLabel)
            OutlinedButton(
                onClick = {
                    if (added != null) {
                        onCommit(DatesValue.toJson(added))
                        newDate = ""
                        newLabel = ""
                    }
                },
                enabled = !disabled && added != null,
                modifier = Modifier.testTag("$tag-add"),
            ) { Text(stringResource(R.string.kernel_settingsPage_add)) }
        }
    }
}

/** Weekly hours: per day open or closed, with its opening window (web ScheduleControl). */
@Composable
private fun ScheduleControl(field: SettingsField, value: JsonElement, disabled: Boolean, onCommit: (JsonElement) -> Unit) {
    val weekly = WeeklySchedule.of(value)
    val tag = inputTag(field.key)
    Column(Modifier.testTag(tag), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (day in WeekDay.entries) {
            val open = weekly.isOpen(day)
            val dayName = dayLabel(day)
            Column(Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(dayName, modifier = Modifier.weight(1f))
                    val closed = stringResource(R.string.kernel_settingsPage_closed)
                    if (!open) Text(closed, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Switch(
                        checked = open,
                        onCheckedChange = { onCommit(weekly.withOpen(day, it).toJson()) },
                        enabled = !disabled,
                        modifier = Modifier.padding(start = 8.dp).testTag("$tag-${day.wire}").semantics { contentDescription = dayName },
                    )
                }
                if (open) {
                    val w = weekly.windows(day).first()
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TimeField(stringResource(R.string.kernel_settingsPage_opens), w.opens, disabled, "$tag-${day.wire}-opens", Modifier.weight(1f)) {
                            onCommit(weekly.withWindow(day, TimeWindow(it, w.closes)).toJson())
                        }
                        TimeField(stringResource(R.string.kernel_settingsPage_closes), w.closes, disabled, "$tag-${day.wire}-closes", Modifier.weight(1f)) {
                            onCommit(weekly.withWindow(day, TimeWindow(w.opens, it)).toJson())
                        }
                    }
                }
            }
        }
    }
}

/** An HH:MM time, saved when it is one. */
@Composable
private fun TimeField(label: String, stored: String, disabled: Boolean, testTag: String, modifier: Modifier, onCommit: (String) -> Unit) {
    var draft by rememberSaveable(testTag, stored) { mutableStateOf(stored) }
    var focused by remember { mutableStateOf(false) }
    val bad = !WeeklySchedule.isTime(draft)
    fun commit() {
        if (!bad && draft != stored) onCommit(draft)
    }
    OutlinedTextField(
        value = draft,
        onValueChange = { draft = it },
        label = { Text(label) },
        enabled = !disabled,
        singleLine = true,
        isError = bad,
        supportingText = if (bad) {
            { Text(stringResource(R.string.native_appSettings_problemTime)) }
        } else {
            null
        },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { commit() }),
        modifier = modifier.testTag(testTag).onFocusChanged {
            if (focused && !it.isFocused) commit()
            focused = it.isFocused
        },
    )
}

@Composable
private fun dayLabel(d: WeekDay): String = when (d) {
    WeekDay.MON -> stringResource(R.string.kernel_settingsPage_day_mon)
    WeekDay.TUE -> stringResource(R.string.kernel_settingsPage_day_tue)
    WeekDay.WED -> stringResource(R.string.kernel_settingsPage_day_wed)
    WeekDay.THU -> stringResource(R.string.kernel_settingsPage_day_thu)
    WeekDay.FRI -> stringResource(R.string.kernel_settingsPage_day_fri)
    WeekDay.SAT -> stringResource(R.string.kernel_settingsPage_day_sat)
    WeekDay.SUN -> stringResource(R.string.kernel_settingsPage_day_sun)
}

/** A choice among [choices] (value to label) in the app's dropdown; "Choose…" when none is set. */
@Composable
fun Picker(
    current: String?,
    choices: List<Pair<String, String>>,
    enabled: Boolean,
    testTag: String,
    label: String,
    modifier: Modifier = Modifier,
    onPick: (String) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val shown = choices.firstOrNull { it.first == current }?.second ?: current ?: stringResource(R.string.kernel_settingsPage_choose)
    Box(modifier) {
        OutlinedButton(
            onClick = { open = true },
            enabled = enabled,
            modifier = Modifier.testTag(testTag).semantics { stateDescription = label },
        ) { Text(shown) }
        LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            for ((value, text) in choices) {
                DropdownMenuItem(
                    text = { Text(text) },
                    onClick = {
                        open = false
                        if (value != current) onPick(value)
                    },
                    modifier = Modifier.testTag("$testTag-option-$value"),
                )
            }
        }
    }
}
