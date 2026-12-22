// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.core.projects.CapacityPerson
import sh.liaison.core.projects.CapacityTask
import sh.liaison.core.projects.ReconcileCard
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.designsystem.LiaisonCard

// ---- capacity ----------------------------------------------------------------------------------

class CapacityActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onNextWeek: (Boolean) -> Unit,
    val onWhoCanTake: (String) -> Unit,
    val onCloseCandidates: () -> Unit,
    val onMove: (String, String, String) -> Unit,
)

/**
 * Capacity, the phone variant: read and move only. This week / Next week, the week's
 * total, one row per person ("{planned} of {available}") opening the tasks behind it; per
 * task "Who can take this?" with "Move to {name}" (immediate, with Undo). No drag, no
 * percentage, no colour by load: people come in name order.
 */
@Composable
fun CapacityScreen(state: CapacityState, canMove: Boolean, offline: Boolean, actions: CapacityActions) {
    val capacity = state.capacity
    ProjectsScaffold(stringResource(R.string.projects_capacity_tab), ProjectTags.CAPACITY, offline, stale = false, onBack = actions.onBack) {
        Column(Modifier.fillMaxSize()) {
            Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(!state.nextWeek, { actions.onNextWeek(false) }, label = { Text(stringResource(R.string.projects_capacity_thisWeek)) }, modifier = Modifier.testTag(ProjectTags.CAPACITY_THIS))
                FilterChip(state.nextWeek, { actions.onNextWeek(true) }, label = { Text(stringResource(R.string.projects_capacity_nextWeek)) }, modifier = Modifier.testTag(ProjectTags.CAPACITY_NEXT))
            }
            val c = capacity.value
            when {
                c == null && state.off -> EmptyState(stringResource(R.string.projects_capacity_offTitle), body = stringResource(R.string.projects_capacity_offBody), testTag = ProjectTags.CAPACITY_OFF)
                c == null && capacity.problem != null -> ErrorState(stringResource(R.string.projects_capacity_error), onRetry = actions.onRetry, testTag = ProjectTags.CAPACITY_FAILED)
                c == null -> Loading(ProjectTags.CAPACITY)
                c.isEmpty -> EmptyState(stringResource(R.string.projects_capacity_emptyTitle), body = c.nothingPlanned ?: stringResource(R.string.projects_capacity_emptyBody), testTag = ProjectTags.CAPACITY_EMPTY)
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    item(key = "sum") {
                        Text(
                            stringResource(R.string.projects_capacity_summary, minutesText(c.plannedMinutes), minutesText(c.availableMinutes)),
                            style = MaterialTheme.typography.titleMedium,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                    items(c.people, key = { "p-${it.userId}" }) { p -> PersonRow(p, canMove, actions) }
                    if (c.left.isNotEmpty()) {
                        item(key = "left-h") { SectionHeader(stringResource(R.string.projects_capacity_left)) }
                        items(c.left, key = { "l-${it.id}" }) { t -> TaskLine(t, canMove, actions) }
                    }
                    item(key = "foot") {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(c.covers.ifBlank { stringResource(R.string.projects_capacity_footnote) }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(stringResource(R.string.projects_capacity_footnoteDays), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
    val forTask = state.candidatesFor
    val candidates = state.candidates
    if (forTask != null && candidates != null) CandidatesSheet(forTask, candidates, state.capacity.value, actions)
}

@Composable
private fun PersonRow(p: CapacityPerson, canMove: Boolean, actions: CapacityActions) {
    var open by rememberSaveable(p.userId) { mutableStateOf(false) }
    Column {
        ListRow(
            p.name,
            supporting = stringResource(R.string.projects_capacity_of, minutesText(p.plannedMinutes), minutesText(p.availableMinutes)),
            meta = p.note,
            onClick = { open = !open },
            testTag = ProjectTags.person(p.userId),
        )
        if (open) p.tasks.forEach { t -> TaskLine(t, canMove, actions) }
    }
}

@Composable
private fun TaskLine(t: CapacityTask, canMove: Boolean, actions: CapacityActions) {
    Row(Modifier.padding(start = 32.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(listOfNotNull(t.key, t.title).joinToString(" "), style = MaterialTheme.typography.bodyMedium)
            Text(minutesText(t.minutes), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (canMove) TextButton(onClick = { actions.onWhoCanTake(t.id) }, modifier = Modifier.testTag(ProjectTags.whoCanTake(t.id))) { Text(stringResource(R.string.projects_capacity_whoCanTake)) }
    }
}

@Composable
private fun CandidatesSheet(taskId: String, candidates: Loaded<sh.liaison.core.projects.Capacity>, week: sh.liaison.core.projects.Capacity?, actions: CapacityActions) {
    val task = week?.let { w -> (w.people.flatMap { it.tasks } + w.left).firstOrNull { it.id == taskId } }
    val title = task?.title.orEmpty()
    LiaisonBottomSheet(onDismissRequest = actions.onCloseCandidates, modifier = Modifier.testTag("projects.capacity.candidates")) {
        Text(stringResource(R.string.projects_capacity_whoMessage, title), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(16.dp).semantics { heading() })
        val list = candidates.value?.candidates
        when {
            candidates.value == null && candidates.problem != null -> Text(stringResource(R.string.projects_capacity_candidatesError), modifier = Modifier.padding(16.dp))
            candidates.value == null -> Loading("projects.capacity.candidatesLoading")
            list.isNullOrEmpty() -> Text(stringResource(R.string.projects_capacity_noneFits), modifier = Modifier.padding(16.dp))
            else -> list.forEach { c ->
                ListRow(
                    c.name,
                    supporting = minutesText(c.freeMinutes),
                    onClick = { actions.onMove(taskId, title, c.userId) },
                    testTag = ProjectTags.moveToPerson(c.userId),
                    meta = stringResource(R.string.projects_capacity_moveTo, c.name),
                )
            }
        }
        androidx.compose.foundation.layout.Spacer(Modifier.padding(8.dp))
    }
}

// ---- dated hours ---------------------------------------------------------------------------------

class TimesheetActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onShift: (Int) -> Unit,
    val onExport: (String, Boolean) -> Unit,
    val onDismissConfirm: () -> Unit,
)

/** Dated hours, read only: one month, its lines and total, its coverage line; export as PDF or CSV. */
@Composable
fun TimesheetScreen(state: TimesheetState, offline: Boolean, actions: TimesheetActions) {
    ProjectsScaffold(stringResource(R.string.projects_timesheet_tab), ProjectTags.TIMESHEET, offline, stale = false, onBack = actions.onBack) {
        Column(Modifier.fillMaxSize()) {
            Row(Modifier.padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { actions.onShift(-1) }, modifier = Modifier.testTag(ProjectTags.TIMESHEET_PREV)) { Text(stringResource(R.string.projects_timesheet_previous)) }
                Text(state.sheet.value?.period?.label?.ifBlank { null } ?: state.month, modifier = Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = { actions.onShift(1) }, modifier = Modifier.testTag(ProjectTags.TIMESHEET_NEXT)) { Text(stringResource(R.string.projects_timesheet_next)) }
            }
            val sheet = state.sheet.value
            val refusal = state.refusal
            when {
                refusal != null -> Text(
                    stringResource(
                        when (refusal) {
                            "dated_hours_off" -> R.string.projects_timesheet_datedOff
                            "planning_off", "feature_off" -> R.string.projects_timesheet_planningOff
                            else -> R.string.projects_timesheet_noAccess
                        },
                    ),
                    modifier = Modifier.padding(16.dp).testTag(ProjectTags.TIMESHEET_REFUSED),
                )
                sheet == null && state.sheet.problem != null -> ErrorState(stringResource(R.string.native_projects_timesheetFailed), onRetry = actions.onRetry, testTag = ProjectTags.TIMESHEET_FAILED)
                sheet == null -> Loading(ProjectTags.TIMESHEET)
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    item(key = "export") {
                        Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            SecondaryButton(stringResource(R.string.projects_timesheet_exportPdf), { actions.onExport("pdf", false) }, enabled = !state.exporting && sheet.lines.isNotEmpty(), testTag = ProjectTags.TIMESHEET_PDF)
                            SecondaryButton(stringResource(R.string.projects_timesheet_exportCsv), { actions.onExport("csv", false) }, enabled = !state.exporting && sheet.lines.isNotEmpty(), testTag = ProjectTags.TIMESHEET_CSV)
                        }
                        if (state.exporting) Text(stringResource(R.string.native_projects_exporting), modifier = Modifier.padding(horizontal = 16.dp))
                    }
                    item(key = "coverage") { Text(sheet.coverageLine, modifier = Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    if (sheet.lines.isEmpty()) item(key = "empty") { Text(stringResource(R.string.projects_timesheet_empty), modifier = Modifier.padding(16.dp)) }
                    items(sheet.lines, key = { it.entryId }) { l ->
                        ListRow(
                            listOfNotNull(l.taskKey, l.task).joinToString(" "),
                            overline = dayText(l.date),
                            supporting = l.person,
                            meta = l.hours.ifBlank { minutesText(l.minutes) },
                        )
                    }
                    item(key = "total") {
                        HorizontalDivider()
                        ListRow(stringResource(R.string.projects_timesheet_total), meta = sheet.total.ifBlank { minutesText(sheet.totalMinutes) })
                    }
                    item(key = "aside") {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(stringResource(R.string.projects_timesheet_whoSees), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(stringResource(R.string.projects_timesheet_not), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(stringResource(R.string.native_projects_attachOnWeb), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
    state.confirm?.let { (format, line) ->
        LiaisonAlertDialog(
            onDismissRequest = actions.onDismissConfirm,
            title = { Text(stringResource(R.string.projects_timesheet_partialAsk)) },
            text = { Text(line) },
            confirmButton = { TextButton(onClick = { actions.onExport(format, true) }, modifier = Modifier.testTag(ProjectTags.TIMESHEET_CONFIRM)) { Text(stringResource(R.string.projects_timesheet_exportAnyway)) } },
            dismissButton = { TextButton(onClick = actions.onDismissConfirm) { Text(stringResource(R.string.native_kit_cancel)) } },
        )
    }
}

/** A made file: preview it, or share it (no browser tab). */
@Composable
fun ExportedFileSheet(name: String, onOpen: () -> Unit, onShare: () -> Unit, onDismiss: () -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag("projects.timesheet.file")) {
        Text(name, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(16.dp))
        Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SecondaryButton(stringResource(R.string.native_projects_open), onOpen, testTag = "projects.timesheet.file.open")
            SecondaryButton(stringResource(R.string.native_projects_share), onShare, testTag = "projects.timesheet.file.share")
        }
    }
}

// ---- planned vs done -------------------------------------------------------------------------------

/** A planned vs done card on its own: the server's words, its groups of lines and their figures. */
@Composable
fun ReconcileScreen(state: Loaded<ReconcileCard>, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit, off: Boolean = false) {
    ProjectsScaffold(stringResource(R.string.projects_reconcileCard_tab), ProjectTags.RECONCILE, offline, stale = false, onBack = onBack) {
        val card = state.value
        when {
            // No project of the workspace uses time and budgets: say so, as Capacity does (P8-F85).
            card == null && off -> EmptyState(stringResource(R.string.projects_capacity_offTitle), body = stringResource(R.string.projects_capacity_offBody), testTag = ProjectTags.RECONCILE_OFF)
            card == null && state.problem == LoadProblem.GONE -> ErrorState(stringResource(R.string.projects_reconcileCard_none), testTag = ProjectTags.RECONCILE_GONE)
            card == null && state.problem != null -> ErrorState(stringResource(R.string.native_projects_reconcileFailed), onRetry = onRetry, testTag = ProjectTags.RECONCILE_FAILED)
            card == null -> Loading(ProjectTags.RECONCILE)
            else -> LazyColumn(Modifier.fillMaxSize()) {
                item(key = "head") {
                    LiaisonCard(Modifier.fillMaxWidth().padding(16.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(card.title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
                            Text(fitText(card.fitKind), style = MaterialTheme.typography.labelLarge)
                            card.sub?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
                            card.cover?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                            card.notice?.let {
                                Text(it.title, style = MaterialTheme.typography.labelLarge)
                                Text(it.text, style = MaterialTheme.typography.bodySmall)
                            }
                        }
                    }
                }
                card.groups.forEachIndexed { gi, g ->
                    item(key = "g-$gi") { SectionHeader(g.label) }
                    items(g.rows, key = { "r-$gi-${it.id}" }) { r ->
                        // One localized line per value ("Planned: 4h"), never a sentence built here.
                        val lines = listOfNotNull(
                            r.planned?.let { stringResource(R.string.native_projects_col_plannedValue, it) },
                            r.real?.let { stringResource(R.string.native_projects_col_spentValue, it) },
                            r.bill?.let { stringResource(R.string.native_projects_col_billedValue, it) },
                            r.amount?.let { stringResource(R.string.native_projects_col_amountValue, moneyText(it.minor, it.currency)) },
                        )
                        ListRow(
                            r.name,
                            overline = r.tag,
                            supporting = lines.joinToString("\n"),
                            meta = r.why,
                        )
                    }
                }
                card.notes.forEachIndexed { i, n -> item(key = "n-$i") { Text(n.text, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) } }
                card.foot?.let { item(key = "foot") { Text(it, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(16.dp)) } }
            }
        }
    }
}
