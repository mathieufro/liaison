// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlin.math.max
import kotlin.math.min

/**
 * The live agent turns of every thread, built from `agent_stream` frames: a port of the
 * web's message store (apps/web/src/modules/threads/message-store.ts:
 * `handleWsAgentStreamEvent`, `applyAgentStreamFrame`, `seedAgentStreamState`,
 * `reconcileAgentStreamsWithServer`, `endLandedTurn`, `endTurnsAnsweredInPage`) with the
 * same rules:
 *
 * - blocks are keyed (thread, agent); a turn a newer turn of the same agent replaced keeps
 *   its own block (thread, agent, turn) until its reply lands;
 * - frames apply in per-turn `seq` order: a repeat is dropped, an early frame waits, and a
 *   gap still open after [GAP_WAIT_MS] reseeds the turn from `GET /api/agent/stream-state`
 *   (at most once per [RESEED_MIN_INTERVAL_MS]); a frame without `seq` (an older server)
 *   applies as it arrives;
 * - D11: a frame marked `unsequenced: true` (its seq was not recorded) is a gap: the turn
 *   reseeds at once, nothing newer applies before the snapshot, and the frame itself is
 *   applied only when the snapshot did not replace the block;
 * - the persisted reply (`kernel:message:create`) supersedes the live block.
 *
 * Confinement: call it from one confined dispatcher (the same as [scope]).
 */
