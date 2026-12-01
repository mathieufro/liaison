// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.appsettings

import kotlin.math.roundToLong
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull

// The value forms of the declarative fields, and the reading of tool answers, exactly as the
// web page does them (fields.tsx, page-model.ts, settings-api.ts, ListBlock.tsx): one place,
// shared by both apps.

/** A duration field's unit: the value is stored in seconds. */
enum class DurationUnit(val seconds: Long, val wire: String) {
    MINUTES(60, "minutes"),
    HOURS(3600, "hours"),
    DAYS(86400, "days"),
}

object DurationValue {
    /** The unit a stored count of seconds reads in (web `unitOf`): the largest that divides it. */
    fun unitOf(value: JsonElement?): DurationUnit {
        val s = (value as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull ?: return DurationUnit.MINUTES
        return when {
            s <= 0 -> DurationUnit.MINUTES
            s % 86400 == 0L -> DurationUnit.DAYS
            s % 3600 == 0L -> DurationUnit.HOURS
            else -> DurationUnit.MINUTES
        }
    }

    /** The count shown in [unit] (`"2"`, `"1.5"`), empty when there is no value. */
    fun count(value: JsonElement?, unit: DurationUnit): String {
        val s = (value as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull ?: return ""
        val n = s / unit.seconds
        return if (n == kotlin.math.floor(n)) n.toLong().toString() else n.toString()
    }

    /** The value to save for a typed [count] in [unit]: seconds, null when cleared, the text when not a number. */
    fun toValue(count: String, unit: DurationUnit): JsonElement {
        val t = count.trim()
        if (t.isEmpty()) return JsonNull
        val n = t.replace(',', '.').toDoubleOrNull() ?: return JsonPrimitive(t)
        return JsonPrimitive((n * unit.seconds).roundToLong())
    }
}

/** The week days of a `schedule` field, in the web's order (`WEEK_DAYS`). */
enum class WeekDay(val wire: String) { MON("mon"), TUE("tue"), WED("wed"), THU("thu"), FRI("fri"), SAT("sat"), SUN("sun") }

/** One opening window, `HH:mm` to `HH:mm`. */
data class TimeWindow(val opens: String, val closes: String)

/** A weekly schedule: per day its windows (empty = closed). The web edits the first window. */
data class WeeklySchedule(val days: Map<WeekDay, List<TimeWindow>>) {
    fun windows(day: WeekDay): List<TimeWindow> = days[day].orEmpty()

    fun isOpen(day: WeekDay): Boolean = windows(day).isNotEmpty()

    /** Opens or closes [day] (opened with 09:00 to 18:00, as the web does). */
    fun withOpen(day: WeekDay, open: Boolean): WeeklySchedule =
        copy(days = days + (day to if (open) listOf(windows(day).firstOrNull() ?: DEFAULT_WINDOW) else emptyList()))

    /** Sets the first window of [day], keeping any further ones. */
    fun withWindow(day: WeekDay, window: TimeWindow): WeeklySchedule =
        copy(days = days + (day to listOf(window) + windows(day).drop(1)))

    fun toJson(): JsonElement = JsonObject(
        WeekDay.entries.associate { d ->
            d.wire to JsonArray(windows(d).map { JsonArray(listOf(JsonPrimitive(it.opens), JsonPrimitive(it.closes))) })
        },
    )

    companion object {
        val DEFAULT_WINDOW = TimeWindow("09:00", "18:00")
        private val TIME = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")

        fun isTime(s: String): Boolean = TIME.matches(s)

        /** Web `weeklyOf`: anything that is not a `[from, to]` pair of strings is dropped. */
        fun of(value: JsonElement?): WeeklySchedule {
            val o = value as? JsonObject
            return WeeklySchedule(
                WeekDay.entries.associateWith { d ->
                    (o?.get(d.wire) as? JsonArray).orEmpty().mapNotNull { w ->
                        val pair = w as? JsonArray ?: return@mapNotNull null
                        val a = (pair.getOrNull(0) as? JsonPrimitive)?.takeIf { it.isString }?.content
                        val b = (pair.getOrNull(1) as? JsonPrimitive)?.takeIf { it.isString }?.content
                        if (a == null || b == null) null else TimeWindow(a, b)
                    }
                },
            )
        }
    }
}

/** A named date of a `dates` field (a holiday): ISO `yyyy-MM-dd` and its name. */
data class NamedDate(val date: String, val label: String)

object DatesValue {
    private val ISO_DATE = Regex("^\\d{4}-\\d{2}-\\d{2}$")

    fun of(value: JsonElement?): List<NamedDate> =
        (value as? JsonArray).orEmpty().mapNotNull { e ->
            val o = e as? JsonObject ?: return@mapNotNull null
            val date = (o["date"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return@mapNotNull null
            NamedDate(date, (o["label"] as? JsonPrimitive)?.contentOrNull.orEmpty())
        }

    /** [list] with [date] named [label] added, sorted by date; null when either is missing or the date is not ISO. */
    fun adding(list: List<NamedDate>, date: String, label: String): List<NamedDate>? {
        if (!ISO_DATE.matches(date) || label.isBlank()) return null
        return (list + NamedDate(date, label.trim())).sortedBy { it.date }
    }

    fun toJson(list: List<NamedDate>): JsonElement =
        JsonArray(list.map { JsonObject(mapOf("date" to JsonPrimitive(it.date), "label" to JsonPrimitive(it.label))) })
}

/** A choice an options tool answered. */
data class ToolOption(val value: JsonPrimitive, val label: String) {
    val valueText: String get() = value.contentOrNull ?: value.toString()
}

/** What the person sees and types, checked as the server will before a save goes. */
enum class FieldProblem { REQUIRED, NOT_A_NUMBER, TOO_SMALL, TOO_LARGE, PATTERN, BAD_TIME }

object SettingsValues {
    /** Options out of an options tool's answer (web `optionsOf`): `[{value|id, label|name}]`, `[string]`, `{ options }`. */
    fun optionsOf(data: JsonElement?): List<ToolOption> {
        val list = when (data) {
            is JsonArray -> data
            is JsonObject -> data["options"] as? JsonArray
            else -> null
        }.orEmpty()
        return list.mapNotNull { o ->
            when (o) {
                is JsonPrimitive -> if (o is JsonNull) null else ToolOption(o, o.contentOrNull ?: o.toString())
                is JsonObject -> {
                    val value = (o["value"] ?: o["id"]) as? JsonPrimitive ?: return@mapNotNull null
                    if (value is JsonNull || value.booleanOrNull != null && !value.isString) return@mapNotNull null
                    val label = ((o["label"] ?: o["name"]) as? JsonPrimitive)?.contentOrNull ?: value.contentOrNull ?: value.toString()
                    ToolOption(value, label)
                }
                else -> null
            }
        }
    }

    /** Rows out of a list tool's answer (web `rowsOf`): an array, or `{ rows | items | nodes | data }`. */
    fun rowsOf(data: JsonElement?): List<JsonObject> {
        val list = when (data) {
            is JsonArray -> data
            is JsonObject -> listOf("rows", "items", "nodes", "data").firstNotNullOfOrNull { data[it] as? JsonArray }
            else -> null
        }.orEmpty()
        return list.filterIsInstance<JsonObject>()
    }

    /** The row's id (`id`), the key its actions send. */
    fun rowId(row: JsonObject): String? = (row["id"] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotEmpty() }

    /**
     * What a typed field value would be refused for ([FieldProblem]), or null. Checks only
     * what the manifest declares; the server checks again and its answer is shown as is.
     */
    fun problem(field: SettingsField, value: JsonElement?): FieldProblem? {
        val v = field.validation
        val empty = value == null || value is JsonNull || (value as? JsonPrimitive)?.contentOrNull?.isBlank() == true ||
            (value as? JsonArray)?.isEmpty() == true
        if (empty) return if (v?.required == true) FieldProblem.REQUIRED else null
        when (field.type) {
            SettingsFieldType.NUMBER, SettingsFieldType.DURATION -> {
                val n = (value as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull ?: return FieldProblem.NOT_A_NUMBER
                if (v?.min != null && n < v.min) return FieldProblem.TOO_SMALL
                if (v?.max != null && n > v.max) return FieldProblem.TOO_LARGE
            }
            SettingsFieldType.SCHEDULE -> {
                val s = WeeklySchedule.of(value)
                if (s.days.values.flatten().any { !WeeklySchedule.isTime(it.opens) || !WeeklySchedule.isTime(it.closes) }) {
                    return FieldProblem.BAD_TIME
                }
            }
            else -> {
                val text = (value as? JsonPrimitive)?.contentOrNull
                val pattern = v?.pattern
                if (text != null && pattern != null && runCatching { !Regex(pattern).matches(text) }.getOrDefault(false)) {
                    return FieldProblem.PATTERN
                }
            }
        }
        return null
    }

    /** Whether two values are the same (web `same`: JSON equality, absent = null). */
    fun same(a: JsonElement?, b: JsonElement?): Boolean = (a ?: JsonNull) == (b ?: JsonNull)

    /** A field's text form for a text-like control (`text`, `textarea`, `url`, `email`, `date`). */
    fun text(value: JsonElement?): String = (value as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull.orEmpty()

    /** A toggle's state: true only for a stored `true`. */
    fun toggle(value: JsonElement?): Boolean = (value as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == true

    /** A number field's text, empty without a number. */
    fun number(value: JsonElement?): String {
        val d = (value as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull ?: return ""
        return if (d == kotlin.math.floor(d)) d.toLong().toString() else d.toString()
    }

    /** The value to save for a number typed as [text]: null when cleared, the text when not a number. */
    fun numberValue(text: String): JsonElement {
        val t = text.trim()
        if (t.isEmpty()) return JsonNull
        val d = t.replace(',', '.').toDoubleOrNull() ?: return JsonPrimitive(t)
        return if (d == kotlin.math.floor(d) && kotlin.math.abs(d) < 1e15) JsonPrimitive(d.toLong()) else JsonPrimitive(d)
    }

    /** The values of a multiselect, as text. */
    fun multi(value: JsonElement?): List<String> =
        (value as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }

    /** The choices of [field]: its declared options, else what its options tool answered. */
    fun choices(field: SettingsField, toolAnswer: JsonElement?): List<ToolOption> =
        if (field.options.isNotEmpty()) {
            field.options.map { ToolOption(it.value, it.label.text) }
        } else {
            optionsOf(toolAnswer)
        }

    /** The value saved for a choice of [field]: the declared option's value (number or text). */
    fun choiceValue(choices: List<ToolOption>, valueText: String): JsonElement =
        choices.firstOrNull { it.valueText == valueText }?.value ?: JsonPrimitive(valueText)
}

/** How one list cell reads. */
sealed interface ListCell {
    data class Text(val text: String) : ListCell

    /** A relative time: the platform formats [epochMillis]; null = never. */
    data class Time(val epochMillis: Long?) : ListCell

    /** A badge with its option label; [error] the row's real error beside it. */
    data class Status(val label: String, val value: String, val error: String?) : ListCell

    /** A percentage the platform formats in the reader's locale (2000 basis points = 0.20). */
    data class Percent(val fraction: Double) : ListCell
}

object ListCells {
    /** The cell of [column] in [row] (web ListBlock `cellText`). */
    fun cell(column: ListColumn, row: JsonObject): ListCell {
        val raw = row[column.key]
        return when (column.format) {
            ListColumnFormat.DATETIME -> ListCell.Time(epochMillis(raw))
            ListColumnFormat.ENUM -> ListCell.Text(optionLabel(column, raw))
            ListColumnFormat.STATUS -> ListCell.Status(
                optionLabel(column, raw),
                plain(raw),
                column.errorKey?.let { (row[it] as? JsonPrimitive)?.contentOrNull?.takeIf(String::isNotEmpty) },
            )
            ListColumnFormat.BASIS_POINTS -> {
                val bp = (raw as? JsonPrimitive)?.takeIf { !it.isString }?.doubleOrNull
                if (bp == null) ListCell.Text(plain(raw)) else ListCell.Percent(bp / 10000.0)
            }
            ListColumnFormat.TEXT -> ListCell.Text(plain(raw))
        }
    }

    private fun optionLabel(column: ListColumn, raw: JsonElement?): String {
        val v = plain(raw)
        return column.options.firstOrNull { it.valueText == v }?.label?.text ?: v
    }

    /** Text of a cell value: an array joined with ", ", null as empty. */
    fun plain(raw: JsonElement?): String = when (raw) {
        null, JsonNull -> ""
        is JsonPrimitive -> raw.contentOrNull.orEmpty()
        is JsonArray -> raw.joinToString(", ") { plain(it) }
        is JsonObject -> raw.toString()
    }

    /** An ISO time (or epoch millis) as epoch millis; null when absent or unreadable. */
    @OptIn(kotlin.time.ExperimentalTime::class)
    fun epochMillis(raw: JsonElement?): Long? {
        val p = raw as? JsonPrimitive ?: return null
        if (p is JsonNull) return null
        if (!p.isString) return p.longOrNull
        return runCatching { kotlin.time.Instant.parse(p.content).toEpochMilliseconds() }.getOrNull()
    }
}
