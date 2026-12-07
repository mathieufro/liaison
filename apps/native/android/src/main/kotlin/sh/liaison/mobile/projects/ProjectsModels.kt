// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.contract.ListProjectReleasesDataItem
import sh.liaison.core.contract.MoveTaskRequest
import sh.liaison.core.projects.BoardSnapshot
import sh.liaison.core.projects.Capacity
import sh.liaison.core.projects.CapacityMove
import sh.liaison.core.projects.ChecklistState
import sh.liaison.core.projects.Checklists
import sh.liaison.core.projects.DealBoard
import sh.liaison.core.projects.Deals
import sh.liaison.core.projects.InvolvedTask
import sh.liaison.core.projects.LostReasonWrite
import sh.liaison.core.projects.Project
import sh.liaison.core.projects.ProjectBoard
import sh.liaison.core.projects.ProjectChange
import sh.liaison.core.projects.ProjectPermissions
import sh.liaison.core.projects.ProjectRow
import sh.liaison.core.projects.ProjectTask
import sh.liaison.core.projects.ProjectWrite
import sh.liaison.core.projects.ProjectsCache
import sh.liaison.core.projects.ProjectsClient
import sh.liaison.core.projects.ProjectsKeys
import sh.liaison.core.projects.ProjectsHomeSnapshot
import sh.liaison.core.projects.ReconcileCard
import sh.liaison.core.projects.TaskChecklist
import sh.liaison.core.projects.TaskEdit
import sh.liaison.core.projects.TaskFields
import sh.liaison.core.projects.TaskFilter
import sh.liaison.core.projects.TaskSnapshot
import sh.liaison.core.projects.Timesheet
import sh.liaison.core.projects.TimesheetExport
import sh.liaison.core.projects.isArchived
import sh.liaison.core.projects.isPipeline
import sh.liaison.mobile.app.WorkspaceModel

/** Why a screen has nothing to show: never drawn as an empty state (checklist item 10). */
enum class LoadProblem {
    /** The server did not answer: Retry. */
    FAILED,

    /** 403 / 404: the item is gone or no longer open to the person. */
    GONE,
}

/** A screen's read: what it shows, whether that is a stale copy, and why it may be missing. */
data class Loaded<T>(
    val value: T? = null,
    val loading: Boolean = true,
    val stale: Boolean = false,
    val problem: LoadProblem? = null,
)

/** A one-line message under a screen (a toast), sometimes with Undo. */
sealed interface ProjectNotice {
    data object Offline : ProjectNotice
    data object Pending : ProjectNotice
    data object MoveFailed : ProjectNotice
    data object UpdateFailed : ProjectNotice
    data object Deleted : ProjectNotice
    data object DeleteFailed : ProjectNotice
    data object Restored : ProjectNotice
    data object RestoreFailed : ProjectNotice
    data object Archived : ProjectNotice
    data object ArchiveFailed : ProjectNotice
    data object Unarchived : ProjectNotice
    data object UnarchiveFailed : ProjectNotice
    data object ChecklistFailed : ProjectNotice
    data object LinkCopied : ProjectNotice
    data class KeyCopied(val key: String) : ProjectNotice
    data class DealMoved(val key: String, val stage: String, val undo: (() -> Unit)?) : ProjectNotice
    data object DealUndoFailed : ProjectNotice
    data object LostReasonSaved : ProjectNotice
    data object LostReasonFailed : ProjectNotice
    data class CapacityMoved(val move: CapacityMove, val undo: (() -> Unit)?) : ProjectNotice
    data class CapacityMoveFailed(val task: String) : ProjectNotice
    data object ExportFailed : ProjectNotice
    data object OpenFailed : ProjectNotice
}

