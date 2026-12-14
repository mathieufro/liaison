// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import java.text.NumberFormat
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Currency
import sh.liaison.core.contract.GetTaskDataTransitionsItemActorType
import sh.liaison.core.contract.ListInvolvedTasksDataItemsItemInvolvementKind
import sh.liaison.core.projects.ChecklistState
import sh.liaison.core.projects.CivilDay
import sh.liaison.core.projects.CurrencySum
import sh.liaison.core.projects.DealAmount
import sh.liaison.core.projects.DealQuiet
import sh.liaison.core.projects.InvolvedTask
import sh.liaison.core.projects.ProjectStatusLabel
import sh.liaison.core.projects.ReconcileFit
import sh.liaison.core.projects.TaskPriority
import sh.liaison.mobile.R

/** Test tags of the projects screens. */
object ProjectTags {
    const val WORK_ROW = "work.row.projects"
    const val HOME = "projects.home"
    const val HOME_FAILED = "projects.home.failed"
    const val HOME_EMPTY = "projects.home.empty"
    const val NEW_PROJECT = "projects.home.new"
    const val CAPACITY_ROW = "projects.home.capacity"
    const val ARCHIVED_ROW = "projects.home.archived"
    const val RELEASE_FILTER = "projects.home.release"
    const val INVOLVED_FAILED = "projects.home.involvedFailed"
    const val INVOLVED_EMPTY = "projects.home.involvedEmpty"
    fun project(id: String) = "projects.home.project.$id"
    fun involved(id: String) = "projects.home.involved.$id"

    const val NEW_PROJECT_SCREEN = "projects.newProject"
    const val NEW_PROJECT_NAME = "projects.newProject.name"
    const val NEW_PROJECT_DESCRIPTION = "projects.newProject.description"
    const val NEW_PROJECT_TIME = "projects.newProject.time"
    const val NEW_PROJECT_CREATE = "projects.newProject.create"

    const val PROJECT = "projects.project"
    const val PROJECT_FAILED = "projects.project.failed"
    const val PROJECT_GONE = "projects.project.gone"
    const val PROJECT_ACTIONS = "projects.project.actions"
    const val VIEW_TOGGLE = "projects.project.view"
    const val VIEW_BOARD = "projects.project.view.board"
    const val VIEW_LIST = "projects.project.view.list"
    const val ABOUT = "projects.project.about"
    const val ABOUT_SHEET = "projects.project.aboutSheet"
    const val ARCHIVED_NOTE = "projects.project.archivedNote"
    const val NEW_TASK = "projects.project.newTask"
    const val TRASH = "projects.project.trash"
    const val DEALS_FAILED = "projects.project.dealsFailed"
    fun lane(statusId: String) = "projects.project.lane.$statusId"
    fun card(taskId: String) = "projects.project.card.$taskId"
    fun cardMenu(taskId: String) = "projects.project.card.$taskId.menu"
    fun moveTo(statusId: String) = "projects.project.moveTo.$statusId"
    fun row(taskId: String) = "projects.project.row.$taskId"
    fun deal(taskId: String) = "projects.project.deal.$taskId"
    fun trashRestore(taskId: String) = "projects.project.trash.$taskId"
    fun action(name: String) = "projects.project.action.$name"

    const val NEW_TASK_SCREEN = "projects.newTask"
    const val NEW_TASK_TITLE = "projects.newTask.title"
    const val NEW_TASK_CREATE = "projects.newTask.create"

    const val TASK = "projects.task"
    const val TASK_FAILED = "projects.task.failed"
    const val TASK_LIST = "projects.task.list"
    const val TASK_GONE = "projects.task.gone"
    const val TASK_KEY = "projects.task.key"
    const val TASK_PROPERTIES = "projects.task.properties"
    const val TASK_STATUS = "projects.task.status"
    const val TASK_ASSIGNEE = "projects.task.assignee"
    const val TASK_DUE = "projects.task.due"
    const val TASK_PRIORITY = "projects.task.priority"
    const val TASK_RELEASE = "projects.task.release"
    const val TASK_BLOCKED = "projects.task.blocked"
    const val TASK_DISCUSSION = "projects.task.discussion"
    const val TASK_DELETE = "projects.task.delete"
    const val TASK_EDIT = "projects.task.edit"
    const val TASK_PROJECT = "projects.task.project"
    const val CHECKLIST_ADD = "projects.task.checklist.add"
    const val CHECKLIST_ERROR = "projects.task.checklist.error"
    fun checklistItem(id: String) = "projects.task.checklist.$id"
    fun checklistCell(id: String, level: String) = "projects.task.checklist.$id.$level"
    fun checklistRemove(id: String) = "projects.task.checklist.$id.remove"

