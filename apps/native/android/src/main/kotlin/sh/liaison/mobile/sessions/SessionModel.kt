// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.sessions

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.UUID
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ListNodeSessionEventsDataEventsItem
import sh.liaison.core.contract.ListNodeSessionsDataSessionsItem
import sh.liaison.core.contract.SendNodeSessionCommandRequest
import sh.liaison.core.contract.SendNodeSessionCommandRequestAnswer
import sh.liaison.core.contract.SendNodeSessionCommandRequestAnswerPayload
import sh.liaison.core.contract.SendNodeSessionCommandRequestMarkDone
import sh.liaison.core.contract.SendNodeSessionCommandRequestMarkDonePayload
import sh.liaison.core.contract.SendNodeSessionCommandRequestMessage
import sh.liaison.core.contract.SendNodeSessionCommandRequestMessagePayload
import sh.liaison.core.contract.SendNodeSessionCommandRequestPermissionDecision
import sh.liaison.core.contract.SendNodeSessionCommandRequestPermissionDecisionPayload
import sh.liaison.core.contract.SendNodeSessionCommandRequestPermissionDecisionPayloadScope
import sh.liaison.core.contract.SendNodeSessionCommandRequestStop
import sh.liaison.core.contract.SendNodeSessionCommandRequestStopPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.mobile.UnlockResult
import sh.liaison.mobile.app.DeviceAuthenticator
import sh.liaison.mobile.app.GatedAction

/** A waiting request's kind. */
enum class RequestKind { PERMISSION, QUESTION, PLAN }

/** One question of a request: [multiSelect] lets the user pick several options; no options = free text. */
data class QuestionPrompt(val question: String, val header: String?, val options: List<String>, val multiSelect: Boolean = false)

/** What "Allow for this session" covers, as the computer remembers it (desktop session-asks.ts ruleTarget). */
sealed interface AllowScope {
    /** This exact command (a `git push` to the same remote and branch). */
    data object Command : AllowScope

    /** Any file of [dir] for [tool] (Read, Write, Edit, ...). */
    data class Folder(val tool: String, val dir: String) : AllowScope

    /** Any page of [host]. */
    data class Host(val host: String) : AllowScope

    /** Any web search. */
    data object Search : AllowScope

    /** This exact request. */
    data object Same : AllowScope
}

/** One line of the transcript, in seq order. */
sealed interface TranscriptItem {
    val seq: Long

    data class User(override val seq: Long, val text: String) : TranscriptItem

    data class Text(override val seq: Long, val text: String, val thinking: Boolean) : TranscriptItem

    /** A tool call folded with its result (tap to expand). */
    data class Tool(override val seq: Long, val id: String, val name: String, val argument: String, val result: String? = null, val failed: Boolean = false) : TranscriptItem

    data class Request(
        override val seq: Long,
        val requestId: String,
        val kind: RequestKind,
        val tool: String,
        val argument: String,
        val reason: String,
        val questions: List<QuestionPrompt>,
        val plan: String,
        val pending: Boolean,
        /** How it was decided (web DECISIONS: allow, allow_session, deny, answered, expired), here or on another device. */
        val outcome: String? = null,
        /** A permission's WHOLE input, as it will run (SES-5): the full command, else every field. */
        val input: String = "",
        /** What "Allow for this session" lets run again without asking (the computer's own rule). */
        val sessionScope: AllowScope = AllowScope.Same,
    ) : TranscriptItem

    data class Status(override val seq: Long, val status: String, val reason: String) : TranscriptItem

    data class Result(override val seq: Long, val text: String, val isError: Boolean) : TranscriptItem
}

/**
 * The transcript reducer (web transcript.ts, main thread only): events applied by seq,
 * each seq once (a reconnect's replay or a frame after a pull adds nothing twice), a tool
 * result folded into its call, a decision closing its request card. Paths are shown
 * relative to the session's folder; a home folder never shows.
 */
