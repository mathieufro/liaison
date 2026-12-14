// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import sh.liaison.core.api.Timestamps
import android.text.format.DateUtils
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import java.text.NumberFormat
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Currency
import java.util.Locale
import sh.liaison.core.dashboards.CellDisplay
import sh.liaison.core.dashboards.CivilDate
import sh.liaison.core.dashboards.CompareMode
import sh.liaison.core.dashboards.DashboardFormat
import sh.liaison.core.dashboards.DayWindow
import sh.liaison.core.dashboards.RangeChoice
import sh.liaison.core.dashboards.TimePreset
import sh.liaison.core.dashboards.ValueText
import sh.liaison.mobile.R

/** Test tags of the dashboards screens. */
object DashTags {
    const val WORK_ROW = "work.dashboards"
    const val INDEX = "dashboards.index"
    const val INDEX_FAILED = "dashboards.index.failed"
    const val INDEX_EMPTY = "dashboards.index.empty"
    const val INDEX_NO_MATCH = "dashboards.index.noMatch"
    const val FILTER = "dashboards.index.filter"
    const val NEW_TABLE = "dashboards.index.newTable"
    const val NEW_TABLE_NAME = "dashboards.newTable.name"
    const val NEW_TABLE_CREATE = "dashboards.newTable.create"
    const val ASK_AGENT = "dashboards.askAgent"
    const val DASHBOARD = "dashboards.dashboard"
    const val DASHBOARD_FAILED = "dashboards.dashboard.failed"
    const val DASHBOARD_GONE = "dashboards.dashboard.gone"
    const val DASHBOARD_EMPTY = "dashboards.dashboard.empty"
    const val RANGE_CHIP = "dashboards.range"
    const val RANGE_SHEET = "dashboards.range.sheet"
    const val RANGE_RESET = "dashboards.range.reset"
    const val FILTERS_RESET = "dashboards.filters.reset"
    const val FILTER_SHEET = "dashboards.filter.sheet"
    const val FILTER_SEARCH = "dashboards.filter.search"
    const val MORE = "dashboards.more"
    const val EDIT_ON_WEB = "dashboards.editOnWeb"
    const val SHARE = "dashboards.share"
    const val PDF = "dashboards.pdf"
    const val DUPLICATE = "dashboards.duplicate"
    const val HISTORY = "dashboards.history"
    const val SEND_REGULARLY = "dashboards.sendRegularly"
    const val REFRESH_ALL = "dashboards.refreshAll"
    const val DELETE = "dashboards.delete"
    const val NOTICE = "dashboards.notice"
    const val DRILL = "dashboards.drill"
    const val DRILL_NEXT = "dashboards.drill.next"
    const val DRILL_PREVIOUS = "dashboards.drill.previous"
    const val VERSIONS = "dashboards.versions"
    const val TABLE = "dashboards.table"
    const val TABLE_FAILED = "dashboards.table.failed"
    const val TABLE_GONE = "dashboards.table.gone"
    const val TABLE_EMPTY = "dashboards.table.empty"
    const val TABLE_SEARCH = "dashboards.table.search"
    const val TABLE_NEXT = "dashboards.table.next"
    const val TABLE_PREVIOUS = "dashboards.table.previous"
    const val TABLE_ADD = "dashboards.table.add"
    const val TABLE_VIEW_ONLY = "dashboards.table.viewOnly"
    const val TABLE_TAB_GRID = "dashboards.table.tab.grid"
    const val TABLE_TAB_SETTINGS = "dashboards.table.tab.settings"
    const val TABLE_TAB_HISTORY = "dashboards.table.tab.history"
    const val CELL_EDITOR = "dashboards.cell.editor"
    const val CELL_INPUT = "dashboards.cell.input"
    const val CELL_SAVE = "dashboards.cell.save"
    const val CELL_CLEAR = "dashboards.cell.clear"
    const val ROW_DELETE = "dashboards.row.delete"
    const val ROW_HISTORY = "dashboards.row.history"
    const val TABLE_NAME = "dashboards.table.settings.name"
    const val TABLE_APPROVAL = "dashboards.table.settings.approval"
    const val TABLE_SHARE = "dashboards.table.settings.share"
    const val TABLE_DELETE = "dashboards.table.settings.delete"

