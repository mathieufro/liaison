// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.liaison.core.cache.CacheInvalidator
import sh.liaison.core.server.SessionScope

/**
 * The realtime side of one signed-in user on one server + org (S16, P1C-4..6), built by
 * [sh.liaison.core.server.ServerConnection.openRealtime]: the socket, the agent stream
 * reducer, and the cache invalidator. Every event is applied to the cache and the reducer
 * first, then its cursor is saved, then it goes out on [events]: an invalidation never
 * depends on a screen collecting. When the user's session ends the socket closes and the
 * live turns go (the cache rows and the cursor go with the connection's wipe).
 *
 * Confinement: [scope] runs on one confined dispatcher (Main, or a single-thread one), as
 * [RealtimeClient] and [AgentStreamReducer] require.
 */
class RealtimeSession internal constructor(
    val sessionScope: SessionScope,
    private val scope: CoroutineScope,
    val agentStreams: AgentStreamReducer,
    clientFactory: (RealtimeEventHandler) -> RealtimeClient,
    invalidator: CacheInvalidator?,
    cacheDispatcher: CoroutineDispatcher,
) {
    val client: RealtimeClient =
        clientFactory { event ->
            if (invalidator != null) withContext(cacheDispatcher) { invalidator.apply(event) }
            agentStreams.consume(event)
        }

    val status: StateFlow<RealtimeStatus> get() = client.status

    val events: SharedFlow<RealtimeEvent> get() = client.events

    fun connect() = client.connect()

    fun disconnect() = client.disconnect()

    fun onForeground() = client.onForeground()

    /** The user's session ended: the socket closes for good and the live turns go. */
    internal fun end() {
        scope.launch {
            client.disconnect()
            agentStreams.reset()
        }
    }
}