    const val CAPACITY = "projects.capacity"
    const val CAPACITY_FAILED = "projects.capacity.failed"
    const val CAPACITY_EMPTY = "projects.capacity.empty"
    const val CAPACITY_OFF = "projects.capacity.off"
    const val CAPACITY_NEXT = "projects.capacity.nextWeek"
    const val CAPACITY_THIS = "projects.capacity.thisWeek"
    fun person(id: String) = "projects.capacity.person.$id"
    fun whoCanTake(taskId: String) = "projects.capacity.who.$taskId"
    fun moveToPerson(userId: String) = "projects.capacity.moveTo.$userId"

    const val TIMESHEET = "projects.timesheet"
    const val TIMESHEET_FAILED = "projects.timesheet.failed"
    const val TIMESHEET_REFUSED = "projects.timesheet.refused"
    const val TIMESHEET_PREV = "projects.timesheet.previous"
    const val TIMESHEET_NEXT = "projects.timesheet.next"
    const val TIMESHEET_PDF = "projects.timesheet.pdf"
    const val TIMESHEET_CSV = "projects.timesheet.csv"
    const val TIMESHEET_CONFIRM = "projects.timesheet.confirm"

    const val RECONCILE = "projects.reconcile"
    const val RECONCILE_FAILED = "projects.reconcile.failed"
    const val RECONCILE_GONE = "projects.reconcile.gone"
    const val RECONCILE_OFF = "projects.reconcile.off"

    const val NOTICE = "projects.notice"
    const val NOTICE_UNDO = "projects.notice.undo"
}

/** A day (`YYYY-MM-DD…`) in the reader's locale, medium style; the date part only (no zone). */
@Composable
fun dayText(iso: String?): String? {
    val d = iso?.let(CivilDay::parse) ?: return null
    val locale = LocalConfiguration.current.locales[0]
    return LocalDate.of(d.year, d.month, d.day).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale))
}

/** A duration in minutes as hours and minutes ("3h", "3h 30m", "45m"). */
fun minutesText(minutes: Long): String {
    val h = minutes / 60
    val m = minutes % 60
    return when {
        h == 0L -> "${m}m"
        m == 0L -> "${h}h"
        else -> "${h}h ${m}m"
    }
}

@Composable
fun moneyText(minor: Long, currency: String): String {
    val locale = LocalConfiguration.current.locales[0]
    return runCatching {
        val f = NumberFormat.getCurrencyInstance(locale)
        val c = Currency.getInstance(currency)
        f.currency = c
        f.format(minor / Math.pow(10.0, c.defaultFractionDigits.coerceAtLeast(0).toDouble()))
    }.getOrElse { "${minor / 100.0} $currency" }
}

/** "€17,400 · $2,000": currencies are never added together. */
@Composable
fun sumsText(sums: List<CurrencySum>): String = sums.map { moneyText(it.minor, it.currency) }.joinToString(" · ")

@Composable
fun dealAmountText(a: DealAmount): String = when (a) {
    DealAmount.NeedsAccess -> stringResource(R.string.projects_deals_needsDealAccess)
    DealAmount.None -> stringResource(R.string.projects_deals_noAmount)
    is DealAmount.Of -> {
        val m = moneyText(a.minor, a.currency)
        when (a.period) {
            "month" -> stringResource(R.string.projects_deals_perMonth, m)
            "year" -> stringResource(R.string.projects_deals_perYear, m)
            else -> m
        }
    }
}

@Composable
fun quietText(q: DealQuiet): String = when (q) {
    DealQuiet.ActiveToday -> stringResource(R.string.projects_deals_activeToday)
    is DealQuiet.QuietFor -> if (q.days == 1L) stringResource(R.string.projects_deals_quietOne) else stringResource(R.string.projects_deals_quietMany, q.days.toString())
}

