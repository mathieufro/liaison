// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class TimestampsTest {
    private val at = 1_796_221_881_386L // 2026-12-02T14:31:21.386Z

    @Test
    fun readsIsoWithZOrOffset() {
        assertEquals(at, Timestamps.epochMs("2026-12-02T14:31:21.386Z"))
        assertEquals(at, Timestamps.epochMs("2026-12-02T15:31:21.386+01:00"))
    }

    @Test
    fun readsATimeWithoutSeconds() {
        assertEquals(1_796_238_900_000L, Timestamps.epochMs("2026-12-02T20:15+01:00"))
        assertEquals(1_796_238_900_000L, Timestamps.epochMs("2026-12-02 19:15"))
    }

    @Test
    fun readsPostgresText() {
        // What the thread messages route sends (raw SQL rows): a space and an hour-only offset.
        assertEquals(at, Timestamps.epochMs("2026-12-02 14:31:21.386+00"))
        assertEquals(at, Timestamps.epochMs("2026-12-02 14:31:21.386+0000"))
        assertEquals(at, Timestamps.epochMs("2026-12-02 14:31:21.386000+00"))
        assertEquals(at + 3_600_000, Timestamps.epochMs("2026-12-02 14:31:21.386-01"))
    }

    @Test
    fun readsTimestampWithoutZoneAsUtc() {
        assertEquals(at, Timestamps.epochMs("2026-12-02 14:31:21.386"))
    }

    @Test
    fun ordersMessagesByTimeAcrossBothForms() {
        val older = Timestamps.epochMs("2026-11-21 10:28:21.386+00")!!
        val newer = Timestamps.epochMs("2026-12-02T14:31:21.386Z")!!
        kotlin.test.assertTrue(older < newer)
    }

    @Test
    fun refusesWhatIsNotADateTime() {
        assertNull(Timestamps.epochMs(null))
        assertNull(Timestamps.epochMs(""))
        assertNull(Timestamps.epochMs("2026-12-02"))
        assertNull(Timestamps.epochMs("yesterday"))
        assertNull(Timestamps.epochMs("2026-12-02X14:31:21Z"))
    }
}
