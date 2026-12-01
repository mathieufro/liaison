// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.agent

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.SseEvent

/**
 * How a drained client job reaches a SERVER-SIDE turn: a port of the web's
 * job-turn-transport.ts. The same `POST /api/agent/chat` a person's turn posts,
 * carrying the turn nonce, in the person's DM with their own agent (created at
 * most once per process), so a job never writes into a conversation being read.
 * The prompt is envelope only.
 */
class JobTurnTransport(
    private val createThread: suspend () -> String,
    private val run: (threadId: String, prompt: String, turnNonce: String) -> Flow<SseEvent>,
    private val follow: (turnId: String) -> Flow<SseEvent>,
    private val sleep: suspend (Long) -> Unit = { delay(it) },
) {
    private var threadId: String? = null

    suspend fun submit(prompt: String, turnNonce: String): String {
        val thread = threadId ?: createThread().also { threadId = it }
        var result = try {
            readTurnStream(run(thread, prompt, turnNonce))
        } catch (e: ApiError.Http) {
            // The server was restarting and saved nothing: once more, after a second.
            if (e.status != 503 || e.code != "RESTARTING") throw e
            sleep(RESTART_RETRY_MS)
            readTurnStream(run(thread, prompt, turnNonce))
        }
        // The server handed the turn to another process, or the stream stopped before
        // the turn ended: follow it there rather than record the half that streamed.
        var hop = 0
        while (hop < MAX_REATTACH) {
            val next = result.restartTurnId ?: (if (result.terminal) null else result.turnId) ?: break
            val followed = readTurnStream(follow(next))
            result = if (followed.turnId == null) followed.copy(turnId = next) else followed
            hop++
        }
        if (result.restartTurnId != null) throw JobTurnFailed("the mailbox job turn moved and could not be followed")
        if (!result.terminal) throw JobTurnFailed("the mailbox job turn ended without an answer")
        return result.text
    }

    companion object {
        /** How many times one job follows its turn to another process. */
        const val MAX_REATTACH = 3
        const val RESTART_RETRY_MS = 1_000L
    }
}

class JobTurnFailed(message: String) : Exception(message)

/** What one SSE body said (job-turn-transport.ts `TurnStreamResult`). */
data class TurnStreamResult(val text: String, val restartTurnId: String?, val turnId: String?, val terminal: Boolean)

/**
 * job-turn-transport.ts `readTurnStream`: the turn's text from `text-delta`s
 * (`rewind` replaces it, `done` may carry the stored text); `restart` names where
 * the turn went; `error` fails the job (a partial text is not the answer). A
 * stream that just stops is not terminal.
 */
suspend fun readTurnStream(events: Flow<SseEvent>): TurnStreamResult {
    var text = StringBuilder()
    var restartTurnId: String? = null
    var turnId: String? = null
    var terminal = false
    var failed = false
    try {
        events.collect { event ->
            val data = try {
                Json.parseToJsonElement(event.data) as? JsonObject
            } catch (_: Exception) {
                null
            } ?: return@collect
            fun str(key: String) = (data[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
            when (event.event) {
                "message-start", "attached" -> str("turnId")?.let { turnId = it }
                "text-delta" -> str("delta")?.let { text.append(it) }
                "rewind" -> str("text")?.let { text = StringBuilder(it) }
                "done" -> {
                    terminal = true
                    str("text")?.let { text = StringBuilder(it) }
                }
                "restart" -> str("turnId")?.let {
                    terminal = true
                    restartTurnId = it
                }
                "error" -> {
                    terminal = true
                    failed = true
                }
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: ApiError.Offline) {
        // A connection the server dropped ends the read like an end of stream.
    }
    if (failed) throw JobTurnFailed("the mailbox job turn failed")
    return TurnStreamResult(text.toString(), restartTurnId, turnId, terminal)
}
