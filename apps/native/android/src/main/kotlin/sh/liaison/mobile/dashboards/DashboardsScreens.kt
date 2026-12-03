// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonNull
import sh.liaison.core.contract.GetDashboardVersionData
import sh.liaison.core.contract.ListDashboardVersionsDataVersionsItem
import sh.liaison.core.contract.ListDashboardsDataItem
import sh.liaison.core.dashboards.CivilDate
import sh.liaison.core.dashboards.CompareMode
import sh.liaison.core.dashboards.DashboardBlocks
import sh.liaison.core.dashboards.DashboardFormat
import sh.liaison.core.dashboards.DashboardsIndex
import sh.liaison.core.dashboards.DrillPage
import sh.liaison.core.dashboards.FilterDef
import sh.liaison.core.dashboards.FilterOptions
import sh.liaison.core.dashboards.FilterState
import sh.liaison.core.dashboards.OpenDashboard
import sh.liaison.core.dashboards.RangeChoice
import sh.liaison.core.dashboards.RecordLink
import sh.liaison.core.dashboards.TableInfo
import sh.liaison.core.dashboards.TimePreset
import sh.liaison.core.dashboards.TimeRange
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

// ---- chrome ----------------------------------------------------------------------------------

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DashScaffold(
    title: String,
    testTag: String,
    offline: Boolean,
    stale: Boolean,
    onBack: (() -> Unit)?,
    actions: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit = {},
    content: @Composable () -> Unit,
) {
    Scaffold(
        modifier = Modifier.testTag(testTag),
        topBar = {
            TopAppBar(
                title = { Text(title) },
                navigationIcon = {
                    if (onBack != null) IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) { Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back)) }
                },
                actions = actions,
            )
        },
        contentWindowInsets = WindowInsets(0.dp),
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline || stale) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            Box(Modifier.weight(1f)) { content() }
        }
    }
}

/** Skeleton rows in the final layout (no spinner page). */
@Composable
internal fun SkeletonRows(testTag: String, count: Int = 4) {
    Column(Modifier.fillMaxWidth().testTag(testTag)) {
        repeat(count) {
            Box(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).height(40.dp)
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(6.dp)),
            )
        }
    }
}

/** The calm row for what stays on the desktop or web app (D22, D26): no link, no button. */
@Composable
internal fun EditOnWebRow() {
    ListRow(
        title = stringResource(R.string.native_dashboards_editOnWeb),
        supporting = stringResource(R.string.native_dashboards_editOnWebHint),
        testTag = DashTags.EDIT_ON_WEB,
    )
}

// ---- index -----------------------------------------------------------------------------------

class IndexActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onQuery: (String) -> Unit,
    val onOpenDashboard: (String) -> Unit,
    val onOpenTable: (String) -> Unit,
    val onNewTable: () -> Unit,
    val onAskAgent: () -> Unit,
)

/**
 * The dashboards index: "Yours" and "Shared with the team" (owner, sharing, block count, last
 * update), then "Tables" with New table; the filter; the explanation that the agent builds
 * dashboards. A load failure is never "No dashboards yet".
 */
