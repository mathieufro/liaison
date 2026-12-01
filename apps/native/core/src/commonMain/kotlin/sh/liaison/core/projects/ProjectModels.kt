// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlinx.serialization.json.Json
import sh.liaison.core.auth.TokenScopes
import sh.liaison.core.contract.CreateProjectData
import sh.liaison.core.contract.CreateProjectDataKind
import sh.liaison.core.contract.CreateProjectDataStatusesItem
import sh.liaison.core.contract.GetDealBoardData
import sh.liaison.core.contract.GetDealBoardDataColumnsItem
import sh.liaison.core.contract.GetDealBoardDataColumnsItemDealsItem
import sh.liaison.core.contract.GetTaskChecklistData
import sh.liaison.core.contract.GetTaskChecklistDataItemsItem
import sh.liaison.core.contract.GetTaskData
import sh.liaison.core.contract.ListInvolvedTasksDataItemsItem
import sh.liaison.core.contract.ListProjectsDataItemsItem
import sh.liaison.core.contract.ListProjectTasksDataItemsItem

// The projects screens read the contract's own types under these names.

/** A project row of the directory (`GET /api/projects`). */
typealias ProjectRow = ListProjectsDataItemsItem

/** A project with its statuses, fields and validation levels (`GET /api/projects/:id`). */
typealias Project = CreateProjectData

/** One status column of a project's board. */
typealias ProjectStatus = CreateProjectDataStatusesItem

/** A task as the board and the list read it (`GET /api/projects/:id/tasks`). */
typealias ProjectTask = ListProjectTasksDataItemsItem

/** One task with its status history (`GET /api/projects/:id/tasks/:taskId`). */
typealias TaskDetail = GetTaskData

/** A task the person was recently involved in (`GET /api/projects/involved`). */
typealias InvolvedTask = ListInvolvedTasksDataItemsItem

/** A task's checklist: items, the project's validation levels, the counters. */
typealias TaskChecklist = GetTaskChecklistData

/** One checklist item with its states per validation level. */
typealias ChecklistItem = GetTaskChecklistDataItemsItem

/** A pipeline's deal board (`GET /api/projects/:id/deals/board`). */
typealias DealBoard = GetDealBoardData

/** One stage column of a deal board. */
typealias DealColumn = GetDealBoardDataColumnsItem

/** One deal card on a deal board. */
typealias Deal = GetDealBoardDataColumnsItemDealsItem

/** Reads the projects app's tool answers: unknown fields ignored, absent ones defaulted. */
val ProjectsJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
}

/** The task priorities, in the web's order (`TASK_PRIORITIES`). */
enum class TaskPriority(val wire: String) {
    LOW("low"),
    NORMAL("normal"),
    HIGH("high"),
    URGENT("urgent"),
    ;

    companion object {
        fun of(wire: String?): TaskPriority = entries.firstOrNull { it.wire == wire } ?: NORMAL
    }
}

/** Whether [this] project is a sales pipeline (a board whose tasks are deals). */
val Project.isPipeline: Boolean get() = kind == CreateProjectDataKind.PIPELINE

/** Whether [this] project is archived: no task, status or field edit is offered then. */
val Project.isArchived: Boolean get() = archivedAt != null

/**
 * The projects actions a person's scopes allow (web `hasScope`), to SHOW only what they may
 * do; the server still decides every call.
 */
data class ProjectPermissions(
    val projectsRead: Boolean = false,
    val projectsWrite: Boolean = false,
    val tasksRead: Boolean = false,
    val tasksWrite: Boolean = false,
    val capacityRead: Boolean = false,
    val datedSheetRead: Boolean = false,
    val reconcileRead: Boolean = false,
    val dealsRead: Boolean = false,
    val dealsWrite: Boolean = false,
) {
    /** "Move to {name}" on the capacity board needs both (the tool's required scopes). */
    val capacityMove: Boolean get() = capacityRead && tasksWrite

    companion object {
        val NONE: ProjectPermissions = ProjectPermissions()

        fun of(granted: List<String>): ProjectPermissions {
            fun has(s: String) = TokenScopes.granted(s, granted)
            return ProjectPermissions(
                projectsRead = has("projects:projects:read"),
                projectsWrite = has("projects:projects:write"),
                tasksRead = has("projects:tasks:read"),
                tasksWrite = has("projects:tasks:write"),
                capacityRead = has("projects:capacity:read"),
                datedSheetRead = has("projects:dated_sheet:read"),
                reconcileRead = has("projects:reconcile:read"),
                dealsRead = has("projects:deals:read"),
                dealsWrite = has("projects:deals:write"),
            )
        }
    }
}
