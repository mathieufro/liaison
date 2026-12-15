// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import sh.liaison.core.api.Timestamps
import android.text.format.DateUtils
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionLabel
import sh.liaison.core.approvals.DecisionQueue
import sh.liaison.core.approvals.SummaryLines
import sh.liaison.core.approvals.OutsideTextCaution
import sh.liaison.core.theme.BrandColours
import sh.liaison.mobile.designsystem.BrandColors
import sh.liaison.mobile.designsystem.isDarkScheme
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListApprovalsDataItemRequesterKind
import sh.liaison.core.contract.ListScopeRequestsDataItem
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.AvatarKind
import sh.liaison.mobile.designsystem.LiaisonBottomSheet
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.designsystem.LiaisonCard
import sh.liaison.mobile.designsystem.LocalInsideCard

/** A [Say] in the reader's language. */
@Composable
fun Say.text(): String =
    when (this) {
        is Say.Raw -> text
        is Say.Res -> if (args.isEmpty()) stringResource(id) else stringResource(id, *args.toTypedArray())
    }

/** `2026-11-30T09:00:00Z` -> epoch ms, null when it does not parse. */
internal fun epochMs(iso: String?): Long? = Timestamps.epochMs(iso)

/** "5 minutes ago", in the system's language. */
internal fun ago(iso: String, now: Long): String {
    val at = epochMs(iso) ?: return iso.take(10)
    return DateUtils.getRelativeTimeSpanString(at, now, DateUtils.MINUTE_IN_MILLIS).toString()
}

/** Whole minutes left before [expiresAt], when it expires within the hour (the muted expiry line). */
internal fun minutesLeftSoon(expiresAt: String, now: Long): Long? {
    val at = epochMs(expiresAt) ?: return null
    val minutes = (at - now) / 60_000
    return minutes.takeIf { it in 0..60 }
}

/** `mail__reply` / `kernel:approval_update_payload` -> "Reply" / "Approval update payload". */
fun toolDisplayName(toolName: String): String {
    val bare = toolName.substringAfterLast("__").substringAfterLast(':').substringAfterLast('.')
    val words = bare.replace('_', ' ').replace(Regex("([a-z])([A-Z])"), "$1 $2").trim().lowercase()
    return words.replaceFirstChar { it.uppercase() }.ifEmpty { toolName }
}

internal val prettyJson = Json { prettyPrint = true }

internal fun JsonElement.pretty(): String = prettyJson.encodeToString(JsonElement.serializer(), this)

/** A short line for a payload value: strings as written, lists joined, objects left to the details. */
internal fun JsonElement.shortText(): String? =
    when (this) {
        is JsonPrimitive -> if (isString) content.takeIf { it.isNotBlank() } else content.takeIf { it != "null" }
        is JsonArray -> mapNotNull { it.shortText() }.joinToString(", ").takeIf { it.isNotEmpty() }
        is JsonObject -> null
    }

/** The title the card and its toast name: the summary's, else the tool in words. */
@Composable
fun approvalTitle(item: ListApprovalsDataItem): String =
    item.summary?.title?.takeIf { it.isNotBlank() } ?: toolDisplayName(item.toolName).ifEmpty { stringResource(R.string.kernel_approvalsUi_approvalRequest) }