class AgentStreamReducer(
    private val source: StreamStateSource?,
    private val scope: CoroutineScope,
    private val clock: Clock,
) {
    /** A run of the timeline; its text grows in a builder (a long turn is never re-copied per delta). */
    private class Run(val kind: Kind, text: String, val toolCallId: String?, val itemId: String?) {
        enum class Kind { REASONING, TEXT, TOOL }

        private val buf = StringBuilder(text)
        private var cached: String? = text

        val text: String get() = cached ?: buf.toString().also { cached = it }

        fun append(delta: String) {
            buf.append(delta)
            cached = null
        }
    }

    /**
     * One live block. Its text grows in builders, and its published state is kept until it
     * changes ([touch]): a frame of one turn re-materializes that block alone, never the others.
     */
    private class Block(
        var state: AgentStreamPhase = AgentStreamPhase.IDLE,
        content: String = "",
        reasoning: String = "",
        var reasoningStreaming: Boolean = false,
        var toolCalls: MutableList<ToolCallState> = mutableListOf(),
        var timeline: MutableList<Run> = mutableListOf(),
        var error: AgentStreamError? = null,
        var lastActivityAt: Long = 0,
        var replyRootId: String? = null,
        var turnId: String? = null,
        var askId: String? = null,
        var lastSeq: Long = 0,
        var heldReplyIds: MutableList<String> = mutableListOf(),
    ) {
        private val contentBuf = StringBuilder(content)
        private val reasoningBuf = StringBuilder(reasoning)
        private var published: AgentStreamState? = null

        var content: String
            get() = contentBuf.toString()
            set(value) {
                contentBuf.setLength(0)
                contentBuf.append(value)
            }

        var reasoning: String
            get() = reasoningBuf.toString()
            set(value) {
                reasoningBuf.setLength(0)
                reasoningBuf.append(value)
            }

        fun appendContent(delta: String) {
            contentBuf.append(delta)
        }

        fun appendReasoning(delta: String) {
            reasoningBuf.append(delta)
        }

        /** Something changed: the next publish re-materializes this block. */
        fun touch() {
            published = null
        }

        fun state(): AgentStreamState = published ?: toState().also { published = it }

        private fun toState() = AgentStreamState(
            state = state,
            content = content,
            reasoning = reasoning,
            reasoningStreaming = reasoningStreaming,
            toolCalls = toolCalls.toList(),
            timeline = timeline.map {
                when (it.kind) {
                    Run.Kind.REASONING -> TimelineEntry.Reasoning(it.text, it.itemId)
                    Run.Kind.TEXT -> TimelineEntry.Text(it.text, it.itemId)
                    Run.Kind.TOOL -> TimelineEntry.Tool(it.toolCallId ?: "", it.itemId)
                }
            },
            error = error,
            lastActivityAt = lastActivityAt,
            replyRootId = replyRootId,
            turnId = turnId,
            askId = askId,
            lastSeq = lastSeq,
            heldReplyIds = heldReplyIds.toList(),
        )
    }

    private class Frame(val action: String, val data: JsonObject)

    private class Pending(val threadId: String) {
        val frames = LinkedHashMap<Long, Frame>()
        var timer: Job? = null
        var reseeding = false
        var lastReseedAt: Long? = null

        /** D11: an unsequenced frame arrived; everything waits for the reseed. */
        var blocked = false
        val unsequenced = mutableListOf<Frame>()
    }

    private val blocks = LinkedHashMap<StreamKey, Block>()

    /** Turns whose end this client saw (a terminal frame, or the reply naming the turn). */
    private val endedTurns = HashSet<StreamKey>()
    private val turnEndsSeen = HashMap<String, Int>()

    /** Replies (agent, turn) the loaded pages or the socket brought, per thread. */
    private val landedReplies = HashMap<String, MutableSet<StreamKey>>()
    private val pending = HashMap<StreamKey, Pending>()

    private val _streams = MutableStateFlow<Map<StreamKey, AgentStreamState>>(emptyMap())

    /** Every block, in the order the web keeps them. Idle blocks are included. */
    val streams: StateFlow<Map<StreamKey, AgentStreamState>> = _streams.asStateFlow()

    // --- Reads ---

    /** One agent's live block in a thread (the current turn, not a replaced one). */
    fun agentStream(threadId: String, agentId: String?): AgentStreamState =
        _streams.value[current(threadId, agentId)] ?: AgentStreamState.IDLE

    /** With no agent named: the thread's first live, not replaced, run. */
    fun agentStream(threadId: String): AgentStreamState =
        liveStreams(threadId).firstOrNull { !it.replaced }?.stream
            ?: _streams.value[current(threadId, null)]
            ?: AgentStreamState.IDLE

    /** The channel's run: the oldest live run not answering in a reply thread. */
    fun channelAgentStream(threadId: String): AgentStreamState =
        liveStreams(threadId).firstOrNull { it.stream.replyRootId == null && !it.replaced }?.stream
            ?: AgentStreamState.IDLE

    /** Every non-idle run of a thread: replaced turns first, then by last activity. */
    fun liveStreams(threadId: String): List<LiveAgentStream> =
        _streams.value.entries
            .filter { it.key.threadId == threadId && it.value.state != AgentStreamPhase.IDLE }
            .map { LiveAgentStream(it.key.agentId, it.value, it.key.replacedTurnId != null) }
            .sortedWith(compareBy<LiveAgentStream>({ if (it.replaced) 0 else 1 }, { it.stream.lastActivityAt }))

    // --- Inputs ---

    /** Routes what the reducer cares about from the socket: agent_stream frames and message creates. */
    fun consume(event: RealtimeEvent) {
        when (event) {
            is RealtimeEvent.AgentStream -> handle(event.action, event.data)
            is RealtimeEvent.Event -> {
                val p = event.payload
                val data = p.data as? JsonObject
                if (p.entity == "message" && p.action == "create" && data != null) {
                    val threadId = data.str("threadId")?.ifEmpty { null } ?: return
                    onMessageCreated(threadId, LandedMessage.fromJson(data))
                }
            }
            else -> Unit
        }
    }

    /** One `agent_stream` frame (`handleWsAgentStreamEvent`). */
    fun handle(action: String, data: JsonObject) {
        handleFrame(action, data)
        publish()
    }

    /** A persisted message arrived (`kernel:message:create`): an agent's reply ends its turn's block. */
    fun onMessageCreated(threadId: String, message: LandedMessage) {
        if (message.authorType == "agent") {
            val agentId = message.authorAgentId?.ifEmpty { null }
            if (message.turnId != null) landedReplies.getOrPut(threadId) { HashSet() } += replaced(threadId, agentId, message.turnId)
            endLandedTurn(threadId, agentId, message.turnId, message.id, message.content, message.carriesTimeline)
        }
        publish()
    }

    /** A page of messages loaded: the replies it holds end the live blocks of their turns. */
    fun onMessagesLoaded(threadId: String, page: List<LandedMessage>) {
        for (m in page) {
            val turnId = if (m.authorType == "agent") m.turnId else null
            if (turnId == null) continue
            val agentId = m.authorAgentId?.ifEmpty { null }
            val key = replaced(threadId, agentId, turnId)
            landedReplies.getOrPut(threadId) { HashSet() } += key
            endedTurns += key
            for ((k, stream) in blocks.entries.toList()) {
                if (k.threadId != threadId || stream.turnId != turnId || k.agentId != agentId) continue
                if (k.replacedTurnId != null) blocks.remove(k) else blocks[k] = Block()
            }
        }
        publish()
    }

    /**
     * Seeds the live blocks of a thread that may have a run in flight (late join, reload,
     * reconnect). `replace` (a reconnect, a gap): a snapshot newer than a live block's last
     * frame replaces it; otherwise a live block is fresher than any snapshot.
     */
    suspend fun seed(threadId: String, replace: Boolean = false) {
        seedInternal(threadId, replace)
        publish()
    }

    /** A resync (`sync`, a reconnect): every open thread reseeds with replace. */
    fun resync(threadIds: Collection<String>) {
        for (threadId in threadIds) scope.launch { seed(threadId, replace = true) }
    }

    /**
     * Asks the server whether the blocks quiet for [RECHECK_QUIET_MS] still run, ends the
     * ones it no longer runs, and catches a block up when the server drew past it.
     */
    suspend fun reconcileWithServer(threadId: String) {
        val askedAt = clock.nowMs()
        val snap = fetch(threadId) ?: return
        val runs = if (snap.bool("active") != true) emptyList() else runsOf(snap)
        for ((key, stream) in blocks.entries.toList()) {
            if (key.threadId != threadId || stream.state != AgentStreamPhase.STREAMING) continue
            if (stream.lastActivityAt > askedAt - RECHECK_QUIET_MS) continue
            val agentId = key.agentId
            val run = runs.firstOrNull { r ->
                if (agentOf(r) != agentId) return@firstOrNull false
                val runTurn = r.nonEmptyStr("turnId")
                stream.turnId == null || runTurn == null || runTurn == stream.turnId
            }
            if (run != null) {
                stream.touch()
                stream.lastActivityAt = askedAt
                val snapSeq = run.num("seq")?.takeIf { it > 0 }?.toLong()
                if (snapSeq != null && snapSeq > stream.lastSeq) {
                    run.str("content")?.let { stream.content = it }
                    run.str("reasoning")?.let { stream.reasoning = it }
                    stream.reasoningStreaming = run.bool("reasoningStreaming") == true
                    parseToolCalls(run["toolCalls"])?.let { stream.toolCalls = it.toMutableList() }
                    parseTimeline(run["timeline"])?.let { stream.timeline = it.map { runOf(it) }.toMutableList() }
                    stream.lastSeq = snapSeq
                }
                continue
            }
            noteTurnEnded(threadId, agentId, stream.turnId)
            if (key.replacedTurnId != null) blocks.remove(key) else blocks[key] = Block()
        }
        publish()
    }

    /** The thread's last view closed: its blocks and waiting frames go. */
    fun evictThread(threadId: String) {
        blocks.keys.removeAll { it.threadId == threadId }
        for (key in pending.keys.filter { it.threadId == threadId }) dropPending(key)
        landedReplies.remove(threadId)
        publish()
    }

    /** Session teardown. */
    fun reset() {
        for (key in pending.keys.toList()) dropPending(key)
        blocks.clear()
        endedTurns.clear()
        turnEndsSeen.clear()
        landedReplies.clear()
        publish()
    }

    // --- The port ---

    private fun handleFrame(action: String, data: JsonObject) {
        if (action == "open_tab") return
        if (action !in STREAM_ACTIONS) return
        val threadId = data.str("threadId")?.ifEmpty { null } ?: return
        val seq = frameSeq(data)
        val agentId = agentOf(data)
        val turnId = data.nonEmptyStr("turnId")
        val key = pendingKey(threadId, agentId, turnId)
        when (action) {
            "accepted" -> return applyAcceptedTurn(threadId, agentId, turnId, data)
            "withdrawn" -> return withdrawAcceptedTurn(threadId, agentId, turnId)
        }
        if (action == "start" && seq != null) {
            // A `start` this block already drew past (a late copy) restarts nothing.
            if (turnId != null) {
                val block = blocks[current(threadId, agentId)]
                if (block != null && block.state != AgentStreamPhase.IDLE && block.turnId == turnId && seq <= block.lastSeq) return
            }
            applyFrame(action, data)
            // Frames of this turn that overtook its start follow it now.
            drainPending(key)
            return
        }
        if (action == "start" || action == "clear") {
            dropPending(key)
            applyFrame(action, data)
            return
        }
        if (action == "resume") return rewindAgentStream(key, threadId, agentId, turnId, data)
        val terminal = action == "done" || action == "error"
        if (seq == null) {
            if (data.bool("unsequenced") == true && !terminal) return holdUnsequenced(key, threadId, action, data)
            if (terminal && pending[key]?.blocked == true) {
                releaseHeld(key)
                flushPending(key)
                dropPending(key)
            }
            applyFrame(action, data)
            return
        }
        val last = lastSeqFor(threadId, agentId, turnId) ?: return
        if (seq <= last) return
        if (terminal) {
            // The end of the turn: what waited for a gap is drawn first, in order.
            releaseHeld(key)
            flushPending(key, seq)
            dropPending(key)
            applyFrame(action, data)
            return
        }
        if (pending[key]?.blocked != true && seq == last + 1) {
            applyFrame(action, data)
            drainPending(key)
            return
        }
        val p = pending.getOrPut(key) { Pending(threadId) }
        p.frames[seq] = Frame(action, data)
        if (!p.blocked) armGapTimer(key, GAP_WAIT_MS)
    }

    /** The server took a turn on (requester's views): its block shows at once, as a start would. */
    private fun applyAcceptedTurn(threadId: String, agentId: String?, turnId: String?, data: JsonObject) {
        if (turnId == null) return
        if (replaced(threadId, agentId, turnId) in endedTurns || replyLoaded(threadId, agentId, turnId)) return
        val cur = blocks[current(threadId, agentId)]
        if (cur != null && cur.state != AgentStreamPhase.IDLE && cur.turnId == turnId) return
        if (blocks[replaced(threadId, agentId, turnId)] != null) return
        applyFrame("start", JsonObject(data - "seq"))
    }

    /** A turn taken on ended before its start: the block it showed, with nothing drawn, goes. */
    private fun withdrawAcceptedTurn(threadId: String, agentId: String?, turnId: String?) {
        if (turnId == null) return
        val currentKey = current(threadId, agentId)
        val cur = blocks[currentKey]
        if (cur?.turnId == turnId && cur.state != AgentStreamPhase.IDLE && cur.lastSeq == 0L) blocks[currentKey] = Block()
        val replacedKey = replaced(threadId, agentId, turnId)
        val old = blocks[replacedKey]
        if (old != null && old.lastSeq == 0L) blocks.remove(replacedKey)
    }

    /** A turn another process took over: forget what was drawn past `rewindToSeq` and reseed. */
    private fun rewindAgentStream(key: StreamKey, threadId: String, agentId: String?, turnId: String?, data: JsonObject) {
        dropPending(key)
        val rewindTo = data.num("rewindToSeq")?.takeIf { it >= 0 }?.toLong() ?: 0
        val block = blocks[current(threadId, agentId)]
        if (block != null && block.state != AgentStreamPhase.IDLE && (turnId == null || block.turnId == null || block.turnId == turnId)) {
            block.lastSeq = min(block.lastSeq, rewindTo)
            block.touch()
        }
        if (source == null) return
        scope.launch {
            try {
                seedInternal(threadId, replace = true)
            } finally {
                if (pending.containsKey(key)) flushPending(key)
                publish()
            }
        }
    }

    /** D11: an unsequenced frame is a gap; the turn reseeds before anything newer applies. */
    private fun holdUnsequenced(key: StreamKey, threadId: String, action: String, data: JsonObject) {
        val p = pending.getOrPut(key) { Pending(threadId) }
        p.unsequenced += Frame(action, data)
        if (p.blocked) return
        p.blocked = true
        p.timer?.cancel()
        p.timer = null
        scope.launch { reseedAfterUnsequenced(key, p) }
    }

    private suspend fun reseedAfterUnsequenced(key: StreamKey, p: Pending) {
        val since = p.lastReseedAt?.let { clock.nowMs() - it }
        if (since != null && since < RESEED_MIN_INTERVAL_MS) delay(RESEED_MIN_INTERVAL_MS - since)
        if (pending[key] !== p || !p.blocked) return
        var seeded: Set<StreamKey> = emptySet()
        if (source != null) {
            p.reseeding = true
            p.lastReseedAt = clock.nowMs()
            try {
                seeded = seedInternal(p.threadId, replace = true)
            } finally {
                p.reseeding = false
            }
        }
        if (pending[key] !== p) return publish()
        val held = p.unsequenced.toList()
        p.unsequenced.clear()
        p.blocked = false
        // The snapshot holds what the unsequenced frames carried; without one they draw as sent.
        if (key !in seeded) for (frame in held) applyFrame(frame.action, frame.data)
        drainPending(key)
        if (pending[key] === p) flushPending(key)
        publish()
    }

    private fun releaseHeld(key: StreamKey) {
        val p = pending[key] ?: return
        if (!p.blocked) return
        val held = p.unsequenced.toList()
        p.unsequenced.clear()
        p.blocked = false
        for (frame in held) applyFrame(frame.action, frame.data)
    }

    /** The seq a frame of this turn follows; null when the frame would be dropped anyway. */
    private fun lastSeqFor(threadId: String, agentId: String?, turnId: String?): Long? {
        val cur = blocks[current(threadId, agentId)]
        var block = cur
        if (turnId != null && cur?.turnId != turnId) {
            block = blocks[replaced(threadId, agentId, turnId)]
            if (block == null && cur?.turnId != null) return null
        }
        if (block == null || block.state == AgentStreamPhase.IDLE) {
            if (turnId != null && (replaced(threadId, agentId, turnId) in endedTurns || replyLoaded(threadId, agentId, turnId))) {
                return null
            }
            return 0
        }
        return block.lastSeq
    }

    private fun dropPending(key: StreamKey) {
        val p = pending.remove(key) ?: return
        p.timer?.cancel()
        p.timer = null
    }

    /** Apply the waiting frames that now follow the block, in order. */
    private fun drainPending(key: StreamKey) {
        val p = pending[key] ?: return
        if (p.blocked) return
        while (true) {
            val sample = p.frames.values.firstOrNull() ?: break
            val last = lastSeqFor(p.threadId, agentOf(sample.data), sample.data.nonEmptyStr("turnId"))
            if (last == null) {
                p.frames.clear()
                break
            }
            p.frames.keys.removeAll { it <= last }
            val next = p.frames.remove(last + 1) ?: break
            applyFrame(next.action, next.data)
        }
        if (p.frames.isEmpty() && !p.reseeding) dropPending(key)
    }

    /** Apply every waiting frame in seq order, across the gaps nothing can fill. */
    private fun flushPending(key: StreamKey, below: Long = Long.MAX_VALUE) {
        val p = pending[key] ?: return
        for (seq in p.frames.keys.sorted()) {
            if (seq >= below) break
            val frame = p.frames.remove(seq) ?: continue
            val last = lastSeqFor(p.threadId, agentOf(frame.data), frame.data.nonEmptyStr("turnId"))
            if (last == null || seq <= last) continue
            applyFrame(frame.action, frame.data)
        }
        if (p.frames.isEmpty() && !p.reseeding && !p.blocked) dropPending(key)
    }

    private fun armGapTimer(key: StreamKey, delayMs: Long) {
        val p = pending[key] ?: return
        if (p.timer != null) return
        p.timer = scope.launch {
            delay(delayMs)
            p.timer = null
            closeGap(key)
        }
    }

    /** A gap outlived its wait: reseed the turn from the server, then go on. */
    private suspend fun closeGap(key: StreamKey) {
        val p = pending[key] ?: return
        if (p.reseeding || p.blocked) return
        drainPending(key)
        if (p.frames.isEmpty()) return publish()
        val since = p.lastReseedAt?.let { clock.nowMs() - it }
        if (since != null && since < RESEED_MIN_INTERVAL_MS) {
            armGapTimer(key, RESEED_MIN_INTERVAL_MS - since)
            return publish()
        }
        if (source != null) {
            p.reseeding = true
            p.lastReseedAt = clock.nowMs()
            try {
                seedInternal(p.threadId, replace = true)
            } finally {
                p.reseeding = false
            }
        }
        // What the snapshot did not cover is drawn in order across the gap.
        if (pending[key] === p) flushPending(key)
        publish()
    }

    /** Returns the pending keys of the runs it seeded. */
    private suspend fun seedInternal(threadId: String, replace: Boolean): Set<StreamKey> {
        // An end the socket delivers while the snapshot is on the wire makes it stale.
        val endsBefore = turnEndsSeen[threadId] ?: 0
        val snap = fetch(threadId) ?: return emptySet()
        if (snap.bool("active") != true) return emptySet()
        if ((turnEndsSeen[threadId] ?: 0) != endsBefore) return emptySet()
        val runs = runsOf(snap)
        val seeded = HashSet<StreamKey>()
        runs.forEachIndexed { index, run ->
            val agentId = agentOf(run)
            val turnId = run.nonEmptyStr("turnId")
            // A newer run of the same agent (listed oldest first) replaced this one.
            val isReplaced = turnId != null && runs.drop(index + 1).any { agentOf(it) == agentId }
            val key = if (isReplaced) replaced(threadId, agentId, turnId) else current(threadId, agentId)
            val snapSeq = run.num("seq")?.takeIf { it > 0 }?.toLong()
            val block = blocks[key]
            if (block != null && block.state != AgentStreamPhase.IDLE) {
                if (!replace || snapSeq == null) return@forEachIndexed
                if (turnId != null && block.turnId != null && block.turnId != turnId) return@forEachIndexed
                if (snapSeq <= block.lastSeq) return@forEachIndexed
            }
            if (turnId != null && (replaced(threadId, agentId, turnId) in endedTurns || replyLoaded(threadId, agentId, turnId))) {
                return@forEachIndexed
            }
            blocks[key] = Block(
                state = AgentStreamPhase.STREAMING,
                content = run.str("content") ?: "",
                reasoning = run.str("reasoning") ?: "",
                reasoningStreaming = run.bool("reasoningStreaming") == true,
                toolCalls = (parseToolCalls(run["toolCalls"]) ?: emptyList()).toMutableList(),
                timeline = (parseTimeline(run["timeline"]) ?: emptyList()).map { runOf(it) }.toMutableList(),
                lastActivityAt = clock.nowMs(),
                replyRootId = block?.replyRootId,
                turnId = turnId,
                askId = run.nonEmptyStr("askId"),
                lastSeq = snapSeq ?: 0,
                heldReplyIds = block?.heldReplyIds ?: mutableListOf(),
            )
            val pk = pendingKey(threadId, agentId, turnId)
            seeded += pk
            // Frames that arrived while the snapshot was on the wire follow it now.
            drainPending(pk)
        }
        return seeded
    }

    /** Apply one frame to the block of its turn (`applyAgentStreamFrame`). */
    private fun applyFrame(action: String, data: JsonObject) {
        val threadId = data.str("threadId") ?: return
        val seq = frameSeq(data)
        val itemId = data.nonEmptyStr("itemId")
        val agentId = agentOf(data)
        val turnId = data.nonEmptyStr("turnId")
        val askId = data.nonEmptyStr("askId")
        val currentKey = current(threadId, agentId)
        if (action == "done" || action == "error" || action == "clear") noteTurnEnded(threadId, agentId, turnId)
        var key = currentKey
        val cur = blocks[currentKey]
        if (action == "start") {
            val curTurn = cur?.turnId
            if (turnId != null && curTurn != null && curTurn != turnId && cur.state == AgentStreamPhase.STREAMING) {
                // The running turn keeps its block under its own key until its reply lands.
                blocks[replaced(threadId, agentId, curTurn)] = cur
            }
            if (turnId != null) blocks.remove(replaced(threadId, agentId, turnId))
        } else if (turnId != null && cur?.turnId != turnId) {
            val replacedKey = replaced(threadId, agentId, turnId)
            if (blocks[replacedKey] != null) {
                if (action == "done" || action == "error" || action == "clear") {
                    blocks.remove(replacedKey)
                    return
                }
                key = replacedKey
            } else if (cur?.turnId != null) {
                // A frame of another turn no block holds (its reply already landed).
                return
            }
        }
        val stream = if (key == currentKey) blocks.getOrPut(currentKey) { Block() } else blocks.getValue(key)
        val now = clock.nowMs()
        stream.touch()
        if (action != "clear") stream.lastActivityAt = now
        if (seq != null && action != "start") stream.lastSeq = max(stream.lastSeq, seq)
        val rootId = data.str("replyRootId")?.ifEmpty { null }
        if (rootId != null) stream.replyRootId = rootId

        when (action) {
            "start" -> blocks[key] = Block(
                state = AgentStreamPhase.STREAMING,
                lastActivityAt = now,
                replyRootId = rootId,
                turnId = turnId,
                askId = askId,
                lastSeq = seq ?: 0,
            )
            "reasoning" -> {
                val delta = data.str("delta")
                if (delta.isNullOrEmpty()) return
                stream.state = AgentStreamPhase.STREAMING
                stream.reasoningStreaming = true
                stream.appendReasoning(delta)
                appendRun(stream, Run.Kind.REASONING, delta, itemId)
            }
            "delta" -> {
                val delta = data.str("delta")
                if (delta.isNullOrEmpty()) return
                stream.state = AgentStreamPhase.STREAMING
                // The answer has started: the live thinking block collapses.
                stream.reasoningStreaming = false
                stream.appendContent(delta)
                appendRun(stream, Run.Kind.TEXT, delta, itemId)
            }
            "tool_call" -> {
                stream.state = AgentStreamPhase.STREAMING
                // A tool starting ends the thinking before it: only the live stage is in progress.
                stream.reasoningStreaming = false
                val toolCallId = data.str("toolCallId") ?: return
                // A re-sent call of an item already drawn keeps its place.
                if (itemId != null &&
                    (stream.timeline.any { it.itemId == itemId } || stream.toolCalls.any { it.toolCallId == toolCallId })
                ) {
                    return
                }
                stream.toolCalls += ToolCallState(
                    toolCallId = toolCallId,
                    toolName = data.str("toolName") ?: "",
                    args = data["args"],
                    status = ToolCallStatus.RUNNING,
                    summary = data.nonEmptyStr("summary"),
                    readOnly = data.bool("readOnly"),
                    appLabel = data.nonEmptyStr("appLabel"),
                    runningLabel = data.nonEmptyStr("runningLabel"),
                    runningLabelKey = data.nonEmptyStr("runningLabelKey"),
                )
                stream.timeline += Run(Run.Kind.TOOL, "", toolCallId, itemId)
            }
            "tool_result" -> {
                val result: JsonElement? = data["result"]
                val isError = (result as? JsonObject)?.get("error")?.let { it !is JsonNull } == true
                val index = stream.toolCalls.indexOfFirst { it.toolCallId == data.str("toolCallId") }
                if (index >= 0) {
                    val call = stream.toolCalls[index]
                    stream.toolCalls[index] = call.copy(
                        result = result,
                        status = if (isError) ToolCallStatus.ERROR else ToolCallStatus.COMPLETED,
                        card = data["card"] as? JsonObject ?: call.card,
                        cardError = data["cardError"] as? JsonObject ?: call.cardError,
                    )
                }
            }
            "done" -> {
                stream.reasoningStreaming = false
                settleOpenCalls(stream, ToolCallStatus.COMPLETED)
                if (stream.state != AgentStreamPhase.IDLE) stream.state = AgentStreamPhase.COMPLETE
            }
            "error" -> {
                stream.reasoningStreaming = false
                settleOpenCalls(stream, ToolCallStatus.ERROR)
                stream.state = AgentStreamPhase.ERROR
                stream.error = AgentStreamError(data.str("message"), data.str("code"))
            }
            "clear" -> blocks[key] = Block()
        }
    }

    /**
     * The turn ended: a call whose result never reached this stream (a dropped frame, a cancel)
     * is no longer running, so nothing in the ended turn shows as in progress.
     */
    private fun settleOpenCalls(stream: Block, to: ToolCallStatus) {
        for (i in stream.toolCalls.indices) {
            val call = stream.toolCalls[i]
            if (call.status == ToolCallStatus.RUNNING || call.status == ToolCallStatus.PENDING) {
                stream.toolCalls[i] = call.copy(status = to)
            }
        }
    }

    /** Extend a reasoning or text run: by its item when named, else the trailing run of its kind. */
    private fun appendRun(stream: Block, kind: Run.Kind, delta: String, itemId: String?) {
        if (itemId != null) {
            val entry = stream.timeline.firstOrNull { it.itemId == itemId }
            if (entry != null && entry.kind == kind) entry.append(delta) else stream.timeline += Run(kind, delta, null, itemId)
            return
        }
        val last = stream.timeline.lastOrNull()
        if (last?.kind == kind) last.append(delta) else stream.timeline += Run(kind, delta, null, null)
    }

    /** A reply landed: it ends the block of the turn it names (`endLandedTurn`). */
    private fun endLandedTurn(
        threadId: String,
        agentId: String?,
        turnId: String?,
        messageId: String?,
        content: String?,
        carriesTimeline: Boolean,
    ) {
        val key = current(threadId, agentId)
        val cur = blocks[key]
        noteTurnEnded(threadId, agentId, turnId)
        if (turnId != null) {
            blocks.remove(replaced(threadId, agentId, turnId))
            if (cur?.turnId != null && cur.turnId != turnId) return
            blocks[key] = Block()
            return
        }
        if (cur?.turnId != null && cur.state == AgentStreamPhase.STREAMING && !carriesTimeline) {
            // The outbox's copy, written before the reply's metadata: the live block stays
            // the turn's only view until the copy naming the turn lands.
            if (messageId != null && sameAnswer(cur.content, content) && messageId !in cur.heldReplyIds) {
                cur.heldReplyIds += messageId
                cur.touch()
            }
            return
        }
        blocks[key] = Block()
    }

    private fun noteTurnEnded(threadId: String, agentId: String?, turnId: String?) {
        turnEndsSeen[threadId] = (turnEndsSeen[threadId] ?: 0) + 1
        if (turnId != null) endedTurns += replaced(threadId, agentId, turnId)
    }

    private fun replyLoaded(threadId: String, agentId: String?, turnId: String): Boolean =
        landedReplies[threadId]?.contains(replaced(threadId, agentId, turnId)) == true

    private suspend fun fetch(threadId: String): JsonObject? {
        val src = source ?: return null
        return try {
            src.streamState(threadId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    private fun publish() {
        _streams.value = blocks.entries.associate { it.key to it.value.state() }
    }

    companion object {
        /** How long a frame waits for the frames before it before the turn is reseeded. */
        const val GAP_WAIT_MS: Long = 500

        /** Reseeds of one turn are at least this far apart. */
        const val RESEED_MIN_INTERVAL_MS: Long = 1_000

        /** A live block with no frame for this long is checked against the server. */
        const val RECHECK_QUIET_MS: Long = 15_000

        /** Whitespace aside, one within the other and nearly as long. */
        private const val SAME_ANSWER_MIN_RATIO = 0.9

        private val STREAM_ACTIONS = setOf(
            "accepted", "withdrawn", "start", "reasoning", "delta", "tool_call", "tool_result",
            "resume", "done", "error", "clear",
        )

        private val WHITESPACE = Regex("\\s+")

        private fun current(threadId: String, agentId: String?) = StreamKey(threadId, agentId, null)

        private fun replaced(threadId: String, agentId: String?, turnId: String) = StreamKey(threadId, agentId, turnId)

        private fun pendingKey(threadId: String, agentId: String?, turnId: String?) =
            if (turnId != null) replaced(threadId, agentId, turnId) else current(threadId, agentId)

        private fun agentOf(data: JsonObject): String? = data.str("agentId")?.ifEmpty { null }

        private fun frameSeq(data: JsonObject): Long? = data.num("seq")?.takeIf { it > 0 }?.toLong()

        private fun runsOf(snap: JsonObject): List<JsonObject> =
            (snap["streams"] as? JsonArray)?.mapNotNull { it as? JsonObject } ?: listOf(snap)

        private fun runOf(entry: TimelineEntry): Run = when (entry) {
            is TimelineEntry.Reasoning -> Run(Run.Kind.REASONING, entry.text, null, entry.itemId)
            is TimelineEntry.Text -> Run(Run.Kind.TEXT, entry.text, null, entry.itemId)
            is TimelineEntry.Tool -> Run(Run.Kind.TOOL, "", entry.toolCallId, entry.itemId)
        }

        internal fun sameAnswer(live: String, reply: String?): Boolean {
            if (reply == null) return false
            val a = live.replace(WHITESPACE, "")
            val b = reply.replace(WHITESPACE, "")
            if (a.isEmpty() || b.isEmpty()) return false
            val (shorter, longer) = if (a.length <= b.length) a to b else b to a
            return longer.contains(shorter) && shorter.length >= longer.length * SAME_ANSWER_MIN_RATIO
        }
    }
}
