// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import kotlinx.serialization.Serializable
import sh.liaison.core.contract.CreateRoutineRequest
import sh.liaison.core.contract.CreateRoutineRequestAgentReasoningLevel
import sh.liaison.core.contract.CreateRoutineRequestApprover
import sh.liaison.core.contract.CreateRoutineRequestKind
import sh.liaison.core.contract.CreateRoutineRequestVisibility
import sh.liaison.core.contract.ListRoutineRunsDataItem
import sh.liaison.core.contract.ListRoutinesDataItem
import sh.liaison.core.contract.UpdateRoutineRequest

/** A routine's name as people read it: its title when it has one (web `routineLabel`). */
fun ListRoutinesDataItem.label(): String = title?.takeIf { it.isNotBlank() } ?: name

/** A routine's list group (web: Running / Switched off). */
enum class RoutineGroup { RUNNING, SWITCHED_OFF }

/** One list row, keyed by the routine's id. */
data class RoutineRowView(val routine: ListRoutinesDataItem, val nextRunAt: Long?) {
    val id: String get() = routine.id
    val done: Boolean get() = routine.status == "completed"

    /** Paused for a reason other than done (paused by the person, missing access, no credits). */
    val paused: Boolean get() = routine.status != "active" && routine.status != "completed"
    val schedule: ScheduleText get() = RoutineSchedule.text(routine.kind, routine.cron, routine.runAt, routine.event)

    /** The last run's status: the list's `lastRun` (includeLastRun), else the routine's own fields. */
    val lastRunStatus: String? get() = routine.lastRun?.status ?: routine.lastRunStatus
}

/** A list section: a header only when both groups exist (one group draws none, as on the web). */
data class RoutineSection(val group: RoutineGroup?, val rows: List<RoutineRowView>)

object Routines {
    /**
     * An agent's routines as the web's Routines tab lists them: done ones last, then by name;
     * grouped Running / Switched off when both exist. [nowMs] reads each next run.
     */
    fun sections(all: List<ListRoutinesDataItem>, nowMs: Long): List<RoutineSection> {
        val sorted = all.sortedWith(compareBy<ListRoutinesDataItem>({ if (it.status == "completed") 1 else 0 }, { it.label().lowercase() }))
        val rows = sorted.map { RoutineRowView(it, RoutineSchedule.nextFire(it.enabled, it.kind, it.cron, it.timezone, nowMs)) }
        val on = rows.filter { it.routine.enabled }
        val off = rows.filter { !it.routine.enabled }
        if (on.isEmpty() || off.isEmpty()) return if (rows.isEmpty()) emptyList() else listOf(RoutineSection(null, rows))
        return listOf(RoutineSection(RoutineGroup.RUNNING, on), RoutineSection(RoutineGroup.SWITCHED_OFF, off))
    }

    /** A realtime `kernel:routine` change applied in place to the one row it names (keyed: no whole rebuild). */
    fun apply(all: List<ListRoutinesDataItem>, change: AgentChange): List<ListRoutinesDataItem> = when (change) {
        is AgentChange.RoutineStatus -> all.map { r ->
            if (r.id != change.routineId) r else r.copy(
                status = change.status ?: r.status,
                lastRunAt = change.ranAt ?: r.lastRunAt,
                lastRunError = if (change.hasLastRunError) change.lastRunError else r.lastRunError,
            )
        }
        is AgentChange.RoutineRun -> all.map { r ->
            if (r.id != change.routineId) r else r.copy(lastRunAt = change.ranAt ?: r.lastRunAt, lastRunStatus = change.status ?: r.lastRunStatus, lastRun = null)
        }
        is AgentChange.RoutineEnabled -> all.map { r -> if (r.id != change.routineId) r else r.copy(enabled = change.enabled) }
        else -> all
    }

    /** A run list with a completed run merged in (a node run listed first as dispatched settles under the same id). */
    fun mergeRun(runs: List<ListRoutineRunsDataItem>, run: ListRoutineRunsDataItem): List<ListRoutineRunsDataItem> =
        if (runs.any { it.id == run.id }) runs.map { if (it.id == run.id) run else it } else listOf(run) + runs

    /** Older runs appended once each (paging by the oldest id). */
    fun appendRuns(loaded: List<ListRoutineRunsDataItem>, older: List<ListRoutineRunsDataItem>): List<ListRoutineRunsDataItem> {
        val seen = loaded.mapTo(HashSet()) { it.id }
        return loaded + older.filter { it.id !in seen }
    }

    /** The server's run page size: a full page means there may be more. */
    const val RUN_PAGE: Int = 50
}

/** What a routine fires on. */
enum class RoutineTrigger { SCHEDULE, ONCE, EVENT }

/** Why a routine form cannot be sent yet. */
enum class RoutineProblem { NAME, DESCRIPTION, PROMPT, SCHEDULE, TIME, EVENT }

/**
 * The New / Edit routine form (web `RoutineCreate.tsx` / `RoutineDetail.tsx` edit): name,
 * description, instructions, when it runs, the scopes it may use, who approves its gated
 * actions, model and reasoning. What is sent is what the form shows; an edit sends the whole
 * form (PUT is set-style, a resend is harmless).
 */
