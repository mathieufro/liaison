// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.tickets

import sh.liaison.core.api.Timestamps
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.BottomAppBar
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.tickets.Ticket
import sh.liaison.core.tickets.TicketAttachment
import sh.liaison.core.tickets.TicketMessage
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.shell.LocalNow
import kotlinx.coroutines.launch
import sh.liaison.mobile.shell.LocalZone
import java.time.Instant
import sh.liaison.mobile.threads.fileSize
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.designsystem.LiaisonCard

/** A file of a message: open in a viewer, share out, save to the device (the system's save dialog), print. */
class TicketFileActions(
    val open: (TicketAttachment) -> Unit = {},
    val share: (TicketAttachment) -> Unit = {},
    val save: (TicketAttachment) -> Unit = {},
    val print: (TicketAttachment) -> Unit = {},
)

/** What the ticket screen does (the model's calls; tests pass no-ops). */
class TicketActions(
    /** Back to the list; null when the list shows beside the ticket (wide windows). */
    val onBack: (() -> Unit)? = {},
    val onRetry: () -> Unit = {},
    val onOlder: () -> Unit = {},
    val onCompose: (ComposerMode) -> Unit = {},
    val onSummary: (regenerate: Boolean) -> Unit = {},
    val onMore: () -> Unit = {},
    val onEditNote: (TicketMessage, String) -> Unit = { _, _ -> },
    val onDeleteNote: (TicketMessage) -> Unit = {},
    val onShowQuoted: (TicketMessage) -> Unit = {},
    val onDismissNotice: () -> Unit = {},
    val files: TicketFileActions = TicketFileActions(),
    /** The pending agent draft's card (the shared approval card), or null when none. */
    val draftCard: (@Composable (ListApprovalsDataItem) -> Unit)? = null,
)

/**
 * One ticket (charter app-tab:tickets:ticket): back to Tickets, the subject over its key and
 * Ticket actions; the header (subject, one chips row, requester and assignee as avatar chips,
 * the summary as one row); the conversation oldest first with Load more, each message with its
 * kind, author ("{User}'s agent" for an agent), To / Cc, body and files; a pending agent draft
 * as the approval card; read receipts; the apps' panels folded into one row; the pinned bar
 * Note / Reply / More, each only with its scope, which the stream sits above (never under).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TicketScreen(
    state: TicketScreenState,
    offline: Boolean,
    actions: TicketActions,
    myUserId: String? = null,
    draft: ListApprovalsDataItem? = null,
) {
    val t = state.ticket
    val list = rememberLazyListState()
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    var mapOpen by rememberSaveable { mutableStateOf(false) }
    val headerGone by remember { androidx.compose.runtime.derivedStateOf { list.firstVisibleItemIndex > 0 } }
    Scaffold(
        modifier = Modifier.testTag(TicketTags.TICKET),
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0.dp),
        topBar = {
            TopAppBar(
                // While the header (the key over the subject in large type) is in view the bar
                // stays bare; once it scrolls away the bar names the subject, the key under it (D35 #14).
                title = {
                    if (t == null) {
                        Text(stringResource(R.string.tickets_ticket))
                    } else if (headerGone) {
                        Column {
                            Text(
                                t.subject.ifBlank { stringResource(R.string.tickets_noSubject) },
                                maxLines = 1,
                                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                            )
                            Text(
                                "#${t.handle}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                            )
                        }
                    }
                },
                navigationIcon = {
                    actions.onBack?.let { back ->
                        IconButton(onClick = back, modifier = Modifier.testTag(AppTags.BACK)) {
                            Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_ticketBackToList))
                        }
                    }
                },
                actions = {
                    if (t != null && sh.liaison.core.tickets.ThreadMap.available(state.messages.size)) {
                        IconButton(onClick = { mapOpen = true }, modifier = Modifier.testTag(TicketTags.THREAD_MAP)) {
                            Icon(sh.liaison.mobile.ui.P3Icons.ThreadMap, contentDescription = stringResource(R.string.kernel_threadMap_open))
                        }
                    }
                    if (t != null) {
                        IconButton(onClick = actions.onMore, modifier = Modifier.testTag(TicketTags.ACTION_MORE + ".top")) {
                            Icon(sh.liaison.mobile.ui.P3Icons.More, contentDescription = stringResource(R.string.tickets_ticketActions))
                        }
                    }
                },
            )
        },
        // The Scaffold pads the stream by the bar's height: scrolled to the end, the last card's
        // buttons (an agent draft's Approve / Edit / Deny) sit above the bar, never under it.
        bottomBar = { if (t != null) ActionBar(state, actions) },
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
            if (offline) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            state.notice?.let { Notice(it, actions.onDismissNotice, TicketTags.TICKET_NOTICE) }
            when {
                t == null && state.gone -> ErrorState(
                    stringResource(R.string.tickets_thisTicketCanTBeOpened),
                    body = stringResource(R.string.tickets_itMayHaveBeenDeletedOr),
                    testTag = TicketTags.TICKET_GONE,
                )
                t == null && state.failed -> ErrorState(
                    stringResource(R.string.tickets_couldnTLoadThisTicket),
                    body = stringResource(R.string.tickets_somethingWentWrongWhileLoadingCheck),
                    onRetry = actions.onRetry,
                    testTag = TicketTags.TICKET_FAILED,
                )
                t == null -> Box(Modifier.fillMaxSize())
                else -> Stream(t, state, actions, myUserId, draft, list)
            }
        }
    }
    if (mapOpen && t != null) {
        ThreadMapSheet(state.messages, onClose = { mapOpen = false }) { id ->
            mapOpen = false
            val index = streamIndexOf(state, id)
            if (index >= 0) scope.launch { list.animateScrollToItem(index) }
        }
    }
}

/** Where message [id] sits in the stream: after the header and the "Load more" row. */
internal fun streamIndexOf(state: TicketScreenState, id: String): Int {
    val i = state.messages.indexOfFirst { it.id == id }
    if (i < 0) return -1
    val head = 1 + (if (state.olderCursor != null) 1 else 0) + (if (state.failed && state.messages.isEmpty()) 1 else 0)
    return head + i
}

