// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.realtime.RealtimeEvent

/**
 * What a realtime frame means for the projects screens (the projects app's emits: project,
 * project_status, task, deal, task_checklist_item, label, reconciliation, time_feature).
 * Each screen refetches what it shows when a change names it, keeping its rows keyed so the
 * list does not jump.
 */
sealed interface ProjectChange {
    /** A project changed (created, updated, archived, restored, its time feature). */
    data class ProjectChanged(val projectId: String, val action: String) : ProjectChange

    /** A project's status columns changed. */
    data class Statuses(val projectId: String?) : ProjectChange

    /** A task changed (or its deal, or its checklist): [projectId] when the event names it. */
    data class TaskChanged(val taskId: String, val projectId: String?, val action: String) : ProjectChange

    /** The org's label catalogue changed. */
    data object Labels : ProjectChange

    /** A planned vs done card changed. */
    data class Reconcile(val reconciliationId: String) : ProjectChange

    /** The socket resumed without the events it missed: every screen refetches. */
    data object Resync : ProjectChange

    /** Whether a screen showing [projectId] (null: the projects home) refetches for this change. */
    fun concerns(projectId: String?): Boolean = when (this) {
        Resync, Labels -> true
        is ProjectChanged -> projectId == null || this.projectId == projectId
        is Statuses -> projectId == null || this.projectId == null || this.projectId == projectId
        is TaskChanged -> projectId == null || this.projectId == null || this.projectId == projectId
        is Reconcile -> false
    }

    /** Whether a task screen showing [taskId] refetches for this change. */
    fun concernsTask(taskId: String, projectId: String?): Boolean = when (this) {
        Resync, Labels -> true
        is TaskChanged -> this.taskId == taskId
        is Statuses -> this.projectId == null || this.projectId == projectId
        is ProjectChanged -> this.projectId == projectId
        is Reconcile -> false
    }

    companion object {
        const val APP: String = "projects"

        /** The projects meaning of [event], or null when it is not the projects app's. */
        fun of(event: RealtimeEvent): ProjectChange? {
            if (event is RealtimeEvent.ResyncRequired) return Resync
            if (event !is RealtimeEvent.Event) return null
            val p = event.payload
            if (p.app != APP) return null
            val data = p.data as? JsonObject
            fun str(key: String) = (data?.get(key) as? JsonPrimitive)?.contentOrNull
            return when (p.entity) {
                "project" -> (p.entityId ?: str("id"))?.let { ProjectChanged(it, p.action) }
                "time_feature" -> (str("projectId") ?: p.entityId)?.let { ProjectChanged(it, p.action) }
                "project_status" -> Statuses(str("projectId"))
                "task" -> (p.entityId ?: str("id"))?.let { TaskChanged(it, str("projectId"), p.action) }
                "deal" -> (str("taskId") ?: p.entityId)?.let { TaskChanged(it, str("projectId"), p.action) }
                "task_checklist_item" -> (str("taskId") ?: str("task_id"))?.let { TaskChanged(it, str("projectId"), p.action) }
                "label" -> Labels
                "reconciliation" -> (str("reconciliationId") ?: p.entityId)?.let { Reconcile(it) }
                else -> null
            }
        }
    }
}
