// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.bugreport

import sh.liaison.core.log.LogLevel
import sh.liaison.core.log.Logger

/**
 * The app's recent log lines, in memory only (never on disk), for a bug report the user
 * reads in full before sending. Each line is kept with the server it came from: a report
 * to one server carries only that server's lines, and signing out of a server clears them.
 * Sensitive values are removed as each line is kept: bearer and refresh tokens, codes,
 * email addresses, query strings.
 */
object RecentLogs {
    const val MAX_LINES = 200
    private val lines = HashMap<String, ArrayDeque<String>>()

    /** The logger of one server's connection (its origin, `https://host`). */
    fun forServer(origin: String): Logger = Logger { level, message, traceId -> log(origin, level, message, traceId) }

    fun log(origin: String, level: LogLevel, message: String, traceId: String?) {
        val line = "${java.time.Instant.now()} ${level.name} ${redact(message)}${traceId?.let { " trace=$it" } ?: ""}"
        synchronized(lines) {
            val kept = lines.getOrPut(origin) { ArrayDeque() }
            kept.addLast(line)
            while (kept.size > MAX_LINES) kept.removeFirst()
        }
    }

    /** The lines of [origin] only, oldest first. */
    fun snapshot(origin: String): List<String> = synchronized(lines) { lines[origin]?.toList().orEmpty() }

    /** Sign-out of [origin] (or a session that ended there): its lines go. */
    fun clear(origin: String) = synchronized(lines) { lines.remove(origin) }

    private val RULES = listOf(
        Regex("""(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+""") to "$1[redacted]",
        Regex("""(?i)("?(?:access|refresh)_?token"?\s*[:=]\s*"?)[^"\s,}]+""") to "$1[redacted]",
        Regex("""(?i)("?(?:password|code|secret|ticket)"?\s*[:=]\s*"?)[^"\s,}]+""") to "$1[redacted]",
        Regex("""[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}""") to "[email]",
        Regex("""\?[^\s"]+""") to "?[query]",
    )

    fun redact(text: String): String = RULES.fold(text) { acc, (re, to) -> re.replace(acc, to) }
}
