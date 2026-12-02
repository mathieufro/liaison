// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import android.text.format.DateUtils
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import java.text.DateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import sh.liaison.core.agents.AgentColor
import sh.liaison.core.agents.AgentKind
import sh.liaison.core.agents.AgentTab
import sh.liaison.core.agents.MemoryGroup
import sh.liaison.core.agents.PictureRefusal
import sh.liaison.core.agents.RoutineGroup
import sh.liaison.core.agents.RoutineSchedule
import sh.liaison.core.agents.RoutineStatus
import sh.liaison.core.agents.ScheduleText
import sh.liaison.mobile.R
import sh.liaison.mobile.threads.agentDisplayName

/** The clock the screens read "Next run" and relative times against (pinned in the goldens). */
val LocalAgentsClock = staticCompositionLocalOf<() -> Long> { System::currentTimeMillis }

/** Test tags of the agent screens. */
object AgentTags {
    const val WORK_ROW = "work.row.agents"
    const val PAGE = "agents.page"
    const val PAGE_FAILED = "agents.page.failed"
    const val PAGE_GONE = "agents.page.gone"
    const val PAGE_LOADING = "agents.page.loading"
    const val HEADER = "agents.header"
    const val KIND = "agents.header.kind"
    const val MESSAGE = "agents.message"
    const val TAB_FAILED = "agents.tab.failed"
    const val TAB_NO_ACCESS = "agents.tab.noAccess"
    const val PURPOSE = "agents.overview.purpose"
    const val SHOW_INSTRUCTIONS = "agents.overview.showInstructions"
    const val INSTRUCTIONS = "agents.overview.instructions"
    const val ADD_TO_CHANNEL = "agents.overview.addToChannel"
    const val SKILLS_EMPTY = "agents.skills.empty"
    const val NEW_SKILL = "agents.skills.new"
    const val ROUTINES_EMPTY = "agents.routines.empty"
    const val NEW_ROUTINE = "agents.routines.new"
    const val TEMPLATES = "agents.routines.templates"
    const val MEMORY_SEARCH = "agents.memory.search"
    const val MEMORY_NEW = "agents.memory.new"
    const val MEMORY_HIDDEN = "agents.memory.hidden"
    const val KNOWLEDGE_EMPTY = "agents.knowledge.empty"
    const val OPEN_KNOWLEDGE = "agents.knowledge.open"
    const val ACTIVITY_EMPTY = "agents.activity.empty"
    const val LOAD_MORE = "agents.activity.loadMore"
    const val SETTINGS_SAVE = "agents.settings.save"
    const val SETTINGS_NAME = "agents.settings.name"
    const val PICTURE = "agents.settings.picture"
    const val MODEL = "agents.settings.model"
    const val ARCHIVE = "agents.settings.archive"
    const val CONFIRM = "agents.confirm"
    const val CONFIRM_OK = "agents.confirm.ok"
    const val DIRECTORY = "agents.directory"
    const val DIRECTORY_SEARCH = "agents.directory.search"
    const val DIRECTORY_FAILED = "agents.directory.failed"
    const val NEW_AGENT = "agents.directory.new"
    const val ROUTINE = "agents.routine"
    const val ROUTINE_FAILED = "agents.routine.failed"
    const val RUN_NOW = "agents.routine.runNow"
    const val ROUTINE_SWITCH = "agents.routine.switch"
    const val ROUTINE_DELETE = "agents.routine.delete"
    const val ROUTINE_EDIT = "agents.routine.edit"
    const val RUNS_EMPTY = "agents.routine.runsEmpty"
    const val OLDER_RUNS = "agents.routine.olderRuns"
    const val RUN = "agents.run"
    const val FORM = "agents.form"
    const val FORM_SAVE = "agents.form.save"
    const val FORM_ERRORS = "agents.form.errors"
    const val SKILL = "agents.skill"
    const val SKILL_TOGGLE = "agents.skill.toggle"
    const val SKILL_DELETE = "agents.skill.delete"
    const val SKILL_EDIT = "agents.skill.edit"
    const val SKILL_FORK = "agents.skill.fork"
    const val MEMORY_FILE = "agents.memoryFile"
    const val MEMORY_EDIT = "agents.memoryFile.edit"
    const val MEMORY_SAVE = "agents.memoryFile.save"
    const val MEMORY_FORGET = "agents.memoryFile.forget"
    const val MEMORY_DELETE = "agents.memoryFile.delete"
    const val NOTICE = "agents.notice"