/**
 * The thread map of a long conversation (web ThreadMapDrawer): "This conversation", how many
 * messages from when to when, then one row per message (who, a note tag, the day, its first
 * line); a row jumps to its message.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ThreadMapSheet(messages: List<TicketMessage>, onClose: () -> Unit, onJump: (String) -> Unit) {
    val zone = LocalZone.current ?: java.time.ZoneId.systemDefault()
    val locale = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
    val day = remember(locale) { java.time.format.DateTimeFormatter.ofPattern(android.text.format.DateFormat.getBestDateTimePattern(locale, "dMMM"), locale) }
    fun label(m: TicketMessage) = m.at?.let { Timestamps.epochMs(it)?.let { ms -> day.format(java.time.Instant.ofEpochMilli(ms).atZone(zone)) } }.orEmpty()
    sh.liaison.mobile.designsystem.LiaisonBottomSheet(onDismissRequest = onClose, modifier = Modifier.testTag(TicketTags.THREAD_MAP + ".sheet")) {
        LazyColumn(Modifier.fillMaxWidth()) {
            item(key = "title") {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(R.string.kernel_threadMap_drawerTitle), style = MaterialTheme.typography.titleMedium)
                    Text(
                        stringResource(R.string.kernel_threadMap_drawerSummary, messages.size, messages.firstOrNull()?.let(::label).orEmpty(), messages.lastOrNull()?.let(::label).orEmpty()),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            items(messages, key = { it.id }) { m ->
                val kind = sh.liaison.core.tickets.ThreadMap.kind(m)
                val bar = when (kind) {
                    sh.liaison.core.tickets.ThreadMap.Kind.OUT -> MaterialTheme.colorScheme.primary
                    sh.liaison.core.tickets.ThreadMap.Kind.NOTE -> MaterialTheme.colorScheme.tertiary
                    sh.liaison.core.tickets.ThreadMap.Kind.IN -> MaterialTheme.colorScheme.outline
                }
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { onJump(m.id) }.padding(horizontal = 16.dp, vertical = 8.dp).testTag(TicketTags.threadMapRow(m.id)),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(Modifier.width(4.dp).heightIn(min = 36.dp).background(bar, MaterialTheme.shapes.extraSmall))
                    Column(Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(messageAuthor(m), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f, fill = false))
                            if (kind == sh.liaison.core.tickets.ThreadMap.Kind.NOTE) {
                                Text(stringResource(R.string.kernel_threadMap_noteTag), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            Spacer(Modifier.weight(1f))
                            Text(label(m), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Text(
                            sh.liaison.core.tickets.ThreadMap.firstLine(m.textBody ?: m.snippet),
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 2,
                            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun Stream(t: Ticket, state: TicketScreenState, actions: TicketActions, myUserId: String?, draft: ListApprovalsDataItem?, list: androidx.compose.foundation.lazy.LazyListState) {
    // Opening with a pending agent draft lands on the end of the stream: its card, its buttons above the bar.
    LaunchedEffect(draft?.id) { if (draft != null) list.scrollToItem(Int.MAX_VALUE.coerceAtMost(list.layoutInfo.totalItemsCount.coerceAtLeast(1) - 1)) }
    // The header, then the conversation first; read receipts and the apps' panels (one
    // "3 apps" row) after it (D35 #7).
    LazyColumn(Modifier.fillMaxSize().testTag(TicketTags.STREAM), state = list) {
        item(key = "meta") {
            Column {
                Meta(t)
                Summary(t, state.summary, state.permissions.write || state.permissions.reply, actions.onSummary)
            }
        }
        if (state.olderCursor != null) {
            item(key = "older") {
                TextButton(onClick = actions.onOlder, enabled = !state.loadingOlder, modifier = Modifier.padding(horizontal = 16.dp).testTag(TicketTags.OLDER)) {
                    Text(stringResource(R.string.kernel_common_loadMore))
                }
            }
        }
        if (state.failed && state.messages.isEmpty()) {
            item(key = "streamFailed") {
                ErrorState(stringResource(R.string.tickets_failedToLoadTheConversation), onRetry = actions.onRetry, testTag = TicketTags.STREAM_FAILED)
            }
        }
        items(state.messages, key = { it.id }) { m -> MessageCard(m, actions, mine = m.isNote && m.createdBy != null && m.createdBy == myUserId) }
        if (draft != null && actions.draftCard != null) {
            item(key = "draft") { Box(Modifier.padding(16.dp).testTag(TicketTags.DRAFT)) { actions.draftCard.invoke(draft) } }
        }
        item(key = "readBy") { ReadBy(t) }
        item(key = "addonSlots") { sh.liaison.mobile.apphost.AddOnSlotCards("ticket:detail:panel", t.id, hostKey = "ticketId", collapsed = true) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Meta(t: Ticket) {
    val now = (LocalNow.current ?: java.time.Instant.now()).toEpochMilli()
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 8.dp).testTag(TicketTags.META), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text("#${t.handle}", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                t.subject.ifBlank { stringResource(R.string.tickets_noSubject) },
                style = MaterialTheme.typography.titleLarge.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold),
                modifier = Modifier.semantics { heading() },
            )
        }
        // One row of chips: the SLA when it runs late, the status with the web's dot, the
        // priority with its glyph (high and urgent in their colour), the category.
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val style = MaterialTheme.typography.labelMedium
            when (slaPill(t, now)) {
                SlaPill.BREACHED -> TicketChip(stringResource(R.string.kernel_ticketsSlaBreached), style, tone = sh.liaison.mobile.designsystem.ticketPriorityColor("urgent"))
                SlaPill.RISK -> TicketChip(stringResource(R.string.kernel_ticketPillSla), style, tone = sh.liaison.mobile.designsystem.ticketPriorityColor("high"))
                null -> Unit
            }
            TicketChip(statusLabel(t.status), style, dot = sh.liaison.mobile.designsystem.ticketStatusColor(t.status), tone = MaterialTheme.colorScheme.onSurface)
            TicketChip(
                priorityLabel(t.priority), style,
                tone = sh.liaison.mobile.designsystem.ticketPriorityColor(t.priority) ?: MaterialTheme.colorScheme.onSurface,
                glyph = sh.liaison.core.theme.BrandColours.TICKET_PRIORITY_GLYPH[t.priority],
            )
            t.categoryLabel?.let { TicketChip(it, style, tone = MaterialTheme.colorScheme.onSurface) }
            t.team?.let { TicketChip(it, style) }
        }
        // The people: who wrote in and who has it, as small avatar chips.
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            t.party?.let { party ->
                PersonChip(party, seed = t.contact?.id, label = stringResource(R.string.native_tickets_requesterLabel, party), testTag = TicketTags.REQUESTER)
            }
            val assignee = t.assigneeLabel
            if (assignee != null) {
                PersonChip(assignee, seed = t.assignee?.id ?: t.assignedTo, label = stringResource(R.string.native_tickets_assigneeLabel, assignee), testTag = TicketTags.ASSIGNEE)
            } else {
                Box(Modifier.testTag(TicketTags.ASSIGNEE)) { TicketChip(stringResource(R.string.kernel_ticketsUnassigned), MaterialTheme.typography.labelMedium) }
            }
        }
    }
}

/** A person on the ticket as a small chip: their avatar and name; TalkBack reads [label] ("Assignee: Lin Park"). */
@Composable
private fun PersonChip(name: String, seed: String?, label: String, testTag: String) {
    androidx.compose.material3.Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = MaterialTheme.colorScheme.onSurface,
        shape = MaterialTheme.shapes.small,
        modifier = Modifier.testTag(testTag).clearAndSetSemantics { contentDescription = label },
    ) {
        Row(Modifier.padding(start = 3.dp, end = 8.dp, top = 3.dp, bottom = 3.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            sh.liaison.mobile.designsystem.Avatar(name, size = 20.dp, seed = seed, testTag = "$testTag.avatar")
            Text(name, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
        }
    }
}

/**
 * The summary inside the header: one "Summarise" row until there is one (no card saying there
 * is none), then its text with Regenerate; a failure says so with Retry. Never a credit upsell.
 */
@Composable
private fun Summary(t: Ticket, summary: SummaryState, canRun: Boolean, onRun: (Boolean) -> Unit) {
    val text = t.summaryText?.takeIf { it.isNotBlank() }
    val failed = summary.failed || t.summaryStatus == "failed"
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 8.dp).testTag(TicketTags.SUMMARY)) {
        when {
            summary.running -> Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(sh.liaison.mobile.ui.P3Icons.Sparkles, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                Text(stringResource(R.string.tickets_generating), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            failed -> Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.tickets_failedToGenerateSummary), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                if (canRun) {
                    TextButton(onClick = { onRun(text != null) }, modifier = Modifier.testTag(TicketTags.SUMMARY_RUN)) { Text(stringResource(R.string.native_kit_retry)) }
                }
            }
            text != null -> LiaisonCard(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer)) {
                Column(Modifier.padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(sh.liaison.mobile.ui.P3Icons.Sparkles, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(18.dp))
                        Text(stringResource(R.string.tickets_summary), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                        if (canRun) {
                            TextButton(onClick = { onRun(true) }, modifier = Modifier.testTag(TicketTags.SUMMARY_RUN)) { Text(stringResource(R.string.native_tickets_regenerate)) }
                        }
                    }
                    Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(end = 8.dp))
                }
            }
            canRun -> androidx.compose.material3.OutlinedButton(onClick = { onRun(false) }, modifier = Modifier.testTag(TicketTags.SUMMARY_RUN)) {
                Icon(sh.liaison.mobile.ui.P3Icons.Sparkles, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.native_tickets_summarise))
            }
        }
    }
}

