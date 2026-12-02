// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.ListDashboardTableRowsDataRowsItem
import sh.liaison.core.contract.ListDashboardTablesDataTablesItem
import sh.liaison.core.contract.ListDashboardTablesDataTablesItemColumnsItem
import sh.liaison.core.contract.ListDashboardTablesDataTablesItemColumnsItemType
import sh.liaison.core.contract.ListDashboardTablesDataTablesItemMyRole

typealias TableInfo = ListDashboardTablesDataTablesItem
typealias TableColumn = ListDashboardTablesDataTablesItemColumnsItem
typealias TableRow = ListDashboardTableRowsDataRowsItem
private typealias ColType = ListDashboardTablesDataTablesItemColumnsItemType

/** A cell as it reads in the grid and in history lines (the web's `cellText`), drawn by each platform. */
sealed interface CellDisplay {
    data object Empty : CellDisplay

    data class Value(val text: ValueText) : CellDisplay

    /** A checkbox: Yes / No. */
    data class Check(val checked: Boolean) : CellDisplay

    /** Multiple choices, joined by ", ". */
    data class Choices(val values: List<String>) : CellDisplay

    /** A person: the member's name from the directory, else "Former member". */
    data class Person(val userId: String) : CellDisplay

    /** A link: its label, or "Linked record" when the reader may not resolve it. */
    data class Link(val label: String?, val missing: Boolean) : CellDisplay

    /** A months cell: "Nov 2026: 40, Dec 2026: 12". */
    data class Months(val values: List<Pair<String, Double>>) : CellDisplay
}

/** Why a cell cannot be typed into, with the web's copy where it has one. */
enum class CellLock {
    /** The person may only view the table ("view only"). */
    VIEW_ONLY,

    /** Read live from an app ("Read live from {tool}, not editable"). */
    LOOKUP,

    /** A rollup of another table. */
    ROLLUP,

    /** A formula ("Computed: {expr}, not editable"). */
    FORMULA,

    /** A backed column whose source is unavailable now. */
    UNAVAILABLE,
}

/** A typed input checked against its column, or the reason it was refused. */
sealed interface ParsedCell {
    data class Ok(val value: JsonElement) : ParsedCell

    /** "{column} is required." */
    data object Required : ParsedCell

    /** "{column} needs a number." */
    data object NotANumber : ParsedCell
}

/** A refused table write, as the grid says it under the row. */
sealed interface TableRefusal {
    /** 409: someone changed the row (or the table) meanwhile: re-read, show theirs, "Changed by {name} just now". */
    data object Conflict : TableRefusal

    /** "{column}: {reason}". */
    data class InvalidCell(val column: String?, val message: String?) : TableRefusal

    data object Forbidden : TableRefusal

    data class Limit(val message: String?) : TableRefusal

    /** "This row is no longer in the table." / the table is gone. */
    data object NotFound : TableRefusal

    /** No answer or a server failure: the request may have run (the key is kept). */
    data object Failed : TableRefusal

    companion object {
        fun of(e: Throwable): TableRefusal {
            val http = e as? ApiError.Http ?: return Failed
            val code = http.code?.lowercase()
            return when {
                code == "invalid_cell" -> InvalidCell(http.details["column"], http.serverMessage.takeIf { it.isNotBlank() })
                code == "limit" -> Limit(http.serverMessage.takeIf { it.isNotBlank() })
                code == "forbidden" || http.status == 403 -> Forbidden
                code == "not_found" || http.status == 404 -> NotFound
                code == "version_conflict" || code == "conflict" || http.status == 409 -> Conflict
                http.status in 400..499 -> InvalidCell(http.details["column"], http.serverMessage.takeIf { it.isNotBlank() })
                else -> Failed
            }
        }
    }
}

/**
 * A table's cells as people read and type them (the web's `blocks/table-cells.ts`), and the
 * write rules: which cells a person may change, what an input becomes for its column, and
 * the row write sent (an update names the row's `version`, so a change made meanwhile is
 * refused instead of overwritten).
 */
object TableCells {
    val MONTH = Regex("^(\\d{4})-(\\d{2})$")

    fun isComputed(c: TableColumn): Boolean = c.type == ColType.LOOKUP || c.type == ColType.ROLLUP || c.type == ColType.FORMULA