    fun tab(t: AgentTab) = "agents.tab.${t.name.lowercase()}"
    fun routine(id: String) = "agents.routine.$id"
    fun routineSwitch(id: String) = "agents.routine.$id.switch"
    fun skill(key: String) = "agents.skill.$key"
    fun appSkillSwitch(key: String) = "agents.skill.$key.switch"
    fun memoryFile(path: String) = "agents.memory.$path"
    fun memoryGroup(g: MemoryGroup) = "agents.memory.group.${g.name.lowercase()}"
    fun knowledge(id: String) = "agents.knowledge.$id"
    fun activity(i: Int) = "agents.activity.$i"
    fun agent(id: String) = "agents.directory.$id"
    fun run(id: String) = "agents.run.$id"
    fun template(key: String) = "agents.template.$key"
    fun color(slot: Int) = "agents.settings.color.$slot"
}

@Composable
@ReadOnlyComposable
fun tabLabel(t: AgentTab): String = when (t) {
    AgentTab.OVERVIEW -> stringResource(R.string.kernel_agents_tabOverview)
    AgentTab.SKILLS -> stringResource(R.string.kernel_agents_tabSkills)
    AgentTab.ROUTINES -> stringResource(R.string.kernel_agents_tabRoutines)
    AgentTab.MEMORY -> stringResource(R.string.kernel_agentProfileTabMemory)
    AgentTab.KNOWLEDGE -> stringResource(R.string.kernel_agents_tabKnowledge)
    AgentTab.ACTIVITY -> stringResource(R.string.kernel_agents_tabActivity)
    AgentTab.SETTINGS -> stringResource(R.string.kernel_agents_tabSettings)
}

@Composable
@ReadOnlyComposable
fun kindLabel(kind: AgentKind?): String? = when (kind) {
    AgentKind.ROLE -> stringResource(R.string.kernel_agents_kindRole)
    AgentKind.PERSONAL -> stringResource(R.string.kernel_agents_kindPersonal)
    AgentKind.SYSTEM -> stringResource(R.string.kernel_agents_kindSystem)
    null -> null
}

/** An agent's name as people read it ("{User}'s agent" in the viewer's language). */
@Composable
@ReadOnlyComposable
fun agentName(raw: String): String = agentDisplayName(raw)

private fun clock(hour: Int, minute: Int): String {
    val c = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, hour); set(Calendar.MINUTE, minute) }
    return DateFormat.getTimeInstance(DateFormat.SHORT, Locale.getDefault()).format(c.time)
}

private fun weekday(day: Int): String {
    val c = Calendar.getInstance().apply { set(Calendar.DAY_OF_WEEK, day + 1) }
    return java.text.SimpleDateFormat("EEEE", Locale.getDefault()).format(c.time)
}

/** A schedule in words (web `describeSchedule`), never a preset's cron. */
@Composable
@ReadOnlyComposable
fun scheduleText(s: ScheduleText): String = when (s) {
    ScheduleText.None -> stringResource(R.string.kernel_agentUi_schedule_none)
    is ScheduleText.Daily -> stringResource(R.string.kernel_agentUi_schedule_daily, clock(s.hour, s.minute))
    is ScheduleText.Weekdays -> stringResource(R.string.kernel_agentUi_schedule_weekdays, clock(s.hour, s.minute))
    is ScheduleText.Weekly -> stringResource(R.string.kernel_agentUi_schedule_weekly, weekday(s.dayOfWeek), clock(s.hour, s.minute))
    is ScheduleText.Monthly -> stringResource(R.string.kernel_agentUi_schedule_monthly, clock(s.hour, s.minute))
    is ScheduleText.Custom -> s.cron
    is ScheduleText.WhenEvent -> stringResource(R.string.kernel_agentUi_schedule_whenEvent, s.label)
    ScheduleText.WhenAnyEvent -> stringResource(R.string.kernel_agentUi_schedule_whenAnyEvent)
    ScheduleText.Once -> stringResource(R.string.kernel_agentUi_schedule_once)
    is ScheduleText.OnceAt -> stringResource(R.string.kernel_agentUi_schedule_onceAt, dateTime(s.epochMs))
}

fun dateTime(ms: Long): String = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, Locale.getDefault()).format(Date(ms))

/** "in 3 hours", "2 days ago": the platform's relative time. */
fun relative(ms: Long, now: Long): String =
    DateUtils.getRelativeTimeSpanString(ms, now, DateUtils.MINUTE_IN_MILLIS).toString().replaceFirstChar { it.lowercase(Locale.getDefault()) }

