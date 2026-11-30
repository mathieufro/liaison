// SPDX-License-Identifier: FSL-1.1-ALv2
@file:OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)

package sh.liaison.core.realtime

import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertSame

/** P3A-7: a delta re-materializes its own block only, and a long turn's text is built once. */
class AgentStreamCostTest {
    private fun AgentStreamReducer.frame(agent: String, action: String, extra: Map<String, Any?>) =
        handle(action, obj(mapOf("threadId" to "t-1", "agentId" to agent, "turnId" to "turn-$agent") + extra))

    @Test
    fun aDeltaOfOneTurnLeavesTheOtherTurnsPublishedStateAsItWas() = runTest {
        val r = AgentStreamReducer(null, backgroundScope, Clock { 0 })
        r.frame("a", "start", mapOf("seq" to 1))
        r.frame("b", "start", mapOf("seq" to 1))
        r.frame("b", "delta", mapOf("seq" to 2, "delta" to "Hello"))
        val before = r.streams.value.getValue(StreamKey("t-1", "b"))
        r.frame("a", "delta", mapOf("seq" to 2, "delta" to "Other"))
        assertSame(before, r.streams.value.getValue(StreamKey("t-1", "b")), "an untouched block was re-materialized")
        assertEquals("Other", r.streams.value.getValue(StreamKey("t-1", "a")).content)
    }

    @Test
    fun aLongTurnKeepsEveryDeltaInOrder() = runTest {
        val r = AgentStreamReducer(null, backgroundScope, Clock { 0 })
        r.frame("a", "start", mapOf("seq" to 1))
        val expected = StringBuilder()
        for (i in 0 until 2_000) {
            val d = "word$i "
            expected.append(d)
            r.frame("a", "delta", mapOf("seq" to i + 2, "delta" to d, "itemId" to "it-1"))
        }
        val s = r.streams.value.getValue(StreamKey("t-1", "a"))
        assertEquals(expected.toString(), s.content)
        assertEquals(expected.toString(), (s.timeline.single() as TimelineEntry.Text).text)
    }
}
