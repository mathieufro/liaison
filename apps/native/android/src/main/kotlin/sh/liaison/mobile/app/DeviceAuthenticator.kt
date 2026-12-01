// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.app

import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import sh.liaison.mobile.AppPlatform
import sh.liaison.mobile.UnlockResult

/** An action that runs something on the user's computer, asked for from the phone (D17 amendment, SES-4). */
enum class GatedAction { START_SESSION, ALLOW, APPROVE_PLAN }

/**
 * The device's own check, right before a [GatedAction] is sent, whatever the app lock
 * setting: a class 3 biometric or the screen lock (a lost or borrowed, unlocked phone must
 * not run commands on the owner's computer). Anything but [UnlockResult.PASSED] sends
 * nothing: a cancelled prompt is a no, and a phone with no screen lock cannot do these
 * three things at all ([UnlockResult.NO_SCREEN_LOCK], said on screen).
 */
fun interface DeviceAuthenticator {
    suspend fun confirm(action: GatedAction): UnlockResult

    companion object {
        /** No prompt can be shown (no activity): every gated action is refused. */
        val REFUSE = DeviceAuthenticator { UnlockResult.FAILED }
    }
}

/**
 * The prompt of the activity on screen: [LiaisonApp] attaches its platform while it shows
 * and detaches it on dispose, so a model never holds an old activity. With none attached
 * the action is refused.
 */
class PlatformAuthenticator : DeviceAuthenticator {
    @Volatile private var platform: AppPlatform? = null

    fun attach(p: AppPlatform) {
        platform = p
    }

    fun detach(p: AppPlatform) {
        if (platform === p) platform = null
    }

    override suspend fun confirm(action: GatedAction): UnlockResult =
        withContext(Dispatchers.Main.immediate) {
            val p = platform ?: return@withContext UnlockResult.FAILED
            suspendCancellableCoroutine { c -> p.authenticateAction(action) { r -> if (c.isActive) c.resume(r) } }
        }
}
