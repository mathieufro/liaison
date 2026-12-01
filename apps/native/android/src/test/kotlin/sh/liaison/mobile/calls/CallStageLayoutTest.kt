// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.mobile.calls.CallStageLayout.SpeakerTrack

/** The stage's pure layout (the web's stage-layout.ts, same rules). */
class CallStageLayoutTest {
    private fun p(id: String, local: Boolean = false, sharing: Boolean = false) =
        CallFx.participant(id, id, local = local).copy(sharing = sharing)

    private fun room(n: Int) = listOf(p("me", local = true)) + (1 until n).map { p("u$it") }

    @Test
    fun everyGridFitsItsBoxWithoutOverlap() {
        for ((w, h) in listOf(400f to 700f, 800f to 400f, 360f to 560f)) {
            for (n in 1..25) {
                val aspect = if (h > w) 3f / 4f else 16f / 9f
                val d = CallStageLayout.gridDims(n, w, h, aspect, 8f)
                assertTrue("$n tiles get cells", d.cols * d.rows >= n)
                assertTrue("$n tiles fit the width", d.cols * d.tileW + 8f * (d.cols - 1) <= w + 0.5f)
                assertTrue("$n tiles fit the height", d.rows * d.tileH + 8f * (d.rows - 1) <= h + 0.5f)
                assertTrue("$n tiles are visible", d.tileW > 0f && d.tileH > 0f)
            }
        }
    }

    @Test
    fun aLandscapeBoxPutsTwoSideBySide() {
        assertEquals(2, CallStageLayout.gridDims(2, 800f, 400f, 16f / 9f).cols)
        assertEquals(1, CallStageLayout.gridDims(2, 400f, 800f, 3f / 4f).cols)
    }

    @Test
    fun aloneIsOneTileThenOthersFillTheGridWithASelfView() {
        val alone = CallStageLayout.choose(room(1), emptyList(), null, StagePreference.AUTO, null)
        assertEquals(listOf("me"), alone.grid.map { it.identity })
        assertNull(alone.selfView)
        val four = CallStageLayout.choose(room(4), emptyList(), null, StagePreference.AUTO, null)
        assertEquals(listOf("u1", "u2", "u3"), four.grid.map { it.identity })
        assertEquals("me", four.selfView?.identity)
        assertFalse(four.staged)
    }

    @Test
    fun autoPutsTheSpeakerOnStageFromFivePeopleAndTiledNever() {
        val auto = CallStageLayout.choose(room(9), emptyList(), null, StagePreference.AUTO, "u4")
        assertEquals(StageReason.SPEAKER, auto.reason)
        assertEquals("u4", auto.stage?.identity)
        assertEquals(8, auto.filmstrip.size)
        val tiled = CallStageLayout.choose(room(9), emptyList(), null, StagePreference.TILED, "u4")
        assertFalse(tiled.staged)
        assertEquals(8, tiled.grid.size)
        val spot = CallStageLayout.choose(room(3), emptyList(), null, StagePreference.SPOTLIGHT, null)
        assertEquals("u1", spot.stage?.identity)
        assertTrue(spot.filmstrip.isEmpty())
    }

    @Test
    fun aShareTakesTheStageAndAPinWinsOverIt() {
        val people = room(3).map { if (it.identity == "u2") it.copy(sharing = true) else it }
        val share = CallStageLayout.choose(people, listOf("u2"), null, StagePreference.AUTO, null)
        assertEquals(StageItem("u2", screen = true), share.stage)
        assertEquals(StageReason.SHARE, share.reason)
        assertEquals(listOf("me:person", "u1:person", "u2:person"), share.filmstrip.map { it.key })
        val pinned = CallStageLayout.choose(people, listOf("u2"), "u1:person", StagePreference.AUTO, null)
        assertEquals(StageReason.PINNED, pinned.reason)
        assertEquals("u2:screen", pinned.filmstrip.first().key)
        // A pin on someone who left is ignored.
        assertEquals(StageReason.SHARE, CallStageLayout.choose(people, listOf("u2"), "u9:person", StagePreference.AUTO, null).reason)
    }

    @Test
    fun aNewShareClearsThePin() {
        val order = CallStageLayout.nextShareOrder(listOf("a", "b"), listOf("b", "c"))
        assertEquals(listOf("b", "c"), order)
        assertNull(CallStageLayout.nextPinOnShares("x:person", listOf("a", "b"), order))
        assertEquals("x:person", CallStageLayout.nextPinOnShares("x:person", listOf("b", "c"), listOf("b")))
    }

    @Test
    fun theSpeakingOutlineIsDebounced() {
        var s = CallStageLayout.stepSpeaking(emptyMap(), mapOf("a" to false), 0)
        s = CallStageLayout.stepSpeaking(s, mapOf("a" to true), 1_000)
        assertFalse("a cough shows nothing", s.getValue("a").shown)
        s = CallStageLayout.stepSpeaking(s, mapOf("a" to true), 1_300)
        assertTrue(s.getValue("a").shown)
        s = CallStageLayout.stepSpeaking(s, mapOf("a" to false), 1_400)
        assertTrue("a pause between words keeps it", s.getValue("a").shown)
        s = CallStageLayout.stepSpeaking(s, mapOf("a" to false), 2_200)
        assertFalse(s.getValue("a").shown)
        // Joining a call under way: who speaks now is shown at once.
        assertTrue(CallStageLayout.stepSpeaking(emptyMap(), mapOf("b" to true), 0).getValue("b").shown)
    }

    @Test
    fun theStageSwitchesSpeakerOnlyAfterSustainedSpeech() {
        val speaking = mapOf("a" to SpeakerTrack(true, 0, true), "b" to SpeakerTrack(true, 1_000, true))
        assertEquals("a", CallStageLayout.stepStageSpeaker(null, speaking, listOf("a", "b"), 1_100))
        assertEquals("a", CallStageLayout.stepStageSpeaker("a", speaking, listOf("b"), 2_000))
        assertEquals("b", CallStageLayout.stepStageSpeaker("a", speaking, listOf("b"), 2_600))
        assertNull(CallStageLayout.stepStageSpeaker("gone", emptyMap(), emptyList(), 0))
    }
}
