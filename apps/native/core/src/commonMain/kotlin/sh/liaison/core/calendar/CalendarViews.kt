// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

// What the calendar screens draw, from the `list_events` rows of a window: the occurrences
// (the web's rrule-expand.ts: plain events, expanded series, exceptions replacing their
// occurrence), the phone agenda (one header per day that holds something), the tablet
// month grid and week / day time grid, and Home's "Today". Times are laid out in the zone
// the screen passes (the device's), by WALL CLOCK, so a 09:00 meeting sits at 09:00 on
// the days the clocks change too; all-day events stay on their calendar dates.

/** One occurrence to draw. [seriesOccurrence]: expanded from a series (it opens at its original start). */
data class Occurrence(
    val eventId: String,
    val calendarId: String,
    val title: String?,
    val start: CalendarPoint,
    val end: CalendarPoint,
    val allDay: Boolean,
    /** The series' rule is outside what the editor shows: only its own occurrence is drawn. */
    val recurrenceComplex: Boolean = false,
    val colorId: String? = null,
    val declined: Boolean = false,
    val seriesOccurrence: Boolean = false,
    /** Google's id of the event: the same on every calendar the meeting is on (an invitation). */
    val googleEventId: String? = null,
) {
    val startMs: Long get() = start.epochMs ?: 0
    val endMs: Long get() = end.epochMs ?: startMs

    /** The id a link or the event screen takes (`<series>~<start>` for one occurrence of a series). */
    val linkId: String get() = EventLink.idOf(eventId, if (seriesOccurrence) start else null)

    /**
     * A stable key for a list: two occurrences of a series differ by start, and one meeting seen
     * through two calendars (an invitation on the person's own and a team calendar) by calendar,
     * since an event's id is unique only within its calendar (Google's id is shared).
     */
    val key: String get() = "$calendarId/$eventId@${start.date ?: start.dateTime}"

    /**
     * The meeting, whichever calendar it is seen through: Google's id when it has one (each
     * calendar's copy of an invitation is its own row, under the same Google id), else [key].
     */
    val meetingKey: String get() = "${googleEventId ?: eventId}@${start.date ?: start.dateTime}"

    /** The first and last calendar days it covers in [zone] (all-day `end.date` is exclusive). */
    fun days(zone: String?): Pair<CivilDate, CivilDate> {
        if (allDay || start.isDate) {
            val first = CivilDate.parse(start.date) ?: TimeZones.dateOf(startMs, zone)
            val endEx = CivilDate.parse(end.date) ?: first.plusDays(1)
            val last = endEx.plusDays(-1)
            return first to if (last < first) first else last
        }
        val first = TimeZones.dateOf(startMs, zone)
        val endWall = TimeZones.wallClock(endMs, zone)
        var last = endWall.date
        // A timed event ending exactly at midnight does not bleed into the next day.
        if (endMs > startMs && endWall.hour == 0 && endWall.minute == 0) last = last.plusDays(-1)
        return first to if (last < first) first else last
    }

    /** All-day, or timed and lasting a day or more: drawn in the all-day lane. */
    fun spansDays(zone: String?): Boolean {
        if (allDay) return true
        val (first, last) = days(zone)
        return first != last && endMs - startMs >= DAY_MS
    }
}

/** A day of the phone agenda: the day and its occurrences in start order (all-day first). */
data class AgendaDay(val date: CivilDate, val occurrences: List<Occurrence>)

/** A timed occurrence placed in one day column of the time grid. */
data class PositionedBlock(
    val occurrence: Occurrence,
    /** Wall-clock minutes from the day's midnight, clamped to 0..1440. */
    val startMinute: Int,
    val endMinute: Int,
    val column: Int,
    val columns: Int,
)

/** One spanning occurrence in a week row of the month grid or the all-day lane. */
data class WeekSegment(
    val occurrence: Occurrence,
    val startCol: Int,
    val endCol: Int,
    val continuesLeft: Boolean,
    val continuesRight: Boolean,
    val lane: Int,
)

/** A row of Home's Today: an event of today still to come or under way. */
data class TodayItem(val occurrence: Occurrence, val allDay: Boolean, val startMs: Long)

