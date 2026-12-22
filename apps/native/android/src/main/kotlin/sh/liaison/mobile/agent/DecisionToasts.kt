// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import android.os.SystemClock
import kotlinx.coroutines.delay
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionPhase
import sh.liaison.core.approvals.DecisionToastItem
import sh.liaison.core.approvals.DecisionVerb
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonHaptics

/** Where the item's Undo window started: on the monotonic clock when the queue has one, else the wall clock. */
internal fun windowStart(item: DecisionToastItem): Long = item.monotonicAt ?: item.queuedAt

/** The toast's two clocks at one tick: the wall clock, and the monotonic one a wall-clock change does not move. */
data class ToastNow(val wall: Long, val monotonic: Long) {
    fun of(item: DecisionToastItem): Long = if (item.monotonicAt != null) monotonic else wall
}

/** Whole seconds left in the item's Undo window at [now] (rounded up, as the web counts down). */
internal fun secondsLeft(item: DecisionToastItem, now: Long): Long {
    val leftMs = windowStart(item) + item.windowMs - now
    return if (leftMs <= 0) 0 else (leftMs + 999) / 1000
}

/**
 * What TalkBack announces for the item: its phase and title, the same for the whole Undo window
 * (the visible countdown is not read out every second); it changes only with the phase.
 */
@Composable
internal fun toastAnnouncement(item: DecisionToastItem, title: String): String {
    val access = item.kind == DecisionKind.SCOPE_REQUEST
    val approve = item.verb == DecisionVerb.APPROVE
    val phase = when (item.phase) {
        DecisionPhase.QUEUED, DecisionPhase.SENDING -> when {
            access && approve -> stringResource(R.string.kernel_decisionToast_granting)
            access -> stringResource(R.string.kernel_decisionToast_denying)
            approve -> stringResource(R.string.kernel_decisionToast_approving)
            else -> stringResource(R.string.kernel_decisionToast_rejecting)
        }
        DecisionPhase.DONE -> toastLine(item, 0)
    }
    return "$phase $title"
}

@Composable
internal fun toastLine(item: DecisionToastItem, now: Long): String {
    val access = item.kind == DecisionKind.SCOPE_REQUEST
    val approve = item.verb == DecisionVerb.APPROVE
    return when (item.phase) {
        DecisionPhase.QUEUED -> {
            val s = secondsLeft(item, now).toString()
            when {
                access && approve -> stringResource(R.string.kernel_decisionToast_grantingIn, s)
                access -> stringResource(R.string.kernel_decisionToast_denyingIn, s)
                approve -> stringResource(R.string.kernel_decisionToast_approvingIn, s)
                else -> stringResource(R.string.kernel_decisionToast_rejectingIn, s)
            }
        }
        DecisionPhase.SENDING -> when {
            access && approve -> stringResource(R.string.kernel_decisionToast_granting)
            access -> stringResource(R.string.kernel_decisionToast_denying)
            approve -> stringResource(R.string.kernel_decisionToast_approving)
            else -> stringResource(R.string.kernel_decisionToast_rejecting)
        }
        DecisionPhase.DONE -> when {
            access && approve -> stringResource(R.string.kernel_decisionToast_granted)
            access -> stringResource(R.string.kernel_decisionToast_denied)
            approve -> stringResource(R.string.kernel_decisionToast_approved)
            else -> stringResource(R.string.kernel_decisionToast_rejected)
        }
    }
}

/**
 * The decision toasts (web DecisionToasts): one calm toast per decision on the M3 surface,
 * naming the item, with its countdown bar and Undo for the 8 s window, then "Approving…",
 * then "Approved" briefly; several decisions group into one toast with counts, "Undo all"
 * and "Hide decisions". Never a modal, never alarm colour; a failure leaves the toast and
 * the deciding surface shows why. Place it above the tab bar, not over the decide row.
 */
@Composable
fun DecisionToasts(
    desk: AgentDesk,
    modifier: Modifier = Modifier,
    clock: () -> Long = System::currentTimeMillis,
    monotonic: () -> Long = SystemClock::elapsedRealtime,
) {
    val items by desk.queue.toastItems.collectAsStateWithLifecycle()
    DecisionToastsView(
        items = items,
        onUndo = {
            LiaisonHaptics.play(LiaisonHaptics.Kind.UNDO)
            desk.queue.undo(it.kind, it.id)
        },
        onUndoAll = {
            LiaisonHaptics.play(LiaisonHaptics.Kind.UNDO)
            desk.queue.undoAll()
        },
        modifier = modifier,
        clock = clock,
        monotonic = monotonic,
    )
}

