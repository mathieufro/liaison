// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.AppToolAnswer
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.AddTaskChecklistItemsRequest
import sh.liaison.core.contract.AddTaskChecklistItemsRequestItemsItem
import sh.liaison.core.contract.CreateProjectRequest
import sh.liaison.core.contract.CreateTaskRequest
import sh.liaison.core.contract.ListProjectReleasesDataItem
import sh.liaison.core.contract.MoveTaskRequest
import sh.liaison.core.contract.RouteSpec
import sh.liaison.core.contract.Routes
import sh.liaison.core.contract.UpdateTaskRequest

/** What a projects write answered: done, or parked for approval (nothing ran yet). */
sealed interface ProjectWrite {
    data class Done(val data: JsonElement) : ProjectWrite

    data class Pending(val approvalRequestId: String?) : ProjectWrite
}

/** A label group and its values (`labels.list`), for the label filter and a task's labels. */
@Serializable
data class LabelGroup(val id: String, val name: String, val values: List<LabelValue> = emptyList())

@Serializable
data class LabelValue(val id: String, val name: String)

@Serializable
private data class LabelGroups(val groups: List<LabelGroup> = emptyList())

@Serializable
private data class ResolvedTask(val id: String, val projectId: String)

/**
 * The projects app for the native screens: the web's REST reads and writes (`/api/projects`)
 * plus the app's tools through the native tool routes (`/api/app-tools/projects/<tool>`).
 * Creates carry the screen's request key (RequestKeys) so a create pressed again after a lost
 * answer runs once; a move names its target (status, neighbours), so sending it again lands
 * the task where it already is.
 */
