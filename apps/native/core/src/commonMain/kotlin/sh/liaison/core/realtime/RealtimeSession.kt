// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.liaison.core.cache.CacheInvalidator
import sh.liaison.core.server.SessionScope

/**
 * A thread a screen has open ([RealtimeSession.openThread]). [close] it when the screen goes.
 */
class OpenThread internal constructor(private val onClose: () -> Unit) {
    private var closed = false

    fun close() {
        if (closed) return
        closed = true
        onClose()
    }
}

/**
 * The realtime side of one signed-in user on one server + org (S16, P1C-4..6), built by
 * [sh.liaison.core.server.ServerConnection.openRealtime]: the socket, the agent stream
 * reducer, and the cache invalidator. Every event is applied to the cache and the reducer
 * first, then its cursor is saved, then it goes out on [events]: an invalidation never
 * depends on a screen collecting. When the user's session ends the socket closes and the
 * live turns go (the cache rows and the cursor go with the connection's wipe).
 *
 * The threads screens have open ([openThread]) keep their agent turns right (web
 * message-store `subscribeResync` + AgentStateLabel): on every reconnect and every `sync`
 * frame each open thread reloads its messages (their replies end the turns that finished
 * while the socket was down) and then reseeds its live turns from the server's snapshot,
 * replacing what it drew ([AgentStreamReducer.seed] with replace); a live block quiet for
 * [AgentStreamReducer.RECHECK_QUIET_MS] is checked against the server, which ends it when
 * the turn no longer runs.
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
    private val clock: Clock = Clock { 0L },
) {
    private class Opener(val reload: (suspend () -> List<LandedMessage>?)?)

    private val open = LinkedHashMap<String, MutableList<Opener>>()
    private val resyncing = HashMap<String, Job>()

    val client: RealtimeClient =
        clientFactory { event ->
            if (invalidator != null) withContext(cacheDispatcher) { invalidator.apply(event) }
            agentStreams.consume(event)
            if (event is RealtimeEvent.ResyncRequired) resyncOpenThreads()
        }

    val status: StateFlow<RealtimeStatus> get() = client.status

    val events: SharedFlow<RealtimeEvent> get() = client.events

    private val watchers: List<Job> = listOf(
        scope.launch {
            // Past the first socket, each one that opens is a reconnect: frames were missed.
            client.opened.collect { n -> if (n > 1) resyncOpenThreads() }
        },
        scope.launch {
            while (true) {
                delay(RECHECK_EVERY_MS)
                reconcileQuietTurns()
            }
        },
    )

    fun connect() = client.connect()

    fun disconnect() = client.disconnect()

    fun onForeground() = client.onForeground()

    /** The threads a screen has open now. */
    val openThreads: Set<String> get() = open.keys.toSet()

    /**
     * A screen shows [threadId]: its running turns are seeded now and kept right across
     * reconnects. [reload] loads the thread's newest messages (the screen's own refetch) and
     * returns them, so their replies end the turns they answer; null when the screen has none
     * to load. Several screens may open one thread; its blocks go when the last one closes.
     */
    fun openThread(threadId: String, reload: (suspend () -> List<LandedMessage>?)? = null): OpenThread {
        val opener = Opener(reload)
        val list = open.getOrPut(threadId) { mutableListOf() }
        val first = list.isEmpty()
        list += opener
        if (first) scope.launch { agentStreams.seed(threadId) }
        return OpenThread {
            val now = open[threadId] ?: return@OpenThread
            now -= opener
            if (now.isEmpty()) {
                open.remove(threadId)
                resyncing.remove(threadId)?.cancel()
                agentStreams.evictThread(threadId)
            }
        }
    }

    /** A screen's message page loaded (the first, an older one, a refetch): its replies end their turns. */
    fun onMessagesLoaded(threadId: String, page: List<LandedMessage>) = agentStreams.onMessagesLoaded(threadId, page)

    /** Reconnect or `sync`: every open thread reloads its messages, then reseeds its turns with replace. */
    private fun resyncOpenThreads() {
        for ((threadId, openers) in open.entries.toList()) {
            if (resyncing[threadId]?.isActive == true) continue
            val reloads = openers.mapNotNull { it.reload }
            resyncing[threadId] = scope.launch {
                for (reload in reloads) {
                    val page = try {
                        reload()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        null
                    }
                    if (page != null) agentStreams.onMessagesLoaded(threadId, page)
                }
                if (threadId in open) agentStreams.seed(threadId, replace = true)
            }
        }
    }

    /** A live block of an open thread quiet past [AgentStreamReducer.RECHECK_QUIET_MS] asks the server whether it still runs. */
    private suspend fun reconcileQuietTurns() {
        val quietBefore = clock.nowMs() - AgentStreamReducer.RECHECK_QUIET_MS
        val threads = agentStreams.streams.value
            .filter { (k, v) -> k.threadId in open && v.state == AgentStreamPhase.STREAMING && v.lastActivityAt <= quietBefore }
            .keys.map { it.threadId }.toSet()
        for (threadId in threads) agentStreams.reconcileWithServer(threadId)
    }

    /** The user's session ended: the socket closes for good and the live turns go. */
    internal fun end() {
        scope.launch {
            watchers.forEach { it.cancel() }
            resyncing.values.forEach { it.cancel() }
            client.disconnect()
            agentStreams.reset()
        }
    }

    companion object {
        /** How often the open threads' quiet live blocks are checked. */
        const val RECHECK_EVERY_MS: Long = 5_000
    }
}
