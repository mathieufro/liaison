// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/**
 * The projects core in shapes Swift reads without the JSON types or generics crossing: a
 * task's field values as text, its release, a [TaskEdit] from plain values and clear flags. Android reads
 * the Kotlin types directly and does not need it.
 */
object SwiftProjects {
    /**
     * A task field's value as text (null or "": not set). Strings as they are, numbers as the
     * server sent them, a checkbox "true" / "false", a multi-select its values joined by ", ";
     * an object (a link, a lookup) its `label`, `name` or `title` when it has one.
     */
    fun fieldText(value: JsonElement?): String? = when (value) {
        null, JsonNull -> null
        is JsonPrimitive -> value.booleanOrNull?.toString() ?: value.contentOrNull
        is JsonArray -> value.mapNotNull { fieldText(it)?.takeIf { s -> s.isNotEmpty() } }.joinToString(", ").takeIf { it.isNotEmpty() }
        is JsonObject -> listOf("label", "name", "title").firstNotNullOfOrNull { (value[it] as? JsonPrimitive)?.contentOrNull }
    }

    /** Every field value of [task] as JSON text, by field key (the editors start from it). */
    fun fieldJson(task: TaskDetail): Map<String, String> = task.fields.mapValues { (_, v) -> v.toString() }

    /**
     * The task PATCH for field [key] going from [beforeJson] to [valueJson] (JSON texts), or null
     * when nothing changes ([TaskFields.change]).
     */
    fun fieldChange(key: String, beforeJson: String?, valueJson: String): sh.liaison.core.contract.UpdateTaskRequest? =
        TaskFields.change(key, beforeJson?.let { ProjectsJson.parseToJsonElement(it) }, ProjectsJson.parseToJsonElement(valueJson))

    /** Every field value of [task] as text, by field key (unset ones left out). */
    fun fieldTexts(task: TaskDetail): Map<String, String> =
        task.fields.mapNotNull { (k, v) -> fieldText(v)?.takeIf { it.isNotEmpty() }?.let { k to it } }.toMap()

    /**
     * A [TaskEdit] from plain values: a null value leaves the field alone, a `clear*` flag
     * clears it (Unassign, no due date, no release).
     */
    fun edit(
        title: String?,
        description: String?,
        statusId: String?,
        priority: String?,
        blocked: Boolean?,
        assigneeId: String?,
        clearAssignee: Boolean,
        dueDate: String?,
        clearDueDate: Boolean,
        release: String?,
        clearRelease: Boolean,
    ): TaskEdit = TaskEdit(
        title = title,
        description = description,
        statusId = statusId,
        priority = priority?.let { TaskPriority.of(it) },
        blocked = blocked,
        assigneeId = if (clearAssignee) Clearable(null) else assigneeId?.let { Clearable(it) },
        dueDate = if (clearDueDate) Clearable(null) else dueDate?.let { Clearable(it) },
        release = if (clearRelease) Clearable(null) else release?.let { Clearable(it) },
    )

    /**
     * A task's release. Swift cannot read the `release` property itself: the name collides with
     * NSObject's `release()`.
     */
    fun releaseOf(task: ProjectTask): String? = task.release

    /** The release of a task's detail (see [releaseOf]). */
    fun releaseOfDetail(task: TaskDetail): String? = task.release

    /** A board filter from a release and label group id to value id. */
    fun filter(release: String?, labels: Map<String, String>): TaskFilter = TaskFilter(release = release, labels = labels)
}
