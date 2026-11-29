// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.log

import kotlin.uuid.Uuid

enum class LogLevel { DEBUG, INFO, WARN, ERROR }

/**
 * Where the core's log lines go (S31): the apps route it into os_log / Logcat with the
 * same [traceId] they log on their side of the operation, and the server logs it from
 * `X-Request-Id`. The core never passes a token, a code or a body here.
 */
fun interface Logger {
    fun log(level: LogLevel, message: String, traceId: String?)
}

/** Drops every line. */
object NoopLogger : Logger {
    override fun log(level: LogLevel, message: String, traceId: String?) = Unit
}

/** Trace ids (S31): 36 characters of [A-Za-z0-9-], inside the server's accepted shape. */
object TraceId {
    /** The shape the server accepts for a client `X-Request-Id` (else it mints its own). */
    val PATTERN: Regex = Regex("^[A-Za-z0-9-]{8,64}$")

    fun next(): String = Uuid.random().toString()
}
