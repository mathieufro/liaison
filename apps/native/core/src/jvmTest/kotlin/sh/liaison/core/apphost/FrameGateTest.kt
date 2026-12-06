// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/** 4.7.2 guard, rule 2: what native lets through of the host page's posts (the hostile view's cases). */
class FrameGateTest {
    private var now = 1_000L
    private val gate = FrameGate { now }

    private fun call(id: Long, method: String = "toast") = """{"t":"frame","m":{"kind":"call","id":$id,"method":"$method","args":["hi"]}}"""

    @Test
    fun wellFormedMessagesPass() {
        assertIs<GateVerdict.Hello>(gate.admit("""{"t":"hello"}"""))
        assertEquals(GateVerdict.Flushed(7), gate.admit("""{"t":"flushed","id":7}"""))
        assertEquals(GateVerdict.Drop(DropReason.OUT_OF_SCHEMA), gate.admit("""{"t":"flushed","id":"7"}"""))
        assertEquals(GateVerdict.Drop(DropReason.OUT_OF_SCHEMA), gate.admit("""{"t":"flushed"}"""))
        assertEquals(FrameMessage.Ready, (gate.admit("""{"t":"frame","m":{"kind":"ready"}}""") as GateVerdict.Pass).message)
        val passed = (gate.admit(call(1)) as GateVerdict.Pass).message as FrameMessage.Call
        assertEquals(HostMethod.TOAST, passed.method)
        val unknown = (gate.admit(call(2, "readContacts")) as GateVerdict.Pass).message
        assertEquals(FrameMessage.Unsupported(2, "readContacts"), unknown)
        val legacy = (gate.admit("""{"t":"legacy","m":"{\"type\":\"toast\",\"payload\":{\"message\":\"m\"}}"}""") as GateVerdict.Pass).message
        assertIs<FrameMessage.Legacy>(legacy)
    }

    @Test
    fun outOfSchemaIsDroppedAndCounted() {
        val bad = listOf(
            "not json",
            """{"kind":"call","id":1,"method":"toast","args":[]}""",
            """{"t":"frame","m":{"kind":"call","id":"1","method":"toast","args":[]}}""",
            """{"t":"frame","m":{"kind":"call","id":1.5,"method":"toast","args":[]}}""",
            """{"t":"frame","m":{"kind":"call","id":9007199254740993,"method":"toast","args":[]}}""",
            """{"t":"frame","m":{"kind":"call","id":1,"method":"toast","args":{}}}""",
            """{"t":"frame","m":{"kind":"subscribe","subscription":1,"keys":[1]}}""",
            """{"t":"frame","m":{"kind":"height","height":"10"}}""",
            """{"t":"frame","m":{"kind":"evil"}}""",
            """{"t":"legacy","m":"{\"type\":\"exec\",\"payload\":{}}"}""",
            """{"t":"native","m":{}}""",
        )
        for (raw in bad) assertEquals(GateVerdict.Drop(DropReason.OUT_OF_SCHEMA), gate.admit(raw), raw)
        assertEquals(bad.size, gate.dropped[DropReason.OUT_OF_SCHEMA])
    }

    @Test
    fun oversizedIsDroppedUnread() {
        val big = """{"t":"frame","m":{"kind":"call","id":1,"method":"toast","args":["${"x".repeat(9 * 1024 * 1024)}"]}}"""
        assertEquals(GateVerdict.Drop(DropReason.OVERSIZED), gate.admit(big))
        assertEquals(1, gate.dropped[DropReason.OVERSIZED])
    }

    @Test
    fun aFloodIsCutAtFiftyPerSecond() {
        val verdicts = (1L..200L).map { gate.admit(call(it)) }
        assertEquals(50, verdicts.count { it is GateVerdict.Pass })
        assertEquals(150, gate.dropped[DropReason.RATE_LIMITED])
        now += 1_000
        assertIs<GateVerdict.Pass>(gate.admit(call(1_000)))
    }

    @Test
    fun aReusedCallIdIsDropped() {
        assertIs<GateVerdict.Pass>(gate.admit(call(7)))
        assertEquals(GateVerdict.Drop(DropReason.DUPLICATE_ID), gate.admit(call(7)))
        assertEquals(GateVerdict.Drop(DropReason.DUPLICATE_ID), gate.admit(call(7, "nope")))
    }

    @Test
    fun postsTheHostPageRefusedAreCounted() {
        // A nested iframe's post (or the page's own): the host page reports it, native counts it.
        assertEquals(GateVerdict.Drop(DropReason.FORGED_SOURCE), gate.admit("""{"t":"dropped","reason":"forged-source"}"""))
        assertEquals(GateVerdict.Drop(DropReason.PAGE_REPORTED), gate.admit("""{"t":"dropped","reason":"out-of-schema"}"""))
        assertTrue(gate.dropped.getValue(DropReason.FORGED_SOURCE) == 1)
    }

    @Test
    fun everyKindOfPostCountsNotOnlyCalls() {
        // ACS-5: `ready`, heights and the page's own drop reports are posts too.
        val kinds = listOf(
            """{"t":"frame","m":{"kind":"ready"}}""",
            """{"t":"frame","m":{"kind":"height","height":10}}""",
            """{"t":"dropped","reason":"forged-source"}""",
        )
        val verdicts = (0 until 600).map { gate.admit(kinds[it % 3]) }
        assertEquals(FrameGate.MAX_MESSAGES_PER_SECOND, verdicts.count { it !is GateVerdict.Drop || (it as GateVerdict.Drop).reason != DropReason.RATE_LIMITED })
        assertEquals(400, gate.dropped[DropReason.RATE_LIMITED])
    }

    @Test
    fun subscribesAndFollowedLinksSpendTheCallsBudget() {
        val subscribes = (1L..60L).map { gate.admit("""{"t":"frame","m":{"kind":"subscribe","subscription":$it,"keys":["a:b"]}}""") }
        assertEquals(50, subscribes.count { it is GateVerdict.Pass })
        assertEquals(false, gate.admitLinkFollow())
        now += 1_000
        assertEquals(true, gate.admitLinkFollow())
    }
}
