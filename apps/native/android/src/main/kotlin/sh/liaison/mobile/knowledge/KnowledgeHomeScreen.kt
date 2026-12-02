// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.knowledge

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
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
import sh.liaison.core.contract.GetKnowledgeHomeDataNeedsReviewItem
import sh.liaison.core.contract.ListKnowledgeTrashDataItem
import sh.liaison.core.contract.SearchKnowledgeDataHitsItem
import sh.liaison.core.knowledge.FolderKind
import sh.liaison.core.knowledge.KnowledgeProblem
import sh.liaison.core.knowledge.KnowledgeSearch
import sh.liaison.core.knowledge.KnowledgeTree
import sh.liaison.core.knowledge.SearchState
import sh.liaison.core.knowledge.TreeFolder
import sh.liaison.core.knowledge.TreeRow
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
import sh.liaison.mobile.shared.SharedIcons
import sh.liaison.mobile.shell.displayRelativeTime
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.P3Icons

/** The knowledge screens' frame: a top bar with back and actions, the offline strip, the content. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun KnowledgeScaffold(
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
                    if (onBack != null) {
                        IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                            Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.knowledge_back))
                        }
                    }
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

class KnowledgeHomeActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onOpenPage: (String) -> Unit,
    val onOpenFolder: (String) -> Unit,
    val onOpenSourceLink: (String) -> Unit,
    val onOpenRemote: (String) -> Unit,
    val onToggle: (String) -> Unit,
    val onReviewOnly: (Boolean) -> Unit,
    val onNewPage: () -> Unit,
    val onNewFolder: (name: String, shared: Boolean) -> Unit,
    val onCreateFrom: () -> Unit,
    val onImport: () -> Unit,
    val onTrash: () -> Unit,
    val onSyncedSources: () -> Unit,
    val onSearch: (String) -> Unit,
    val onLoadMore: () -> Unit,
    val onRetrySearch: () -> Unit,
    val onRetrySource: (String) -> Unit,
)

/**
 * The knowledge home (charter app-tab:knowledge:home): title, Create knowledge from… and
 * Import from Notion, search, the folder tree first (Personal, Shared with org), Recently
 * touched with Needs review, Shared with me, Unfiled, Trash. Tablet: the tree beside.
 */
