// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.sessions

import androidx.compose.foundation.clickable
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.AssistChip
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Card
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Surface
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import sh.liaison.mobile.designsystem.LiaisonIcons
import androidx.compose.material3.CardDefaults
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.shell.TabPage
import sh.liaison.mobile.shell.displayTime
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.ui.P3Icons

object SessionTags {
    const val LIST = "sessions.screen"
    const val LOADING = "sessions.loading"
    const val EMPTY = "sessions.empty"
    const val SCREEN = "session.screen"
    const val STOP = "session.stop"
    const val STOP_CONFIRM = "session.stop.confirm"
    const val STOP_CANCEL = "session.stop.cancel"
    const val MENU = "session.menu"
    const val MARK_DONE = "session.markDone"
    const val DETAILS = "session.details"
    const val TRANSCRIPT = "session.transcript"
    const val JUMP_LATEST = "session.jumpLatest"
    const val REFUSAL = "session.refusal"
    const val LOADING_ONE = "session.loading"
    const val FAILED = "session.failed"
    const val EMPTY_ONE = "session.empty"
    const val NEW = "sessions.new"
    const val NODE_LINE = "sessions.nodeLine"
    const val NO_NODE = "sessions.noNode"
    const val COMPOSER = "session.composer"
    const val COMPOSER_FIELD = "session.composer.field"
    const val COMPOSER_SEND = "session.composer.send"
    const val COMPOSER_ERROR = "session.composer.error"
    const val ANSWER_IN_CARD = "session.composer.answerInCard"
    const val LOAD_EARLIER = "session.loadEarlier"
    const val NO_SCREEN_LOCK = "session.noScreenLock"
    fun requestInput(id: String) = "session.request.$id.input"
    fun requestInputToggle(id: String) = "session.request.$id.input.toggle"
    fun requestScope(id: String) = "session.request.$id.scope"
    fun group(g: SessionGroup) = "sessions.group.${g.wire}"
    fun groupFailed(g: SessionGroup) = "sessions.group.${g.wire}.failed"
    fun groupMore(g: SessionGroup) = "sessions.group.${g.wire}.more"
    fun row(id: String) = "sessions.row.$id"
    fun tool(seq: Long) = "session.tool.$seq"
    fun request(id: String) = "session.request.$id"
    fun requestAction(id: String, action: String) = "session.request.$id.$action"
}

@Composable
private fun groupTitle(g: SessionGroup, rows: List<SessionRow>?): String =
    stringResource(
        when (g) {
            SessionGroup.NEEDS_YOU -> R.string.kernel_nodeSessions_list_needsYou
            SessionGroup.RUNNING -> if (!rows.isNullOrEmpty() && rows.all { it.status == "paused" }) R.string.kernel_nodeSessions_list_paused else R.string.kernel_nodeSessions_list_running
            SessionGroup.DONE -> R.string.kernel_nodeSessions_list_done
            SessionGroup.FAILED -> R.string.kernel_nodeSessions_list_failed
            SessionGroup.OLDER -> R.string.kernel_nodeSessions_list_older
        },
    )

@Composable
fun statusLabel(status: String): String =
    when (status) {
        "queued" -> stringResource(R.string.kernel_nodeSessions_status_queued)
        "running" -> stringResource(R.string.kernel_nodeSessions_status_running)
        "waiting" -> stringResource(R.string.kernel_nodeSessions_status_waiting)
        "paused" -> stringResource(R.string.kernel_nodeSessions_status_paused)
        "done" -> stringResource(R.string.kernel_nodeSessions_status_done)
        "stopped" -> stringResource(R.string.kernel_nodeSessions_status_stopped)
        "failed" -> stringResource(R.string.kernel_nodeSessions_status_failed)
        "needs_you" -> stringResource(R.string.kernel_nodeSessions_status_needs_you)
        else -> status
    }

@Composable
fun waitingLine(w: WaitingReason): String =
    when (w) {
        WaitingReason.Question -> stringResource(R.string.kernel_nodeSessions_card_waitingQuestion)
        WaitingReason.Plan -> stringResource(R.string.kernel_nodeSessions_card_waitingPlan)
        is WaitingReason.Permission -> stringResource(R.string.kernel_nodeSessions_card_waitingPermission, w.tool)
    }

/** "Studio Mac · Online, Laptop · Offline" (computers turned on), or "No computer yet". */
@Composable
fun nodeLine(nodes: List<ComputerNode>): String {
    val on = nodes.filter { it.enabled }
    if (on.isEmpty()) return stringResource(R.string.kernel_nodeSessions_empty_noNodeTitle)
    val online = stringResource(R.string.kernel_homeSidebar_online)
    val offline = stringResource(R.string.kernel_homeSidebar_offline)
    return on.joinToString(", ") { "${it.name} · ${if (it.online) online else offline}" }
}

