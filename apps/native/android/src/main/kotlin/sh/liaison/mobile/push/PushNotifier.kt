// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import sh.liaison.mobile.R

/**
 * Posts the notification of a data-only push (spec S18): the app builds it, the system
 * never sees the text. Channels per kind group ([PushChannel]); a redacted push (no
 * title or body) says only what kind of thing happened; a [PushPayload.silent] one shows
 * without sound or heads-up; [PushPayload.groupKey] bundles under a summary and
 * [PushPayload.notificationTag] replaces. A tap opens [PushTapActivity] (not exported)
 * with the routing extras; it hands them to [MainActivity], whose core router turns them
 * into a back stack (cold and warm start).
 *
 * No inline reply: the payload grants no reply credential (the receipt credential
 * authorizes receipts only), so replying would need the app's session anyway.
 */
class PushNotifier(private val context: Context) {
    private val manager = NotificationManagerCompat.from(context)

    /** Creates (or renames, on a language change) the four channels. Idempotent. */
    fun ensureChannels() {
        val system = context.getSystemService(NotificationManager::class.java)
        for (channel in PushChannel.entries) {
            val importance = if (channel == PushChannel.OTHER) NotificationManager.IMPORTANCE_DEFAULT else NotificationManager.IMPORTANCE_HIGH
            system.createNotificationChannel(NotificationChannel(channel.id, context.getString(channelName(channel)), importance))
        }
    }

    /** Whether the user lets this app post notifications (permission and app switch). */
    fun enabled(): Boolean = manager.areNotificationsEnabled()

    /** Builds and posts [payload]'s notification; false when notifications are off. */
    fun show(payload: PushPayload): Boolean {
        if (!enabled()) return false
        ensureChannels()
        val notification = build(payload)
        try {
            manager.notify(payload.notificationTag, NOTIFICATION_ID, notification)
            manager.notify(SUMMARY_TAG_PREFIX + payload.groupKey, NOTIFICATION_ID, summary(payload))
        } catch (_: SecurityException) {
            // The permission was withdrawn between the check and the post.
            return false
        }
        return true
    }

    /** The notification for [payload] (without posting it). */
    fun build(payload: PushPayload): android.app.Notification {
        val redacted = payload.title == null && payload.body == null
        val builder = NotificationCompat.Builder(context, payload.kind.channel.id)
            .setSmallIcon(R.drawable.ic_stat_liaison)
            .setContentTitle(if (redacted) context.getString(genericText(payload.kind)) else payload.title)
            .setContentText(if (redacted) null else payload.body)
            .setSubText(payload.serverLabel)
            .setGroup(payload.groupKey)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setNumber(payload.badgeCount)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setCategory(category(payload.kind))
            .setPriority(if (payload.silent) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_HIGH)
            .setSilent(payload.silent)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(payload))
            .setContentIntent(tapIntent(payload))
        // The badge sync withdraws it once the server says its item is read (AndroidPushNotices).
        payload.settle?.let { builder.addExtras(android.os.Bundle().apply { putString(EXTRA_SETTLE, it) }) }
        if (!redacted && payload.body != null) builder.setStyle(NotificationCompat.BigTextStyle().bigText(payload.body))
        return builder.build()
    }

    /** The lock-screen version: never the text, only the kind. */
    private fun publicVersion(payload: PushPayload): android.app.Notification =
        NotificationCompat.Builder(context, payload.kind.channel.id)
            .setSmallIcon(R.drawable.ic_stat_liaison)
            .setContentTitle(context.getString(genericText(payload.kind)))
            .build()

    /** The silent summary that bundles a group's notifications. */
    private fun summary(payload: PushPayload): android.app.Notification =
        NotificationCompat.Builder(context, payload.kind.channel.id)
            .setSmallIcon(R.drawable.ic_stat_liaison)
            .setContentTitle(context.getString(genericText(payload.kind)))
            .setSubText(payload.serverLabel)
            .setGroup(payload.groupKey)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setSilent(true)
            .setAutoCancel(true)
            .setContentIntent(tapIntent(payload))
            .build()

    /** Opens [PushTapActivity] (not exported) with the routing extras; it brings MainActivity forward. */
    fun tapIntent(payload: PushPayload): PendingIntent {
        val intent = Intent(context, PushTapActivity::class.java)
            .setAction(ACTION_OPEN_PUSH)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
        payload.routing.forEach { (key, value) -> intent.putExtra(key, value) }
        return PendingIntent.getActivity(
            context,
            payload.notificationTag.hashCode(),
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    companion object {
        const val ACTION_OPEN_PUSH = "sh.liaison.mobile.OPEN_PUSH"
        const val NOTIFICATION_ID = 1
        const val SUMMARY_TAG_PREFIX = "summary|"

        /** The notification extra holding the push's settle key. */
        const val EXTRA_SETTLE = "sh.liaison.settle"

        /** The server a posted notification's tag names ([PushPayload.notificationTag], summaries included). */
        fun serverOfTag(tag: String?): String? = tag?.removePrefix(SUMMARY_TAG_PREFIX)?.substringBefore('|')?.takeIf { it.isNotEmpty() }

        fun channelName(channel: PushChannel): Int =
            when (channel) {
                PushChannel.MESSAGES -> R.string.native_push_android_channelMessages
                PushChannel.MENTIONS -> R.string.native_push_android_channelMentions
                PushChannel.APPROVALS -> R.string.native_push_android_channelApprovals
                PushChannel.OTHER -> R.string.native_push_android_channelOther
            }

        /** What a redacted push of [kind] says. */
        fun genericText(kind: PushKind): Int =
            when (kind) {
                PushKind.DM -> R.string.native_push_android_redactedDm
                PushKind.MENTION -> R.string.native_push_android_redactedMention
                PushKind.APPROVAL -> R.string.native_push_android_redactedApproval
                PushKind.ATTENTION -> R.string.native_push_android_redactedAttention
                PushKind.NODE_SESSION -> R.string.native_push_android_redactedSession
            }

        private fun category(kind: PushKind): String =
            when (kind) {
                PushKind.DM, PushKind.MENTION -> NotificationCompat.CATEGORY_MESSAGE
                PushKind.APPROVAL -> NotificationCompat.CATEGORY_REMINDER
                PushKind.ATTENTION, PushKind.NODE_SESSION -> NotificationCompat.CATEGORY_STATUS
            }
    }
}