@Composable
fun DashboardsIndexScreen(state: IndexState, offline: Boolean, actions: IndexActions) {
    val idx = state.index
    DashScaffold(stringResource(R.string.kernel_nav_dashboards), DashTags.INDEX, offline, idx.stale, actions.onBack, actions = {
        IconButton(onClick = actions.onNewTable, modifier = Modifier.testTag(DashTags.NEW_TABLE)) { Icon(LiaisonIcons.Add, contentDescription = stringResource(R.string.kernel_dashboards_tables_newTable)) }
    }) {
        val all = idx.value
        when {
            all == null && idx.problem != null -> ErrorState(stringResource(R.string.native_dashboards_indexFailed), onRetry = actions.onRetry, testTag = DashTags.INDEX_FAILED)
            all == null -> SkeletonRows("dashboards.index.loading")
            all.isEmpty -> Column {
                EmptyState(
                    stringResource(R.string.kernel_dashboards_indexEmptyTitle),
                    body = stringResource(R.string.kernel_dashboards_indexEmptyBody) + "\n\n" + stringResource(R.string.kernel_dashboards_indexEmptyHint),
                    actionLabel = stringResource(R.string.native_dashboards_askAgent),
                    onAction = actions.onAskAgent,
                    testTag = DashTags.INDEX_EMPTY,
                )
            }
            else -> {
                val shown = all.filtered(state.query)
                LazyColumn(Modifier.fillMaxSize()) {
                    item(key = "filter") {
                        OutlinedTextField(
                            value = state.query,
                            onValueChange = actions.onQuery,
                            label = { Text(stringResource(R.string.kernel_dashboards_filterLabel)) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(DashTags.FILTER),
                        )
                    }
                    if (shown.isEmpty) {
                        item(key = "nomatch") { Text(stringResource(R.string.kernel_dashboards_noMatch, state.query.trim()), modifier = Modifier.padding(16.dp).testTag(DashTags.INDEX_NO_MATCH), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    }
                    if (shown.yours.isNotEmpty()) {
                        item(key = "yours-h") { SectionHeader(stringResource(R.string.kernel_dashboards_sectionYours)) }
                        items(shown.yours, key = { "d-${it.id}" }) { d -> DashboardRow(d, actions.onOpenDashboard) }
                    }
                    if (shown.team.isNotEmpty()) {
                        item(key = "team-h") { SectionHeader(stringResource(R.string.kernel_dashboards_sectionTeam)) }
                        items(shown.team, key = { "d-${it.id}" }) { d -> DashboardRow(d, actions.onOpenDashboard) }
                    }
                    item(key = "tables-h") { SectionHeader(stringResource(R.string.kernel_dashboards_tables_section)) }
                    items(shown.tables, key = { "t-${it.id}" }) { t -> TableIndexRow(t, actions.onOpenTable) }
                    item(key = "hint") {
                        Column(Modifier.padding(16.dp)) {
                            Text(stringResource(R.string.kernel_dashboards_sidebarHint), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
                            TextButton(onClick = actions.onAskAgent, modifier = Modifier.testTag(DashTags.ASK_AGENT)) { Text(stringResource(R.string.native_dashboards_askAgent)) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DashboardRow(d: ListDashboardsDataItem, onOpen: (String) -> Unit) {
    val parts = listOfNotNull(
        d.ownerName?.let { stringResource(R.string.kernel_dashboards_byOwner, it) },
        stringResource(if (d.shared) R.string.kernel_dashboards_sharedWithTeam else R.string.kernel_dashboards_onlyYou),
        if (d.blockCount == 1L) stringResource(R.string.kernel_dashboards_blockCountOne, "1") else stringResource(R.string.kernel_dashboards_blockCountMany, d.blockCount.toString()),
        agoString(d.updatedAt, LocalDashClock.current())?.let { stringResource(R.string.kernel_dashboards_updatedAgo, it) },
    )
    ListRow(title = d.title, supporting = parts.joinToString(" · "), onClick = { onOpen(d.id) }, testTag = DashTags.dashboard(d.id))
}

@Composable
private fun TableIndexRow(t: TableInfo, onOpen: (String) -> Unit) {
    ListRow(
        title = t.name,
        supporting = if (t.rowCount == 1L) stringResource(R.string.kernel_dashboards_tables_rowCountOne) else stringResource(R.string.kernel_dashboards_tables_rowCount, t.rowCount.toString()),
        meta = if (sh.liaison.core.dashboards.TableCells.canEdit(t)) null else stringResource(R.string.kernel_dashboards_tables_readOnly),
        onClick = { onOpen(t.id) },
        testTag = DashTags.table(t.id),
    )
}

/** New table: a name; "A table named {name} exists already." / "You cannot create tables." (a pushed screen). */
@Composable
fun NewTableScreen(state: IndexState, offline: Boolean, onBack: () -> Unit, onCreate: (String) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    DashScaffold(stringResource(R.string.kernel_dashboards_tables_newTable), "dashboards.newTable", offline, false, onBack) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(name, { name = it.take(120) }, label = { Text(stringResource(R.string.kernel_dashboards_tables_newTableName)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag(DashTags.NEW_TABLE_NAME))
            if (state.nameTaken) Text(stringResource(R.string.kernel_dashboards_tables_nameTaken, name.trim()), color = MaterialTheme.colorScheme.error)
            if (state.createForbidden) Text(stringResource(R.string.kernel_dashboards_tables_createForbidden), color = MaterialTheme.colorScheme.error)
            PrimaryButton(stringResource(R.string.kernel_dashboards_tables_create), { onCreate(name) }, enabled = name.isNotBlank() && !state.creating, testTag = DashTags.NEW_TABLE_CREATE)
        }
    }
}

// ---- one dashboard ---------------------------------------------------------------------------

class DashboardActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onChoice: (RangeChoice) -> Unit,
    val onResetRange: () -> Unit,
    val onFilters: (FilterState) -> Unit,
    val filterOptions: suspend (String, String?) -> FilterOptions,
    val blocks: BlockActions,
    val onRefreshAll: () -> Unit,
    val onShare: () -> Unit,
    val onPdf: () -> Unit,
    val onDuplicate: () -> Unit,
    val onHistory: () -> Unit,
    val onSendRegularly: () -> Unit,
    val onDelete: () -> Unit,
    val editableTable: @Composable (tableId: String, columns: List<String>?, staleAfterDays: Int?) -> Unit = { _, _, _ -> },
)

/**
 * One dashboard on a phone: title and owner line, the range chip and the filter chips in a
 * horizontally scrolling bar, then every block full width in spec order, each with its own
 * state. No layout, filter or title editing (D22): people who may edit see the calm "Edit on
 * desktop or web" row in More.
 */
@Composable
fun DashboardScreen(state: DashboardState, offline: Boolean, actions: DashboardActions) {
    val loaded = state.open
    val open = loaded.value
    var more by remember { mutableStateOf(false) }
    var rangeSheet by remember { mutableStateOf(false) }
    var filterSheet by remember { mutableStateOf<FilterDef?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }
    var editRow by remember { mutableStateOf(false) }
    val scope = remember { sh.liaison.core.dashboards.ColourScope() }
    DashScaffold(open?.view?.title ?: stringResource(R.string.kernel_nav_dashboards), DashTags.DASHBOARD, offline, loaded.stale, actions.onBack, actions = {
        if (open != null) {
            Box {
                IconButton(onClick = { more = true }, modifier = Modifier.testTag(DashTags.MORE)) { Icon(sh.liaison.mobile.ui.P3Icons.More, contentDescription = stringResource(R.string.kernel_dashboards_moreMenu)) }
                LiaisonDropdownMenu(expanded = more, onDismissRequest = { more = false }) {
                    DropdownMenuItem(text = { Text(stringResource(R.string.kernel_dashboards_refreshAll)) }, onClick = { more = false; actions.onRefreshAll() }, modifier = Modifier.testTag(DashTags.REFRESH_ALL))
                    if (open.view.canShare) DropdownMenuItem(text = { Text(stringResource(R.string.kernel_dashboards_share)) }, onClick = { more = false; actions.onShare() }, modifier = Modifier.testTag(DashTags.SHARE))
                    DropdownMenuItem(text = { Text(stringResource(R.string.kernel_dashboards_exportPdf)) }, onClick = { more = false; actions.onPdf() }, modifier = Modifier.testTag(DashTags.PDF))
                    DropdownMenuItem(text = { Text(stringResource(R.string.kernel_dashboards_duplicateDashboard)) }, onClick = { more = false; actions.onDuplicate() }, modifier = Modifier.testTag(DashTags.DUPLICATE))
                    DropdownMenuItem(text = { Text(stringResource(R.string.kernel_dashboards_historyMenu)) }, onClick = { more = false; actions.onHistory() }, modifier = Modifier.testTag(DashTags.HISTORY))
                    DropdownMenuItem(text = { Text(stringResource(R.string.kernel_dashboards_sendRegularly)) }, onClick = { more = false; actions.onSendRegularly() }, modifier = Modifier.testTag(DashTags.SEND_REGULARLY))
                    if (open.view.canEdit) DropdownMenuItem(text = { Text(stringResource(R.string.native_dashboards_editOnWeb)) }, onClick = { more = false; editRow = true }, modifier = Modifier.testTag(DashTags.EDIT_ON_WEB + ".menu"))
                    if (open.view.canDelete) DropdownMenuItem(text = { Text(stringResource(R.string.native_dashboards_deleteDashboard)) }, onClick = { more = false; confirmDelete = true }, modifier = Modifier.testTag(DashTags.DELETE))
                }
            }
        }
    }) {
        when {
            open == null && loaded.problem == DashProblem.GONE -> ErrorState(stringResource(R.string.kernel_dashboards_notFound), testTag = DashTags.DASHBOARD_GONE)
            loaded.problem == DashProblem.GONE -> ErrorState(stringResource(R.string.kernel_dashboards_notFound), testTag = DashTags.DASHBOARD_GONE)
            open == null && loaded.problem != null -> ErrorState(stringResource(R.string.kernel_dashboards_loadFailed), onRetry = actions.onRetry, testTag = DashTags.DASHBOARD_FAILED)
            open == null -> SkeletonRows("dashboards.dashboard.loading", 5)
            else -> androidx.compose.runtime.CompositionLocalProvider(LocalColourScope provides scope) {
                // One column on a phone; on a tablet the web's grid at this panel's width
                // (core `DashboardBlocks.gridRows`: a block spans its width, one that does not fit starts a row).
                BoxWithConstraints(Modifier.fillMaxSize()) {
                    val columns = DashboardBlocks.gridColumns(maxWidth.value.toDouble())
                    val rows = DashboardBlocks.gridRows(open.blocks, columns)
                    val card: @Composable (sh.liaison.core.contract.CreateDashboardDataSpecBlocksItem, PaddingValues) -> Unit = { b, margin ->
                        val slot = state.blocks[b.id]
                        val editable = DashboardBlocks.editableTableOf(b)
                        BlockCard(
                            title = b.title,
                            blockId = b.id,
                            view = slot?.view,
                            loading = slot?.loading ?: true,
                            followsRange = DashboardBlocks.followsRange(b, open.view.blockTimeRange),
                            actions = actions.blocks,
                            canDrill = editable == null && b.type != sh.liaison.core.contract.CreateDashboardDataSpecBlocksItemType.TEXT,
                            editable = editable?.let { e -> { actions.editableTable(e.tableId, e.columns, e.staleAfterDays) } },
                            margin = margin,
                        )
                    }
                    LazyColumn(Modifier.fillMaxSize().testTag(DashTags.grid(columns))) {
                        item(key = "bar") { RangeFilterBar(open, offline, onRange = { rangeSheet = true }, onFilter = { filterSheet = it }, onResetFilters = { actions.onFilters(open.filters.reset()) }) }
                        if (editRow && open.view.canEdit) item(key = "edit-web") { EditOnWebRow() }
                        if (open.blocks.isEmpty()) {
                            item(key = "empty") { EmptyState(stringResource(R.string.kernel_dashboards_emptyTitle), body = stringResource(R.string.kernel_dashboards_emptyHint), testTag = DashTags.DASHBOARD_EMPTY) }
                        }
                        if (columns == 1) {
                            items(DashboardBlocks.phoneOrder(open.blocks), key = { "b-${it.id}" }) { b -> card(b, PaddingValues(horizontal = 16.dp, vertical = 6.dp)) }
                        } else {
                            items(rows, key = { "r-${it.first().block.id}" }) { row ->
                                Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp), verticalAlignment = Alignment.Top) {
                                    row.forEach { cell -> Box(Modifier.weight(cell.span.toFloat())) { card(cell.block, PaddingValues(horizontal = 6.dp, vertical = 6.dp)) } }
                                    val left = columns - row.sumOf { it.span }
                                    if (left > 0) androidx.compose.foundation.layout.Spacer(Modifier.weight(left.toFloat()))
                                }
                            }
                        }
                        item(key = "end") { androidx.compose.foundation.layout.Spacer(Modifier.padding(24.dp)) }
                    }
                }
            }
        }
    }
    if (open != null && rangeSheet) RangeSheet(open, onDismiss = { rangeSheet = false }, onChoice = { rangeSheet = false; actions.onChoice(it) }, onReset = { rangeSheet = false; actions.onResetRange() })
    filterSheet?.let { def -> if (open != null) FilterSheet(def, open.filters, actions.filterOptions, onDismiss = { filterSheet = null }, onApply = { filterSheet = null; actions.onFilters(it) }) }
    if (confirmDelete && open != null) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmDelete = false },
            confirmButton = { TextButton(onClick = { confirmDelete = false; actions.onDelete() }, modifier = Modifier.testTag(DashTags.DELETE + ".confirm")) { Text(stringResource(R.string.native_dashboards_deleteDashboard)) } },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(stringResource(R.string.kernel_dashboards_customCancel)) } },
            title = { Text(stringResource(R.string.native_dashboards_deleteDashboardTitle, open.view.title)) },
            text = { Text(stringResource(R.string.native_dashboards_deleteDashboardBody)) },
        )
    }
}

/** The range chip and the filter chips, under the title, scrolled sideways. */
@Composable
private fun RangeFilterBar(open: OpenDashboard, offline: Boolean, onRange: () -> Unit, onFilter: (FilterDef) -> Unit, onResetFilters: () -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (open.view.usesTimeRange) {
            val label = rangeText(open.choice)
            FilterChip(selected = open.rangeChanged, onClick = onRange, enabled = !offline, label = { Text(label) }, modifier = Modifier.testTag(DashTags.RANGE_CHIP))
        }
        open.filters.defs.forEach { def ->
            val values = open.filters.of(def.id)
            val value = if (values.isEmpty()) stringResource(R.string.kernel_dashboards_filterAll) else values.joinToString(", ")
            FilterChip(selected = values.isNotEmpty(), onClick = { onFilter(def) }, enabled = !offline, label = { Text("${def.label}: $value") }, modifier = Modifier.testTag(DashTags.filter(def.id)))
        }
        if (open.filters.changed) TextButton(onClick = onResetFilters, enabled = !offline, modifier = Modifier.testTag(DashTags.FILTERS_RESET)) { Text(stringResource(R.string.kernel_dashboards_filtersReset)) }
    }
}

/** Period, Compare to, and Custom range… (two days), plus Back to the dashboard's default. */
@Composable
private fun RangeSheet(open: OpenDashboard, onDismiss: () -> Unit, onChoice: (RangeChoice) -> Unit, onReset: () -> Unit) {
    var preset by remember { mutableStateOf(open.choice.timeRange.preset) }
    var compare by remember { mutableStateOf(open.choice.compare) }
    var from by remember { mutableStateOf(open.choice.timeRange.from ?: sh.liaison.core.dashboards.DashboardTime.resolve(open.choice.timeRange, open.view.today).from) }
    var to by remember { mutableStateOf(open.choice.timeRange.to ?: open.view.today) }
    val custom = TimeRange.custom(from.trim(), to.trim())
    val invalid = preset == TimePreset.CUSTOM && !custom.isValid
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(DashTags.RANGE_SHEET)) {
        Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 24.dp)) {
            Text(stringResource(R.string.kernel_dashboards_rangePeriod), style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
            TimePreset.PICKER.forEach { p ->
                Row(Modifier.fillMaxWidth().clickable { preset = p }.testTag(DashTags.preset(p.wire)), verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(selected = preset == p, onClick = { preset = p })
                    Text(presetLabel(p))
                }
            }
            if (preset == TimePreset.CUSTOM) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(from, { from = it.take(10) }, label = { Text(stringResource(R.string.kernel_dashboards_customFrom)) }, singleLine = true, modifier = Modifier.weight(1f).testTag("dashboards.range.from"))
                    OutlinedTextField(to, { to = it.take(10) }, label = { Text(stringResource(R.string.kernel_dashboards_customTo)) }, singleLine = true, modifier = Modifier.weight(1f).testTag("dashboards.range.to"))
                }
                if (invalid) Text(stringResource(R.string.kernel_dashboards_customInvalid), color = MaterialTheme.colorScheme.error)
            }
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            Text(stringResource(R.string.kernel_dashboards_rangeCompare), style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
            CompareMode.entries.forEach { c ->
                Row(Modifier.fillMaxWidth().clickable { compare = c }.testTag(DashTags.compare(c.wire)), verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(selected = compare == c, onClick = { compare = c })
                    Text(compareLabel(c))
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = onReset, modifier = Modifier.testTag(DashTags.RANGE_RESET)) { Text(stringResource(R.string.kernel_dashboards_rangeReset)) }
                PrimaryButton(stringResource(R.string.kernel_dashboards_customApply), {
                    onChoice(RangeChoice(if (preset == TimePreset.CUSTOM) custom else TimeRange(preset), compare))
                }, enabled = !invalid, testTag = "dashboards.range.apply")
            }
        }
    }
}