/**
 * Sessions (charter tab:kernel:sessions): the user's own sessions in groups, each with its
 * own loading, failure and Load more; Older folded until opened; the user's computers in a
 * line above, and New session (D17). Importing a session stays on the desktop (G4).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionsScreen(
    groups: Map<SessionGroup, GroupState>,
    offline: Boolean,
    onOpen: (String) -> Unit,
    onRefresh: () -> Unit,
    onLoadMore: (SessionGroup) -> Unit,
    onOpenOlder: () -> Unit,
    onBack: (() -> Unit)?,
    nodes: List<ComputerNode>? = null,
    onNew: (() -> Unit)? = null,
) {
    var olderOpen by rememberSaveable { mutableStateOf(false) }
    TabPage(
        stringResource(R.string.kernel_nodeSessions_phone_back),
        offline,
        SessionTags.LIST,
        onBack = onBack,
        actions = {
            if (onNew != null) {
                IconButton(onClick = onNew, modifier = Modifier.testTag(SessionTags.NEW)) {
                    Icon(LiaisonIcons.Add, contentDescription = stringResource(R.string.kernel_nodeSessions_app_newSession))
                }
            }
        },
    ) {
        val main = groups.filterKeys { it != SessionGroup.OLDER }.values
        val loadingAll = main.all { !it.loaded && it.loading } || main.all { !it.loaded && !it.failed }
        val failedAll = main.all { it.failed && !it.loaded }
        val empty = main.all { it.loaded && it.rows.isNullOrEmpty() }
        val noNode = nodes != null && nodes.none { it.enabled }
        Column(Modifier.fillMaxSize()) {
        if (nodes != null) {
            Text(
                nodeLine(nodes),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(SessionTags.NODE_LINE),
            )
        }
        PullToRefreshBox(isRefreshing = main.any { it.loading && it.loaded }, onRefresh = onRefresh, modifier = Modifier.fillMaxWidth().weight(1f)) {
            when {
                failedAll -> ErrorState(stringResource(R.string.kernel_nodeSessions_list_error), onRetry = onRefresh, testTag = SessionTags.groupFailed(SessionGroup.RUNNING))
                loadingAll -> Text(
                    stringResource(R.string.kernel_nodeSessions_list_loading),
                    modifier = Modifier.padding(16.dp).testTag(SessionTags.LOADING),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                empty && noNode && groups.getValue(SessionGroup.OLDER).rows.isNullOrEmpty() && !olderOpen -> EmptyState(
                    title = stringResource(R.string.kernel_nodeSessions_empty_noNodeTitle),
                    body = stringResource(R.string.kernel_nodeSessions_empty_noNodeBody),
                    icon = P3Icons.Computer,
                    testTag = SessionTags.NO_NODE,
                )
                empty && groups.getValue(SessionGroup.OLDER).rows.isNullOrEmpty() && !olderOpen -> Column {
                    EmptyState(
                        title = stringResource(R.string.kernel_nodeSessions_empty_title),
                        body = stringResource(R.string.kernel_nodeSessions_empty_body) + "\n\n" + stringResource(R.string.kernel_nodeSessions_empty_example),
                        icon = P3Icons.Computer,
                        testTag = SessionTags.EMPTY,
                    )
                    OlderToggle(olderOpen) {
                        olderOpen = !olderOpen
                        if (olderOpen) onOpenOlder()
                    }
                }
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    for (g in listOf(SessionGroup.NEEDS_YOU, SessionGroup.RUNNING, SessionGroup.DONE, SessionGroup.FAILED)) {
                        group(g, groups.getValue(g), onOpen, onLoadMore, onRefresh, optional = g == SessionGroup.NEEDS_YOU || g == SessionGroup.FAILED)
                    }
                    item(key = "older-toggle") {
                        OlderToggle(olderOpen) {
                            olderOpen = !olderOpen
                            if (olderOpen) onOpenOlder()
                        }
                    }
                    if (olderOpen) {
                        val older = groups.getValue(SessionGroup.OLDER)
                        if (older.loaded && older.rows.isNullOrEmpty()) {
                            item(key = "older-empty") { Text(stringResource(R.string.kernel_nodeSessions_list_olderEmpty), modifier = Modifier.padding(16.dp)) }
                        } else {
                            group(SessionGroup.OLDER, older, onOpen, onLoadMore, onOpenOlder, optional = false, header = false)
                        }
                    }
                }
            }
        }
        }
    }
}

@Composable
private fun OlderToggle(open: Boolean, onToggle: () -> Unit) {
    TextButton(onClick = onToggle, modifier = Modifier.padding(horizontal = 8.dp).testTag(SessionTags.group(SessionGroup.OLDER))) {
        Text(stringResource(R.string.kernel_nodeSessions_list_older) + if (open) " ▴" else " ▾")
    }
}

private fun LazyListScope.group(
    g: SessionGroup,
    state: GroupState,
    onOpen: (String) -> Unit,
    onLoadMore: (SessionGroup) -> Unit,
    onRetry: () -> Unit,
    optional: Boolean,
    header: Boolean = true,
) {
    val rows = state.rows.orEmpty()
    if (optional && rows.isEmpty() && !state.failed) return
    if (header) {
        item(key = "h-${g.wire}") {
            SectionHeader("${groupTitle(g, state.rows)} · ${rows.size}", testTag = SessionTags.group(g))
        }
    }
    if (state.failed) {
        item(key = "f-${g.wire}") {
            Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.kernel_nodeSessions_list_error), modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = onRetry, modifier = Modifier.testTag(SessionTags.groupFailed(g))) { Text(stringResource(R.string.kernel_nodeSessions_list_retry)) }
            }
        }
    }
    items(rows, key = { "${g.wire}-${it.id}" }) { row -> SessionListRow(row, onOpen) }
    if (state.cursor != null) {
        item(key = "m-${g.wire}") {
            TextButton(onClick = { onLoadMore(g) }, enabled = !state.loading, modifier = Modifier.padding(horizontal = 8.dp).testTag(SessionTags.groupMore(g))) {
                Text(stringResource(R.string.kernel_nodeSessions_list_loadMore))
            }
        }
    }
}

@Composable
private fun SessionListRow(row: SessionRow, onOpen: (String) -> Unit) {
    val meta = listOfNotNull(row.folder, row.model.takeIf { it.isNotBlank() }, (row.endedAt ?: row.startedAt)?.let { displayTime(it) }).joinToString(" · ")
    ListRow(
        title = row.title,
        overline = statusLabel(row.status),
        supporting = listOfNotNull(meta.takeIf { it.isNotBlank() }, row.waiting?.let { waitingLine(it) }).joinToString("\n"),
        leading = { StatusDot(row.status) },
        onClick = { onOpen(row.id) },
        testTag = SessionTags.row(row.id),
    )
}

/** The one place a session's state has colour: a small dot (calm UI). */
@Composable
private fun StatusDot(status: String) {
    val color = when (status) {
        "running" -> MaterialTheme.colorScheme.primary
        "waiting", "needs_you" -> MaterialTheme.colorScheme.tertiary
        "failed" -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.outline
    }
    Icon(P3Icons.Dot, contentDescription = null, tint = color, modifier = Modifier.size(16.dp))
}