object CalendarViews {
    /**
     * The occurrences to draw in [windowStartMs, windowEndMs): plain events overlapping it,
     * each series expanded, an exception replacing the occurrence at its original start (a
     * cancelled one removes it, a moved one shows at its own time only). An exception whose
     * series is not in the rows still shows when it falls in the window.
     */
    fun expand(events: List<CalendarEvent>, windowStartMs: Long, windowEndMs: Long): List<Occurrence> {
        val masters = events.filter { it.isRecurringMaster }
        val exceptions = events.filter { it.recurringEventId != null }.groupBy { it.recurringEventId!! }
        val out = ArrayList<Occurrence>()
        for (e in events) {
            if (e.recurringEventId != null || !e.recurrence.isNullOrEmpty() || e.isCancelled) continue
            if (overlaps(e, windowStartMs, windowEndMs)) own(e, false)?.let(out::add)
        }
        for (master in masters) {
            val mine = seriesKeys(master).flatMap { exceptions[it].orEmpty() }
            out.addAll(expandMaster(master, mine, windowStartMs, windowEndMs))
        }
        val listed = masters.flatMap(::seriesKeys).toSet()
        for ((series, rows) in exceptions) {
            if (series in listed) continue
            for (ex in rows) if (!ex.isCancelled && overlaps(ex, windowStartMs, windowEndMs)) own(ex, false)?.let(out::add)
        }
        return out.sortedWith(compareBy({ it.startMs }, { it.title ?: "" }))
    }

    private fun overlaps(e: CalendarEvent, from: Long, to: Long): Boolean {
        val s = e.start?.epochMs ?: return false
        val en = e.end?.epochMs ?: return false
        return s < to && en > from
    }

    private fun own(e: CalendarEvent, complex: Boolean): Occurrence? {
        val start = e.start ?: return null
        val end = e.end ?: return null
        return Occurrence(
            e.eventId, e.calendarId, e.title, start, end, e.allDay || start.isDate, complex, e.colorId, e.declined,
            googleEventId = e.googleEventId,
        )
    }

    /** The ids a series' exceptions name: Google's id, or (not on Google yet) its uuid without dashes. */
    fun seriesKeys(master: CalendarEvent): List<String> {
        master.googleEventId?.let { return listOf(it) }
        val local = master.eventId.replace("-", "").lowercase()
        return if (local == master.eventId) listOf(local) else listOf(master.eventId, local)
    }

    private fun expandMaster(master: CalendarEvent, exceptions: List<CalendarEvent>, from: Long, to: Long): List<Occurrence> {
        val out = ArrayList<Occurrence>()
        val replaced = HashSet<Long>()
        for (ex in exceptions) {
            ex.originalStartTime?.epochMs?.let(replaced::add)
            if (!ex.isCancelled && overlaps(ex, from, to)) own(ex, false)?.let(out::add)
        }
        val expansion = Recurrence.expand(master.start, master.end, master.recurrence, from, to)
        if (expansion.complex) {
            if (overlaps(master, from, to)) own(master, true)?.let(out::add)
            return out
        }
        val allDay = master.allDay || master.start?.isDate == true
        for (occ in expansion.occurrences) {
            if (occ.startMs in replaced) continue
            out.add(
                Occurrence(
                    eventId = master.eventId,
                    calendarId = master.calendarId,
                    title = master.title,
                    start = if (allDay) CalendarPoint(date = utcDate(occ.startMs)) else (master.start ?: CalendarPoint()).copy(dateTime = TimeZones.isoUtc(occ.startMs), date = null),
                    end = if (allDay) CalendarPoint(date = utcDate(occ.endMs)) else (master.end ?: CalendarPoint()).copy(dateTime = TimeZones.isoUtc(occ.endMs), date = null),
                    allDay = allDay,
                    colorId = master.colorId,
                    declined = master.declined,
                    seriesOccurrence = true,
                    googleEventId = master.googleEventId,
                ),
            )
        }
        return out
    }

    private fun utcDate(ms: Long): String = CivilDate.ofEpochDay(floorDiv(ms, DAY_MS)).iso

    /** The instants a month view fetches in [zone]: its first day's midnight to the next month's. */
    fun monthWindow(month: CivilDate, zone: String?): Pair<Long, Long> {
        val first = month.firstOfMonth
        return TimeZones.startOfDay(first, zone) to TimeZones.startOfDay(first.plusMonths(1), zone)
    }

