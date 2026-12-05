// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.contract.ListDashboardTableChangesDataChangesItem
import sh.liaison.core.contract.ListDashboardTableChangesDataChangesItemOp
import sh.liaison.core.contract.ListDashboardTablesDataTablesItemColumnsItemType
import sh.liaison.core.contract.ListDashboardTablesDataTablesItemMyRole
import sh.liaison.core.contract.SearchDashboardTableLinksDataItemsItem
import sh.liaison.core.dashboards.CellDisplay
import sh.liaison.core.dashboards.CellInput
import sh.liaison.core.dashboards.CellLock
import sh.liaison.core.dashboards.ParsedCell
import sh.liaison.core.dashboards.TableCells
import sh.liaison.core.dashboards.TableColumn
import sh.liaison.core.dashboards.TableInfo
import sh.liaison.core.dashboards.TableRefusal
import sh.liaison.core.dashboards.TableRow
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader

private typealias ColType = ListDashboardTablesDataTablesItemColumnsItemType

enum class TableTab { GRID, SETTINGS, HISTORY }

class TableActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onSearch: (String) -> Unit,
    val onNext: () -> Unit,
    val onPrevious: () -> Unit,
    val onSort: (String) -> Unit,
    val onCell: (TableRow, String, JsonElement) -> Unit,
    val onAddRow: (Map<String, JsonElement>, () -> Unit) -> Unit,
    val onDeleteRow: (TableRow) -> Unit,
    val onHistory: (String?) -> Unit,
    val onUndo: (ListDashboardTableChangesDataChangesItem) -> Unit,
    val onRename: (String) -> Unit,
    val onApproval: (Boolean) -> Unit,
    val onShare: () -> Unit,
    val onDelete: () -> Unit,
    val onDismissNotice: () -> Unit,
    val personName: (String) -> String?,
    val people: () -> List<Pair<String, String>>,
    val linkTargets: suspend (TableColumn, String) -> List<SearchDashboardTableLinksDataItemsItem>,
)

/**
 * A dashboard table on a phone: Grid / Settings / History as a segmented control; the grid
 * with a frozen first column and the others scrolled sideways, one line per row, typed cells,
 * required and "To confirm" markers, search and paging with the row count. A tap on a cell
 * opens its editor sheet (editors only; computed, lookup and rollup cells say why instead).
 */
@Composable
fun TableScreen(state: TableState, offline: Boolean, actions: TableActions, now: Long = LocalDashClock.current()) {
    val t = state.table
    var tab by rememberSaveable { mutableStateOf(TableTab.GRID) }
    DashScaffold(t.value?.name ?: stringResource(R.string.kernel_dashboards_tables_table), DashTags.TABLE, offline, t.stale, actions.onBack) {
        val table = t.value
        when {
            t.problem == DashProblem.GONE -> ErrorState(stringResource(R.string.kernel_dashboards_tables_notFound), testTag = DashTags.TABLE_GONE)
            table == null && t.problem != null -> ErrorState(stringResource(R.string.kernel_dashboards_tables_loadFailed), onRetry = actions.onRetry, testTag = DashTags.TABLE_FAILED)
            table == null -> SkeletonRows("dashboards.table.loading", 6)
            else -> Column(Modifier.fillMaxSize()) {
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                    TableTab.entries.forEachIndexed { i, tb ->
                        SegmentedButton(
                            selected = tab == tb,
                            onClick = { tab = tb; if (tb == TableTab.HISTORY) actions.onHistory(null) },
                            shape = SegmentedButtonDefaults.itemShape(i, TableTab.entries.size),
                            modifier = Modifier.testTag(
                                when (tb) {
                                    TableTab.GRID -> DashTags.TABLE_TAB_GRID
                                    TableTab.SETTINGS -> DashTags.TABLE_TAB_SETTINGS
                                    TableTab.HISTORY -> DashTags.TABLE_TAB_HISTORY
                                },
                            ),
                        ) {
                            Text(
                                stringResource(
                                    when (tb) {
                                        TableTab.GRID -> R.string.kernel_dashboards_tables_tab_grid
                                        TableTab.SETTINGS -> R.string.kernel_dashboards_tables_tab_settings
                                        TableTab.HISTORY -> R.string.kernel_dashboards_tables_tab_history
                                    },
                                ),
                            )
                        }
                    }
                }
                when (tab) {
                    TableTab.GRID -> TableGrid(table, state, offline, actions, now)
                    TableTab.SETTINGS -> TableSettings(table, state, offline, actions)
                    TableTab.HISTORY -> ChangesList(table, state, null, offline, actions)
                }
            }
        }
    }
}