@Composable
fun KnowledgeHomeScreen(
    state: KnowledgeHomeState,
    search: SearchState,
    userId: String?,
    offline: Boolean,
    actions: KnowledgeHomeActions,
) {
    var naming by remember { mutableStateOf<Boolean?>(null) }
    var menu by remember { mutableStateOf(false) }
    val home = state.home
    KnowledgeScaffold(
        title = stringResource(R.string.knowledge_knowledge),
        testTag = KnowledgeTags.HOME,
        offline = offline,
        stale = home.stale,
        onBack = actions.onBack,
        actions = {
            if (state.permissions.write) {
                Box {
                    IconButton(onClick = { menu = true }, modifier = Modifier.testTag(KnowledgeTags.NEW_MENU)) {
                        Icon(LiaisonIcons.Add, contentDescription = stringResource(R.string.knowledge_newPage))
                    }
                    LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_newPage)) }, onClick = { menu = false; actions.onNewPage() }, modifier = Modifier.testTag(KnowledgeTags.NEW_PAGE))
                        DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_newPersonalFolder)) }, onClick = { menu = false; naming = false }, modifier = Modifier.testTag(KnowledgeTags.NEW_PERSONAL_FOLDER))
                        DropdownMenuItem(text = { Text(stringResource(R.string.knowledge_newSharedFolder)) }, onClick = { menu = false; naming = true }, modifier = Modifier.testTag(KnowledgeTags.NEW_SHARED_FOLDER))
                    }
                }
            }
        },
    ) {
        val snapshot = home.value
        when {
            snapshot == null && home.problem != null -> ErrorState(
                loadProblemText(home.problem, R.string.native_knowledge_homeFailed),
                onRetry = actions.onRetry,
                testTag = KnowledgeTags.HOME_FAILED,
            )
            snapshot == null -> SkeletonRows(KnowledgeTags.HOME_LOADING)
            else -> {
                val tree = remember(snapshot, userId) { KnowledgeTree(snapshot.tree, userId) }
                BoxWithConstraints(Modifier.fillMaxSize()) {
                    if (maxWidth >= 600.dp) {
                        Row(Modifier.fillMaxSize()) {
                            LazyColumn(Modifier.width(320.dp).fillMaxHeight()) { treeItems(tree, state, actions) }
                            LazyColumn(Modifier.weight(1f).fillMaxHeight()) { homeItems(state, search, tree, actions, withTree = false) }
                        }
                    } else {
                        LazyColumn(Modifier.fillMaxSize()) { homeItems(state, search, tree, actions, withTree = true) }
                    }
                }
            }
        }
    }
    naming?.let { shared ->
        NameSheet(
            title = stringResource(if (shared) R.string.knowledge_newSharedFolder else R.string.knowledge_newPersonalFolder),
            initial = "",
            submit = stringResource(R.string.kernel_common_create),
            onDismiss = { naming = null },
            onSubmit = { name ->
                naming = null
                actions.onNewFolder(name, shared)
            },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
private fun LazyListScope.homeItems(state: KnowledgeHomeState, search: SearchState, tree: KnowledgeTree, actions: KnowledgeHomeActions, withTree: Boolean) {
    val snapshot = state.home.value ?: return
    item(key = "head") {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                PrimaryButton(stringResource(R.string.knowledge_createKnowledgeFrom), actions.onCreateFrom, testTag = KnowledgeTags.CREATE_FROM)
                if (state.permissions.importRun) {
                    OutlinedButton(onClick = actions.onImport, modifier = Modifier.testTag(KnowledgeTags.IMPORT)) { Text(stringResource(R.string.knowledge_notionImport_entry)) }
                }
            }
            OutlinedTextField(
                value = search.query,
                onValueChange = actions.onSearch,
                label = { Text(stringResource(R.string.knowledge_searchKnowledgeAndSources)) },
                leadingIcon = { Icon(AppIcons.Search, contentDescription = null) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag(KnowledgeTags.SEARCH),
            )
        }
    }
    if (search.query.isNotBlank()) {
        searchItems(search, actions)
        return
    }
    if (withTree) treeItems(tree, state, actions)
    // Recently touched, with the Needs review filter and its count.
    item(key = "recent-h") {
        Row(Modifier.fillMaxWidth().padding(end = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { SectionHeader(stringResource(if (state.reviewOnly) R.string.knowledge_needingReview else R.string.knowledge_recentlyTouched)) }
            if (snapshot.home.needsReview.isNotEmpty()) {
                FilterChip(
                    selected = state.reviewOnly,
                    onClick = { actions.onReviewOnly(!state.reviewOnly) },
                    label = { Text(stringResource(R.string.native_knowledge_needsReviewCount, snapshot.home.needsReview.size.toString())) },
                    modifier = Modifier.testTag(KnowledgeTags.REVIEW_CHIP),
                )
            }
        }
    }
    val rows = if (state.reviewOnly) snapshot.home.needsReview else snapshot.home.recent
    if (rows.isEmpty() && tree.isEmpty) {
        item(key = "empty") { EmptyState(stringResource(R.string.native_knowledge_emptyHome), testTag = KnowledgeTags.HOME_EMPTY) }
    } else if (rows.isEmpty()) {
        item(key = "recent-empty") { Text(stringResource(R.string.knowledge_noRecentDocuments), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp)) }
    }
    items(rows, key = { "r-${it.id}" }) { d -> RecentRow(d, actions.onOpenPage) }
    item(key = "more-h") { HorizontalDivider(Modifier.padding(top = 12.dp)) }
    item(key = "trash") {
        ListRow(stringResource(R.string.knowledge_trash_title), leading = { Icon(P3Icons.Delete, contentDescription = null) }, onClick = actions.onTrash, testTag = KnowledgeTags.TRASH_ROW)
    }
    item(key = "sources") {
        ListRow(stringResource(R.string.knowledge_syncedSources), leading = { Icon(KnowledgeIcons.Sync, contentDescription = null) }, onClick = actions.onSyncedSources, testTag = KnowledgeTags.SETTINGS_ROW)
    }
}

@Composable
private fun RecentRow(d: GetKnowledgeHomeDataNeedsReviewItem, onOpen: (String) -> Unit) {
    ListRow(
        title = d.displayTitle.ifBlank { stringResource(R.string.knowledge_untitled) },
        supporting = reviewText(d.reviewStatus),
        meta = displayRelativeTime(d.updatedAt),
        leading = { Icon(SharedIcons.Page, contentDescription = null) },
        onClick = { onOpen(d.id) },
        testTag = KnowledgeTags.recent(d.id),
    )
}

@Composable
internal fun reviewText(status: String): String? = when (status) {
    "verified" -> stringResource(R.string.knowledge_autosave_reviewVerified)
    "needs_review" -> stringResource(R.string.knowledge_autosave_reviewNeedsReview)
    "stale" -> stringResource(R.string.knowledge_autosave_reviewStale)
    else -> null
}

/** The tree's sections: Personal (own folders, personal notes), Shared with org, Shared with me, Unfiled. */
private fun LazyListScope.treeItems(tree: KnowledgeTree, state: KnowledgeHomeState, actions: KnowledgeHomeActions) {
    item(key = "personal-h") { SectionHeader(stringResource(R.string.knowledge_personal)) }
    if (tree.personal.isEmpty()) {
        item(key = "personal-empty") { Text(stringResource(R.string.knowledge_noPersonalNotesYet), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp)) }
    }
    items(tree.rows(tree.personal, state.open), key = { "t-p-${it.key}" }) { TreeRowView(it, actions) }
    item(key = "shared-h") { SectionHeader(stringResource(R.string.knowledge_sharedWithOrg)) }
    if (tree.shared.isEmpty()) {
        item(key = "shared-empty") { Text(stringResource(R.string.knowledge_noSharedKnowledgeYet), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 16.dp)) }
    }
    items(tree.rows(tree.shared, state.open), key = { "t-s-${it.key}" }) { TreeRowView(it, actions) }
    val buckets = listOfNotNull(tree.sharedWithMe, tree.unfiled)
    if (buckets.isNotEmpty()) {
        item(key = "buckets-h") { HorizontalDivider(Modifier.padding(top = 8.dp)) }
        items(tree.rows(buckets, state.open), key = { "t-b-${it.key}" }) { TreeRowView(it, actions) }
    }
}