@Composable
private fun ReadBy(t: Ticket) {
    val text = if (t.readByCount > 0) {
        val names = t.readByRecent.mapNotNull { it.name }.joinToString(", ")
        if (names.isNotEmpty()) stringResource(R.string.native_tickets_readByNames, names) else stringResource(R.string.tickets_readByCount, t.readByCount)
    } else {
        stringResource(R.string.tickets_notYetReadByAnotherAgent)
    }
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag(TicketTags.READ_BY),
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MessageCard(m: TicketMessage, actions: TicketActions, mine: Boolean) {
    val zone = LocalZone.current ?: java.time.ZoneId.systemDefault()
    var editing by rememberSaveable(m.id) { mutableStateOf(false) }
    var confirmDelete by rememberSaveable(m.id) { mutableStateOf(false) }
    val container = if (m.isNote) MaterialTheme.colorScheme.tertiaryContainer else if (m.isInbound) MaterialTheme.colorScheme.surfaceContainerHigh else MaterialTheme.colorScheme.secondaryContainer
    LiaisonCard(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag(TicketTags.message(m.id)),
        colors = CardDefaults.cardColors(containerColor = container),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(messageKind(m), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(messageAuthor(m), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                m.at?.let { Text(messageStamp(it, LocalNow.current ?: Instant.now(), zone), style = MaterialTheme.typography.labelSmall) }
            }
            if (m.approverName != null && m.approverName != m.authorName) {
                Text(stringResource(R.string.native_tickets_approvedBy, sh.liaison.mobile.threads.agentDisplayName(m.approverName!!)), style = MaterialTheme.typography.labelSmall)
            }
            if (m.to.isNotEmpty()) Text(stringResource(R.string.native_tickets_toLine, m.to.joinToString(", ")), style = MaterialTheme.typography.bodySmall)
            if (m.cc.isNotEmpty()) Text(stringResource(R.string.native_tickets_ccLine, m.cc.joinToString(", ")), style = MaterialTheme.typography.bodySmall)
            if (m.isInbound && m.senderAuth != null && m.senderAuth != "pass") {
                Text(
                    stringResource(if (m.senderAuth == "fail") R.string.tickets_senderFailedVerification else R.string.tickets_senderUnverified),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            val body = m.textBody?.takeIf { it.isNotBlank() } ?: m.snippet.orEmpty()
            Text(body, style = MaterialTheme.typography.bodyMedium)
            if (!m.isNote) {
                TextButton(onClick = { actions.onShowQuoted(m) }, modifier = Modifier.testTag("${TicketTags.message(m.id)}.quoted")) {
                    Text(stringResource(R.string.native_tickets_showQuoted))
                }
            }
            for (a in m.attachments.filter { it.disposition != "inline" || it.contentId == null }) Attachment(a, actions.files)
            if (mine) {
                Row {
                    TextButton(onClick = { editing = true }, modifier = Modifier.testTag(TicketTags.noteEdit(m.id))) { Text(stringResource(R.string.native_tickets_editNote)) }
                    TextButton(onClick = { confirmDelete = true }, modifier = Modifier.testTag(TicketTags.noteDelete(m.id))) { Text(stringResource(R.string.native_tickets_deleteNote)) }
                }
            }
        }
    }
    if (editing) {
        var text by rememberSaveable(m.id + ".edit") { mutableStateOf(m.textBody.orEmpty()) }
        LiaisonBottomSheet(onDismissRequest = { editing = false }) {
            Column(Modifier.padding(16.dp).imePadding(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(stringResource(R.string.native_tickets_editNote), style = MaterialTheme.typography.titleMedium)
                OutlinedTextField(text, { text = it }, modifier = Modifier.fillMaxWidth().heightIn(min = 120.dp).testTag("${TicketTags.noteEdit(m.id)}.text"))
                PrimaryButton(stringResource(R.string.kernel_common_save), {
                    actions.onEditNote(m, text)
                    editing = false
                }, testTag = "${TicketTags.noteEdit(m.id)}.save")
            }
        }
    }
    if (confirmDelete) {
        LiaisonAlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(stringResource(R.string.native_tickets_deleteNote)) },
            text = { Text(stringResource(R.string.native_tickets_deleteNoteBody)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    actions.onDeleteNote(m)
                }, modifier = Modifier.testTag("${TicketTags.noteDelete(m.id)}.confirm")) { Text(stringResource(R.string.native_tickets_deleteNote)) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }, modifier = Modifier.testTag("${TicketTags.noteDelete(m.id)}.cancel")) { Text(stringResource(R.string.kernel_common_cancel)) } },
        )
    }
}