/** The grid itself (the table screen's Grid tab, and an editable table block on a dashboard). */
@Composable
fun TableGrid(table: TableInfo, state: TableState, offline: Boolean, actions: TableActions, now: Long, columns: List<String>? = null, staleAfterDays: Int? = null, embedded: Boolean = false) {
    var query by rememberSaveable(table.id) { mutableStateOf(state.pages.query) }
    var editing by remember { mutableStateOf<Pair<TableRow, TableColumn>?>(null) }
    var adding by remember { mutableStateOf(false) }
    var rowMenu by remember { mutableStateOf<TableRow?>(null) }
    var confirmDelete by remember { mutableStateOf<TableRow?>(null) }
    var historyOf by remember { mutableStateOf<TableRow?>(null) }
    var lockInfo by remember { mutableStateOf<Pair<TableColumn, CellLock>?>(null) }
    val shown = TableCells.shown(table.columns, columns)
    val canEdit = TableCells.canEdit(table)
    LaunchedEffect(query) {
        if (query == state.pages.query) return@LaunchedEffect
        delay(300)
        actions.onSearch(query)
    }
    val body: @Composable () -> Unit = {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                (if (table.rowCount == 1L) stringResource(R.string.kernel_dashboards_tables_rowCountOne) else stringResource(R.string.kernel_dashboards_tables_rowCount, table.rowCount.toString())) +
                    if (!canEdit) " · " + stringResource(R.string.kernel_dashboards_tables_readOnly) else "",
                modifier = Modifier.weight(1f).then(if (!canEdit) Modifier.testTag(DashTags.TABLE_VIEW_ONLY) else Modifier),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (canEdit && table.columns.isNotEmpty()) TextButton(onClick = { adding = true }, enabled = !offline && !state.saving, modifier = Modifier.testTag(DashTags.TABLE_ADD)) { Text(stringResource(R.string.kernel_dashboards_tables_add)) }
        }
        // A table made on the phone has no columns yet, and columns are added on desktop or web:
        // say so instead of an Add that opens an empty form (P8 walk).
        if (canEdit && table.columns.isEmpty()) EditOnWebRow()
        if (!canEdit && !embedded) Text(stringResource(R.string.kernel_dashboards_tables_forbidden), modifier = Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(query, { query = it.take(100) }, label = { Text(stringResource(R.string.kernel_dashboards_tables_search)) }, singleLine = true, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(DashTags.TABLE_SEARCH))
        state.notice?.let { n -> RowNoticeLine(n, table, actions.onDismissNotice) }
        val rows = state.pages.rows
        when {
            rows.isEmpty() && state.rowsFailed -> ErrorState(stringResource(R.string.kernel_dashboards_tables_loadFailed), onRetry = actions.onRetry, testTag = DashTags.TABLE_FAILED)
            rows.isEmpty() && state.rowsLoading -> SkeletonRows("dashboards.table.rowsLoading", 5)
            rows.isEmpty() -> EmptyState(stringResource(if (state.pages.query.isNotEmpty()) R.string.kernel_dashboards_tables_noResults else R.string.kernel_dashboards_tables_empty), testTag = DashTags.TABLE_EMPTY)
            else -> GridBody(table, shown, rows, now, staleAfterDays, actions, onCell = { row, col ->
                val lock = TableCells.lock(table, col)
                when {
                    lock != null && lock != CellLock.VIEW_ONLY -> lockInfo = col to lock
                    lock == CellLock.VIEW_ONLY -> {}
                    else -> editing = row to col
                }
            }, onRow = { rowMenu = it })
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = actions.onPrevious, enabled = state.pages.hasPrevious, modifier = Modifier.testTag(DashTags.TABLE_PREVIOUS)) { Text(stringResource(R.string.kernel_dashboards_tables_previous)) }
            Text(stringResource(R.string.kernel_dashboards_tables_page, state.pages.page.toString()), style = MaterialTheme.typography.bodySmall)
            TextButton(onClick = actions.onNext, enabled = state.pages.hasNext, modifier = Modifier.testTag(DashTags.TABLE_NEXT)) { Text(stringResource(R.string.kernel_dashboards_tables_next)) }
        }
    }
    if (embedded) Column { body() } else Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) { body() }

    editing?.let { (row, col) ->
        CellEditorSheet(col, row.cells[col.key], actions, onDismiss = { editing = null }) { value ->
            editing = null
            actions.onCell(row, col.key, value)
        }
    }
    if (adding) AddRowSheet(table, actions, onDismiss = { adding = false })
    rowMenu?.let { row ->
        LiaisonBottomSheet(onDismissRequest = { rowMenu = null }, modifier = Modifier.testTag("dashboards.row.menu")) {
            Column(Modifier.padding(bottom = 24.dp)) {
                Text(TableCells.rowLabel(table.columns, row.cells).ifEmpty { stringResource(R.string.kernel_dashboards_tables_rowActions) }, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(16.dp))
                ListRow(stringResource(R.string.kernel_dashboards_tables_openHistory), onClick = { rowMenu = null; historyOf = row; actions.onHistory(row.id) }, testTag = DashTags.ROW_HISTORY)
                if (canEdit && table.backing == null) ListRow(stringResource(R.string.kernel_dashboards_tables_deleteRow), onClick = { rowMenu = null; confirmDelete = row }, testTag = DashTags.ROW_DELETE)
            }
        }
    }
    confirmDelete?.let { row ->
        LiaisonAlertDialog(
            onDismissRequest = { confirmDelete = null },
            confirmButton = { TextButton(onClick = { confirmDelete = null; actions.onDeleteRow(row) }, modifier = Modifier.testTag(DashTags.ROW_DELETE + ".confirm")) { Text(stringResource(R.string.kernel_dashboards_tables_deleteRow)) } },
            dismissButton = { TextButton(onClick = { confirmDelete = null }) { Text(stringResource(R.string.kernel_dashboards_customCancel)) } },
            title = { Text(stringResource(R.string.kernel_dashboards_tables_deleteRowTitle)) },
            text = { Text(stringResource(R.string.kernel_dashboards_tables_deleteRowBody)) },
        )
    }
    historyOf?.let { row ->
        LiaisonBottomSheet(onDismissRequest = { historyOf = null; actions.onHistory(null) }, modifier = Modifier.testTag(DashTags.ROW_HISTORY + ".sheet")) {
            Column(Modifier.fillMaxHeight(0.85f)) {
                Text(stringResource(R.string.kernel_dashboards_tables_historyOf, TableCells.rowLabel(table.columns, row.cells)), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(16.dp))
                ChangesList(table, state, row.id, offline, actions)
            }
        }
    }
    lockInfo?.let { (col, lock) ->
        LiaisonAlertDialog(
            onDismissRequest = { lockInfo = null },
            confirmButton = { TextButton(onClick = { lockInfo = null }) { Text(stringResource(R.string.kernel_dashboards_tables_close)) } },
            title = { Text(col.label) },
            text = { Text(lockText(col, lock)) },
        )
    }
}

