// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.projects

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

// The time and budgets screens (capacity, dated hours, planned vs done) read the projects
// app's tool answers. Their wording (`message`, `coverageLine`, `covers`, ...) is the
// server's: the screens show it as given.

/** One task in someone's planned time (`capacity_get`). */
@Serializable
data class CapacityTask(val id: String, val key: String? = null, val title: String, val minutes: Long = 0)

/** One person's planned time against their available time for the week. */
@Serializable
data class CapacityPerson(
    val userId: String,
    val name: String,
    val availableMinutes: Long = 0,
    val plannedMinutes: Long = 0,
    val note: String? = null,
    val tasks: List<CapacityTask> = emptyList(),
)

/** Someone who could take a task (asked with `taskId`): their free planned time that week. */
@Serializable
data class CapacityCandidate(val userId: String, val name: String, val freeMinutes: Long = 0, val onProject: Boolean = false)

/** `capacity_get`: the week's capacity, people in name order (nothing ranks them). */
@Serializable
data class Capacity(
    val week: String,
    val from: String = "",
    val to: String = "",
    val availableMinutes: Long = 0,
    val plannedMinutes: Long = 0,
    val people: List<CapacityPerson> = emptyList(),
    /** Tasks assigned to people who have left. */
    val left: List<CapacityTask> = emptyList(),
    val overLine: String? = null,
    val covers: String = "",
    /** Only when nobody has planned work that week. */
    val nothingPlanned: String? = null,
    val candidates: List<CapacityCandidate>? = null,
    val taskId: String? = null,
) {
    /** Nobody has planned work that week: the empty state, never "nobody has room". */
    val isEmpty: Boolean get() = nothingPlanned != null || (people.all { it.plannedMinutes == 0L } && left.isEmpty())
}

/** `capacity_move`: the task, who had it, who has it now, who was told. */
@Serializable
data class CapacityMove(
    val moved: Boolean = false,
    val task: CapacityTask,
    val from: CapacityMovePerson? = null,
    val to: CapacityMovePerson? = null,
    val told: List<String> = emptyList(),
    val message: String = "",
) {
    /** The undo of this move: back to whoever had it (null: unassigned again). */
    val undoTo: String? get() = from?.userId
}

@Serializable
data class CapacityMovePerson(val userId: String, val name: String)

/** One line of a dated sheet. */
@Serializable
data class TimesheetLine(
    val entryId: String,
    val date: String,
    val person: String,
    val taskId: String,
    val taskKey: String? = null,
    val task: String,
    val minutes: Long = 0,
    val hours: String = "",
)

@Serializable
data class TimesheetPeriod(val from: String = "", val to: String = "", val label: String = "")

/** `timesheet_get`: one project's dated hours for one month, read only. */
@Serializable
data class Timesheet(
    val projectId: String,
    val projectName: String = "",
    val month: String,
    val period: TimesheetPeriod = TimesheetPeriod(),
    val lines: List<TimesheetLine> = emptyList(),
    val totalMinutes: Long = 0,
    val total: String = "",
    val partial: Boolean = false,
    val coverageLine: String = "",
    val note: String = "",
    val message: String = "",
)

/** What `timesheet_export` answered. */
sealed interface TimesheetExport {
    /** The month is partial: ask "Export it with its coverage line?" first; nothing was made. */
    data class NeedsConfirm(val coverageLine: String) : TimesheetExport

    /** The file was made for the caller only: download it through the files route. */
    data class File(val fileId: String, val filename: String, val format: String) : TimesheetExport
}

@Serializable
internal data class TimesheetExportAnswer(
    val needsConfirm: Boolean = false,
    val coverageLine: String = "",
    val fileId: String? = null,
    val filename: String? = null,
    val format: String? = null,
)

/** One row of a planned vs done card (the server words every figure). */
@Serializable
data class ReconcileRow(
    val id: String,
    val name: String,
    val tag: String? = null,
    val why: String? = null,
    val planned: String? = null,
    val real: String? = null,
    val bill: String? = null,
    val amount: ReconcileMoney? = null,
)

@Serializable
data class ReconcileMoney(val minor: Long, val currency: String)

@Serializable
data class ReconcileGroup(val label: String, val rows: List<ReconcileRow> = emptyList())

@Serializable
data class ReconcileNotice(val title: String = "", val text: String = "")

@Serializable
data class ReconcileNote(val text: String)

