// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import android.app.NotificationManager
import android.content.Context
import android.service.notification.StatusBarNotification
import sh.liaison.core.server.ServerOrigin
import sh.liaison.mobile.app.PushNotices

/** A server's notifications in the shade: cleared at its sign-out (P2A-9), settled by the badge sync. */
class AndroidPushNotices(context: Context) : PushNotices {
    private val manager = context.getSystemService(NotificationManager::class.java)

    private fun ofServer(server: ServerOrigin): List<StatusBarNotification> =
        manager.activeNotifications.filter { posted ->
            val tagServer = PushNotifier.serverOfTag(posted.tag) ?: return@filter false
            ServerOrigin.parse(tagServer, allowEmulatorHost = true) == server
        }

    override fun clear(server: ServerOrigin) {
        PushTaps.clear()
        for (posted in ofServer(server)) manager.cancel(posted.tag, posted.id)
    }

    override fun settleKeys(server: ServerOrigin): List<String> =
        ofServer(server).mapNotNull { it.notification.extras?.getString(PushNotifier.EXTRA_SETTLE) }.distinct()

    override fun withdraw(server: ServerOrigin, settled: Set<String>) {
        if (settled.isEmpty()) return
        val posted = ofServer(server)
        val gone = posted.filter { it.notification.extras?.getString(PushNotifier.EXTRA_SETTLE) in settled }
        for (n in gone) manager.cancel(n.tag, n.id)
        // A group summary with nothing left under it goes too.
        val left = posted - gone.toSet()
        for (summary in left.filter { it.tag?.startsWith(PushNotifier.SUMMARY_TAG_PREFIX) == true }) {
            val group = summary.notification.group
            if (left.none { it !== summary && it.notification.group == group }) manager.cancel(summary.tag, summary.id)
        }
    }
}