    fun dashboard(id: String) = "dashboards.row.$id"
    fun table(id: String) = "dashboards.tableRow.$id"
    fun block(id: String) = "dashboards.block.$id"

    /** The block grid, with the columns it draws (1 on a phone, 2 or 3 on a tablet). */
    fun grid(columns: Int) = "dashboards.grid.$columns"
    fun blockFailure(id: String) = "dashboards.block.$id.failure"
    fun blockMenu(id: String) = "dashboards.block.$id.menu"
    fun filter(id: String) = "dashboards.filter.$id"
    fun filterOption(value: String) = "dashboards.filter.option.$value"
    fun preset(wire: String) = "dashboards.range.preset.$wire"
    fun compare(wire: String) = "dashboards.range.compare.$wire"
    fun cell(rowId: String, key: String) = "dashboards.cell.$rowId.$key"
    fun row(rowId: String) = "dashboards.gridRow.$rowId"
    fun change(id: String) = "dashboards.change.$id"
    fun undo(id: String) = "dashboards.change.$id.undo"
    fun drillRow(i: Int) = "dashboards.drill.row.$i"
    fun version(v: Long) = "dashboards.version.$v"
}

/**
 * A [ValueText] in [locale]: the core decides what a value is, this draws it as Android does
 * (java.text for numbers and money, the medium date for days); [zone] reads an instant.
 */
fun valueString(v: ValueText, locale: Locale, zone: ZoneId = ZoneOffset.UTC): String = when (v) {
    ValueText.Empty -> ""
    is ValueText.Text -> v.text
    is ValueText.Number -> NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 2 }.format(v.value)
    is ValueText.Money -> runCatching {
        NumberFormat.getCurrencyInstance(locale).apply { currency = Currency.getInstance(v.code) }.format(v.value)
    }.getOrElse { NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 2 }.format(v.value) }
    is ValueText.Percent -> NumberFormat.getPercentInstance(locale).apply { maximumFractionDigits = 1 }.format(v.fraction)
    is ValueText.Day -> dayString(v.date, locale)
    is ValueText.Instant -> runCatching {
        val t = OffsetDateTime.parse(v.iso.replace(' ', 'T').let { if (Regex("[+-]\\d{2}$").containsMatchIn(it)) "$it:00" else it })
        t.atZoneSameInstant(zone).format(DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT).withLocale(locale))
    }.getOrElse { v.iso }
    is ValueText.Month -> LocalDate.of(v.year, v.month, 1).format(DateTimeFormatter.ofPattern("LLL yyyy", locale))
    is ValueText.Quarter -> DashboardFormat.quarterLabel(v.year, v.quarter, locale.language)
}

fun dayString(d: CivilDate, locale: Locale): String =
    LocalDate.of(d.y, d.m, d.d).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale))

/** A short axis label: a day without its year. */
fun axisString(label: String, locale: Locale): String = when (val v = DashboardFormat.axisLabel(label)) {
    is ValueText.Day -> LocalDate.of(v.date.y, v.date.m, v.date.d).format(sh.liaison.mobile.shared.dayMonthFormatter(locale))
    else -> valueString(v, locale)
}

/** "1 – 11 Nov 2026" in the locale's medium form. */
fun windowString(w: DayWindow, locale: Locale): String {
    val a = CivilDate.parse(w.from)
    val b = CivilDate.parse(w.to)
    if (a == null || b == null) return "${w.from}..${w.to}"
    return if (a == b) dayString(a, locale) else "${dayString(a, locale)} – ${dayString(b, locale)}"
}

@Composable
fun locale(): Locale = LocalConfiguration.current.locales[0] ?: Locale.ROOT

