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
    fun everyGridFitsItsBoxWithCellsBetweenFourThirdsAndSixteenNinths() {
        for ((w, h) in listOf(400f to 700f, 800f to 400f, 360f to 560f, 1180f to 720f)) {
            val range = CallStageLayout.aspectRange(w, h)
            for (n in 1..25) {
                val d = CallStageLayout.gridDims(n, w, h, 8f)
                assertTrue("$n tiles get cells", d.cols * d.rows >= n)
                assertTrue("$n tiles fit the width", d.cols * d.tileW + 8f * (d.cols - 1) <= w + 0.5f)
                assertTrue("$n tiles fit the height", d.rows * d.tileH + 8f * (d.rows - 1) <= h + 0.5f)
                assertTrue("$n tiles are visible", d.tileW > 0f && d.tileH > 0f)
                val aspect = d.tileW / d.tileH
                assertTrue("$n in ${w}x$h: aspect $aspect", aspect >= range.start - 0.02f && aspect <= range.endInclusive + 0.02f)
            }
        }
    }

    @Test
    fun theGridFillsTheBox() {
        // e798 B1: 6 people at a 1424x720 stage are 3x2 and use the height (no bands).
        val six = CallStageLayout.gridDims(6, 1424f, 720f)
        assertEquals(listOf(3, 2), listOf(six.cols, six.rows))
        assertTrue("the height is used", six.rows * six.tileH + 8f > 700f)
        val four = CallStageLayout.gridDims(4, 386f, 640f)
        assertEquals(listOf(2, 2), listOf(four.cols, four.rows))
        assertTrue("portrait cells in a portrait box", four.tileH > four.tileW)
        assertEquals(2, CallStageLayout.gridDims(2, 800f, 400f).cols)
        assertEquals(1, CallStageLayout.gridDims(2, 400f, 800f).cols)
        assertEquals(0, CallStageLayout.gridDims(0, 100f, 100f).cols)
    }

    @Test
    fun theStageTileFillsItsBoxWithinTheAspectRange() {
        // e798 B3: a 4:3..16:9 box is filled whole (no letterbox); a wider one is clamped, centred.
        val fits = CallStageLayout.stageFrame(870f, 652f)
        assertEquals(870f to 652f, fits.w to fits.h)
        val wide = CallStageLayout.stageFrame(1200f, 400f)
        assertEquals(400f, wide.h)
        assertEquals(kotlin.math.floor(400f * 16f / 9f), wide.w)
        assertEquals(600f, wide.x + wide.w / 2f, 1f)
    }

    @Test
    fun aloneShowsTheWaitingCard() {
        val alone = CallStageLayout.choose(room(1), emptyList(), null, StagePreference.AUTO, null)
        assertTrue(alone.alone)
        assertEquals(listOf("me"), alone.grid.map { it.identity })
        assertNull(alone.selfView)
        assertFalse(CallStageLayout.choose(room(2), emptyList(), null, StagePreference.AUTO, null).alone)
    }

    @Test
    fun theSelfViewIsInsideTheRemoteAtOneToOneAndATileFromThree() {
        val two = CallStageLayout.choose(room(2), emptyList(), null, StagePreference.AUTO, null)
        assertEquals(listOf("u1"), two.grid.map { it.identity })
        assertEquals("me", two.selfView?.identity)
        for (tile in listOf(StageRect(0f, 0f, 380f, 620f), StageRect(0f, 0f, 1180f, 664f), StageRect(0f, 0f, 120f, 90f))) {
            val pip = CallStageLayout.selfViewFrame(tile)
            assertTrue("$pip fully inside $tile", tile.contains(pip))
            if (tile.w > 200f) {
                assertEquals(16f, tile.right - pip.right, 0.5f)
                assertEquals(16f, tile.bottom - pip.bottom, 0.5f)
            }
        }
        val four = CallStageLayout.choose(room(4), emptyList(), null, StagePreference.AUTO, null)
        assertNull(four.selfView)
        assertEquals(listOf("u1", "u2", "u3", "me"), four.grid.map { it.identity })
        assertFalse(four.staged)
    }

    @Test
    fun theGridIsCappedAtTwentyFiveWithAPlusN() {
        val l = CallStageLayout.choose(room(30), emptyList(), null, StagePreference.TILED, null)
        assertEquals(24, l.grid.size)
        assertEquals(6, l.gridOverflow)
        val exact = CallStageLayout.choose(room(25), emptyList(), null, StagePreference.TILED, null)
        assertEquals(25, exact.grid.size)
        assertEquals(0, exact.gridOverflow)
    }

    @Test
    fun theFilmstripShowsWholeTilesAndAPlusN() {
        assertEquals(2, CallStageLayout.filmCapacity(386f, 144f))
        assertEquals(5, CallStageLayout.filmCapacity(600f, 112f))
        assertEquals(1, CallStageLayout.filmCapacity(50f, 144f))
        val items = (1..8).map { StageItem("u$it", false) }
        val (shown, overflow) = CallStageLayout.filmItems(items, 5)
        assertEquals(4, shown.size)
        assertEquals(4, overflow)
        assertEquals(0, CallStageLayout.filmItems(items.take(5), 5).second)
    }

    @Test
    fun autoPutsTheSpeakerOnStageFromFivePeopleAndTiledNever() {
        val auto = CallStageLayout.choose(room(9), emptyList(), null, StagePreference.AUTO, "u4")
        assertEquals(StageReason.SPEAKER, auto.reason)
        assertEquals("u4", auto.stage?.identity)
        assertEquals(8, auto.filmstrip.size)
        val tiled = CallStageLayout.choose(room(9), emptyList(), null, StagePreference.TILED, "u4")
        assertFalse(tiled.staged)
        assertEquals("everyone, this device included, is a tile", 9, tiled.grid.size)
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
        assertEquals("this device last in the strip", listOf("u1:person", "u2:person", "me:person"), share.filmstrip.map { it.key })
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
