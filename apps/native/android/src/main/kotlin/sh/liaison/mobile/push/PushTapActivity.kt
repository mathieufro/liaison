// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.push

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import java.util.concurrent.atomic.AtomicReference
import sh.liaison.mobile.MainActivity

/**
 * The only door a notification tap comes through (P2A-8). It is not exported, so only
 * this app's own PendingIntent ([PushNotifier.tapIntent], explicit and immutable) can
 * start it. It hands the routing keys to [PushTaps] in memory and brings [MainActivity]
 * forward with no extras: MainActivity, which is exported for the launcher and links,
 * never reads a push from an intent, so another app cannot forge a tap (and with it a
 * silent switch between signed-in servers).
 */
class PushTapActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PushTaps.offer(PushTaps.payloadOf(intent))
        startActivity(
            Intent(this, MainActivity::class.java)
                .setAction(PushTaps.ACTION_OPEN)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        finish()
    }
}

/** The tap waiting for MainActivity, held in this process only. */
object PushTaps {
    /** What MainActivity is started with after a tap; it carries nothing itself. */
    const val ACTION_OPEN = "sh.liaison.mobile.OPEN_PUSH_TAP"

    private val pending = AtomicReference<Map<String, String>?>(null)

    fun offer(payload: Map<String, String>?) {
        if (payload != null) pending.set(payload)
    }

    /** The waiting tap, once. */
    fun take(): Map<String, String>? = pending.getAndSet(null)

    /** Drops a waiting tap (sign-out: it belonged to the session that ended). */
    fun clear() = pending.set(null)

    /** The routing keys a tap's intent carries (PushNotifier.tapIntent), or null. */
    fun payloadOf(intent: Intent?): Map<String, String>? {
        val extras = intent?.extras ?: return null
        if (extras.getString("deepLink") == null) return null
        return PushPayload.ROUTING_KEYS.mapNotNull { key -> extras.getString(key)?.let { key to it } }.toMap()
    }
}