@Composable
private fun TreeRowView(row: TreeRow, actions: KnowledgeHomeActions) {
    val indent = (16 + row.depth * 20).dp
    when (row) {
        is TreeRow.Folder -> {
            val f = row.folder
            val name = folderName(f)
            Row(
                Modifier.fillMaxWidth()
                    .clickable { if (f.isVirtual) actions.onToggle(f.id) else actions.onOpenFolder(f.id) }
                    .testTag(KnowledgeTags.folder(f.id))
                    .padding(start = indent, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(if (row.open) KnowledgeIcons.FolderOpen else KnowledgeIcons.Folder, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                    Text(name, style = MaterialTheme.typography.bodyLarge)
                    if (f.synced) Text(stringResource(R.string.knowledge_syncedCollection), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (row.hasInside) {
                    IconButton(onClick = { actions.onToggle(f.id) }, modifier = Modifier.testTag(KnowledgeTags.folderToggle(f.id))) {
                        Icon(
                            if (row.open) KnowledgeIcons.ChevronDown else KnowledgeIcons.ChevronRight,
                            contentDescription = stringResource(if (row.open) R.string.knowledge_closeFolder else R.string.knowledge_folderPage_showInside, name),
                        )
                    }
                }
            }
        }
        is TreeRow.Page -> Row(
            Modifier.fillMaxWidth()
                .clickable { actions.onOpenPage(row.page.id) }
                .testTag(KnowledgeTags.page(row.folderId, row.page.id))
                .padding(start = indent, end = 16.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(SharedIcons.Page, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
            Text(row.page.title.ifBlank { stringResource(R.string.knowledge_untitled) }, modifier = Modifier.padding(start = 12.dp))
        }
    }
}

@Composable
internal fun folderName(f: TreeFolder): String = when (f.kind) {
    FolderKind.PERSONAL_NOTES -> stringResource(R.string.knowledge_personalNotes)
    FolderKind.UNFILED -> stringResource(R.string.knowledge_unfiled)
    FolderKind.SHARED_WITH_ME -> stringResource(R.string.knowledge_sharedWithMe)
    FolderKind.FOLDER -> f.name
}

private fun LazyListScope.searchItems(search: SearchState, actions: KnowledgeHomeActions) {
    when {
        search.failed -> item(key = "s-failed") {
            ErrorState(stringResource(R.string.native_knowledge_searchFailed), onRetry = actions.onRetrySearch, testTag = KnowledgeTags.SEARCH_FAILED)
        }
        search.loading -> item(key = "s-loading") {
            Text(stringResource(R.string.knowledge_searching), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp).testTag(KnowledgeTags.SEARCH_RESULTS))
        }
        search.empty -> item(key = "s-empty") {
            Text(stringResource(R.string.knowledge_noResults), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp).testTag(KnowledgeTags.SEARCH_EMPTY))
        }
    }
    items(search.hits, key = { "h-" + KnowledgeSearch.key(it) }) { HitRow(it, actions) }
    items(search.trouble, key = { "st-${it.source}" }) { t ->
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.native_knowledge_sourceTrouble, sourceAppText(t.source)), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
            if (t.retryable) TextButton(onClick = { actions.onRetrySource(t.source) }, modifier = Modifier.testTag(KnowledgeTags.trouble(t.source))) { Text(stringResource(R.string.native_kit_retry)) }
        }
    }
    if (search.canLoadMore) {
        item(key = "s-more") {
            TextButton(onClick = actions.onLoadMore, enabled = !search.loadingMore, modifier = Modifier.padding(horizontal = 8.dp).testTag(KnowledgeTags.SEARCH_MORE)) { Text(stringResource(R.string.kernel_common_loadMore)) }
        }
    }
}

@Composable
private fun HitRow(hit: SearchKnowledgeDataHitsItem, actions: KnowledgeHomeActions) {
    val target = sh.liaison.core.knowledge.HitTarget.of(hit)
    ListRow(
        title = hit.title.ifBlank { stringResource(R.string.knowledge_untitled) },
        supporting = hit.snippet,
        overline = if (target is sh.liaison.core.knowledge.HitTarget.Remote) sourceAppText(hit.source) else null,
        leading = { Icon(if (target is sh.liaison.core.knowledge.HitTarget.Page) SharedIcons.Page else SharedIcons.Link, contentDescription = null) },
        onClick = {
            when (target) {
                is sh.liaison.core.knowledge.HitTarget.Page -> actions.onOpenPage(target.id)
                is sh.liaison.core.knowledge.HitTarget.SourceLink -> actions.onOpenSourceLink(target.id)
                is sh.liaison.core.knowledge.HitTarget.Remote -> target.url?.let(actions.onOpenRemote)
            }
        },
        testTag = KnowledgeTags.hit(hit.source, hit.sourceEntityId),
    )
}

/** A name for a new folder or page: a sheet with one field (a create, never a modal popup). */
@Composable
fun NameSheet(title: String, initial: String, submit: String, onDismiss: () -> Unit, onSubmit: (String) -> Unit) {
    var name by rememberSaveable { mutableStateOf(initial) }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(KnowledgeTags.NAME_SHEET)) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text(stringResource(R.string.knowledge_name)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag(KnowledgeTags.NAME_FIELD),
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = onDismiss, modifier = Modifier.testTag(KnowledgeTags.NAME_CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) }
                PrimaryButton(submit, { if (name.isNotBlank()) onSubmit(name.trim()) }, testTag = KnowledgeTags.NAME_SUBMIT)
            }
        }
    }
}

