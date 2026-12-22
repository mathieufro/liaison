// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import sh.liaison.core.contract.CreateDashboardDataSpecBlocksItem
import sh.liaison.core.contract.CreateDashboardDataSpecBlocksItemSourceTable
import sh.liaison.core.contract.CreateDashboardDataSpecBlocksItemTimeRange
import sh.liaison.core.contract.CreateDashboardDataSpecBlocksItemType
import sh.liaison.core.contract.GetDashboardBlockDataData
import sh.liaison.core.contract.GetDashboardBlockDataDataLinksItem
import sh.liaison.core.contract.GetDashboardBlockDataDataLinksItemEntity
import sh.liaison.core.contract.GetDashboardBlockDataDataLinksItemPath
import sh.liaison.core.contract.GetDashboardBlockDataDataWindowFixed
import sh.liaison.core.contract.GetDashboardBlockRowsDataLinksItem
import sh.liaison.core.contract.GetDashboardBlockRowsDataLinksItemEntity
import sh.liaison.core.contract.GetDashboardBlockRowsDataLinksItemPath

/** Why a block shows no data, with the web's copy (`BlockCard.tsx` ERROR_KEYS). */
enum class BlockFailure(val wire: String, val textKey: String) {
    NO_ACCESS("no_access", "kernel.dashboards.blockNoAccess"),
    NOT_ALLOWED("not_allowed", "kernel.dashboards.blockNotAllowed"),
    SOURCE_GONE("unknown_tool", "kernel.dashboards.blockSourceGone"),
    MAP_INVALID("invalid_map", "kernel.dashboards.blockMapInvalid"),
    RATE_LIMITED("rate_limited", "kernel.dashboards.blockRateLimited"),
    SOURCE_ERROR("source_error", "kernel.dashboards.blockSourceError"),
    NOT_FOUND("not_found", "kernel.dashboards.blockNotFound"),
    NETWORK("network", "kernel.dashboards.blockNetwork"),
    ;

    companion object {
        /** A server code; anything unknown reads as a source error. */
        fun of(code: String?): BlockFailure = entries.firstOrNull { it.wire == code } ?: SOURCE_ERROR
    }
}

/** A record a table row or a drill row opens: a web path, or an app's entity. */
sealed interface RecordLink {
    data class Path(val href: String) : RecordLink

    data class Entity(val app: String, val entityType: String, val id: String) : RecordLink
}

/** One drawn series of a chart. */
data class ChartSeries(
    val name: String,
    val values: List<Double?>,
    /** Its own hex colour (`paint.series`), else null: the scope's slot for [name] (or the palette's first). */
    val ownColour: String? = null,
    /** Per place colours (a one-series chart whose categories carry their own: `paint.labels`). */
    val placeColours: List<String?>? = null,
    val asLine: Boolean = false,
    val rightAxis: Boolean = false,
    /** A comparison series: drawn lighter. */
    val previous: Boolean = false,
)

enum class ChartKind { BAR, LINE, AREA, COMBO, PIE }

/** A headline figure over the window: the total, a series' total, a computed one. */
data class HeadlineFigure(val key: String, val label: String, val value: Double?, val previous: Double?, val delta: Double?)

/** A metric's figure with its comparison and target. */
data class MetricView(
    val value: Double?,
    val previous: Double?,
    val delta: Double?,
    /** Whether a rise is good (`map.higherIsBetter`, default true): only the arrow's meaning, never alarm colours. */
    val higherIsBetter: Boolean,
    val target: Double?,
    /** value / target, 0..1 (null without a target). */
    val progress: Double?,
    val sparkline: List<Double>,
)

data class BarRow(val label: String, val value: Double, val ownColour: String?, val personId: String?)

data class FunnelStage(val label: String, val value: Double, /** Of the step before (null for the first, or after a 0). */ val conversion: Double?)

data class TableColumnView(val field: String, val label: String, val format: ValueFormat?)

