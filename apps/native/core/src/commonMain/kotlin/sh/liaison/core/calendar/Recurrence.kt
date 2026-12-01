// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

// Recurrence expansion for Google Calendar series: a port of the web's and the API's shared
// module (packages/shared/src/calendar-recurrence.ts), so the apps show exactly the
// occurrences the web and the server compute.
//
// Supported (anything else is "complex": the caller shows the series' own first occurrence):
// - FREQ=DAILY | WEEKLY | MONTHLY | YEARLY with INTERVAL, COUNT and UNTIL
// - WEEKLY with BYDAY=MO,TU,... (plain weekdays) and WKST
// - MONTHLY with one BYMONTHDAY (15, -1) or one ordinal BYDAY (2TU, -1FR)
// - EXDATE lines (UTC, floating with TZID, or VALUE=DATE)
//
// Occurrences keep the series' wall-clock time in its zone (`start.timeZone`): a 09:00
// Europe/Paris meeting stays at 09:00 across daylight-saving changes, and its instants
// match the `originalStartTime` Google stamps on that series' exceptions.

/** One occurrence of a series, as instants. */
data class RecurrenceOccurrence(val startMs: Long, val endMs: Long)

/** [complex]: the rule is outside the supported subset ([occurrences] is then empty). */
data class RecurrenceExpansion(val complex: Boolean, val occurrences: List<RecurrenceOccurrence>)

object Recurrence {
    private enum class Freq { DAILY, WEEKLY, MONTHLY, YEARLY }

    private data class Rule(
        val freq: Freq,
        val interval: Int,
        val count: Int? = null,
        val until: Long? = null,
        /** WEEKLY: weekdays 0 = SU .. 6 = SA. */
        val byDay: List<Int>? = null,
        /** MONTHLY: nth weekday (2TU, -1FR). */
        val monthlyNth: Pair<Int, Int>? = null,
        val byMonthDay: Int? = null,
        val wkst: Int = 1,
    )

    private val WEEKDAYS = mapOf("SU" to 0, "MO" to 1, "TU" to 2, "WE" to 3, "TH" to 4, "FR" to 5, "SA" to 6)
    private const val MAX_PERIODS = 5000
    private val ICAL_UTC = Regex("^(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(\\d{2})Z$")
    private val ICAL_FLOATING = Regex("^(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(\\d{2})$")
    private val ICAL_DATE = Regex("^(\\d{4})(\\d{2})(\\d{2})$")

    private fun zoneOf(zone: String?): String? = zone?.takeIf { TimeZones.isValid(it) }

    /**
     * An RFC 5545 DATE or DATE-TIME as an instant: basic UTC (`20210602T215959Z`), floating
     * (read in [timeZone], UTC when none) or a date (its start, or its last millisecond with
     * [dateAsEnd]). Extended ISO strings are accepted too. Null when it cannot be read.
     */
    fun parseIcalDateTime(value: String, timeZone: String? = null, dateAsEnd: Boolean = false): Long? {
        val v = value.trim()
        val zone = zoneOf(timeZone)
        ICAL_UTC.find(v)?.let { m ->
            val p = m.groupValues.drop(1).map { it.toInt() }
            return WallTime(p[0], p[1], p[2], p[3], p[4], p[5]).asUtcMillis
        }
        ICAL_FLOATING.find(v)?.let { m ->
            val p = m.groupValues.drop(1).map { it.toInt() }
            return TimeZones.instantOf(WallTime(p[0], p[1], p[2], p[3], p[4], p[5]), zone)
        }
        ICAL_DATE.find(v)?.let { m ->
            val p = m.groupValues.drop(1).map { it.toInt() }
            val wall = if (dateAsEnd) WallTime(p[0], p[1], p[2], 23, 59, 59, 999) else WallTime(p[0], p[1], p[2], 0, 0)
            return TimeZones.instantOf(wall, zone)
        }
        if (Regex("^\\d{4}-\\d{2}-\\d{2}T").containsMatchIn(v)) return TimeZones.parseInstant(v)
        return null
    }