@Composable
private fun Attachment(a: TicketAttachment, files: TicketFileActions) {
    Column(Modifier.fillMaxWidth().testTag(TicketTags.attachment(a.id))) {
        Text(
            stringResource(R.string.native_tickets_fileActions, a.filename, fileSize(a.sizeBytes.toDouble())),
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.clickable { files.open(a) }.testTag("${TicketTags.attachment(a.id)}.name"),
        )
        Row {
            TextButton(onClick = { files.open(a) }, modifier = Modifier.testTag("${TicketTags.attachment(a.id)}.open")) { Text(stringResource(R.string.native_tickets_openFile)) }
            TextButton(onClick = { files.share(a) }, modifier = Modifier.testTag("${TicketTags.attachment(a.id)}.share")) { Text(stringResource(R.string.native_tickets_shareFile)) }
            TextButton(onClick = { files.save(a) }, modifier = Modifier.testTag("${TicketTags.attachment(a.id)}.save")) { Text(stringResource(R.string.native_sharedFiles_save)) }
            TextButton(onClick = { files.print(a) }, modifier = Modifier.testTag("${TicketTags.attachment(a.id)}.print")) { Text(stringResource(R.string.native_tickets_printFile)) }
        }
    }
}

/** The pinned bar: Note (write), Reply (reply), More; a gated two-approver reply says so here. */
@Composable
private fun ActionBar(state: TicketScreenState, actions: TicketActions) {
    Column(Modifier.testTag(TicketTags.ACTION_BAR)) {
        if (state.composer.awaitingSecond) {
            Text(
                stringResource(R.string.tickets_awaitingSecondApprover),
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp).testTag(TicketTags.AWAITING_SECOND),
            )
        }
        BottomAppBar {
            if (state.permissions.write) {
                TextButton(onClick = { actions.onCompose(ComposerMode.NOTE) }, modifier = Modifier.testTag(TicketTags.ACTION_NOTE)) { Text(stringResource(R.string.kernel_ticketNote)) }
            }
            if (state.permissions.reply) {
                TextButton(onClick = { actions.onCompose(ComposerMode.REPLY) }, modifier = Modifier.testTag(TicketTags.ACTION_REPLY)) { Text(stringResource(R.string.kernel_ticketReply)) }
            }
            Box(Modifier.weight(1f))
            TextButton(onClick = actions.onMore, modifier = Modifier.testTag(TicketTags.ACTION_MORE)) { Text(stringResource(R.string.kernel_ticketMore)) }
        }
    }
}

