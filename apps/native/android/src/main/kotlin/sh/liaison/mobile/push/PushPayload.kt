// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

/** The server's push kinds (contract `NativePushFcmData.type`). */
enum class PushKind(val wire: String, val channel: PushChannel) {
    MENTION("mention", PushChannel.MENTIONS),
    DM("dm", PushChannel.MESSAGES),
    APPROVAL("approval", PushChannel.APPROVALS),
    ATTENTION("attention", PushChannel.OTHER),
    NODE_SESSION("node_session", PushChannel.OTHER),
    ;

    companion object {
        fun of(wire: String?): PushKind? = entries.firstOrNull { it.wire == wire }
    }
}

/** The notification channels, one per kind group; each one the user can tune in Settings. */
enum class PushChannel(val id: String) {
    MESSAGES("messages"),
    MENTIONS("mentions"),
    APPROVALS("approvals"),
    OTHER("other"),
}

/**
 * One data-only FCM message from a Liaison server (contract `NativePushFcmData`; every
 * value is a string). [title] and [body] are null on a redacted push: the notification
 * then says only what kind of thing happened ([PushNotifier]). [silent]: shown without
 * sound or heads-up (the server sends it at normal priority). [group] bundles a thread's
 * or an app's notifications; a newer push with the same [tag] replaces the older one.
 */
data class PushPayload(
    val kind: PushKind,
    val deepLink: String,
    val server: String,
    val badgeCount: Int,
    val group: String,
    val tag: String?,
    val title: String?,
    val body: String?,
    val silent: Boolean,
    val notificationId: String?,
    val threadId: String?,
    val sessionId: String?,
    val serverLabel: String?,
    val settle: String?,
    /** What a tap hands MainActivity: the keys core `Router.routePush` reads, never the text. */
    val routing: Map<String, String>,
) {
    /** Server-scoped keys, so two servers' `tag`/`group` values never collide on this device. */
    val notificationTag: String get() = "$server|${tag ?: notificationId ?: deepLink}"
    val groupKey: String get() = "$server|$group"

    companion object {
        /** The keys a tap carries to the core router (`routePush`) and the receipt path. */
        val ROUTING_KEYS = listOf("deepLink", "server", "replyRootId", "messageId", "threadId", "sessionId", "notificationId", "type")

        /**
         * The payload, or null when it is not a Liaison push (an unknown kind, or one of the
         * required keys missing: nothing to open, so nothing to show).
         */
        fun parse(data: Map<String, String>): PushPayload? {
            val kind = PushKind.of(data["type"]) ?: return null
            val deepLink = data["deepLink"]?.takeIf { it.isNotEmpty() } ?: return null
            val server = data["server"]?.takeIf { it.isNotEmpty() } ?: return null
            val group = data["group"]?.takeIf { it.isNotEmpty() } ?: return null
            return PushPayload(
                kind = kind,
                deepLink = deepLink,
                server = server,
                badgeCount = data["badgeCount"]?.toIntOrNull()?.coerceAtLeast(0) ?: 0,
                group = group,
                tag = data["tag"]?.takeIf { it.isNotEmpty() },
                title = data["title"]?.takeIf { it.isNotBlank() },
                body = data["body"]?.takeIf { it.isNotBlank() },
                silent = data["silent"] == "1",
                notificationId = data["notificationId"]?.takeIf { it.isNotEmpty() },
                threadId = data["threadId"]?.takeIf { it.isNotEmpty() },
                sessionId = data["sessionId"]?.takeIf { it.isNotEmpty() },
                serverLabel = data["serverLabel"]?.takeIf { it.isNotBlank() },
                settle = data["settle"]?.takeIf { it.isNotEmpty() },
                routing = ROUTING_KEYS.mapNotNull { key -> data[key]?.let { key to it } }.toMap(),
            )
        }
    }
}