/** How the card reads overall (the card template's status pill). */
enum class ReconcileFit(val wire: String) {
    FITS("fits"),
    OVER("over"),
    ESTIMATED("estimated"),
    FIXED("fixed"),
    NOTHING("nothing"),
    BILLED("billed"),
    ;

    companion object {
        fun of(wire: String?): ReconcileFit = entries.firstOrNull { it.wire == wire } ?: NOTHING
    }
}

/** `reconcile_get`: a stored planned vs done card, as the server words it. */
@Serializable
data class ReconcileCard(
    val reconciliationId: String? = null,
    val title: String = "",
    val end: String? = null,
    val fit: String? = null,
    val sub: String? = null,
    val cover: String? = null,
    val notice: ReconcileNotice? = null,
    val fixedPrice: Boolean? = null,
    val groups: List<ReconcileGroup> = emptyList(),
    val notes: List<ReconcileNote> = emptyList(),
    val foot: String? = null,
) {
    val fitKind: ReconcileFit get() = ReconcileFit.of(fit)
}

/** A civil date (no time, no zone), for week and month arithmetic. */
data class CivilDay(val year: Int, val month: Int, val day: Int) : Comparable<CivilDay> {
    /** Days since 1970-01-01 (Howard Hinnant's days_from_civil). */
    val epochDay: Long
        get() {
            val y = if (month <= 2) year - 1 else year
            val era = (if (y >= 0) y else y - 399) / 400
            val yoe = y - era * 400
            val mp = (month + 9) % 12
            val doy = (153 * mp + 2) / 5 + day - 1
            val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
            return era * 146097L + doe - 719468L
        }

    /** 1 Monday .. 7 Sunday. */
    val isoWeekday: Int get() = (((epochDay % 7) + 7 + 3) % 7 + 1).toInt()

    fun plusDays(n: Long): CivilDay = ofEpochDay(epochDay + n)

    override fun compareTo(other: CivilDay): Int = epochDay.compareTo(other.epochDay)

    override fun toString(): String = "${year.toString().padStart(4, '0')}-${month.toString().padStart(2, '0')}-${day.toString().padStart(2, '0')}"

    companion object {
        fun ofEpochDay(days: Long): CivilDay {
            val z = days + 719468
            val era = (if (z >= 0) z else z - 146096) / 146097
            val doe = z - era * 146097
            val yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
            val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
            val mp = (5 * doy + 2) / 153
            val d = (doy - (153 * mp + 2) / 5 + 1).toInt()
            val m = (if (mp < 10) mp + 3 else mp - 9).toInt()
            val y = (yoe + era * 400 + if (m <= 2) 1 else 0).toInt()
            return CivilDay(y, m, d)
        }

        /** `YYYY-MM-DD`, or null. */
        fun parse(s: String): CivilDay? {
            val m = Regex("""^(\d{4})-(\d{2})-(\d{2})""").find(s) ?: return null
            val (y, mo, d) = m.destructured
            return CivilDay(y.toInt(), mo.toInt(), d.toInt()).takeIf { it.month in 1..12 && it.day in 1..31 }
        }
    }
}

/** ISO weeks (`2026-W48`) and months (`2026-11`) the time screens page through. */
object ProjectCalendar {
    /** The ISO week label of [day] (`YYYY-Www`). */
    fun isoWeek(day: CivilDay): String {
        val thursday = day.plusDays((4 - day.isoWeekday).toLong())
        val jan1 = CivilDay(thursday.year, 1, 1)
        val week = ((thursday.epochDay - jan1.epochDay) / 7 + 1).toInt()
        return "${thursday.year}-W${week.toString().padStart(2, '0')}"
    }

    /** The ISO week after [day]'s ("Next week"). */
    fun nextIsoWeek(day: CivilDay): String = isoWeek(day.plusDays(7))

    /** `YYYY-MM` of [day]. */
    fun month(day: CivilDay): String = "${day.year.toString().padStart(4, '0')}-${day.month.toString().padStart(2, '0')}"

    /** The month [delta] months from [month] (`YYYY-MM`). */
    fun shiftMonth(month: String, delta: Int): String {
        val (y, m) = month.split('-').let { it[0].toInt() to it[1].toInt() }
        val index = y * 12 + (m - 1) + delta
        return "${(index / 12).toString().padStart(4, '0')}-${(index % 12 + 1).toString().padStart(2, '0')}"
    }
}

internal fun <T> decodeTool(serializer: kotlinx.serialization.KSerializer<T>, data: JsonElement): T = ProjectsJson.decodeFromJsonElement(serializer, data)