fun relativeIso(iso: String?, now: Long): String? = RoutineSchedule.parseInstant(iso)?.let { relative(it, now) }

/** A routine's lifecycle status in the web's words (an unknown one with its underscores opened). */
@Composable
@ReadOnlyComposable
fun routineStatusText(status: String): String = when (RoutineStatus.routineKey(status)) {
    "kernel.agents.status.active" -> stringResource(R.string.kernel_agents_status_active)
    "kernel.agents.status.completed" -> stringResource(R.string.kernel_agents_status_completed)
    "kernel.agents.status.pausedUser" -> stringResource(R.string.kernel_agents_status_pausedUser)
    "kernel.agents.status.pausedScopeMismatch" -> stringResource(R.string.kernel_agents_status_pausedScopeMismatch)
    "kernel.agents.status.pausedNoCredits" -> stringResource(R.string.kernel_agents_status_pausedNoCredits)
    else -> RoutineStatus.humanize(status)
}

/** A run's outcome in the web's words. A no-credits status carries no top-up link anywhere (S14). */
@Composable
@ReadOnlyComposable
fun runStatusText(status: String): String = when (RoutineStatus.runKey(status)) {
    "kernel.agents.status.running" -> stringResource(R.string.kernel_agents_status_running)
    "kernel.agents.status.succeeded" -> stringResource(R.string.kernel_agents_status_succeeded)
    "kernel.agents.status.failed" -> stringResource(R.string.kernel_agents_status_failed)
    "kernel.agents.status.noRun" -> stringResource(R.string.kernel_agents_status_noRun)
    "kernel.agents.status.skippedScopeMismatch" -> stringResource(R.string.kernel_agents_status_skippedScopeMismatch)
    "kernel.agents.status.skippedNoCredits" -> stringResource(R.string.kernel_agents_status_skippedNoCredits)
    "kernel.agents.status.waitingApproval" -> stringResource(R.string.kernel_agents_status_waitingApproval)
    "kernel.agents.status.waitingMailbox" -> stringResource(R.string.kernel_agents_status_waitingMailbox)
    "kernel.agents.status.mailboxWaitExpired" -> stringResource(R.string.kernel_agents_status_mailboxWaitExpired)
    "kernel.agents.status.mailboxWaitDismissed" -> stringResource(R.string.kernel_agents_status_mailboxWaitDismissed)
    else -> RoutineStatus.humanize(status)
}

@Composable
@ReadOnlyComposable
fun groupLabel(g: RoutineGroup): String = when (g) {
    RoutineGroup.RUNNING -> stringResource(R.string.kernel_agents_groupRoutinesOn)
    RoutineGroup.SWITCHED_OFF -> stringResource(R.string.kernel_agents_groupRoutinesOff)
}

@Composable
@ReadOnlyComposable
fun memoryGroupLabel(g: MemoryGroup): String = when (g) {
    MemoryGroup.INDEX -> stringResource(R.string.kernel_agentMemoryGroupIndex)
    MemoryGroup.TOPICS -> stringResource(R.string.kernel_agentMemoryGroupTopics)
    MemoryGroup.EPISODES -> stringResource(R.string.kernel_agentMemoryGroupEpisodes)
    MemoryGroup.CHECKPOINTS -> stringResource(R.string.kernel_agentMemoryGroupCheckpoints)
}

@Composable
@ReadOnlyComposable
fun colorLabel(c: AgentColor): String = when (c) {
    AgentColor.VIOLET -> stringResource(R.string.kernel_agents_colorViolet)
    AgentColor.BLUE -> stringResource(R.string.kernel_agents_colorBlue)
    AgentColor.ORANGE -> stringResource(R.string.kernel_agents_colorOrange)
    AgentColor.GREEN -> stringResource(R.string.kernel_agents_colorGreen)
    AgentColor.PINK -> stringResource(R.string.kernel_agents_colorPink)
    AgentColor.TEAL -> stringResource(R.string.kernel_agents_colorTeal)
    AgentColor.RED -> stringResource(R.string.kernel_agents_colorRed)
    AgentColor.SLATE -> stringResource(R.string.kernel_agents_colorSlate)
}

fun AgentColor.color(): Color = Color(0xFF000000 or rgb)

