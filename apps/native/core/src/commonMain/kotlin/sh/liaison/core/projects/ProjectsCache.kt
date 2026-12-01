// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.server.SessionScope

/** The projects home as last read: the active projects (and how many are archived). */
@Serializable
data class ProjectsHomeSnapshot(val projects: List<ProjectRow>, val archived: List<ProjectRow> = emptyList())

/** A project's board as last read, unfiltered: the project and its live tasks. */
@Serializable
data class BoardSnapshot(val project: Project, val tasks: List<ProjectTask>)

/** A task as last read: its detail, its project and its checklist. */
@Serializable
data class TaskSnapshot(val task: TaskDetail, val project: Project, val checklist: TaskChecklist? = null)

/** A cached screen and whether it is stale (offline, or older than the cache's max age). */
data class CachedScreen<T>(val value: T, val stale: Boolean)

/**
 * The projects screens' offline copies (S17): one snapshot per screen in the core cache,
 * per server, org and person, wiped with every other row on sign-out or a server switch.
 * A filtered board or a search is never kept (its terms stay off the disk).
 */
class ProjectsCache(private val cache: LiaisonCache, private val scope: SessionScope) {
    fun home(): CachedScreen<ProjectsHomeSnapshot>? = read(HOME, ProjectsHomeSnapshot.serializer())

    fun putHome(value: ProjectsHomeSnapshot) = write(HOME, value, ProjectsHomeSnapshot.serializer())

    fun board(projectId: String): CachedScreen<BoardSnapshot>? = read(boardKey(projectId), BoardSnapshot.serializer())

    fun putBoard(value: BoardSnapshot) = write(boardKey(value.project.id), value, BoardSnapshot.serializer())

    fun task(taskId: String): CachedScreen<TaskSnapshot>? = read(taskKey(taskId), TaskSnapshot.serializer())

    fun putTask(value: TaskSnapshot) = write(taskKey(value.task.id), value, TaskSnapshot.serializer())

    /** The task is gone or no longer readable: its copy goes. */
    fun forgetTask(taskId: String) = cache.removeSnapshot(scope, taskKey(taskId))

    /** The project is gone or no longer readable: its board goes. */
    fun forgetBoard(projectId: String) = cache.removeSnapshot(scope, boardKey(projectId))

    private fun <T> read(key: String, serializer: KSerializer<T>): CachedScreen<T>? {
        val row = cache.snapshot(scope, key) ?: return null
        val value = runCatching { ProjectsJson.decodeFromString(serializer, row.value) }.getOrNull() ?: return null
        return CachedScreen(value, row.stale)
    }

    private fun <T> write(key: String, value: T, serializer: KSerializer<T>) {
        cache.putSnapshot(scope, key, ProjectsJson.encodeToString(serializer, value))
    }

    private companion object {
        const val HOME = "projects:home"

        fun boardKey(projectId: String) = "projects:board:$projectId"

        fun taskKey(taskId: String) = "projects:task:$taskId"
    }
}
