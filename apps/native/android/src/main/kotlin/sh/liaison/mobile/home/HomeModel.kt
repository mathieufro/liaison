// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.home

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.approvals.ApiDecisionSender
import sh.liaison.core.approvals.DecisionBody
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionLabel
import sh.liaison.core.approvals.DecisionOutcome
import sh.liaison.core.approvals.DecisionQueue
import sh.liaison.core.approvals.SummaryLines
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.MarkAttentionReadBulkRequest
import sh.liaison.core.contract.MarkAttentionReadRequest
import sh.liaison.core.contract.MarkAttentionUnreadRequest
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.api.ApprovalsQuery
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.LiaisonHaptics

/** The chips under the greeting: each a slice of the feed (null = the overview). */
enum class HomeSlice { NEEDS_YOU, MENTIONS, QUEUES, AGENTS }

/** One app's queue: its rows, biggest urgency first. */
data class HomeQueue(val app: String, val rows: List<AttentionRow>)

/**
 * The feed in Home's sections (web home-sections.ts, D21): Needs you is the decision
 * queue (approvals, access requests) and the urgent alerts; Mentions are the kernel's
 * conversation rows; Agents are routine and agent notices; everything else waits in its
 * app's queue. Urgency orders rows, never colours them.
 */
data class HomeSections(
    val decisions: List<AttentionRow>,
    val alerts: List<AttentionRow>,
    val mentions: List<AttentionRow>,
    val queues: List<HomeQueue>,
    val agents: List<AttentionRow>,
    /**
     * The approvals and access requests waiting on this person that Home's decision queue
     * holds (the Approvals list's own count, iOS HomeSections.held): their feed rows are not
     * listed, so a request waiting on someone else never counts here.
     */
    val held: Int = 0,
) {
    /** "N need you now": the decisions (incl. the queue's) and the alerts. */
    val needsCount: Int get() = decisions.size + alerts.size + held

    val isEmpty: Boolean get() = needsCount == 0 && mentions.isEmpty() && queues.isEmpty() && agents.isEmpty()

    fun has(slice: HomeSlice): Boolean = if (slice == HomeSlice.NEEDS_YOU) needsCount > 0 else rows(slice).isNotEmpty()

    fun rows(slice: HomeSlice?): List<AttentionRow> =
        when (slice) {
            null -> decisions + alerts + mentions + queues.flatMap { it.rows } + agents
            HomeSlice.NEEDS_YOU -> decisions + alerts
            HomeSlice.MENTIONS -> mentions
            HomeSlice.QUEUES -> queues.flatMap { it.rows }
            HomeSlice.AGENTS -> agents
        }

    /**
     * Needs you's decision cards in runs (web collapseApprovalRunGroups): the cards of one run
     * sit together where its first card is; a card outside any run is a run of one.
     */
    fun decisionRuns(): List<DecisionRun> {
        val runs = LinkedHashMap<String, MutableList<AttentionRow>>()
        for (row in decisions) runs.getOrPut(row.runGroup?.key ?: ("row:" + row.id)) { mutableListOf() } += row
        return runs.values.map { rows -> DecisionRun(rows.first().runGroup?.takeIf { rows.size > 1 }, rows) }
    }

    /** What Mark all as read may read in [slice]: never a decision. */
    fun readable(slice: HomeSlice?): List<AttentionRow> = rows(slice).filterNot(::isDecision)

    companion object {
        /** web NOW_URGENCY: from here an item is urgent (it sits in Needs you). */
        const val NOW_URGENCY = 70.0
        private val CONVERSATION_KINDS = setOf("thread_reply", "thread_followup", "mention")
        private val DECISION_KINDS = setOf("approval_pending", "approval_request", "scope_request", "routine_mailbox_wait")
        private val QUEUE_KINDS = setOf("approval_pending", "approval_request", "scope_request")

        /** An approval or access request: the decision queue (the Approvals list) decides it in place. */
        fun isHeldByQueue(row: AttentionRow): Boolean =
            row.decision != null || row.kind in QUEUE_KINDS || (row.app == "kernel" && row.entity == "approval_request")

        /** An approval, access request or run waiting on the user: decided, never just read. */
        fun isDecision(row: AttentionRow): Boolean =
            row.decision != null || row.kind in DECISION_KINDS || (row.app == "kernel" && row.entity == "approval_request")

        private fun isMention(row: AttentionRow) = row.app == "kernel" && row.kind in CONVERSATION_KINDS

        private fun isAgentNotice(row: AttentionRow) = row.kind.startsWith("routine_") || row.kind.endsWith("notification") || row.app == "agent"

        private val byUrgency = compareByDescending<AttentionRow> { it.urgency }.thenByDescending { it.occurredAt }

        /**
         * The feed in sections with the decision queue holding its requests (iOS
         * HomeScreen.visibleRows + held): while the queue could be read ([held] is its count),
         * approvals and access requests leave the list and count once, as the queue's own;
         * while it cannot ([held] null), their rows stay, so nothing waiting is hidden.
         */
        fun of(rows: List<AttentionRow>, held: Int?): HomeSections =
            if (held == null) of(rows) else of(rows.filterNot(::isHeldByQueue)).copy(held = held)

        fun of(rows: List<AttentionRow>): HomeSections {
            val decisions = mutableListOf<AttentionRow>()
            val alerts = mutableListOf<AttentionRow>()
            val mentions = mutableListOf<AttentionRow>()
            val agents = mutableListOf<AttentionRow>()
            val queued = mutableListOf<AttentionRow>()
            for (row in rows) {
                when {
                    isDecision(row) -> decisions += row
                    isMention(row) -> mentions += row
                    isAgentNotice(row) -> agents += row
                    row.urgency >= NOW_URGENCY -> alerts += row
                    else -> queued += row
                }
            }
            val queues = queued.groupBy { it.app }
                .map { (app, items) -> HomeQueue(app, items.sortedWith(byUrgency)) }
                .sortedByDescending { q -> q.rows.maxOf { it.urgency } }
            return HomeSections(
                decisions.sortedWith(byUrgency),
                alerts.sortedWith(byUrgency),
                mentions.sortedWith(byUrgency),
                queues,
                agents.sortedWith(byUrgency),
            )
        }
    }
}