@Composable
fun DecisionToastsView(
    items: List<DecisionToastItem>,
    onUndo: (DecisionToastItem) -> Unit,
    onUndoAll: () -> Unit,
    modifier: Modifier = Modifier,
    clock: () -> Long = System::currentTimeMillis,
    monotonic: () -> Long = SystemClock::elapsedRealtime,
) {
    if (items.isEmpty()) return
    var now by androidx.compose.runtime.remember { mutableStateOf(ToastNow(clock(), monotonic())) }
    val ticking = items.any { it.phase == DecisionPhase.QUEUED }
    LaunchedEffect(ticking) {
        while (ticking) {
            now = ToastNow(clock(), monotonic())
            delay(TICK_MS)
        }
        now = ToastNow(clock(), monotonic())
    }
    var hidden by rememberSaveable { mutableStateOf(false) }
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHighest,
        contentColor = MaterialTheme.colorScheme.onSurface,
        shape = MaterialTheme.shapes.large,
        shadowElevation = 3.dp,
        modifier = modifier.padding(horizontal = 16.dp, vertical = 8.dp).fillMaxWidth().testTag(AgentTags.TOASTS),
    ) {
        Column(Modifier.padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (items.size > 1) {
                val waiting = items.count { it.phase == DecisionPhase.QUEUED }
                val sending = items.count { it.phase == DecisionPhase.SENDING }
                val done = items.count { it.phase == DecisionPhase.DONE }
                Text(stringResource(R.string.kernel_decisionToast_decisions, items.size.toString()), style = MaterialTheme.typography.titleSmall)
                Text(
                    listOfNotNull(
                        stringResource(R.string.kernel_decisionToast_waiting, waiting.toString()).takeIf { waiting > 0 },
                        stringResource(R.string.kernel_decisionToast_inProgress, sending.toString()).takeIf { sending > 0 },
                        stringResource(R.string.kernel_decisionToast_done, done.toString()).takeIf { done > 0 },
                    ).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (waiting > 0) {
                        TextButton(onClick = onUndoAll, modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.TOAST_UNDO_ALL)) {
                            Text(stringResource(R.string.kernel_decisionToast_undoAll))
                        }
                    }
                    TextButton(onClick = { hidden = !hidden }, modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.TOAST_TOGGLE)) {
                        Text(stringResource(if (hidden) R.string.kernel_decisionToast_show else R.string.kernel_decisionToast_hide))
                    }
                }
            }
            if (items.size == 1 || !hidden) {
                for (item in items) ToastRow(item, now.of(item), onUndo)
            }
        }
    }
}

@Composable
private fun ToastRow(item: DecisionToastItem, now: Long, onUndo: (DecisionToastItem) -> Unit) {
    val title = item.label?.title ?: stringResource(
        if (item.kind == DecisionKind.APPROVAL) R.string.kernel_decisionToast_approvalFallback else R.string.kernel_decisionToast_scopeRequestFallback,
    )
    Column(Modifier.fillMaxWidth().testTag(AgentTags.toastRow(item.key)), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
                val announce = toastAnnouncement(item, title)
                // The per-second countdown stays visual: TalkBack never re-reads it.
                Text(toastLine(item, now), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.semantics { hideFromAccessibility() })
                // One polite announcement per phase (what is being decided, and its title).
                val steps = item.label?.steps?.takeIf { it.size > 1 }
                val stepsLine = steps?.let { stringResource(R.string.kernel_decisionToast_sequenceSteps, it.size.toString()) }
                val stepLines = steps.orEmpty().mapIndexed { i, s -> stringResource(R.string.native_agent_numberedStep, (i + 1).toString(), s) }
                val spoken = if (stepsLine == null) announce else (listOf(announce, stepsLine) + stepLines).joinToString(", ")
                // One line, like an undo bar: the full title and steps go to TalkBack.
                Text(
                    stepsLine?.let { "$title · $it" } ?: title,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = if (LocalDensity.current.fontScale >= 1.5f) 2 else 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.testTag(AgentTags.toastAnnounce(item.key)).semantics {
                        contentDescription = spoken
                        liveRegion = LiveRegionMode.Polite
                    },
                )
            }
            if (item.phase == DecisionPhase.QUEUED) {
                TextButton(onClick = { onUndo(item) }, modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.toastUndo(item.key))) {
                    Text(stringResource(R.string.kernel_decisionToast_undo))
                }
            }
        }
        if (item.phase == DecisionPhase.QUEUED && item.windowMs > 0) {
            val left = (windowStart(item) + item.windowMs - now).coerceIn(0, item.windowMs)
            LinearProgressIndicator(progress = { left.toFloat() / item.windowMs }, modifier = Modifier.fillMaxWidth().padding(end = 8.dp))
        }
    }
}

private const val TICK_MS = 200L