/**
 * One approval request (web ApprovalCard): who asks (the agent or routine by the name the
 * server gives it, never the person it acts for), what will happen, the muted expiry, the
 * sequence's steps, the changed-since-seen notice, technical details, and the decide row in
 * the order Approve, Edit, Deny (labelled Reject, as the web). Deny asks for an optional
 * reason in a small native sheet: that is the only confirm. Approve is bound to the version
 * the person saw (the caller's [onApprove] reads [sh.liaison.core.approvals.SeenPayloads]).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ApprovalItemCard(
    item: ListApprovalsDataItem,
    onApprove: () -> Unit,
    onDeny: (reason: String?) -> Unit,
    modifier: Modifier = Modifier,
    steps: List<ListApprovalsDataItem> = listOf(item),
    onEdit: (() -> Unit)? = null,
    changedSinceSeen: Boolean = false,
    onReadNewVersion: () -> Unit = {},
    failure: Say? = null,
    notSent: Boolean = false,
    enabled: Boolean = true,
    /** A sequence's steps are still loading: Approve waits for them (every step's seen hash goes with it). */
    canApprove: Boolean = true,
    /** The server lets this person decide it: only then the decide row shows. */
    decidable: Boolean = true,
    now: Long = System.currentTimeMillis(),
    /** A status line at the card's top, inside it (a conversation's "Waiting for approval"). */
    status: String? = null,
) {
    var denying by rememberSaveable(item.id) { mutableStateOf(false) }
    var detailsOpen by rememberSaveable(item.id) { mutableStateOf(false) }
    val agentAsks = item.requester.kind == ListApprovalsDataItemRequesterKind.AGENT
    LiaisonCard(
        modifier = modifier.fillMaxWidth().testTag(AgentTags.approval(item.id)),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
    ) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (status != null) {
                Text(
                    status,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag(AgentTags.approval(item.id) + ".waiting"),
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Avatar(item.requester.name, kind = if (agentAsks) AvatarKind.Agent else AvatarKind.Person, size = 32.dp)
                Text(
                    stringResource(
                        R.string.native_agent_requestedByAge,
                        if (agentAsks) sh.liaison.mobile.threads.agentDisplayName(item.requester.name) else item.requester.name,
                        ago(item.createdAt, now),
                    ),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
            }
            Text(approvalTitle(item), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
            item.summary?.subtitle?.takeIf { it.isNotBlank() }?.let { sub ->
                Text(
                    if (sub == "Pending approval") stringResource(R.string.kernel_approvalsUi_status_pending) else sub,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            OutsideTextCaution.split(item.summary?.lines.orEmpty()).caution?.let { CautionRow(it, AgentTags.approval(item.id) + ".caution") }
            PayloadPreview(item)
            minutesLeftSoon(item.expiresAt, now)?.let { m ->
                Text(
                    stringResource(R.string.kernel_approvalMinutesLeft, m.toString()),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (item.resourceOwnerId != null) Fact(stringResource(R.string.kernel_approvalsUi_routedPrivatelyToTheResourceOwner))
            if (item.approveScope != null) Fact("${stringResource(R.string.kernel_approvalsUi_onlyHoldersOfThisScopeCan)} (${item.approveScope})")
            item.lastFailure?.let { Fact("${stringResource(R.string.kernel_approvalsUi_lastAttemptFailed)} ${it.message}") }
            if (steps.size > 1) Steps(steps)
            if (changedSinceSeen) {
                Column(
                    Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.shapes.medium).padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        stringResource(R.string.kernel_approvalsUi_changedSinceOpened),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                    )
                    TextButton(onClick = onReadNewVersion, modifier = Modifier.testTag(AgentTags.readNew(item.id))) {
                        Text(stringResource(R.string.kernel_approvalsUi_readTheNewVersion))
                    }
                }
            }
            if (notSent) Fact(stringResource(R.string.kernel_decisionToast_notSent))
            if (failure != null) {
                Text(
                    failure.text(),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.testTag(AgentTags.failure(item.id)),
                )
            }
            Disclosure(
                label = stringResource(R.string.kernel_approvalsUi_technicalDetails),
                open = detailsOpen,
                onToggle = { detailsOpen = it },
                testTag = AgentTags.details(item.id),
            ) {
                Text(stringResource(R.string.kernel_approvalsUi_exactPayload), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Mono(JsonObject(item.currentPayload).pretty())
                Mono(item.toolName)
            }
            // One row of actions at their one-line widths (Approve filled, Edit and Reject tonal);
            // a row too narrow for them flows to a second line whole, never breaking a word.
            if (decidable) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                PrimaryButton(
                    stringResource(if (steps.size > 1) R.string.kernel_approvalsUi_approveSequence else R.string.kernel_approvalApprove),
                    onApprove,
                    enabled = enabled && canApprove,
                    testTag = AgentTags.approve(item.id),
                )
                if (onEdit != null && item.editableFields.isNotEmpty()) {
                    SecondaryButton(stringResource(R.string.kernel_approvalEdit), onEdit, enabled = enabled, testTag = AgentTags.edit(item.id))
                }
                SecondaryButton(stringResource(R.string.kernel_approvalDeny), { denying = true }, enabled = enabled, testTag = AgentTags.deny(item.id))
            }
        }
    }
    if (denying) {
        DenyReasonSheet(
            onDismiss = { denying = false },
            onReject = { reason ->
                denying = false
                onDeny(reason)
            },
        )
    }
}

/**
 * "Asked for after this conversation read outside text": its own caution row with a mark,
 * above what the request does, never one more line of the summary.
 */
@Composable
private fun CautionRow(text: String, testTag: String) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth().testTag(testTag).semantics(mergeDescendants = true) {},
    ) {
        Icon(
            LiaisonIcons.ErrorOutline,
            contentDescription = null,
            tint = BrandColors.hex(BrandColours.WARNING.of(isDarkScheme())),
            modifier = Modifier.size(18.dp),
        )
        Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun PayloadPreview(item: ListApprovalsDataItem) {
    val times = rememberSummaryTimes()
    val lines = SummaryLines.displayLines(OutsideTextCaution.split(item.summary?.lines.orEmpty()).lines).filter { it.isNotBlank() }.map { SummaryLines.localTimes(it, times) }
    if (lines.isNotEmpty()) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            for (line in lines) Text(line, style = MaterialTheme.typography.bodyMedium)
        }
        return
    }
    // No summarizer: the fields of the payload, by name, as written.
    val fields = item.currentPayload.entries.mapNotNull { (k, v) -> v.shortText()?.let { k to it } }.take(MAX_PREVIEW_FIELDS)
    if (fields.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for ((k, v) in fields) {
            Text(k, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(v.take(MAX_PREVIEW_CHARS), style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun Steps(steps: List<ListApprovalsDataItem>) {
    val times = rememberSummaryTimes()
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(stringResource(R.string.kernel_approvalsUi_stepSequence), style = MaterialTheme.typography.labelLarge)
        steps.forEachIndexed { i, s ->
            Text(
                stringResource(R.string.native_agent_numberedStep, (i + 1).toString(), approvalTitle(s)),
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.testTag(AgentTags.step(s.id)),
            )
            if (i > 0) {
                // What the step will do, as the head shows it: its hash goes with the approve.
                SummaryLines.displayLines(s.summary?.lines.orEmpty()).filter { it.isNotBlank() }.forEach { line ->
                    Text(SummaryLines.localTimes(line, times), style = MaterialTheme.typography.bodySmall)
                }
                Text(
                    stringResource(R.string.kernel_approvalsUi_runsAutomaticallyAfterApproval).trimStart('·', ' '),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun Fact(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/**
 * Code on a quiet well. Inside a card the well is not a second rounded container: its corner is
 * concentric with the card's (the card's corner minus its padding), the card stays the container.
 */
@Composable
internal fun Mono(text: String) {
    val shape = if (LocalInsideCard.current) MaterialTheme.shapes.extraSmall else MaterialTheme.shapes.small
    Text(
        text,
        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
        modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainer, shape).padding(12.dp),
    )
}

/** A labelled show/hide row (Role.Button, 48 dp) over its content. */
@Composable
internal fun Disclosure(label: String, open: Boolean, onToggle: (Boolean) -> Unit, testTag: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(open, role = Role.Button, onValueChange = onToggle).testTag(testTag),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(label, style = MaterialTheme.typography.labelLarge, modifier = Modifier.weight(1f))
            Icon(LiaisonIcons.ExpandMore, contentDescription = null, modifier = Modifier.rotate(if (open) 180f else 0f))
        }
        AnimatedVisibility(open) { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { content() } }
    }
}

/** "Why are you rejecting this?": an optional reason and Reject, in a small native sheet. */
@Composable
fun DenyReasonSheet(onDismiss: () -> Unit, onReject: (String?) -> Unit) {
    var reason by remember { mutableStateOf("") }
    LiaisonBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(AgentTags.DENY_SHEET)) {
        Column(Modifier.padding(horizontal = 24.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Text(stringResource(R.string.kernel_approvalDenyTitle), style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
            OutlinedTextField(
                value = reason,
                onValueChange = { reason = it },
                label = { Text(stringResource(R.string.kernel_reasonOptional)) },
                modifier = Modifier.fillMaxWidth().testTag(AgentTags.DENY_REASON),
                minLines = 2,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), modifier = Modifier.fillMaxWidth()) {
                TextButton(onClick = onDismiss, modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.DENY_CANCEL)) {
                    Text(stringResource(R.string.kernel_common_cancel))
                }
                PrimaryButton(stringResource(R.string.kernel_approvalDenySubmit), { onReject(reason.trim().ifEmpty { null }) }, testTag = AgentTags.DENY_SUBMIT)
            }
        }
    }
}

/**
 * An access request this person may grant (web AccessRequestRow / ScopeRequestToolCard):
 * who asks, what it allows, why, Grant (primary) and Deny. Grant and Deny go through the
 * same Undo window as an approval.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AccessRequestCard(
    request: ListScopeRequestsDataItem,
    onGrant: () -> Unit,
    onDeny: () -> Unit,
    modifier: Modifier = Modifier,
    failure: Say? = null,
    notSent: Boolean = false,
    now: Long = System.currentTimeMillis(),
) {
    val who = accessRequester(request)
    val app = request.summary?.title?.takeIf { it.isNotBlank() }
    LiaisonCard(
        modifier = modifier.fillMaxWidth().testTag(AgentTags.access(request.id)),
        shape = MaterialTheme.shapes.large,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
    ) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(
                if (app != null) stringResource(R.string.kernel_accessRequestRow_titleApp, who, app) else stringResource(R.string.kernel_accessRequestRow_title, who),
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.semantics { heading() },
            )
            val access = request.summary?.lines?.filter { it.isNotBlank() }?.takeIf { it.isNotEmpty() }?.joinToString(", ") ?: request.requestedScopes.joinToString(", ")
            Text(stringResource(R.string.kernel_accessRequestRow_allows, access), style = MaterialTheme.typography.bodyMedium)
            request.reason?.takeIf { it.isNotBlank() }?.let { Text(stringResource(R.string.kernel_accessRequestRow_why, it), style = MaterialTheme.typography.bodyMedium) }
            Text(
                stringResource(R.string.kernel_accessRequestRow_provenance, who, ago(request.createdAt, now)),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (notSent) Fact(stringResource(R.string.kernel_decisionToast_notSent))
            if (failure != null) Text(failure.text(), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.testTag(AgentTags.failure(request.id)))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                PrimaryButton(stringResource(R.string.kernel_accessRequestRow_grant), onGrant, testTag = AgentTags.grant(request.id))
                TextButton(onClick = onDeny, modifier = Modifier.heightIn(min = 48.dp).testTag(AgentTags.accessDeny(request.id))) {
                    Text(stringResource(R.string.kernel_accessRequestRow_deny))
                }
            }
        }
    }
}

/** The requester as the server names them: the agent (its own name) for an agent's request. */
@Composable
internal fun accessRequester(request: ListScopeRequestsDataItem): String =
    (if (request.requestedByType == "agent") request.agentName?.takeIf { it.isNotBlank() }?.let { sh.liaison.mobile.threads.agentDisplayName(it) } else null)
        ?: request.requestedByName?.takeIf { it.isNotBlank() }
        ?: stringResource(R.string.kernel_accessRequestRow_someone)

/** The decide wiring of the Approvals tab. */
@Composable
internal fun DecidableList(
    desk: AgentDesk,
    state: ApprovalsState,
    onEdit: (String) -> Unit,
    now: Long = System.currentTimeMillis(),
    itemModifier: Modifier = Modifier,
): List<@Composable () -> Unit> {
    val inFlight by desk.queue.inFlight.collectAsStateWithLifecycle()
    val notSent by desk.queue.notSent.collectAsStateWithLifecycle()
    val accessFallback = stringResource(R.string.kernel_decisionToast_scopeRequestFallback)
    val cards = mutableListOf<@Composable () -> Unit>()
    for (r in state.access) {
        if (DecisionQueue.keyOf(DecisionKind.SCOPE_REQUEST, r.id) in inFlight) continue
        cards += {
            val title = r.summary?.title ?: accessFallback
            AccessRequestCard(
                request = r,
                onGrant = { desk.approvals.grant(r, DecisionLabel(title)) },
                onDeny = { desk.approvals.denyAccess(r, DecisionLabel(title)) },
                failure = state.failures[r.id],
                notSent = DecisionQueue.keyOf(DecisionKind.SCOPE_REQUEST, r.id) in notSent,
                now = now,
                modifier = itemModifier,
            )
        }
    }
    for (item in state.leads()) {
        if (DecisionQueue.keyOf(DecisionKind.APPROVAL, item.id) in inFlight) continue
        cards += {
            ApprovalDecideCard(desk, state, item, onEdit = { onEdit(item.id) }, now = now, modifier = itemModifier)
        }
    }
    return cards
}

/**
 * One approval with its decide wiring, the same on every surface (Approvals, Home, an inline
 * tool card, a pushed link): each version drawn is noted as seen (the head and every step of a
 * sequence, a step first drawn later at the version it was drawn at); "changed since you saw it"
 * covers the head and every step, and "I have read the new version" acknowledges all of them;
 * Approve carries each one's seen hash and waits for a sequence's steps to load.
 */
@Composable
internal fun ApprovalDecideCard(
    desk: AgentDesk,
    state: ApprovalsState,
    item: ListApprovalsDataItem,
    onEdit: (() -> Unit)?,
    modifier: Modifier = Modifier,
    decidable: Boolean = true,
    now: Long = System.currentTimeMillis(),
    status: String? = null,
) {
    val notSent by desk.queue.notSent.collectAsStateWithLifecycle()
    val seen by desk.seen.seen.collectAsStateWithLifecycle()
    val approvalFallback = stringResource(R.string.kernel_decisionToast_approvalFallback)
    val steps = state.steps(item)
    val drawn = steps.map { it.id to it.payloadHash }
    LaunchedEffect(drawn) { steps.forEach { desk.seen.noteShown(it.id, it.payloadHash) } }
    val title = approvalTitle(item).ifEmpty { approvalFallback }
    val stepTitles = steps.takeIf { it.size > 1 }?.map { approvalTitle(it) }
    ApprovalItemCard(
        item = item,
        steps = steps,
        onApprove = { desk.approvals.approve(item, DecisionLabel(title, steps = stepTitles)) },
        onDeny = { reason -> desk.approvals.deny(item, reason, DecisionLabel(title, steps = stepTitles)) },
        onEdit = onEdit,
        changedSinceSeen = steps.any { s -> seen[s.id]?.let { it != s.payloadHash } == true },
        onReadNewVersion = { steps.forEach { desk.seen.acknowledge(it.id, it.payloadHash) } },
        failure = state.failures[item.id],
        notSent = DecisionQueue.keyOf(DecisionKind.APPROVAL, item.id) in notSent,
        canApprove = state.stepsReady(item),
        decidable = decidable,
        now = now,
        modifier = modifier,
        status = status,
    )
}

/** How many cards wait on the person (title count, tab badge): the same list the cards come from. */
internal fun waitingCount(state: ApprovalsState, inFlight: Set<String>): Int =
    state.access.count { DecisionQueue.keyOf(DecisionKind.SCOPE_REQUEST, it.id) !in inFlight } +
        state.leads().count { DecisionQueue.keyOf(DecisionKind.APPROVAL, it.id) !in inFlight }

/**
 * What Home's decision queue holds in place of its feed rows (iOS HomeScreen.held): the
 * Approvals list's own count, null while that list cannot be read (Home then keeps the rows).
 */
internal fun heldByQueue(state: ApprovalsState, inFlight: Set<String>): Int? =
    if (state.approvals == null || state.failed) null else waitingCount(state, inFlight)

/**
 * Home's decision queue (iOS HomeDecisionQueue): "N waiting on you", opening the Approvals
 * list, then the first two access requests and three approvals, decided in place. The same
 * list as the Approvals tab, so a request waiting on someone else never shows or counts here.
 */
@Composable
internal fun HomeDecisionQueue(desk: AgentDesk, onOpenAll: () -> Unit, onEdit: (String) -> Unit) {
    val state by desk.approvals.state.collectAsStateWithLifecycle()
    val inFlight by desk.queue.inFlight.collectAsStateWithLifecycle()
    if (state.failed && state.approvals == null) {
        ApprovalsLoadFailed(onRetry = { desk.approvals.refresh() })
        return
    }
    val count = waitingCount(state, inFlight)
    if (count == 0) return
    val cards = DecidableList(desk, state, onEdit)
    val access = state.access.count { DecisionQueue.keyOf(DecisionKind.SCOPE_REQUEST, it.id) !in inFlight }
    Column(Modifier.fillMaxWidth().testTag(AgentTags.HOME_QUEUE)) {
        // The count is the header's trailing link, never a block of its own above the first card.
        Row(verticalAlignment = Alignment.Bottom) {
            SectionHeader(stringResource(R.string.kernel_approvalsTitle), modifier = Modifier.weight(1f))
            TextButton(onClick = onOpenAll, modifier = Modifier.padding(end = 4.dp).testTag(AgentTags.HOME_QUEUE_ALL)) {
                Text(stringResource(R.string.kernel_approvalsPending, count.toString()))
            }
        }
        for (card in cards.take(access).take(2) + cards.drop(access).take(3)) {
            Box(Modifier.padding(horizontal = 12.dp, vertical = 6.dp)) { card() }
        }
    }
}

/**
 * Approvals (tab:kernel:approvals): a large title with the count, the soonest expiry line
 * and the workspace, then every request waiting on this person, newest deadline first; pull
 * to refresh; "Nothing waiting on you." when empty.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ApprovalsBody(desk: AgentDesk, workspaceName: String, onEdit: (String) -> Unit, now: Long = System.currentTimeMillis()) {
    val state by desk.approvals.state.collectAsStateWithLifecycle()
    val inFlight by desk.queue.inFlight.collectAsStateWithLifecycle()
    val cards = DecidableList(desk, state, onEdit, now = now)
    val count = waitingCount(state, inFlight)
    val soonest = state.leads().mapNotNull { epochMs(it.expiresAt) }.minOrNull()
    PullToRefreshBox(
        isRefreshing = state.loading && state.approvals != null,
        onRefresh = { desk.approvals.refresh() },
        modifier = Modifier.fillMaxSize().testTag(AgentTags.APPROVALS),
    ) {
        LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            item(key = "header") {
                Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(stringResource(R.string.kernel_approvalsTitle), style = MaterialTheme.typography.headlineMedium, modifier = Modifier.semantics { heading() })
                        Text(
                            count.toString(),
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.testTag(AgentTags.APPROVALS_COUNT),
                        )
                    }
                    Text(
                        when {
                            soonest != null && count > 0 -> stringResource(R.string.kernel_approvalsNextExpiry, expiryValue(soonest, now))
                            state.approvals == null -> ""
                            else -> stringResource(R.string.kernel_approvalsEmpty)
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.testTag(AgentTags.APPROVALS_SUMMARY),
                    )
                    if (workspaceName.isNotBlank()) {
                        Text(workspaceName, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            if (state.failed && state.approvals == null) {
                item(key = "failed") { ApprovalsLoadFailed(onRetry = { desk.approvals.refresh() }) }
            } else if (state.failed) {
                item(key = "stale") {
                    Text(
                        stringResource(R.string.native_agent_approvalsStale),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 16.dp).testTag(AgentTags.APPROVALS_STALE),
                    )
                }
            }
            if (cards.isEmpty() && state.approvals != null) {
                item(key = "empty") {
                    Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                        Text(
                            stringResource(R.string.kernel_approvalsEmpty),
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.testTag(AgentTags.APPROVALS_EMPTY),
                        )
                    }
                }
            }
            items(cards.size) { i -> Box(Modifier.padding(horizontal = 12.dp)) { cards[i]() } }
            item(key = "end") { Box(Modifier.heightIn(min = 96.dp)) }
        }
    }
}

/** The first load failed (offline, a server error): said calmly, with Retry; never an empty list. */
@Composable
internal fun ApprovalsLoadFailed(onRetry: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(32.dp).testTag(AgentTags.APPROVALS_FAILED),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            stringResource(R.string.native_agent_approvalsLoadFailed),
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        SecondaryButton(stringResource(R.string.kernel_common_retry2), onRetry, testTag = AgentTags.APPROVALS_RETRY)
    }
}

/** "40 min" / "3 hr" / "2 days" (what "Soonest expires in {{value}}" takes), in the system's language. */
internal fun expiryValue(at: Long, now: Long): String {
    val minutes = ((at - now) / 60_000).coerceAtLeast(0)
    val measure = when {
        minutes < 60 -> android.icu.util.Measure(minutes, android.icu.util.MeasureUnit.MINUTE)
        minutes < 48 * 60 -> android.icu.util.Measure(minutes / 60, android.icu.util.MeasureUnit.HOUR)
        else -> android.icu.util.Measure(minutes / (24 * 60), android.icu.util.MeasureUnit.DAY)
    }
    return android.icu.text.MeasureFormat.getInstance(java.util.Locale.getDefault(), android.icu.text.MeasureFormat.FormatWidth.SHORT).format(measure)
}

private const val MAX_PREVIEW_FIELDS = 6
private const val MAX_PREVIEW_CHARS = 600