/** Everything the session screen does. */
class SessionActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onStop: () -> Unit,
    val onMarkDone: () -> Unit,
    val onPermission: (requestId: String, allow: Boolean, forSession: Boolean, label: String) -> Unit,
    val onPlan: (requestId: String, approve: Boolean, label: String) -> Unit,
    val onAnswer: (requestId: String, answers: Map<String, String>) -> Unit,
    val onSawLatest: () -> Unit,
    val onDismissRefusal: () -> Unit,
    val onDraft: (String) -> Unit = {},
    val onSend: () -> Unit = {},
    /** Reads the output before the oldest line held (a long session, SES-8). */
    val onLoadEarlier: () -> Unit = {},
    /** Dictation and the magic wand for the composer's field (null in previews and tests). */
    val assist: (@Composable (TextFieldValue, (TextFieldValue) -> Unit) -> Unit)? = null,
)

/**
 * One session (charter tab:kernel:session, D17): the chips row, the live transcript with
 * tool calls folded, request cards answered by the user's own tap, the steering composer,
 * Stop after a confirm, Mark done in the actions menu.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun SessionScreen(state: SessionState, offline: Boolean, actions: SessionActions, focusRequestId: String? = null) {
    var confirmStop by rememberSaveable { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    var details by rememberSaveable { mutableStateOf(false) }
    val s = state.session
    Scaffold(
        modifier = Modifier.testTag(SessionTags.SCREEN),
        topBar = {
            TopAppBar(
                title = { Text(s?.title ?: stringResource(R.string.kernel_nodeSessions_view_title)) },
                navigationIcon = {
                    IconButton(onClick = actions.onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                        Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_nodeSessions_phone_back))
                    }
                },
                actions = {
                    if (state.canStop) {
                        IconButton(onClick = { confirmStop = true }, enabled = !state.stopping, modifier = Modifier.testTag(SessionTags.STOP)) {
                            Icon(P3Icons.Stop, contentDescription = stringResource(R.string.kernel_nodeSessions_phone_stop))
                        }
                        Box {
                            IconButton(onClick = { menu = true }, modifier = Modifier.testTag(SessionTags.MENU)) {
                                Icon(P3Icons.More, contentDescription = stringResource(R.string.kernel_nodeSessions_phone_more))
                            }
                            LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.kernel_nodeSessions_header_markDone)) },
                                    onClick = {
                                        menu = false
                                        actions.onMarkDone()
                                    },
                                    enabled = !state.markingDone,
                                    modifier = Modifier.testTag(SessionTags.MARK_DONE),
                                )
                            }
                        }
                    }
                },
            )
        },
        bottomBar = { if (state.canSteer) SessionComposer(state, actions) },
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0.dp),
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            when {
                s == null && state.loading -> Text(stringResource(R.string.kernel_nodeSessions_view_loading), modifier = Modifier.padding(16.dp).testTag(SessionTags.LOADING_ONE))
                s == null || (state.failed && state.items.isEmpty()) -> ErrorState(stringResource(R.string.kernel_nodeSessions_view_error), onRetry = actions.onRetry, testTag = SessionTags.FAILED)
                else -> {
                    FlowRow(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        AssistChip(onClick = { details = !details }, label = { Text(statusLabel(s.status)) }, modifier = Modifier.testTag(SessionTags.DETAILS))
                        if (s.autonomy == "autonomous") Text(stringResource(R.string.kernel_nodeSessions_autonomy_autonomous), modifier = Modifier.padding(vertical = 12.dp), style = MaterialTheme.typography.labelLarge)
                        (s.folderName ?: s.repo)?.let { Text(it, modifier = Modifier.padding(vertical = 12.dp), style = MaterialTheme.typography.labelLarge) }
                        Text(s.model, modifier = Modifier.padding(vertical = 12.dp), style = MaterialTheme.typography.labelLarge)
                    }
                    if (details) Details(s)
                    s.waitingReason?.takeIf { s.status == "waiting" || s.status == "needs_you" }?.let {
                        Text(waitingLine(WaitingReason.of(it)), modifier = Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (state.noScreenLock) {
                        Text(
                            stringResource(R.string.native_sessions_auth_noScreenLock),
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag(SessionTags.NO_SCREEN_LOCK).semantics { liveRegion = LiveRegionMode.Polite },
                        )
                    }
                    state.refusal?.let { r ->
                        Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(r.ifBlank { stringResource(R.string.kernel_nodeSessions_confirm_unreachable) }, modifier = Modifier.weight(1f).testTag(SessionTags.REFUSAL), color = MaterialTheme.colorScheme.error)
                            TextButton(onClick = actions.onDismissRefusal, modifier = Modifier.testTag(SESSION_REFUSAL_DISMISS)) { Text(stringResource(R.string.native_kit_dismiss)) }
                        }
                    }
                    if (state.items.isEmpty()) {
                        EmptyState(stringResource(R.string.kernel_nodeSessions_view_empty), testTag = SessionTags.EMPTY_ONE)
                    } else {
                        TranscriptList(state, actions, focusRequestId)
                    }
                }
            }
        }
    }
    if (confirmStop) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmStop = false },
            title = { Text(stringResource(R.string.native_sessions_stopTitle)) },
            text = { Text(stringResource(R.string.native_sessions_stopBody)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmStop = false
                    actions.onStop()
                }, modifier = Modifier.testTag(SessionTags.STOP_CONFIRM)) { Text(stringResource(R.string.kernel_nodeSessions_steer_composer_stop)) }
            },
            dismissButton = {
                TextButton(onClick = { confirmStop = false }, modifier = Modifier.testTag(SessionTags.STOP_CANCEL)) { Text(stringResource(R.string.native_kit_cancel)) }
            },
        )
    }
}

private const val SESSION_REFUSAL_DISMISS = "session.refusal.dismiss"

/**
 * The steering composer (D17, web SessionComposer): a follow-up to the running session, or
 * the message that resumes an ended one, with dictation and the wand as in every composer.
 * A send that did not go keeps its text and says why.
 */
