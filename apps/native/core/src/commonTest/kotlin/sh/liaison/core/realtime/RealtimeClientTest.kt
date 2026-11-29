// SPDX-License-Identifier: FSL-1.1-ALv2
@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package sh.liaison.core.realtime

import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.WsClientFrameHelloViewing
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.SessionScope
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/**
 * The socket against a scripted server: hello and resume, heartbeat, presence, every close
 * code, the ticket exchange's refusals, backoff bounds (seeded random), connectivity and
 * foreground probes. Ported from apps/web/src/primitives/createWebSocket.test.ts where the
 * behaviour exists on mobile.
 */
class RealtimeClientTest {
    class FakeConnection(var autoPong: Boolean) : WsConnection {
        private val channel = Channel<WsIncoming>(Channel.UNLIMITED)
        override val incoming = channel
        val sent = mutableListOf<String>()
        var closedWith: Int? = null

        override suspend fun send(text: String) {
            sent += text
            if (autoPong && text.contains("\"ping\"")) channel.trySend(WsIncoming.Text("""{"type":"pong"}"""))
        }

        override suspend fun close(code: Int) {
            closedWith = code
        }

        fun server(text: String) = channel.trySend(WsIncoming.Text(text))

        fun serverClose(code: Int) = channel.trySend(WsIncoming.Closed(code))

        fun sentTypes(): List<String> = sent.map { ContractJson.parseToJsonElement(it).jsonObject["type"]!!.jsonPrimitive.content }
    }

    class FakeTransport(private val now: () -> Long) : WsTransport {
        val urls = mutableListOf<String>()
        val times = mutableListOf<Long>()
        val connections = mutableListOf<FakeConnection>()
        var fail = false
        var autoPong = true

        override suspend fun connect(url: String): WsConnection {
            urls += url
            times += now()
            if (fail) throw IllegalStateException("upgrade refused")
            return FakeConnection(autoPong).also { connections += it }
        }
    }

    class FakeTickets : TicketSource {
        val calls = mutableListOf<Boolean>()
        var answer: (Boolean) -> String = { "abc" }

        override suspend fun ticket(forceRefresh: Boolean): String {
            calls += forceRefresh
            return answer(forceRefresh)
        }
    }

    class MemCursors : CursorStore {
        val values = mutableMapOf<SessionScope, Long>()

        override fun load(scope: SessionScope) = values[scope] ?: 0

        override fun save(scope: SessionScope, eventId: Long) {
            values[scope] = eventId
        }

        override fun clear(scope: SessionScope) {
            values.remove(scope)
        }
    }

    class FakeConnectivity : Connectivity {
        override val online = MutableStateFlow(true)
    }

    private class Rig(
        scope: TestScope,
        handler: RealtimeEventHandler = RealtimeEventHandler { },
        collect: Boolean = true,
    ) {
        val transport = FakeTransport { scope.testScheduler.currentTime }
        val tickets = FakeTickets()
        val cursors = MemCursors()
        val connectivity = FakeConnectivity()
        val events = mutableListOf<RealtimeEvent>()
        val client = RealtimeClient(
            wsBaseUrl = "wss://liaison.test",
            tickets = tickets,
            transport = transport,
            cursors = cursors,
            cursorScope = { SCOPE },
            connectivity = connectivity,
            scope = scope.backgroundScope,
            clock = Clock { scope.testScheduler.currentTime },
            random = Random(42),
            presence = RealtimePresence(
                deviceId = { "device-1" },
                lastActiveAt = { 1234 },
                viewing = { WsClientFrameHelloViewing(focused = true, threadIds = listOf("t-1")) },
            ),
            handler = handler,
        )

        init {
            if (collect) scope.backgroundScope.launch { client.events.collect { events += it } }
        }

        val conn get() = transport.connections.last()
    }

    private fun TestScope.rig(handler: RealtimeEventHandler = RealtimeEventHandler { }, collect: Boolean = true): Rig =
        Rig(this, handler, collect).also { runCurrent() }

    private fun TestScope.connected(): Rig = rig().also {
        it.client.connect()
        runCurrent()
    }

    @Test
    fun connectsWithTicketExchange() = runTest {
        val r = connected()
        assertEquals(listOf("wss://liaison.test/ws?ticket=abc"), r.transport.urls)
        assertEquals(listOf(false), r.tickets.calls)
        assertEquals(RealtimeStatus.CONNECTED, r.client.status.value)
    }