@Serializable
data class RoutineDraft(
    val name: String = "",
    val description: String = "",
    val prompt: String = "",
    val trigger: RoutineTrigger = RoutineTrigger.SCHEDULE,
    val preset: SchedulePreset = SchedulePreset.DAILY,
    val time: String = "09:00",
    val dayOfWeek: Int = 1,
    val customCron: String = "",
    val runAt: String = "",
    val event: String = "",
    val timezone: String = "UTC",
    val scopes: List<String> = emptyList(),
    val approver: String = "default",
    val modelId: String? = null,
    val reasoning: String? = null,
    val enabled: Boolean = true,
) {
    /** The cron the form stands for (null when not a schedule or not readable). */
    val cron: String?
        get() {
            if (trigger != RoutineTrigger.SCHEDULE) return null
            if (preset == SchedulePreset.CUSTOM) return customCron.trim().takeIf { it.split(Regex("\\s+")).size == 5 }
            val (h, m) = RoutineSchedule.parseTime(time) ?: return null
            return RoutineSchedule.cronOf(preset, h, m, dayOfWeek)
        }

    /** What still stops a save, in the form's order (empty: it can be sent). */
    fun problems(nowMs: Long): List<RoutineProblem> = buildList {
        if (name.isBlank()) add(RoutineProblem.NAME)
        if (description.isBlank()) add(RoutineProblem.DESCRIPTION)
        if (prompt.isBlank()) add(RoutineProblem.PROMPT)
        when (trigger) {
            RoutineTrigger.SCHEDULE -> if (preset != SchedulePreset.CUSTOM && RoutineSchedule.parseTime(time) == null) add(RoutineProblem.TIME) else if (cron == null) add(RoutineProblem.SCHEDULE)
            RoutineTrigger.ONCE -> {
                val at = RoutineSchedule.parseInstant(runAt)
                if (at == null || at <= nowMs) add(RoutineProblem.TIME)
            }
            RoutineTrigger.EVENT -> if (event.isBlank()) add(RoutineProblem.EVENT)
        }
    }

    private val kindWire: CreateRoutineRequestKind
        get() = when (trigger) {
            RoutineTrigger.SCHEDULE -> CreateRoutineRequestKind.RECURRING
            RoutineTrigger.ONCE -> CreateRoutineRequestKind.SCHEDULED
            RoutineTrigger.EVENT -> CreateRoutineRequestKind.EVENT
        }

    private val approverWire: CreateRoutineRequestApprover
        get() = if (approver == "owner") CreateRoutineRequestApprover.OWNER else CreateRoutineRequestApprover.DEFAULT

    private val reasoningWire: CreateRoutineRequestAgentReasoningLevel?
        get() = CreateRoutineRequestAgentReasoningLevel.entries.firstOrNull { it.wire == reasoning && it != CreateRoutineRequestAgentReasoningLevel.UNKNOWN }

    /** The create body for the agent [ownerAgentId] (a routine made on an agent's page is the agent's, personal). */
    fun create(ownerAgentId: String): CreateRoutineRequest = CreateRoutineRequest(
        name = name.trim(),
        description = description.trim(),
        prompt = prompt,
        kind = kindWire,
        cron = cron,
        timezone = if (trigger == RoutineTrigger.SCHEDULE) timezone else null,
        runAt = if (trigger == RoutineTrigger.ONCE) runAt.trim() else null,
        event = if (trigger == RoutineTrigger.EVENT) event.trim() else null,
        scopes = scopes,
        approver = approverWire,
        agentModelId = modelId,
        agentReasoningLevel = reasoningWire,
        enabled = enabled,
        ownerAgentId = ownerAgentId,
        visibility = CreateRoutineRequestVisibility.PERSONAL,
    )

    /** The edit body: the whole form. */
    fun update(): UpdateRoutineRequest = UpdateRoutineRequest(
        name = name.trim(),
        description = description.trim(),
        prompt = prompt,
        kind = kindWire,
        cron = cron,
        timezone = if (trigger == RoutineTrigger.SCHEDULE) timezone else null,
        runAt = if (trigger == RoutineTrigger.ONCE) runAt.trim() else null,
        event = if (trigger == RoutineTrigger.EVENT) event.trim() else null,
        scopes = scopes,
        approver = approverWire,
        agentModelId = modelId,
        agentReasoningLevel = reasoningWire,
    )

    companion object {
        /** A new routine's form, in the device's zone. */
        fun blank(timezone: String): RoutineDraft = RoutineDraft(timezone = timezone)

        /** An existing routine's form. */
        fun of(r: ListRoutinesDataItem, deviceZone: String): RoutineDraft {
            val shape = RoutineSchedule.shapeOf(r.cron)
            return RoutineDraft(
                name = r.name,
                description = r.description,
                prompt = r.prompt,
                trigger = when (r.kind) {
                    "event" -> RoutineTrigger.EVENT
                    "scheduled" -> RoutineTrigger.ONCE
                    else -> RoutineTrigger.SCHEDULE
                },
                preset = shape.preset,
                time = shape.time,
                dayOfWeek = shape.dayOfWeek,
                customCron = if (shape.preset == SchedulePreset.CUSTOM) r.cron.orEmpty() else "",
                runAt = r.runAt.orEmpty(),
                event = r.event.orEmpty(),
                timezone = r.timezone ?: deviceZone,
                scopes = r.scopes,
                approver = r.approver,
                modelId = r.agentModelId,
                reasoning = r.agentReasoningLevel,
                enabled = r.enabled,
            )
        }
    }
}

/** The event catalogue grouped by app for the event picker, narrowed by [query] (event or its label). */
fun routineEventGroups(events: List<sh.liaison.core.contract.ListRoutineEventsDataItem>, query: String): List<Pair<String, List<sh.liaison.core.contract.ListRoutineEventsDataItem>>> {
    val q = query.trim().lowercase()
    return events
        .filter { q.isEmpty() || it.event.lowercase().contains(q) || RoutineSchedule.eventLabel(it.event).lowercase().contains(q) }
        .groupBy { it.app }
        .toList()
        .sortedBy { it.first }
}
