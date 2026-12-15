// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.theme

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class ChannelTintTest {
    @Test
    fun aChannelKeepsOneTintPerId() {
        val ids = listOf("t1", "general", "3f0c2a9e-1b7d-4c55-9e0a-7d2f1c6b8a10", "", "x")
        for (id in ids) {
            assertEquals(BrandColours.channelTint(id), BrandColours.channelTint(id), "stable for $id")
            assertTrue(BrandColours.channelTint(id) in BrandColours.PERSON_AVATARS)
        }
        // Pinned values: the tint is the web avatar hash of the id, so it never drifts between releases.
        assertEquals("#db2777", BrandColours.channelTint("t1"))
        assertEquals("#2563eb", BrandColours.channelTint(null))
        assertEquals("#2563eb", BrandColours.channelTint(""))
    }

    @Test
    fun channelsSpreadOverThePalette() {
        val tints = (1..40).map { BrandColours.channelTint("thread-$it") }.toSet()
        assertTrue(tints.size >= 5, "40 channels use at least 5 of the 8 tints, got ${tints.size}")
    }
}
