// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.tickets

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** The thread map's entries, as the web's thread-map-model. */
class ThreadMapTest {
    @Test
    fun theFirstLineSkipsGreetingsAndQuotes() {
        assertEquals("The parcel never arrived.", ThreadMap.firstLine("Hi Lina,\n\n> earlier\nThe parcel   never arrived.\nThanks"))
        assertEquals("Bonjour,", ThreadMap.firstLine("Bonjour,"))
        assertEquals("", ThreadMap.firstLine(null))
        val long = "x".repeat(120)
        assertEquals(90, ThreadMap.firstLine(long).length)
        assertTrue(ThreadMap.firstLine(long).endsWith("…"))
    }

    @Test
    fun offeredFromThreeMessages() {
        assertFalse(ThreadMap.available(2))
        assertTrue(ThreadMap.available(3))
    }

    @Test
    fun kinds() {
        assertEquals(ThreadMap.Kind.IN, ThreadMap.kind(TicketMessage(id = "1", kind = TicketMessage.KIND_INBOUND)))
        assertEquals(ThreadMap.Kind.NOTE, ThreadMap.kind(TicketMessage(id = "2", kind = TicketMessage.KIND_NOTE)))
        assertEquals(ThreadMap.Kind.OUT, ThreadMap.kind(TicketMessage(id = "3", kind = "outbound-pending")))
    }
}