@Composable
fun priorityText(p: TaskPriority): String = when (p) {
    TaskPriority.LOW -> stringResource(R.string.projects_priorityLevel_low)
    TaskPriority.NORMAL -> stringResource(R.string.projects_priorityLevel_normal)
    TaskPriority.HIGH -> stringResource(R.string.projects_priorityLevel_high)
    TaskPriority.URGENT -> stringResource(R.string.projects_priorityLevel_urgent)
}

@Composable
fun checklistStateText(s: ChecklistState): String = when (s) {
    ChecklistState.NOT_DONE -> stringResource(R.string.projects_checklist_detail_state_notDone)
    ChecklistState.SUCCESS -> stringResource(R.string.projects_checklist_detail_state_success)
    ChecklistState.FAIL -> stringResource(R.string.projects_checklist_detail_state_fail)
    ChecklistState.NA -> stringResource(R.string.projects_checklist_detail_state_na)
}

@Composable
fun tasksCountText(count: Long): String = pluralStringResource(R.plurals.native_projects_tasksCount, count.toInt(), count.toInt())

/** How the person was involved, in the web's words (an agent's part says so). */
@Composable
fun involvementText(t: InvolvedTask): String {
    val i = t.involvement
    val line = when (i.kind) {
        ListInvolvedTasksDataItemsItemInvolvementKind.COMMENTED -> stringResource(R.string.projects_involvedCommented)
        ListInvolvedTasksDataItemsItemInvolvementKind.MENTIONED ->
            i.actorName?.let { stringResource(R.string.projects_involvedMentioned, it) } ?: stringResource(R.string.projects_involvedMentionedAnon)
        ListInvolvedTasksDataItemsItemInvolvementKind.STATUS_CHANGED ->
            i.statusLabel?.let { stringResource(R.string.projects_involvedStatusChanged, it) } ?: stringResource(R.string.projects_involvedStatusChangedAnon)
        ListInvolvedTasksDataItemsItemInvolvementKind.ASSIGNED_SELF -> stringResource(R.string.projects_involvedAssignedSelf)
        ListInvolvedTasksDataItemsItemInvolvementKind.ASSIGNED_OTHER ->
            stringResource(R.string.projects_involvedAssignedOther, i.assigneeName ?: stringResource(R.string.projects_checklist_detail_someone))
        ListInvolvedTasksDataItemsItemInvolvementKind.UNASSIGNED -> stringResource(R.string.projects_involvedUnassigned)
        ListInvolvedTasksDataItemsItemInvolvementKind.MOVED_PROJECT ->
            stringResource(R.string.projects_involvedMovedProject, i.projectName ?: t.projectName)
        ListInvolvedTasksDataItemsItemInvolvementKind.EDITED -> stringResource(R.string.projects_involvedEdited)
        ListInvolvedTasksDataItemsItemInvolvementKind.ASSIGNED_BY ->
            i.actorName?.let { stringResource(R.string.projects_involvedAssignedBy, it) } ?: stringResource(R.string.projects_involvedAssignedByAnon)
        ListInvolvedTasksDataItemsItemInvolvementKind.CREATED -> stringResource(R.string.projects_involvedCreated)
        ListInvolvedTasksDataItemsItemInvolvementKind.ASSIGNEE, ListInvolvedTasksDataItemsItemInvolvementKind.UNKNOWN -> stringResource(R.string.projects_involvedAssignee)
    }
    return if (i.viaAgent) stringResource(R.string.native_projects_viaAgent, line) else line
}

/** Who moved a task: a person by name, an agent by its name, a routine, or Liaison itself. */
@Composable
fun transitionActor(type: GetTaskDataTransitionsItemActorType, name: String?): String = when (type) {
    GetTaskDataTransitionsItemActorType.USER -> name ?: stringResource(R.string.projects_checklist_detail_someone)
    GetTaskDataTransitionsItemActorType.AGENT -> name ?: stringResource(R.string.projects_statusHistory_byAgent)
    GetTaskDataTransitionsItemActorType.ROUTINE -> stringResource(R.string.projects_statusHistory_byRoutine)
    GetTaskDataTransitionsItemActorType.SYSTEM, GetTaskDataTransitionsItemActorType.UNKNOWN -> stringResource(R.string.projects_statusHistory_bySystem)
}