@Composable
private fun SessionComposer(state: SessionState, actions: SessionActions) {
    var field by remember { mutableStateOf(TextFieldValue(state.draft, TextRange(state.draft.length))) }
    // The model clears the draft once a send landed; text typed meanwhile stays.
    LaunchedEffect(state.draft) { if (field.text != state.draft) field = TextFieldValue(state.draft, TextRange(state.draft.length)) }
    val onValue: (TextFieldValue) -> Unit = {
        field = it
        actions.onDraft(it.text)
    }
    val placeholder = stringResource(
        when (state.composerHint) {
            ComposerHint.RUNNING -> R.string.kernel_nodeSessions_steer_composer_placeholder_running
            ComposerHint.WAITING -> R.string.kernel_nodeSessions_steer_composer_placeholder_waiting
            ComposerHint.WAITING_PERMISSION -> R.string.kernel_nodeSessions_steer_composer_placeholder_waitingPermission
            ComposerHint.WAITING_PLAN -> R.string.kernel_nodeSessions_steer_composer_placeholder_waitingPlan
            ComposerHint.QUEUED -> R.string.kernel_nodeSessions_steer_composer_placeholder_queued
            ComposerHint.ENDED -> R.string.kernel_nodeSessions_steer_composer_placeholder_ended
        },
    )
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, modifier = Modifier.fillMaxWidth().testTag(SessionTags.COMPOSER)) {
        Column(Modifier.windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime)).padding(horizontal = 8.dp, vertical = 6.dp)) {
            if (state.answerInCard) {
                Text(
                    stringResource(R.string.kernel_nodeSessions_steer_composer_answerInCard),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp).testTag(SessionTags.ANSWER_IN_CARD),
                )
            }
            state.sendError?.let { e ->
                val unreachable = stringResource(R.string.kernel_nodeSessions_confirm_unreachable)
                val text = when (e) {
                    SendError.Offline -> stringResource(R.string.kernel_nodeSessions_steer_composer_sendFailed, unreachable)
                    SendError.Lost -> stringResource(R.string.native_sessions_sendMaybe)
                    SendError.DrivenElsewhere -> stringResource(R.string.kernel_nodeSessions_steer_composer_drivenAsk_elsewhere)
                    is SendError.Refused -> stringResource(R.string.kernel_nodeSessions_steer_composer_sendFailed, e.message.ifBlank { unreachable })
                }
                Text(
                    text,
                    style = MaterialTheme.typography.labelMedium,
                    color = if (e == SendError.DrivenElsewhere) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp).testTag(SessionTags.COMPOSER_ERROR).semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            actions.assist?.invoke(field, onValue)
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                TextField(
                    value = field,
                    onValueChange = onValue,
                    placeholder = { Text(placeholder) },
                    maxLines = 6,
                    shape = MaterialTheme.shapes.large,
                    colors = TextFieldDefaults.colors(
                        focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                        unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                        focusedIndicatorColor = Color.Transparent,
                        unfocusedIndicatorColor = Color.Transparent,
                    ),
                    modifier = Modifier.weight(1f).testTag(SessionTags.COMPOSER_FIELD).semantics { contentDescription = placeholder },
                )
                FilledIconButton(
                    onClick = actions.onSend,
                    enabled = field.text.isNotBlank() && !state.sending,
                    modifier = Modifier.testTag(SessionTags.COMPOSER_SEND),
                ) {
                    Icon(LiaisonIcons.Send, contentDescription = stringResource(R.string.kernel_nodeSessions_steer_composer_send))
                }
            }
        }
    }
}

