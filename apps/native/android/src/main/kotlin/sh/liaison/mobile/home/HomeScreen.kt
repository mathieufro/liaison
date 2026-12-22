// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.material3.CardDefaults
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import sh.liaison.mobile.threads.agentDisplayName
import androidx.compose.ui.unit.dp
import sh.liaison.core.approvals.SummaryLines
import sh.liaison.mobile.R
import sh.liaison.mobile.agent.rememberSummaryTimes
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.designsystem.ApprovalCard
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.designsystem.Toast
import sh.liaison.mobile.shell.TabPage
import sh.liaison.mobile.shell.appDisplayName
import sh.liaison.mobile.shell.displayRelativeTime
import sh.liaison.mobile.shell.displayTime
import sh.liaison.mobile.ui.P3Icons
import sh.liaison.mobile.designsystem.LiaisonHaptics
import sh.liaison.mobile.designsystem.LiaisonCard

/** Test tags of Home. */
object HomeTags {
    const val SCREEN = "home.screen"
    const val STATUS = "home.status"
    const val MARK_ALL = "home.markAll"
    const val BRIEF = "home.brief"
    const val BRIEF_OPEN = "home.brief.open"
    const val BRIEF_SET_UP = "home.brief.setUp"
    const val FEED_FAILED = "home.feedFailed"
    const val ALL_CLEAR = "home.allClear"
    const val EVERYTHING_FOR_NOW = "home.everythingForNow"
    const val NOTICE = "home.notice"
    const val LIST = "home.list"
    fun chip(slice: HomeSlice) = "home.chip.${slice.name.lowercase()}"
    const val TODAY_CHIP = "home.chip.today"
    const val TODAY = "home.today"
    const val OPEN_CALENDAR = "home.today.openCalendar"
    fun todayRow(key: String) = "home.today.$key"
    fun row(id: String) = "home.row.$id"
    fun rowMenu(id: String) = "home.row.$id.menu"
    fun rowMarkRead(id: String) = "home.row.$id.markRead"
    fun decision(id: String) = "home.decision.$id"
    fun run(key: String) = "home.run.$key"
    fun runToggle(key: String) = "home.run.$key.toggle"
    fun sourceFailed(app: String) = "home.sourceFailed.$app"
}

/** Home's Today section: the next events of the day, each opening the event, then Open calendar. */
@Composable
private fun TodaySection(items: List<sh.liaison.core.calendar.TodayItem>, zone: String, actions: HomeActions) {
    androidx.compose.foundation.layout.Column(Modifier.testTag(HomeTags.TODAY)) {
        for (item in items) {
            val o = item.occurrence
            sh.liaison.mobile.designsystem.ListRow(
                title = o.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.calendar_untitledEvent),
                overline = sh.liaison.mobile.calendar.occurrenceTime(o, zone),
                onClick = { actions.onOpenEvent(o.linkId) },
                testTag = HomeTags.todayRow(o.key),
            )
        }
        TextButton(onClick = actions.onOpenCalendar, modifier = Modifier.padding(horizontal = 8.dp).testTag(HomeTags.OPEN_CALENDAR)) {
            Text(stringResource(R.string.native_calendar_openCalendar))
        }
    }
}

/** The hour Home greets by; screenshot tests pin it so goldens do not depend on the clock. */
val LocalGreetingHour = staticCompositionLocalOf<Int?> { null }

/** Everything Home's screen does, wired by the shell. */
class HomeActions(
    val onOpen: (AttentionRow) -> Unit,
    val onRefresh: () -> Unit,
    val onSelect: (HomeSlice) -> Unit,
    val onMarkAll: () -> Unit,
    val onMarkRead: (AttentionRow) -> Unit,
    val onUndo: () -> Unit,
    val onDismissNotice: () -> Unit,
    val onDecide: (AttentionRow, Boolean) -> Unit,
    /** Edit opens the approval as a pushed screen (never a dialog). */
    val onEditDecision: (AttentionRow) -> Unit,
    val onOpenBrief: (String) -> Unit,
    val onSetUpBrief: () -> Unit,
    /** Today's event rows open the event with the calendar underneath (its link id). */
    val onOpenEvent: (String) -> Unit = {},
    val onOpenCalendar: () -> Unit = {},
)

@Composable
private fun greeting(firstName: String?): String {
    val hour = LocalGreetingHour.current ?: java.time.LocalTime.now().hour
    val hello = stringResource(
        when {
            hour < 12 -> R.string.kernel_homeGreetingMorning
            hour < 18 -> R.string.kernel_homeGreetingAfternoon
            else -> R.string.kernel_homeGreetingEvening
        },
    )
    return "$hello, ${firstName?.takeIf { it.isNotBlank() } ?: stringResource(R.string.kernel_homeGreetingFallbackName)}"
}