@Composable
internal fun lockText(col: TableColumn, lock: CellLock): String = when (lock) {
    CellLock.LOOKUP -> stringResource(R.string.kernel_dashboards_tables_lookupColumn, col.lookup?.source?.tool ?: col.label)
    CellLock.FORMULA -> stringResource(R.string.kernel_dashboards_tables_formulaColumn, col.formula?.expr ?: "")
    CellLock.ROLLUP -> stringResource(if (col.rollup?.value != null) R.string.kernel_dashboards_tables_rollupSumColumn else R.string.kernel_dashboards_tables_rollupCountColumn, col.rollup?.value ?: "")
    CellLock.UNAVAILABLE -> stringResource(R.string.kernel_dashboards_tables_lookupUnavailable)
    CellLock.VIEW_ONLY -> stringResource(R.string.kernel_dashboards_tables_forbidden)
}

@Composable
private fun RowNoticeLine(n: RowNotice, table: TableInfo, onDismiss: () -> Unit) {
    val column = n.column?.let { k -> table.columns.firstOrNull { it.key == k }?.label ?: k }
    val text = when (val r = n.refusal) {
        TableRefusal.Conflict -> n.by?.let { stringResource(R.string.kernel_dashboards_tables_changedBy, it) } ?: stringResource(R.string.kernel_dashboards_tables_rowGone)
        is TableRefusal.InvalidCell -> if (column != null) stringResource(R.string.kernel_dashboards_tables_invalidCellIn, column, r.message ?: "") else r.message ?: stringResource(R.string.kernel_dashboards_tables_saveFailed)
        TableRefusal.Forbidden -> stringResource(R.string.kernel_dashboards_tables_forbidden)
        is TableRefusal.Limit -> r.message ?: stringResource(R.string.kernel_dashboards_tables_limit)
        TableRefusal.NotFound -> stringResource(R.string.kernel_dashboards_tables_rowGone)
        TableRefusal.Failed -> stringResource(R.string.kernel_dashboards_tables_saveFailed)
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(DashTags.NOTICE), verticalAlignment = Alignment.CenterVertically) {
        Text(text, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
        TextButton(onClick = onDismiss) { Text(stringResource(R.string.kernel_dashboards_tables_close)) }
    }
}

/** The grid: a frozen first column, the others scrolled sideways together, one keyed line per row. */
@Composable
private fun GridBody(table: TableInfo, columns: List<TableColumn>, rows: List<TableRow>, now: Long, staleAfterDays: Int?, actions: TableActions, onCell: (TableRow, TableColumn) -> Unit, onRow: (TableRow) -> Unit) {
    val first = columns.firstOrNull() ?: return
    val rest = columns.drop(1)
    val scroll = rememberScrollState()
    Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            Box(Modifier.width(176.dp)) { HeaderCell(first.label + if (first.required == true) " *" else "") }
            Row(Modifier.horizontalScroll(scroll)) {
                rest.forEach { c ->
                    Box(Modifier.width(128.dp).then(if (TableCells.isComputed(c)) Modifier else Modifier.clickable { actions.onSort(c.key) }.testTag("dashboards.sort.${c.key}"))) {
                        HeaderCell(c.label + if (c.required == true) " *" else "")
                    }
                }
            }
        }
        rows.forEach { row ->
            val stale = TableCells.isStale(epochOf(row.updatedAt), now, staleAfterDays)
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).testTag(DashTags.row(row.id)), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.width(176.dp), verticalAlignment = Alignment.CenterVertically) {
                    val rowActions = stringResource(R.string.kernel_dashboards_tables_rowActions)
                    TextButton(onClick = { onRow(row) }, modifier = Modifier.width(40.dp).testTag("dashboards.rowMenu.${row.id}").semantics { contentDescription = rowActions }) {
                        Text("⋯")
                    }
                    Column(Modifier.weight(1f)) {
                        GridCell(table, first, row, actions, onCell)
                        if (stale) Text(stringResource(R.string.kernel_dashboards_tables_toConfirm), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 4.dp))
                    }
                }
                Row(Modifier.horizontalScroll(scroll)) { rest.forEach { c -> Box(Modifier.width(128.dp)) { GridCell(table, c, row, actions, onCell) } } }
            }
        }
    }
}