@Composable
private fun Details(s: sh.liaison.core.contract.ListNodeSessionsDataSessionsItem) {
    val lines = listOfNotNull(
        s.branch?.let { stringResource(R.string.kernel_nodeSessions_header_branch) + ": " + it },
        s.prUrl?.let { stringResource(R.string.kernel_nodeSessions_header_pr) + ": " + it },
        s.effort?.let { stringResource(R.string.kernel_nodeSessions_header_effort, it) },
        stringResource(R.string.kernel_nodeSessions_header_tokensInOut, s.tokensIn.toLong().toString(), s.tokensOut.toLong().toString()),
        s.startedAt?.let { displayTime(it) + (s.endedAt?.let { e -> " – " + displayTime(e) } ?: "") },
    )
    Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
        for (l in lines) Text(l, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun TranscriptList(state: SessionState, actions: SessionActions, focusRequestId: String?) {
    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val expanded = remember { mutableStateMapOf<Long, Boolean>() }
    val atEnd by remember { derivedStateOf { !list.canScrollForward } }
    // Follow new output only while the user is at the end; never jump while they read.
    // The Load earlier row, when shown, sits above the first line.
    val offset = if (state.hasEarlier) 1 else 0
    LaunchedEffect(state.items.size) {
        if (atEnd && state.items.isNotEmpty()) {
            list.scrollToItem(state.items.size - 1 + offset)
            actions.onSawLatest()
        }
    }
    LaunchedEffect(focusRequestId, state.items.isNotEmpty()) {
        val target = focusRequestId ?: state.items.firstOrNull { it is TranscriptItem.Request && it.pending }?.let { (it as TranscriptItem.Request).requestId }
        val index = state.items.indexOfFirst { it is TranscriptItem.Request && it.requestId == target }
        if (target != null && index >= 0) list.scrollToItem(index + offset)
    }
    LaunchedEffect(atEnd) { if (atEnd) actions.onSawLatest() }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize().testTag(SessionTags.TRANSCRIPT), state = list) {
            if (state.hasEarlier) {
                item(key = "earlier") {
                    SecondaryButton(
                        stringResource(R.string.kernel_nodeSessions_transcript_loadEarlier),
                        actions.onLoadEarlier,
                        enabled = !state.loadingEarlier,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                        testTag = SessionTags.LOAD_EARLIER,
                    )
                }
            }
            items(state.items, key = { it.seq }) { item -> TranscriptRow(item, state, actions, expanded) }
        }
        if (!atEnd) {
            val label = if (state.newSinceScroll > 0) stringResource(R.string.kernel_nodeSessions_transcript_jumpToLatestNew, state.newSinceScroll.toString()) else stringResource(R.string.kernel_nodeSessions_transcript_jumpToLatest)
            SecondaryButton(label, {
                scope.launch { list.animateScrollToItem((state.items.size - 1 + offset).coerceAtLeast(0)) }
                actions.onSawLatest()
            }, modifier = Modifier.align(Alignment.BottomCenter).padding(12.dp), testTag = SessionTags.JUMP_LATEST)
        }
    }
}

