// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import sh.liaison.core.contract.CreateProjectDataFieldsItem
import sh.liaison.core.contract.ListDashboardTablesDataTablesItemColumnsItemType
import sh.liaison.core.contract.UpdateTaskRequest
import sh.liaison.core.dashboards.TableCells
import sh.liaison.core.dashboards.TableColumn

/**
 * A task's field values as the task page edits them (web TaskFieldsSection): each field read and
 * edited as a dashboard table cell is (the same editors and checks, [TableCells.parse]), and a
 * save sends only the changed field, `PATCH /api/projects/:id/tasks/:taskId {fields: {key: value}}`
 * (null empties it). The phone edits the plain types; a person or a link field, and the computed
 * ones, read only here.
 */
object TaskFields {
    private val EDITABLE = setOf("text", "number", "amount", "date", "choice", "choices", "checkbox")

    /** Whether the phone edits a field of this wire type. */
    fun editable(type: String): Boolean = type in EDITABLE

    /** A project field as the cell editors read a table column. */
    fun column(key: String, label: String, type: String, required: Boolean, choices: List<String>, currency: String?): TableColumn =
        TableColumn(
            key = key,
            label = label,
            type = ListDashboardTablesDataTablesItemColumnsItemType.entries.firstOrNull { it.wire == type }
                ?: ListDashboardTablesDataTablesItemColumnsItemType.UNKNOWN,
            required = required.takeIf { it },
            choices = choices.takeIf { it.isNotEmpty() },
            currency = currency,
        )

    fun column(f: CreateProjectDataFieldsItem): TableColumn =
        column(f.key, f.label, f.type.wire, f.required == true, f.choices.orEmpty(), f.currency)

    /**
     * The task PATCH for one field set to [value] (JsonNull empties it), or null when it holds
     * that value already (nothing is sent, as on the web).
     */
    fun change(key: String, before: JsonElement?, value: JsonElement): UpdateTaskRequest? {
        if (TableCells.unchanged(before, value)) return null
        return UpdateTaskRequest(fields = mapOf(key to (if (TableCells.isEmpty(value)) JsonNull else value)))
    }
}