/** An app's name as its rows' overline: the app id, capitalised (the catalogue's own label lands with P6). */
/**
 * Home (charter tab:kernel:home): the greeting, the live status line, the section chips,
 * the brief, Needs you with the decision cards, then mentions, queues and agents. Mark
 * all as read reads the selected slice and never a decision; the notice offers Undo.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun HomeFeedScreen(
    feed: ListState<AttentionRow>,
    sections: HomeSections,
    ui: HomeUi,
    sourceErrors: List<String>,
    firstName: String?,
    offline: Boolean,
    actions: HomeActions,
    /** Today's events still to come (null: the calendar is not available; no chip). */
    today: List<sh.liaison.core.calendar.TodayItem>? = null,
    todayZone: String = sh.liaison.core.calendar.TimeZones.UTC,
    /** The decision queue above Needs you (the approvals waiting on this person); null: none. */
    decisionQueue: (@Composable () -> Unit)? = null,
) {
    val listState = rememberLazyListState()
    var todayOpen by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableStateOf(false) }
    TabPage(greeting(firstName), offline, HomeTags.SCREEN) {
        PullToRefreshBox(isRefreshing = feed.loading && feed.items != null, onRefresh = actions.onRefresh, modifier = Modifier.fillMaxSize()) {
            val failedEmpty = feed.items == null && feed.failed
            LazyColumn(Modifier.fillMaxSize().testTag(HomeTags.LIST), state = listState) {
                item(key = "status") { StatusLine(sections, ui, hasFeed = feed.items != null) }
                item(key = "chips") {
                    FlowRow(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (slice in HomeSlice.entries) {
                            if (!sections.has(slice) && ui.slice != slice) continue
                            FilterChip(
                                selected = ui.slice == slice,
                                onClick = {
                                    if (ui.slice != slice) LiaisonHaptics.play(LiaisonHaptics.Kind.SELECTION)
                                    actions.onSelect(slice)
                                },
                                label = { Text(sliceLabel(slice)) },
                                modifier = Modifier.testTag(HomeTags.chip(slice)),
                            )
                        }
                        // Today: lit only when the calendars hold something left today; it adds no count.
                        if (!today.isNullOrEmpty() || todayOpen) {
                            FilterChip(
                                selected = todayOpen,
                                onClick = { todayOpen = !todayOpen },
                                label = { Text(stringResource(R.string.calendar_today)) },
                                modifier = Modifier.testTag(HomeTags.TODAY_CHIP),
                            )
                        }
                    }
                }
                if (todayOpen) {
                    item(key = "today") { TodaySection(today.orEmpty(), todayZone, actions) }
                }
                if (sections.readable(ui.slice).isNotEmpty()) {
                    item(key = "markAll") {
                        TextButton(onClick = actions.onMarkAll, modifier = Modifier.padding(horizontal = 8.dp).testTag(HomeTags.MARK_ALL)) {
                            Text(stringResource(R.string.kernel_homeReadAll_button))
                        }
                    }
                }
                if (ui.slice == null) item(key = "brief") { BriefCard(ui.brief, actions) }
                for (app in sourceErrors) {
                    item(key = "sourceFailed-$app") {
                        Text(
                            stringResource(R.string.kernel_homeDecisions_sourceFailedTitle, appDisplayName(app)),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag(HomeTags.sourceFailed(app)),
                        )
                    }
                }
                when {
                    failedEmpty -> item(key = "failed") {
                        ErrorState(
                            stringResource(R.string.kernel_homeDecisions_feedFailedTitle),
                            body = stringResource(R.string.kernel_homeDecisions_feedFailedBody),
                            onRetry = actions.onRefresh,
                            testTag = HomeTags.FEED_FAILED,
                        )
                    }
                    feed.items == null -> Unit
                    sections.isEmpty -> item(key = "clear") {
                        EmptyState(stringResource(R.string.kernel_allClear), testTag = HomeTags.ALL_CLEAR)
                    }
                    else -> feedSections(sections, ui, actions, decisionQueue)
                }
            }
            val notice = ui.notice
            if (notice != null) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
                    Toast(
                        message = noticeText(notice),
                        actionLabel = if (notice.undoEventIds.isNotEmpty()) stringResource(R.string.kernel_homeReadAll_undo) else null,
                        onAction = if (notice.undoEventIds.isNotEmpty()) actions.onUndo else null,
                        onDismiss = actions.onDismissNotice,
                        testTag = HomeTags.NOTICE,
                    )
                }
            }
        }
    }
}

