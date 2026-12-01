// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person

/**
 * The ring's notification and the live call's (spec C5, S18). A ring is an
 * incoming-call CallStyle notification on a high-importance ringtone channel;
 * with the full-screen intent allowed it opens [CallActivity] over the lock
 * screen, otherwise it shows heads-up with Answer and Decline
 * ([ringPresentation]). Answer opens the call screen (an activity start from a
 * user tap, which is what lets the call's foreground service start with
 * the microphone); Decline and Hang up are broadcasts to [CallActionReceiver].
 */
class RingNotifier(private val context: Context, private val host: CallsHost) {
    private val manager = NotificationManagerCompat.from(context)

    init {
        run {
            val t = host.strings
            val nm = context.getSystemService(NotificationManager::class.java)
            val ring = NotificationChannel(CHANNEL_RING, t.ringChannel, NotificationManager.IMPORTANCE_HIGH).apply {
                description = t.ringChannelDescription
                setSound(
                    RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build(),
                )
                enableVibration(true)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            val ongoing = NotificationChannel(CHANNEL_ONGOING, t.ongoingChannel, NotificationManager.IMPORTANCE_LOW)
            nm.createNotificationChannel(ring)
            nm.createNotificationChannel(ongoing)
        }
    }

    fun presentation(): RingPresentation {
        val can = if (Build.VERSION.SDK_INT >= 34) {
            context.getSystemService(NotificationManager::class.java).canUseFullScreenIntent()
        } else true
        return ringPresentation(Build.VERSION.SDK_INT, can)
    }

    fun showRing(ring: RingPayload) {
        val caller = Person.Builder().setName(ring.callerName).setImportant(true).build()
        val answer = PendingIntent.getActivity(
            context, 1, CallActivity.intent(context, CallActivity.ACTION_ANSWER, ring.callId), FLAGS,
        )
        val decline = PendingIntent.getBroadcast(
            context, 2, CallActionReceiver.intent(context, CallActionReceiver.ACTION_DECLINE, ring.callId), FLAGS,
        )
        val screen = PendingIntent.getActivity(
            context, 3, CallActivity.intent(context, CallActivity.ACTION_SHOW, ring.callId), FLAGS,
        )
        val presentation = presentation()
        val builder = NotificationCompat.Builder(context, CHANNEL_RING)
            .setSmallIcon(host.notificationIcon)
            .setContentTitle(ring.callerName)
            .setContentText(host.strings.incomingCall)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(screen)
            .setTimeoutAfter(maxOf(5_000L, ring.expiresAtMs - System.currentTimeMillis() + 5_000L))
            .addPerson(caller)
        if (presentation == RingPresentation.FULL_SCREEN) {
            builder.setFullScreenIntent(screen, true)
                .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer))
        } else {
            // Android 14+ refuses a CallStyle notification that has neither a
            // full-screen intent nor a foreground service (measured on the API
            // 36 emulator: IllegalArgumentException "CallStyle notifications
            // must be for a foreground service ... or use a fullScreenIntent"),
            // so the heads-up ring is a plain high-priority notification with
            // the same two actions.
            builder.addAction(0, host.strings.decline, decline).addAction(0, host.strings.answer, answer)
        }
        lastPresentation = presentation
        notify(ID_RING, builder.build())
    }

    fun cancelRing() = manager.cancel(ID_RING)

    fun ongoing(title: String): Notification {
        val caller = Person.Builder().setName(title).build()
        val hangUp = PendingIntent.getBroadcast(
            context, 4, CallActionReceiver.intent(context, CallActionReceiver.ACTION_HANG_UP, null), FLAGS,
        )
        val target = host.appCallIntent(context) ?: CallActivity.intent(context, CallActivity.ACTION_SHOW, null)
        val screen = PendingIntent.getActivity(context, 5, target, FLAGS)
        return NotificationCompat.Builder(context, CHANNEL_ONGOING)
            .setSmallIcon(host.notificationIcon)
            .setContentTitle(title)
            .setContentText(host.strings.ongoingCall)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setContentIntent(screen)
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(caller, hangUp))
            .addPerson(caller)
            .build()
    }

    private fun notify(id: Int, n: Notification) {
        try {
            manager.notify(id, n)
        } catch (_: SecurityException) {
            // POST_NOTIFICATIONS refused: the Telecom call and the app's own ring UI remain.
        } catch (e: IllegalArgumentException) {
            // The system refused this notification's shape: never crash the process over it.
            android.util.Log.w("LiaisonCalls", "ring notification refused", e)
        }
    }

    companion object {
        const val CHANNEL_RING = "liaison.calls.ring"
        const val CHANNEL_ONGOING = "liaison.calls.ongoing"
        const val ID_RING = 7101
        const val ID_ONGOING = 7102
        private const val FLAGS = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

        /** The last ring's presentation, for the debug log and the emulator check (S18). */
        @Volatile var lastPresentation: RingPresentation? = null
    }
}