    /** A months-shaped column (one grid column a month). */
    fun isMonthly(c: TableColumn): Boolean = c.type == ColType.MONTHS || (c.type == ColType.ROLLUP && c.rollup?.byMonth != null) || (c.type == ColType.FORMULA && c.months != null)

    /** Whether the person may change rows (editor or owner). */
    fun canEdit(t: TableInfo): Boolean = t.myRole == ListDashboardTablesDataTablesItemMyRole.EDITOR || t.myRole == ListDashboardTablesDataTablesItemMyRole.OWNER

    /** Why [c] cannot be typed into for this person, or null when it can. */
    fun lock(t: TableInfo, c: TableColumn): CellLock? = when {
        c.type == ColType.LOOKUP -> CellLock.LOOKUP
        c.type == ColType.ROLLUP -> CellLock.ROLLUP
        c.type == ColType.FORMULA -> CellLock.FORMULA
        !canEdit(t) -> CellLock.VIEW_ONLY
        t.backing?.unavailable != null && c.key in t.backing?.readThrough.orEmpty() -> CellLock.UNAVAILABLE
        else -> null
    }

    /** The add form's columns: typed ones only, required first, each group in table order. */
    fun addFormColumns(columns: List<TableColumn>): List<TableColumn> {
        val typed = columns.filterNot(::isComputed)
        return typed.filter { it.required == true } + typed.filterNot { it.required == true }
    }

    /** The columns a block shows: the map's keys in their order, else every column. */
    fun shown(columns: List<TableColumn>, keys: List<String>?): List<TableColumn> {
        if (keys.isNullOrEmpty()) return columns
        val byKey = columns.associateBy { it.key }
        return keys.mapNotNull { byKey[it] }
    }

    fun isEmpty(v: JsonElement?): Boolean = v == null || v is JsonNull || (v is JsonPrimitive && v.isString && v.content.isEmpty()) || (v is JsonArray && v.isEmpty())