/** What every projects model shares: the client, the offline copies, the error handler. */
class ProjectsDeps(
    val client: ProjectsClient,
    private val cacheOf: () -> ProjectsCache?,
    private val onError: (ApiError) -> Unit = {},
) {
    suspend fun <T> cached(read: (ProjectsCache) -> T?): T? = withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { read(it) }.getOrNull() } }

    suspend fun store(write: (ProjectsCache) -> Unit) {
        withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { write(it) } } }
    }

    fun handle(e: ApiError) = onError(e)

    companion object {
        /** For [workspace]: its API, and the offline copies of the signed-in person (none before sign-in or without a cache). */
        fun of(workspace: WorkspaceModel): ProjectsDeps = ProjectsDeps(
            ProjectsClient(workspace.connection.api),
            cacheOf = {
                val cache = workspace.connection.cache
                val scope = workspace.connection.sessionScope.value
                if (cache != null && scope != null) ProjectsCache(cache, scope) else null
            },
            onError = workspace::handle,
        )
    }
}

internal fun Throwable.problem(): LoadProblem =
    if (this is ApiError.Http && (status == 403 || status == 404)) LoadProblem.GONE else LoadProblem.FAILED

/** The projects app's time and budgets are off: no project uses them (`feature_off`, or a project's `planning_off`). */
internal fun Throwable?.isTimeBudgetsOff(): Boolean =
    this is ApiError.Http && status == 409 && (code == "feature_off" || code == "planning_off")

internal fun Throwable.isUnreachable(): Boolean = this is ApiError.Offline || (this is ApiError.Http && isServerError)

/**
 * A screen's refetch on realtime changes: one at a time, debounced, and an answer that
 * arrives after a newer request started is dropped (TKT-6).
 */
internal class Refetcher(private val scope: CoroutineScope, private val run: suspend () -> Unit) {
    private var job: Job? = null

    fun schedule(delayMillis: Long = 400) {
        job?.cancel()
        job = scope.launch {
            delay(delayMillis)
            run()
        }
    }

    fun now() {
        job?.cancel()
        job = scope.launch { run() }
    }
}

// ---- projects home ------------------------------------------------------------------------

data class ProjectsHomeState(
    val projects: Loaded<List<ProjectRow>> = Loaded(),
    val involved: Loaded<List<InvolvedTask>> = Loaded(),
    val releases: List<ListProjectReleasesDataItem> = emptyList(),
    val release: String? = null,
    val archived: Loaded<List<ProjectRow>>? = null,
    val permissions: ProjectPermissions = ProjectPermissions.NONE,
    val creating: Boolean = false,
)

/** The projects home: the active directory (paging to the end), the involved tasks, the archived list. */
class ProjectsHomeModel(private val deps: ProjectsDeps, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    private val _state = MutableStateFlow(ProjectsHomeState())
    val state: StateFlow<ProjectsHomeState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private var seq = 0
    private val refetch = Refetcher(scope) { load() }

    fun start() {
        scope.launch {
            deps.cached { it.home() }?.let { c ->
                _state.update { s -> if (s.projects.value == null) s.copy(projects = Loaded(c.value.projects, loading = true, stale = c.stale)) else s }
            }
            _state.update { it.copy(permissions = runCatching { deps.client.permissions() }.getOrDefault(ProjectPermissions.NONE)) }
            load()
        }
    }

    fun onChange(change: ProjectChange) {
        if (change.concerns(null)) refetch.schedule()
    }

    fun retry() = refetch.now()

    suspend fun load() {
        val mine = ++seq
        val release = _state.value.release
        try {
            val projects = deps.client.allProjects()
            if (mine != seq) return
            _state.update { it.copy(projects = Loaded(projects, loading = false)) }
            deps.store { it.putHome(ProjectsHomeSnapshot(projects)) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine != seq) return
            (e as? ApiError)?.let(deps::handle)
            _state.update { s -> s.copy(projects = s.projects.copy(loading = false, stale = s.projects.value != null, problem = if (s.projects.value == null) e.problem() else null)) }
        }
        try {
            val involved = deps.client.involved(filter = TaskFilter(release = release))
            if (mine != seq) return
            _state.update { it.copy(involved = Loaded(involved, loading = false)) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine != seq) return
            _state.update { it.copy(involved = Loaded(null, loading = false, problem = LoadProblem.FAILED)) }
        }
        runCatching { deps.client.releases() }.getOrNull()?.let { r -> if (mine == seq) _state.update { it.copy(releases = r) } }
    }

    fun setRelease(release: String?) {
        _state.update { it.copy(release = release, involved = it.involved.copy(loading = true)) }
        refetch.now()
    }

    fun loadArchived() {
        _state.update { it.copy(archived = Loaded()) }
        scope.launch {
            val answer = runCatching { deps.client.allProjects(archived = "only") }
            _state.update { it.copy(archived = Loaded(answer.getOrNull(), loading = false, problem = answer.exceptionOrNull()?.problem())) }
        }
    }

    /** New project: one create per press, kept by its request key until an answer (TKT-1). */
    fun create(name: String, description: String?, timeBudgets: Boolean, onDone: (Project?) -> Unit, onNotice: (ProjectNotice) -> Unit) {
        if (_state.value.creating || name.isBlank()) return
        if (offline()) return onNotice(ProjectNotice.Offline)
        val action = "create-project"
        val key = keys.key(action, "$name|$description|$timeBudgets")
        _state.update { it.copy(creating = true) }
        scope.launch {
            try {
                val project = deps.client.createProject(name, description, timeBudgets, key)
                keys.answered(action)
                onDone(project)
                load()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed(action, e)
                onNotice(ProjectNotice.UpdateFailed)
            } finally {
                _state.update { it.copy(creating = false) }
            }
        }
    }
}

