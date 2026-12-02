// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlinx.serialization.json.JsonElement
import sh.liaison.core.contract.UndoDashboardTableChangeData

/**
 * A table grid's pages (the web's EditableTableBlock): a stack of cursors (page 1 has none),
 * the rows of the page shown, the next page's cursor, and the search. Previous pops a cursor,
 * Next pushes the one the server gave; a search or a sort starts again at page 1. A written
 * row replaces its old self in place (its computed cells kept, as a write answers none), an
 * added one joins the page, a deleted one leaves it; nothing is ever silently cut (a page is
 * what the server sent, the count is the table's).
 */
data class TablePages(
    val cursors: List<String?> = listOf(null),
    val rows: List<TableRow> = emptyList(),
    val nextCursor: String? = null,
    val query: String = "",
    val sort: String? = null,
    val descending: Boolean = false,
) {
    /** "Page {page}", 1-based. */
    val page: Int get() = cursors.size
    val cursor: String? get() = cursors.last()
    val hasNext: Boolean get() = nextCursor != null
    val hasPrevious: Boolean get() = cursors.size > 1

    /** The page at the current cursor read back. */
    fun loaded(rows: List<TableRow>, nextCursor: String?): TablePages = copy(rows = rows, nextCursor = nextCursor)

    fun next(): TablePages = nextCursor?.let { copy(cursors = cursors + it, rows = emptyList(), nextCursor = null) } ?: this

    fun previous(): TablePages = if (hasPrevious) copy(cursors = cursors.dropLast(1), rows = emptyList(), nextCursor = null) else this

    /** A new search: back to page 1 (100 characters at most, the server's limit). */
    fun search(q: String): TablePages = TablePages(query = q.take(100), sort = sort, descending = descending)

    /** Sort by [key]; again on the same key flips the order. Back to page 1. */
    fun sortBy(key: String): TablePages = TablePages(query = query, sort = key, descending = if (sort == key) !descending else false)

    /** A row as a write (or an undo) answered it. */
    fun written(answer: UndoDashboardTableChangeData, columns: List<TableColumn>): TablePages {
        if (answer.deleted == true) return copy(rows = rows.filterNot { it.id == answer.id })
        val cells = answer.cells ?: return this
        val before = rows.firstOrNull { it.id == answer.id }
        val kept: Map<String, JsonElement> = if (before == null) cells else cells + columns.filter { TableCells.isComputed(it) }.mapNotNull { c -> before.cells[c.key]?.let { c.key to it } }
        val row = TableRow(
            cells = kept,
            id = answer.id,
            recordVersion = answer.recordVersion,
            terminal = answer.terminal,
            updatedAt = answer.updatedAt ?: before?.updatedAt ?: "",
            updatedBy = answer.updatedBy ?: before?.updatedBy ?: return this,
            version = answer.version ?: before?.version ?: return this,
        )
        return if (before == null) copy(rows = rows + row) else copy(rows = rows.map { if (it.id == row.id) row else it })
    }

    companion object {
        /** Rows per page: well inside the 500-row budget of a phone grid (S21). */
        const val PAGE_SIZE: Int = 100
    }
}