@Composable
private fun GridCell(table: TableInfo, column: TableColumn, row: TableRow, actions: TableActions, onCell: (TableRow, TableColumn) -> Unit) {
    val d = TableCells.display(column, row.cells[column.key])
    val text = cellString(d, actions.personName)
    val locked = TableCells.lock(table, column)
    DataCell(
        text,
        onClick = if (locked == CellLock.VIEW_ONLY) null else { { onCell(row, column) } },
        modifier = Modifier.testTag(DashTags.cell(row.id, column.key)).semantics {
            contentDescription = "${column.label}: $text"
        },
    )
}

/** "Edit {column}": the typed editor for one cell, its validation copy, Save and Clear. */
@Composable
private fun CellEditorSheet(column: TableColumn, before: JsonElement?, actions: TableActions, onDismiss: () -> Unit, onSave: (JsonElement) -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(DashTags.CELL_EDITOR)) {
        Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(stringResource(R.string.kernel_dashboards_tables_editCell, column.label), style = MaterialTheme.typography.titleMedium)
            CellEditorFields(column, before, actions.people, actions.linkTargets, onUnchanged = onDismiss, onSave = onSave)
        }
    }
}

/**
 * The typed editor of one cell (a table cell, a task field): its input, the validation copy, Save
 * and Clear. [onUnchanged] runs when the value is the one held already (nothing to send).
 */