// ---- one project -------------------------------------------------------------------------

data class ProjectState(
    val board: Loaded<BoardSnapshot> = Loaded(),
    val filter: TaskFilter = TaskFilter(),
    val showList: Boolean = false,
    val deals: Loaded<DealBoard>? = null,
    val trash: Loaded<List<ProjectTask>>? = null,
    val permissions: ProjectPermissions = ProjectPermissions.NONE,
    val busy: Boolean = false,
    /** Asks for the lost reason of the deal just moved to a lost stage. */
    val askLostReason: String? = null,
)

/**
 * One project's board and list: the project and its tasks (the offline copy first), moves
 * shown at once and put back on a refusal, creates with a request key, archive and Trash,
 * the deal board of a pipeline.
 */
class ProjectModel(
    private val deps: ProjectsDeps,
    val projectId: String,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (ProjectNotice) -> Unit,
) {
    private val _state = MutableStateFlow(ProjectState())
    val state: StateFlow<ProjectState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private var seq = 0
    private val refetch = Refetcher(scope) { load() }

    fun start() {
        scope.launch {
            deps.cached { it.board(projectId) }?.let { c ->
                _state.update { s -> if (s.board.value == null) s.copy(board = Loaded(c.value, loading = true, stale = c.stale)) else s }
            }
            _state.update { it.copy(permissions = runCatching { deps.client.permissions() }.getOrDefault(ProjectPermissions.NONE)) }
            load()
        }
    }

    fun onChange(change: ProjectChange) {
        if (change.concerns(projectId)) refetch.schedule()
    }

    fun retry() = refetch.now()

    suspend fun load() {
        val mine = ++seq
        val filter = _state.value.filter
        try {
            val project = deps.client.project(projectId)
            val tasks = deps.client.tasks(projectId, filter)
            if (mine != seq) return
            val snap = BoardSnapshot(project, tasks)
            _state.update { it.copy(board = Loaded(snap, loading = false)) }
            if (filter.isEmpty) deps.store { it.putBoard(snap) }
            if (project.isPipeline) loadDeals(mine)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine != seq) return
            (e as? ApiError)?.let(deps::handle)
            val problem = e.problem()
            if (problem == LoadProblem.GONE) deps.store { it.forgetBoard(projectId) }
            _state.update { s ->
                s.copy(
                    board = if (problem == LoadProblem.GONE) Loaded(null, loading = false, problem = problem)
                    else s.board.copy(loading = false, stale = s.board.value != null, problem = if (s.board.value == null) problem else null),
                )
            }
        }
    }

    private suspend fun loadDeals(mine: Int) {
        val answer = runCatching { deps.client.dealBoard(projectId) }
        if (mine != seq) return
        _state.update { it.copy(deals = Loaded(answer.getOrNull(), loading = false, problem = answer.exceptionOrNull()?.let { LoadProblem.FAILED })) }
    }

    fun setFilter(filter: TaskFilter) {
        _state.update { it.copy(filter = filter) }
        refetch.now()
    }

    fun setShowList(list: Boolean) = _state.update { it.copy(showList = list) }

    private fun guard(): Boolean {
        if (offline()) {
            notify(ProjectNotice.Offline)
            return false
        }
        val s = _state.value
        if (s.busy) return false
        return s.board.value?.project?.isArchived != true
    }

    /**
     * Move [taskId] ("Move to…" a status, or up / down in its lane): shown at once, the
     * server's echo replaces it, a refusal puts the board back and says so. The request
     * names its target, so sending it again lands the task where it already is.
     */
    fun move(taskId: String, move: MoveTaskRequest) {
        if (!guard()) return
        val before = _state.value.board.value ?: return
        _state.update { it.copy(busy = true, board = it.board.copy(value = before.copy(tasks = ProjectBoard.applyMove(before.tasks, taskId, move)))) }
        scope.launch {
            try {
                val echo = deps.client.move(projectId, taskId, move)
                _state.update { s -> s.copy(board = s.board.copy(value = s.board.value?.let { it.copy(tasks = ProjectBoard.withTask(it.tasks, echo)) })) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Only the moved task goes back: a realtime refetch during the move may
                // already have brought newer tasks, which stay.
                _state.update { s -> s.copy(board = s.board.copy(value = s.board.value?.let { it.copy(tasks = ProjectBoard.putBack(it.tasks, before.tasks, taskId)) })) }
                notify(if (e.isUnreachable()) ProjectNotice.Offline else ProjectNotice.MoveFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    /** A deal moved to another stage: "{key} moved to {stage}." with Undo; a lost stage asks why. */
    fun moveDeal(taskId: String, statusId: String) {
        if (!guard()) return
        val board = _state.value.deals?.value ?: return
        val from = Deals.columnOf(board, taskId) ?: return
        val to = board.columns.firstOrNull { it.statusId == statusId } ?: return
        val deal = from.deals.first { it.taskId == taskId }
        _state.update { it.copy(busy = true, deals = it.deals?.copy(value = Deals.applyMove(board, taskId, statusId))) }
        scope.launch {
            try {
                deps.client.move(projectId, taskId, ProjectBoard.moveToStatus(statusId))
                notify(ProjectNotice.DealMoved(deal.key, to.label) { undoDeal(taskId, from.statusId) })
                if (Deals.isLost(to)) _state.update { it.copy(askLostReason = taskId) }
                refetch.schedule()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { s -> s.copy(deals = s.deals?.let { d -> d.copy(value = d.value?.let { Deals.putBack(it, taskId, from.statusId) }) }) }
                notify(if (e.isUnreachable()) ProjectNotice.Offline else ProjectNotice.MoveFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    private fun undoDeal(taskId: String, statusId: String) {
        scope.launch {
            val ok = runCatching { deps.client.move(projectId, taskId, ProjectBoard.moveToStatus(statusId)) }.isSuccess
            if (!ok) notify(ProjectNotice.DealUndoFailed)
            refetch.now()
        }
    }

    fun saveLostReason(taskId: String, reason: String) {
        _state.update { it.copy(askLostReason = null) }
        if (reason.isBlank()) return
        val action = ProjectsKeys.lostReason(taskId)
        val key = keys.key(action, ProjectsKeys.lostReasonPayload(reason))
        scope.launch {
            val answer = runCatching { deps.client.setLostReason(taskId, reason, key) }
            answer.exceptionOrNull()?.let { if (it is CancellationException) throw it; keys.failed(action, it) } ?: keys.answered(action)
            notify(
                when (answer.getOrNull()) {
                    LostReasonWrite.Saved -> ProjectNotice.LostReasonSaved
                    is LostReasonWrite.Pending -> ProjectNotice.Pending
                    // Not kept (the deal is no longer lost) or no answer: never "saved".
                    is LostReasonWrite.NotSaved, null -> ProjectNotice.LostReasonFailed
                },
            )
        }
    }

    fun dismissLostReason() = _state.update { it.copy(askLostReason = null) }

    /** New task (or deal): one create per press, its key kept until an answer (TKT-1, TKT-10). */
    fun createTask(title: String, statusId: String?, onDone: (ProjectTask?) -> Unit) {
        if (!guard() || title.isBlank()) return
        val action = "create-task"
        val key = keys.key(action, "$title|$statusId")
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                val task = deps.client.createTask(projectId, title, statusId, key)
                keys.answered(action)
                _state.update { s -> s.copy(board = s.board.copy(value = s.board.value?.let { it.copy(tasks = ProjectBoard.withTask(it.tasks, task)) })) }
                onDone(task)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed(action, e)
                notify(if (e.isUnreachable()) ProjectNotice.Offline else ProjectNotice.UpdateFailed)
                onDone(null)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun archive(restore: Boolean) {
        if (offline()) return notify(ProjectNotice.Offline)
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                val project = if (restore) deps.client.restore(projectId) else deps.client.archive(projectId)
                _state.update { s -> s.copy(board = s.board.copy(value = s.board.value?.copy(project = project))) }
                notify(if (restore) ProjectNotice.Unarchived else ProjectNotice.Archived)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notify(if (restore) ProjectNotice.UnarchiveFailed else ProjectNotice.ArchiveFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun openTrash() {
        _state.update { it.copy(trash = Loaded()) }
        scope.launch {
            val answer = runCatching { deps.client.trash(projectId) }
            _state.update { it.copy(trash = Loaded(answer.getOrNull(), loading = false, problem = answer.exceptionOrNull()?.problem())) }
        }
    }

    fun closeTrash() = _state.update { it.copy(trash = null) }

    /** "Put back": the task leaves Trash and returns to the board. */
    fun restoreTask(taskId: String) {
        if (offline()) return notify(ProjectNotice.Offline)
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                val task = deps.client.restoreTask(projectId, taskId)
                _state.update { s ->
                    s.copy(
                        trash = s.trash?.copy(value = s.trash.value?.filter { it.id != taskId }),
                        board = s.board.copy(value = s.board.value?.let { it.copy(tasks = ProjectBoard.withTask(it.tasks, task)) }),
                    )
                }
                notify(ProjectNotice.Restored)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notify(ProjectNotice.RestoreFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }
}

// ---- one task -------------------------------------------------------------------------------

data class TaskState(
    val task: Loaded<TaskSnapshot> = Loaded(),
    /** The checklist read failed: the previous list (if any) stays, with "could not load" and Retry. */
    val checklistProblem: LoadProblem? = null,
    val permissions: ProjectPermissions = ProjectPermissions.NONE,
    val busy: Boolean = false,
    val deleted: Boolean = false,
)

/**
 * One task: its project found first (a link names the task alone), the detail and the
 * checklist (the offline copy first), edits one at a time, delete to Trash, the checklist's
 * states with a Fail note. A 403 / 404 drops the copy and says the task cannot be opened.
 */
class TaskModel(
    private val deps: ProjectsDeps,
    val taskId: String,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (ProjectNotice) -> Unit,
) {
    private val _state = MutableStateFlow(TaskState())
    val state: StateFlow<TaskState> = _state.asStateFlow()
    private var seq = 0
    private val refetch = Refetcher(scope) { load() }
    private val keys = RequestKeys()

    val projectId: String? get() = _state.value.task.value?.project?.id

    fun start() {
        scope.launch {
            deps.cached { it.task(taskId) }?.let { c ->
                _state.update { s -> if (s.task.value == null) s.copy(task = Loaded(c.value, loading = true, stale = c.stale)) else s }
            }
            _state.update { it.copy(permissions = runCatching { deps.client.permissions() }.getOrDefault(ProjectPermissions.NONE)) }
            load()
        }
    }

    fun onChange(change: ProjectChange) {
        if (change.concernsTask(taskId, projectId)) refetch.schedule()
    }

    fun retry() = refetch.now()

    suspend fun load() {
        val mine = ++seq
        try {
            val projectId = this.projectId ?: deps.client.projectOfTask(taskId)
            val detail = deps.client.task(projectId, taskId)
            val project = deps.client.project(projectId)
            val read = runCatching { deps.client.checklist(projectId, taskId) }
            read.exceptionOrNull()?.let { if (it is CancellationException) throw it }
            if (mine != seq) return
            // A failed checklist read is not "no checklist": keep the list shown (or the
            // offline copy), say it could not load, and never write it away from the cache.
            val previous: TaskChecklist? = read.getOrNull() ?: (_state.value.task.value?.checklist ?: deps.cached { it.task(taskId) }?.value?.checklist)
            if (mine != seq) return
            val snap = TaskSnapshot(detail, project, read.getOrNull() ?: previous)
            _state.update { it.copy(task = Loaded(snap, loading = false), checklistProblem = read.exceptionOrNull()?.problem()) }
            deps.store { it.putTask(snap) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (mine != seq) return
            (e as? ApiError)?.let(deps::handle)
            val problem = e.problem()
            if (problem == LoadProblem.GONE) deps.store { it.forgetTask(taskId) }
            _state.update { s ->
                s.copy(
                    task = if (problem == LoadProblem.GONE) Loaded(null, loading = false, problem = problem)
                    else s.task.copy(loading = false, stale = s.task.value != null, problem = if (s.task.value == null) problem else null),
                )
            }
        }
    }

    private fun canWrite(): Boolean {
        if (offline()) {
            notify(ProjectNotice.Offline)
            return false
        }
        val s = _state.value
        return !s.busy && s.permissions.tasksWrite && s.task.value?.project?.isArchived == false
    }

    /** One change of the task's meta (status, assignee, due date, priority, release, blocked, title, description). */
    fun edit(edit: TaskEdit) {
        if (!canWrite()) return
        val action = ProjectsKeys.update(taskId)
        // A gated edit sent again after a lost answer parks one approval, not two.
        val key = keys.key(action, edit.fingerprint)
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                when (deps.client.update(taskId, edit, key)) {
                    is ProjectWrite.Pending -> notify(ProjectNotice.Pending)
                    is ProjectWrite.Done -> Unit
                }
                keys.answered(action)
                load()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                keys.failed(action, e)
                notify(if (e.isUnreachable()) ProjectNotice.Offline else ProjectNotice.UpdateFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    /** One task field set (web TaskFieldsSection): only that key is sent; the same value sends nothing. */
    fun setField(key: String, value: JsonElement) {
        if (!canWrite()) return
        val projectId = projectId ?: return
        val change = TaskFields.change(key, _state.value.task.value?.task?.fields?.get(key), value) ?: return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                deps.client.setField(projectId, taskId, change)
                load()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notify(if (e.isUnreachable()) ProjectNotice.Offline else ProjectNotice.UpdateFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun delete() {
        if (!canWrite()) return
        val projectId = projectId ?: return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                deps.client.delete(projectId, taskId)
                deps.store { it.forgetTask(taskId) }
                notify(ProjectNotice.Deleted)
                _state.update { it.copy(deleted = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notify(ProjectNotice.DeleteFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    /**
     * One checklist write. [action] (with [payload]) holds its request key until an answer, so a
     * write sent again after a lost answer runs once; [onSaved] runs only on success (the screen
     * keeps what was typed until then).
     */
    private fun checklistWrite(
        action: String? = null,
        payload: String = "",
        onSaved: () -> Unit = {},
        block: suspend (projectId: String, key: String?) -> List<sh.liaison.core.projects.ChecklistItem>?,
    ) {
        if (!canWrite()) return
        val projectId = projectId ?: return
        val key = action?.let { keys.key(it, payload) }
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                val echoed = block(projectId, key)
                action?.let(keys::answered)
                onSaved()
                if (echoed != null) {
                    _state.update { s ->
                        val snap = s.task.value
                        val list = snap?.checklist
                        s.copy(task = s.task.copy(value = if (snap != null && list != null) snap.copy(checklist = Checklists.withItems(list, echoed)) else snap))
                    }
                }
                // The counters come from the server: read them again.
                load()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                action?.let { keys.failed(it, e) }
                notify(if (e.isUnreachable()) ProjectNotice.Offline else ProjectNotice.ChecklistFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    /** Adds an item; [onSaved] (clear the field) only once the server took it. */
    fun addChecklistItem(title: String, onSaved: () -> Unit = {}) {
        if (title.isBlank()) return
        checklistWrite(ProjectsKeys.checklistAdd(taskId), ProjectsKeys.checklistAddPayload(title), onSaved) { p, key ->
            deps.client.addChecklistItem(p, taskId, title, key)
        }
    }

    /**
     * A state at a level (null: plain checkbox mode); Fail needs [note], posted to the
     * discussion. [onSaved] (close the note) only once the server took it.
     */
    fun setState(itemId: String, levelId: String?, state: ChecklistState, note: String? = null, onSaved: () -> Unit = {}) {
        if (Checklists.needsNote(state) && note.isNullOrBlank()) return
        checklistWrite(ProjectsKeys.checklistState(itemId, levelId), ProjectsKeys.checklistStatePayload(state, note), onSaved) { p, key ->
            deps.client.setValidation(p, taskId, itemId, levelId, state, note, key)
        }
    }

    fun removeChecklistItem(itemId: String) = checklistWrite { p, _ ->
        deps.client.removeChecklistItem(p, taskId, itemId)
        _state.update { s ->
            val snap = s.task.value
            val list = snap?.checklist
            s.copy(task = s.task.copy(value = if (snap != null && list != null) snap.copy(checklist = list.copy(items = list.items.filter { it.id != itemId })) else snap))
        }
        null
    }
}

// ---- capacity --------------------------------------------------------------------------------

data class CapacityState(
    val nextWeek: Boolean = false,
    val capacity: Loaded<Capacity> = Loaded(),
    /** The task whose "Who can take this?" is open, and its candidates. */
    val candidatesFor: String? = null,
    val candidates: Loaded<Capacity>? = null,
    val busy: Boolean = false,
    /** No project of the workspace uses time and budgets (409 `feature_off`): nothing to add up, not a failure. */
    val off: Boolean = false,
)

/** The capacity board (phone variant): read and move only, every move with Undo. */
class CapacityModel(private val deps: ProjectsDeps, private val scope: CoroutineScope, private val offline: () -> Boolean, private val notify: (ProjectNotice) -> Unit, private val weekOf: (Boolean) -> String) {
    private val _state = MutableStateFlow(CapacityState())
    val state: StateFlow<CapacityState> = _state.asStateFlow()
    private var seq = 0

    fun load() {
        val mine = ++seq
        val week = weekOf(_state.value.nextWeek)
        _state.update { it.copy(capacity = it.capacity.copy(loading = true, problem = null)) }
        scope.launch {
            val answer = runCatching { deps.client.capacity(week) }
            if (mine != seq) return@launch
            val error = answer.exceptionOrNull()
            val off = error.isTimeBudgetsOff()
            _state.update { it.copy(off = off, capacity = Loaded(answer.getOrNull(), loading = false, problem = error?.takeUnless { off }?.let { LoadProblem.FAILED })) }
        }
    }

    fun setNextWeek(next: Boolean) {
        _state.update { it.copy(nextWeek = next, candidatesFor = null, candidates = null) }
        load()
    }

    fun whoCanTake(taskId: String) {
        _state.update { it.copy(candidatesFor = taskId, candidates = Loaded()) }
        val week = weekOf(_state.value.nextWeek)
        scope.launch {
            val answer = runCatching { deps.client.capacity(week, taskId) }
            _state.update { s -> if (s.candidatesFor != taskId) s else s.copy(candidates = Loaded(answer.getOrNull(), loading = false, problem = answer.exceptionOrNull()?.let { LoadProblem.FAILED })) }
        }
    }

    fun closeCandidates() = _state.update { it.copy(candidatesFor = null, candidates = null) }

    /** "Move to {name}": immediate, with Undo back to who had it. */
    fun move(taskId: String, taskTitle: String, toUserId: String) {
        if (offline()) return notify(ProjectNotice.Offline)
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                val move = deps.client.capacityMove(taskId, toUserId)
                closeCandidates()
                notify(ProjectNotice.CapacityMoved(move) { undo(move) })
                load()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notify(ProjectNotice.CapacityMoveFailed(taskTitle))
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    private fun undo(move: CapacityMove) {
        scope.launch {
            val ok = runCatching { deps.client.capacityMove(move.task.id, move.undoTo) }.isSuccess
            if (!ok) notify(ProjectNotice.CapacityMoveFailed(move.task.title))
            load()
        }
    }
}

// ---- dated hours ------------------------------------------------------------------------------

data class TimesheetState(
    val month: String,
    val sheet: Loaded<Timesheet> = Loaded(),
    /** Why the sheet is not shown: the server's refusal code (`not_allowed`, `dated_hours_off`, `planning_off`, `feature_off`). */
    val refusal: String? = null,
    val exporting: Boolean = false,
    /** A partial month asks before exporting: the format waiting for "Export as it is", and the coverage line. */
    val confirm: Pair<String, String>? = null,
)

/** A project's dated hours, read only; export as a file to preview and share. */
class TimesheetModel(
    private val deps: ProjectsDeps,
    private val projectId: String,
    month: String,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (ProjectNotice) -> Unit,
) {
    private val _state = MutableStateFlow(TimesheetState(month))
    val state: StateFlow<TimesheetState> = _state.asStateFlow()
    private var seq = 0

    fun load() {
        val mine = ++seq
        val month = _state.value.month
        _state.update { it.copy(sheet = it.sheet.copy(loading = true, problem = null), refusal = null) }
        scope.launch {
            try {
                val sheet = deps.client.timesheet(projectId, month)
                if (mine == seq) _state.update { it.copy(sheet = Loaded(sheet, loading = false)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (mine != seq) return@launch
                val code = (e as? ApiError.Http)?.code?.takeIf { it in REFUSALS }
                _state.update { it.copy(sheet = Loaded(null, loading = false, problem = if (code == null) LoadProblem.FAILED else null), refusal = code) }
            }
        }
    }

    fun shift(delta: Int) {
        _state.update { it.copy(month = sh.liaison.core.projects.ProjectCalendar.shiftMonth(it.month, delta)) }
        load()
    }

    /** Export [format]: a partial month asks first; the file then opens to preview or share. */
    fun export(format: String, acceptPartial: Boolean, onFile: (TimesheetExport.File) -> Unit) {
        if (offline()) return notify(ProjectNotice.Offline)
        if (_state.value.exporting) return
        _state.update { it.copy(exporting = true, confirm = null) }
        scope.launch {
            try {
                when (val answer = deps.client.exportTimesheet(projectId, _state.value.month, format, acceptPartial)) {
                    is TimesheetExport.NeedsConfirm -> _state.update { it.copy(confirm = format to answer.coverageLine) }
                    is TimesheetExport.File -> onFile(answer)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notify(ProjectNotice.ExportFailed)
            } finally {
                _state.update { it.copy(exporting = false) }
            }
        }
    }

    fun dismissConfirm() = _state.update { it.copy(confirm = null) }

    companion object {
        val REFUSALS = setOf("not_allowed", "dated_hours_off", "planning_off", "feature_off")
    }
}

// ---- planned vs done -------------------------------------------------------------------------

/** A planned vs done card, read from the server (no card here when it is gone, Retry when it did not answer). */
class ReconcileModel(private val deps: ProjectsDeps, private val reconciliationId: String, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(Loaded<ReconcileCard>())
    val state: StateFlow<Loaded<ReconcileCard>> = _state.asStateFlow()

    /** No project of the workspace uses time and budgets (409 `feature_off`): not a failure, no Retry. */
    private val _off = MutableStateFlow(false)
    val off: StateFlow<Boolean> = _off.asStateFlow()

    fun load() {
        _state.update { it.copy(loading = true, problem = null) }
        scope.launch {
            val answer = runCatching { deps.client.reconcile(reconciliationId) }
            val error = answer.exceptionOrNull()
            _off.value = error.isTimeBudgetsOff()
            _state.value = Loaded(answer.getOrNull(), loading = false, problem = error?.problem())
        }
    }
}
