// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

import kotlin.time.ExperimentalTime
import kotlin.time.Instant

// Calendar dates, wall-clock times and IANA time zones for the calendar screens, with the
// same rules as the web's shared module (packages/shared/src/calendar-recurrence.ts): a
// wall-clock time skipped by a spring-forward gap reads with the offset in force before
// the gap (02:30 becomes 03:30), a time repeated by a fall-back change is its FIRST
// instance. The platform only answers "what is this zone's UTC offset at this instant"
// (java.time on Android and the JVM, NSTimeZone on iOS); the rest is plain arithmetic so
// both apps and the web agree on every instant.

/** The UTC offset of [zone] at [epochMs] in milliseconds, null when the platform has no such zone. */
internal expect fun platformZoneOffsetMillis(zone: String, epochMs: Long): Long?

/** The device's IANA time zone. */
internal expect fun platformDeviceZone(): String

/** A calendar date (no zone): [month] 1..12. Ordered by date. */
data class CivilDate(val year: Int, val month: Int, val day: Int) : Comparable<CivilDate> {
    /** Days since 1970-01-01. */
    val epochDay: Long get() = daysFromCivil(year, month, day)

    /** 0 = Sunday .. 6 = Saturday. */
    val weekday: Int get() = (((epochDay + 4) % 7 + 7) % 7).toInt()

    fun plusDays(n: Long): CivilDate = ofEpochDay(epochDay + n)

    /** The same day [n] months later (clamped to the month's last day). */
    fun plusMonths(n: Int): CivilDate {
        val total = year * 12 + (month - 1) + n
        val y = floorDiv(total, 12)
        val m = total - y * 12 + 1
        return CivilDate(y, m, minOf(day, daysInMonth(y, m)))
    }

    val firstOfMonth: CivilDate get() = CivilDate(year, month, 1)

    /** `YYYY-MM-DD`. */
    val iso: String get() = "${pad4(year)}-${pad2(month)}-${pad2(day)}"

    override fun compareTo(other: CivilDate): Int = epochDay.compareTo(other.epochDay)

    override fun toString(): String = iso

    companion object {
        fun ofEpochDay(epochDay: Long): CivilDate = civilFromDays(epochDay)

        /** `YYYY-MM-DD` (or its first 10 characters of a longer value), null when not a date. */
        fun parse(value: String?): CivilDate? {
            val m = DATE.find(value?.trim() ?: return null) ?: return null
            val (y, mo, d) = m.destructured
            val date = CivilDate(y.toInt(), mo.toInt(), d.toInt())
            return if (date.month in 1..12 && date.day in 1..daysInMonth(date.year, date.month)) date else null
        }

        fun daysInMonth(year: Int, month: Int): Int = when (month) {
            2 -> if (year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)) 29 else 28
            4, 6, 9, 11 -> 30
            else -> 31
        }

        private val DATE = Regex("^(\\d{4})-(\\d{2})-(\\d{2})")
    }
}

/** A wall-clock time: what a clock in some zone shows. [month] 1..12. */
data class WallTime(
    val year: Int,
    val month: Int,
    val day: Int,
    val hour: Int,
    val minute: Int,
    val second: Int = 0,
    val millis: Int = 0,
) {
    val date: CivilDate get() = CivilDate(year, month, day)

    /** Minutes since midnight. */
    val minuteOfDay: Int get() = hour * 60 + minute

    /** This wall time read as if it were UTC (the arithmetic base of every conversion). */
    internal val asUtcMillis: Long
        get() = date.epochDay * DAY_MS + hour * 3_600_000L + minute * 60_000L + second * 1000L + millis

    companion object {
        fun of(date: CivilDate, hour: Int = 0, minute: Int = 0): WallTime = WallTime(date.year, date.month, date.day, hour, minute)

        internal fun ofUtcMillis(ms: Long): WallTime {
            val day = floorDiv(ms, DAY_MS)
            val date = CivilDate.ofEpochDay(day)
            val rest = ms - day * DAY_MS
            return WallTime(
                date.year,
                date.month,
                date.day,
                (rest / 3_600_000L).toInt(),
                ((rest / 60_000L) % 60).toInt(),
                ((rest / 1000L) % 60).toInt(),
                (rest % 1000L).toInt(),
            )
        }
    }
}

/** IANA time zone arithmetic. An unknown or null zone reads as UTC, as on the web. */
object TimeZones {
    const val UTC: String = "UTC"

    /** The device's zone (the screens show times in it). */
    fun device(): String = platformDeviceZone()

    fun isValid(zone: String?): Boolean = !zone.isNullOrBlank() && platformZoneOffsetMillis(zone, 0) != null