// ---- trash -----------------------------------------------------------------------------

class TrashActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onOpen: (String) -> Unit,
    val onRestore: (ListKnowledgeTrashDataItem) -> Unit,
    val onDelete: (ListKnowledgeTrashDataItem) -> Unit,
)

/** Trash (web `KnowledgeTrashView`): 30 days, Restore; Delete for good for an administrator, one confirm naming the page. */
@Composable
fun TrashScreen(state: TrashState, offline: Boolean, actions: TrashActions) {
    var confirm by remember { mutableStateOf<ListKnowledgeTrashDataItem?>(null) }
    val rows = state.rows
    KnowledgeScaffold(stringResource(R.string.knowledge_trash_title), KnowledgeTags.TRASH, offline, rows.stale, actions.onBack) {
        val list = rows.value
        when {
            list == null && rows.problem != null -> ErrorState(loadProblemText(rows.problem, R.string.knowledge_trash_loadFailed), onRetry = actions.onRetry, testTag = KnowledgeTags.TRASH_FAILED)
            list == null -> SkeletonRows(KnowledgeTags.TRASH_EMPTY + ".loading")
            else -> LazyColumn(Modifier.fillMaxSize()) {
                item(key = "intro") { Text(stringResource(R.string.knowledge_trash_intro), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
                if (list.isEmpty()) item(key = "empty") { EmptyState(stringResource(R.string.knowledge_trash_empty), icon = P3Icons.Delete, testTag = KnowledgeTags.TRASH_EMPTY) }
                items(list, key = { it.id }) { row ->
                    Column(Modifier.fillMaxWidth().testTag(KnowledgeTags.trashRow(row.id))) {
                        ListRow(
                            title = row.title.ifBlank { stringResource(R.string.knowledge_untitled) },
                            supporting = trashWhen(row),
                            meta = daysLeft(row),
                            onClick = { actions.onOpen(row.id) },
                            testTag = KnowledgeTags.trashRow(row.id) + ".open",
                        )
                        Row(Modifier.padding(start = 8.dp)) {
                            TextButton(onClick = { actions.onRestore(row) }, enabled = row.id !in state.busy, modifier = Modifier.testTag(KnowledgeTags.trashRestore(row.id))) { Text(stringResource(R.string.knowledge_trash_restore)) }
                            if (state.admin) {
                                TextButton(onClick = { confirm = row }, enabled = row.id !in state.busy, modifier = Modifier.testTag(KnowledgeTags.trashDelete(row.id))) { Text(stringResource(R.string.knowledge_trash_deleteForGood)) }
                            }
                        }
                        HorizontalDivider()
                    }
                }
            }
        }
    }
    confirm?.let { row ->
        LiaisonAlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text(stringResource(R.string.knowledge_trash_deleteConfirmTitle, row.title)) },
            text = { Text(stringResource(R.string.knowledge_trash_deleteConfirmBody)) },
            confirmButton = { TextButton(onClick = { confirm = null; actions.onDelete(row) }, modifier = Modifier.testTag(KnowledgeTags.TRASH_DELETE_CONFIRM)) { Text(stringResource(R.string.knowledge_trash_deleteForGood)) } },
            dismissButton = { TextButton(onClick = { confirm = null }, modifier = Modifier.testTag(KnowledgeTags.CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) } },
        )
    }
}

