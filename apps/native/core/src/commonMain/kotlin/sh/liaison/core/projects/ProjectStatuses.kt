// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.AddProjectStatusRequest
import sh.liaison.core.contract.CreateProjectDataStatusesItem
import sh.liaison.core.contract.MigrateProjectStatusTasksRequest
import sh.liaison.core.contract.ReorderProjectStatusesRequest
import sh.liaison.core.contract.UpdateProjectRequest
import sh.liaison.core.contract.UpdateProjectStatusRequest

/** One column of a project's board as the statuses page edits it. */
data class EditableStatus(val id: String, val label: String, val terminal: Boolean, val order: Double) {
    companion object {
        fun of(s: CreateProjectDataStatusesItem): EditableStatus = EditableStatus(s.id, s.label, s.terminal, s.order)
    }
}

/** The project as its settings page opens: name, description, statuses in board order. */
data class ProjectSettingsSnapshot(val name: String, val description: String, val statuses: List<EditableStatus>)

/** One task field of the project as the settings page lists it (label, wire type, required). */
data class FieldSummary(val key: String, val label: String, val type: String, val required: Boolean)

/** What deleting a status answered: gone, or tasks still use it (move them first, then delete). */
sealed interface StatusDelete {
    data object Deleted : StatusDelete

    /** `status_in_use`: [targets] are the statuses its tasks can move to. */
    data class InUse(val targets: List<EditableStatus>) : StatusDelete
}

/**
 * The project's settings a phone edits (web project settings: name and description,
 * StatusManager, DeleteStatusDialog): rename the project, add a status, rename it, set
 * "Counts as done", move it up or down, delete it (moving its tasks to another status
 * first when some still use it). Every call answers the statuses in board order.
 */
class ProjectSettingsClient(private val api: LiaisonApi) {
    @Throws(ApiError::class, CancellationException::class)
    suspend fun load(projectId: String): ProjectSettingsSnapshot =
        api.getProject(projectId).let { p -> ProjectSettingsSnapshot(p.name, p.description.orEmpty(), sorted(p.statuses.map(EditableStatus::of))) }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun statuses(projectId: String): List<EditableStatus> = sorted(api.getProject(projectId).statuses.map(EditableStatus::of))

    /** The project's task fields (`GET /api/projects/:id/fields`), in their order. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun fields(projectId: String): List<FieldSummary> =
        api.getProjectFields(projectId).fields.map { FieldSummary(it.key, it.label, it.type.wire, it.required == true) }

    /** Name and description (a blank description clears it). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun rename(projectId: String, name: String, description: String?) {
        val n = name.trim()
        require(n.isNotEmpty()) { "a project needs a name" }
        api.updateProject(projectId, UpdateProjectRequest(name = n, description = description?.trim().orEmpty()))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun add(projectId: String, label: String): List<EditableStatus> {
        val l = label.trim()
        require(l.isNotEmpty()) { "a status needs a label" }
        api.addProjectStatus(projectId, AddProjectStatusRequest(label = l))
        return statuses(projectId)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun relabel(projectId: String, statusId: String, label: String): List<EditableStatus> {
        val l = label.trim()
        require(l.isNotEmpty()) { "a status needs a label" }
        api.updateProjectStatus(projectId, statusId, UpdateProjectStatusRequest(label = l))
        return statuses(projectId)
    }

    /** "Counts as done": a done column (done-vs-remaining rollups, completion dates). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setTerminal(projectId: String, statusId: String, terminal: Boolean): List<EditableStatus> {
        api.updateProjectStatus(projectId, statusId, UpdateProjectStatusRequest(terminal = terminal))
        return statuses(projectId)
    }

    /**
     * Moves [statusId] one place up ([by] -1) or down (+1) in [order] (the board's status ids,
     * in order); at an end nothing is sent and null is answered.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun move(projectId: String, order: List<String>, statusId: String, by: Int): List<EditableStatus>? {
        val next = reorderedIds(order, statusId, by) ?: return null
        return sorted(api.reorderProjectStatuses(projectId, ReorderProjectStatusesRequest(next)).map(EditableStatus::of))
    }

    /** Deletes [statusId]; `status_in_use` answers the statuses its tasks can move to instead. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun delete(projectId: String, statusId: String): StatusDelete =
        try {
            api.deleteProjectStatus(projectId, statusId)
            StatusDelete.Deleted
        } catch (e: ApiError.Http) {
            if (e.status == 409 && e.code == STATUS_IN_USE) StatusDelete.InUse(statuses(projectId).filter { it.id != statusId }) else throw e
        }

    /** Moves every task of [statusId] to [targetId], then deletes [statusId] (web "Move & delete"). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun moveTasksAndDelete(projectId: String, statusId: String, targetId: String) {
        require(statusId != targetId) { "the target is another status" }
        api.migrateProjectStatusTasks(projectId, statusId, MigrateProjectStatusTasksRequest(targetId))
        api.deleteProjectStatus(projectId, statusId)
    }

    companion object {
        const val STATUS_IN_USE: String = "status_in_use"

        fun sorted(list: List<EditableStatus>): List<EditableStatus> = list.sortedBy { it.order }

        /** The board order after moving [statusId] by [by] places; null at an end or unknown. */
        fun reordered(current: List<EditableStatus>, statusId: String, by: Int): List<String>? =
            reorderedIds(sorted(current).map { it.id }, statusId, by)

        fun reorderedIds(order: List<String>, statusId: String, by: Int): List<String>? {
            val ids = order.toMutableList()
            val from = ids.indexOf(statusId)
            val to = from + by
            if (from < 0 || to !in ids.indices) return null
            ids.removeAt(from)
            ids.add(to, statusId)
            return ids
        }
    }
}
