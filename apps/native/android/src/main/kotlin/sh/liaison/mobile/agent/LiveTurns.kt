// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.realtime.AgentStreamReducer
import sh.liaison.core.realtime.LiveAgentStream
import sh.liaison.core.realtime.persistedAgentTurn
import sh.liaison.mobile.R

/**
 * The narrow interface the conversation screen plugs agent turns in with:
 *
 * - [rememberLiveTurns] gives a thread's running turns (several agents at once, each its
 *   own block), opened in the realtime session ([sh.liaison.core.realtime.RealtimeSession.openThread]):
 *   seeded from `GET /api/agent/stream-state` when the conversation opens (a turn already
 *   running shows at once), resumed by the session on every reconnect, and evicted when the
 *   conversation's last view closes;
 * - [LiveTurn] draws one of them; [AgentReply] draws a landed agent message with the same
 *   block, so a finished turn becomes the message in place.
 *
 * The agent's name comes from the conversation (its participants); a personal agent reads
 * "{User}'s agent" as the server names it, never as the person it acts for.
 */
@Composable
fun rememberLiveTurns(threadId: String): List<LiveAgentStream> {
    val desk = LocalAgentDesk.current ?: return emptyList()
    val session by desk.realtime.collectAsState()
    val reducer: AgentStreamReducer = session?.agentStreams ?: return emptyList()
    // Open in the session: seeded now, resumed on every reconnect, forgotten with its last view.
    DisposableEffect(session, threadId) {
        val open = session?.openThread(threadId)
        onDispose { open?.close() }
    }
    val streams by reducer.streams.collectAsState()
    return remember(streams, threadId) { reducer.liveStreams(threadId) }
}

/** The key a live block keeps in a lazy list (stable while it streams). */
fun liveTurnKey(threadId: String, live: LiveAgentStream): String =
    "live.$threadId.${live.agentId ?: "agent"}" + if (live.replaced) ".${live.stream.turnId}" else ""

@Composable
fun LiveTurn(
    threadId: String,
    live: LiveAgentStream,
    agentName: String?,
    modifier: Modifier = Modifier,
    /** False in a chat with one agent: the conversation names it once at its top. */
    showHeader: Boolean = true,
) {
    AgentTurnBlock(
        stream = live.stream,
        agentName = agentName?.takeIf { it.isNotBlank() } ?: stringResource(R.string.kernel_agent),
        turnKey = liveTurnKey(threadId, live),
        modifier = modifier,
        showHeader = showHeader,
    )
}

/** A landed agent message, drawn as the turn it was (timeline, tools, cards). */
@Composable
fun AgentReply(
    messageId: String,
    content: String?,
    metadata: JsonObject?,
    agentName: String?,
    modifier: Modifier = Modifier,
    showHeader: Boolean = true,
) {
    val turn = remember(messageId, content, metadata) { persistedAgentTurn(content, metadata) }
    val interrupted = (metadata?.get("interrupted") as? JsonPrimitive)?.content == "true"
    AgentTurnBlock(
        stream = turn,
        agentName = agentName?.takeIf { it.isNotBlank() } ?: stringResource(R.string.kernel_agent),
        turnKey = "reply.$messageId",
        interrupted = interrupted,
        showHeader = showHeader,
        modifier = modifier,
    )
}