/** One row of Needs you: a lone card ([group] null), or a run's cards behind one row. */
data class DecisionRun(val group: sh.liaison.mobile.app.RunGroup?, val rows: List<AttentionRow>)

/** Home's "Today's brief" card. */
sealed interface HomeBrief {
    /** Not known (loading, or the route answered nothing usable): the card stays out. */
    data object Unknown : HomeBrief

    /** No morning-brief routine yet, or it has not written. */
    data object None : HomeBrief

    data class Ready(val text: String, val at: String, val threadId: String) : HomeBrief
}

/** The approval a decision card shows (its requester names the agent: "{User}'s agent"). */
data class DecisionDetail(val approvalId: String, val title: String, val agentName: String, val summary: String?, val payloadHash: String)

/** A calm line under Home after an action, some with Undo. */
data class HomeNotice(
    val kind: Kind,
    val count: Int = 0,
    val decisionsLeft: Int = 0,
    val undoEventIds: List<String> = emptyList(),
    val serial: Long = 0,
    /** The rows this notice hid: Undo, or the end of its window, brings back these only. */
    val hiddenIds: Set<String> = emptySet(),
) {
    enum class Kind { MARKED, NONE_LEFT, MARK_FAILED, APPROVED, DENIED, DECIDE_FAILED }
}

data class HomeUi(
    val slice: HomeSlice? = null,
    /** Rows read here whose server answer may still be undone: hidden from the feed. */
    val hidden: Set<String> = emptySet(),
    val brief: HomeBrief = HomeBrief.Unknown,
    val details: Map<String, DecisionDetail> = emptyMap(),
    val deciding: Set<String> = emptySet(),
    val notice: HomeNotice? = null,
    /** When the feed last answered (ISO), for "updated". */
    val updatedAt: String? = null,
)

/**
 * Home's behaviour over the workspace's attention feed (the one model of what needs the
 * user: a push tap, the badge and these rows are the same items). Marking read goes to
 * the attention routes; Mark all as read reads one slice in one request and keeps an Undo
 * for [undoWindowMs]; decisions carry the payload hash the card was shown with.
 */
