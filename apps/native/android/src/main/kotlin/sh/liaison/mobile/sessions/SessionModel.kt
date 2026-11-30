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
import sh.liaison.core.contract.SendNodeSessionCommandRequestPermissionDecision
import sh.liaison.core.contract.SendNodeSessionCommandRequestPermissionDecisionPayload
import sh.liaison.core.contract.SendNodeSessionCommandRequestPermissionDecisionPayloadScope
import sh.liaison.core.contract.SendNodeSessionCommandRequestStop
import sh.liaison.core.contract.SendNodeSessionCommandRequestStopPayload
import sh.liaison.core.realtime.RealtimeEvent

/** A waiting request's kind. */
enum class RequestKind { PERMISSION, QUESTION, PLAN }

/** One question of a request: [multiSelect] lets the user pick several options; no options = free text. */
data class QuestionPrompt(val question: String, val header: String?, val options: List<String>, val multiSelect: Boolean = false)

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
    }
}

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
) {
    /** Stop is offered while the session can still be stopped. */
    val canStop: Boolean get() = session != null && session.endedAt == null && session.status !in SessionRow.ENDED
}

/**
 * One session's screen (web SessionView, read-mostly): the row, the transcript pulled by
 * seq and kept live by `node_session_event` frames (a frame only says "pull", D40), Stop
 * after a confirm, Mark done, and the request cards answered through the commands route.
 */
class SessionModel(
    val id: String,
    private val api: LiaisonApi,
    parent: CoroutineScope,
    /** The workspace's handler: a 401 runs the session-expiry flow, offline shows the banner. */
    private val onError: (ApiError) -> Unit = {},
) {
    private val scope = CoroutineScope(parent.coroutineContext + SupervisorJob(parent.coroutineContext[Job]))
    private val _state = MutableStateFlow(SessionState())
    val state: StateFlow<SessionState> = _state.asStateFlow()
    private var transcript = Transcript()
    private val pulling = Mutex()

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
            _state.update { it.copy(items = transcript.items(), newSinceScroll = it.newSinceScroll + added) }
            if (page.events.size < PAGE) break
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
        command(SendNodeSessionCommandRequestStop(SendNodeSessionCommandRequestStopPayload())) { _state.update { it.copy(stopping = false) } }
    }

    fun markDone() {
        if (_state.value.markingDone) return
        _state.update { it.copy(markingDone = true, refusal = null) }
        command(SendNodeSessionCommandRequestMarkDone(SendNodeSessionCommandRequestMarkDonePayload())) { _state.update { it.copy(markingDone = false) } }
    }

    fun decidePermission(requestId: String, allow: Boolean, forSession: Boolean, @Suppress("UNUSED_PARAMETER") answer: String) {
        val scopeOf = if (forSession) SendNodeSessionCommandRequestPermissionDecisionPayloadScope.SESSION else SendNodeSessionCommandRequestPermissionDecisionPayloadScope.ONCE
        answer(requestId, if (!allow) "deny" else if (forSession) "allow_session" else "allow", SendNodeSessionCommandRequestPermissionDecision(SendNodeSessionCommandRequestPermissionDecisionPayload(allow, requestId, scopeOf)))
    }

    /** A plan is decided like a permission: allow approves it (web session-actions). */
    fun decidePlan(requestId: String, approve: Boolean, @Suppress("UNUSED_PARAMETER") answer: String) =
        answer(requestId, if (approve) "allow" else "deny", SendNodeSessionCommandRequestPermissionDecision(SendNodeSessionCommandRequestPermissionDecisionPayload(approve, requestId, SendNodeSessionCommandRequestPermissionDecisionPayloadScope.ONCE)))

    fun answerQuestion(requestId: String, answers: Map<String, String>) =
        answer(requestId, "answered", SendNodeSessionCommandRequestAnswer(SendNodeSessionCommandRequestAnswerPayload(answers, requestId)))

    private fun answer(requestId: String, outcome: String, body: SendNodeSessionCommandRequest) {
        if (requestId in _state.value.answering) return
        _state.update { it.copy(answering = it.answering + requestId, refusal = null) }
        command(body, onSent = {
            transcript.answered(requestId, outcome)
            _state.update { it.copy(items = transcript.items()) }
        }) { _state.update { it.copy(answering = it.answering - requestId) } }
    }

    private fun command(body: SendNodeSessionCommandRequest, onSent: () -> Unit = {}, finally: () -> Unit) {
        scope.launch {
            try {
                api.sendNodeSessionCommand(id, body)
                onSent()
                val row = api.getNodeSession(id).data
                _state.update { it.copy(session = row) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError.Http) {
                _state.update { it.copy(refusal = e.serverMessage.ifBlank { null }) }
                onError(e)
            } catch (e: ApiError) {
                _state.update { it.copy(refusal = "") }
                onError(e)
            } finally {
                finally()
            }
        }
    }

    fun dismissRefusal() = _state.update { it.copy(refusal = null) }

    fun close() = scope.cancel()

    companion object {
        const val PAGE = 200
        const val MAX_PAGES = 25
    }
}