class Transcript(private val folderPath: String? = null) {
    private val items = mutableListOf<TranscriptItem>()
    private val seen = HashSet<Long>()
    private val earlyResults = HashMap<String, Pair<String, Boolean>>()
    private val earlyDecisions = HashMap<String, String>()
    var lastSeq: Long = 0
        private set

    fun items(): List<TranscriptItem> = items.toList()

    fun apply(events: List<ListNodeSessionEventsDataEventsItem>) = events.forEach { apply(it) }

    fun apply(e: ListNodeSessionEventsDataEventsItem) {
        if (!seen.add(e.seq)) return
        if (e.seq > lastSeq) lastSeq = e.seq
        if (e.parentToolUseId != null) return
        val p = e.payload as? JsonObject ?: JsonObject(emptyMap())
        when (e.type) {
            "tool_result" -> {
                val id = p.str("id")
                val text = shown(resultText(p["output"] ?: p["content"] ?: p["text"]))
                val failed = p.bool("isError")
                val i = items.indexOfFirst { it is TranscriptItem.Tool && it.id == id }
                if (i >= 0) items[i] = (items[i] as TranscriptItem.Tool).copy(result = text, failed = failed) else earlyResults[id] = text to failed
                return
            }
            "decision" -> {
                val id = p.str("requestId")
                val outcome = p.str("outcome")
                val i = items.indexOfFirst { it is TranscriptItem.Request && it.requestId == id }
                if (i >= 0) items[i] = (items[i] as TranscriptItem.Request).copy(pending = false, outcome = outcome) else earlyDecisions[id] = outcome
                return
            }
        }
        val item = itemOf(e.seq, e.type, p) ?: return
        val at = items.indexOfFirst { it.seq > item.seq }
        if (at < 0) items += item else items.add(at, item)
    }

    /** The seq below which older lines were dropped or never read (SES-8); null: it holds the session from its start. */
    var earlierBefore: Long? = null
        private set

    /** Keeps the newest [max] lines (a long session's memory stays bounded); Load earlier reads the rest back. */
    fun trimTo(max: Int) {
        if (items.size <= max) return
        val drop = items.size - max
        val cut = items[drop].seq
        items.subList(0, drop).clear()
        seen.removeAll { it < cut }
        earlierBefore = cut
    }

    /** An earlier page (`?before`): its lines go in seq order; [complete] when nothing older is left. */
    fun applyEarlier(events: List<ListNodeSessionEventsDataEventsItem>, complete: Boolean) {
        apply(events)
        earlierBefore = if (complete) null else events.minOfOrNull { it.seq } ?: earlierBefore
    }

    /** An answer sent from this device: the card closes (with its [outcome]) before the decision event lands. */
    fun answered(requestId: String, outcome: String) {
        val i = items.indexOfFirst { it is TranscriptItem.Request && it.requestId == requestId }
        if (i >= 0) items[i] = (items[i] as TranscriptItem.Request).copy(pending = false, outcome = outcome)
    }

    /** The oldest request still waiting (a push to a waiting session opens at it). */
    fun oldestPending(): TranscriptItem.Request? = items.firstOrNull { it is TranscriptItem.Request && it.pending } as TranscriptItem.Request?