    private fun parseRule(rrule: String, zone: String?): Rule? {
        val map = HashMap<String, String>()
        for (part in rrule.replace(Regex("^RRULE:", RegexOption.IGNORE_CASE), "").split(";")) {
            val eq = part.indexOf('=')
            if (eq <= 0) continue
            map[part.substring(0, eq).trim().uppercase()] = part.substring(eq + 1).trim().uppercase()
        }
        val freq = when (map["FREQ"]) {
            "DAILY" -> Freq.DAILY
            "WEEKLY" -> Freq.WEEKLY
            "MONTHLY" -> Freq.MONTHLY
            "YEARLY" -> Freq.YEARLY
            else -> return null
        }
        if (map.keys.any { it !in setOf("FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "WKST") }) return null
        val interval = map["INTERVAL"]?.toIntOrNull() ?: if (map["INTERVAL"] == null) 1 else return null
        if (interval < 1) return null
        var rule = Rule(freq, interval, wkst = WEEKDAYS[map["WKST"] ?: "MO"] ?: 1)
        map["COUNT"]?.let { c ->
            val count = c.toIntOrNull() ?: return null
            if (count < 0) return null
            rule = rule.copy(count = count)
        }
        map["UNTIL"]?.let { u -> rule = rule.copy(until = parseIcalDateTime(u, zone, dateAsEnd = true) ?: return null) }
        map["BYMONTHDAY"]?.let { b ->
            val day = b.toIntOrNull() ?: return null
            if (freq != Freq.MONTHLY || day == 0 || kotlin.math.abs(day) > 31) return null
            rule = rule.copy(byMonthDay = day)
        }
        map["BYDAY"]?.let { b ->
            val entries = b.split(",").map { it.trim() }
            if (freq == Freq.WEEKLY) {
                val days = ArrayList<Int>()
                for (entry in entries) {
                    val wd = WEEKDAYS[entry] ?: return null
                    if (wd !in days) days.add(wd)
                }
                rule = rule.copy(byDay = days)
            } else if (freq == Freq.MONTHLY && entries.size == 1 && rule.byMonthDay == null) {
                val m = Regex("^([+-]?[1-5])(SU|MO|TU|WE|TH|FR|SA)$").find(entries[0]) ?: return null
                rule = rule.copy(monthlyNth = m.groupValues[1].removePrefix("+").toInt() to WEEKDAYS.getValue(m.groupValues[2]))
            } else {
                return null
            }
        }
        return rule
    }

    private fun periodDates(rule: Rule, base: CivilDate, k: Int): List<CivilDate> = when (rule.freq) {
        Freq.DAILY -> listOf(base.plusDays(k.toLong() * rule.interval))
        Freq.WEEKLY -> {
            val days = rule.byDay
            if (days == null) {
                listOf(base.plusDays(7L * k * rule.interval))
            } else {
                val weekStartOffset = -((base.weekday - rule.wkst + 7) % 7) + 7L * k * rule.interval
                days.map { (it - rule.wkst + 7) % 7 }.sorted().map { base.plusDays(weekStartOffset + it) }
            }
        }
        Freq.MONTHLY -> {
            val total = (base.month - 1) + k * rule.interval
            val y = base.year + floorDiv(total, 12)
            val mo = ((total % 12) + 12) % 12 + 1
            val dim = CivilDate.daysInMonth(y, mo)
            val d = rule.monthlyNth?.let { (nth, weekday) ->
                if (nth > 0) {
                    1 + ((weekday - CivilDate(y, mo, 1).weekday + 7) % 7) + (nth - 1) * 7
                } else {
                    dim - ((CivilDate(y, mo, dim).weekday - weekday + 7) % 7) + (nth + 1) * 7
                }
            } ?: rule.byMonthDay?.let { if (it > 0) it else dim + it + 1 } ?: base.day
            // A month without that day (the 31st, a fifth Tuesday) has no occurrence (RFC 5545).
            if (d in 1..dim) listOf(CivilDate(y, mo, d)) else emptyList()
        }
        Freq.YEARLY -> {
            val y = base.year + k * rule.interval
            if (base.day <= CivilDate.daysInMonth(y, base.month)) listOf(CivilDate(y, base.month, base.day)) else emptyList()
        }
    }

    private fun occurrencesBeforePeriod(rule: Rule, base: WallTime, baseMs: Long, k: Int, zone: String?): Int? {
        if (k == 0) return 0
        if (rule.freq == Freq.DAILY) return k
        if (rule.freq != Freq.WEEKLY) return null
        val days = rule.byDay ?: return k
        val firstWeekBeforeStart = periodDates(rule, base.date, 0).count { atWall(base, it, zone) < baseMs }
        return k * days.size - firstWeekBeforeStart
    }

    private fun atWall(base: WallTime, date: CivilDate, zone: String?): Long =
        TimeZones.instantOf(base.copy(year = date.year, month = date.month, day = date.day), zone)

    private fun exdates(recurrence: List<String>, zone: String?): Set<Long> {
        val out = HashSet<Long>()
        for (line in recurrence) {
            if (!Regex("^EXDATE[;:]", RegexOption.IGNORE_CASE).containsMatchIn(line)) continue
            val colon = line.indexOf(':')
            if (colon < 0) continue
            val tzid = Regex(";TZID=([^;:]+)", RegexOption.IGNORE_CASE).find(line.substring(0, colon))?.groupValues?.get(1)
            for (value in line.substring(colon + 1).split(",")) parseIcalDateTime(value, tzid ?: zone)?.let(out::add)
        }
        return out
    }

    /**
     * The occurrences of a series ([start]/[end]: its first occurrence, [recurrence] its
     * RRULE/EXDATE lines) that overlap [windowStartMs, windowEndMs). The walk starts near
     * the window, so a series begun decades before costs the same as one begun last week.
     * Exceptions (moved or cancelled instances) are the caller's to apply.
     */
    fun expand(start: CalendarPoint?, end: CalendarPoint?, recurrence: List<String>?, windowStartMs: Long, windowEndMs: Long): RecurrenceExpansion {
        val lines = recurrence.orEmpty()
        val rruleLine = lines.firstOrNull { it.startsWith("RRULE:", ignoreCase = true) }
        val startMs = start?.epochMs
        val endMs = end?.epochMs
        if (rruleLine == null || startMs == null || endMs == null) return RecurrenceExpansion(rruleLine == null, emptyList())
        val allDay = start.isDate
        val zone = if (allDay) null else zoneOf(start.timeZone)
        val rule = parseRule(rruleLine, zone) ?: return RecurrenceExpansion(true, emptyList())

        val durationMs = endMs - startMs
        val base = TimeZones.wallClock(startMs, zone)
        val excluded = exdates(lines, zone)
        val periodMaxMs = when (rule.freq) {
            Freq.DAILY -> DAY_MS
            Freq.WEEKLY -> 7 * DAY_MS
            Freq.MONTHLY -> 31 * DAY_MS
            Freq.YEARLY -> 366 * DAY_MS
        } * rule.interval
        var k = 0
        var index = 0
        val lead = windowStartMs - durationMs - startMs
        if (lead > 0) {
            val candidate = maxOf(0L, lead / periodMaxMs - 2).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            val before = occurrencesBeforePeriod(rule, base, startMs, candidate, zone)
            if (rule.count == null || before != null) {
                k = candidate
                index = before ?: 0
            }
        }

        val out = ArrayList<RecurrenceOccurrence>()
        var periods = 0
        outer@ while (periods < MAX_PERIODS) {
            for (date in periodDates(rule, base.date, k)) {
                val s = atWall(base, date, zone)
                if (s < startMs) continue
                if (rule.count != null && index >= rule.count) break@outer
                if (s >= windowEndMs || (rule.until != null && s > rule.until)) break@outer
                index++
                if (s in excluded) continue
                val e = s + durationMs
                if (e > windowStartMs) out.add(RecurrenceOccurrence(s, e))
            }
            periods++
            k++
        }
        return RecurrenceExpansion(false, out)
    }
}

/** How a repeat rule ends. */
sealed interface RepeatEnd {
    data object Never : RepeatEnd

    /** The last day (inclusive). */
    data class Until(val date: CivilDate) : RepeatEnd

    data class Count(val count: Int) : RepeatEnd
}

enum class RepeatFreq { NONE, DAILY, WEEKLY, MONTHLY, YEARLY }

/**
 * The repeat rule the event editor edits (web recurrence-rule.ts): frequency, interval,
 * weekdays (weekly) and how it ends, read from and written to one RRULE line. A rule the
 * editor cannot show reads as null: it is kept as it is, never rewritten.
 */
data class RepeatRule(
    val freq: RepeatFreq = RepeatFreq.NONE,
    val interval: Int = 1,
    /** Weekly: "MO".."SU". */
    val byDay: List<String> = emptyList(),
    val end: RepeatEnd = RepeatEnd.Never,
) {
    /**
     * The RRULE line (null for no repeat). An end date covers that whole day: an all-day
     * series ends on the date itself, a timed one at the last second of that day in the
     * series' [zone] (written in UTC), never at UTC midnight.
     */
    fun build(allDay: Boolean, zone: String?): List<String>? {
        if (freq == RepeatFreq.NONE) return null
        val parts = mutableListOf("FREQ=${freq.name}")
        if (interval > 1) parts.add("INTERVAL=$interval")
        if (freq == RepeatFreq.WEEKLY && byDay.isNotEmpty()) parts.add("BYDAY=" + WEEKDAY_CODES.filter { it in byDay }.joinToString(","))
        when (end) {
            is RepeatEnd.Count -> parts.add("COUNT=${end.count}")
            is RepeatEnd.Until -> {
                parts.add(if (allDay) "UNTIL=" + end.date.iso.replace("-", "") else "UNTIL=" + icalUtc(TimeZones.startOfDay(end.date.plusDays(1), zone) - 1000))
            }
            RepeatEnd.Never -> Unit
        }
        return listOf("RRULE:" + parts.joinToString(";"))
    }

    companion object {
        val NONE: RepeatRule = RepeatRule()

        /** Monday first, as the editor lists them. */
        val WEEKDAY_CODES: List<String> = listOf("MO", "TU", "WE", "TH", "FR", "SA", "SU")

        /** The code of a weekday (0 = Sunday .. 6 = Saturday). */
        fun codeOf(weekday: Int): String = listOf("SU", "MO", "TU", "WE", "TH", "FR", "SA")[((weekday % 7) + 7) % 7]

        /** An instant as an iCalendar UTC date-time (`20261210T105959Z`). */
        private fun icalUtc(epochMs: Long): String {
            val w = WallTime.ofUtcMillis(epochMs)
            return "${pad4(w.year)}${pad2(w.month)}${pad2(w.day)}T${pad2(w.hour)}${pad2(w.minute)}${pad2(w.second)}Z"
        }

        /**
         * The rule of a recurrence list: [NONE] for none, null when the editor cannot show it.
         * A UTC end (`UNTIL=...Z`) reads as the day it falls on in the series' [zone].
         */
        fun parse(recurrence: List<String>?, zone: String?): RepeatRule? {
            val lines = recurrence.orEmpty()
            val rrule = lines.firstOrNull { it.startsWith("RRULE:", ignoreCase = true) } ?: return if (lines.isEmpty()) NONE else null
            val parts = HashMap<String, String>()
            for (part in rrule.substring(6).split(";")) {
                val kv = part.split("=")
                if (kv.size == 2 && kv[0].isNotBlank() && kv[1].isNotBlank()) parts[kv[0].trim().uppercase()] = kv[1].trim().uppercase()
            }
            val freq = when (parts["FREQ"]) {
                "DAILY" -> RepeatFreq.DAILY
                "WEEKLY" -> RepeatFreq.WEEKLY
                "MONTHLY" -> RepeatFreq.MONTHLY
                "YEARLY" -> RepeatFreq.YEARLY
                else -> return null
            }
            if (parts.keys.any { it !in setOf("FREQ", "INTERVAL", "BYDAY", "UNTIL", "COUNT", "WKST") }) return null
            val interval = parts["INTERVAL"]?.let { it.toIntOrNull() ?: return null } ?: 1
            if (interval < 1) return null
            val byDay = parts["BYDAY"]?.split(",") ?: emptyList()
            if (byDay.isNotEmpty() && (freq != RepeatFreq.WEEKLY || byDay.any { it !in WEEKDAY_CODES })) return null
            val end: RepeatEnd = parts["COUNT"]?.let { c ->
                val count = c.toIntOrNull() ?: return null
                if (count < 1) return null
                RepeatEnd.Count(count)
            } ?: parts["UNTIL"]?.let { u ->
                val m = Regex("^(\\d{4})(\\d{2})(\\d{2})").find(u) ?: return null
                val utc = if (u.endsWith("Z")) Recurrence.parseIcalDateTime(u) else null
                RepeatEnd.Until(utc?.let { TimeZones.dateOf(it, zone) } ?: CivilDate(m.groupValues[1].toInt(), m.groupValues[2].toInt(), m.groupValues[3].toInt()))
            } ?: RepeatEnd.Never
            return RepeatRule(freq, interval, byDay, end)
        }

        /** The other lines of a recurrence (EXDATE, RDATE) kept with a new rule; empty: no repeat. */
        fun withRule(recurrence: List<String>?, rule: List<String>?): List<String> {
            val rest = recurrence.orEmpty().filterNot { it.startsWith("RRULE:", ignoreCase = true) }
            return if (rule == null) emptyList() else rule + rest
        }
    }
}
