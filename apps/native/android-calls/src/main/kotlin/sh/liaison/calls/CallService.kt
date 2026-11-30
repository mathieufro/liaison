// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.ServiceCompat

/**
 * Keeps the process and the microphone alive for a live call with the screen
 * off or another app in front (spec C5, D28): a foreground service of types
 * phoneCall and microphone. It is started from the answer (or start) action, a
 * user interaction, never from the FCM handler: Android does not let a push
 * start a microphone service.
 */
class CallService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!CallEngine.installed) {
            stopSelf()
            return START_NOT_STICKY
        }
        val notification = CallEngine.notifier().ongoing(CallEngine.ongoingTitle())
        val types = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        } else {
            0
        }
        try {
            ServiceCompat.startForeground(this, RingNotifier.ID_ONGOING, notification, types)
        } catch (e: Exception) {
            Log.w("LiaisonCalls", "foreground refused", e)
            stopSelf()
        }
        return START_NOT_STICKY
    }
}