@Composable
private fun TranscriptRow(item: TranscriptItem, state: SessionState, actions: SessionActions, expanded: MutableMap<Long, Boolean>) {
    val pad = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)
    when (item) {
        is TranscriptItem.User -> Card(pad, colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer)) {
            Text(item.text, modifier = Modifier.padding(12.dp))
        }
        is TranscriptItem.Text -> Text(
            if (item.thinking) stringResource(R.string.kernel_nodeSessions_transcript_thinking) + ": " + item.text else item.text,
            modifier = pad,
            color = if (item.thinking) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
        )
        is TranscriptItem.Tool -> {
            val open = expanded[item.seq] == true
            val name = item.name.ifBlank { stringResource(R.string.kernel_nodeSessions_transcript_tool) }
            val line = listOf(name, item.argument).filter { it.isNotBlank() }.joinToString("  ")
            Column(
                pad.clickable { expanded[item.seq] = !open }.testTag(SessionTags.tool(item.seq)).semantics { contentDescription = line },
            ) {
                Text(
                    line,
                    style = MaterialTheme.typography.labelLarge,
                    color = if (item.failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (open) Text(item.result?.ifBlank { null } ?: stringResource(R.string.kernel_nodeSessions_transcript_noResult), style = MaterialTheme.typography.bodySmall)
            }
        }
        is TranscriptItem.Request -> RequestCard(item, state, actions)
        is TranscriptItem.Status -> Text(statusLabel(item.status) + item.reason.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty(), modifier = pad, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        is TranscriptItem.Result -> Card(pad) {
            Text(item.text, modifier = Modifier.padding(12.dp), color = if (item.isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RequestCard(item: TranscriptItem.Request, state: SessionState, actions: SessionActions) {
    val busy = item.requestId in state.answering
    Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(SessionTags.request(item.requestId))) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                stringResource(
                    when (item.kind) {
                        RequestKind.PERMISSION -> R.string.kernel_nodeSessions_request_permission
                        RequestKind.QUESTION -> R.string.kernel_nodeSessions_request_question
                        RequestKind.PLAN -> R.string.kernel_nodeSessions_request_plan
                    },
                ),
                style = MaterialTheme.typography.titleSmall,
            )
            if (item.kind == RequestKind.PERMISSION) Text(listOf(item.tool, item.argument).filter { it.isNotBlank() }.joinToString("  "), style = MaterialTheme.typography.bodyMedium)
            if (item.kind == RequestKind.PERMISSION && item.input.isNotBlank()) WholeInput(item)
            if (item.reason.isNotBlank()) Text(item.reason, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (item.kind == RequestKind.PLAN) Text(item.plan, style = MaterialTheme.typography.bodyMedium)
            if (!item.pending) {
                Text(decisionLine(item), style = MaterialTheme.typography.labelLarge, modifier = Modifier.testTag(SessionTags.requestAction(item.requestId, "decision")))
                return@Column
            }
            when (item.kind) {
                RequestKind.PERMISSION -> FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val once = stringResource(R.string.kernel_nodeSessions_request_allowOnce)
                    val session = stringResource(R.string.kernel_nodeSessions_request_allowSession)
                    val deny = stringResource(R.string.kernel_nodeSessions_request_deny)
                    PrimaryButton(once, { actions.onPermission(item.requestId, true, false, once) }, enabled = !busy, testTag = SessionTags.requestAction(item.requestId, "allowOnce"))
                    SecondaryButton(session, { actions.onPermission(item.requestId, true, true, session) }, enabled = !busy, testTag = SessionTags.requestAction(item.requestId, "allowSession"))
                    SecondaryButton(deny, { actions.onPermission(item.requestId, false, false, deny) }, enabled = !busy, testTag = SessionTags.requestAction(item.requestId, "deny"))
                }
                RequestKind.PLAN -> FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val approve = stringResource(R.string.kernel_nodeSessions_request_approvePlan)
                    val keep = stringResource(R.string.kernel_nodeSessions_request_keepPlanning)
                    PrimaryButton(approve, { actions.onPlan(item.requestId, true, approve) }, enabled = !busy, testTag = SessionTags.requestAction(item.requestId, "approve"))
                    SecondaryButton(keep, { actions.onPlan(item.requestId, false, keep) }, enabled = !busy, testTag = SessionTags.requestAction(item.requestId, "keepPlanning"))
                }
                RequestKind.QUESTION -> QuestionForm(item, busy, actions)
            }
            if (item.kind == RequestKind.PERMISSION) {
                Text(
                    sessionScopeLine(item.sessionScope),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag(SessionTags.requestScope(item.requestId)),
                )
            }
        }
    }
}

/** What "Allow for this session" lets run again without asking, as the computer remembers it. */
@Composable
private fun sessionScopeLine(scope: AllowScope): String =
    when (scope) {
        AllowScope.Command -> stringResource(R.string.kernel_nodeSessions_request_sessionScope_command)
        is AllowScope.Folder -> stringResource(R.string.kernel_nodeSessions_request_sessionScope_folder, scope.tool, scope.dir)
        is AllowScope.Host -> stringResource(R.string.kernel_nodeSessions_request_sessionScope_host, scope.host)
        AllowScope.Search -> stringResource(R.string.kernel_nodeSessions_request_sessionScope_search)
        AllowScope.Same -> stringResource(R.string.kernel_nodeSessions_request_sessionScope_same)
    }

/**
 * A permission's whole input before Allow (SES-5): monospace, every line, scrollable both
 * ways. Past [INPUT_LINES] lines it starts folded with Show all, which opens it (still
 * scrollable within a bounded height).
 */
@Composable
private fun WholeInput(item: TranscriptItem.Request) {
    var open by rememberSaveable(item.requestId) { mutableStateOf(false) }
    val lines = remember(item.input) { item.input.lines().size }
    val long = lines > INPUT_LINES
    Text(stringResource(R.string.kernel_nodeSessions_request_input), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHighest,
        shape = MaterialTheme.shapes.small,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Box(
            Modifier
                .heightIn(max = if (!long) 400.dp else if (open) 320.dp else 120.dp)
                .verticalScroll(rememberScrollState())
                .horizontalScroll(rememberScrollState())
                .padding(8.dp),
        ) {
            Text(
                item.input,
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                softWrap = false,
                modifier = Modifier.testTag(SessionTags.requestInput(item.requestId)),
            )
        }
    }
    if (long) {
        TextButton(onClick = { open = !open }, modifier = Modifier.testTag(SessionTags.requestInputToggle(item.requestId))) {
            Text(stringResource(if (open) R.string.kernel_nodeSessions_request_showLess else R.string.kernel_nodeSessions_request_showAll))
        }
    }
}

private const val INPUT_LINES = 6

/**
 * A question request (web RequestCard): one question with single-choice options answers on
 * the tap; otherwise each question gets its picks (several when multiSelect) and an Other
 * field, and Send is on once every question has an answer.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun QuestionForm(item: TranscriptItem.Request, busy: Boolean, actions: SessionActions) {
    val picked = remember(item.requestId) { mutableStateMapOf<String, List<String>>() }
    val other = remember(item.requestId) { mutableStateMapOf<String, String>() }
    val single = item.questions.size == 1 && !item.questions[0].multiSelect && item.questions[0].options.isNotEmpty()
    for ((qi, q) in item.questions.withIndex()) {
        Text(q.header?.let { "$it: " }.orEmpty() + q.question, style = MaterialTheme.typography.bodyMedium)
        if (q.options.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for ((oi, option) in q.options.withIndex()) {
                    val tag = SessionTags.requestAction(item.requestId, "q$qi.o$oi")
                    if (single) {
                        SecondaryButton(option, { actions.onAnswer(item.requestId, mapOf(q.question to option)) }, enabled = !busy, testTag = tag)
                    } else {
                        val on = option in picked[q.question].orEmpty()
                        androidx.compose.material3.FilterChip(
                            selected = on,
                            enabled = !busy,
                            onClick = {
                                val cur = picked[q.question].orEmpty()
                                picked[q.question] = when {
                                    q.multiSelect -> if (on) cur - option else cur + option
                                    on -> emptyList()
                                    else -> listOf(option)
                                }
                            },
                            label = { Text(option) },
                            modifier = Modifier.testTag(tag),
                        )
                    }
                }
            }
        }
        if (!single) {
            androidx.compose.material3.OutlinedTextField(
                value = other[q.question].orEmpty(),
                onValueChange = { other[q.question] = it },
                enabled = !busy,
                label = { Text(stringResource(R.string.kernel_nodeSessions_steer_question_other)) },
                placeholder = { Text(stringResource(R.string.kernel_nodeSessions_steer_question_otherPlaceholder)) },
                modifier = Modifier.fillMaxWidth().testTag(SessionTags.requestAction(item.requestId, "q$qi.other")),
            )
        }
    }
    if (!single) {
        val complete = item.questions.all { q -> picked[q.question].orEmpty().isNotEmpty() || other[q.question].orEmpty().isNotBlank() }
        PrimaryButton(
            stringResource(R.string.kernel_nodeSessions_steer_question_submit),
            {
                val answers = item.questions.associate { q ->
                    q.question to (picked[q.question].orEmpty() + listOfNotNull(other[q.question]?.trim()?.ifBlank { null })).joinToString(", ")
                }
                actions.onAnswer(item.requestId, answers)
            },
            enabled = !busy && complete,
            testTag = SessionTags.requestAction(item.requestId, "send"),
        )
    }
}

/** "Allowed once: Bash · ls", "Answered: Tests", … (web decisionLine); an unknown outcome reads as answered. */
@Composable
private fun decisionLine(item: TranscriptItem.Request): String {
    val q = item.questions.firstOrNull()
    val subject = when (item.kind) {
        RequestKind.QUESTION -> q?.header ?: q?.question.orEmpty()
        RequestKind.PLAN -> stringResource(R.string.kernel_nodeSessions_request_plan)
        RequestKind.PERMISSION -> listOf(item.tool, item.argument).filter { it.isNotBlank() }.joinToString(" · ")
    }
    return stringResource(
        when (item.outcome) {
            "allow" -> R.string.kernel_nodeSessions_view_decision_allow
            "allow_session" -> R.string.kernel_nodeSessions_view_decision_allow_session
            "deny" -> R.string.kernel_nodeSessions_view_decision_deny
            "expired" -> R.string.kernel_nodeSessions_view_decision_expired
            else -> R.string.kernel_nodeSessions_view_decision_answered
        },
        subject,
    )
}

/** The Work tab's root: the apps that come with Liaison, as native screens, and Sessions. */
@Composable
fun WorkScreen(offline: Boolean, onSessions: () -> Unit, onContacts: (() -> Unit)? = null, onTickets: (() -> Unit)? = null, onCalendar: (() -> Unit)? = null, onMail: (() -> Unit)? = null, onProjects: () -> Unit = {}, onKnowledge: (() -> Unit)? = null, onAgents: (() -> Unit)? = null, onDashboards: (() -> Unit)? = null, onHelp: (() -> Unit)? = null, hidden: List<String> = emptyList()) {
    TabPage(stringResource(R.string.kernel_phoneTabWork), offline, AppTags.WORK) {
        // Scrolls: in landscape or at large text sizes the rows run past the screen.
        Column(Modifier.fillMaxSize().verticalScroll(androidx.compose.foundation.rememberScrollState())) {
            if (onContacts != null && "contacts" !in hidden) {
                ListRow(
                    title = stringResource(R.string.kernel_nav_contacts),
                    leading = { sh.liaison.mobile.designsystem.AppGlyph("contacts", AppIcons.Person) },
                    onClick = onContacts,
                    testTag = WORK_CONTACTS,
                )
            }
            if (onTickets != null && "tickets" !in hidden) {
                ListRow(
                    title = stringResource(R.string.kernel_ticketsTitle),
                    leading = { sh.liaison.mobile.designsystem.AppGlyph("tickets", sh.liaison.mobile.designsystem.LiaisonIcons.Inbox) },
                    onClick = onTickets,
                    testTag = WORK_TICKETS,
                )
            }
            if (onMail != null && "mail" !in hidden) {
                ListRow(
                    title = stringResource(R.string.mail_mail2),
                    leading = { sh.liaison.mobile.designsystem.AppGlyph("mail", AppIcons.Mail) },
                    onClick = onMail,
                    testTag = sh.liaison.mobile.mail.MailTags.WORK_ROW,
                )
            }
            if (onCalendar != null && "calendar" !in hidden) {
                ListRow(
                    title = stringResource(R.string.native_calendar_title),
                    leading = { sh.liaison.mobile.designsystem.AppGlyph("calendar", sh.liaison.mobile.calendar.CalendarIcons.Event) },
                    onClick = onCalendar,
                    testTag = WORK_CALENDAR,
                )
            }
            if ("projects" !in hidden) ListRow(
                title = stringResource(R.string.projects_projects),
                leading = { sh.liaison.mobile.designsystem.AppGlyph("projects", AppIcons.Work) },
                onClick = onProjects,
                testTag = sh.liaison.mobile.projects.ProjectTags.WORK_ROW,
            )
            if (onDashboards != null && "dashboards" !in hidden) {
                ListRow(
                    title = stringResource(R.string.kernel_nav_dashboards),
                    leading = { sh.liaison.mobile.designsystem.AppGlyph("dashboards", sh.liaison.mobile.dashboards.DashIcons.Chart) },
                    onClick = onDashboards,
                    testTag = sh.liaison.mobile.dashboards.DashTags.WORK_ROW,
                )
            }
            if (onAgents != null && "agents" !in hidden) {
                ListRow(
                    title = stringResource(R.string.kernel_nav_agents),
                    leading = { sh.liaison.mobile.designsystem.AppGlyph("agents", P3Icons.Wand) },
                    onClick = onAgents,
                    testTag = sh.liaison.mobile.agents.AgentTags.WORK_ROW,
                )
            }
            if (onKnowledge != null && "knowledge" !in hidden) {
                ListRow(
                    title = stringResource(R.string.knowledge_knowledge),
                    leading = { sh.liaison.mobile.designsystem.AppGlyph("knowledge", sh.liaison.mobile.shared.SharedIcons.Page) },
                    onClick = onKnowledge,
                    testTag = sh.liaison.mobile.knowledge.KnowledgeTags.WORK_ROW,
                )
            }
            if ("sessions" !in hidden) ListRow(
                title = stringResource(R.string.kernel_nodeSessions_phone_back),
                leading = { sh.liaison.mobile.designsystem.AppGlyph("sessions", P3Icons.Computer) },
                onClick = onSessions,
                testTag = WORK_SESSIONS,
            )
            // The user docs (tab:kernel:help), as the web phone's Work screen opens them.
            if (onHelp != null) {
                ListRow(
                    title = stringResource(R.string.kernel_help_title),
                    leading = { sh.liaison.mobile.designsystem.AppGlyph("help", sh.liaison.mobile.shared.SharedIcons.Page) },
                    onClick = onHelp,
                    testTag = sh.liaison.mobile.help.HelpTags.WORK_ROW,
                )
            }
        }
    }
}

const val WORK_SESSIONS = "work.row.sessions"
const val WORK_CONTACTS = "work.row.contacts"
const val WORK_TICKETS = "work.row.tickets"
const val WORK_CALENDAR = "work.row.calendar"
