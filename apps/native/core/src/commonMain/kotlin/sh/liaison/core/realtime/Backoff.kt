// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.realtime

import kotlin.math.min
import kotlin.math.roundToLong
import kotlin.random.Random

/** The socket's timings, as the web client has them (createWebSocket.ts). */
object RealtimeTimings {
    const val HEARTBEAT_INTERVAL_MS: Long = 5_000
    const val PONG_TIMEOUT_MS: Long = 4_000
    const val PROBE_TIMEOUT_MS: Long = 3_000

    /** The presence frame goes on every 6th heartbeat: every 30 s. */
    const val PRESENCE_EVERY_BEATS: Int = 6
    const val MAX_BACKOFF_MS: Long = 30_000

    /** 1012 (service restart): reconnect at once, spread over 0..250 ms. */
    const val RESTART_RECONNECT_JITTER_MS: Long = 250

    /** An org moving to another server: retry every 2 s for 60 s, never growing the backoff. */
    const val ORG_MOVING_RETRY_MS: Long = 2_000
    const val ORG_MOVING_WINDOW_MS: Long = 60_000
}

/**
 * The wait before reconnect attempt `attempt`: none for the first, then
 * `min(1000 * 2^(attempt-1), 30000)` spread by a 0.7-1.3 jitter, so the clients a server
 * restart cut do not all come back in the same second.
 */
fun reconnectDelay(attempt: Int, random: Random = Random.Default): Long {
    if (attempt <= 0) return 0
    val exp = if (attempt - 1 >= 15) RealtimeTimings.MAX_BACKOFF_MS else 1000L shl (attempt - 1)
    val base = min(exp, RealtimeTimings.MAX_BACKOFF_MS)
    return (base * (0.7 + random.nextDouble() * 0.6)).roundToLong()
}

/** A stored cursor the server would refuse (negative, absurd) resumes from 0. */
internal fun clampEventId(raw: Long): Long = if (raw in 0 until 2_147_483_647L) raw else 0