@Composable
internal fun CellEditorFields(
    column: TableColumn,
    before: JsonElement?,
    people: () -> List<Pair<String, String>>,
    linkTargets: suspend (TableColumn, String) -> List<SearchDashboardTableLinksDataItemsItem>,
    onUnchanged: () -> Unit,
    /** The refusal lines, when the surface has its own (a task field: "This field is required."). */
    requiredLine: String? = null,
    numberLine: String? = null,
    onSave: (JsonElement) -> Unit,
) {
    var text by remember { mutableStateOf((before as? JsonPrimitive)?.contentOrNull.orEmpty()) }
    var many by remember { mutableStateOf<List<String>>((before as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: emptyList()) }
    var problem by remember { mutableStateOf<String?>(null) }
    var linkQuery by remember { mutableStateOf("") }
    var links by remember { mutableStateOf<List<SearchDashboardTableLinksDataItemsItem>>(emptyList()) }
    val requiredText = requiredLine ?: stringResource(R.string.kernel_dashboards_tables_required, column.label)
    val numberText = numberLine ?: stringResource(R.string.kernel_dashboards_tables_notANumber, column.label)
    fun submit(input: CellInput) {
        when (val p = TableCells.parse(column, input)) {
            is ParsedCell.Ok -> if (TableCells.unchanged(before, p.value)) onUnchanged() else onSave(p.value)
            ParsedCell.Required -> problem = requiredText
            ParsedCell.NotANumber -> problem = numberText
        }
    }
    if (column.type == ColType.LINK) {
        LaunchedEffect(linkQuery) {
            delay(250)
            links = linkTargets(column, linkQuery)
        }
    }
    when (column.type) {
        ColType.CHECKBOX -> Row(verticalAlignment = Alignment.CenterVertically) {
            val checked = (before as? JsonPrimitive)?.contentOrNull == "true"
            Switch(checked = checked, onCheckedChange = { submit(CellInput.Check(it)) }, modifier = Modifier.testTag(DashTags.CELL_INPUT))
            Text(column.label, modifier = Modifier.padding(start = 8.dp))
        }
        ColType.CHOICE -> Column {
            column.choices.orEmpty().forEach { c ->
                Row(Modifier.fillMaxWidth().clickable { submit(CellInput.Text(c)) }.testTag(DashTags.CELL_INPUT + ".$c"), verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(selected = text == c, onClick = null)
                    Text(c, modifier = Modifier.padding(start = 8.dp))
                }
            }
        }
        ColType.CHOICES -> Column {
            column.choices.orEmpty().forEach { c ->
                Row(Modifier.fillMaxWidth().clickable { many = if (c in many) many - c else many + c }.testTag(DashTags.CELL_INPUT + ".$c"), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = c in many, onCheckedChange = null)
                    Text(c, modifier = Modifier.padding(start = 8.dp))
                }
            }
        }
        ColType.PERSON -> LazyColumn(Modifier.heightIn(max = 320.dp)) {
            items(people(), key = { it.first }) { (id, name) ->
                Row(Modifier.fillMaxWidth().clickable { submit(CellInput.Text(id)) }.padding(vertical = 8.dp).testTag(DashTags.CELL_INPUT + ".$id"), verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(selected = text == id, onClick = null)
                    Text(name, modifier = Modifier.padding(start = 8.dp))
                }
            }
        }
        ColType.LINK -> Column {
            OutlinedTextField(linkQuery, { linkQuery = it.take(100) }, label = { Text(stringResource(R.string.kernel_dashboards_tables_search)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag(DashTags.CELL_INPUT))
            links.forEach { l -> ListRow(l.label, onClick = { submit(CellInput.LinkTo(l.app, l.entityType, l.id, l.label)) }, testTag = DashTags.CELL_INPUT + ".${l.id}") }
            if (links.isEmpty()) Text(stringResource(R.string.kernel_dashboards_tables_noResults), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        else -> OutlinedTextField(
            text,
            { text = it; problem = null },
            label = { Text(column.label + if (column.type == ColType.DATE) " (YYYY-MM-DD)" else "") },
            singleLine = column.type != ColType.TEXT,
            keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                keyboardType = if (column.type == ColType.NUMBER || column.type == ColType.AMOUNT) androidx.compose.ui.text.input.KeyboardType.Decimal else androidx.compose.ui.text.input.KeyboardType.Text,
            ),
            modifier = Modifier.fillMaxWidth().testTag(DashTags.CELL_INPUT),
        )
    }
    problem?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (column.type != ColType.CHECKBOX && column.required != true) SecondaryButton(stringResource(R.string.kernel_dashboards_tables_clear), { submit(CellInput.Clear) }, testTag = DashTags.CELL_CLEAR)
        if (column.type !in setOf(ColType.CHECKBOX, ColType.CHOICE, ColType.PERSON, ColType.LINK)) {
            PrimaryButton(stringResource(R.string.kernel_dashboards_tables_save), { submit(if (column.type == ColType.CHOICES) CellInput.Many(many) else CellInput.Text(text)) }, testTag = DashTags.CELL_SAVE)
        }
    }
}

/** Add row: the typed columns, required first, in a full-height sheet. */
@Composable
private fun AddRowSheet(table: TableInfo, actions: TableActions, onDismiss: () -> Unit) {
    val columns = TableCells.addFormColumns(table.columns).filter { it.type !in setOf(ColType.LINK, ColType.PERSON, ColType.MONTHS, ColType.CHOICES) }
    val values = remember { mutableStateOf(mapOf<String, String>()) }
    val checks = remember { mutableStateOf(mapOf<String, Boolean>()) }
    // The refused column and why (true: required, false: not a number).
    var problem by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(DashTags.TABLE_ADD + ".sheet")) {
        Column(Modifier.fillMaxHeight(0.9f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.kernel_dashboards_tables_add), style = MaterialTheme.typography.titleMedium)
            columns.forEach { c ->
                if (c.type == ColType.CHECKBOX) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Switch(checked = checks.value[c.key] == true, onCheckedChange = { checks.value = checks.value + (c.key to it) })
                        Text(c.label, modifier = Modifier.padding(start = 8.dp))
                    }
                } else {
                    OutlinedTextField(
                        values.value[c.key].orEmpty(),
                        { values.value = values.value + (c.key to it) },
                        label = { Text(c.label + (if (c.required == true) " *" else "") + if (c.type == ColType.DATE) " (YYYY-MM-DD)" else "") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth().testTag("dashboards.add.${c.key}"),
                    )
                }
            }
            problem?.let { (label, required) ->
                Text(stringResource(if (required) R.string.kernel_dashboards_tables_required else R.string.kernel_dashboards_tables_notANumber, label), color = MaterialTheme.colorScheme.error)
            }
            PrimaryButton(stringResource(R.string.kernel_dashboards_tables_save), {
                val cells = HashMap<String, JsonElement>()
                for (c in columns) {
                    val input = if (c.type == ColType.CHECKBOX) CellInput.Check(checks.value[c.key] == true) else CellInput.Text(values.value[c.key].orEmpty())
                    when (val p = TableCells.parse(c, input)) {
                        is ParsedCell.Ok -> if (!TableCells.isEmpty(p.value)) cells[c.key] = p.value
                        ParsedCell.Required -> { problem = c.label to true; return@PrimaryButton }
                        ParsedCell.NotANumber -> { problem = c.label to false; return@PrimaryButton }
                    }
                }
                actions.onAddRow(cells, onDismiss)
            }, testTag = DashTags.TABLE_ADD + ".save")
        }
    }
}

