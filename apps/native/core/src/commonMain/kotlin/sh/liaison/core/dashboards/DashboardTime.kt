// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlinx.serialization.Serializable

/**
 * THE DASHBOARD TIME RANGE, as the web handles it (`apps/web/src/modules/dashboards/time-range.ts`):
 * the presets and compare modes the server knows, the choice a link carries
 * (`?range=&from=&to=&compare=`), which choice a dashboard opens on (the link's, else the
 * person's remembered one, else the dashboard's default) and the change between two figures.
 *
 * The server resolves every window itself, in the org's time zone, and returns it with each
 * block; [resolve] and [compareWindowOf] mirror its rules only so the range chip reads right
 * before the first block answers.
 */
enum class TimePreset(val wire: String) {
    LAST_7D("last7d"),
    LAST_30D("last30d"),
    LAST_90D("last90d"),
    MTD("mtd"),
    LAST_MONTH("lastMonth"),
    QTD("qtd"),
    LAST_QUARTER("lastQuarter"),
    YTD("ytd"),
    LAST_YEAR("lastYear"),
    CUSTOM("custom"),
    ;

    /** The web's string key for this preset (`kernel.dashboards.preset*`). */
    val labelKey: String get() = "kernel.dashboards.preset" + wire.replaceFirstChar { it.uppercaseChar() }

    companion object {
        fun of(wire: String?): TimePreset? = entries.firstOrNull { it.wire == wire }

        /** The presets the picker offers, in the web's order (Custom range… last). */
        val PICKER: List<TimePreset> = entries.toList()
    }
}

enum class CompareMode(val wire: String, val labelKey: String) {
    PREVIOUS_PERIOD("previousPeriod", "kernel.dashboards.comparePrevious"),
    LAST_YEAR("lastYear", "kernel.dashboards.compareLastYear"),
    NONE("none", "kernel.dashboards.compareNone"),
    ;

    companion object {
        fun of(wire: String?): CompareMode? = entries.firstOrNull { it.wire == wire }
    }
}

/** A range: a preset, or `custom` with both days (YYYY-MM-DD, inclusive). */
@Serializable
data class TimeRange(val preset: TimePreset, val from: String? = null, val to: String? = null) {
    /** A range the server accepts: a known preset without days; custom with two days in order. */
    val isValid: Boolean
        get() {
            if (preset != TimePreset.CUSTOM) return from == null && to == null
            val f = CivilDate.parse(from) ?: return false
            val t = CivilDate.parse(to) ?: return false
            return f.dayNumber <= t.dayNumber
        }

    companion object {
        fun preset(p: TimePreset): TimeRange = TimeRange(p)

        fun custom(from: String, to: String): TimeRange = TimeRange(TimePreset.CUSTOM, from, to)
    }
}

/** Two days, YYYY-MM-DD, both inclusive. */
@Serializable
data class DayWindow(val from: String, val to: String)

/** What a viewer looks at: a range and what it is compared with. */
@Serializable
data class RangeChoice(val timeRange: TimeRange, val compare: CompareMode) {
    /** A stable key: blocks re-read when it changes. */
    val key: String
        get() = if (timeRange.preset == TimePreset.CUSTOM) "custom:${timeRange.from}:${timeRange.to}:${compare.wire}" else "${timeRange.preset.wire}:${compare.wire}"

    /** The query a block read sends: `range` (and `from`/`to` for custom) and `compare`. */
    val rangeWire: String get() = timeRange.preset.wire
    val fromWire: String? get() = timeRange.from.takeIf { timeRange.preset == TimePreset.CUSTOM }
    val toWire: String? get() = timeRange.to.takeIf { timeRange.preset == TimePreset.CUSTOM }

    /** The choice as a link's query, the web's `choiceToParams` order. */
    fun toQuery(): String = buildString {
        append("range=").append(timeRange.preset.wire)
        if (timeRange.preset == TimePreset.CUSTOM) append("&from=").append(timeRange.from.orEmpty()).append("&to=").append(timeRange.to.orEmpty())
        append("&compare=").append(compare.wire)
    }

    companion object {
        /** The server's defaults when a dashboard names none (compare with last year). */
        val DEFAULT: RangeChoice = RangeChoice(TimeRange(TimePreset.LAST_30D), CompareMode.LAST_YEAR)
    }
}

