// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

/** A participant's connection quality, as LiveKit reports it (web room-view `TileQuality`). */
enum class LinkQuality { EXCELLENT, GOOD, POOR, LOST, UNKNOWN }

/**
 * One person (one device) in the room, for the app's call screen: one tile per
 * identity (`<userId>:<deviceId>` for a member, `guest:<linkId>` for a guest), so
 * one person on two devices is two tiles, as on the web.
 */
data class CallParticipant(
    val identity: String,
    /** The name the media token carries; a guest's is the name they typed. */
    val name: String,
    val isLocal: Boolean,
    val speaking: Boolean,
    val micEnabled: Boolean,
    val cameraEnabled: Boolean,
    val quality: LinkQuality,
    /**
     * The camera track this device can draw now (its sid: subscribed and not muted), null
     * otherwise. The call screen keys a tile's video view on it, so a late or replaced
     * track gets a fresh view.
     */
    val videoTrack: String? = null,
    /**
     * The screen share track this device can draw now (subscribed and not muted), null when
     * this person shares nothing. The call stage puts it on the big stage.
     */
    val screenTrack: String? = null,
    /** This person is sharing their screen (this device: presenting; its own share is never drawn). */
    val sharing: Boolean = false,
) {
    /** A person outside the org, admitted by a join link (the server mints the identity). */
    val guest: Boolean get() = RoomTiles.isGuest(identity)

    /** The member's user id; empty for a guest. */
    val userId: String get() = RoomTiles.userIdOf(identity)
}

/** The pure part of the room view (web apps/web/src/modules/calls/room-view.ts). */
object RoomTiles {
    fun isGuest(identity: String): Boolean = identity.startsWith("guest:")

    fun userIdOf(identity: String): String {
        if (isGuest(identity)) return ""
        val at = identity.indexOf(':')
        return if (at > 0) identity.substring(0, at) else identity
    }

    /** LiveKit's `ConnectionQuality` name to ours; anything else is unknown. */
    fun quality(name: String?): LinkQuality =
        LinkQuality.entries.firstOrNull { it.name == name?.uppercase() } ?: LinkQuality.UNKNOWN

    /** This device first, then the others in the order they joined. */
    fun ordered(local: CallParticipant?, remote: List<CallParticipant>): List<CallParticipant> =
        listOfNotNull(local) + remote.filterNot { it.isLocal }
}

/**
 * Whether the lock-screen call screen hands the answered call over to the app's own
 * call screen: once the call is live, the phone is unlocked and the app gave a screen.
 * On a locked phone the call stays on [CallActivity] (the app's screens need its lock).
 */
fun handOffToApp(phase: String, keyguardLocked: Boolean, appHasScreen: Boolean): Boolean =
    appHasScreen && !keyguardLocked && (phase == "connecting" || phase == "connected")