/** What one block draws. */
sealed interface BlockContent {
    data class Metric(val metric: MetricView) : BlockContent

    data class Chart(
        val kind: ChartKind,
        val labels: List<String>,
        val series: List<ChartSeries>,
        val stacked: Boolean,
        val horizontal: Boolean,
        /** The place still filling (today's bucket): drawn dotted, "Today, still counting". */
        val inProgressIndex: Int?,
        val headline: List<HeadlineFigure>,
        /** Layers that failed: "{layer}: {reason}". */
        val layerFailures: List<Pair<String, BlockFailure>>,
    ) : BlockContent {
        /** The total of the current series (the legend's "Total: {value}"). */
        val total: Double get() = series.filterNot { it.previous }.sumOf { s -> s.values.sumOf { it ?: 0.0 } }
    }

    /** A pipeline (one bar of segments) or people rows (horizontal bars with avatars). */
    data class BarRows(val pipeline: Boolean, val rows: List<BarRow>) : BlockContent {
        val total: Double get() = rows.sumOf { it.value }
    }

    data class Funnel(val stages: List<FunnelStage>) : BlockContent

    data class Table(val columns: List<TableColumnView>, val rows: List<Map<String, JsonElement>>, val links: List<RecordLink?>) : BlockContent

    /** A dashboard table drawn as its grid (cells as the table screen edits them). */
    data class EditableTable(val tableId: String, val columns: List<String>?, val staleAfterDays: Int?) : BlockContent

    data class Text(val markdown: String) : BlockContent

    /** The block's source answered with no data ("No data between {from} and {to}" when it follows the range). */
    data object Empty : BlockContent
}

/** A block's notes and period. */
data class BlockInfo(
    /** ISO time of the read ("Updated {ago}"); null when not given. */
    val computedAt: String?,
    /** A block that keeps its own period: the days it reads (first, last), or none ("Own period"). */
    val ownPeriod: OwnPeriod?,
    val truncated: Boolean,
    val skippedRows: Long,
    /** The comparison failed this time ("The comparison could not be read this time."). */
    val compareFailed: Boolean,
    /** The days it read when it follows the dashboard range. */
    val window: DayWindow?,
    val format: ValueFormat?,
    val currency: String?,
)

/** A block keeps its own period: no day (Own period), one (Since {date}) or a span. */
data class OwnPeriod(val first: String?, val last: String?)

/** One block as drawn: its content, or its failure, and its notes. */
data class BlockView(val blockId: String, val content: BlockContent?, val failure: BlockFailure?, val failureMessage: String?, val info: BlockInfo)

/** What a pick on a block asks the rows for (drill). */
data class DrillTarget(val category: String? = null, val series: String? = null, val layer: String? = null, val row: Int? = null) {
    val isAll: Boolean get() = category == null && series == null && layer == null && row == null
}

object DashboardBlocks {
    /** A block that draws a dashboard table itself (web `editableTableOf`), or null. */
    fun editableTableOf(block: CreateDashboardDataSpecBlocksItem): BlockContent.EditableTable? {
        if (block.type != CreateDashboardDataSpecBlocksItemType.TABLE) return null
        val src = block.source as? CreateDashboardDataSpecBlocksItemSourceTable ?: return null
        if (block.map?.editable != true) return null
        return BlockContent.EditableTable(src.table, block.map?.columns?.map { it.field }, block.map?.staleAfterDays?.toInt())
    }

    /** Whether a block reads the dashboard's range (no own period): the spec's `timeRange` or the server's map. */
    fun followsRange(block: CreateDashboardDataSpecBlocksItem, blockTimeRange: Map<String, CreateDashboardDataSpecBlocksItemTimeRange>): Boolean =
        (blockTimeRange[block.id] ?: block.timeRange ?: CreateDashboardDataSpecBlocksItemTimeRange.DASHBOARD) != CreateDashboardDataSpecBlocksItemTimeRange.FIXED