    /** One cell as it reads. */
    fun display(c: TableColumn, v: JsonElement?): CellDisplay {
        if (c.type == ColType.CHECKBOX) return CellDisplay.Check((v as? JsonPrimitive)?.booleanOrNull == true)
        if (isEmpty(v)) return CellDisplay.Empty
        val p = v as? JsonPrimitive
        months(v)?.let { if (isMonthly(c) || c.type == ColType.FORMULA || c.type == ColType.ROLLUP) return CellDisplay.Months(it) }
        return when (c.type) {
            ColType.NUMBER, ColType.LOOKUP, ColType.ROLLUP, ColType.FORMULA ->
                p?.takeIf { !it.isString }?.doubleOrNull?.let { CellDisplay.Value(ValueText.Number(it)) } ?: CellDisplay.Value(ValueText.Text(textOf(v)))
            ColType.AMOUNT -> p?.takeIf { !it.isString }?.doubleOrNull?.let { n ->
                CellDisplay.Value(if (c.currency.isNullOrBlank()) ValueText.Number(n) else ValueText.Money(n, c.currency!!))
            } ?: CellDisplay.Value(ValueText.Text(textOf(v)))
            ColType.DATE -> CellDisplay.Value(p?.contentOrNull?.let { s -> CivilDate.parse(s.take(10))?.let { ValueText.Day(it) } } ?: ValueText.Text(textOf(v)))
            ColType.CHOICES -> CellDisplay.Choices((v as? JsonArray)?.map { textOf(it) } ?: listOf(textOf(v)))
            ColType.PERSON -> p?.takeIf { it.isString }?.let { CellDisplay.Person(it.content) } ?: CellDisplay.Value(ValueText.Text(textOf(v)))
            ColType.LINK -> (v as? JsonObject)?.let { o ->
                val label = (o["label"] as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
                CellDisplay.Link(label, (o["missing"] as? JsonPrimitive)?.booleanOrNull == true)
            } ?: CellDisplay.Value(ValueText.Text(textOf(v)))
            else -> CellDisplay.Value(ValueText.Text(textOf(v)))
        }
    }

    private fun textOf(v: JsonElement?): String = when (v) {
        null, JsonNull -> ""
        is JsonPrimitive -> v.content
        else -> v.toString()
    }

    /** A months cell as (month, value) in month order, or null. */
    fun months(v: JsonElement?): List<Pair<String, Double>>? {
        val o = v as? JsonObject ?: return null
        if (o.isEmpty()) return null
        val out = o.entries.map { (k, x) -> k to ((x as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull ?: return null) }
        return out.sortedBy { it.first }
    }

    /**
     * What an editor's raw input becomes for [c] (the web's `parseCellInput`): a number for
     * number and amount (a decimal comma accepted), a YYYY-MM-DD day for a date, a list for
     * multiple choices, true/false for a checkbox; an empty input is null, refused when required.
     */
    fun parse(c: TableColumn, raw: CellInput): ParsedCell {
        val required = c.required == true
        return when (raw) {
            is CellInput.Check -> ParsedCell.Ok(JsonPrimitive(raw.checked))
            is CellInput.Many -> {
                val list = raw.values.filter { it.isNotEmpty() }
                if (required && list.isEmpty()) ParsedCell.Required else ParsedCell.Ok(JsonArray(list.map { JsonPrimitive(it) }))
            }
            is CellInput.LinkTo -> ParsedCell.Ok(
                buildJsonObject {
                    put("app", raw.app)
                    put("entityType", raw.entityType)
                    put("id", raw.id)
                    put("label", raw.label)
                },
            )
            is CellInput.Text -> {
                val text = raw.text.trim()
                if (text.isEmpty()) return if (required) ParsedCell.Required else ParsedCell.Ok(JsonNull)
                when (c.type) {
                    ColType.NUMBER, ColType.AMOUNT -> {
                        val n = text.filterNot { it.isWhitespace() }.replaceFirst(',', '.').toDoubleOrNull()?.takeIf { it.isFinite() }
                        if (n == null) ParsedCell.NotANumber else ParsedCell.Ok(JsonPrimitive(n))
                    }
                    ColType.DATE -> CivilDate.parse(text.take(10))?.let { ParsedCell.Ok(JsonPrimitive(it.toString())) } ?: ParsedCell.Ok(JsonPrimitive(text))
                    else -> ParsedCell.Ok(JsonPrimitive(text))
                }
            }
            CellInput.Clear -> if (required) ParsedCell.Required else ParsedCell.Ok(JsonNull)
        }
    }

    /** Whether [next] is the cell's value already (nothing to send). */
    fun unchanged(before: JsonElement?, next: JsonElement): Boolean {
        if (isEmpty(before) && isEmpty(next)) return true
        val b = before ?: JsonNull
        if (b is JsonPrimitive && next is JsonPrimitive && !b.isString && !next.isString) {
            val x = b.doubleOrNull
            val y = next.doubleOrNull
            if (x != null && y != null) return x == y
        }
        return b == next
    }

    /** One month of a months cell set to [value] (null clears it), the other months kept. */
    fun withMonth(before: JsonElement?, month: String, value: Double?): JsonElement {
        val kept = (before as? JsonObject).orEmpty().filterKeys { it != month }
        return JsonObject(if (value == null) kept else kept + (month to JsonPrimitive(value)))
    }

    /** A row's name in a history title: its first text-like cell. */
    fun rowLabel(columns: List<TableColumn>, cells: Map<String, JsonElement>): String {
        for (c in columns) {
            if (c.type == ColType.CHECKBOX) continue
            when (val d = display(c, cells[c.key])) {
                is CellDisplay.Value -> (d.text as? ValueText.Text)?.text?.takeIf { it.isNotBlank() }?.let { return it }
                is CellDisplay.Choices -> return d.values.joinToString(", ")
                is CellDisplay.Link -> d.label?.let { return it }
                else -> {}
            }
        }
        return ""
    }

    /** Whether a row went [days] or more without a change ("To confirm"). */
    fun isStale(updatedAtMillis: Long?, nowMillis: Long, days: Int?): Boolean {
        if (days == null || days <= 0 || updatedAtMillis == null) return false
        return nowMillis - updatedAtMillis >= days * 86_400_000L
    }
}

/** What an editor hands back for a cell. */
sealed interface CellInput {
    data class Text(val text: String) : CellInput

    data class Check(val checked: Boolean) : CellInput

    data class Many(val values: List<String>) : CellInput

    data class LinkTo(val app: String, val entityType: String, val id: String, val label: String) : CellInput

    data object Clear : CellInput
}