@Composable
fun presetLabel(p: TimePreset): String = stringResource(
    when (p) {
        TimePreset.LAST_7D -> R.string.kernel_dashboards_presetLast7d
        TimePreset.LAST_30D -> R.string.kernel_dashboards_presetLast30d
        TimePreset.LAST_90D -> R.string.kernel_dashboards_presetLast90d
        TimePreset.MTD -> R.string.kernel_dashboards_presetMtd
        TimePreset.LAST_MONTH -> R.string.kernel_dashboards_presetLastMonth
        TimePreset.QTD -> R.string.kernel_dashboards_presetQtd
        TimePreset.LAST_QUARTER -> R.string.kernel_dashboards_presetLastQuarter
        TimePreset.YTD -> R.string.kernel_dashboards_presetYtd
        TimePreset.LAST_YEAR -> R.string.kernel_dashboards_presetLastYear
        TimePreset.CUSTOM -> R.string.kernel_dashboards_presetCustom
    },
)

@Composable
fun compareLabel(c: CompareMode): String = stringResource(
    when (c) {
        CompareMode.PREVIOUS_PERIOD -> R.string.kernel_dashboards_comparePrevious
        CompareMode.LAST_YEAR -> R.string.kernel_dashboards_compareLastYear
        CompareMode.NONE -> R.string.kernel_dashboards_compareNone
    },
)

/** The range chip: "Last 7 days · vs Previous period" (a custom range by its days). */
@Composable
fun rangeText(choice: RangeChoice): String {
    val loc = locale()
    val range = if (choice.timeRange.preset == TimePreset.CUSTOM && choice.timeRange.from != null && choice.timeRange.to != null) {
        windowString(DayWindow(choice.timeRange.from!!, choice.timeRange.to!!), loc)
    } else {
        presetLabel(choice.timeRange.preset)
    }
    return if (choice.compare == CompareMode.NONE) range else stringResource(R.string.kernel_dashboards_rangeVs, range, compareLabel(choice.compare))
}

/** "4 min ago" from an ISO instant (empty when unreadable). */
fun agoString(iso: String?, now: Long = System.currentTimeMillis()): String? {
    val at = Timestamps.epochMs(iso) ?: return null
    return DateUtils.getRelativeTimeSpanString(at, now, DateUtils.MINUTE_IN_MILLIS, DateUtils.FORMAT_ABBREV_RELATIVE).toString()
}

fun epochOf(iso: String?): Long? = Timestamps.epochMs(iso)

/** A table cell as text ([personName] resolves a member). */
@Composable
fun cellString(d: CellDisplay, personName: (String) -> String?): String {
    val loc = locale()
    return when (d) {
        CellDisplay.Empty -> ""
        is CellDisplay.Value -> valueString(d.text, loc)
        is CellDisplay.Check -> stringResource(if (d.checked) R.string.kernel_dashboards_tables_yes else R.string.kernel_dashboards_tables_no)
        is CellDisplay.Choices -> d.values.joinToString(", ")
        is CellDisplay.Person -> personName(d.userId) ?: stringResource(R.string.kernel_dashboards_tables_unknownPerson)
        is CellDisplay.Link -> if (d.missing) stringResource(R.string.kernel_dashboards_tables_rowLinkMissing) else d.label ?: stringResource(R.string.kernel_dashboards_tables_linkedRecord)
        is CellDisplay.Months -> d.values.joinToString(", ") { (m, n) ->
            val mm = Regex("^(\\d{4})-(\\d{2})$").matchEntire(m)
            val label = mm?.let { valueString(ValueText.Month(it.groupValues[1].toInt(), it.groupValues[2].toInt()), loc) } ?: m
            "$label: ${valueString(ValueText.Number(n), loc)}"
        }
    }
}

/** Glyphs of the dashboards screens (Material Icons path data, Apache 2.0). */
object DashIcons {
    val Chart: androidx.compose.ui.graphics.vector.ImageVector =
        androidx.compose.ui.graphics.vector.ImageVector.Builder(name = "Chart", defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
            .addPath(
                pathData = androidx.compose.ui.graphics.vector.addPathNodes("M19,3H5c-1.1,0 -2,0.9 -2,2v14c0,1.1 0.9,2 2,2h14c1.1,0 2,-0.9 2,-2V5c0,-1.1 -0.9,-2 -2,-2zM9,17H7v-7h2v7zM13,17h-2V7h2v10zM17,17h-2v-4h2v4z"),
                fill = androidx.compose.ui.graphics.SolidColor(androidx.compose.ui.graphics.Color.Black),
            )
            .build()
}