class HomeModel(
    private val workspace: WorkspaceModel,
    private val scope: CoroutineScope,
    private val undoWindowMs: Long = UNDO_WINDOW_MS,
    private val refreshDebounceMs: Long = 400,
    private val clockIso: () -> String = { java.time.Instant.now().toString() },
) {
    private val api get() = workspace.connection.api
    private val _ui = MutableStateFlow(HomeUi())
    val ui: StateFlow<HomeUi> = _ui.asStateFlow()

    /**
     * The workspace's decision queue (the agent desk's): Home's Approve and Deny wait in it for
     * the Undo window, like every other decision surface. Set by the shell.
     */
    @Volatile var queue: DecisionQueue? = null

    private var refreshJob: Job? = null
    private var noticeJob: Job? = null
    private var serial = 0L

    /**
     * The feed's rows in sections, minus the rows read here; [held] is what the decision queue
     * holds in their place (null while the queue cannot be read: [heldByQueue]).
     */
    fun sections(rows: List<AttentionRow>, held: Int? = null): HomeSections =
        HomeSections.of(rows.filterNot { it.id in _ui.value.hidden }, held)

    fun select(slice: HomeSlice?) = _ui.update { it.copy(slice = if (it.slice == slice) null else slice) }

    /** Pull to refresh, Retry, and the first load: the feed, the brief and the decision cards. */
    fun refresh() {
        workspace.refreshHome()
        loadBrief()
        loadDetails()
        _ui.update { it.copy(updatedAt = clockIso()) }
    }

    fun loadBrief() {
        scope.launch {
            val brief = try {
                val data = api.getHomeBrief().data
                val message = data?.message
                if (message == null) HomeBrief.None else HomeBrief.Ready(message.text, message.at, message.threadId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // No brief to show is not a failed Home: the card stays out.
                HomeBrief.Unknown
            }
            _ui.update { it.copy(brief = brief) }
        }
    }

    /** The pending approvals the user can decide, for the cards' agent and summary. */
    fun loadDetails() {
        scope.launch {
            try {
                val pending = api.listApprovals(ApprovalsQuery(status = "pending", decidableByMe = true))
                _ui.update { it.copy(details = pending.associate { a -> a.id to detailOf(a) }) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // The card falls back to the feed's own line.
            }
        }
    }

    /** The row was opened: read on the server (other devices and the badge follow). */
    fun opened(row: AttentionRow) {
        if (HomeSections.isDecision(row)) return
        scope.launch {
            try {
                api.markAttentionRead(MarkAttentionReadRequest(row.app, row.entityId, row.entity))
                workspace.refreshHome()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                workspace.handle(e)
            }
        }
    }

    /** One row's menu: Mark as read, with Undo. */
    fun markRead(row: AttentionRow) = markRows(listOf(row), decisionsLeft = 0)

    /** Mark all as read, scoped to the selected slice; decisions stay. */
    fun markAllRead(rows: List<AttentionRow>) {
        val sections = sections(rows)
        val slice = _ui.value.slice
        val readable = sections.readable(slice)
        val left = sections.rows(slice).count(HomeSections::isDecision)
        if (readable.isEmpty()) {
            notify(HomeNotice(HomeNotice.Kind.NONE_LEFT, decisionsLeft = left))
            return
        }
        markRows(readable, left)
    }

    private fun markRows(rows: List<AttentionRow>, decisionsLeft: Int) {
        val ids = rows.map { it.id }.toSet()
        _ui.update { it.copy(hidden = it.hidden + ids) }
        scope.launch {
            try {
                val body = MarkAttentionReadBulkRequest(rows.map { MarkAttentionReadRequest(it.app, it.entityId, it.entity) })
                val answer = api.markAttentionReadBulk(body).data
                val marked = HomeNotice(HomeNotice.Kind.MARKED, count = answer.marked.toInt(), decisionsLeft = decisionsLeft, undoEventIds = answer.eventIds, hiddenIds = ids)
                // A second Mark as read inside the window joins the first: one Undo undoes both.
                val open = _ui.value.notice?.takeIf { it.kind == HomeNotice.Kind.MARKED && it.undoEventIds.isNotEmpty() }
                notify(
                    if (open == null) {
                        marked
                    } else {
                        marked.copy(count = open.count + marked.count, undoEventIds = open.undoEventIds + marked.undoEventIds, hiddenIds = open.hiddenIds + ids)
                    },
                )
                workspace.refreshHome()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _ui.update { it.copy(hidden = it.hidden - ids) }
                notify(HomeNotice(HomeNotice.Kind.MARK_FAILED))
                workspace.handle(e)
            }
        }
    }

    /** Undo of the last Mark as read: the rows come back unread everywhere. */
    fun undo() {
        val notice = _ui.value.notice ?: return
        if (notice.undoEventIds.isEmpty()) return
        _ui.update { it.copy(notice = null) }
        scope.launch {
            try {
                api.markAttentionUnread(MarkAttentionUnreadRequest(notice.undoEventIds))
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                notify(HomeNotice(HomeNotice.Kind.MARK_FAILED))
                workspace.handle(e)
            } finally {
                // Only the rows this Undo restores come back; a decided card stays out.
                _ui.update { it.copy(hidden = it.hidden - notice.hiddenIds) }
                workspace.refreshHome()
            }
        }
    }

    fun dismissNotice() {
        noticeJob?.cancel()
        _ui.update { it.copy(notice = null) }
    }

    /**
     * Approve or Deny from Home's card: the hash sent is the one the feed gave this card
     * (the server refuses a payload that changed since); a row without one is not decided here.
     */
    fun decide(row: AttentionRow, approve: Boolean) {
        val decision = row.decision ?: return
        val hash = decision.payloadHash ?: _ui.value.details[decision.approvalId]?.payloadHash
        if (approve && hash == null) return
        if (decision.approvalId in _ui.value.deciding) return
        val body = if (approve) DecisionBody.approve(hash, decision.stepPayloadHashes) else DecisionBody.deny()
        val q = queue
        if (q != null) {
            // Through the queue: 8 s Undo in the decision toast, then sent; the card leaves Home meanwhile.
            val label = DecisionLabel(_ui.value.details[decision.approvalId]?.title ?: row.title)
            val outcome = q.queue(DecisionKind.APPROVAL, decision.approvalId, body, label) ?: return
            LiaisonHaptics.play(if (approve) LiaisonHaptics.Kind.SUCCESS else LiaisonHaptics.Kind.WARNING)
            _ui.update { it.copy(hidden = it.hidden + row.id, deciding = it.deciding + decision.approvalId) }
            scope.launch {
                try {
                    when (val o = outcome.await()) {
                        DecisionOutcome.Sent -> workspace.refreshHome()
                        DecisionOutcome.Undone -> _ui.update { it.copy(hidden = it.hidden - row.id) }
                        is DecisionOutcome.Failed -> {
                            _ui.update { it.copy(hidden = it.hidden - row.id) }
                            notify(HomeNotice(HomeNotice.Kind.DECIDE_FAILED))
                            workspace.handle(o.error)
                            loadDetails()
                        }
                    }
                } finally {
                    _ui.update { it.copy(deciding = it.deciding - decision.approvalId) }
                }
            }
            return
        }
        _ui.update { it.copy(deciding = it.deciding + decision.approvalId) }
        scope.launch {
            try {
                ApiDecisionSender(api).send(DecisionKind.APPROVAL, decision.approvalId, body)
                _ui.update { it.copy(hidden = it.hidden + row.id) }
                notify(HomeNotice(if (approve) HomeNotice.Kind.APPROVED else HomeNotice.Kind.DENIED))
                workspace.refreshHome()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                notify(HomeNotice(HomeNotice.Kind.DECIDE_FAILED))
                workspace.handle(e)
                loadDetails()
            } finally {
                _ui.update { it.copy(deciding = it.deciding - decision.approvalId) }
            }
        }
    }

    /** A frame that touches the feed refetches it (debounced), cache or not. */
    fun onRealtime(event: RealtimeEvent) {
        if (!touchesAttention(event)) return
        refreshJob?.cancel()
        refreshJob = scope.launch {
            delay(refreshDebounceMs)
            workspace.refreshHome()
            if (event is RealtimeEvent.Event && event.payload.entity == "approval_request") loadDetails()
        }
    }

    private fun notify(notice: HomeNotice) {
        noticeJob?.cancel()
        val stamped = notice.copy(serial = ++serial)
        _ui.update { it.copy(notice = stamped) }
        noticeJob = scope.launch {
            delay(undoWindowMs)
            _ui.update { if (it.notice?.serial == stamped.serial) it.copy(notice = null, hidden = it.hidden - stamped.hiddenIds) else it }
        }
    }

    companion object {
        /** The web's Undo window after Mark all as read. */
        const val UNDO_WINDOW_MS = 8_000L

        /** The frames that change what Home shows (CacheInvalidator's attention rules). */
        fun touchesAttention(event: RealtimeEvent): Boolean =
            when (event) {
                is RealtimeEvent.ResyncRequired -> true
                is RealtimeEvent.Event -> {
                    val p = event.payload
                    p.entity.startsWith("attention") || p.entity == "approval_request" || p.entity == "scope_request" ||
                        (p.app == "kernel" && (p.entity == "message" || p.entity == "read_state"))
                }
                else -> false
            }

        fun detailOf(a: ListApprovalsDataItem): DecisionDetail =
            DecisionDetail(
                approvalId = a.id,
                // As the web's Home row (AttentionRow): the summarizer's title, then who or what it
                // reaches (subtitle), then at most three readable lines of what changes.
                title = a.summary?.title?.takeIf { it.isNotBlank() } ?: a.toolName,
                // The raw wire name ("{User}'s agent", "Personal agent"): the card shows it through agentDisplayName.
                agentName = a.requester.name,
                summary = (listOfNotNull(a.summary?.subtitle?.takeIf { it.isNotBlank() }) + SummaryLines.card(a.summary?.lines.orEmpty()))
                    .joinToString("\n").takeIf { it.isNotBlank() } ?: a.reason,
                payloadHash = a.payloadHash,
            )
    }
}
