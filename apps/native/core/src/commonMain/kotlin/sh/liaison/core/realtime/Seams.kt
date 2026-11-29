// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonObject
import sh.liaison.core.server.SessionScope

/**
 * The seams the realtime layer needs from the rest of the core. Each one is small on
 * purpose: the API client and the auth store implement them when the app is wired, and
 * tests implement them with a few lines.
 */

/** Milliseconds since the epoch (or any monotonic origin a test chooses). */
fun interface Clock {
    fun nowMs(): Long
}

/**
 * `POST /api/auth/ws-ticket`: a single-use ticket for `wss /ws?ticket=`.
 *
 * `forceRefresh` asks for a fresh access token first, whatever its expiry (after a 401
 * from the exchange, or a 4010 close: the token's permission version is stale). A
 * refusal throws [WsTicketException]; an auth layer that can no longer refresh (the
 * session is gone) throws [RealtimeAuthLostException], which stops the socket.
 */
fun interface TicketSource {
    suspend fun ticket(forceRefresh: Boolean): String
}

/** The ticket exchange answered `status` (with the error envelope's `code`, when it had one). */
class WsTicketException(val status: Int, val code: String? = null) :
    Exception("WS ticket exchange failed: $status${code?.let { " ($it)" } ?: ""}")

/** The session cannot be refreshed any more: the realtime client stops, it never loops on it. */
class RealtimeAuthLostException(message: String = "session lost") : Exception(message)

/** Whether the device has a network. Offline drops the socket at once; online reconnects now. */
interface Connectivity {
    val online: StateFlow<Boolean>
}

/**
 * The last `eventId` handled per server + org + user, kept across launches so the
 * `hello` resumes where the app left off ([sh.liaison.core.cache.LiaisonCache.cursors]
 * keeps it in the cache database, wiped with that user's rows).
 */
interface CursorStore {
    fun load(scope: SessionScope): Long

    fun save(scope: SessionScope, eventId: Long)

    fun clear(scope: SessionScope)
}

/** A [CursorStore] in memory (a connection built without a cache, tests). */
class InMemoryCursorStore : CursorStore {
    private val values = MutableStateFlow<Map<SessionScope, Long>>(emptyMap())

    override fun load(scope: SessionScope): Long = values.value[scope] ?: 0L

    override fun save(scope: SessionScope, eventId: Long) {
        values.update { it + (scope to eventId) }
    }

    override fun clear(scope: SessionScope) {
        values.update { it - scope }
    }
}

/**
 * Applies one event before its cursor is saved (P1C-5): the cache invalidator and the
 * agent stream reducer. It returns once the event is applied; then the cursor moves.
 */
fun interface RealtimeEventHandler {
    suspend fun handle(event: RealtimeEvent)
}

/**
 * `GET /api/agent/stream-state/:threadId`: the `data` object of the answer, or null when
 * the server answered nothing usable. Throwing is fine: a seed is best effort.
 */
fun interface StreamStateSource {
    suspend fun streamState(threadId: String): JsonObject?
}

/** One message from the socket, or its end. */
sealed interface WsIncoming {
    data class Text(val text: String) : WsIncoming

    /** The socket closed with `code` (1006 when it ended without a close frame). */
    data class Closed(val code: Int, val reason: String? = null) : WsIncoming
}

/** An open socket. [incoming] ends with exactly one [WsIncoming.Closed]. */
interface WsConnection {
    val incoming: ReceiveChannel<WsIncoming>

    suspend fun send(text: String)

    suspend fun close(code: Int = 1000)
}

/** Opens sockets; throws when the upgrade fails. */
fun interface WsTransport {
    suspend fun connect(url: String): WsConnection
}
