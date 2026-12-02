// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.agents.MemoryProblem
import sh.liaison.core.agents.RoutineDraft
import sh.liaison.core.agents.RoutineProblem
import sh.liaison.core.agents.RoutineSchedule
import sh.liaison.core.agents.RoutineStatus
import sh.liaison.core.agents.RoutineTrigger
import sh.liaison.core.agents.SchedulePreset
import sh.liaison.core.agents.SkillProblem
import sh.liaison.core.agents.routineEventGroups
import sh.liaison.core.contract.GetRoutineRunTranscriptData
import sh.liaison.core.contract.ListMemoriesDataItemType
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader

// ---- routine -------------------------------------------------------------------------------

class RoutineActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onRunNow: () -> Unit,
    val onEnabled: (Boolean) -> Unit,
    val onEdit: () -> Unit,
    val onDelete: () -> Unit,
    val onOpenRun: (runId: String) -> Unit,
    val onOpenThread: (String) -> Unit,
    val onOlder: () -> Unit,
)

/**
 * A routine: what it does, when, its status (the worker's reason when stopped; no top-up link
 * next to a no-credits status, S14), On / Off, Run now, Edit, Delete (one confirm naming it),
 * and its runs, paged by the oldest.
 */
@Composable
fun RoutineScreen(state: RoutineState, offline: Boolean, canWrite: Boolean, actions: RoutineActions) {
    val r = state.routine.value
    var deleting by remember { mutableStateOf(false) }
    val now = LocalAgentsClock.current()
    AgentScaffold(r?.let { it.title?.takeIf { t -> t.isNotBlank() } ?: it.name } ?: stringResource(R.string.kernel_agents_tabRoutines), AgentTags.ROUTINE, offline, state.routine.stale, actions.onBack) {
        when {
            r == null && state.routine.problem != null -> when (state.routine.problem) {
                AgentProblem.GONE -> ErrorState(stringResource(R.string.kernel_agentForms_routineNotFound), testTag = AgentTags.ROUTINE_FAILED)
                else -> ProblemState(state.routine.problem, actions.onRetry, AgentTags.ROUTINE_FAILED)
            }
            r == null -> Skeleton("agents.routine.loading", 5)
            else -> LazyColumn(Modifier.fillMaxSize()) {
                item(key = "head") {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(scheduleText(RoutineSchedule.text(r.kind, r.cron, r.runAt, r.event)), style = MaterialTheme.typography.titleSmall)
                        if (r.description.isNotBlank()) Text(r.description)
                        val stopped = r.status != "active"
                        Text(
                            if (stopped) RoutineStatus.stoppedReason(r.lastRunError) ?: routineStatusText(r.status) else routineStatusText(r.status),
                            style = MaterialTheme.typography.bodySmall,
                            color = if (stopped && r.status != "completed") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.testTag("agents.routine.status"),
                        )
                        if (r.status == "completed") Text(stringResource(R.string.kernel_agentForms_completedBanner), style = MaterialTheme.typography.bodySmall)
                        if (canWrite && r.canWrite) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(stringResource(if (r.enabled) R.string.kernel_agents_on else R.string.kernel_agents_off), Modifier.weight(1f))
                                Switch(r.enabled, actions.onEnabled, enabled = !state.busy && r.status != "completed", modifier = Modifier.testTag(AgentTags.ROUTINE_SWITCH).semantics { contentDescription = r.name })
                            }
                            val blocker = when {
                                r.status == "completed" -> R.string.kernel_agentForms_runNowCompleted
                                !r.enabled -> R.string.kernel_agentForms_runNowOff
                                r.status != "active" -> R.string.kernel_agentForms_runNowPaused
                                else -> null
                            }
                            PrimaryButton(
                                stringResource(if (state.running) R.string.kernel_agentForms_queuing else R.string.kernel_agentForms_runNow),
                                actions.onRunNow,
                                enabled = blocker == null && !state.running,
                                testTag = AgentTags.RUN_NOW,
                            )
                            blocker?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                SecondaryButton(stringResource(R.string.kernel_agentForms_edit), actions.onEdit, testTag = AgentTags.ROUTINE_EDIT)
                                SecondaryButton(stringResource(R.string.kernel_agentForms_delete), { deleting = true }, enabled = !state.busy, testTag = AgentTags.ROUTINE_DELETE)
                            }
                        }
                        r.outputThreadId?.let { t -> TextButton(onClick = { actions.onOpenThread(t) }, modifier = Modifier.testTag("agents.routine.outputThread")) { Text(stringResource(R.string.kernel_agentForms_openOutputThread)) } }
                    }
                }
                item(key = "prompt-h") { SectionHeader(stringResource(R.string.kernel_agentForms_prompt)) }
                item(key = "prompt") { Text(r.prompt, Modifier.padding(horizontal = 16.dp)) }
                if (r.scopes.isNotEmpty()) {
                    item(key = "scopes-h") { SectionHeader(stringResource(R.string.kernel_agentForms_scopes)) }
                    item(key = "scopes") { Text(r.scopes.joinToString("\n"), Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall) }
                }
                item(key = "runs-h") { SectionHeader(stringResource(R.string.kernel_agentForms_runHistory)) }
                val runs = state.runs.value
                when {
                    runs == null && state.runs.problem != null -> item(key = "runs-fail") { ProblemState(state.runs.problem, actions.onRetry) }
                    runs == null -> item(key = "runs-load") { Skeleton("agents.runs.loading", 3) }
                    runs.isEmpty() -> item(key = "runs-none") { Text(stringResource(R.string.kernel_agentForms_noRuns), Modifier.padding(16.dp).testTag(AgentTags.RUNS_EMPTY), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    else -> {
                        items(runs, key = { it.id }) { run ->
                            ListRow(
                                runStatusText(run.status),
                                supporting = run.summary ?: run.error,
                                overline = run.triggerLabel,
                                meta = relativeIso(run.ranAt, now),
                                onClick = if (run.hasTranscript) ({ actions.onOpenRun(run.id) }) else null,
                                testTag = AgentTags.run(run.id),
                            )
                        }
                        if (state.hasMore) item(key = "older") {
                            Column(Modifier.padding(16.dp)) {
                                if (state.olderFailed) Text(stringResource(R.string.kernel_agentForms_olderRunsFailed), color = MaterialTheme.colorScheme.error)
                                SecondaryButton(stringResource(R.string.kernel_agentForms_olderRuns), actions.onOlder, enabled = !state.loadingOlder, testTag = AgentTags.OLDER_RUNS)
                            }
                        }
                    }
                }
            }
        }
    }
    if (deleting && r != null) {
        Confirm(stringResource(R.string.native_agents_deleteRoutineTitle, r.title?.takeIf { it.isNotBlank() } ?: r.name), stringResource(R.string.kernel_agentForms_delete), actions.onDelete, { deleting = false })
    }
}

