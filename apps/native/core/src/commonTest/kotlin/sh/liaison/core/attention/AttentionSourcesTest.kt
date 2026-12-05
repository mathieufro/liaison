// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.attention

import sh.liaison.core.attention.AttentionSources.SourceError
import kotlin.test.Test
import kotlin.test.assertEquals

class AttentionSourcesTest {
    private val refreshing = AttentionSources.REFRESHING_MESSAGE

    @Test
    fun aRefreshingSourceIsUpdatingNotFailed() {
        val split = AttentionSources.split(
            listOf(SourceError("tickets", refreshing), SourceError("projects", refreshing), SourceError("mail", "boom")),
            emptyMap(), nowMillis = 1_000,
        )
        assertEquals(listOf("mail"), split.failed)
        assertEquals(listOf("projects", "tickets"), split.updating)
        assertEquals(mapOf("tickets" to 1_000L, "projects" to 1_000L), split.since)
    }

    @Test
    fun aSourceStillRefreshingAfterTheGraceFails() {
        val first = AttentionSources.split(listOf(SourceError("tickets", refreshing)), emptyMap(), nowMillis = 0)
        val later = AttentionSources.split(
            listOf(SourceError("tickets", refreshing)), first.since, nowMillis = AttentionSources.UPDATING_GRACE_MS,
        )
        assertEquals(listOf("tickets"), later.failed)
        assertEquals(emptyList(), later.updating)
    }

    @Test
    fun aSourceThatRecoveredStartsAFreshGrace() {
        val first = AttentionSources.split(listOf(SourceError("tickets", refreshing)), emptyMap(), nowMillis = 0)
        val recovered = AttentionSources.split(emptyList(), first.since, nowMillis = 5_000)
        assertEquals(emptyMap(), recovered.since)
        val again = AttentionSources.split(listOf(SourceError("tickets", refreshing)), recovered.since, nowMillis = 30_000)
        assertEquals(listOf("tickets"), again.updating)
        assertEquals(emptyList(), again.failed)
    }

    @Test
    fun theMessageMatchesTheServersContract() {
        assertEquals("This list is out of date and is being refreshed.", AttentionSources.REFRESHING_MESSAGE)
    }
}