/** The parts of a choice a link carries, each checked on its own (a bad one is left out). */
data class LinkChoice(val timeRange: TimeRange? = null, val compare: CompareMode? = null) {
    val isEmpty: Boolean get() = timeRange == null && compare == null
}

/** A calendar day, with the arithmetic the presets need (UTC days, no zone). */
data class CivilDate(val y: Int, val m: Int, val d: Int) : Comparable<CivilDate> {
    val dayNumber: Long get() = daysFromCivil(y, m, d)

    override fun compareTo(other: CivilDate): Int = dayNumber.compareTo(other.dayNumber)

    fun plusDays(n: Int): CivilDate = fromDayNumber(dayNumber + n)

    fun plusMonths(n: Int): CivilDate {
        val index = y * 12 + (m - 1) + n
        val ny = floorDiv(index, 12)
        val nm = index - ny * 12 + 1
        return CivilDate(ny, nm, minOf(d, daysInMonth(ny, nm)))
    }

    val isLastOfMonth: Boolean get() = d == daysInMonth(y, m)

    fun withDay(day: Int): CivilDate = CivilDate(y, m, day)

    fun lastOfMonth(): CivilDate = CivilDate(y, m, daysInMonth(y, m))

    fun quarterStart(): CivilDate = CivilDate(y, m - ((m - 1) % 3), 1)

    override fun toString(): String = "${y.toString().padStart(4, '0')}-${m.toString().padStart(2, '0')}-${d.toString().padStart(2, '0')}"

    companion object {
        private val DAY = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$")

        fun parse(s: String?): CivilDate? {
            val m = s?.let { DAY.matchEntire(it) } ?: return null
            val (y, mo, d) = m.destructured
            val c = CivilDate(y.toInt(), mo.toInt(), d.toInt())
            if (c.m !in 1..12 || c.d < 1 || c.d > daysInMonth(c.y, c.m)) return null
            return c
        }

        fun daysInMonth(y: Int, m: Int): Int = when (m) {
            2 -> if ((y % 4 == 0 && y % 100 != 0) || y % 400 == 0) 29 else 28
            4, 6, 9, 11 -> 30
            else -> 31
        }

        private fun floorDiv(a: Int, b: Int): Int {
            val q = a / b
            return if ((a % b != 0) && ((a < 0) != (b < 0))) q - 1 else q
        }

        // Howard Hinnant's days_from_civil / civil_from_days (proleptic Gregorian, day 0 = 1970-01-01).
        internal fun daysFromCivil(y0: Int, m: Int, d: Int): Long {
            val y = (if (m <= 2) y0 - 1 else y0).toLong()
            val era = (if (y >= 0) y else y - 399) / 400
            val yoe = y - era * 400
            val mp = (m + 9) % 12
            val doy = (153 * mp + 2) / 5 + d - 1
            val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
            return era * 146097 + doe - 719468
        }

        internal fun fromDayNumber(z0: Long): CivilDate {
            val z = z0 + 719468
            val era = (if (z >= 0) z else z - 146096) / 146097
            val doe = z - era * 146097
            val yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
            val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
            val mp = (5 * doy + 2) / 153
            val d = (doy - (153 * mp + 2) / 5 + 1).toInt()
            val m = (if (mp < 10) mp + 3 else mp - 9).toInt()
            val y = (yoe + era * 400 + (if (m <= 2) 1 else 0)).toInt()
            return CivilDate(y, m, d)
        }
    }
}

object DashboardTime {
    /** The link query keys a dashboard link may carry (the web's `time-range.ts`), nothing else. */
    val LINK_KEYS: Set<String> = setOf("range", "from", "to", "compare")

    /** The days [range] covers, [today] being YYYY-MM-DD in the org's zone (the server's `today`). */
    fun resolve(range: TimeRange, today: String): DayWindow {
        val t = CivilDate.parse(today) ?: return DayWindow(today, today)
        fun win(a: CivilDate, b: CivilDate) = DayWindow(a.toString(), b.toString())
        return when (range.preset) {
            TimePreset.LAST_7D -> win(t.plusDays(-6), t)
            TimePreset.LAST_30D -> win(t.plusDays(-29), t)
            TimePreset.LAST_90D -> win(t.plusDays(-89), t)
            TimePreset.MTD -> win(t.withDay(1), t)
            TimePreset.LAST_MONTH -> t.withDay(1).plusMonths(-1).let { win(it, it.lastOfMonth()) }
            TimePreset.QTD -> win(t.quarterStart(), t)
            TimePreset.LAST_QUARTER -> {
                val start = t.quarterStart().plusMonths(-3)
                win(start, start.plusMonths(2).lastOfMonth())
            }
            TimePreset.YTD -> win(CivilDate(t.y, 1, 1), t)
            TimePreset.LAST_YEAR -> win(CivilDate(t.y - 1, 1, 1), CivilDate(t.y - 1, 12, 31))
            TimePreset.CUSTOM -> DayWindow(range.from ?: today, range.to ?: today)
        }
    }