@Composable
private fun StatusLine(sections: HomeSections, ui: HomeUi, hasFeed: Boolean) {
    if (!hasFeed) return
    val n = sections.needsCount
    // Whole sentences from the catalogue, so every language orders its own words.
    val status = when {
        n > 0 -> pluralStringResource(R.plurals.native_home_statusNeeds, n, n)
        sections.isEmpty -> stringResource(R.string.kernel_homeStatusNothingUrgent)
        else -> stringResource(R.string.native_home_statusNothingOther)
    }
    val line = ui.updatedAt?.let { stringResource(R.string.native_home_statusUpdated, status, displayTime(it)) } ?: status
    Text(
        line,
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag(HomeTags.STATUS),
    )
}

@Composable
private fun sliceLabel(slice: HomeSlice): String =
    stringResource(
        when (slice) {
            HomeSlice.NEEDS_YOU -> R.string.kernel_homeSidebar_needsYou
            HomeSlice.MENTIONS -> R.string.kernel_chatsFilterMentions
            HomeSlice.QUEUES -> R.string.kernel_homeSidebar_queuesChip
            HomeSlice.AGENTS -> R.string.kernel_homeSidebar_agents
        },
    )

@Composable
private fun noticeText(n: HomeNotice): String =
    when (n.kind) {
        HomeNotice.Kind.MARKED -> {
            val done = stringResource(if (n.count == 1) R.string.kernel_homeReadAll_doneOne else R.string.kernel_homeReadAll_doneMany, n.count.toString())
            if (n.decisionsLeft > 0) {
                done + " " + stringResource(if (n.decisionsLeft == 1) R.string.kernel_homeReadAll_decisionsLeftOne else R.string.kernel_homeReadAll_decisionsLeftMany, n.decisionsLeft.toString())
            } else {
                done
            }
        }
        HomeNotice.Kind.NONE_LEFT -> {
            val none = stringResource(R.string.kernel_homeReadAll_noneLeft)
            if (n.decisionsLeft > 0) none + " " + stringResource(if (n.decisionsLeft == 1) R.string.kernel_homeReadAll_decisionsLeftOne else R.string.kernel_homeReadAll_decisionsLeftMany, n.decisionsLeft.toString()) else none
        }
        HomeNotice.Kind.MARK_FAILED -> stringResource(R.string.kernel_homeReadAll_failed)
        HomeNotice.Kind.APPROVED -> stringResource(R.string.kernel_approvalsUi_status_approved)
        HomeNotice.Kind.DENIED -> stringResource(R.string.kernel_approvalsUi_status_denied)
        HomeNotice.Kind.DECIDE_FAILED -> stringResource(R.string.native_home_decideFailed)
    }

@Composable
private fun BriefCard(brief: HomeBrief, actions: HomeActions) {
    if (brief == HomeBrief.Unknown) return
    LiaisonCard(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(HomeTags.BRIEF),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.kernel_homeDecisions_briefTitle), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                if (brief is HomeBrief.Ready) Text(displayTime(brief.at), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            when (brief) {
                is HomeBrief.Ready -> {
                    Text(brief.text.take(BRIEF_CHARS) + if (brief.text.length > BRIEF_CHARS) "…" else "", style = MaterialTheme.typography.bodyMedium)
                    TextButton(onClick = { actions.onOpenBrief(brief.threadId) }, modifier = Modifier.testTag(HomeTags.BRIEF_OPEN)) {
                        Text(stringResource(R.string.kernel_homeDecisions_briefOpen))
                    }
                }
                else -> {
                    Text(stringResource(R.string.kernel_homeDecisions_briefNone), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    TextButton(onClick = actions.onSetUpBrief, modifier = Modifier.testTag(HomeTags.BRIEF_SET_UP)) {
                        Text(stringResource(R.string.kernel_homeDecisions_briefSetUp))
                    }
                }
            }
        }
    }
}

private const val BRIEF_CHARS = 600

