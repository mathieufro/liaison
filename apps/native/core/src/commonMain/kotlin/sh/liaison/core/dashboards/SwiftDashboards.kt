// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetDashboardBlockDataData
import sh.liaison.core.contract.GetDashboardVersionData
import sh.liaison.core.contract.ListDashboardTableChangesDataChangesItem

/**
 * The dashboards core in shapes Swift reads without the JSON types or generics crossing:
 * a cell by key, a typed input from plain values, a link's range parts, a snapshot's block
 * views. Android reads the Kotlin types directly and does not need it.
 */
object SwiftDashboards {
    // A JSON array or object crosses to Swift as an NSArray or NSDictionary, which a Swift
    // collection of JSON values cannot hold: the Swift screens read cells, change values and
    // block rows one at a time through here, and never hold a map of them.

    /** [row]'s cell under [key], or null. */
    fun cellOf(row: TableRow, key: String): JsonElement? = row.cells[key]

    /** The row's label (its first readable typed cell), for its menu and history titles. */
    fun rowLabel(columns: List<TableColumn>, row: TableRow): String = TableCells.rowLabel(columns, row.cells)

    /** Whether any cell of [row] reads [query] (case-insensitive), for a stand-in search. */
    fun rowMatches(row: TableRow, query: String): Boolean = row.cells.values.any { it.toString().lowercase().contains(query.lowercase()) }

    /** [row] with [key] set to [value] (null: the cell removed), at [version]. */
    fun rowWith(row: TableRow, key: String, value: JsonElement?, version: Long, at: String): TableRow =
        row.copy(cells = if (value == null) row.cells - key else row.cells + (key to value), version = version, updatedAt = at)

    /** [row] with every cell of [cells] (the keys of a JSON object text) set. */
    fun rowWithAll(row: TableRow, cellsJson: String, version: Long): TableRow =
        row.copy(cells = row.cells + ((ContractJson.parseToJsonElement(cellsJson) as? JsonObject).orEmpty()), version = version)

    /** A row's cells as a JSON object text (a stand-in's history keeps it). */
    fun cellsJson(row: TableRow): String = JsonObject(row.cells).toString()

    /** A JSON value as text, and back. */
    fun jsonText(value: JsonElement?): String = (value ?: JsonNull).toString()

    fun parseJson(text: String): JsonElement = ContractJson.parseToJsonElement(text)

    /** The keys a change touched, before or after, sorted. */
    fun changeKeys(change: ListDashboardTableChangesDataChangesItem): List<String> =
        ((change.after?.keys ?: emptySet()) + (change.before?.keys ?: emptySet())).distinct().sorted()

    fun changeBefore(change: ListDashboardTableChangesDataChangesItem, key: String): JsonElement? = change.before?.get(key)

    fun changeAfter(change: ListDashboardTableChangesDataChangesItem, key: String): JsonElement? = change.after?.get(key)

    /** A block table's or a drill page's row count, and one value of a row. */
    fun rowCount(table: BlockContent.Table): Int = table.rows.size

    fun tableValue(table: BlockContent.Table, index: Int, field: String, format: ValueFormat?, currency: String?): ValueText =
        DashboardFormat.value(table.rows.getOrNull(index)?.get(field) ?: JsonNull, format, currency)

    fun drillRowCount(page: DrillPage): Int = page.rows.size

    fun drillValue(page: DrillPage, index: Int, field: String, format: ValueFormat?): ValueText =
        DashboardFormat.value(page.rows.getOrNull(index)?.get(field) ?: JsonNull, format, null)

    /** A block's table answer as a drill page (the stand-in's rows behind a block). */
    fun drillOf(data: GetDashboardBlockDataData, offset: Long): DrillPage {
        val rows = data.rows.orEmpty()
        return DrillPage(
            columns = data.columns.orEmpty().map { TableColumnView(it.field, it.label, ValueFormat.of(it.format?.wire)) },
            rows = rows,
            links = data.links?.map(DashboardBlocks::linkOf).orEmpty(),
            total = rows.size.toLong(),
            offset = offset,
            nextOffset = null,
            truncated = false,
            failure = null,
        )
    }

    /** The block titles of a saved version (read-only history, D26). */
    fun versionBlockTitles(version: GetDashboardVersionData): List<String> =
        (version.spec["blocks"] as? JsonArray)?.mapNotNull { ((it as? JsonObject)?.get("title") as? JsonPrimitive)?.content }.orEmpty()

    /** A cell of [row] under [column], as it reads. */
    fun cell(column: TableColumn, row: TableRow): CellDisplay = TableCells.display(column, row.cells[column.key])

    /** A drill or table block row's value under [field], as it reads in [format]. */
    fun value(row: Map<String, JsonElement>, field: String, format: ValueFormat?, currency: String?): ValueText =
        DashboardFormat.value(row[field] ?: JsonNull, format, currency)

    /** A text input for [column] (number, amount, date, text, choice, person), checked. */
    fun parseText(column: TableColumn, text: String): ParsedCell = TableCells.parse(column, CellInput.Text(text))

    fun parseCheck(column: TableColumn, checked: Boolean): ParsedCell = TableCells.parse(column, CellInput.Check(checked))

    fun parseChoices(column: TableColumn, values: List<String>): ParsedCell = TableCells.parse(column, CellInput.Many(values))

    fun parseLink(column: TableColumn, app: String, entityType: String, id: String, label: String): ParsedCell =
        TableCells.parse(column, CellInput.LinkTo(app, entityType, id, label))

    /** Whether [parsed]'s value is [row]'s cell already (nothing to send). */
    fun unchanged(row: TableRow, column: TableColumn, parsed: ParsedCell.Ok): Boolean = TableCells.unchanged(row.cells[column.key], parsed.value)

    /** The range parts of a dashboard destination's query (null query: none). */
    fun linkChoice(rangeQuery: String?): LinkChoice = rangeQuery?.let { DashboardTime.linkChoice(it) } ?: LinkChoice()

    /** A snapshot's block views, in the dashboard's order (blocks with no cached data left out). */
    fun cachedViews(snapshot: DashboardSnapshot): List<BlockView> =
        snapshot.dashboard.blocks.mapNotNull { b -> snapshot.blocks[b.id]?.let { DashboardBlocks.view(b, it) } }

    /** A snapshot with [blockId]'s data replaced. */
    fun withBlock(snapshot: DashboardSnapshot, blockId: String, data: GetDashboardBlockDataData): DashboardSnapshot =
        snapshot.copy(blocks = snapshot.blocks + (blockId to data))

    /** The block failure's string key, for the Swift catalog. */
    fun failureKey(f: BlockFailure): String = f.textKey
}