class ProjectsClient(private val api: LiaisonApi) {
    /** What the signed-in person's scopes allow (to show only what they may do). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun permissions(): ProjectPermissions =
        ProjectPermissions.of(sh.liaison.core.auth.TokenScopes.of(api.auth.currentAccessToken()))

    // ---- directory and home -------------------------------------------------------------

    /** Every project of [archived] ("exclude", "only", "include"), the paging followed to the end. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun allProjects(archived: String = "exclude"): List<ProjectRow> {
        val out = ArrayList<ProjectRow>()
        var cursor: String? = null
        var pages = 0
        do {
            val page = api.listProjects(archived = archived, cursor = cursor, limit = PAGE)
            out += page.items
            cursor = page.nextCursor
            pages++
        } while (cursor != null && page.items.isNotEmpty() && pages < MAX_PAGES)
        return out
    }

    /** The tasks the person was involved in over [days] (1..90), narrowed by release and labels. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun involved(days: Int = INVOLVED_DEFAULT_DAYS, filter: TaskFilter = TaskFilter(), projectId: String? = null): List<InvolvedTask> =
        api.listInvolvedTasks(
            days = days.coerceIn(1, INVOLVED_MAX_DAYS),
            projectId = projectId,
            release = filter.release,
            labels = filter.labelsQuery,
            limit = INVOLVED_LIMIT,
        ).items

    /** The release names tasks carry, with their counts (the release filter). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun releases(): List<ListProjectReleasesDataItem> = api.listProjectReleases()

    /** The org's live label groups (the label filter, a task's labels). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun labels(): List<LabelGroup> =
        read(Routes.appToolProjectsLabelsList, JsonObject(emptyMap()), LabelGroups.serializer()).groups

    // ---- one project ----------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun project(projectId: String): Project = api.getProject(projectId)

    /** The project's live tasks, narrowed by [filter]. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun tasks(projectId: String, filter: TaskFilter = TaskFilter()): List<ProjectTask> =
        api.listProjectTasks(projectId, release = filter.release, labels = filter.labelsQuery).items

    /** The project's Trash: deleted tasks, which "Put back" restores. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun trash(projectId: String): List<ProjectTask> = api.listProjectTasks(projectId, archived = "only").items

    @Throws(ApiError::class, CancellationException::class)
    suspend fun dealBoard(projectId: String): DealBoard = api.getDealBoard(projectId)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createProject(name: String, description: String?, timeBudgets: Boolean, key: String): Project =
        api.createProject(
            CreateProjectRequest(name = name.trim(), description = description?.trim()?.takeIf { it.isNotEmpty() }, timeBudgets = timeBudgets.takeIf { it }),
            idempotencyKey = key,
        )

    @Throws(ApiError::class, CancellationException::class)
    suspend fun archive(projectId: String): Project = api.archiveProject(projectId)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun restore(projectId: String): Project = api.restoreProject(projectId)

    // ---- tasks ---------------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun createTask(projectId: String, title: String, statusId: String?, key: String, parentTaskId: String? = null): ProjectTask =
        api.createTask(projectId, CreateTaskRequest(title = title.trim(), statusId = statusId, parentTaskId = parentTaskId), idempotencyKey = key)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun move(projectId: String, taskId: String, move: MoveTaskRequest): ProjectTask = api.moveTask(projectId, taskId, move)

    /** A task by id alone (a link, a push): its project first, then its detail. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun projectOfTask(taskId: String): String =
        read(Routes.appToolProjectsGet, buildJsonObject { put("taskId", taskId) }, ResolvedTask.serializer()).projectId

    @Throws(ApiError::class, CancellationException::class)
    suspend fun task(projectId: String, taskId: String): TaskDetail = api.getTask(projectId, taskId)

    /**
     * Change a task's meta through the app's update tool, which takes null to clear
     * (assignee, due date, release); [edit] names only what changes. [key] (ProjectsKeys.update)
     * keeps a gated edit sent again after a lost answer from parking a second approval.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun update(taskId: String, edit: TaskEdit, key: String? = null): ProjectWrite = write(Routes.appToolProjectsUpdate, key) {
        put("taskId", taskId)
        edit.apply(this)
    }

    /**
     * Sets one of the task's field values (web TaskFieldsSection: the task PATCH with only the
     * changed key, [TaskFields.change]); a value the project's field refuses answers 422 naming it.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setField(projectId: String, taskId: String, change: UpdateTaskRequest): ProjectTask =
        api.updateTask(projectId, taskId, change)

    /** Soft delete: the task and its subtasks go to Trash. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun delete(projectId: String, taskId: String) {
        api.deleteTask(projectId, taskId)
    }

    /** "Put back" from Trash. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun restoreTask(projectId: String, taskId: String): ProjectTask = api.restoreTask(projectId, taskId)

    // ---- checklist ------------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun checklist(projectId: String, taskId: String): TaskChecklist = api.getTaskChecklist(projectId, taskId)

    /**
     * Adds one item. [key] (ProjectsKeys.checklistAdd) makes an add sent again after a lost
     * answer add it once; a replayed answer carries no items (re-read the checklist).
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun addChecklistItem(projectId: String, taskId: String, title: String, key: String? = null): List<ChecklistItem> =
        api.addTaskChecklistItems(
            projectId,
            taskId,
            AddTaskChecklistItemsRequest(listOf(AddTaskChecklistItemsRequestItemsItem(title = title.trim()))),
            idempotencyKey = key,
        ).items

    /**
     * A state at a level. A state with a note posts the note to the task's discussion, so
     * [key] (ProjectsKeys.checklistState) makes it run once when sent again after a lost answer.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setValidation(projectId: String, taskId: String, itemId: String, levelId: String?, state: ChecklistState, note: String? = null, key: String? = null): List<ChecklistItem> =
        api.setTaskChecklistValidations(projectId, taskId, Checklists.validationBody(itemId, levelId, state, note), idempotencyKey = key).items

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeChecklistItem(projectId: String, taskId: String, itemId: String) {
        api.removeTaskChecklistItem(projectId, taskId, itemId)
    }

    // ---- deals ------------------------------------------------------------------------------

    /**
     * The reason a deal was lost (optional, after a move to a lost stage). The tool keeps a
     * reason only together with `outcome: "lost"` (the web sends both); the deal is already
     * lost, so only the reason is saved. [LostReasonWrite.NotSaved] when the answer says the
     * deal is not lost (the reason was not kept).
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setLostReason(taskId: String, reason: String, key: String? = null): LostReasonWrite =
        when (val w = write(Routes.appToolProjectsDealsUpdate, key) {
            put("taskId", taskId)
            put("outcome", "lost")
            put("reason", reason.trim())
        }) {
            is ProjectWrite.Pending -> LostReasonWrite.Pending(w.approvalRequestId)
            is ProjectWrite.Done -> Deals.lostReasonAnswer(w.data)
        }

    // ---- time and budgets ---------------------------------------------------------------------

    /** The capacity of ISO [week] (null: this week); with [taskId], who could take it. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun capacity(week: String?, taskId: String? = null): Capacity =
        read(Routes.appToolProjectsCapacityGet, buildJsonObject {
            week?.let { put("week", it) }
            taskId?.let { put("taskId", it) }
        }, Capacity.serializer())

    /** "Move to {name}" (or its Undo, [toUserId] null: unassigned again). Immediate, never gated. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun capacityMove(taskId: String, toUserId: String?): CapacityMove =
        read(Routes.appToolProjectsCapacityMove, buildJsonObject {
            put("taskId", taskId)
            put("toUserId", toUserId?.let { JsonPrimitive(it) } ?: JsonNull)
        }, CapacityMove.serializer())

    @Throws(ApiError::class, CancellationException::class)
    suspend fun timesheet(projectId: String, month: String): Timesheet =
        read(Routes.appToolProjectsTimesheetGet, buildJsonObject {
            put("projectId", projectId)
            put("month", month)
        }, Timesheet.serializer())

    /** Export the month as "pdf" or "csv"; a partial month first answers [TimesheetExport.NeedsConfirm]. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun exportTimesheet(projectId: String, month: String, format: String, acceptPartial: Boolean): TimesheetExport {
        val a = read(Routes.appToolProjectsTimesheetExport, buildJsonObject {
            put("projectId", projectId)
            put("month", month)
            put("format", format)
            if (acceptPartial) put("acceptPartial", true)
        }, TimesheetExportAnswer.serializer())
        val fileId = a.fileId
        return when {
            a.needsConfirm -> TimesheetExport.NeedsConfirm(a.coverageLine)
            fileId != null -> TimesheetExport.File(fileId, a.filename ?: "dated-hours.$format", a.format ?: format)
            else -> throw ApiError.Decode("timesheet_export answered without a file", null, null)
        }
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun reconcile(reconciliationId: String): ReconcileCard =
        read(Routes.appToolProjectsReconcileGet, buildJsonObject { put("reconciliationId", reconciliationId) }, ReconcileCard.serializer())

    // ---- plumbing -----------------------------------------------------------------------------

    private suspend fun <T> read(route: RouteSpec, params: JsonObject, serializer: KSerializer<T>): T =
        when (val answer = api.runAppTool(route, params)) {
            is AppToolAnswer.Done -> try {
                decodeTool(serializer, answer.data)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                throw ApiError.Decode(e.message ?: "unreadable ${route.path} answer", null, e)
            }
            // A read is never gated; a parked read is an answer the screen cannot use.
            is AppToolAnswer.Blocked -> throw ApiError.Decode("${route.path} answered with an approval", null, null)
        }

    private suspend fun write(route: RouteSpec, key: String?, params: JsonObjectBuilder.() -> Unit): ProjectWrite =
        when (val answer = api.runAppTool(route, buildJsonObject(params), idempotencyKey = key)) {
            is AppToolAnswer.Done -> ProjectWrite.Done(answer.data)
            is AppToolAnswer.Blocked -> ProjectWrite.Pending(
                ((answer.blocked as? JsonObject)?.get("approvalRequestId") as? JsonPrimitive)?.takeIf { it.isString }?.content,
            )
        }

    companion object {
        const val PAGE: Int = 100
        const val MAX_PAGES: Int = 50
        const val INVOLVED_DEFAULT_DAYS: Int = 14
        const val INVOLVED_MAX_DAYS: Int = 90
        const val INVOLVED_LIMIT: Int = 200
    }
}

/**
 * One change to a task's meta. Each field is [Unset] (left alone), or a value; for the
 * clearable ones a null clears it (Unassign, no due date, no release).
 */
data class TaskEdit(
    val title: String? = null,
    val description: String? = null,
    val statusId: String? = null,
    val priority: TaskPriority? = null,
    val blocked: Boolean? = null,
    val assigneeId: Clearable<String>? = null,
    val dueDate: Clearable<String>? = null,
    val release: Clearable<String>? = null,
    /** Label group id to value id (null value: the group's label removed). */
    val labels: Map<String, String?>? = null,
) {
    internal fun apply(b: JsonObjectBuilder) {
        title?.let { b.put("title", it) }
        description?.let { b.put("description", it) }
        statusId?.let { b.put("statusId", it) }
        priority?.let { b.put("priority", it.wire) }
        blocked?.let { b.put("blocked", it) }
        assigneeId?.let { b.put("assigneeId", it.value?.let(::JsonPrimitive) ?: JsonNull) }
        dueDate?.let { b.put("dueDate", it.value?.let(::JsonPrimitive) ?: JsonNull) }
        release?.let { b.put("release", it.value?.let(::JsonPrimitive) ?: JsonNull) }
        labels?.let { l -> b.put("labels", JsonObject(l.mapValues { (_, v) -> v?.let(::JsonPrimitive) ?: JsonNull })) }
    }

    /** The edit's content, for its request key (the same change sent again keeps its key). */
    val fingerprint: String
        get() = buildJsonObject { apply(this) }.toString()
}

/** A value that may be cleared: [value] null clears it. */
data class Clearable<T>(val value: T?)

/**
 * The request-key actions and payloads of the projects writes that may be sent again after a
 * lost answer (`RequestKeys.key(action, payload)`): the same action with the same content keeps
 * its key until an answer arrives, so the server runs it once.
 */
object ProjectsKeys {
    fun update(taskId: String): String = "update:$taskId"

    fun checklistAdd(taskId: String): String = "checklist-add:$taskId"

    fun checklistAddPayload(title: String): String = title.trim()

    fun checklistState(itemId: String, levelId: String?): String = "checklist-state:$itemId:${levelId.orEmpty()}"

    fun checklistStatePayload(state: ChecklistState, note: String?): String = "${state.name}|${note?.trim().orEmpty()}"

    fun lostReason(taskId: String): String = "lost-reason:$taskId"

    fun lostReasonPayload(reason: String): String = reason.trim()
}
