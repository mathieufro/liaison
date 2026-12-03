// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import kotlin.math.ceil

/**
 * The words for a wait the server asked for (Retry-After), as the web's
 * `formatRetryDelay` (apps/web/src/lib/format-retry.ts): a `kernel.retryDelay.*`
 * catalog key and the number it takes. Rounded up so the promise is never shorter
 * than the real wait, and in the unit a person reads (seconds under 90 s, minutes
 * under 90 min, then hours), never "3525 seconds". No wait known: "in a moment".
 */
data class RetryDelay(val key: String, val n: Long? = null) {
    companion object {
        fun of(seconds: Long?): RetryDelay {
            if (seconds == null || seconds <= 0) return RetryDelay("kernel.retryDelay.moment")
            if (seconds < 90) {
                return if (seconds == 1L) RetryDelay("kernel.retryDelay.oneSecond") else RetryDelay("kernel.retryDelay.seconds", seconds)
            }
            val minutes = ceil(seconds / 60.0).toLong()
            if (minutes < 90) {
                return if (minutes == 1L) RetryDelay("kernel.retryDelay.oneMinute") else RetryDelay("kernel.retryDelay.minutes", minutes)
            }
            val hours = ceil(seconds / 3600.0).toLong()
            return if (hours == 1L) RetryDelay("kernel.retryDelay.oneHour") else RetryDelay("kernel.retryDelay.hours", hours)
        }
    }
}

/** The second step's refusals that change what the sign-in screen does (server `TotpRefusal`). */
object TotpRefusalCodes {
    /** The challenge is spent or expired: back to the step before the code, start again. */
    const val CHALLENGE_EXPIRED = "TOTP_CHALLENGE_EXPIRED"

    /** Too many wrong codes: the challenge is spent too; start again after the wait. */
    const val LOCKED = "TOTP_LOCKED"

    /** The day's wrong-code ceiling: the challenge stays, a recovery code still signs in. */
    const val CODES_EXHAUSTED = "TOTP_CODES_EXHAUSTED"
}
