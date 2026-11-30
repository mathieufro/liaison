// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.calls

/**
 * The ring an FCM data message carries (apps/api modules/push/sender.ts
 * `ringData`): `type: "call_ring"`, callId, threadId, callerName, expiresAt
 * (ISO 8601, UTC, from `Date.toISOString()`) and the server's origin. Data only,
 * high priority, 45 s ttl; there is no cancel push (D18).
 *
 * Pure Kotlin on purpose: it runs in the JVM unit tests, and it is the one
 * place a message from the network becomes a ring this phone shows.
 */
data class RingPayload(
    val callId: String,
    val threadId: String,
    val callerName: String,
    val expiresAtMs: Long,
    val server: String,
)

sealed interface RingParse {
    data class Ring(val ring: RingPayload) : RingParse
    /** Some other push (a notification): not ours, hand it on. */
    data object NotARing : RingParse
    /** A ring we refuse, with why (logged, never shown). */
    data class Invalid(val reason: String) : RingParse
}

object RingPayloads {
    const val TYPE = "call_ring"
    private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
    /** A caller's name is a label: cut it rather than draw a wall of text. */
    const val MAX_CALLER_NAME = 120

    /**
     * Parses FCM's `data` map. `sessionServer` is the origin the stored session
     * belongs to: a ring that names another server is refused, so a push can
     * never point this phone's bearer at a host it was not issued for.
     */
    fun parse(data: Map<String, String>, sessionServer: String?): RingParse {
        if (data["type"] != TYPE) return RingParse.NotARing
        val callId = data["callId"]
        if (callId == null || !UUID.matches(callId)) return RingParse.Invalid("callId")
        val threadId = data["threadId"]
        if (threadId == null || !UUID.matches(threadId)) return RingParse.Invalid("threadId")
        val expiresAt = data["expiresAt"]?.let { parseIsoUtc(it) } ?: return RingParse.Invalid("expiresAt")
        val server = data["server"]?.let { normaliseOrigin(it) } ?: return RingParse.Invalid("server")
        if (sessionServer == null) return RingParse.Invalid("no session")
        if (normaliseOrigin(sessionServer) != server) return RingParse.Invalid("other server")
        val name = data["callerName"]?.trim().orEmpty().ifEmpty { "Liaison" }.take(MAX_CALLER_NAME)
        return RingParse.Ring(RingPayload(callId, threadId, name, expiresAt, server))
    }

    /**
     * `scheme://host[:port]`, lower case, no path and no trailing slash; null
     * for anything that is not an http(s) origin. http is accepted only for a
     * loopback or emulator host (a development server).
     */
    fun normaliseOrigin(raw: String): String? {
        val m = Regex("^(https?)://([A-Za-z0-9.\\-\\[\\]:]+?)(:(\\d{1,5}))?/?$", RegexOption.IGNORE_CASE).find(raw.trim()) ?: return null
        val scheme = m.groupValues[1].lowercase()
        val host = m.groupValues[2].lowercase()
        val port = m.groupValues[4]
        if (host.isEmpty()) return null
        if (scheme == "http" && host !in DEV_HOSTS) return null
        return if (port.isEmpty()) "$scheme://$host" else "$scheme://$host:$port"
    }

    private val DEV_HOSTS = setOf("localhost", "127.0.0.1", "10.0.2.2")

    /** `YYYY-MM-DDTHH:MM:SS[.fff]Z` (what `Date.toISOString()` writes) to epoch ms; null for anything else. */
    fun parseIsoUtc(s: String): Long? {
        val m = Regex("^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(\\.(\\d{1,9}))?Z$").find(s) ?: return null
        val g = m.groupValues
        val year = g[1].toInt()
        val month = g[2].toInt()
        val day = g[3].toInt()
        val hour = g[4].toInt()
        val minute = g[5].toInt()
        val second = g[6].toInt()
        if (month !in 1..12 || day !in 1..daysInMonth(year, month) || hour > 23 || minute > 59 || second > 59) {
            return null
        }
        val millis = if (g[8].isEmpty()) 0 else g[8].padEnd(3, '0').substring(0, 3).toInt()
        val days = daysFromCivil(year, month, day)
        return ((days * 24 + hour) * 60 + minute) * 60_000L + second * 1000L + millis
    }

    private fun daysInMonth(y: Int, m: Int): Int = when (m) {
        2 -> if ((y % 4 == 0 && y % 100 != 0) || y % 400 == 0) 29 else 28
        4, 6, 9, 11 -> 30
        else -> 31
    }

    /** Days since 1970-01-01 (Howard Hinnant's algorithm). */
    private fun daysFromCivil(year: Int, month: Int, day: Int): Long {
        val y = if (month <= 2) year - 1 else year
        val era = (if (y >= 0) y else y - 399) / 400
        val yoe = y - era * 400
        val mp = (month + 9) % 12
        val doy = (153 * mp + 2) / 5 + day - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097L + doe - 719468L
    }
}