/** The activity row's words: the catalog's when it names the event, else the server's summary. */
@Composable
@ReadOnlyComposable
fun activityText(key: String?, summary: String): String = when (key) {
    "kernel.agentUi.activity.message_create" -> stringResource(R.string.kernel_agentUi_activity_message_create)
    "kernel.agentUi.activity.agent_local_session_reply" -> stringResource(R.string.kernel_agentUi_activity_agent_local_session_reply)
    "kernel.agentUi.activity.agent_local_session_turn" -> stringResource(R.string.kernel_agentUi_activity_agent_local_session_turn)
    "kernel.agentUi.activity.routine_status" -> stringResource(R.string.kernel_agentUi_activity_routine_status)
    "kernel.agentUi.activity.routine_run_completed" -> stringResource(R.string.kernel_agentUi_activity_routine_run_completed)
    "kernel.agentUi.activity.sub_run_create" -> stringResource(R.string.kernel_agentUi_activity_sub_run_create)
    "kernel.agentUi.activity.sub_run_update" -> stringResource(R.string.kernel_agentUi_activity_sub_run_update)
    "kernel.agentUi.activity.memory_file_edited" -> stringResource(R.string.kernel_agentUi_activity_memory_file_edited)
    "kernel.agentUi.activity.memory_fact_written" -> stringResource(R.string.kernel_agentUi_activity_memory_fact_written)
    "kernel.agentUi.activity.memory_episode_written" -> stringResource(R.string.kernel_agentUi_activity_memory_episode_written)
    "kernel.agentUi.activity.memory_episode_rebuilt" -> stringResource(R.string.kernel_agentUi_activity_memory_episode_rebuilt)
    "kernel.agentUi.activity.memory_index_rebuilt" -> stringResource(R.string.kernel_agentUi_activity_memory_index_rebuilt)
    "kernel.agentUi.activity.memory_thread_forgotten" -> stringResource(R.string.kernel_agentUi_activity_memory_thread_forgotten)
    "kernel.agentUi.activity.approval_request_create" -> stringResource(R.string.kernel_agentUi_activity_approval_request_create)
    "kernel.agentUi.activity.approval_request_update" -> stringResource(R.string.kernel_agentUi_activity_approval_request_update)
    "kernel.agentUi.activity.ask" -> stringResource(R.string.kernel_agentUi_activity_ask)
    else -> summary
}

@Composable
@ReadOnlyComposable
fun noticeText(n: AgentNotice): String = when (n) {
    AgentNotice.Offline -> stringResource(R.string.native_agents_offlineWrite)
    AgentNotice.SaveFailed -> stringResource(R.string.kernel_agents_saveFailed)
    AgentNotice.Saved -> stringResource(R.string.kernel_agentUi_saved)
    AgentNotice.DeleteFailed -> stringResource(R.string.native_agents_deleteFailed)
    AgentNotice.ToggleFailed -> stringResource(R.string.kernel_agents_saveFailed)
    AgentNotice.RunQueued -> stringResource(R.string.native_agents_runQueued)
    AgentNotice.RunFailed -> stringResource(R.string.kernel_agentForms_runFailed)
    is AgentNotice.AddedToChannel -> stringResource(R.string.native_agents_addedToChannel, n.name)
    AgentNotice.AddFailed -> stringResource(R.string.kernel_agents_addToChannelFailed)
    is AgentNotice.Forgotten -> stringResource(R.string.native_agents_forgotten)
    AgentNotice.ForgetFailed -> stringResource(R.string.kernel_agentMemoryForgetFailed)
    AgentNotice.ArchiveBlocked -> stringResource(R.string.kernel_agentArchiveBlocked)
    AgentNotice.Archived -> stringResource(R.string.kernel_agentUi_archived)
    AgentNotice.ArchiveFailed -> stringResource(R.string.kernel_somethingWentWrong)
    is AgentNotice.Picture -> when (n.refusal) {
        PictureRefusal.TOO_LARGE -> stringResource(R.string.kernel_agents_pictureTooLarge)
        PictureRefusal.UNSUPPORTED -> stringResource(R.string.kernel_agents_pictureUnsupported)
        null -> stringResource(R.string.kernel_agents_pictureFailed)
    }
    AgentNotice.ColorFailed -> stringResource(R.string.kernel_agents_colorFailed)
    AgentNotice.TemplateOn -> stringResource(R.string.kernel_agentUi_saved)
    AgentNotice.TemplateFailed -> stringResource(R.string.native_agents_templateFailed)
    AgentNotice.MessageFailed -> stringResource(R.string.kernel_somethingWentWrong)
}
