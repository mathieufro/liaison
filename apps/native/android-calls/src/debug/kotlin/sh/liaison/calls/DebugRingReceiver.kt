// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * DEBUG BUILDS ONLY (src/debug): rings the phone without FCM, for an
 * emulator with no Firebase project (S18). The extras are the FCM message's
 * data keys, and the ring goes through [CallEngine.handlePush], server check
 * included, exactly as the app's FirebaseMessagingService hands it over:
 *
 *   adb shell am broadcast -a sh.liaison.calls.DEBUG_RING -p <app id> \
 *     --es type call_ring --es callId <uuid> --es threadId <uuid> \
 *     --es callerName "'Ada Lovelace'" --es expiresAt 2026-11-29T20:00:00.000Z \
 *     --es server https://<server>
 *
 * `--es action answer|decline --es callId <uuid>`, `leave` and `state` drive
 * the call as the buttons do.
 */
class DebugRingReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!CallEngine.installed) {
            Log.w(TAG, "debug ring: CallEngine is not installed")
            return
        }
        val extras = intent.extras ?: return
        when (extras.getString("action")) {
            "answer" -> extras.getString("callId")?.let { CallEngine.answer(it) }
            "decline" -> extras.getString("callId")?.let { CallEngine.decline(it) }
            "leave" -> CallEngine.leave()
            "state" -> Log.i(TAG, "debug state ${CallEngine.state.value}")
            else -> {
                val data = extras.keySet().filter { it != "action" }.associateWith { extras.getString(it).orEmpty() }
                val handled = CallEngine.handlePush(data)
                Log.i(TAG, "debug ring handled=$handled presentation=${CallEngine.notifier().presentation()}")
            }
        }
    }

    private companion object {
        const val TAG = "LiaisonCalls"
    }
}