    /** The block's answer as drawn (the web's `blockDataFrom` + renderer choice). */
    fun view(block: CreateDashboardDataSpecBlocksItem, data: GetDashboardBlockDataData): BlockView {
        val map = block.map
        val format = ValueFormat.of(data.meta?.format?.wire) ?: ValueFormat.of(map?.format?.wire)
        val currency = data.meta?.currency ?: map?.currency
        val fixed = data.window as? GetDashboardBlockDataDataWindowFixed
        val own = fixed?.let { w ->
            val days = w.dates.map { it.date.take(10) }.distinct().sorted()
            OwnPeriod(days.firstOrNull(), days.lastOrNull())
        }
        val window = (data.window as? sh.liaison.core.contract.GetDashboardBlockDataDataWindowDashboard)?.let { DayWindow(it.from, it.to) }
        val info = BlockInfo(
            computedAt = data.computedAt,
            ownPeriod = own,
            truncated = data.meta?.truncated == true,
            skippedRows = data.meta?.skippedRows ?: 0,
            compareFailed = data.previousError != null,
            window = window,
            format = format,
            currency = currency,
        )
        if (data.error != null) return BlockView(data.blockId, null, BlockFailure.of(data.error), data.message, info)
        val content = runCatching { content(block, data, format) }.getOrNull()
            ?: return BlockView(data.blockId, null, BlockFailure.SOURCE_ERROR, null, info)
        return BlockView(data.blockId, content, null, null, info)
    }

    private fun content(block: CreateDashboardDataSpecBlocksItem, d: GetDashboardBlockDataData, format: ValueFormat?): BlockContent? {
        val kind = d.kind?.wire ?: block.type.wire
        val map = block.map
        val share = map?.percentOfTotal == true
        fun shared(v: List<Double?>) = if (share) v.map { it?.div(100) } else v
        return when (kind) {
            "metric" -> {
                val value = d.value
                val previous = (d.previous as? JsonPrimitive)?.takeUnless { it is JsonNull }?.doubleOrNull
                val target = d.target
                BlockContent.Metric(
                    MetricView(
                        value = value,
                        previous = previous,
                        delta = DashboardTime.deltaOf(value, previous),
                        higherIsBetter = map?.higherIsBetter ?: true,
                        target = target,
                        progress = if (target != null && target != 0.0 && value != null) (value / target).coerceIn(0.0, 1.0) else null,
                        sparkline = d.sparkline?.values.orEmpty(),
                    ),
                )
            }
            "table" -> {
                val columns = d.columns ?: return null
                val rows = d.rows ?: return null
                if (rows.isEmpty()) return BlockContent.Empty
                BlockContent.Table(columns.map { TableColumnView(it.field, it.label, ValueFormat.of(it.format?.wire)) }, rows, d.links?.map(::linkOf) ?: emptyList())
            }
            "text" -> d.markdown?.let { BlockContent.Text(it) }
            "funnel" -> {
                val labels = d.labels ?: return null
                val values = d.series?.firstOrNull()?.values?.map { it ?: 0.0 } ?: return null
                if (labels.isEmpty()) return BlockContent.Empty
                BlockContent.Funnel(
                    labels.mapIndexed { i, l ->
                        val v = values.getOrElse(i) { 0.0 }
                        val before = if (i == 0) null else values.getOrNull(i - 1)
                        FunnelStage(l, v, before?.takeIf { it > 0 }?.let { v / it })
                    },
                )
            }
            "pie" -> {
                val labels = d.labels ?: return null
                val values = d.series?.firstOrNull()?.values ?: return null
                if (labels.isEmpty()) return BlockContent.Empty
                BlockContent.Chart(
                    ChartKind.PIE, labels,
                    listOf(ChartSeries(block.title, shared(values), placeColours = d.paint?.labels)),
                    stacked = false, horizontal = false, inProgressIndex = null, headline = emptyList(), layerFailures = emptyList(),
                )
            }
            "bar", "line", "area", "combo" -> series(block, d, kind, ::shared)
            else -> null
        }
    }