    /**
     * The phone agenda: the days that hold something, each with its occurrences in start
     * order (all-day first). A multi-day occurrence is listed on its first day only, as on
     * the web. An empty day is never a row.
     */
    fun agenda(occurrences: List<Occurrence>, zone: String?): List<AgendaDay> =
        occurrences.groupBy { it.days(zone).first }
            .entries.sortedBy { it.key.epochDay }
            .map { (date, list) -> AgendaDay(date, list.sortedWith(compareBy({ !it.allDay }, { it.startMs }, { it.title ?: "" }))) }

    /** The occurrences on [date] (multi-day ones on each of their days), all-day first, then by start. */
    fun onDay(occurrences: List<Occurrence>, date: CivilDate, zone: String?): List<Occurrence> =
        occurrences.filter { val (f, l) = it.days(zone); date in f..l }
            .sortedWith(compareBy({ !it.spansDays(zone) }, { it.startMs }, { it.title ?: "" }))

    /** The weeks of the month grid of [month] (6 or fewer rows of 7 days, starting on [weekStart], 0 = Sunday). */
    fun monthGrid(month: CivilDate, weekStart: Int = 1): List<List<CivilDate>> {
        val first = month.firstOfMonth
        val lead = ((first.weekday - weekStart) % 7 + 7) % 7
        var day = first.plusDays(-lead.toLong())
        val last = first.plusMonths(1).plusDays(-1)
        val weeks = ArrayList<List<CivilDate>>()
        while (day <= last) {
            weeks.add((0 until 7).map { day.plusDays(it.toLong()) })
            day = day.plusDays(7)
        }
        return weeks
    }

    /** The 7 days of the week holding [date]. */
    fun weekOf(date: CivilDate, weekStart: Int = 1): List<CivilDate> {
        val lead = ((date.weekday - weekStart) % 7 + 7) % 7
        val first = date.plusDays(-lead.toLong())
        return (0 until 7).map { first.plusDays(it.toLong()) }
    }

    /** The spanning occurrences of one week row packed into lanes (longer first, then earlier, then title). */
    fun weekSegments(days: List<CivilDate>, occurrences: List<Occurrence>, zone: String?): List<WeekSegment> {
        val weekFirst = days.first()
        val weekLast = days.last()
        data class Seg(val o: Occurrence, val s: Int, val e: Int, val l: Boolean, val r: Boolean)
        val segs = occurrences.filter { it.spansDays(zone) }.mapNotNull { o ->
            val (f, l) = o.days(zone)
            if (l < weekFirst || f > weekLast) return@mapNotNull null
            Seg(o, maxOf(0, (f.epochDay - weekFirst.epochDay).toInt()), minOf(days.size - 1, (l.epochDay - weekFirst.epochDay).toInt()), (f < weekFirst), (l > weekLast))
        }.sortedWith(compareBy({ -(it.e - it.s) }, { it.s }, { it.o.title ?: "" }))
        val lanes = ArrayList<MutableList<IntRange>>()
        return segs.map { seg ->
            var lane = lanes.indexOfFirst { taken -> taken.all { seg.e < it.first || seg.s > it.last } }
            if (lane < 0) {
                lanes.add(mutableListOf())
                lane = lanes.size - 1
            }
            lanes[lane].add(seg.s..seg.e)
            WeekSegment(seg.o, seg.s, seg.e, seg.l, seg.r, lane)
        }
    }