/** History: each change ("Status: Open → Done", who, when) with Undo when undoable. */
@Composable
private fun ChangesList(table: TableInfo, state: TableState, rowId: String?, offline: Boolean, actions: TableActions) {
    val c = state.changes
    val list = c?.value
    val canEdit = TableCells.canEdit(table)
    when {
        c == null || (list == null && c.loading) -> SkeletonRows("dashboards.changes.loading", 3)
        list == null -> ErrorState(stringResource(R.string.kernel_dashboards_tables_historyFailed), onRetry = { actions.onHistory(rowId) }, testTag = "dashboards.changes.failed")
        list.isEmpty() -> EmptyState(stringResource(R.string.kernel_dashboards_tables_historyEmpty), testTag = "dashboards.changes.empty")
        else -> LazyColumn(Modifier.fillMaxWidth()) {
            items(list, key = { it.id }) { ch ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag(DashTags.change(ch.id)), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(changeSummary(ch, table, actions), style = MaterialTheme.typography.bodyMedium)
                        Text(stringResource(R.string.kernel_dashboards_tables_lastChangeBy, ch.actor.label, agoString(ch.at, LocalDashClock.current()) ?: ""), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (canEdit && ch.undoable) TextButton(onClick = { actions.onUndo(ch) }, enabled = !offline && !state.saving, modifier = Modifier.testTag(DashTags.undo(ch.id))) { Text(stringResource(R.string.kernel_dashboards_tables_undo)) }
                }
                HorizontalDivider()
            }
        }
    }
}

