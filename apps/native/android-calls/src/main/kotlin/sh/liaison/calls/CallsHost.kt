// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import androidx.annotation.DrawableRes

/**
 * What the app gives the call engine ([CallEngine.install], from
 * `Application.onCreate`, so a ring that wakes the process finds it).
 */
interface CallsHost {
    val api: CallsApi

    /** This phone's call device id (`x-call-device`, /join, /leave): `^[A-Za-z0-9_-]{1,64}$`, stable across launches. */
    fun deviceId(): String

    /** Every word the engine shows, resolved from the app's generated string resources. */
    val strings: CallStrings

    /** The notification icon (a monochrome small icon). */
    @get:DrawableRes
    val notificationIcon: Int

    /** The API answered 401: refresh the session (the next request retries with it). */
    fun onSessionRefused() {}

    /**
     * The app's own call screen for the live call (its conversation's call screen), or
     * null to keep [CallActivity]. Opened by the ongoing-call notification, and by the
     * lock-screen call screen once the call is live on an unlocked phone ([handOffToApp]).
     */
    fun appCallIntent(context: android.content.Context): android.content.Intent? = null
}

/**
 * The engine's copy. The module carries no strings of its own: the app passes
 * these from its `native.calls.*` resources (packages/shared i18n, generated
 * at build time by apps/native/build-logic), so they are translated with the rest.
 */
data class CallStrings(
    val ringChannel: String,
    val ringChannelDescription: String,
    val ongoingChannel: String,
    val incomingCall: String,
    val ongoingCall: String,
    val answer: String,
    val decline: String,
    val hangUp: String,
    val mute: String,
    val unmute: String,
    val speaker: String,
    val speakerOff: String,
    val camera: String,
    val cameraOff: String,
    val connecting: String,
    val inCall: String,
    val answeredElsewhere: String,
    val declined: String,
    val missed: String,
    val ended: String,
    val failed: String,
    val noConnection: String,
    /** The transcription line of the lock-screen call screen (empty: not shown). */
    val transcribing: String = "",
    val transcriptionOff: String = "",
    val transcribingOtherDevice: String = "",
)

/** The lock-screen call screen's transcription line, the same states as the app's badge. */
fun transcriptionLine(snap: CallSnapshot, t: CallStrings): String {
    if (snap.phase != "connecting" && snap.phase != "connected") return ""
    return when {
        snap.recorder == "other_device" -> t.transcribingOtherDevice
        !snap.transcription || snap.recorder == "transcription_off" || snap.recorder == "stopped" -> t.transcriptionOff
        else -> t.transcribing
    }
}