    @Test
    fun helloCarriesTheResumeCursorTheClientKindTheDeviceAndWhatIsOnScreen() = runTest {
        val r = rig()
        r.cursors.save(SCOPE, 41)
        r.client.connect()
        runCurrent()
        val hello = ContractJson.parseToJsonElement(r.conn.sent.first()).jsonObject
        assertEquals("hello", hello["type"]!!.jsonPrimitive.content)
        assertEquals(41, hello["lastEventId"]!!.jsonPrimitive.long)
        assertEquals("mobile_app", hello["clientKind"]!!.jsonPrimitive.content)
        assertEquals("device-1", hello["deviceId"]!!.jsonPrimitive.content)
        assertEquals("top", hello["nodeSessionEvents"]!!.jsonPrimitive.content)
        assertEquals(1234.0, hello["lastActiveAt"]!!.jsonPrimitive.content.toDouble())
        val viewing = hello["viewing"]!!.jsonObject
        assertEquals(JsonPrimitive(true), viewing["focused"])
        assertTrue(hello["notificationPermission"] == null)
    }

    @Test
    fun aStoredCursorTheServerWouldRefuseResumesFromZero() = runTest {
        for (bad in listOf(-5L, 2_147_483_647L, Long.MAX_VALUE)) {
            val r = rig()
            r.cursors.save(SCOPE, bad)
            r.client.connect()
            runCurrent()
            assertEquals(0, ContractJson.parseToJsonElement(r.conn.sent.first()).jsonObject["lastEventId"]!!.jsonPrimitive.long)
            r.client.disconnect()
        }
    }

    @Test
    fun tracksAndPersistsTheLastEventIdAndDecodesEvents() = runTest {
        val r = connected()
        r.conn.server("""{"type":"event","eventId":7,"payload":{"app":"kernel","entity":"message","action":"create","data":{"threadId":"t-1"}}}""")
        r.conn.server("""{"type":"event","eventId":8,"payload":{"app":"kernel","entity":"agent_stream","action":"delta","data":{"threadId":"t-1","delta":"Hi","seq":2}}}""")
        runCurrent()
        assertEquals(8, r.client.lastEventId.value)
        assertEquals(8, r.cursors.load(SCOPE))
        val event = assertIs<RealtimeEvent.Event>(r.events[0])
        assertEquals("kernel:message:create", event.type)
        val stream = assertIs<RealtimeEvent.AgentStream>(r.events[1])
        assertEquals("delta", stream.action)
        // The next hello resumes from it.
        r.conn.serverClose(1012)
        advanceTimeBy(300)
        runCurrent()
        assertEquals(8, ContractJson.parseToJsonElement(r.conn.sent.first()).jsonObject["lastEventId"]!!.jsonPrimitive.long)
    }

    @Test
    fun syncAsksForAResyncAndPresenceSyncDecodes() = runTest {
        val r = connected()
        r.conn.server("""{"type":"sync"}""")
        r.conn.server("""{"type":"presence_sync","users":{"u-1":"online"}}""")
        r.conn.server("""{"type":"visibility:invalidate","threadIds":["t-1"]}""")
        runCurrent()
        assertEquals(RealtimeEvent.ResyncRequired, r.events[0])
        assertEquals(RealtimeEvent.PresenceSync(mapOf("u-1" to "online")), r.events[1])
        assertEquals(RealtimeEvent.VisibilityInvalidate(listOf("t-1")), r.events[2])
    }

    @Test
    fun anUnknownTypeAMalformedFrameAndAnUndecodableOneArePassedThroughNeverACrash() = runTest {
        val r = connected()
        r.conn.server("""{"type":"brand_new_frame","x":1}""")
        r.conn.server("""not json""")
        r.conn.server("""{"type":"event","eventId":3}""")
        r.conn.server("""{"type":"notify","notifyId":1}""")
        r.conn.server("""{"type":"pong"}""")
        runCurrent()
        assertEquals(4, r.events.size)
        assertEquals(listOf("brand_new_frame", null, "event", "notify"), r.events.map { (it as RealtimeEvent.Unknown).type })
        assertEquals(RealtimeStatus.CONNECTED, r.client.status.value)
    }