/** A filter's values: search, choose one / several, or type text; "All" clears it. */
@Composable
private fun FilterSheet(def: FilterDef, filters: FilterState, options: suspend (String, String?) -> FilterOptions, onDismiss: () -> Unit, onApply: (FilterState) -> Unit) {
    var draft by remember { mutableStateOf(filters) }
    var query by remember { mutableStateOf("") }
    var text by remember { mutableStateOf(filters.of(def.id).firstOrNull().orEmpty()) }
    var answer by remember { mutableStateOf<FilterOptions?>(null) }
    if (def.kind != FilterDef.Kind.TEXT) {
        LaunchedEffect(query) {
            if (query.isNotEmpty()) delay(250)
            answer = null
            answer = options(def.id, query)
        }
    }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(DashTags.FILTER_SHEET)) {
        Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(def.label, style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
            if (def.kind == FilterDef.Kind.TEXT) {
                OutlinedTextField(text, { text = it.take(FilterState.MAX_VALUE) }, label = { Text(stringResource(R.string.kernel_dashboards_filterTypeText)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag(DashTags.FILTER_SEARCH))
                PrimaryButton(stringResource(R.string.kernel_dashboards_customApply), { onApply(filters.set(def.id, listOf(text))) }, testTag = "dashboards.filter.apply")
                return@Column
            }
            OutlinedTextField(query, { query = it.take(100) }, label = { Text(stringResource(R.string.kernel_dashboards_filterSearch, def.label)) }, singleLine = true, modifier = Modifier.fillMaxWidth().testTag(DashTags.FILTER_SEARCH))
            Row(Modifier.fillMaxWidth().clickable { draft = draft.clear(def.id) }.testTag(DashTags.filterOption("*")), verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = draft.of(def.id).isEmpty(), onClick = { draft = draft.clear(def.id) })
                Text(stringResource(R.string.kernel_dashboards_filterAll))
            }
            val a = answer
            when {
                a == null -> Text(stringResource(R.string.kernel_dashboards_filterLoading), color = MaterialTheme.colorScheme.onSurfaceVariant)
                a.failed -> Text(stringResource(R.string.kernel_dashboards_filterOptionsFailed), color = MaterialTheme.colorScheme.onSurfaceVariant)
                a.values.isEmpty() -> Text(stringResource(R.string.kernel_dashboards_filterNoMatch), color = MaterialTheme.colorScheme.onSurfaceVariant)
                else -> LazyColumn(Modifier.fillMaxWidth().heightIn(max = 320.dp)) {
                    items(a.values, key = { it }) { v ->
                        val chosen = v in draft.of(def.id)
                        Row(Modifier.fillMaxWidth().clickable { draft = if (def.kind == FilterDef.Kind.MULTI) draft.toggle(def.id, v) else draft.set(def.id, listOf(v)) }.testTag(DashTags.filterOption(v)), verticalAlignment = Alignment.CenterVertically) {
                            if (def.kind == FilterDef.Kind.MULTI) Checkbox(checked = chosen, onCheckedChange = null) else RadioButton(selected = chosen, onClick = null)
                            Text(v, modifier = Modifier.padding(start = 8.dp))
                        }
                    }
                }
            }
            if (a?.truncated == true) Text(stringResource(R.string.kernel_dashboards_filterTruncatedSearch), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            PrimaryButton(stringResource(R.string.kernel_dashboards_customApply), { onApply(draft) }, testTag = "dashboards.filter.apply")
        }
    }
}

/** "Send regularly…": the web's hint and example; the agent sets it up as a routine. */
@Composable
fun SendRegularlySheet(title: String, onDismiss: () -> Unit, onAskAgent: () -> Unit) {
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(DashTags.SEND_REGULARLY + ".sheet")) {
        Column(Modifier.padding(16.dp).padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(stringResource(R.string.kernel_dashboards_sendRegularly), style = MaterialTheme.typography.titleMedium)
            Text(stringResource(R.string.kernel_dashboards_sendRegularlyHint))
            Text(stringResource(R.string.kernel_dashboards_sendRegularlyExample, title), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            PrimaryButton(stringResource(R.string.native_dashboards_askAgent), onAskAgent, testTag = DashTags.ASK_AGENT)
        }
    }
}

// ---- drill ---------------------------------------------------------------------------------

/** "Rows behind {title}": a page of rows, Previous / Next, Open on linked records. */
@Composable
fun DrillScreen(title: String, state: DrillState, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit, onPrevious: () -> Unit, onNext: () -> Unit, onOpen: (RecordLink) -> Unit) {
    val p = state.page
    DashScaffold(title, DashTags.DRILL, offline, false, onBack) {
        val page = p.value
        when {
            page == null && p.problem != null -> ErrorState(stringResource(R.string.kernel_dashboards_blockSourceError), onRetry = onRetry, testTag = DashTags.DRILL + ".failed")
            page == null -> SkeletonRows(DashTags.DRILL + ".loading")
            page.failure != null -> ErrorState(stringResource(failureText(page.failure!!)), testTag = DashTags.DRILL + ".refused")
            page.rows.isEmpty() -> EmptyState(stringResource(R.string.kernel_dashboards_drillEmpty), testTag = DashTags.DRILL + ".empty")
            else -> DrillPageView(title, page, onPrevious, onNext, onOpen)
        }
    }
}

@Composable
private fun DrillPageView(title: String, page: DrillPage, onPrevious: () -> Unit, onNext: () -> Unit, onOpen: (RecordLink) -> Unit) {
    val loc = locale()
    LazyColumn(Modifier.fillMaxSize()) {
        item(key = "title") { Text(stringResource(R.string.kernel_dashboards_drillTitle, title), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 16.dp).semantics { heading() }) }
        page.range?.let { (a, b, total) ->
            item(key = "range") { Text(stringResource(R.string.kernel_dashboards_drillRange, a.toString(), b.toString(), total.toString()), modifier = Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        if (page.truncated) item(key = "trunc") { Text(stringResource(R.string.kernel_dashboards_drillTruncated), modifier = Modifier.padding(horizontal = 16.dp), style = MaterialTheme.typography.bodySmall) }
        items(page.rows.indices.toList(), key = { "r-${page.offset + it}" }) { i ->
            val row = page.rows[i]
            val first = page.columns.firstOrNull()
            val title = first?.let { valueString(DashboardFormat.value(row[it.field] ?: JsonNull, it.format), loc) }?.takeIf { it.isNotBlank() } ?: stringResource(R.string.kernel_dashboards_drillRow, (page.offset + i + 1).toString())
            val rest = page.columns.drop(1).joinToString(" · ") { c -> "${c.label}: ${valueString(DashboardFormat.value(row[c.field] ?: JsonNull, c.format), loc).ifEmpty { "–" }}" }
            val link = page.links.getOrNull(i)
            ListRow(title = title, supporting = rest.ifEmpty { null }, meta = link?.let { stringResource(R.string.kernel_dashboards_drillOpen) }, onClick = link?.let { l -> { onOpen(l) } }, testTag = DashTags.drillRow(i))
        }
        item(key = "pager") {
            Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = onPrevious, enabled = page.hasPrevious, modifier = Modifier.testTag(DashTags.DRILL_PREVIOUS)) { Text(stringResource(R.string.kernel_dashboards_drillPrevious)) }
                TextButton(onClick = onNext, enabled = page.nextOffset != null, modifier = Modifier.testTag(DashTags.DRILL_NEXT)) { Text(stringResource(R.string.kernel_dashboards_drillNext)) }
            }
        }
    }
}

// ---- history -------------------------------------------------------------------------------

/** Version history, read-only (D26): each version, its author and time, Show blocks. */
@Composable
fun VersionsScreen(state: HistoryState, canEdit: Boolean, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit, onToggle: (Long) -> Unit, blocksOf: (GetDashboardVersionData) -> List<Pair<String, String>>) {
    val v = state.versions
    DashScaffold(stringResource(R.string.kernel_dashboards_historyTitle), DashTags.VERSIONS, offline, false, onBack) {
        val list = v.value
        when {
            list == null && v.problem != null -> ErrorState(stringResource(R.string.kernel_dashboards_historyFailed), onRetry = onRetry, testTag = DashTags.VERSIONS + ".failed")
            list == null -> SkeletonRows(DashTags.VERSIONS + ".loading")
            list.isEmpty() -> EmptyState(stringResource(R.string.kernel_dashboards_historyEmpty), testTag = DashTags.VERSIONS + ".empty")
            else -> LazyColumn(Modifier.fillMaxSize()) {
                if (canEdit) item(key = "edit-web") { EditOnWebRow() }
                items(list, key = { "v-${it.version}" }) { item -> VersionRow(item, state.shown[item.version], onToggle, blocksOf) }
            }
        }
    }
}

@Composable
private fun VersionRow(v: ListDashboardVersionsDataVersionsItem, shown: GetDashboardVersionData?, onToggle: (Long) -> Unit, blocksOf: (GetDashboardVersionData) -> List<Pair<String, String>>) {
    val loc = locale()
    val title = stringResource(R.string.kernel_dashboards_historyVersion, v.version.toString()) + if (v.current) " · " + stringResource(R.string.kernel_dashboards_historyCurrent) else ""
    val when_ = valueString(DashboardFormat.value(kotlinx.serialization.json.JsonPrimitive(v.savedAt), null), loc)
    Column(Modifier.testTag(DashTags.version(v.version))) {
        ListRow(
            title = title,
            supporting = listOfNotNull(
                v.savedByName?.let { stringResource(R.string.kernel_dashboards_historySavedBy, it, when_) } ?: when_,
                if (v.blockCount == 1L) stringResource(R.string.kernel_dashboards_historyBlocksOne) else stringResource(R.string.kernel_dashboards_historyBlocksMany, v.blockCount.toString()),
            ).joinToString(" · "),
            meta = stringResource(if (shown != null) R.string.kernel_dashboards_historyHideBlocks else R.string.kernel_dashboards_historyShowBlocks),
            onClick = { onToggle(v.version) },
        )
        shown?.let { s -> blocksOf(s).forEach { (t, _) -> Text("• $t", modifier = Modifier.padding(start = 32.dp, bottom = 4.dp), style = MaterialTheme.typography.bodySmall) } }
    }
}

/** The day a [CivilDate] reads in the platform locale (used by the tests). */
internal fun dayLabel(d: CivilDate) = d.toString()
