// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RingPayloadTest {
    private val server = "https://liaison.example.com"
    private val data = mapOf(
        "type" to "call_ring",
        "callId" to "0b6f7e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b",
        "threadId" to "1a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d",
        "callerName" to "Amina Cherif",
        "expiresAt" to "2026-11-29T15:47:14.123Z",
        "server" to server,
    )

    @Test fun parsesTheServersRing() {
        val r = RingPayloads.parse(data, server) as RingParse.Ring
        assertEquals("0b6f7e0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b", r.ring.callId)
        assertEquals("Amina Cherif", r.ring.callerName)
        assertEquals(1795967234123L, r.ring.expiresAtMs)
        assertEquals(server, r.ring.server)
    }

    @Test fun anotherPushIsNotARing() {
        assertEquals(RingParse.NotARing, RingPayloads.parse(mapOf("type" to "message"), server))
        assertEquals(RingParse.NotARing, RingPayloads.parse(emptyMap(), server))
    }

    @Test fun refusesARingForAnotherServer() {
        val r = RingPayloads.parse(data + ("server" to "https://evil.example"), server)
        assertEquals(RingParse.Invalid("other server"), r)
    }

    @Test fun refusesWithoutASession() {
        assertEquals(RingParse.Invalid("no session"), RingPayloads.parse(data, null))
    }

    @Test fun refusesMalformedIdsAndDates() {
        assertEquals(RingParse.Invalid("callId"), RingPayloads.parse(data + ("callId" to "../x"), server))
        assertEquals(RingParse.Invalid("threadId"), RingPayloads.parse(data - "threadId", server))
        assertEquals(RingParse.Invalid("expiresAt"), RingPayloads.parse(data + ("expiresAt" to "tomorrow"), server))
        assertEquals(RingParse.Invalid("expiresAt"), RingPayloads.parse(data + ("expiresAt" to "2026-02-30T00:00:00Z"), server))
        assertEquals(RingParse.Invalid("server"), RingPayloads.parse(data + ("server" to "http://liaison.example.com"), server))
    }

    @Test fun originsCompareNormalised() {
        val r = RingPayloads.parse(data + ("server" to "HTTPS://Liaison.Example.com/"), server)
        assertTrue(r is RingParse.Ring)
        assertEquals("http://10.0.2.2:3000", RingPayloads.normaliseOrigin("http://10.0.2.2:3000"))
        assertNull(RingPayloads.normaliseOrigin("https://host/path"))
        assertNull(RingPayloads.normaliseOrigin("ftp://host"))
    }

    @Test fun blankCallerAndLongNames() {
        val blank = RingPayloads.parse(data + ("callerName" to "  "), server) as RingParse.Ring
        assertEquals("Liaison", blank.ring.callerName)
        val long = RingPayloads.parse(data + ("callerName" to "x".repeat(500)), server) as RingParse.Ring
        assertEquals(RingPayloads.MAX_CALLER_NAME, long.ring.callerName.length)
    }

    @Test fun isoParsing() {
        assertEquals(0L, RingPayloads.parseIsoUtc("1970-01-01T00:00:00Z"))
        assertEquals(951782400000L, RingPayloads.parseIsoUtc("2000-02-29T00:00:00.000Z"))
        assertEquals(1795967234100L, RingPayloads.parseIsoUtc("2026-11-29T15:47:14.1Z"))
        assertNull(RingPayloads.parseIsoUtc("2026-11-29T15:47:14+01:00"))
    }

    @Test fun presentation() {
        assertEquals(RingPresentation.FULL_SCREEN, ringPresentation(33, false))
        assertEquals(RingPresentation.FULL_SCREEN, ringPresentation(34, true))
        assertEquals(RingPresentation.HEADS_UP, ringPresentation(34, false))
        assertEquals(RingPresentation.HEADS_UP, ringPresentation(36, false))
    }
}