    @Test
    fun pingsEvery5sAndAMissedPongOpensANewSocketWithin9s() = runTest {
        val r = rig()
        r.transport.autoPong = false
        r.client.connect()
        runCurrent()
        val first = r.conn
        advanceTimeBy(5_001)
        assertEquals(listOf("hello", "ping"), first.sentTypes())
        advanceTimeBy(4_000)
        runCurrent()
        assertEquals(2, r.transport.connections.size)
        assertEquals(1000, first.closedWith)
        assertTrue(r.transport.times[1] <= 9_001)
    }

    @Test
    fun aPongInTimeKeepsTheSocket() = runTest {
        val r = connected()
        advanceTimeBy(60_000)
        assertEquals(1, r.transport.connections.size)
        assertEquals(RealtimeStatus.CONNECTED, r.client.status.value)
    }

    @Test
    fun presenceGoesEvery30sWhilePingsGoEvery5s() = runTest {
        val r = connected()
        advanceTimeBy(30_001)
        val types = r.conn.sentTypes()
        assertEquals(6, types.count { it == "ping" })
        assertEquals(1, types.count { it == "presence" })
    }

    @Test
    fun a1012ReconnectsWithin250msWithoutGrowingTheBackoff() = runTest {
        val r = connected()
        r.conn.serverClose(1012)
        runCurrent()
        advanceTimeBy(251)
        runCurrent()
        assertEquals(2, r.transport.connections.size)
        assertTrue(r.transport.times[1] <= 250)
        assertEquals(0, r.client.reconnectAttempt)
    }

    @Test
    fun a4010ForcesATokenRefreshBeforeReconnecting() = runTest {
        val r = connected()
        r.conn.serverClose(4010)
        runCurrent()
        assertEquals(listOf(false, true), r.tickets.calls)
        assertEquals(2, r.transport.connections.size)
    }

    @Test
    fun a4001DoesNotForceTheRefresh() = runTest {
        val r = connected()
        r.conn.serverClose(4001)
        runCurrent()
        assertEquals(listOf(false, false), r.tickets.calls)
        assertEquals(2, r.transport.connections.size)
    }

    @Test
    fun aTicket401ForcesARefreshAndRetriesOnceAtOnce() = runTest {
        val r = rig()
        r.tickets.answer = { force -> if (force) "fresh" else throw WsTicketException(401) }
        r.client.connect()
        runCurrent()
        assertEquals(listOf(false, true), r.tickets.calls)
        assertEquals(listOf("wss://liaison.test/ws?ticket=fresh"), r.transport.urls)
    }

    @Test
    fun aNon401TicketFailureIsNotRetriedAtOnce() = runTest {
        val r = rig()
        r.tickets.answer = { throw WsTicketException(500) }
        r.client.connect()
        runCurrent()
        // The first failure retries at once (attempt 0), the next waits ~1 s.
        assertEquals(listOf(false, false), r.tickets.calls)
        advanceTimeBy(600)
        assertEquals(2, r.tickets.calls.size)
        assertEquals(RealtimeStatus.RECONNECTING, r.client.status.value)
    }

    @Test
    fun successiveFailuresBackOffExponentiallyWithJitterNeverPast39s() = runTest {
        val r = rig()
        r.transport.fail = true
        r.client.connect()
        advanceTimeBy(300_000)
        val gaps = r.transport.times.zipWithNext { a, b -> b - a }
        assertEquals(0, gaps[0])
        for (k in 1 until 9) {
            val base = minOf(1000L shl (k - 1), 30_000L)
            assertTrue(gaps[k] >= (base * 0.7).toLong() && gaps[k] <= (base * 1.3).toLong() + 1, "gap $k = ${gaps[k]}")
        }
        assertTrue(gaps.all { it <= 39_000 })
    }

    @Test
    fun anOrgMovingRetriesEvery2sWithoutGrowingTheBackoffAndNeverRefreshes() = runTest {
        val r = connected()
        r.transport.fail = true
        r.conn.serverClose(4005)
        runCurrent()
        advanceTimeBy(10_500)
        val gaps = r.transport.times.drop(1).zipWithNext { a, b -> b - a }
        assertTrue(gaps.size >= 4)
        assertTrue(gaps.all { it == 2_000L }, "$gaps")
        assertTrue(r.tickets.calls.none { it })
    }

    @Test
    fun anExpiredWorkspaceStopsTheSocket() = runTest {
        val r = connected()
        r.conn.serverClose(4003)
        advanceTimeBy(120_000)
        assertEquals(1, r.transport.connections.size)
        assertEquals(RealtimeStatus.WORKSPACE_EXPIRED, r.client.status.value)
    }

