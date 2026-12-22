// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.realtime.AgentStreamPhase
import sh.liaison.core.realtime.AgentStreamState
import sh.liaison.core.realtime.TimelineEntry
import sh.liaison.core.realtime.ToolCallState
import sh.liaison.core.realtime.ToolCallStatus
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.AvatarKind
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.LiaisonOutlinedCard

/** The card a tool call draws under its row (web ToolCallRow's extractors). */
sealed interface ToolCardRef {
    data class Approval(val id: String) : ToolCardRef

    data class ScopeRequest(val id: String) : ToolCardRef

    data class SecretRequest(val id: String) : ToolCardRef

    data class BugDraft(val id: String) : ToolCardRef

    companion object {
        private fun named(tc: ToolCallState, tool: String) = tc.toolName == "kernel__$tool" || tc.toolName == "kernel:$tool"

        private fun JsonElement?.field(name: String): String? =
            ((this as? JsonObject)?.get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content?.ifEmpty { null }

        private fun blocked(result: JsonElement?): JsonObject? {
            val o = result as? JsonObject ?: return null
            val b = o["blocked"]
            if (b is JsonPrimitive && b.content == "true") return o
            return b as? JsonObject
        }

        /** Which card [tc] draws, if any (rowApprovalId, requestedScopeId, requestedSecretId, reportBugDraftId). */
        fun of(tc: ToolCallState): ToolCardRef? {
            val r = tc.result
            val failed = tc.status == ToolCallStatus.ERROR
            if (!named(tc, "run_on_my_computer")) {
                blocked(r).field("approvalRequestId")?.let { return Approval(it) }
            }
            if (!failed && named(tc, "approval_update_payload")) r.field("id")?.let { return Approval(it) }
            if (!failed && named(tc, "request_scope")) r.field("requestId")?.let { return ScopeRequest(it) }
            if (!failed && named(tc, "request_secret") && r.field("card") != "already_posted") r.field("requestId")?.let { return SecretRequest(it) }
            if (!failed && named(tc, "report_bug")) {
                val awaiting = ((r as? JsonObject)?.get("awaitingConfirmation") as? JsonPrimitive)?.content == "true"
                if (awaiting) r.field("draftId")?.let { return BugDraft(it) }
            }
            return null
        }
    }
}

/** How a tool row reads: what it does while it runs, what it did once done. */
@Composable
internal fun toolLabel(tc: ToolCallState, running: Boolean = tc.status.isRunning()): String {
    return when {
        running && tc.runningLabel != null -> tc.runningLabel!!
        running && tc.readOnly == true && tc.appLabel != null -> stringResource(R.string.kernel_toolCard_reading, tc.appLabel!!)
        tc.summary != null -> tc.summary!!
        else -> toolDisplayName(tc.toolName)
    }
}

/**
 * One agent turn (web AgentTurnBlock): the agent's own block, labelled with its name and the
 * "Agent" mark, its timeline in order (a thinking block per reasoning run, collapsed; text as
 * Markdown; tool calls as compact rows, consecutive plain calls grouped as "Used N tools"),
 * a working line while it streams, and the card a tool call raised under its row (approval,
 * access request, secret, bug report). The same block draws a live turn from the core
 * AgentStream reducer and a landed reply ([sh.liaison.core.realtime.persistedAgentTurn]),
 * so an ended turn becomes the message in place. Calm: no alarm colour, no overlay.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun AgentTurnBlock(
    stream: AgentStreamState,
    agentName: String,
    turnKey: String,
    modifier: Modifier = Modifier,
    interrupted: Boolean = false,
    /** False inside a message row that already shows the agent's avatar and name. */
    showHeader: Boolean = true,
    cards: @Composable (ToolCardRef, ToolCallState) -> Unit = { ref, tc -> ToolCardFor(ref, tc) },
) {
    val streaming = stream.state == AgentStreamPhase.STREAMING
    Column(modifier.fillMaxWidth().testTag(AgentTags.turn(turnKey)), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (showHeader) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Avatar(agentName, kind = AvatarKind.Agent, size = 28.dp)
            Text(agentName, style = MaterialTheme.typography.labelLarge)
            Text(
                stringResource(R.string.kernel_agent),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
                modifier = Modifier.background(MaterialTheme.colorScheme.secondaryContainer, MaterialTheme.shapes.extraSmall).padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
        val tools = stream.toolCalls.associateBy { it.toolCallId }
        val timeline = stream.timeline.ifEmpty {
            buildList {
                if (stream.reasoning.isNotEmpty()) add(TimelineEntry.Reasoning(stream.reasoning))
                stream.toolCalls.forEach { add(TimelineEntry.Tool(it.toolCallId)) }
                if (stream.content.isNotEmpty()) add(TimelineEntry.Text(stream.content))
            }
        }
        // F125: only the live stage spins. A thinking block spins while its reasoning still
        // streams and nothing came after it; a tool spins while it runs in a live turn. An
        // ended turn (or a persisted one) never spins, whatever a stale status says.
        val thinkingLive = streaming && stream.reasoningStreaming && timeline.lastOrNull() is TimelineEntry.Reasoning
        val toolLive = streaming && stream.toolCalls.any { it.status.isRunning() }
        var i = 0
        while (i < timeline.size) {
            when (val e = timeline[i]) {
                is TimelineEntry.Reasoning -> {
                    val active = thinkingLive && i == timeline.lastIndex
                    ThinkingRow(e.text, active, "$turnKey.$i")
                    i++
                }
                is TimelineEntry.Text -> {
                    if (e.text.isNotBlank()) {
                        if (LocalAnswerSurface.current) AgentAnswerSurface { MarkdownText(e.text) } else MarkdownText(e.text)
                    }
                    i++
                }
                is TimelineEntry.Tool -> {
                    // Consecutive plain calls (no card) fold into one "Used N tools" row.
                    var j = i
                    val run = mutableListOf<ToolCallState>()
                    while (j < timeline.size) {
                        val t = (timeline[j] as? TimelineEntry.Tool)?.let { tools[it.toolCallId] } ?: break
                        if (ToolCardRef.of(t) != null) break
                        run += t
                        j++
                    }
                    if (run.size >= 2) {
                        ToolGroup(run, "$turnKey.$i", live = streaming)
                        i = j
                    } else {
                        val tc = tools[e.toolCallId]
                        if (tc != null) {
                            ToolRow(tc, live = streaming)
                            ToolCardRef.of(tc)?.let { ref -> cards(ref, tc) }
                        }
                        i++
                    }
                }
            }
        }
        // The working line (web isGenerating) only while nothing else visibly progresses: no
        // live thinking, no running tool, no answer text arriving.
        val answering = timeline.lastOrNull().let { it is TimelineEntry.Text && it.text.isNotBlank() }
        if (streaming && !thinkingLive && !toolLive && !answering) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.testTag(AgentTags.TURN_WORKING),
            ) {
                LoadingIndicator(Modifier.size(20.dp).testTag(AgentTags.STAGE_SPINNER))
                Text(stringResource(R.string.kernel_generating), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (interrupted) {
            Text(stringResource(R.string.kernel_interrupted), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (stream.state == AgentStreamPhase.ERROR) {
            // The server's words, as plain text (never a link): a native session's cap message
            // already reads "Your workspace admin can manage this on the web" (S14).
            Text(
                stream.error?.message?.takeIf { it.isNotBlank() } ?: stringResource(R.string.kernel_common_error),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag(AgentTags.TURN_ERROR),
            )
        }
    }
}

@Composable
private fun ThinkingRow(text: String, active: Boolean, key: String) {
    var open by rememberSaveable(key) { mutableStateOf(false) }
    val hasBody = text.isNotBlank()
    Column(
        Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainerLow, MaterialTheme.shapes.medium).testTag(AgentTags.thinking(key)),
    ) {
        Header(
            open = open,
            onToggle = { open = it },
            enabled = hasBody && !active,
            toggleTag = "${AgentTags.thinking(key)}.toggle",
            leading = { if (active) LoadingIndicatorSmall() else Box(Modifier.size(8.dp).background(MaterialTheme.colorScheme.outline, MaterialTheme.shapes.extraSmall)) },
        ) {
            Text(
                stringResource(if (active) R.string.kernel_thinking else R.string.kernel_thought),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        AnimatedVisibility(open && hasBody && !active) {
            Text(
                text,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
            )
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun LoadingIndicatorSmall() = LoadingIndicator(Modifier.size(20.dp).testTag(AgentTags.STAGE_SPINNER))

private fun ToolCallStatus.isRunning() = this == ToolCallStatus.RUNNING || this == ToolCallStatus.PENDING

/**
 * One tool call: its label and status; expands to its arguments and result. It spins only
 * while it runs in a [live] turn; a call an ended turn left unsettled reads as done.
 */
@Composable
fun ToolRow(tc: ToolCallState, live: Boolean = true) {
    var open by rememberSaveable(tc.toolCallId) { mutableStateOf(false) }
    val running = live && tc.status.isRunning()
    val details = tc.args != null || tc.result != null
    LiaisonOutlinedCard(Modifier.fillMaxWidth().testTag(AgentTags.tool(tc.toolCallId)), shape = MaterialTheme.shapes.medium) {
        Header(
            open = open,
            onToggle = { open = it },
            enabled = details,
            toggleTag = AgentTags.toolToggle(tc.toolCallId),
            leading = {
                if (running) {
                    LoadingIndicatorSmall()
                } else {
                    Icon(LiaisonIcons.Build, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
                }
            },
        ) {
            Text(toolLabel(tc, running), style = MaterialTheme.typography.bodyMedium)
            Text(
                stringResource(
                    when {
                        running -> R.string.native_kit_toolRunning
                        tc.status == ToolCallStatus.ERROR -> R.string.native_kit_toolFailed
                        else -> R.string.native_kit_toolSucceeded
                    },
                ),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        AnimatedVisibility(open && details) {
            Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                tc.args?.let {
                    Text(stringResource(R.string.native_kit_toolInput), style = MaterialTheme.typography.labelMedium)
                    Mono(it.pretty().take(MAX_DETAIL_CHARS))
                }
                tc.result?.let {
                    Text(stringResource(R.string.native_kit_toolResult), style = MaterialTheme.typography.labelMedium)
                    Mono(it.pretty().take(MAX_DETAIL_CHARS))
                }
            }
        }
    }
}

@Composable
private fun ToolGroup(run: List<ToolCallState>, key: String, live: Boolean) {
    var open by rememberSaveable(key) { mutableStateOf(false) }
    val running = live && run.any { it.status.isRunning() }
    Column(Modifier.fillMaxWidth().testTag(AgentTags.toolGroup(key)), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Header(
            open = open,
            onToggle = { open = it },
            enabled = true,
            toggleTag = "${AgentTags.toolGroup(key)}.toggle",
            leading = {
                if (running) LoadingIndicatorSmall() else Icon(LiaisonIcons.Build, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
            },
        ) {
            Text(stringResource(R.string.kernel_agentUi_usedTools, run.size.toString()), style = MaterialTheme.typography.bodyMedium)
        }
        AnimatedVisibility(open) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) { run.forEach { ToolRow(it, live) } }
        }
    }
}

@Composable
private fun Header(
    open: Boolean,
    onToggle: (Boolean) -> Unit,
    enabled: Boolean,
    toggleTag: String,
    leading: @Composable () -> Unit,
    content: @Composable () -> Unit,
) {
    val action = stringResource(if (open) R.string.native_kit_hideDetails else R.string.native_kit_showDetails)
    val toggle = if (enabled) {
        Modifier.toggleable(open, role = Role.Button, onValueChange = onToggle).testTag(toggleTag).semantics { stateDescription = action }
    } else {
        Modifier
    }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).then(toggle).padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) { leading() }
        Column(Modifier.weight(1f)) { content() }
        if (enabled) Icon(LiaisonIcons.ExpandMore, contentDescription = null, modifier = Modifier.rotate(if (open) 180f else 0f))
    }
}

private const val MAX_DETAIL_CHARS = 4_000


/** A chat with one agent: a turn's words sit on the answer surface (tool rows and cards stay beside it). */
val LocalAnswerSurface = androidx.compose.runtime.staticCompositionLocalOf { false }

/**
 * The surface an agent's words sit on in a chat with it: a soft bubble a step off the
 * background (the corner under the avatar tighter), leaving a gutter on the end side where the
 * person's bubbles sit. Only words go on it: a card is never drawn inside it.
 */
@Composable
fun AgentAnswerSurface(content: @Composable () -> Unit) {
    Box(
        Modifier
            .fillMaxWidth()
            .padding(end = 28.dp)
            .widthIn(max = 720.dp)
            .clip(AnswerShape)
            .background(MaterialTheme.colorScheme.surfaceContainer)
            .padding(horizontal = 14.dp, vertical = 11.dp)
            .testTag(AgentTags.ANSWER_SURFACE),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) { content() }
    }
}

private val AnswerShape = androidx.compose.foundation.shape.RoundedCornerShape(topStart = 6.dp, topEnd = 18.dp, bottomEnd = 18.dp, bottomStart = 18.dp)
