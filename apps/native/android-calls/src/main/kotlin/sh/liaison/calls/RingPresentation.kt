// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

/**
 * How a ring is drawn (spec C5, S18). A full-screen intent is the incoming-call
 * screen over the lock screen; Android 14 lets a person (or Play policy) take
 * USE_FULL_SCREEN_INTENT away, and `NotificationManager.canUseFullScreenIntent()`
 * says so: the ring is then a heads-up notification with Answer and Decline.
 * Before 14 the permission is granted at install.
 */
enum class RingPresentation { FULL_SCREEN, HEADS_UP }

fun ringPresentation(sdkInt: Int, canUseFullScreenIntent: Boolean): RingPresentation =
    if (sdkInt >= 34 && !canUseFullScreenIntent) RingPresentation.HEADS_UP else RingPresentation.FULL_SCREEN