    /**
     * The timed occurrences of one day column, by wall clock in [zone] (so DST days place
     * 10:00 at 10:00), overlapping ones side by side (interval partitioning per cluster).
     */
    fun dayColumns(day: CivilDate, occurrences: List<Occurrence>, zone: String?, minMinutes: Int = 20): List<PositionedBlock> {
        data class B(val o: Occurrence, val s: Int, val e: Int)
        val blocks = occurrences.filter { !it.spansDays(zone) }.mapNotNull { o ->
            val (f, l) = o.days(zone)
            if (day < f || day > l) return@mapNotNull null
            val sw = TimeZones.wallClock(o.startMs, zone)
            val ew = TimeZones.wallClock(o.endMs, zone)
            val s = if (sw.date == day) sw.minuteOfDay else 0
            val e = if (ew.date == day) ew.minuteOfDay else 1440
            B(o, s, minOf(1440, maxOf(s + minMinutes, e)))
        }.sortedWith(compareBy({ it.s }, { -it.e }))
        val out = ArrayList<PositionedBlock>()
        var cluster = ArrayList<Pair<B, Int>>()
        var clusterEnd = -1
        val colEnds = ArrayList<Int>()
        fun flush() {
            if (cluster.isEmpty()) return
            val cols = cluster.maxOf { it.second } + 1
            cluster.forEach { (b, c) -> out.add(PositionedBlock(b.o, b.s, b.e, c, cols)) }
            cluster = ArrayList()
        }
        for (b in blocks) {
            if (b.s >= clusterEnd) {
                flush()
                colEnds.clear()
                clusterEnd = -1
            }
            var col = colEnds.indexOfFirst { it <= b.s }
            if (col < 0) {
                colEnds.add(b.e)
                col = colEnds.size - 1
            } else {
                colEnds[col] = b.e
            }
            cluster.add(b to col)
            clusterEnd = maxOf(clusterEnd, b.e)
        }
        flush()
        return out
    }

    /**
     * The occurrences of today in [zone] still to come or under way at [nowMs]: all-day first, then by start; at most [max].
     * One meeting seen through two of the person's calendars (their own invitation and a teammate's shared calendar)
     * arrives twice: a series under the same event id, a one-off as two rows under the same Google id. It is listed once.
     */
    fun today(occurrences: List<Occurrence>, nowMs: Long, zone: String?, max: Int = 5): List<TodayItem> {
        val today = TimeZones.dateOf(nowMs, zone)
        return occurrences.distinctBy { it.meetingKey }.filter { o ->
            val (f, l) = o.days(zone)
            today in f..l && (if (o.allDay) true else o.endMs > nowMs)
        }.sortedWith(compareBy({ !it.allDay }, { it.startMs }))
            .take(max)
            .map { TodayItem(it, it.allDay, it.startMs) }
    }

    /** The window Home reads for Today: midnight to midnight in [zone]. */
    fun todayWindow(nowMs: Long, zone: String?): Pair<Long, Long> {
        val d = TimeZones.dateOf(nowMs, zone)
        return TimeZones.startOfDay(d, zone) to TimeZones.startOfDay(d.plusDays(1), zone)
    }
}

/**
 * The event link's id (`/calendar/event/<id>`): the event id, or `<series id>~<key>` for
 * one occurrence of a series (`20261116T080000Z` an instant, `20261116` a date), as the
 * web's event tabs (apps/web/src/modules/calendar/event-tabs.ts).
 */
object EventLink {
    fun idOf(eventId: String, occurrence: CalendarPoint?): String {
        val key = occurrence?.let(::keyOf) ?: return eventId
        return "$eventId~$key"
    }

    private fun keyOf(point: CalendarPoint): String? {
        point.date?.takeIf { point.dateTime == null }?.let { return it.replace("-", "") }
        val ms = point.epochMs ?: return null
        val w = WallTime.ofUtcMillis(ms)
        return "${pad4(w.year)}${pad2(w.month)}${pad2(w.day)}T${pad2(w.hour)}${pad2(w.minute)}${pad2(w.second)}Z"
    }

    /** The event id and, for one occurrence of a series, its original start. */
    fun parse(id: String): Pair<String, CalendarPoint?> {
        val at = id.indexOf('~')
        if (at < 0) return id to null
        val eventId = id.substring(0, at)
        val key = id.substring(at + 1)
        Regex("^(\\d{4})(\\d{2})(\\d{2})$").find(key)?.let { m ->
            val (y, mo, d) = m.destructured
            return eventId to CalendarPoint(date = "$y-$mo-$d")
        }
        val m = Regex("^(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(\\d{2})Z$").find(key) ?: return eventId to null
        val (y, mo, d, h, mi, s) = m.destructured
        return eventId to CalendarPoint(dateTime = "$y-$mo-${d}T$h:$mi:$s.000Z")
    }
}