/** One run's transcript: its messages in order (agents' messages read as the agent's). */
@Composable
fun RunScreen(title: String, state: Loaded<GetRoutineRunTranscriptData>, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit) {
    AgentScaffold(title, AgentTags.RUN, offline, false, onBack) {
        val t = state.value
        when {
            t == null && state.problem != null -> ErrorState(stringResource(R.string.kernel_agentForms_runTranscriptFailed), onRetry = onRetry, testTag = AgentTags.TAB_FAILED)
            t == null -> Skeleton("agents.run.loading", 5)
            t.messages.isEmpty() -> Text(stringResource(R.string.kernel_agentForms_runNoTranscript), Modifier.padding(16.dp))
            else -> LazyColumn(Modifier.fillMaxSize()) {
                item(key = "status") { Text(runStatusText(t.run.status), Modifier.padding(16.dp), style = MaterialTheme.typography.titleSmall) }
                t.run.error?.let { e -> item(key = "err") { Text(e, Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.error) } }
                items(t.messages, key = { it.id }) { m ->
                    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                        Text(m.authorName?.let { agentName(it) } ?: m.authorType, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                        Text(m.content.orEmpty())
                    }
                }
            }
        }
    }
}

// ---- routine form --------------------------------------------------------------------------

@Composable
private fun routineProblemText(p: RoutineProblem): String = when (p) {
    RoutineProblem.NAME -> stringResource(R.string.kernel_agentForms_nameInvalid)
    RoutineProblem.DESCRIPTION -> stringResource(R.string.kernel_agentForms_descriptionRequired)
    RoutineProblem.PROMPT -> stringResource(R.string.kernel_agentForms_promptRequired)
    RoutineProblem.SCHEDULE -> stringResource(R.string.kernel_agentForms_cronExpression)
    RoutineProblem.TIME -> stringResource(R.string.kernel_agentForms_dateInvalid)
    RoutineProblem.EVENT -> stringResource(R.string.kernel_agentForms_eventRequired)
}

