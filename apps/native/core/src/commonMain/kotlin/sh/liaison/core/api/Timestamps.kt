// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.api

import kotlin.time.ExperimentalTime
import kotlin.time.Instant

/**
 * The server's timestamps as epoch milliseconds. Routes built on the query builder send ISO 8601
 * (`2026-12-02T14:31:21.386Z`), but routes that read rows with raw SQL send Postgres' own text
 * (`2026-12-02 14:31:21.386+00`, a space for the `T`, an hour-only offset, up to six fraction
 * digits), sometimes both in one response. A strict ISO parse turns those into null, which sorted
 * a thread's messages by id and hid its day separators (P8 walk). Every native date read goes
 * through here.
 */
object Timestamps {
    private val SHORT_OFFSET = Regex("""([+-]\d{2})$""")
    private val COMPACT_OFFSET = Regex("""([+-]\d{2})(\d{2})$""")
    private val HAS_ZONE = Regex("""(Z|[+-]\d{2}:\d{2})$""", RegexOption.IGNORE_CASE)

    /** [text] in ISO 8601 form, or null when it is not a date and time. A bare date stays null. */
    fun normalize(text: String?): String? {
        var t = text?.trim().orEmpty()
        if (t.length < 16 || t[4] != '-' || t[7] != '-') return null
        if (t[10] == ' ') t = t.substring(0, 10) + "T" + t.substring(11)
        if (t[10] != 'T') return null
        // `HH:MM` with no seconds (an approval card's "Last message" time): the parse needs them.
        if (t.length == 16 || (t.length > 16 && t[16] != ':')) t = t.substring(0, 16) + ":00" + t.substring(16)
        t = when {
            HAS_ZONE.containsMatchIn(t) -> t
            COMPACT_OFFSET.containsMatchIn(t.substring(11)) -> t.replace(COMPACT_OFFSET, "$1:$2")
            SHORT_OFFSET.containsMatchIn(t.substring(11)) -> "$t:00"
            // `timestamp without time zone`: the server keeps those in UTC.
            else -> t + "Z"
        }
        return t
    }

    /** Epoch milliseconds of [text] (ISO 8601 or Postgres text), null when it cannot be read. */
    @OptIn(ExperimentalTime::class)
    fun epochMs(text: String?): Long? {
        val iso = normalize(text) ?: return null
        return try {
            Instant.parse(iso).toEpochMilliseconds()
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}
