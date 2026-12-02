// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull

/** A dashboard value format (`map.format`, a column's `format`). */
enum class ValueFormat(val wire: String) {
    NUMBER("number"),
    CURRENCY("currency"),
    PERCENT("percent"),
    DATE("date"),
    ;

    companion object {
        fun of(wire: String?): ValueFormat? = entries.firstOrNull { it.wire == wire }
    }
}

/**
 * How a dashboard value reads, decided once in the core (the web's `blocks/format.ts`
 * rules) and drawn by each platform with its own locale formatter, so both apps show the
 * same thing: a number never coerced from a source's own text, `percent` taking a fraction
 * (0.25 reads 25 %), a month bucket "Nov 2026", a quarter "Q4 2026" (T4 in French), a year
 * bucket as itself, a day as a short date.
 */
sealed interface ValueText {
    data object Empty : ValueText

    /** Shown as it came. */
    data class Text(val text: String) : ValueText

    /** At most 2 fraction digits, grouped. */
    data class Number(val value: Double) : ValueText

    /** A currency amount in [code] (an unknown code: the platform falls back to [Number]). */
    data class Money(val value: Double, val code: String) : ValueText

    /** A fraction as a percentage, at most 1 fraction digit. */
    data class Percent(val fraction: Double) : ValueText

    /** A calendar day (a bare day reads as written, never shifted by a zone). */
    data class Day(val date: CivilDate) : ValueText

    /** A day and a time: an instant, read in the org's zone by the platform. */
    data class Instant(val iso: String) : ValueText

    /** A month bucket ("2026-11"): the month's short name and its year. */
    data class Month(val year: Int, val month: Int) : ValueText

    /** A quarter bucket ("2026-Q4"). */
    data class Quarter(val year: Int, val quarter: Int) : ValueText
}

object DashboardFormat {
    private val MONTH = Regex("^(\\d{4})-(\\d{2})$")
    private val QUARTER = Regex("^(\\d{4})-Q([1-4])$")
    private val YEAR = Regex("^\\d{4}$")
    private val DAY_PREFIX = Regex("^(\\d{4}-\\d{2}-\\d{2})(?:$|[T ](\\d{2}):(\\d{2}))")

    /** "Q4 2026" in English; "T4 2026" in French, Spanish, Italian, Portuguese (trimestre). */
    fun quarterLabel(year: Int, quarter: Int, language: String): String {
        val lang = language.lowercase().split('-', '_').first()
        val letter = if (lang in setOf("fr", "es", "it", "pt")) "T" else "Q"
        return "$letter$quarter $year"
    }

    /** A month or quarter bucket, or null. */
    fun bucket(value: String): ValueText? {
        QUARTER.matchEntire(value)?.let { return ValueText.Quarter(it.groupValues[1].toInt(), it.groupValues[2].toInt()) }
        MONTH.matchEntire(value)?.let {
            val m = it.groupValues[2].toInt()
            return if (m in 1..12) ValueText.Month(it.groupValues[1].toInt(), m) else null
        }
        return null
    }

    /** A day ("2026-11-07"), a timestamp (with a time not midnight), or null. */
    fun date(value: String, dateOnly: Boolean): ValueText? {
        val m = DAY_PREFIX.find(value) ?: return null
        val day = CivilDate.parse(m.groupValues[1]) ?: return null
        val hasTime = m.groupValues[2].isNotEmpty()
        if (!hasTime || dateOnly) return ValueText.Day(day)
        val midnight = m.groupValues[2] == "00" && m.groupValues[3] == "00" && !value.contains('+') && !value.endsWith("Z")
        return if (midnight) ValueText.Day(day) else ValueText.Instant(value)
    }

    private fun asNumber(v: JsonElement?): Double? {
        val p = v as? JsonPrimitive ?: return null
        if (p is JsonNull) return null
        if (!p.isString) return p.doubleOrNull?.takeIf { it.isFinite() }
        val s = p.content.trim()
        if (s.isEmpty()) return null
        return s.toDoubleOrNull()?.takeIf { it.isFinite() && NUMERIC.matches(s) }
    }

    private val NUMERIC = Regex("^[-+]?(\\d+\\.?\\d*|\\.\\d+)([eE][-+]?\\d+)?$")

    /** A value under [format] (the web's `formatValue`). */
    fun value(v: JsonElement?, format: ValueFormat?, currency: String? = null): ValueText {
        if (v == null || v is JsonNull) return ValueText.Empty
        if (v is JsonPrimitive && v.isString && v.content.isEmpty()) return ValueText.Empty
        if (v is JsonArray || v is JsonObject) return ValueText.Text(v.toString())
        val p = v as JsonPrimitive
        if (format == ValueFormat.DATE) {
            if (p.isString) return bucket(p.content) ?: date(p.content, dateOnly = true) ?: ValueText.Text(p.content)
            return ValueText.Text(p.content)
        }
        if (format == null && p.isString) {
            date(p.content, dateOnly = false)?.let { return it }
            if (YEAR.matches(p.content)) return ValueText.Text(p.content)
        }
        val n = asNumber(p)
        if (n == null) {
            p.booleanOrNull?.let { return ValueText.Text(it.toString()) }
            return ValueText.Text(p.content)
        }
        return number(n, format, currency)
    }

    /** A number under [format]. */
    fun number(n: Double, format: ValueFormat?, currency: String? = null): ValueText = when {
        format == ValueFormat.CURRENCY && !currency.isNullOrBlank() -> ValueText.Money(n, currency)
        format == ValueFormat.PERCENT -> ValueText.Percent(n)
        else -> ValueText.Number(n)
    }

    /**
     * A chart axis label: a month or quarter bucket as its period, a day as a short date, a
     * year as itself, anything else as it came.
     */
    fun axisLabel(value: String): ValueText = bucket(value) ?: date(value, dateOnly = true) ?: ValueText.Text(value)
}
