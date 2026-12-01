// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The call screen's room view (web room-view.ts) and the lock-screen hand-off. */
class RoomTilesTest {
    private fun p(identity: String, local: Boolean = false) =
        CallParticipant(identity, "N", local, speaking = false, micEnabled = true, cameraEnabled = false, quality = LinkQuality.GOOD)

    @Test
    fun aGuestIsTheServersGuestIdentityOnly() {
        assertTrue(p("guest:link-1").guest)
        assertEquals("", p("guest:link-1").userId)
        // A member whose name or device id says guest is still a member.
        assertFalse(p("u-guest:dev-1").guest)
        assertEquals("u-guest", p("u-guest:dev-1").userId)
        assertEquals("u1", p("u1").userId)
    }

    @Test
    fun qualityMapsLiveKitsNamesAndDefaultsToUnknown() {
        assertEquals(LinkQuality.EXCELLENT, RoomTiles.quality("EXCELLENT"))
        assertEquals(LinkQuality.LOST, RoomTiles.quality("lost"))
        assertEquals(LinkQuality.UNKNOWN, RoomTiles.quality("SOMETHING_NEW"))
        assertEquals(LinkQuality.UNKNOWN, RoomTiles.quality(null))
    }

    @Test
    fun thisDeviceComesFirstAndOnlyOnce() {
        val me = p("u1:a", local = true)
        val tiles = RoomTiles.ordered(me, listOf(p("u2:b"), p("u1:a", local = true), p("guest:g")))
        assertEquals(listOf("u1:a", "u2:b", "guest:g"), tiles.map { it.identity })
    }

    @Test
    fun theLockScreenHandsOverOnlyALiveCallOnAnUnlockedPhone() {
        assertTrue(handOffToApp("connecting", keyguardLocked = false, appHasScreen = true))
        assertTrue(handOffToApp("connected", keyguardLocked = false, appHasScreen = true))
        assertFalse("locked: the app's screens need its lock", handOffToApp("connected", keyguardLocked = true, appHasScreen = true))
        assertFalse("still ringing", handOffToApp("ringing", keyguardLocked = false, appHasScreen = true))
        assertFalse(handOffToApp("ended", keyguardLocked = false, appHasScreen = true))
        assertFalse("no app screen", handOffToApp("connected", keyguardLocked = false, appHasScreen = false))
    }
}