@Composable
fun fitText(f: ReconcileFit): String = when (f) {
    ReconcileFit.FITS -> stringResource(R.string.native_projects_fit_fits)
    ReconcileFit.OVER -> stringResource(R.string.native_projects_fit_over)
    ReconcileFit.ESTIMATED -> stringResource(R.string.native_projects_fit_estimated)
    ReconcileFit.FIXED -> stringResource(R.string.native_projects_fit_fixed)
    ReconcileFit.NOTHING -> stringResource(R.string.native_projects_fit_nothing)
    ReconcileFit.BILLED -> stringResource(R.string.native_projects_fit_billed)
}

/** A toast's words. */
@Composable
fun noticeText(n: ProjectNotice): String = when (n) {
    ProjectNotice.Offline -> stringResource(R.string.native_projects_offlineWrite)
    ProjectNotice.Pending -> stringResource(R.string.native_projects_pending)
    ProjectNotice.MoveFailed -> stringResource(R.string.projects_moveFailed)
    ProjectNotice.UpdateFailed -> stringResource(R.string.projects_taskUpdateFailed)
    ProjectNotice.Deleted -> stringResource(R.string.projects_taskDeleted)
    ProjectNotice.DeleteFailed -> stringResource(R.string.projects_taskDeleteFailed)
    ProjectNotice.Restored -> stringResource(R.string.projects_taskRestored)
    ProjectNotice.RestoreFailed -> stringResource(R.string.projects_taskRestoreFailed)
    ProjectNotice.Archived -> stringResource(R.string.projects_projectArchived)
    ProjectNotice.ArchiveFailed -> stringResource(R.string.projects_projectArchiveFailed)
    ProjectNotice.Unarchived -> stringResource(R.string.projects_projectRestored)
    ProjectNotice.UnarchiveFailed -> stringResource(R.string.projects_projectRestoreFailed)
    ProjectNotice.ChecklistFailed -> stringResource(R.string.projects_checklist_detail_saveFailed)
    ProjectNotice.LinkCopied -> stringResource(R.string.native_projects_linkCopied)
    is ProjectNotice.KeyCopied -> stringResource(R.string.projects_copiedKey, n.key)
    is ProjectNotice.DealMoved -> stringResource(R.string.projects_deals_movedTo, n.key, n.stage)
    ProjectNotice.DealUndoFailed -> stringResource(R.string.projects_deals_undoFailed)
    ProjectNotice.LostReasonSaved -> stringResource(R.string.projects_deals_lostReasonSaved)
    ProjectNotice.LostReasonFailed -> stringResource(R.string.projects_deals_lostReasonFailed)
    is ProjectNotice.CapacityMoved -> {
        val moved = stringResource(R.string.projects_capacity_moved, n.move.task.title, n.move.to?.name ?: stringResource(R.string.projects_unassigned))
        val told = when (n.move.told.size) {
            0 -> null
            1 -> stringResource(R.string.projects_capacity_toldOne, n.move.told[0])
            else -> stringResource(R.string.projects_capacity_toldBoth, n.move.told[0], n.move.told[1])
        }
        if (told == null) moved else "$moved $told"
    }
    is ProjectNotice.CapacityMoveFailed -> stringResource(R.string.projects_capacity_moveFailed, n.task)
    ProjectNotice.ExportFailed -> stringResource(R.string.native_projects_exportFailed)
    ProjectNotice.OpenFailed -> stringResource(R.string.native_projects_openFailed)
}

/** The Undo a toast offers, if any. */
fun ProjectNotice.undo(): (() -> Unit)? = when (this) {
    is ProjectNotice.DealMoved -> undo
    is ProjectNotice.CapacityMoved -> undo
    else -> null
}

/**
 * A project status as a person reads it (core [ProjectStatusLabel], the web's prettyStatus): a
 * seeded column ("in_progress") in the reader's language, a named one tidied. The stored label
 * stays the identity (test tags, moves); only what is drawn goes through here.
 */
@Composable
internal fun projectStatusText(label: String): String = when (label) {
    "backlog" -> stringResource(R.string.projects_statusDefault_backlog)
    "todo" -> stringResource(R.string.projects_statusDefault_todo)
    "in_progress" -> stringResource(R.string.projects_statusDefault_in_progress)
    "done" -> stringResource(R.string.projects_statusDefault_done)
    "cancelled" -> stringResource(R.string.projects_statusDefault_cancelled)
    else -> ProjectStatusLabel.tidy(label)
}