    @Test
    fun aSuspendedOrgReconnectsOnceAndStopsWhenTheTicketSaysSuspended() = runTest {
        val r = connected()
        r.tickets.answer = { throw WsTicketException(403, "org_suspended") }
        r.conn.serverClose(4004)
        runCurrent()
        advanceTimeBy(120_000)
        assertEquals(listOf(false, false), r.tickets.calls)
        assertEquals(RealtimeStatus.ORG_SUSPENDED, r.client.status.value)
    }

    @Test
    fun aRateLimitOrOversizeCloseBacksOff() = runTest {
        for (code in listOf(4029, 4008, 1006)) {
            val r = connected()
            r.conn.serverClose(code)
            runCurrent()
            assertEquals(2, r.transport.connections.size, "code $code reconnects (attempt 0 at once)")
            r.conn.serverClose(code)
            runCurrent()
            assertEquals(3, r.transport.connections.size)
            r.client.disconnect()
        }
    }

    @Test
    fun aClientBelowTheMinimumStopsOnThe426() = runTest {
        val r = rig()
        r.tickets.answer = { throw WsTicketException(426, "client_update_required") }
        r.client.connect()
        advanceTimeBy(60_000)
        assertEquals(RealtimeStatus.CLIENT_UPDATE_REQUIRED, r.client.status.value)
        assertEquals(1, r.tickets.calls.size)
    }

    @Test
    fun aSessionThatCannotRefreshStops() = runTest {
        val r = rig()
        r.tickets.answer = { throw RealtimeAuthLostException() }
        r.client.connect()
        advanceTimeBy(60_000)
        assertEquals(RealtimeStatus.AUTH_LOST, r.client.status.value)
        assertEquals(0, r.transport.connections.size)
    }

    @Test
    fun offlineDropsTheSocketAndOnlineReconnectsAtOnce() = runTest {
        val r = connected()
        val first = r.conn
        r.connectivity.online.value = false
        runCurrent()
        assertEquals(1000, first.closedWith)
        assertEquals(RealtimeStatus.OFFLINE, r.client.status.value)
        advanceTimeBy(120_000)
        assertEquals(1, r.transport.connections.size)
        r.connectivity.online.value = true
        runCurrent()
        assertEquals(2, r.transport.connections.size)
        assertEquals(RealtimeStatus.CONNECTED, r.client.status.value)
    }

    @Test
    fun aForegroundProbesTheOpenSocketAndAMissedProbePongReconnectsWithin3s() = runTest {
        val r = connected()
        r.conn.autoPong = false
        r.client.onForeground()
        runCurrent()
        assertEquals("ping", r.conn.sentTypes().last())
        advanceTimeBy(3_001)
        runCurrent()
        assertEquals(2, r.transport.connections.size)
    }

    @Test
    fun aForegroundWhileAReconnectWaitsConnectsNow() = runTest {
        val r = rig()
        r.transport.fail = true
        r.client.connect()
        advanceTimeBy(20_000)
        val before = r.transport.times.size
        r.transport.fail = false
        val at = testScheduler.currentTime
        r.client.onForeground()
        runCurrent()
        assertEquals(before + 1, r.transport.times.size)
        assertEquals(at, r.transport.times.last())
        assertEquals(RealtimeStatus.CONNECTED, r.client.status.value)
    }

    @Test
    fun aProbeWhileAHeartbeatPongIsAwaitedKeepsOneDeadline() = runTest {
        val r = connected()
        r.conn.autoPong = false
        advanceTimeBy(5_001) // heartbeat ping, deadline at 9 s
        advanceTimeBy(2_000)
        r.client.onForeground() // the probe keeps the 9 s deadline, not 10 s
        runCurrent()
        r.conn.server("""{"type":"pong"}""")
        runCurrent()
        advanceTimeBy(3_000)
        assertEquals(1, r.transport.connections.size)
    }

    @Test
    fun disconnectStopsEverythingALaterOfflineOrForegroundDoesNothing() = runTest {
        val r = connected()
        val first = r.conn
        r.client.disconnect()
        runCurrent()
        assertEquals(1000, first.closedWith)
        assertEquals(RealtimeStatus.DISCONNECTED, r.client.status.value)
        r.connectivity.online.value = false
        r.connectivity.online.value = true
        r.client.onForeground()
        advanceTimeBy(60_000)
        assertEquals(1, r.transport.connections.size)
    }