    private fun itemOf(seq: Long, type: String, p: JsonObject): TranscriptItem? =
        when (type) {
            "user_message" -> if (p.bool("synthetic")) null else TranscriptItem.User(seq, shown(p.str("text")))
            "assistant_text" -> TranscriptItem.Text(seq, shown(p.str("text")), thinking = false)
            "thinking" -> TranscriptItem.Text(seq, shown(p.str("text")), thinking = true)
            "tool_call" -> {
                val id = p.str("id")
                val early = earlyResults.remove(id)
                TranscriptItem.Tool(seq, id, p.str("name"), shown(argumentOf(p["input"])), early?.first, early?.second ?: false)
            }
            "permission_request", "question", "plan_request" -> {
                val requestId = p.str("requestId")
                val decided = earlyDecisions.remove(requestId)
                val kind = when (type) {
                    "permission_request" -> RequestKind.PERMISSION
                    "question" -> RequestKind.QUESTION
                    else -> RequestKind.PLAN
                }
                TranscriptItem.Request(
                    seq = seq,
                    requestId = requestId,
                    kind = kind,
                    tool = p.str("tool"),
                    argument = if (kind == RequestKind.PERMISSION) shown(argumentOf(p["input"])) else "",
                    reason = shown(p.str("reason")),
                    input = if (kind == RequestKind.PERMISSION) shown(wholeInput(p["input"])) else "",
                    sessionScope = if (kind == RequestKind.PERMISSION) scopeOf(p.str("tool"), p["input"]) else AllowScope.Same,
                    questions = if (kind == RequestKind.QUESTION) questionsOf(p["questions"]) else emptyList(),
                    plan = if (kind == RequestKind.PLAN) shown(p.str("plan")) else "",
                    pending = decided == null,
                    outcome = decided,
                )
            }
            "status" -> TranscriptItem.Status(seq, p.str("status"), shown(p.str("reason")))
            "result" -> TranscriptItem.Result(seq, shown(p.str("text")), p.bool("isError"))
            else -> null
        }

    private fun questionsOf(v: JsonElement?): List<QuestionPrompt> =
        (v as? JsonArray).orEmpty().mapNotNull { q ->
            val o = q as? JsonObject ?: return@mapNotNull null
            val options = (o["options"] as? JsonArray).orEmpty().map { opt -> (opt as? JsonObject)?.str("label") ?: (opt as? JsonPrimitive)?.contentOrNull.orEmpty() }
            QuestionPrompt(o.str("question"), o.str("header").ifBlank { null }, options.filter { it.isNotBlank() }, multiSelect = o.bool("multiSelect"))
        }

    /** The one-line argument of a call: its command, path or pattern, else nothing. */
    private fun argumentOf(input: JsonElement?): String {
        val o = input as? JsonObject ?: return ""
        for (key in listOf("command", "file_path", "path", "pattern", "url", "query", "description")) {
            val v = o.str(key)
            if (v.isNotBlank()) return v.lineSequence().first()
        }
        return ""
    }

    /** Everything a permission would run: the whole command, else the whole input, field by field. */
    private fun wholeInput(input: JsonElement?): String {
        val o = input as? JsonObject ?: return ""
        val command = o.str("command")
        if (command.isNotBlank()) return command
        if (o.isEmpty()) return ""
        return PRETTY.encodeToString(JsonElement.serializer(), o)
    }

    /** The computer's rule for "Allow for this session" (desktop session-asks.ts ruleTarget). */
    private fun scopeOf(tool: String, input: JsonElement?): AllowScope {
        val o = input as? JsonObject ?: return AllowScope.Same
        val path = listOf("file_path", "notebook_path", "path").map { o.str(it) }.firstOrNull { it.isNotBlank() }
        return when {
            tool in FILE_TOOLS && path != null -> {
                val p = shown(path)
                AllowScope.Folder(tool, if ('/' in p) p.substringBeforeLast('/').ifEmpty { "/" } else ".")
            }
            tool == "WebFetch" && o.str("url").isNotBlank() ->
                runCatching { java.net.URI(o.str("url")).host?.lowercase() }.getOrNull()?.let { AllowScope.Host(it) } ?: AllowScope.Same
            tool == "WebSearch" -> AllowScope.Search
            tool == "Bash" && o.str("command").isNotBlank() -> AllowScope.Command
            else -> AllowScope.Same
        }
    }

    private fun resultText(v: JsonElement?): String =
        when (v) {
            null -> ""
            is JsonPrimitive -> v.contentOrNull.orEmpty()
            is JsonArray -> v.joinToString("\n") { (it as? JsonObject)?.str("text") ?: (it as? JsonPrimitive)?.contentOrNull.orEmpty() }
            is JsonObject -> v.str("text")
        }

    /** Paths relative to the folder; a home folder as `~`. */
    fun shown(text: String): String {
        var out = text
        if (!folderPath.isNullOrBlank()) out = out.replace("${folderPath.trimEnd('/')}/", "").replace(folderPath.trimEnd('/'), ".")
        return HOME.replace(out, "~")
    }