private fun LazyListScope.feedSections(
    sections: HomeSections,
    ui: HomeUi,
    actions: HomeActions,
    decisionQueue: (@Composable () -> Unit)?,
) {
    val slice = ui.slice
    if (slice == null || slice == HomeSlice.NEEDS_YOU) {
        if (decisionQueue != null) item(key = "decisionQueue") { decisionQueue() }
        item(key = "h-needs") { SectionHeader(stringResource(R.string.kernel_homeDecisions_needsYouTitle)) }
        if (sections.needsCount == 0) {
            item(key = "everything") {
                Text(
                    stringResource(R.string.kernel_homeDecisions_everythingForNow),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag(HomeTags.EVERYTHING_FOR_NOW),
                )
            }
        }
        for (run in sections.decisionRuns()) {
            val group = run.group
            if (group == null) {
                item(key = "d-" + run.rows.single().id) { DecisionRow(run.rows.single(), ui, actions) }
            } else {
                item(key = "run-" + group.key) { RunRows(group, run.rows, ui, actions) }
            }
        }
        items(sections.alerts, key = { it.id }) { row -> FeedRow(row, actions) }
    }
    if ((slice == null || slice == HomeSlice.MENTIONS) && sections.mentions.isNotEmpty()) {
        item(key = "h-mentions") { SectionHeader(stringResource(R.string.kernel_chatsFilterMentions)) }
        items(sections.mentions, key = { it.id }) { row -> FeedRow(row, actions) }
    }
    if ((slice == null || slice == HomeSlice.QUEUES) && sections.queues.isNotEmpty()) {
        item(key = "h-queues") { SectionHeader(stringResource(R.string.kernel_homeSidebar_yourQueues)) }
        for (queue in sections.queues) {
            items(queue.rows, key = { it.id }) { row -> FeedRow(row, actions) }
        }
    }
    if ((slice == null || slice == HomeSlice.AGENTS) && sections.agents.isNotEmpty()) {
        item(key = "h-agents") { SectionHeader(stringResource(R.string.kernel_homeSidebar_agents)) }
        items(sections.agents, key = { it.id }) { row -> FeedRow(row, actions) }
    }
}

/**
 * An approval run as one row (web ApprovalRunGroupRow): "N approvals from {name}" and why,
 * with Show all / Hide opening its cards in place; each card stays its own decision.
 */
@Composable
private fun RunRows(group: sh.liaison.mobile.app.RunGroup, rows: List<AttentionRow>, ui: HomeUi, actions: HomeActions) {
    var open by rememberSaveable(group.key) { mutableStateOf(false) }
    val count = rows.size
    val title = when {
        group.basis == "batch" -> stringResource(R.string.kernel_approvalRunGroup_batchTitleNoAction, count.toString())
        group.label != null -> stringResource(R.string.kernel_approvalRunGroup_title, count.toString(), group.label)
        else -> stringResource(R.string.kernel_approvalRunGroup_titleNoName, count.toString())
    }
    Column(Modifier.fillMaxWidth().testTag(HomeTags.run(group.key))) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleSmall)
                Text(
                    stringResource(if (group.basis == "batch") R.string.kernel_approvalRunGroup_batchWhy else R.string.kernel_approvalRunGroup_why),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            TextButton(onClick = { open = !open }, modifier = Modifier.testTag(HomeTags.runToggle(group.key))) {
                Text(stringResource(if (open) R.string.kernel_approvalRunGroup_hide else R.string.kernel_approvalRunGroup_show))
            }
        }
        if (open) rows.forEach { DecisionRow(it, ui, actions) }
    }
}

/** An approval as the shared card: Approve, Edit, Deny (Deny asks once). */
@Composable
private fun DecisionRow(row: AttentionRow, ui: HomeUi, actions: HomeActions) {
    val decision = row.decision
    val detail = decision?.let { ui.details[it.approvalId] }
    val canApprove = decision != null && (decision.payloadHash != null || detail != null)
    val times = rememberSummaryTimes()
    if (decision == null) {
        // An access request or a run waiting on the user: opened, decided on its own screen.
        FeedRow(row, actions, menu = false)
        return
    }
    ApprovalCard(
        title = detail?.title ?: row.title,
        agentName = detail?.agentName?.let { agentDisplayName(it) } ?: appDisplayName(row.app),
        summary = detail?.summary?.let { SummaryLines.localTimes(it, times) },
        onApprove = { actions.onDecide(row, true) },
        onDeny = { actions.onDecide(row, false) },
        onEdit = { actions.onEditDecision(row) },
        enabled = canApprove && decision.approvalId !in ui.deciding,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
        testTag = HomeTags.decision(row.id),
    )
}

/** A feed row: tap opens it (and reads it); its menu marks it read. */
@Composable
internal fun FeedRow(row: AttentionRow, actions: HomeActions, menu: Boolean = true) {
    var open by remember { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        ListRow(
            title = row.title,
            overline = appDisplayName(row.app),
            meta = displayRelativeTime(row.occurredAt),
            onClick = { actions.onOpen(row) },
            testTag = HomeTags.row(row.id),
            modifier = Modifier.weight(1f),
        )
        if (menu) {
            Box {
                IconButton(onClick = { open = true }, modifier = Modifier.testTag(HomeTags.rowMenu(row.id))) {
                    Icon(P3Icons.More, contentDescription = stringResource(R.string.native_home_rowActions))
                }
                LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.kernel_homeRowMarkAsRead)) },
                        onClick = {
                            open = false
                            actions.onMarkRead(row)
                        },
                        modifier = Modifier.testTag(HomeTags.rowMarkRead(row.id)),
                    )
                }
            }
        }
    }
}