    @Test
    fun clearLastEventIdStartsTheNextHelloFresh() = runTest {
        val r = rig()
        r.cursors.save(SCOPE, 99)
        r.client.clearLastEventId()
        r.client.connect()
        runCurrent()
        assertEquals(0, ContractJson.parseToJsonElement(r.conn.sent.first()).jsonObject["lastEventId"]!!.jsonPrimitive.long)
    }

    @Test
    fun theHandlerAppliesEveryEventBeforeItsCursorMovesEvenWithNoCollector() = runTest {
        // P1C-5: nothing collects `events` yet (the socket opened before the screens).
        lateinit var r: Rig
        val handled = mutableListOf<Pair<Long, Long>>()
        r = rig(
            handler = { event ->
                val id = (event as? RealtimeEvent.Event)?.eventId ?: return@rig
                handled += id to r.cursors.load(SCOPE)
            },
            collect = false,
        )
        r.client.connect()
        runCurrent()
        r.conn.server("""{"type":"event","eventId":7,"payload":{"app":"kernel","entity":"message","action":"create","data":{"threadId":"t-1"}}}""")
        r.conn.server("""{"type":"event","eventId":8,"payload":{"app":"kernel","entity":"thread","action":"update","data":{"id":"t-1"}}}""")
        runCurrent()
        assertEquals(listOf(7L to 0L, 8L to 7L), handled, "each event applied, then its cursor saved")
        assertEquals(8, r.cursors.load(SCOPE))
    }

    @Test
    fun aCursorWaitsForItsEventToBeAppliedAndAFailedOneDoesNotMove() = runTest {
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        var fail = false
        val r = rig(handler = { event ->
            if ((event as? RealtimeEvent.Event)?.eventId == 5L) gate.await()
            if (fail) error("handler bug")
        })
        r.client.connect()
        runCurrent()
        r.conn.server("""{"type":"event","eventId":5,"payload":{"app":"kernel","entity":"thread","action":"update","data":{"id":"t-1"}}}""")
        runCurrent()
        assertEquals(0, r.cursors.load(SCOPE), "an app killed now replays event 5 on resume")
        gate.complete(Unit)
        runCurrent()
        assertEquals(5, r.cursors.load(SCOPE))
        fail = true
        r.conn.server("""{"type":"event","eventId":6,"payload":{"app":"kernel","entity":"thread","action":"update","data":{"id":"t-1"}}}""")
        runCurrent()
        assertEquals(5, r.cursors.load(SCOPE))
        assertEquals(RealtimeStatus.CONNECTED, r.client.status.value)
    }

    @Test
    fun typingAndPresenceSendWhileConnected() = runTest {
        val r = connected()
        r.client.sendTyping("t-1")
        r.client.sendPresence()
        runCurrent()
        val sent = r.conn.sent.takeLast(2).map { ContractJson.parseToJsonElement(it) as JsonObject }
        assertEquals("typing", sent[0]["type"]!!.jsonPrimitive.content)
        assertEquals("t-1", sent[0]["threadId"]!!.jsonPrimitive.content)
        assertEquals("presence", sent[1]["type"]!!.jsonPrimitive.content)
    }
}

private val SCOPE = SessionScope(ServerOrigin.parse("https://liaison.test")!!, "org-1", "user-1")

class BackoffTest {
    @Test
    fun theFirstAttemptIsImmediateThenItDoublesUpTo30sWithJitter() {
        val random = Random(7)
        assertEquals(0, reconnectDelay(0, random))
        for (attempt in 1..40) {
            val base = minOf(1000.0 * (1L shl minOf(attempt - 1, 20)), 30_000.0)
            val d = reconnectDelay(attempt, random)
            assertTrue(d >= (base * 0.7).toLong() && d <= (base * 1.3).toLong() + 1, "attempt $attempt: $d")
        }
    }

    @Test
    fun theJitterSpansTheWholeBand() {
        assertEquals(700, reconnectDelay(1, object : Random() { override fun nextBits(bitCount: Int) = 0 }))
        val high = object : Random() {
            override fun nextBits(bitCount: Int) = 0
            override fun nextDouble() = 0.999999
        }
        assertEquals(39_000, reconnectDelay(20, high))
    }
}
