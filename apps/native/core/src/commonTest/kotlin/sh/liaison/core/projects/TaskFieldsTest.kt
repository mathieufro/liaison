// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import sh.liaison.core.contract.ListDashboardTablesDataTablesItemColumnsItemType
import sh.liaison.core.dashboards.CellInput
import sh.liaison.core.dashboards.ParsedCell
import sh.liaison.core.dashboards.TableCells

class TaskFieldsTest {
    private fun j(s: String) = Json.parseToJsonElement(s)

    @Test
    fun aFieldReadsAsATableColumnAndOnlyPlainTypesAreEditedOnThePhone() {
        val c = TaskFields.column("kind", "Kind", "choice", true, listOf("A", "B"), null)
        assertEquals(ListDashboardTablesDataTablesItemColumnsItemType.CHOICE, c.type)
        assertEquals(listOf("A", "B"), c.choices)
        assertEquals(true, c.required)
        assertEquals(ListDashboardTablesDataTablesItemColumnsItemType.UNKNOWN, TaskFields.column("x", "X", "nope", false, emptyList(), null).type)
        listOf("text", "number", "amount", "date", "choice", "choices", "checkbox").forEach { assertTrue(TaskFields.editable(it), it) }
        listOf("person", "link", "lookup", "rollup", "formula", "months").forEach { assertFalse(TaskFields.editable(it), it) }
    }

    @Test
    fun aSaveSendsOnlyTheChangedFieldAndNothingWhenItIsTheSame() {
        // As the web: `{ fields: { kind: "B" } }`, a cleared field is null, an unchanged one is not sent.
        assertEquals(mapOf("kind" to j("\"B\"")), TaskFields.change("kind", j("\"A\""), j("\"B\""))?.fields)
        assertNull(TaskFields.change("kind", j("\"A\""), j("\"A\"")))
        assertEquals(mapOf("serial" to JsonNull), TaskFields.change("serial", j("\"S-1\""), JsonNull)?.fields)
        assertNull(TaskFields.change("serial", null, JsonNull))
        // The number check is the table's: "12,5" is 12.5, "abc" is refused with its reason.
        val n = TaskFields.column("hours", "Hours", "number", false, emptyList(), null)
        val ok = TableCells.parse(n, CellInput.Text("12,5"))
        assertIs<ParsedCell.Ok>(ok)
        assertEquals(mapOf("hours" to j("12.5")), TaskFields.change("hours", null, ok.value)?.fields)
        assertIs<ParsedCell.NotANumber>(TableCells.parse(n, CellInput.Text("abc")))
    }
}