@Composable
private fun changeSummary(ch: ListDashboardTableChangesDataChangesItem, table: TableInfo, actions: TableActions): String {
    val byKey = table.columns.associateBy { it.key }
    val empty = stringResource(R.string.kernel_dashboards_tables_emptyCell)
    @Composable
    fun text(key: String, v: JsonElement?): String {
        val col = byKey[key] ?: return (v as? JsonPrimitive)?.contentOrNull ?: v?.toString() ?: empty
        return cellString(TableCells.display(col, v), actions.personName).ifEmpty { empty }
    }
    return when (ch.op) {
        ListDashboardTableChangesDataChangesItemOp.CREATE -> stringResource(R.string.kernel_dashboards_tables_changeAdded, (ch.after ?: emptyMap()).entries.map { (k, v) -> text(k, v) }.joinToString(", "))
        ListDashboardTableChangesDataChangesItemOp.DELETE -> stringResource(R.string.kernel_dashboards_tables_changeDeleted)
        else -> {
            val keys = (ch.after?.keys.orEmpty() + ch.before?.keys.orEmpty()).distinct()
            val parts = keys.map { k -> "${byKey[k]?.label ?: k}: ${text(k, ch.before?.get(k))} → ${text(k, ch.after?.get(k))}" }.joinToString(" · ")
            if (ch.op == ListDashboardTableChangesDataChangesItemOp.UNDO) stringResource(R.string.kernel_dashboards_tables_changeUndo, parts) else parts
        }
    }
}

