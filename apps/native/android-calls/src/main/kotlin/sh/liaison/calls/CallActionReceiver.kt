// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Decline (the ring notification) and Hang up (the call notification). Not exported. */
class CallActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (!CallEngine.installed) return
        when (intent.action) {
            ACTION_DECLINE -> intent.getStringExtra(EXTRA_CALL_ID)?.let { CallEngine.decline(it) }
            ACTION_HANG_UP -> CallEngine.leave()
        }
    }

    companion object {
        const val ACTION_DECLINE = "sh.liaison.calls.DECLINE"
        const val ACTION_HANG_UP = "sh.liaison.calls.HANG_UP"
        const val EXTRA_CALL_ID = "callId"

        fun intent(context: Context, action: String, callId: String?): Intent =
            Intent(context, CallActionReceiver::class.java).setAction(action).apply {
                if (callId != null) putExtra(EXTRA_CALL_ID, callId)
            }
    }
}