/** What the composer does. */
class ComposerActions(
    val onText: (String) -> Unit = {},
    val onMode: (ComposerMode) -> Unit = {},
    val onAddCc: (String) -> Boolean = { false },
    val onRemoveCc: (String) -> Unit = {},
    val onTemplates: () -> Unit = {},
    val onTemplate: (sh.liaison.core.tickets.ReplyTemplate) -> Unit = {},
    val onCamera: () -> Unit = {},
    val onPhotos: () -> Unit = {},
    val onFiles: () -> Unit = {},
    val onRemoveFile: (String) -> Unit = {},
    val onSend: () -> Unit = {},
    val onClose: () -> Unit = {},
    /** Dictation and the wand (inside the box, the recorder line in its place). */
    val assist: (@Composable (androidx.compose.ui.text.input.TextFieldValue, (androidx.compose.ui.text.input.TextFieldValue) -> Unit) -> sh.liaison.mobile.assist.AssistUi)? = null,
)

/**
 * The composer, a full-height sheet: Reply / Note, Cc ("Add Cc"), "Insert saved reply",
 * attachments with progress (a removed one is never sent), "Send reply" / "Add note". The
 * text stays when a send fails.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ComposerSheet(state: TicketScreenState, actions: ComposerActions) {
    val c = state.composer
    var cc by rememberSaveable { mutableStateOf("") }
    var ccInvalid by rememberSaveable { mutableStateOf(false) }
    var templatesOpen by rememberSaveable { mutableStateOf(false) }
    LiaisonBottomSheet(onDismissRequest = actions.onClose, modifier = Modifier.testTag(TicketTags.COMPOSER)) {
        Column(Modifier.fillMaxWidth().padding(16.dp).imePadding(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (state.permissions.reply) {
                    FilterChip(c.mode == ComposerMode.REPLY, { actions.onMode(ComposerMode.REPLY) }, { Text(stringResource(R.string.kernel_ticketReply)) }, modifier = Modifier.testTag("${TicketTags.COMPOSER}.mode.reply"))
                }
                if (state.permissions.write) {
                    FilterChip(c.mode == ComposerMode.NOTE, { actions.onMode(ComposerMode.NOTE) }, { Text(stringResource(R.string.kernel_ticketNote)) }, modifier = Modifier.testTag("${TicketTags.COMPOSER}.mode.note"))
                }
            }
            if (c.mode == ComposerMode.REPLY) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (address in c.cc) {
                        val remove = stringResource(R.string.native_tickets_removeAttachment, address)
                        androidx.compose.material3.InputChip(
                            selected = false,
                            onClick = { actions.onRemoveCc(address) },
                            label = { Text(address) },
                            trailingIcon = { androidx.compose.material3.Icon(sh.liaison.mobile.ui.P3Icons.Close, contentDescription = remove) },
                            modifier = Modifier.testTag("${TicketTags.COMPOSER_CC}.$address"),
                        )
                    }
                }
                OutlinedTextField(
                    value = cc,
                    onValueChange = {
                        cc = it
                        ccInvalid = false
                    },
                    label = { Text(stringResource(R.string.tickets_ccAdd)) },
                    placeholder = { Text(stringResource(R.string.tickets_ccPlaceholder)) },
                    singleLine = true,
                    isError = ccInvalid,
                    supportingText = if (ccInvalid) ({ Text(stringResource(R.string.tickets_ccInvalidAddress, cc)) }) else null,
                    trailingIcon = {
                        TextButton(onClick = {
                            if (actions.onAddCc(cc)) cc = "" else ccInvalid = true
                        }, modifier = Modifier.testTag("${TicketTags.COMPOSER_CC}.add")) { Text(stringResource(R.string.tickets_ccAdd)) }
                    },
                    modifier = Modifier.fillMaxWidth().testTag(TicketTags.COMPOSER_CC),
                )
            }
            for (f in c.files) {
                Column(Modifier.fillMaxWidth().testTag("${TicketTags.COMPOSER_ATTACH}.${f.localId}")) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            if (f.failed) stringResource(R.string.native_tickets_uploadFailed, f.name) else if (f.fileId == null) stringResource(R.string.native_tickets_uploading, f.name) else f.name,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = { actions.onRemoveFile(f.localId) }, modifier = Modifier.testTag("${TicketTags.COMPOSER_ATTACH}.${f.localId}.remove")) {
                            Text(stringResource(R.string.native_tickets_removeAttachment, f.name))
                        }
                    }
                    if (f.fileId == null && !f.failed) LinearProgressIndicator(progress = { f.progress }, modifier = Modifier.fillMaxWidth())
                }
            }
            c.error?.let {
                Text(
                    stringResource(if (it == TicketNotice.OFFLINE) R.string.native_tickets_offlineRefused else R.string.native_tickets_actionFailed),
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.testTag(TicketTags.COMPOSER_ERROR),
                )
            }
            if (c.mode == ComposerMode.REPLY) {
                TextButton(onClick = {
                    templatesOpen = true
                    actions.onTemplates()
                }, modifier = Modifier.testTag(TicketTags.COMPOSER_TEMPLATES)) { Text(stringResource(R.string.tickets_insertMacro)) }
            }
            var attachOpen by rememberSaveable { mutableStateOf(false) }
            // The field keeps its caret; the model's text wins when it changes (a saved reply).
            var field by remember { mutableStateOf(androidx.compose.ui.text.input.TextFieldValue(c.text, androidx.compose.ui.text.TextRange(c.text.length))) }
            LaunchedEffect(c.text) { if (field.text != c.text) field = androidx.compose.ui.text.input.TextFieldValue(c.text, androidx.compose.ui.text.TextRange(c.text.length)) }
            val onField: (androidx.compose.ui.text.input.TextFieldValue) -> Unit = {
                field = it
                if (it.text != c.text) actions.onText(it.text)
            }
            val assist = actions.assist?.invoke(field, onField)
            assist?.note?.invoke()
            val sendLabel = stringResource(if (c.mode == ComposerMode.REPLY) R.string.tickets_sendReply else R.string.tickets_addNote)
            val placeholder = stringResource(if (c.mode == ComposerMode.REPLY) R.string.tickets_replyToCustomer else R.string.tickets_internalNoteVisibleToAgentsOnly)
            sh.liaison.mobile.designsystem.ComposerBox(
                canSend = c.canSend,
                onSend = actions.onSend,
                sendDescription = sendLabel,
                sendTag = TicketTags.COMPOSER_SEND,
                modifier = Modifier.testTag(TicketTags.COMPOSER + sh.liaison.mobile.designsystem.COMPOSER_BOX_SUFFIX),
                leading = {
                    Box {
                        IconButton(onClick = { attachOpen = true }, modifier = Modifier.testTag(TicketTags.COMPOSER_ATTACH)) {
                            Icon(sh.liaison.mobile.designsystem.LiaisonIcons.Add, contentDescription = stringResource(R.string.native_kit_attach))
                        }
                        sh.liaison.mobile.designsystem.LiaisonDropdownMenu(expanded = attachOpen, onDismissRequest = { attachOpen = false }) {
                            androidx.compose.material3.DropdownMenuItem(
                                text = { Text(stringResource(R.string.native_conversation_camera)) },
                                onClick = { attachOpen = false; actions.onCamera() },
                                modifier = Modifier.testTag("${TicketTags.COMPOSER_ATTACH}.camera"),
                            )
                            androidx.compose.material3.DropdownMenuItem(
                                text = { Text(stringResource(R.string.native_conversation_photos)) },
                                onClick = { attachOpen = false; actions.onPhotos() },
                                modifier = Modifier.testTag("${TicketTags.COMPOSER_ATTACH}.photos"),
                            )
                            androidx.compose.material3.DropdownMenuItem(
                                text = { Text(stringResource(R.string.native_conversation_files)) },
                                onClick = { attachOpen = false; actions.onFiles() },
                                modifier = Modifier.testTag("${TicketTags.COMPOSER_ATTACH}.files"),
                            )
                        }
                    }
                },
                trailing = if (assist != null) ({ assist.buttons() }) else null,
                replacement = assist?.takeIf { it.replacesBox }?.line,
            ) { m ->
                sh.liaison.mobile.designsystem.ComposerTextField(field, onField, placeholder, m, testTag = TicketTags.COMPOSER_TEXT)
            }
        }
    }
    if (templatesOpen) {
        LiaisonBottomSheet(onDismissRequest = { templatesOpen = false }) {
            val list = state.templates
            Text(stringResource(R.string.tickets_insertMacro), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(16.dp))
            if (list != null && list.isEmpty()) Text(stringResource(R.string.tickets_noSavedMacros), modifier = Modifier.padding(16.dp))
            for (tpl in list.orEmpty()) {
                ListItem(
                    headlineContent = { Text(tpl.name) },
                    supportingContent = { Text(tpl.bodyText.take(140)) },
                    modifier = Modifier.fillMaxWidth().testTag(TicketTags.pick("template.${tpl.id}")).clickable {
                        actions.onTemplate(tpl)
                        templatesOpen = false
                    },
                )
                HorizontalDivider()
            }
        }
    }
}