/**
 * New / Edit routine as a pushed full screen (cognitive work, never a popup): name, description,
 * instructions, trigger (schedule presets, once, an event), scopes, approver, model and
 * reasoning. Save sends exactly the form.
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun RoutineFormScreen(state: RoutineFormState, offline: Boolean, isNew: Boolean, onBack: () -> Unit, onEdit: (RoutineDraft) -> Unit, onSave: () -> Unit) {
    val d = state.draft
    AgentScaffold(stringResource(if (isNew) R.string.kernel_agents_newRoutine else R.string.kernel_agentForms_edit), AgentTags.FORM, offline, false, onBack) {
        when {
            state.loading -> Skeleton("agents.form.loading", 5)
            state.problem != null -> ErrorState(stringResource(R.string.kernel_agentForms_routineNotFound), testTag = AgentTags.TAB_FAILED)
            else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (state.shown.isNotEmpty()) {
                    Column(Modifier.testTag(AgentTags.FORM_ERRORS)) { state.shown.forEach { Text(routineProblemText(it), color = MaterialTheme.colorScheme.error) } }
                }
                OutlinedTextField(d.name, { onEdit(d.copy(name = it)) }, label = { Text(stringResource(R.string.kernel_agents_fieldName)) }, placeholder = { Text(stringResource(R.string.kernel_agentUi_routineNamePlaceholder)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("agents.form.name"))
                OutlinedTextField(d.description, { onEdit(d.copy(description = it)) }, label = { Text(stringResource(R.string.kernel_agents_fieldDescription)) }, modifier = Modifier.fillMaxWidth().testTag("agents.form.description"))
                OutlinedTextField(d.prompt, { onEdit(d.copy(prompt = it)) }, label = { Text(stringResource(R.string.kernel_agentForms_prompt)) }, placeholder = { Text(stringResource(R.string.kernel_agentForms_routinePromptPlaceholder)) }, minLines = 4, modifier = Modifier.fillMaxWidth().testTag("agents.form.prompt"))
                SectionHeader(stringResource(R.string.kernel_agentForms_trigger))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(d.trigger == RoutineTrigger.SCHEDULE, { onEdit(d.copy(trigger = RoutineTrigger.SCHEDULE)) }, label = { Text(stringResource(R.string.kernel_agentForms_recurring)) }, modifier = Modifier.testTag("agents.form.chip1"))
                    FilterChip(d.trigger == RoutineTrigger.ONCE, { onEdit(d.copy(trigger = RoutineTrigger.ONCE)) }, label = { Text(stringResource(R.string.kernel_agentForms_oneShot)) }, modifier = Modifier.testTag("agents.form.chip2"))
                    FilterChip(d.trigger == RoutineTrigger.EVENT, { onEdit(d.copy(trigger = RoutineTrigger.EVENT)) }, label = { Text(stringResource(R.string.kernel_agentForms_onEvent)) }, modifier = Modifier.testTag("agents.form.chip3"))
                }
                when (d.trigger) {
                    RoutineTrigger.SCHEDULE -> {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            listOf(
                                SchedulePreset.DAILY to R.string.kernel_agentForms_presetDaily,
                                SchedulePreset.WEEKDAYS to R.string.kernel_agentForms_presetWeekdays,
                                SchedulePreset.WEEKLY to R.string.kernel_agentForms_presetWeekly,
                                SchedulePreset.MONTHLY to R.string.kernel_agentForms_presetMonthly,
                                SchedulePreset.CUSTOM to R.string.kernel_agentForms_presetCustom,
                            ).forEach { (p, label) -> FilterChip(d.preset == p, { onEdit(d.copy(preset = p)) }, label = { Text(stringResource(label)) }, modifier = Modifier.testTag("agents.form.chip4")) }
                        }
                        if (d.preset == SchedulePreset.CUSTOM) {
                            OutlinedTextField(d.customCron, { onEdit(d.copy(customCron = it)) }, label = { Text(stringResource(R.string.kernel_agentForms_cronExpression)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("agents.form.cron"))
                        } else {
                            OutlinedTextField(d.time, { onEdit(d.copy(time = it)) }, label = { Text(stringResource(R.string.kernel_agentUi_at)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("agents.form.time"))
                        }
                        if (d.preset == SchedulePreset.WEEKLY) {
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                listOf(1 to R.string.kernel_agentForms_dayMon, 2 to R.string.kernel_agentForms_dayTue, 3 to R.string.kernel_agentForms_dayWed, 4 to R.string.kernel_agentForms_dayThu, 5 to R.string.kernel_agentForms_dayFri, 6 to R.string.kernel_agentForms_daySat, 0 to R.string.kernel_agentForms_daySun)
                                    .forEach { (day, label) -> FilterChip(d.dayOfWeek == day, { onEdit(d.copy(dayOfWeek = day)) }, label = { Text(stringResource(label)) }, modifier = Modifier.testTag("agents.form.chip5")) }
                            }
                        }
                        Text(d.timezone, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    RoutineTrigger.ONCE -> {
                        OnceField(d.runAt) { onEdit(d.copy(runAt = it)) }
                        Text(stringResource(R.string.kernel_agentForms_oneShotHint), style = MaterialTheme.typography.bodySmall)
                    }
                    RoutineTrigger.EVENT -> EventPicker(d.event, state.events) { onEdit(d.copy(event = it)) }
                }
                SectionHeader(stringResource(R.string.kernel_agentForms_scopes))
                Text(stringResource(R.string.kernel_agentForms_scopesHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                ScopesField(d.scopes, state.scopeOptions.map { it.scope }) { onEdit(d.copy(scopes = it)) }
                SectionHeader(stringResource(R.string.kernel_agentForms_approver))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(d.approver != "owner", { onEdit(d.copy(approver = "default")) }, label = { Text(stringResource(R.string.kernel_agentForms_approverDefault)) }, modifier = Modifier.testTag("agents.form.chip6"))
                    FilterChip(d.approver == "owner", { onEdit(d.copy(approver = "owner")) }, label = { Text(stringResource(R.string.kernel_agentForms_approverOwner)) }, modifier = Modifier.testTag("agents.form.chip7"))
                }
                ModelField(d.modelId, state.models, stringResource(R.string.kernel_agentForms_agentModel), "agents.form.model") { onEdit(d.copy(modelId = it, reasoning = null)) }
                val levels = state.models.firstOrNull { it.id == d.modelId }?.levels.orEmpty()
                if (levels.isNotEmpty()) {
                    SectionHeader(stringResource(R.string.kernel_agentForms_reasoning))
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        levels.forEach { l ->
                            val label = when (l) {
                                "off" -> R.string.kernel_reasoningOff
                                "low" -> R.string.kernel_reasoningLow
                                "medium" -> R.string.kernel_reasoningMedium
                                else -> R.string.kernel_reasoningHigh
                            }
                            FilterChip(d.reasoning == l, { onEdit(d.copy(reasoning = if (d.reasoning == l) null else l)) }, label = { Text(stringResource(label)) }, modifier = Modifier.testTag("agents.form.chip8"))
                        }
                    }
                }
                PrimaryButton(stringResource(if (state.saving) R.string.kernel_agentForms_savingEllipsis else if (isNew) R.string.kernel_agentForms_createRoutine else R.string.kernel_agents_save), onSave, enabled = !state.saving, testTag = AgentTags.FORM_SAVE)
            }
        }
    }
}

/** Run once at: a day from the date picker and a `HH:MM` time on this device's clock, sent as an instant. */
@Composable
private fun OnceField(runAt: String, onChange: (String) -> Unit) {
    val zone = sh.liaison.core.calendar.TimeZones.device()
    val at = RoutineSchedule.parseInstant(runAt)
    val wall = at?.let { sh.liaison.core.calendar.TimeZones.wallClock(it, zone) }
    var picking by remember { mutableStateOf(false) }
    var time by remember { mutableStateOf(wall?.let { "%02d:%02d".format(it.hour, it.minute) } ?: "09:00") }
    fun emit(date: sh.liaison.core.calendar.CivilDate?, t: String) {
        val day = date ?: return
        val (h, m) = RoutineSchedule.parseTime(t) ?: return
        val ms = sh.liaison.core.calendar.TimeZones.instantOf(sh.liaison.core.calendar.WallTime.of(day, h, m), zone)
        onChange(java.time.Instant.ofEpochMilli(ms).toString())
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SecondaryButton(at?.let { dateTime(it) } ?: stringResource(R.string.kernel_agentForms_runOnceAt), { picking = true }, testTag = "agents.form.runAt")
        OutlinedTextField(time, { time = it; emit(wall?.date, it) }, label = { Text(stringResource(R.string.kernel_agentUi_at)) }, singleLine = true, modifier = Modifier.weight(1f).testTag("agents.form.onceTime"))
    }
    if (picking) {
        sh.liaison.mobile.designsystem.LiaisonDatePickerDialog(
            initialUtcMillis = wall?.date?.let { it.epochDay * 86_400_000L },
            confirmLabel = stringResource(R.string.kernel_agents_save),
            dismissLabel = stringResource(R.string.kernel_agents_cancel),
            testTag = "agents.form.datePicker",
            onDismissRequest = { picking = false },
        ) { utc ->
            picking = false
            emit(sh.liaison.core.calendar.CivilDate.ofEpochDay(Math.floorDiv(utc, 86_400_000L)), time)
        }
    }
}