    companion object {
        private val HOME = Regex("""(/Users|/home)/[^/\s"']+""")
        private val FILE_TOOLS = setOf("Write", "Edit", "MultiEdit", "NotebookEdit", "Read")
        private val PRETTY = Json { prettyPrint = true }
    }
}

/** The server already holds this command (its client id was sent before): it counts as sent. */
private val ApiError.Http.isDuplicate: Boolean get() = status == 409 && code == "duplicate"

private fun JsonObject.str(key: String): String = (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()

private fun JsonObject.bool(key: String): Boolean = (this[key] as? JsonPrimitive)?.contentOrNull == "true"

data class SessionState(
    val session: ListNodeSessionsDataSessionsItem? = null,
    val loading: Boolean = true,
    val failed: Boolean = false,
    val items: List<TranscriptItem> = emptyList(),
    /** Events whose transcript lines arrived while the user read older output. */
    val newSinceScroll: Int = 0,
    val stopping: Boolean = false,
    /** Requests whose answer is on its way (their buttons are off). */
    val answering: Set<String> = emptySet(),
    /** The server's refusal in words (a 409 on Stop, …). */
    val refusal: String? = null,
    /** Mark done is on its way (a second tap sends nothing). */
    val markingDone: Boolean = false,
    /** The steering composer's text (kept when a send fails). */
    val draft: String = "",
    /** The composer's send is on its way (a second tap sends nothing). */
    val sending: Boolean = false,
    /** Another Claude Code drives the session: the next Send confirms resuming it here too. */
    val drivenAsk: Boolean = false,
    /** Why the last send did not go (the text stays in the composer). */
    val sendError: SendError? = null,
    /** Older lines are not held (a long session, SES-8): Load earlier reads them. */
    val hasEarlier: Boolean = false,
    val loadingEarlier: Boolean = false,
    /** The phone has no screen lock: an Allow or a plan approval is refused here (SES-4). */
    val noScreenLock: Boolean = false,
) {
    /** Stop is offered while the session can still be stopped. */
    val canStop: Boolean get() = session != null && session.endedAt == null && session.status !in SessionRow.ENDED

    /**
     * The composer shows unless the session is a follow-mode import, which the server keeps
     * read only (`follow_read_only`, commands.ts) until it is taken over. An in-place session
     * another Claude Code drives keeps it: its first send asks to confirm (driven_elsewhere).
     */
    val canSteer: Boolean get() = session != null && !(session.source == "import" && session.importMode == "follow")

    /** Several questions wait: they are answered in their card, not by a message. */
    val answerInCard: Boolean
        get() = items.any { it is TranscriptItem.Request && it.pending && it.kind == RequestKind.QUESTION && it.questions.size > 1 }

    /** Which hint the composer shows for the session's state (web placeholder rules). */
    val composerHint: ComposerHint
        get() {
            val pending = items.firstOrNull { it is TranscriptItem.Request && it.pending } as TranscriptItem.Request?
            if (pending != null) {
                return when (pending.kind) {
                    RequestKind.PERMISSION -> ComposerHint.WAITING_PERMISSION
                    RequestKind.PLAN -> ComposerHint.WAITING_PLAN
                    RequestKind.QUESTION -> ComposerHint.WAITING
                }
            }
            val s = session ?: return ComposerHint.RUNNING
            return when {
                s.endedAt != null || s.status in SessionRow.ENDED -> ComposerHint.ENDED
                s.status == "queued" -> ComposerHint.QUEUED
                else -> ComposerHint.RUNNING
            }
        }

    /** Send is on: some text, nothing on its way. */
    val canSend: Boolean get() = canSteer && draft.isNotBlank() && !sending
}

/** The composer's hint (web SessionComposer placeholders). */
enum class ComposerHint { RUNNING, WAITING, WAITING_PERMISSION, WAITING_PLAN, QUEUED, ENDED }

/** Why a message was not sent; the composer keeps its text in every case. */
sealed interface SendError {
    /** No connection: nothing was sent. */
    data object Offline : SendError

    /** Sent, but the answer never came: Send again asks once more under the same client id, which the server stores once. */
    data object Lost : SendError

    /** Another Claude Code drives the session (409 driven_elsewhere_confirm): Send again confirms. */
    data object DrivenElsewhere : SendError

    /** The server refused it, in its own words (empty: none). */
    data class Refused(val message: String) : SendError
}

/** A send whose answer was lost: the same text again reuses its client command id (the server's dedupe key). */
private data class LostSend(val text: String, val clientCommandId: String)

/**
 * One session's screen (web SessionView, D17): the row, the transcript pulled by seq and
 * kept live by `node_session_event` frames (a frame only says "pull", D40; a resync after
 * a reconnect pulls from the last seq held, so nothing shows twice or goes missing), the
 * steering composer, Stop after a confirm, Mark done, and the request cards, every write
 * through the commands route the web uses.
 */
class SessionModel(
    val id: String,
    private val api: LiaisonApi,
    parent: CoroutineScope,
    /** The device check before an Allow or a plan approval (SES-4). */
    private val auth: DeviceAuthenticator,
    /** The workspace's handler: a 401 runs the session-expiry flow, offline shows the banner. */
    private val onError: (ApiError) -> Unit = {},
    /** The most transcript lines held at once (SES-8); Load earlier raises it by what it read. */
    private val maxItems: Int = MAX_ITEMS,
) {
    private val scope = CoroutineScope(parent.coroutineContext + SupervisorJob(parent.coroutineContext[Job]))
    private val _state = MutableStateFlow(SessionState())
    val state: StateFlow<SessionState> = _state.asStateFlow()
    private var transcript = Transcript()
    private val pulling = Mutex()
    private var cap = maxItems

    fun open() {
        _state.update { it.copy(loading = true, failed = false) }
        scope.launch {
            try {
                val row = api.getNodeSession(id).data
                if (_state.value.session == null) transcript = Transcript(row.worktreePath)
                _state.update { it.copy(session = row) }
                pull()
                _state.update { it.copy(loading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(loading = false, failed = true) }
            }
        }
    }

    /** Every event after the last one held, page by page, one pull at a time. */
    private suspend fun pull() = pulling.withLock {
        var pages = 0
        while (pages++ < MAX_PAGES) {
            val page = api.listNodeSessionEvents(id, after = transcript.lastSeq.toInt(), limit = PAGE, scope = "top").data
            if (page.events.isEmpty()) break
            val before = transcript.items().size
            transcript.apply(page.events)
            val added = (transcript.items().size - before).coerceAtLeast(0)
            transcript.trimTo(cap)
            _state.update { it.copy(items = transcript.items(), newSinceScroll = it.newSinceScroll + added, hasEarlier = transcript.earlierBefore != null) }
            if (page.events.size < PAGE) break
        }
    }

    /** Reads the page of output before the oldest line held (SES-8); held on top of the newest. */
    fun loadEarlier() {
        val before = transcript.earlierBefore ?: return
        if (_state.value.loadingEarlier) return
        _state.update { it.copy(loadingEarlier = true) }
        scope.launch {
            try {
                pulling.withLock {
                    val page = api.listNodeSessionEvents(id, before = before.toInt(), limit = PAGE, scope = "top").data
                    val held = transcript.items().size
                    transcript.applyEarlier(page.events, complete = page.events.size < PAGE)
                    cap += (transcript.items().size - held).coerceAtLeast(0)
                    _state.update { it.copy(items = transcript.items(), hasEarlier = transcript.earlierBefore != null) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                onError(e)
            } finally {
                _state.update { it.copy(loadingEarlier = false) }
            }
        }
    }

    /** The list is at its end again: no "N new" count. */
    fun sawLatest() = _state.update { it.copy(newSinceScroll = 0) }

    fun onRealtime(event: RealtimeEvent) {
        val resync = event is RealtimeEvent.ResyncRequired
        if (!resync && (!SessionsModel.isSessionFrame(event) || SessionsModel.sessionOf(event) != id)) return
        scope.launch {
            try {
                if (resync || (event as RealtimeEvent.Event).payload.entity == "node_session") {
                    val row = api.getNodeSession(id).data
                    _state.update { it.copy(session = row) }
                }
                pull()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // The next frame or a reopen pulls again.
            }
        }
    }

    /** Stop, after the screen's confirm; a second tap while it is on its way sends nothing. */
    fun stop() {
        if (_state.value.stopping || !_state.value.canStop) return
        _state.update { it.copy(stopping = true, refusal = null) }
        scope.launch {
            command(SendNodeSessionCommandRequestStop(clientCommandId = newId(), payload = SendNodeSessionCommandRequestStopPayload()))
            _state.update { it.copy(stopping = false) }
        }
    }

    fun markDone() {
        if (_state.value.markingDone) return
        _state.update { it.copy(markingDone = true, refusal = null) }
        scope.launch {
            command(SendNodeSessionCommandRequestMarkDone(clientCommandId = newId(), payload = SendNodeSessionCommandRequestMarkDonePayload()))
            _state.update { it.copy(markingDone = false) }
        }
    }

    /** Allow (once or for the session) asks the device check first (SES-4); Deny never does. */
    fun decidePermission(requestId: String, allow: Boolean, forSession: Boolean, @Suppress("UNUSED_PARAMETER") answer: String) {
        val scopeOf = if (forSession) SendNodeSessionCommandRequestPermissionDecisionPayloadScope.SESSION else SendNodeSessionCommandRequestPermissionDecisionPayloadScope.ONCE
        answer(
            requestId,
            if (!allow) "deny" else if (forSession) "allow_session" else "allow",
            SendNodeSessionCommandRequestPermissionDecision(clientCommandId = newId(), payload = SendNodeSessionCommandRequestPermissionDecisionPayload(allow, requestId, scopeOf)),
            gate = if (allow) GatedAction.ALLOW else null,
        )
    }

    /** A plan is decided like a permission: allow approves it (web session-actions), after the device check. */
    fun decidePlan(requestId: String, approve: Boolean, @Suppress("UNUSED_PARAMETER") answer: String) =
        answer(
            requestId,
            if (approve) "allow" else "deny",
            SendNodeSessionCommandRequestPermissionDecision(clientCommandId = newId(), payload = SendNodeSessionCommandRequestPermissionDecisionPayload(approve, requestId, SendNodeSessionCommandRequestPermissionDecisionPayloadScope.ONCE)),
            gate = if (approve) GatedAction.APPROVE_PLAN else null,
        )

    fun answerQuestion(requestId: String, answers: Map<String, String>) =
        answer(requestId, "answered", SendNodeSessionCommandRequestAnswer(clientCommandId = newId(), payload = SendNodeSessionCommandRequestAnswerPayload(answers, requestId)))

    /** One answer per request at a time; a [gate] that does not pass sends nothing and the card stays. */
    private fun answer(requestId: String, outcome: String, body: SendNodeSessionCommandRequest, gate: GatedAction? = null) {
        if (requestId in _state.value.answering) return
        _state.update { it.copy(answering = it.answering + requestId, refusal = null, noScreenLock = false) }
        scope.launch {
            try {
                if (gate != null) {
                    val passed = auth.confirm(gate)
                    if (passed != UnlockResult.PASSED) {
                        _state.update { it.copy(noScreenLock = passed == UnlockResult.NO_SCREEN_LOCK) }
                        return@launch
                    }
                }
                if (command(body)) {
                    transcript.answered(requestId, outcome)
                    _state.update { it.copy(items = transcript.items()) }
                }
            } finally {
                _state.update { it.copy(answering = it.answering - requestId) }
            }
        }
    }

    /** Sends one command; true when the server holds it (stored now, or already: 409 duplicate). */
    private suspend fun command(body: SendNodeSessionCommandRequest): Boolean {
        try {
            try {
                api.sendNodeSessionCommand(id, body)
            } catch (e: ApiError.Http) {
                if (!e.isDuplicate) throw e
            }
            runCatching { _state.update { it.copy(session = api.getNodeSession(id).data) } }
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError.Http) {
            _state.update { it.copy(refusal = e.serverMessage.ifBlank { null }) }
            onError(e)
        } catch (e: ApiError) {
            _state.update { it.copy(refusal = "") }
            onError(e)
        }
        return false
    }

    fun dismissRefusal() = _state.update { it.copy(refusal = null) }

    /** Another text is another message: a pending "driven elsewhere" confirm no longer applies to it. */
    fun setDraft(text: String) = _state.update {
        val changed = text.trim() != it.draft.trim()
        it.copy(
            draft = text,
            drivenAsk = if (changed) false else it.drivenAsk,
            sendError = if (text.isBlank() || (changed && it.sendError == SendError.DrivenElsewhere)) null else it.sendError,
        )
    }

    /** The screen closed: a confirm asked for there is not carried to a later visit. */
    fun leave() = _state.update { it.copy(drivenAsk = false, sendError = if (it.sendError == SendError.DrivenElsewhere) null else it.sendError) }

    private var lost: LostSend? = null

    /**
     * Sends the composer's text to the session (a follow-up, or the message that resumes an
     * ended one), once however often it is tapped. Offline, nothing is sent and the text
     * stays. Every send carries a client command id; a send whose answer was lost is asked
     * again under the SAME id, and the server, which stored the first, answers 409
     * `duplicate`: it counts as sent and nothing runs twice (SES-2).
     */
    fun sendDraft(offline: Boolean = false) {
        val st = _state.value
        val text = st.draft.trim()
        if (text.isEmpty() || st.sending || !st.canSteer) return
        if (offline) {
            _state.update { it.copy(sendError = SendError.Offline) }
            return
        }
        val clientId = lost?.takeIf { it.text == text }?.clientCommandId ?: newId()
        _state.update { it.copy(sending = true, sendError = null) }
        scope.launch {
            try {
                val confirm = _state.value.drivenAsk
                try {
                    api.sendNodeSessionCommand(
                        id,
                        SendNodeSessionCommandRequestMessage(
                            clientCommandId = clientId,
                            payload = SendNodeSessionCommandRequestMessagePayload(confirmDrivenElsewhere = if (confirm) true else null, text = text),
                        ),
                    )
                } catch (e: ApiError.Http) {
                    if (!e.isDuplicate) throw e
                }
                sent(text)
                runCatching { _state.update { it.copy(session = api.getNodeSession(id).data) } }
                runCatching { pull() }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError.Http) {
                if (e.isServerError) {
                    // A 5xx may come after the server stored it: the same id again is safe.
                    lost = LostSend(text, clientId)
                    _state.update { it.copy(sendError = SendError.Lost) }
                } else if (e.status == 409 && e.code == "driven_elsewhere_confirm") {
                    lost = null
                    _state.update { it.copy(drivenAsk = true, sendError = SendError.DrivenElsewhere) }
                } else {
                    lost = null
                    _state.update { it.copy(sendError = SendError.Refused(e.serverMessage)) }
                }
                if (!(e.status == 409 && e.code == "driven_elsewhere_confirm")) onError(e)
            } catch (e: ApiError.Offline) {
                lost = LostSend(text, clientId)
                _state.update { it.copy(sendError = SendError.Lost) }
                onError(e)
            } catch (e: ApiError) {
                lost = null
                _state.update { it.copy(sendError = SendError.Refused("")) }
                onError(e)
            } finally {
                _state.update { it.copy(sending = false) }
            }
        }
    }

    private fun sent(text: String) {
        lost = null
        _state.update { it.copy(draft = if (it.draft.trim() == text) "" else it.draft, drivenAsk = false, sendError = null) }
    }

    private fun newId() = UUID.randomUUID().toString()

    fun close() = scope.cancel()

    companion object {
        const val PAGE = 200
        const val MAX_PAGES = 25

        /** The transcript lines held at once (SES-8): a multi-hour session stays a few MB. */
        const val MAX_ITEMS = 2000
    }
}
