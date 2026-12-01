// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.roundToLong
import kotlin.random.Random
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.WsClientFrame
import sh.liaison.core.contract.WsClientFrameHello
import sh.liaison.core.contract.WsClientFrameHelloClientKind
import sh.liaison.core.contract.WsClientFrameHelloNotificationPermission
import sh.liaison.core.contract.WsClientFrameHelloViewing
import sh.liaison.core.contract.WsClientFramePing
import sh.liaison.core.contract.WsClientFramePresence
import sh.liaison.core.contract.WsClientFrameStatus
import sh.liaison.core.contract.WsClientFrameTyping
import sh.liaison.core.contract.WsCloseCodes
import sh.liaison.core.server.SessionScope

enum class RealtimeStatus {
    DISCONNECTED,
    CONNECTING,
    CONNECTED,
    RECONNECTING,

    /** No network: the socket waits for the device to come back online. */
    OFFLINE,

    /** Terminal until [RealtimeClient.connect] is called again. */
    ORG_SUSPENDED,
    WORKSPACE_EXPIRED,
    AUTH_LOST,
    CLIENT_UPDATE_REQUIRED,
}

/** What the `hello` and the presence heartbeat say about this device. */
class RealtimePresence(
    /** This install's id (F1): the delivery log and receipts name it. */
    val deviceId: () -> String? = { null },
    /** When the user last touched the app (ms). */
    val lastActiveAt: (() -> Long)? = null,
    /** The threads on screen, so the server holds back a push for a thread being read. */
    val viewing: () -> WsClientFrameHelloViewing? = { null },
    val notificationPermission: () -> WsClientFrameHelloNotificationPermission? = { null },
)

/**
 * The realtime socket (S16): ticket -> `wss <base>/ws?ticket=`, `hello` with the persisted
 * `lastEventId`, ping every 5 s with a 4 s pong deadline, presence every 30 s, the server's
 * close codes, and a jittered exponential backoff. Decoded frames go out on [events].
 *
 * Confinement: every method and the [scope] run on one confined dispatcher (Main, or
 * `Dispatchers.Default.limitedParallelism(1)`); the client keeps plain mutable state.
 */
