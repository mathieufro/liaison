// SPDX-License-Identifier: FSL-1.1-ALv2
@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package sh.liaison.core.realtime

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import sh.liaison.core.server.ServerOrigin
import sh.liaison.core.server.SessionScope
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * P3A-6: a turn resumes by itself on every reconnect, through the real socket client. Frames
 * a dropped socket missed are made good by the open thread's message reload (a reply that
 * landed ends its turn) and the server's stream-state snapshot (a running turn catches up,
 * never twice); a block that goes quiet is checked against the server.
 */
class RealtimeSessionResumeTest {
    private val threadId = "t-1"
    private val agentId = "agent-1"
    private var eventId = 0L

    private inner class Rig(scope: TestScope) {
        var snapshot: JsonObject? = FakeStreamState.snapshot(null)
        val source = FakeStreamState { snapshot }
        val transport = RealtimeClientTest.FakeTransport { scope.testScheduler.currentTime }
        val clock = Clock { scope.testScheduler.currentTime }
        val reducer = AgentStreamReducer(source, scope.backgroundScope, clock)
        val session = RealtimeSession(
            sessionScope = SCOPE,
            scope = scope.backgroundScope,
            agentStreams = reducer,
            clientFactory = { handler ->
                RealtimeClient(
                    wsBaseUrl = "wss://liaison.test",
                    tickets = RealtimeClientTest.FakeTickets(),
                    transport = transport,
                    cursors = RealtimeClientTest.MemCursors(),
                    cursorScope = { SCOPE },
                    connectivity = RealtimeClientTest.FakeConnectivity(),
                    scope = scope.backgroundScope,
                    clock = clock,
                    random = Random(7),
                    presence = RealtimePresence(),
                    handler = handler,
                )
            },
            invalidator = null,
            cacheDispatcher = Dispatchers.Unconfined,
            clock = clock,
        )
        var reloads = 0
        var page: List<LandedMessage> = emptyList()

        fun frame(action: String, data: Map<String, Any?>) {
            eventId += 1
            val payload = obj(
                "app" to "kernel",
                "entity" to "agent_stream",
                "action" to action,
                "data" to mapOf("threadId" to threadId, "agentId" to agentId) + data,
            )
            transport.connections.last().server("""{"type":"event","eventId":$eventId,"payload":$payload}""")
        }

        fun live() = reducer.liveStreams(threadId)
    }

    private fun TestScope.rig(): Rig {
        val r = Rig(this)
        r.session.connect()
        runCurrent()
        r.session.openThread(threadId) {
            r.reloads += 1
            r.page
        }
        runCurrent()
        return r
    }

    /** The socket drops without a close frame, then the client reconnects on its own. */
    private fun TestScope.dropAndReconnect(r: Rig) {
        val before = r.transport.connections.size
        r.transport.connections.last().serverClose(1006)
        runCurrent()
        var waited = 0L
        while (r.transport.connections.size == before && waited < 60_000) {
            advanceTimeBy(250)
            runCurrent()
            waited += 250
        }
        assertEquals(before + 1, r.transport.connections.size, "the client reconnected")
        assertEquals(RealtimeStatus.CONNECTED, r.session.status.value)
        runCurrent()
    }

    @Test
    fun aTurnThatEndedWhileTheSocketWasDownIsReplacedByItsReplyAfterTheReconnect() = runTest {
        val r = rig()
        r.frame("start", mapOf("turnId" to "turn-1", "seq" to 1))
        r.frame("delta", mapOf("turnId" to "turn-1", "seq" to 2, "delta" to "Here is the summary"))
        runCurrent()
        assertEquals("Here is the summary", r.live().single().stream.content)

        // Down: the rest of the turn, its done frame and its reply's message:create are lost.
        r.page = listOf(agentMessage("m-9", agentId, "Here is the summary of the week.", turnId = "turn-1"))
        r.snapshot = FakeStreamState.snapshot(null)
        dropAndReconnect(r)

        assertEquals(1, r.reloads, "the open thread reloaded its messages once")
        assertTrue(r.live().isEmpty(), "a finished turn is never left as a live block")
    }

    @Test
    fun aTurnStillRunningCatchesUpFromTheSnapshotWithoutDuplicatingText() = runTest {
        val r = rig()
        r.frame("start", mapOf("turnId" to "turn-1", "seq" to 1))
        r.frame("delta", mapOf("turnId" to "turn-1", "seq" to 2, "delta" to "Here is"))
        runCurrent()

        // While down, the server drew two more deltas.
        r.snapshot = FakeStreamState.snapshot(
            mapOf("agentId" to agentId, "turnId" to "turn-1", "state" to "streaming", "seq" to 4, "content" to "Here is the summary"),
        )
        dropAndReconnect(r)
        assertEquals("Here is the summary", r.live().single().stream.content, "caught up from the snapshot with no frame needed")

        // The next frame continues it, once.
        r.frame("delta", mapOf("turnId" to "turn-1", "seq" to 5, "delta" to " of the week."))
        runCurrent()
        assertEquals("Here is the summary of the week.", r.live().single().stream.content)
        assertEquals(AgentStreamPhase.STREAMING, r.live().single().stream.state)
    }

    @Test
    fun aSyncFrameResyncsTheOpenThreadsToo() = runTest {
        val r = rig()
        r.frame("start", mapOf("turnId" to "turn-1", "seq" to 1))
        runCurrent()
        r.page = listOf(agentMessage("m-9", agentId, "Done.", turnId = "turn-1"))
        r.transport.connections.last().server("""{"type":"sync"}""")
        runCurrent()
        assertEquals(1, r.reloads)
        assertTrue(r.live().isEmpty())
    }

    @Test
    fun aQuietBlockTheServerNoLongerRunsEndsWithoutAnyReconnect() = runTest {
        val r = rig()
        r.frame("start", mapOf("turnId" to "turn-1", "seq" to 1))
        r.frame("delta", mapOf("turnId" to "turn-1", "seq" to 2, "delta" to "Working on it"))
        runCurrent()
        // Its end never reached this client, and the socket stayed up.
        r.snapshot = FakeStreamState.snapshot(null)
        advanceTimeBy(AgentStreamReducer.RECHECK_QUIET_MS + RealtimeSession.RECHECK_EVERY_MS + 1)
        runCurrent()
        assertTrue(r.live().isEmpty(), "a quiet turn the server no longer runs is ended")
    }

    @Test
    fun closingTheLastViewOfAThreadForgetsItsBlocksAndStopsResyncingIt() = runTest {
        val r = rig()
        val second = r.session.openThread(threadId)
        r.frame("start", mapOf("turnId" to "turn-1", "seq" to 1))
        runCurrent()
        second.close()
        assertEquals(setOf(threadId), r.session.openThreads, "still open in the other view")
        assertEquals(1, r.live().size)
    }

    private companion object {
        val SCOPE = SessionScope(ServerOrigin.parse("https://liaison.test")!!, "org-1", "user-1")
    }
}