    private fun series(block: CreateDashboardDataSpecBlocksItem, d: GetDashboardBlockDataData, kind: String, shared: (List<Double?>) -> List<Double?>): BlockContent? {
        val labels = d.labels ?: return null
        val series = d.series ?: return null
        if (labels.isEmpty() || series.isEmpty()) return BlockContent.Empty
        val display = d.display
        // The web's barRowsForm: a pipeline (one stacked bar) or people rows (horizontal, with people).
        if (kind == "bar" && d.layers == null) {
            val pipeline = display?.stackedSingle == true
            val people = display?.horizontal == true && d.paint?.people?.any { it != null } == true
            if (pipeline || people) {
                val values = series.first().values
                return BlockContent.BarRows(
                    pipeline,
                    labels.mapIndexed { i, l -> BarRow(l, values.getOrNull(i) ?: 0.0, d.paint?.labels?.getOrNull(i), d.paint?.people?.getOrNull(i)) },
                )
            }
        }
        val lines = if (kind == "combo") display?.lineSeries.orEmpty().toSet() else emptySet()
        val right = display?.rightAxis.orEmpty().toSet()
        val placeColours = d.paint?.labels?.takeIf { series.size == 1 && it.any { c -> c != null } }
        val current = series.mapIndexed { i, s ->
            ChartSeries(
                name = s.name,
                values = shared(s.values),
                ownColour = d.paint?.series?.getOrNull(i),
                placeColours = placeColours,
                asLine = s.name in lines,
                rightAxis = s.name in right,
            )
        }
        val previous = (d.previous as? JsonObject)?.let { p ->
            (p["series"] as? JsonArray)?.mapNotNull { e ->
                val o = e as? JsonObject ?: return@mapNotNull null
                val name = (o["name"] as? JsonPrimitive)?.content ?: return@mapNotNull null
                val values = (o["values"] as? JsonArray)?.map { (it as? JsonPrimitive)?.takeUnless { x -> x is JsonNull }?.doubleOrNull } ?: return@mapNotNull null
                if (values.none { it != null }) return@mapNotNull null
                ChartSeries(name, shared(values), asLine = name in lines, rightAxis = name in right, previous = true)
            }
        }.orEmpty()
        val inProgress = d.inProgressLabel?.let { l -> labels.indexOf(l).takeIf { it >= 0 } }
        val headline = d.headline.orEmpty().map { HeadlineFigure(it.key, it.label, it.value, it.previous, DashboardTime.deltaOf(it.value, it.previous)) }
        val failures = d.layers.orEmpty().mapNotNull { l -> l.error?.let { l.label to BlockFailure.of(it.error) } }
        val chartKind = when (kind) {
            "line" -> ChartKind.LINE
            "area" -> ChartKind.AREA
            "combo" -> ChartKind.COMBO
            else -> ChartKind.BAR
        }
        return BlockContent.Chart(chartKind, labels, current + previous, display?.stacked == true, display?.horizontal == true, inProgress, headline, failures)
    }

    fun linkOf(l: GetDashboardBlockDataDataLinksItem?): RecordLink? = when (l) {
        is GetDashboardBlockDataDataLinksItemPath -> RecordLink.Path(l.href)
        is GetDashboardBlockDataDataLinksItemEntity -> RecordLink.Entity(l.app, l.entityType, l.id)
        null -> null
    }

    fun rowLinkOf(l: GetDashboardBlockRowsDataLinksItem?): RecordLink? = when (l) {
        is GetDashboardBlockRowsDataLinksItemPath -> RecordLink.Path(l.href)
        is GetDashboardBlockRowsDataLinksItemEntity -> RecordLink.Entity(l.app, l.entityType, l.id)
        null -> null
    }