class RealtimeClient(
    /** `wss://host` (or `ws://` for a local server), without a trailing slash. */
    private val wsBaseUrl: String,
    private val tickets: TicketSource,
    private val transport: WsTransport,
    private val cursors: CursorStore,
    /** Whose cursor this socket keeps (server + org + user); null leaves it unpersisted. */
    private val cursorScope: () -> SessionScope?,
    private val connectivity: Connectivity,
    private val scope: CoroutineScope,
    private val clock: Clock,
    private val random: Random = Random.Default,
    private val presence: RealtimePresence = RealtimePresence(),
    /**
     * Applies each event before its cursor is saved (P1C-5): the cache invalidator and
     * the agent stream reducer ([RealtimeSession] wires both). It runs whether or not
     * anything collects [events], so an invalidation is never dropped.
     */
    private val handler: RealtimeEventHandler = RealtimeEventHandler { },
) {
    private val _events = MutableSharedFlow<RealtimeEvent>(extraBufferCapacity = 512)

    /**
     * Every decoded frame, after [handler] applied it and its cursor was saved: for screens
     * that react to an event as it comes (typing, presence). Best effort: a frame nobody
     * collects is gone, which is why nothing the cache needs depends on it.
     */
    val events: SharedFlow<RealtimeEvent> = _events

    private val _status = MutableStateFlow(RealtimeStatus.DISCONNECTED)
    val status: StateFlow<RealtimeStatus> = _status.asStateFlow()

    private val _lastEventId = MutableStateFlow(0L)
    val lastEventId: StateFlow<Long> = _lastEventId.asStateFlow()

    private val _opened = MutableStateFlow(0)

    /** How many times a socket opened: past the first, each is a reconnect (the client resyncs). */
    val opened: StateFlow<Int> = _opened.asStateFlow()

    private sealed interface Signal {
        data object Probe : Signal
        data object Offline : Signal
        data object Online : Signal
    }

    private sealed interface Outcome {
        data class Closed(val code: Int) : Outcome
        data class Dropped(val reason: String) : Outcome
    }

    private sealed interface Next {
        data object Backoff : Next
        data class Now(val jitterMs: Long) : Next
    }

    private val signals = Channel<Signal>(Channel.UNLIMITED)
    private var loopJob: Job? = null
    private var connectivityJob: Job? = null
    private var connection: WsConnection? = null
    private var attempt = 0
    private var orgMovingUntil = 0L
    private var forceRefreshNext = false

    /** The attempt counter, for tests and diagnostics. */
    internal val reconnectAttempt: Int get() = attempt

    /** Starts (or restarts after a terminal state) the socket. A no-op while it runs. */
    fun connect() {
        if (loopJob?.isActive == true) return
        attempt = 0
        orgMovingUntil = 0
        forceRefreshNext = false
        while (signals.tryReceive().isSuccess) Unit
        connectivityJob?.cancel()
        connectivityJob = scope.launch {
            connectivity.online.drop(1).collect { online ->
                signals.trySend(if (online) Signal.Online else Signal.Offline)
                if (online) signals.trySend(Signal.Probe)
            }
        }
        loopJob = scope.launch { runLoop() }
    }

    /** Closes the socket for good (sign-out, server switch). */
    fun disconnect() {
        loopJob?.cancel()
        loopJob = null
        connectivityJob?.cancel()
        connectivityJob = null
        val open = connection
        connection = null
        if (open != null) scope.launch { withContext(NonCancellable) { runCatching { open.close(1000) } } }
        attempt = 0
        _status.value = RealtimeStatus.DISCONNECTED
    }

    /**
     * The app came back to the foreground (or woke): an open socket is pinged and must
     * answer within 3 s (a suspended app can wake with a half-open socket); a waiting
     * reconnect goes now.
     */
    fun onForeground() {
        signals.trySend(Signal.Probe)
    }

    /** Sign-out of a scope: the next hello starts fresh (no replay). */
    fun clearLastEventId() {
        cursorScope()?.let { cursors.clear(it) }
        _lastEventId.value = 0
    }

    /** Sends a presence frame now (the screen changed). */
    fun sendPresence() {
        val open = connection ?: return
        scope.launch { trySend(open, presenceFrame()) }
    }

    /** The mailbox unlock assertion (mailbox-status-frame.ts): false when no socket is open. */
    fun sendMailboxStatus(frame: WsClientFrameStatus): Boolean {
        val open = connection ?: return false
        scope.launch { trySend(open, frame) }
        return true
    }

    fun sendTyping(threadId: String) {
        val open = connection ?: return
        scope.launch { trySend(open, WsClientFrameTyping(threadId)) }
    }

    private suspend fun runLoop() {
        var next: Next = Next.Now(0)
        while (true) {
            pause(next)
            _status.value = RealtimeStatus.CONNECTING
            val ticket = try {
                obtainTicket()
            } catch (e: CancellationException) {
                throw e
            } catch (_: RealtimeAuthLostException) {
                _status.value = RealtimeStatus.AUTH_LOST
                return
            } catch (e: WsTicketException) {
                when {
                    e.status == 403 && e.code == ORG_SUSPENDED_CODE -> {
                        _status.value = RealtimeStatus.ORG_SUSPENDED
                        return
                    }
                    e.status == 403 && e.code == DEMO_WORKSPACE_EXPIRED_CODE -> {
                        _status.value = RealtimeStatus.WORKSPACE_EXPIRED
                        return
                    }
                    e.status == 426 -> {
                        _status.value = RealtimeStatus.CLIENT_UPDATE_REQUIRED
                        return
                    }
                    e.status == 503 && e.code == ORG_MOVING_CODE ->
                        orgMovingUntil = clock.nowMs() + RealtimeTimings.ORG_MOVING_WINDOW_MS
                }
                next = Next.Backoff
                continue
            } catch (_: Exception) {
                next = Next.Backoff
                continue
            }
            val open = try {
                transport.connect("$wsBaseUrl/ws?ticket=${encodeQuery(ticket)}")
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                next = Next.Backoff
                continue
            }
            next = when (val outcome = runSession(open)) {
                is Outcome.Dropped -> {
                    attempt = 0
                    Next.Backoff
                }
                is Outcome.Closed -> when (outcome.code.toLong()) {
                    WsCloseCodes.SERVICE_RESTART -> {
                        attempt = 0
                        Next.Now(RealtimeTimings.RESTART_RECONNECT_JITTER_MS)
                    }
                    WsCloseCodes.DEMO_WORKSPACE_EXPIRED -> {
                        _status.value = RealtimeStatus.WORKSPACE_EXPIRED
                        return
                    }
                    WsCloseCodes.ORG_SUSPENDED -> {
                        // Reconnect at once: the ticket exchange then says whether the org
                        // is still suspended (403 org_suspended stops the socket).
                        attempt = 0
                        Next.Now(0)
                    }
                    WsCloseCodes.ORG_MOVING -> {
                        orgMovingUntil = clock.nowMs() + RealtimeTimings.ORG_MOVING_WINDOW_MS
                        attempt = 0
                        Next.Backoff
                    }
                    WsCloseCodes.SESSION_INVALIDATED -> {
                        // The token's permission version is stale, whatever its expiry.
                        forceRefreshNext = true
                        Next.Backoff
                    }
                    // 4001 (token rejected): the ticket source refreshes the token when it
                    // needs it, and a 401 on the exchange forces it; 4008 / 4029 / abnormal:
                    // back off.
                    else -> Next.Backoff
                }
            }
        }
    }

    /** Waits before (re)connecting: offline until online, else the delay `next` names. */
    private suspend fun pause(next: Next) {
        var plan = next
        while (true) {
            if (!connectivity.online.value) {
                _status.value = RealtimeStatus.OFFLINE
                connectivity.online.first { it }
                return
            }
            val wait = delayFor(plan)
            if (wait <= 0) return
            _status.value = RealtimeStatus.RECONNECTING
            val interrupted: Signal? = withTimeoutOrNull(wait) { awaitInterrupt() }
            when (interrupted) {
                Signal.Offline -> plan = Next.Now(0)
                else -> return
            }
        }
    }

    /** The next probe or offline signal (an online one changes nothing while waiting). */
    private suspend fun awaitInterrupt(): Signal {
        while (true) {
            val signal = signals.receive()
            if (signal != Signal.Online) return signal
        }
    }

    private fun delayFor(next: Next): Long {
        if (next is Next.Now) {
            return (random.nextDouble() * next.jitterMs).roundToLong()
        }
        val moving = clock.nowMs() < orgMovingUntil
        if (moving) return RealtimeTimings.ORG_MOVING_RETRY_MS
        val wait = reconnectDelay(attempt, random)
        attempt++
        return wait
    }

    /** The exchange; a 401 forces a token refresh and retries once at once. */
    private suspend fun obtainTicket(): String {
        val force = forceRefreshNext
        forceRefreshNext = false
        return try {
            tickets.ticket(force)
        } catch (e: WsTicketException) {
            if (e.status == 401 && !force) tickets.ticket(true) else throw e
        }
    }

    private suspend fun runSession(open: WsConnection): Outcome = coroutineScope {
        connection = open
        _status.value = RealtimeStatus.CONNECTED
        _opened.value += 1
        attempt = 0
        orgMovingUntil = 0
        // A probe queued while connecting is about the socket that just opened: moot.
        while (signals.tryReceive().isSuccess) Unit
        val result = CompletableDeferred<Outcome>()
        if (!connectivity.online.value) result.complete(Outcome.Dropped("offline"))
        var pongTimer: Job? = null

        fun ping(timeoutMs: Long, reason: String) {
            if (pongTimer == null) {
                pongTimer = launch {
                    delay(timeoutMs)
                    result.complete(Outcome.Dropped(reason))
                }
            }
            launch { if (!trySend(open, WsClientFramePing)) result.complete(Outcome.Dropped("send")) }
        }

        if (!trySend(open, helloFrame())) result.complete(Outcome.Dropped("send"))

        launch {
            for (message in open.incoming) {
                when (message) {
                    is WsIncoming.Closed -> {
                        result.complete(Outcome.Closed(message.code))
                        return@launch
                    }
                    is WsIncoming.Text -> {
                        val event = decodeServerFrame(message.text)
                        if (event == null) {
                            pongTimer?.cancel()
                            pongTimer = null
                        } else {
                            deliver(event)
                        }
                    }
                }
            }
            result.complete(Outcome.Closed(1006))
        }
        launch {
            var beats = 0
            while (true) {
                delay(RealtimeTimings.HEARTBEAT_INTERVAL_MS)
                ping(RealtimeTimings.PONG_TIMEOUT_MS, "pong-timeout")
                beats++
                if (beats % RealtimeTimings.PRESENCE_EVERY_BEATS == 0) trySend(open, presenceFrame())
            }
        }
        launch {
            for (signal in signals) {
                when (signal) {
                    Signal.Probe -> ping(RealtimeTimings.PROBE_TIMEOUT_MS, "probe")
                    Signal.Offline -> result.complete(Outcome.Dropped("offline"))
                    Signal.Online -> Unit
                }
            }
        }
        val outcome = result.await()
        coroutineContext.cancelChildren()
        connection = null
        _status.value = RealtimeStatus.RECONNECTING
        if (outcome is Outcome.Dropped) {
            // The socket is dead though it never said so: nothing waits for its close.
            scope.launch { withContext(NonCancellable) { runCatching { open.close(1000) } } }
        }
        outcome
    }

    /**
     * Applies [event], then moves the cursor past it (P1C-5): an app killed in between
     * replays the event on resume instead of skipping it. A handler that failed leaves the
     * cursor where it was for this event.
     */
    private suspend fun deliver(event: RealtimeEvent) {
        val eventId = when (event) {
            is RealtimeEvent.Event -> event.eventId
            is RealtimeEvent.AgentStream -> event.eventId
            else -> null
        }
        val handled = try {
            handler.handle(event)
            true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }
        if (handled && eventId != null && eventId != 0L) {
            _lastEventId.value = eventId
            cursorScope()?.let { cursors.save(it, eventId) }
        }
        _events.emit(event)
    }

    private fun helloFrame(): WsClientFrame {
        val cursor = cursorScope()?.let { clampEventId(cursors.load(it)) } ?: 0L
        _lastEventId.value = cursor
        return WsClientFrameHello(
            clientKind = WsClientFrameHelloClientKind.MOBILE_APP,
            deviceId = presence.deviceId(),
            lastActiveAt = activeAt().toDouble(),
            lastEventId = cursor,
            nodeSessionEvents = "top",
            notificationPermission = presence.notificationPermission(),
            viewing = presence.viewing(),
        )
    }

    private fun presenceFrame(): WsClientFrame = WsClientFramePresence(
        lastActiveAt = activeAt().toDouble(),
        notificationPermission = presence.notificationPermission(),
        viewing = presence.viewing(),
    )

    private fun activeAt(): Long = presence.lastActiveAt?.invoke() ?: clock.nowMs()

    private suspend fun trySend(open: WsConnection, frame: WsClientFrame): Boolean = try {
        open.send(ContractJson.encodeToString(WsClientFrame.serializer(), frame))
        true
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        false
    }

    companion object {
        const val ORG_SUSPENDED_CODE = "org_suspended"
        const val DEMO_WORKSPACE_EXPIRED_CODE = "demo_workspace_expired"
        const val ORG_MOVING_CODE = "org_moving"
    }
}

private fun encodeQuery(value: String): String = buildString {
    for (byte in value.encodeToByteArray()) {
        val c = byte.toInt().toChar()
        if (c.isLetterOrDigit() && c.code < 128 || c == '-' || c == '_' || c == '.' || c == '~') {
            append(c)
        } else {
            append('%')
            append(((byte.toInt() shr 4) and 0xF).digitToChar(16).uppercaseChar())
            append((byte.toInt() and 0xF).digitToChar(16).uppercaseChar())
        }
    }
}
