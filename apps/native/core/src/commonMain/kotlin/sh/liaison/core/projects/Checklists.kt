// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import sh.liaison.core.contract.ListAdminUsersDataItemRolesItem
import sh.liaison.core.contract.GetTaskChecklistDataItemsItemValidationsValue
import sh.liaison.core.contract.GetTaskChecklistDataItemsItemValidationsValueState
import sh.liaison.core.contract.GetTaskChecklistDataItemsItemValidationsValueVia

/** One checklist item's state at one validation level (web `ValidationState`). */
enum class ChecklistState(val wire: String) {
    NOT_DONE("not_done"),
    SUCCESS("success"),
    FAIL("fail"),
    NA("na"),
    ;

    companion object {
        fun of(s: GetTaskChecklistDataItemsItemValidationsValueState?): ChecklistState = when (s) {
            GetTaskChecklistDataItemsItemValidationsValueState.SUCCESS -> SUCCESS
            GetTaskChecklistDataItemsItemValidationsValueState.FAIL -> FAIL
            GetTaskChecklistDataItemsItemValidationsValueState.NA -> NA
            else -> NOT_DONE
        }
    }
}

/** Who set a state and when: "Set by {name}, {when}" or "Set by an agent for {name}, {when}". */
data class ChecklistAttribution(val userId: String, val byAgent: Boolean, val at: String, val source: String?)

/** One cell of the checklist: an item's state at a level, with who set it. */
data class ChecklistCell(val level: ListAdminUsersDataItemRolesItem, val state: ChecklistState, val attribution: ChecklistAttribution?)

/**
 * A task's checklist as the web's Checklist draws it: plain checkboxes without validation
 * levels, a state per level with them; the counters "{n}/{m} complete" and "{count} failing".
 */
object Checklists {
    /** Whether the project's checklist is plain checkboxes (no validation level). */
    fun isPlain(checklist: TaskChecklist): Boolean = checklist.levels.isEmpty()

    /** The items in the order the server keeps them. */
    fun items(checklist: TaskChecklist): List<ChecklistItem> = checklist.items.sortedWith(compareBy({ it.position }, { it.id }))

    /** The item's state at each level, in level order. */
    fun cells(checklist: TaskChecklist, item: ChecklistItem): List<ChecklistCell> =
        checklist.levels.map { level ->
            val v: GetTaskChecklistDataItemsItemValidationsValue? = item.validations[level.id]
            ChecklistCell(
                level = level,
                state = ChecklistState.of(v?.state),
                attribution = v?.let { ChecklistAttribution(it.by, it.via == GetTaskChecklistDataItemsItemValidationsValueVia.AGENT, it.at, it.source) },
            )
        }

    /** Complete items out of all ("{n}/{m} complete"). */
    fun complete(checklist: TaskChecklist): Pair<Long, Long> = checklist.status.complete to checklist.status.total

    /** Items failing at some level ("{count} failing"; 0: not shown). */
    fun failing(checklist: TaskChecklist): Long = checklist.status.failing

    /**
     * The validations body (`POST .../checklist/validations`): one entry. A Fail carries its
     * note (required: it is posted to the task discussion); plain mode sends `checked`.
     */
    fun validationBody(itemId: String, levelId: String?, state: ChecklistState, note: String? = null): JsonElement =
        buildJsonObject {
            put(
                "validations",
                buildJsonArray {
                    add(
                        buildJsonObject {
                            put("itemId", itemId)
                            if (levelId == null) {
                                put("checked", state == ChecklistState.SUCCESS)
                            } else {
                                put("level", levelId)
                                put("state", state.wire)
                            }
                            note?.trim()?.takeIf { it.isNotEmpty() }?.let { put("note", it) }
                        },
                    )
                },
            )
        }

    /** Whether a state change needs a note first (Fail does, as on the web). */
    fun needsNote(state: ChecklistState): Boolean = state == ChecklistState.FAIL

    /** [checklist] with the server's echoed items in place (the counters are refetched with it). */
    fun withItems(checklist: TaskChecklist, echoed: List<ChecklistItem>): TaskChecklist {
        if (echoed.isEmpty()) return checklist
        val byId = echoed.associateBy { it.id }
        val kept = checklist.items.map { byId[it.id] ?: it }
        val added = echoed.filter { e -> checklist.items.none { it.id == e.id } }
        return checklist.copy(items = kept + added)
    }
}