@Composable
private fun trashWhen(row: ListKnowledgeTrashDataItem): String {
    val at = row.trashedAt ?: return stringResource(R.string.knowledge_trash_archivedBefore, displayRelativeTime(row.archivedAt))
    val name = row.trashedByName
    return if (name.isNullOrBlank()) displayRelativeTime(at) else stringResource(R.string.knowledge_trash_byName, name, displayRelativeTime(at))
}

@Composable
private fun daysLeft(row: ListKnowledgeTrashDataItem): String {
    val d = row.daysLeft ?: return stringResource(R.string.knowledge_trash_kept)
    return when {
        d <= 0L -> stringResource(R.string.knowledge_trash_lastDay)
        else -> androidx.compose.ui.res.pluralStringResource(R.plurals.native_knowledge_daysLeft, d.toInt(), d.toInt())
    }
}

/** A whole screen that cannot be opened (404 / 403): what happened, and Close. */
@Composable
internal fun NoAccess(onClose: () -> Unit, testTag: String) {
    Column(Modifier.fillMaxSize()) {
        EmptyState(
            stringResource(R.string.knowledge_noAccess_title),
            body = stringResource(R.string.knowledge_noAccess_body),
            icon = SharedIcons.Lock,
            actionLabel = stringResource(R.string.knowledge_noAccess_close),
            onAction = onClose,
            testTag = testTag,
        )
    }
}

internal fun isNoAccess(p: KnowledgeProblem?) = p == KnowledgeProblem.NoAccess