@Composable
private fun EventPicker(selected: String, events: List<sh.liaison.core.contract.ListRoutineEventsDataItem>, onPick: (String) -> Unit) {
    var query by remember { mutableStateOf("") }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (selected.isNotBlank()) Text(stringResource(R.string.kernel_agentForms_runsWhen, RoutineSchedule.eventLabel(selected)), style = MaterialTheme.typography.bodyMedium)
        OutlinedTextField(query, { query = it }, label = { Text(stringResource(R.string.kernel_agentForms_eventSearchPlaceholder)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("agents.form.eventSearch"))
        val groups = routineEventGroups(events, query)
        if (groups.isEmpty()) Text(stringResource(R.string.kernel_agentForms_eventNoneFound), style = MaterialTheme.typography.bodySmall)
        groups.take(8).forEach { (app, list) ->
            Text(app, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            list.take(12).forEach { e ->
                FilterChip(selected == e.event, { onPick(e.event) }, label = { Text(RoutineSchedule.eventLabel(e.event)) }, modifier = Modifier.testTag("agents.form.chip9"))
            }
        }
        Text(stringResource(R.string.kernel_agentForms_eventHint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The routine's scopes: each removable ("Remove {scope}"), more added from the ones the person holds. */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun ScopesField(scopes: List<String>, options: List<String>, onChange: (List<String>) -> Unit) {
    var adding by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    if (scopes.isEmpty()) Text(stringResource(R.string.kernel_agentForms_scopesEmpty), style = MaterialTheme.typography.bodySmall)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        scopes.forEach { s ->
            val remove = stringResource(R.string.kernel_agentForms_scopeRemove, s)
            FilterChip(true, { onChange(scopes - s) }, label = { Text(s) }, modifier = Modifier.testTag("agents.form.scope.$s").semantics { contentDescription = remove })
        }
    }
    OutlinedTextField(query, { query = it; adding = it.isNotBlank() }, label = { Text(stringResource(R.string.kernel_agentForms_scopeAddPlaceholder)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("agents.form.scopeSearch"))
    val matches = options.filter { it !in scopes && it.contains(query.trim(), ignoreCase = true) }.take(20)
    LiaisonDropdownMenu(adding, { adding = false }) {
        if (matches.isEmpty()) DropdownMenuItem(text = { Text(stringResource(R.string.kernel_agentForms_scopesNoneToAdd)) }, onClick = { adding = false })
        matches.forEach { m -> DropdownMenuItem(text = { Text(m) }, onClick = { onChange(scopes + m); query = ""; adding = false }) }
    }
}

// ---- skills --------------------------------------------------------------------------------

class SkillActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onToggle: () -> Unit,
    val onEdit: () -> Unit,
    val onFork: () -> Unit,
    val onDelete: () -> Unit,
)

/** A skill: its body; an agent's own edit, fork and delete (when it may); an app skill's on/off. */
@Composable
fun SkillScreen(state: SkillState, offline: Boolean, canToggle: Boolean, actions: SkillActions) {
    val row = state.row.value
    var deleting by remember { mutableStateOf(false) }
    AgentScaffold(row?.skill?.name ?: stringResource(R.string.kernel_agents_tabSkills), AgentTags.SKILL, offline, state.row.stale, actions.onBack) {
        when {
            row == null && state.row.problem != null -> if (state.row.problem == AgentProblem.GONE) ErrorState(stringResource(R.string.kernel_agentForms_skillNotFound), testTag = AgentTags.TAB_FAILED) else ProblemState(state.row.problem, actions.onRetry)
            row == null -> Skeleton("agents.skill.loading", 4)
            else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(row.skill.description, style = MaterialTheme.typography.bodyMedium)
                row.skill.domain?.let { Text(it, style = MaterialTheme.typography.labelMedium) }
                if (row.isApp) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(row.skill.appName.orEmpty(), Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
                        if (canToggle) Switch(row.appEnabled, { actions.onToggle() }, enabled = !state.busy, modifier = Modifier.testTag(AgentTags.SKILL_TOGGLE).semantics { contentDescription = row.skill.name })
                    }
                } else if (row.skill.canWrite) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SecondaryButton(stringResource(R.string.kernel_agentForms_edit), actions.onEdit, testTag = AgentTags.SKILL_EDIT)
                        SecondaryButton(stringResource(R.string.kernel_agentForms_fork), actions.onFork, enabled = !state.busy, testTag = AgentTags.SKILL_FORK)
                        SecondaryButton(stringResource(R.string.kernel_agentForms_delete), { deleting = true }, enabled = !state.busy, testTag = AgentTags.SKILL_DELETE)
                    }
                }
                SectionHeader(stringResource(R.string.kernel_agentForms_skillBodyLabel))
                Text(state.appSkill?.body ?: row.skill.body, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
    if (deleting && row != null) Confirm(stringResource(R.string.native_agents_deleteSkillTitle, row.skill.name), stringResource(R.string.kernel_agentForms_delete), actions.onDelete, { deleting = false })
}

@Composable
private fun skillProblemText(p: SkillProblem): String = when (p) {
    SkillProblem.INCOMPLETE -> stringResource(R.string.kernel_agents_skillIncomplete)
    SkillProblem.NAME -> stringResource(R.string.kernel_agentForms_nameInvalid)
    SkillProblem.DOMAIN -> stringResource(R.string.kernel_agentForms_domainInvalid)
    SkillProblem.DESCRIPTION_TOO_LONG -> stringResource(R.string.kernel_agentForms_descriptionRequired)
}

/** New / Edit skill, a pushed full screen: name, description, body, domain. */
@Composable
fun SkillFormScreen(state: SkillFormState, offline: Boolean, isNew: Boolean, onBack: () -> Unit, onEdit: (sh.liaison.core.agents.SkillDraft) -> Unit, onSave: () -> Unit) {
    val d = state.draft
    AgentScaffold(stringResource(if (isNew) R.string.kernel_agents_newSkill else R.string.kernel_agentForms_edit), AgentTags.FORM, offline, false, onBack) {
        when {
            state.loading -> Skeleton("agents.form.loading", 4)
            state.problem != null -> ErrorState(stringResource(R.string.kernel_agentForms_skillNotFound), testTag = AgentTags.TAB_FAILED)
            else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (state.shown.isNotEmpty()) Column(Modifier.testTag(AgentTags.FORM_ERRORS)) { state.shown.forEach { Text(skillProblemText(it), color = MaterialTheme.colorScheme.error) } }
                OutlinedTextField(d.name, { onEdit(d.copy(name = it)) }, label = { Text(stringResource(R.string.kernel_agents_fieldName)) }, placeholder = { Text(stringResource(R.string.kernel_agentUi_skillNamePlaceholder)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("agents.form.name"))
                OutlinedTextField(d.description, { onEdit(d.copy(description = it)) }, label = { Text(stringResource(R.string.kernel_agents_fieldDescription)) }, placeholder = { Text(stringResource(R.string.kernel_agentForms_skillDescriptionPlaceholder)) }, modifier = Modifier.fillMaxWidth().testTag("agents.form.description"))
                OutlinedTextField(d.domain, { onEdit(d.copy(domain = it)) }, label = { Text(stringResource(R.string.kernel_agentForms_skillDomain)) }, placeholder = { Text(stringResource(R.string.kernel_agentUi_skillDomainPlaceholder)) }, supportingText = { Text(stringResource(R.string.kernel_agentForms_skillDomainHint)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("agents.form.domain"))
                OutlinedTextField(d.body, { onEdit(d.copy(body = it)) }, label = { Text(stringResource(R.string.kernel_agentForms_skillBodyLabel)) }, minLines = 8, modifier = Modifier.fillMaxWidth().testTag("agents.form.body"))
                PrimaryButton(stringResource(if (state.saving) R.string.kernel_agentForms_savingEllipsis else if (isNew) R.string.kernel_agentForms_createSkill else R.string.kernel_agents_save), onSave, enabled = !state.saving, testTag = AgentTags.FORM_SAVE)
            }
        }
    }
}

// ---- memory --------------------------------------------------------------------------------

class MemoryFileActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onEdit: () -> Unit,
    val onCancel: () -> Unit,
    val onText: (String) -> Unit,
    val onSave: () -> Unit,
    val onForget: () -> Unit,
    val onDelete: () -> Unit,
)

/** A memory file: read; edit (a summary stays read-only); forget its conversation; delete a typed memory. */
@Composable
fun MemoryFileScreen(path: String, state: MemoryFileState, offline: Boolean, canWrite: Boolean, editable: Boolean, threadHandle: String?, typed: Boolean, agentDisplay: String, actions: MemoryFileActions) {
    var forgetting by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    AgentScaffold(path.substringAfterLast('/'), AgentTags.MEMORY_FILE, offline, false, actions.onBack, actions = {
        if (canWrite && editable && state.file.value != null) {
            if (state.editing) {
                TextButton(onClick = actions.onCancel, modifier = Modifier.testTag("agents.memoryFile.cancel")) { Text(stringResource(R.string.kernel_agents_cancel)) }
                TextButton(onClick = actions.onSave, enabled = !state.saving, modifier = Modifier.testTag(AgentTags.MEMORY_SAVE)) { Text(stringResource(if (state.saving) R.string.kernel_agentMemorySaving else R.string.kernel_agentMemorySave)) }
            } else {
                TextButton(onClick = actions.onEdit, modifier = Modifier.testTag(AgentTags.MEMORY_EDIT)) { Text(stringResource(R.string.kernel_agentMemoryEdit)) }
            }
        }
    }) {
        val f = state.file.value
        when {
            f == null && state.file.problem != null -> if (state.file.problem == AgentProblem.NO_ACCESS) Text(stringResource(R.string.kernel_agentProfileMemoryDenied), Modifier.padding(16.dp)) else ErrorState(stringResource(R.string.kernel_agentMemoryLoadFailed), onRetry = actions.onRetry, testTag = AgentTags.TAB_FAILED)
            f == null -> Skeleton("agents.memoryFile.loading", 5)
            else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(path, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (!editable) Text(stringResource(R.string.kernel_agentMemoryReadOnly), style = MaterialTheme.typography.bodySmall)
                if (state.editing) {
                    OutlinedTextField(state.text, actions.onText, minLines = 10, modifier = Modifier.fillMaxWidth().testTag("agents.memoryFile.text"))
                } else {
                    Text(f.content)
                }
                if (canWrite && threadHandle != null) SecondaryButton(stringResource(R.string.kernel_agentMemoryForget), { forgetting = true }, enabled = !state.busy, testTag = AgentTags.MEMORY_FORGET)
                if (canWrite && typed) SecondaryButton(stringResource(R.string.kernel_agentForms_memoryDelete), { deleting = true }, enabled = !state.busy, testTag = AgentTags.MEMORY_DELETE)
            }
        }
    }
    if (forgetting) {
        Confirm(
            stringResource(R.string.kernel_agentMemoryForget),
            stringResource(R.string.kernel_agentMemoryForgetConfirm),
            actions.onForget,
            { forgetting = false },
            body = stringResource(R.string.kernel_agentMemoryForgetConfirmBody, agentDisplay),
        )
    }
    if (deleting) Confirm(stringResource(R.string.native_agents_deleteMemoryTitle, path.substringAfterLast('/').removeSuffix(".md")), stringResource(R.string.kernel_agentForms_delete), actions.onDelete, { deleting = false })
}

/** New memory, a pushed screen: type, slug name, one-line description, content. */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun MemoryFormScreen(state: MemoryFormState, offline: Boolean, onBack: () -> Unit, onEdit: (sh.liaison.core.agents.MemoryDraft) -> Unit, onSave: () -> Unit) {
    val d = state.draft
    AgentScaffold(stringResource(R.string.kernel_agentForms_memoryNew), AgentTags.FORM, offline, false, onBack) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (state.shown) {
                Column(Modifier.testTag(AgentTags.FORM_ERRORS)) {
                    d.problems().forEach { p ->
                        Text(
                            stringResource(
                                when (p) {
                                    MemoryProblem.NAME -> R.string.kernel_agentForms_memoryNameInvalid
                                    MemoryProblem.INCOMPLETE -> R.string.kernel_agentForms_memoryContentRequired
                                    MemoryProblem.TOO_LONG -> R.string.kernel_agentForms_memoryDescriptionRequired
                                },
                            ),
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                }
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(ListMemoriesDataItemType.USER, ListMemoriesDataItemType.FEEDBACK, ListMemoriesDataItemType.PROJECT, ListMemoriesDataItemType.REFERENCE).forEach { t ->
                    FilterChip(d.type == t, { onEdit(d.copy(type = t)) }, label = { Text(t.wire) }, modifier = Modifier.testTag("agents.form.chip10"))
                }
            }
            OutlinedTextField(d.name, { onEdit(d.copy(name = it)) }, label = { Text(stringResource(R.string.kernel_agentForms_memoryNameSlug)) }, placeholder = { Text(stringResource(R.string.kernel_agentUi_memoryNamePlaceholder)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag("agents.form.name"))
            OutlinedTextField(d.description, { onEdit(d.copy(description = it)) }, label = { Text(stringResource(R.string.kernel_agentForms_memoryDescriptionHook)) }, placeholder = { Text(stringResource(R.string.kernel_agentForms_memoryDescriptionExample)) }, modifier = Modifier.fillMaxWidth().testTag("agents.form.description"))
            OutlinedTextField(d.content, { onEdit(d.copy(content = it)) }, label = { Text(stringResource(R.string.kernel_agentForms_memoryContent)) }, minLines = 6, modifier = Modifier.fillMaxWidth().testTag("agents.form.body"))
            PrimaryButton(stringResource(if (state.saving) R.string.kernel_agentForms_savingEllipsis else R.string.kernel_agents_create), onSave, enabled = !state.saving, testTag = AgentTags.FORM_SAVE)
        }
    }
}

// ---- new agent -----------------------------------------------------------------------------

/** New agent (admins): name, handle (fixed after creation), purpose, instructions. */
@Composable
fun NewAgentScreen(state: NewAgentState, offline: Boolean, onBack: () -> Unit, onEdit: (sh.liaison.core.agents.NewAgentDraft) -> Unit, onCreate: () -> Unit) {
    val d = state.draft
    AgentScaffold(stringResource(R.string.kernel_agents_newAgent), AgentTags.FORM, offline, false, onBack) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(d.displayName, { onEdit(d.copy(displayName = it)) }, label = { Text(stringResource(R.string.kernel_agents_fieldName)) }, singleLine = true, isError = state.shown && d.displayName.isBlank(), modifier = Modifier.fillMaxWidth().testTag("agents.form.name"))
            OutlinedTextField(
                d.handle,
                { onEdit(d.copy(handle = it)) },
                label = { Text(stringResource(R.string.kernel_agents_fieldHandle)) },
                prefix = { Text("@") },
                supportingText = { Text(stringResource(if (state.handleTaken) R.string.native_agents_handleTaken else R.string.kernel_agents_handleHint)) },
                isError = state.handleTaken || (state.shown && !d.handleValid),
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag("agents.form.handle"),
            )
            OutlinedTextField(d.purpose, { onEdit(d.copy(purpose = it)) }, label = { Text(stringResource(R.string.kernel_agents_purpose)) }, supportingText = { Text(stringResource(R.string.kernel_agents_purposeHint)) }, modifier = Modifier.fillMaxWidth().testTag("agents.form.purpose"))
            OutlinedTextField(d.instructions, { onEdit(d.copy(instructions = it)) }, label = { Text(stringResource(R.string.kernel_agents_fieldInstructions)) }, minLines = 4, modifier = Modifier.fillMaxWidth().testTag("agents.form.instructions"))
            PrimaryButton(stringResource(if (state.saving) R.string.kernel_agentForms_savingEllipsis else R.string.kernel_agents_create), onCreate, enabled = !state.saving, testTag = AgentTags.FORM_SAVE)
        }
    }
}