/** Settings: name (Rename), columns, "Agent row writes need approval", Who can see and edit, Delete table. */
@Composable
private fun TableSettings(table: TableInfo, state: TableState, offline: Boolean, actions: TableActions) {
    var name by remember(table.version) { mutableStateOf(table.name) }
    var confirmDelete by remember { mutableStateOf(false) }
    val canEdit = TableCells.canEdit(table)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        if (canEdit) {
            Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(name, { name = it.take(120) }, label = { Text(stringResource(R.string.kernel_dashboards_tables_newTableName)) }, singleLine = true, modifier = Modifier.weight(1f).testTag(DashTags.TABLE_NAME))
                TextButton(onClick = { actions.onRename(name) }, enabled = !offline && !state.saving && name.isNotBlank() && name.trim() != table.name) { Text(stringResource(R.string.kernel_dashboards_tables_rename)) }
            }
            ListRow(
                title = stringResource(R.string.kernel_dashboards_tables_agentApproval),
                supporting = stringResource(if (table.agentWritesNeedApproval) R.string.kernel_dashboards_tables_agentApprovalOn else R.string.kernel_dashboards_tables_agentApprovalOff),
                leading = { Switch(checked = table.agentWritesNeedApproval, onCheckedChange = { actions.onApproval(it) }, enabled = !offline && !state.saving, modifier = Modifier.testTag(DashTags.TABLE_APPROVAL)) },
            )
        } else {
            ListRow(title = table.name, supporting = stringResource(R.string.kernel_dashboards_tables_forbidden))
        }
        SectionHeader(stringResource(R.string.kernel_dashboards_tables_columns))
        table.columns.forEach { c ->
            val lock = TableCells.lock(table, c)
            ListRow(
                title = c.label + if (c.required == true) " · " + stringResource(R.string.kernel_dashboards_tables_requiredTag) else "",
                supporting = typeLabel(c.type) + (lock?.takeIf { it != CellLock.VIEW_ONLY }?.let { " · " + lockText(c, it) } ?: ""),
                testTag = "dashboards.table.column.${c.key}",
            )
        }
        if (canEdit) EditOnWebRow()
        ListRow(stringResource(R.string.kernel_dashboards_tables_whoCanSee), onClick = actions.onShare, testTag = DashTags.TABLE_SHARE)
        if (table.myRole == ListDashboardTablesDataTablesItemMyRole.OWNER) {
            ListRow(stringResource(R.string.native_dashboards_deleteTable), onClick = { confirmDelete = true }, testTag = DashTags.TABLE_DELETE)
        }
    }
    if (confirmDelete) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmDelete = false },
            confirmButton = { TextButton(onClick = { confirmDelete = false; actions.onDelete() }, modifier = Modifier.testTag(DashTags.TABLE_DELETE + ".confirm")) { Text(stringResource(R.string.native_dashboards_deleteTable)) } },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(stringResource(R.string.kernel_dashboards_customCancel)) } },
            title = { Text(stringResource(R.string.native_dashboards_deleteTableTitle, table.name)) },
            text = { Text(stringResource(R.string.native_dashboards_deleteTableBody)) },
        )
    }
}

@Composable
private fun typeLabel(t: ColType): String = stringResource(
    when (t) {
        ColType.TEXT -> R.string.kernel_dashboards_tables_type_text
        ColType.NUMBER -> R.string.kernel_dashboards_tables_type_number
        ColType.AMOUNT -> R.string.kernel_dashboards_tables_type_amount
        ColType.DATE -> R.string.kernel_dashboards_tables_type_date
        ColType.CHOICE -> R.string.kernel_dashboards_tables_type_choice
        ColType.CHOICES -> R.string.kernel_dashboards_tables_type_choices
        ColType.CHECKBOX -> R.string.kernel_dashboards_tables_type_checkbox
        ColType.PERSON -> R.string.kernel_dashboards_tables_type_person
        ColType.LINK -> R.string.kernel_dashboards_tables_type_link
        ColType.MONTHS -> R.string.kernel_dashboards_tables_type_months
        ColType.LOOKUP -> R.string.kernel_dashboards_tables_type_lookup
        ColType.ROLLUP -> R.string.kernel_dashboards_tables_type_rollup
        ColType.FORMULA, ColType.UNKNOWN -> R.string.kernel_dashboards_tables_type_formula
    },
)