    private fun calendarStep(p: TimePreset): Int? = when (p) {
        TimePreset.MTD, TimePreset.LAST_MONTH -> 1
        TimePreset.QTD, TimePreset.LAST_QUARTER -> 3
        TimePreset.YTD, TimePreset.LAST_YEAR -> 12
        else -> null
    }

    private fun shiftMonths(w: DayWindow, months: Int): DayWindow {
        val from = CivilDate.parse(w.from)!!
        val to = CivilDate.parse(w.to)!!
        val shifted = to.plusMonths(months)
        return DayWindow(from.plusMonths(months).toString(), (if (to.isLastOfMonth) shifted.lastOfMonth() else shifted).toString())
    }

    /** The window [window] is compared with (the server's rule), or null for no comparison. */
    fun compareWindowOf(preset: TimePreset, window: DayWindow, mode: CompareMode): DayWindow? {
        if (mode == CompareMode.NONE) return null
        val from = CivilDate.parse(window.from) ?: return null
        val to = CivilDate.parse(window.to) ?: return null
        if (mode == CompareMode.LAST_YEAR) return shiftMonths(window, -12)
        calendarStep(preset)?.let { return shiftMonths(window, -it) }
        val days = (to.dayNumber - from.dayNumber + 1).toInt()
        return DayWindow(from.plusDays(-days).toString(), from.plusDays(-1).toString())
    }

    /**
     * What a dashboard link's query carries (the part after `?`, not decoded): each part kept
     * only when valid (a bad preset, day or compare mode is dropped, so the dashboard opens on
     * its default for that part). Null when the query names any key but `range`, `from`,
     * `to`, `compare`, repeats one, or is malformed: the router refuses such a link.
     */
    fun linkChoice(query: String): LinkChoice? {
        if (query.isEmpty()) return LinkChoice()
        val seen = HashMap<String, String>()
        for (pair in query.split('&')) {
            val eq = pair.indexOf('=')
            if (eq <= 0) return null
            val key = pair.substring(0, eq)
            val value = pair.substring(eq + 1)
            if (key !in LINK_KEYS || key in seen || !LINK_VALUE.matches(value)) return null
            seen[key] = value
        }
        val range = seen["range"]
        val from = seen["from"]
        val to = seen["to"]
        val custom = range == "custom" || (range == null && (from != null || to != null))
        val tr = when {
            custom -> TimeRange(TimePreset.CUSTOM, from, to)
            range != null -> TimePreset.of(range)?.takeIf { it != TimePreset.CUSTOM }?.let { TimeRange(it) }
            else -> null
        }
        return LinkChoice(tr?.takeIf { it.isValid }, CompareMode.of(seen["compare"]))
    }

    /**
     * The choice a dashboard opens on: each part from the link when it carries a valid one,
     * else from the server's `range` (the person's remembered choice, which is already the
     * dashboard's default when they kept none), else the defaults.
     */
    fun initialChoice(link: LinkChoice, saved: RangeChoice?): RangeChoice {
        val base = saved ?: RangeChoice.DEFAULT
        return RangeChoice(link.timeRange ?: base.timeRange, link.compare ?: base.compare)
    }

    /**
     * The change from [previous] to [value] as a fraction ((value - previous) / |previous|);
     * null when there is nothing to compare (a missing value, a previous 0).
     */
    fun deltaOf(value: Double?, previous: Double?): Double? {
        if (value == null || previous == null || !value.isFinite() || !previous.isFinite() || previous == 0.0) return null
        return (value - previous) / kotlin.math.abs(previous)
    }

    /** A link value: what a preset, a day or a compare mode is made of (no escapes, no spaces). */
    private val LINK_VALUE = Regex("^[A-Za-z0-9-]{1,16}$")
}
