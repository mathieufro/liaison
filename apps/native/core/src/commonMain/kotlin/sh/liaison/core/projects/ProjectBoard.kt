// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import sh.liaison.core.contract.MoveTaskRequest

/** One status lane of a board: its status and its top-level tasks in board order. */
data class BoardLane(val status: ProjectStatus, val tasks: List<ProjectTask>) {
    val count: Int get() = tasks.size
}

/** One row of the list view: a task at its [depth] under its parent (a tree). */
data class TaskTreeRow(val task: ProjectTask, val depth: Int, val hasChildren: Boolean)

/**
 * The board and list of one project, as the web's ProjectWorkspace lays them out: lanes in
 * status order, each with its top-level tasks by position; the list a tree of every task,
 * subtasks under their parent. Pure: the screens draw what this returns.
 */
object ProjectBoard {
    /** The project's statuses in board order. */
    fun statuses(project: Project): List<ProjectStatus> = project.statuses.sortedWith(compareBy({ it.order }, { it.label }))

    /** One lane per status (even empty), each with its top-level tasks by position. */
    fun lanes(project: Project, tasks: List<ProjectTask>): List<BoardLane> {
        val roots = tasks.filter { it.parentTaskId == null || tasks.none { t -> t.id == it.parentTaskId } }
        val byStatus = roots.groupBy { it.statusId }
        return statuses(project).map { s -> BoardLane(s, byStatus[s.id].orEmpty().sortedWith(TASK_ORDER)) }
    }

    /** Every task as a tree: roots by status order then position, children under their parent. */
    fun tree(project: Project, tasks: List<ProjectTask>): List<TaskTreeRow> {
        val statusOrder = statuses(project).withIndex().associate { (i, s) -> s.id to i }
        val ids = tasks.map { it.id }.toSet()
        val children = tasks.filter { it.parentTaskId != null && it.parentTaskId in ids }.groupBy { it.parentTaskId!! }
        val roots = tasks.filter { it.parentTaskId == null || it.parentTaskId !in ids }
            .sortedWith(compareBy<ProjectTask>({ statusOrder[it.statusId] ?: Int.MAX_VALUE }).then(TASK_ORDER))
        val out = ArrayList<TaskTreeRow>(tasks.size)
        val seen = HashSet<String>()
        fun walk(t: ProjectTask, depth: Int) {
            if (!seen.add(t.id)) return
            val kids = children[t.id].orEmpty().sortedWith(TASK_ORDER)
            out += TaskTreeRow(t, depth, kids.isNotEmpty())
            kids.forEach { walk(it, depth + 1) }
        }
        roots.forEach { walk(it, 0) }
        return out
    }

    /** "Move to…" a status: the task goes to the end of that lane (the server's own default). */
    fun moveToStatus(statusId: String): MoveTaskRequest = MoveTaskRequest(statusId = statusId)

    /**
     * The lane a phone board opens on: the first one holding tasks when the first status is
     * empty (no backlog yet read as an empty project), else the first. [taskCounts] in lane order.
     */
    fun openingLane(taskCounts: List<Int>): Int {
        if (taskCounts.firstOrNull() != 0) return 0
        return taskCounts.indexOfFirst { it > 0 }.coerceAtLeast(0)
    }

    /**
     * Move up / Move down inside its lane: the request that puts [taskId] one place earlier
     * ([up]) or later, or null when it is already first / last.
     */
    fun moveInLane(lane: BoardLane, taskId: String, up: Boolean): MoveTaskRequest? {
        val i = lane.tasks.indexOfFirst { it.id == taskId }
        if (i == -1) return null
        return if (up) {
            if (i == 0) null else MoveTaskRequest(statusId = lane.status.id, beforeTaskId = lane.tasks[i - 1].id)
        } else {
            if (i == lane.tasks.lastIndex) null else MoveTaskRequest(statusId = lane.status.id, afterTaskId = lane.tasks[i + 1].id)
        }
    }

    /**
     * The tasks as they look once [move] of [taskId] lands (optimistic): its status set and
     * its position between its new neighbours, so the card shows where it goes at once. The
     * server's echo replaces it; a refusal restores the list it came from.
     */
    fun applyMove(tasks: List<ProjectTask>, taskId: String, move: MoveTaskRequest): List<ProjectTask> {
        val task = tasks.firstOrNull { it.id == taskId } ?: return tasks
        val statusId = move.statusId ?: task.statusId
        val lane = tasks.filter { it.id != taskId && it.statusId == statusId && it.parentTaskId == task.parentTaskId }.sortedWith(TASK_ORDER)
        fun pos(id: String?) = id?.let { a -> lane.firstOrNull { it.id == a }?.position }
        val before = pos(move.beforeTaskId)
        val after = pos(move.afterTaskId)
        val position = when {
            before != null -> {
                val prev = lane.lastOrNull { it.position < before }?.position
                if (prev != null) (prev + before) / 2 else before - 1
            }
            after != null -> {
                val next = lane.firstOrNull { it.position > after }?.position
                if (next != null) (after + next) / 2 else after + 1
            }
            else -> (lane.maxOfOrNull { it.position } ?: 0.0) + 1
        }
        return tasks.map { if (it.id == taskId) it.copy(statusId = statusId, position = position) else it }
    }

    /** [tasks] with the server's [echo] of one task in place of the local copy (or added). */
    fun withTask(tasks: List<ProjectTask>, echo: ProjectTask): List<ProjectTask> =
        if (tasks.any { it.id == echo.id }) tasks.map { if (it.id == echo.id) echo else it } else tasks + echo

    /**
     * A refused move put back: only [taskId]'s status and position return to what [before]
     * held. Everything else in [current] stays, so a task created, changed or removed by a
     * realtime refetch during the move is kept as the server said.
     */
    fun putBack(current: List<ProjectTask>, before: List<ProjectTask>, taskId: String): List<ProjectTask> {
        val was = before.firstOrNull { it.id == taskId } ?: return current
        return current.map { if (it.id == taskId) it.copy(statusId = was.statusId, position = was.position) else it }
    }

    /** The task's lane status, read for its card ("Move to…" lists the others). */
    fun otherStatuses(project: Project, task: ProjectTask): List<ProjectStatus> = statuses(project).filter { it.id != task.statusId }

    private val TASK_ORDER: Comparator<ProjectTask> = compareBy<ProjectTask>({ it.position }, { it.number ?: Long.MAX_VALUE }, { it.id })
}

/** A board's filters (the web's "Filter by release" and "Filter by label"), sent to the server. */
data class TaskFilter(
    /** A release name, or [NO_RELEASE] for tasks without one; null: every task. */
    val release: String? = null,
    /** Label group id to value id. */
    val labels: Map<String, String> = emptyMap(),
) {
    val isEmpty: Boolean get() = release == null && labels.isEmpty()

    /** The `labels` query value: a JSON object, or null when no label is chosen. */
    val labelsQuery: String?
        get() = if (labels.isEmpty()) null else kotlinx.serialization.json.JsonObject(labels.mapValues { kotlinx.serialization.json.JsonPrimitive(it.value) }).toString()

    /** A stable key for this filter (the cache keeps one board per project and filter). */
    val cacheKey: String
        get() = "r:${release.orEmpty()}|l:" + labels.entries.sortedBy { it.key }.joinToString(",") { "${it.key}=${it.value}" }

    companion object {
        /** The server's value for "tasks without a release". */
        const val NO_RELEASE: String = "__none__"
    }
}