    /**
     * Whether the legend names the chart's current series. The web draws a legend only for two
     * or more: a lone series is the chart itself, and its name is the map's field
     * (`grand_total_minor`), never words for a person. A comparison still gets its own entry.
     */
    fun namesSeries(content: BlockContent.Chart): Boolean = content.series.count { !it.previous } > 1

    /**
     * What a pick on a chart asks for (the web's `seriesPick`, current series only): the
     * category as the server labels it, and the series when the chart splits into several.
     */
    fun pick(content: BlockContent, index: Int, seriesIndex: Int = 0): DrillTarget? = when (content) {
        is BlockContent.Chart -> {
            val current = content.series.filterNot { it.previous }
            val s = current.getOrNull(seriesIndex)
            val label = content.labels.getOrNull(index)
            if (s == null || label == null) null else DrillTarget(category = label, series = s.name.takeIf { current.size > 1 && content.kind != ChartKind.PIE })
        }
        is BlockContent.BarRows -> content.rows.getOrNull(index)?.let { DrillTarget(category = it.label) }
        is BlockContent.Funnel -> content.stages.getOrNull(index)?.let { DrillTarget(category = it.label) }
        is BlockContent.Table -> if (index in content.rows.indices) DrillTarget(row = index) else null
        else -> null
    }

    /** The blocks in phone order: the spec's, row by row, left to right (the spec lists them so). */
    fun phoneOrder(blocks: List<CreateDashboardDataSpecBlocksItem>): List<CreateDashboardDataSpecBlocksItem> = blocks

    /** A block's width in grid columns, 1 to 3 (1 when unset), as the web reads the spec's `width`. */
    fun widthOf(block: CreateDashboardDataSpecBlocksItem): Int =
        ((block.width as? JsonPrimitive)?.doubleOrNull?.toInt() ?: 1).coerceIn(1, 3)

    /**
     * How many columns the web's dashboard grid draws in a panel [width] points wide: its
     * container queries, one column, two from `@2xl` (42rem), three from `@5xl` (64rem).
     */
    fun gridColumns(width: Double): Int = when {
        width >= 1024.0 -> 3
        width >= 672.0 -> 2
        else -> 1
    }

    /**
     * The blocks on a tablet, row by row as the web grid places them (`DashboardView.tsx`
     * `blockSpanClass`, `edit-mode.ts` rows): each spans its width capped at [columns], left to
     * right in spec order, and a block that does not fit what is left of a row starts the next.
     */
    fun gridRows(blocks: List<CreateDashboardDataSpecBlocksItem>, columns: Int): List<List<GridCell>> {
        val cols = columns.coerceAtLeast(1)
        val rows = mutableListOf<MutableList<GridCell>>()
        var used = cols
        for (b in phoneOrder(blocks)) {
            val span = minOf(cols, widthOf(b))
            if (used + span > cols) {
                rows += mutableListOf<GridCell>()
                used = 0
            }
            rows.last() += GridCell(b, span)
            used += span
        }
        return rows
    }
}

/** A block in the tablet grid and the columns it spans. */
data class GridCell(val block: CreateDashboardDataSpecBlocksItem, val span: Int)

/** A drill's page of rows behind a block or a figure, paged by offset. */
data class DrillPage(
    val columns: List<TableColumnView>,
    val rows: List<Map<String, JsonElement>>,
    val links: List<RecordLink?>,
    val total: Long?,
    val offset: Long,
    val nextOffset: Long?,
    val truncated: Boolean,
    val failure: BlockFailure?,
) {
    /** "{from} to {to} of {total}" (1-based), or null when empty. */
    val range: Triple<Long, Long, Long>? get() = if (rows.isEmpty()) null else Triple(offset + 1, offset + rows.size, total ?: (offset + rows.size))
    val hasPrevious: Boolean get() = offset > 0
}