    /** [zone]'s UTC offset at [epochMs] (0 for UTC or an unknown zone). */
    fun offsetMillis(epochMs: Long, zone: String?): Long =
        if (zone.isNullOrBlank()) 0 else platformZoneOffsetMillis(zone, epochMs) ?: 0

    /** What a clock in [zone] shows at [epochMs]. */
    fun wallClock(epochMs: Long, zone: String?): WallTime = WallTime.ofUtcMillis(epochMs + offsetMillis(epochMs, zone))

    /** The calendar day [epochMs] falls on in [zone]. */
    fun dateOf(epochMs: Long, zone: String?): CivilDate = wallClock(epochMs, zone).date

    /**
     * The instant [wall] has in [zone]: a time skipped by a spring-forward gap reads with
     * the offset before it, a time repeated by a fall-back change is its first instance.
     * The candidates are the time read with the offsets a day before and a day after (a
     * zone changes at most once in between).
     */
    fun instantOf(wall: WallTime, zone: String?): Long {
        val asUtc = wall.asUtcMillis
        if (zone.isNullOrBlank() || !isValid(zone)) return asUtc
        val before = asUtc - offsetMillis(asUtc - DAY_MS, zone)
        val after = asUtc - offsetMillis(asUtc + DAY_MS, zone)
        fun matches(instant: Long): Boolean {
            val back = wallClock(instant, zone)
            return back.copy(millis = 0) == wall.copy(millis = 0)
        }
        val valid = listOf(before, after).filter(::matches)
        return valid.minOrNull() ?: before
    }

    /** Midnight starting [date] in [zone]. */
    fun startOfDay(date: CivilDate, zone: String?): Long = instantOf(WallTime.of(date), zone)

    /** An instant as ISO 8601 UTC with milliseconds (`2026-12-01T09:00:00.000Z`), as the web's `toISOString`. */
    fun isoUtc(epochMs: Long): String {
        val w = WallTime.ofUtcMillis(epochMs)
        return "${pad4(w.year)}-${pad2(w.month)}-${pad2(w.day)}T${pad2(w.hour)}:${pad2(w.minute)}:${pad2(w.second)}.${pad3(w.millis)}Z"
    }

    /** An instant as ISO 8601 with [zone]'s offset at that instant (`2026-12-01T10:00:00+01:00`). */
    fun isoIn(epochMs: Long, zone: String?): String {
        if (zone.isNullOrBlank() || !isValid(zone)) return isoUtc(epochMs).replace(Regex("\\.\\d{3}Z$"), "Z")
        val w = wallClock(epochMs, zone)
        val offsetMin = (offsetMillis(epochMs, zone) / 60_000L).toInt()
        val sign = if (offsetMin < 0) "-" else "+"
        val abs = kotlin.math.abs(offsetMin)
        return "${pad4(w.year)}-${pad2(w.month)}-${pad2(w.day)}T${pad2(w.hour)}:${pad2(w.minute)}:${pad2(w.second)}$sign${pad2(abs / 60)}:${pad2(abs % 60)}"
    }

    /** An ISO 8601 instant (`Z` or an offset), null when it cannot be read. */
    @OptIn(ExperimentalTime::class)
    fun parseInstant(value: String?): Long? {
        if (value.isNullOrBlank()) return null
        return try {
            Instant.parse(value.trim()).toEpochMilliseconds()
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}

internal const val DAY_MS: Long = 86_400_000L

internal fun floorDiv(a: Long, b: Long): Long {
    val q = a / b
    return if ((a % b != 0L) && ((a < 0) != (b < 0))) q - 1 else q
}

internal fun floorDiv(a: Int, b: Int): Int = floorDiv(a.toLong(), b.toLong()).toInt()

// Howard Hinnant's civil date algorithms (proleptic Gregorian).
private fun daysFromCivil(y0: Int, m: Int, d: Int): Long {
    val y = (if (m <= 2) y0 - 1 else y0).toLong()
    val era = floorDiv(y, 400)
    val yoe = y - era * 400
    val mp = (m + 9) % 12
    val doy = (153 * mp + 2) / 5 + d - 1
    val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
    return era * 146_097 + doe - 719_468
}

private fun civilFromDays(z0: Long): CivilDate {
    val z = z0 + 719_468
    val era = floorDiv(z, 146_097)
    val doe = z - era * 146_097
    val yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365
    val y = yoe + era * 400
    val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
    val mp = (5 * doy + 2) / 153
    val d = (doy - (153 * mp + 2) / 5 + 1).toInt()
    val m = (if (mp < 10) mp + 3 else mp - 9).toInt()
    return CivilDate((if (m <= 2) y + 1 else y).toInt(), m, d)
}

internal fun pad2(n: Int): String = n.toString().padStart(2, '0')

internal fun pad3(n: Int): String = n.toString().padStart(3, '0')

internal fun pad4(n: Int): String = n.toString().padStart(4, '0')
