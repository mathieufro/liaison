// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.util.Locale
import kotlinx.serialization.json.JsonNull
import sh.liaison.core.dashboards.BarRow
import sh.liaison.core.dashboards.BlockContent
import sh.liaison.core.dashboards.BlockView
import sh.liaison.core.dashboards.ChartKind
import sh.liaison.core.dashboards.ColourScope
import sh.liaison.core.dashboards.DashboardColours
import sh.liaison.core.dashboards.DashboardFormat
import sh.liaison.core.dashboards.DayWindow
import sh.liaison.core.dashboards.MetricView
import sh.liaison.core.dashboards.RecordLink
import sh.liaison.core.dashboards.ValueFormat
import sh.liaison.core.dashboards.ValueText
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.shared.MarkdownLinks
import sh.liaison.mobile.shared.MarkdownView
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.designsystem.LiaisonCard

/** The clock blocks read "Updated {ago}" against (tests pin it). */
val LocalDashClock = compositionLocalOf { { System.currentTimeMillis() } }

/** One dashboard's colour scope: one category value, one colour, in every block. */
val LocalColourScope = compositionLocalOf { ColourScope() }

private fun hex(c: String): Color = runCatching { Color(android.graphics.Color.parseColor(c)) }.getOrElse { Color.Gray }

/** A data colour readable on the block surface of the theme shown (3:1). */
@Composable
private fun markColour(hexColour: String): Color {
    val dark = isSystemInDarkTheme()
    return hex(DashboardColours.readableOn(hexColour, DashboardColours.surface(dark)))
}

@Composable
private fun slotColour(name: String): Color {
    val dark = isSystemInDarkTheme()
    return hex(LocalColourScope.current.colour(name, dark))
}

@Composable
private fun paletteColour(i: Int): Color = hex(DashboardColours.palette(isSystemInDarkTheme())[i % DashboardColours.SLOTS])

class BlockActions(
    val onDrill: (blockId: String, target: sh.liaison.core.dashboards.DrillTarget) -> Unit,
    val onRefresh: (String) -> Unit,
    val onExport: (blockId: String, rows: Boolean) -> Unit,
    val onOpenLink: (RecordLink) -> Unit,
)

/**
 * One block card: title, its own period badge, the content (or its failure line, the other
 * blocks untouched), its notes (truncated, skipped rows, failed comparison) and "Updated {ago}",
 * with a menu: Refresh this block, Show the rows behind it, the CSV downloads.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BlockCard(
    title: String,
    blockId: String,
    view: BlockView?,
    loading: Boolean,
    followsRange: Boolean,
    actions: BlockActions,
    canDrill: Boolean,
    editable: (@Composable () -> Unit)? = null,
    margin: PaddingValues = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
) {
    var menu by remember { mutableStateOf(false) }
    val loc = locale()
    LiaisonCard(
        modifier = Modifier.fillMaxWidth().padding(margin).testTag(DashTags.block(blockId)),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                view?.info?.ownPeriod?.let { p ->
                    val text = when {
                        p.first == null -> stringResource(R.string.kernel_dashboards_ownPeriod)
                        p.first == p.last -> stringResource(R.string.kernel_dashboards_since, sh.liaison.core.dashboards.CivilDate.parse(p.first)?.let { dayString(it, loc) } ?: p.first!!)
                        else -> windowString(DayWindow(p.first!!, p.last!!), loc)
                    }
                    Text(text, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(end = 4.dp))
                }
                if (editable == null) {
                    Box {
                        IconButton(onClick = { menu = true }, modifier = Modifier.testTag(DashTags.blockMenu(blockId))) {
                            Icon(sh.liaison.mobile.ui.P3Icons.More, contentDescription = stringResource(R.string.kernel_dashboards_blockMenu))
                        }
                        LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                            DropdownMenuItem(text = { Text(stringResource(R.string.kernel_dashboards_refreshBlock)) }, onClick = { menu = false; actions.onRefresh(blockId) })
                            if (canDrill && view?.content != null) {
                                DropdownMenuItem(text = { Text(stringResource(R.string.kernel_dashboards_drillShowAll)) }, onClick = { menu = false; actions.onDrill(blockId, sh.liaison.core.dashboards.DrillTarget()) })
                            }
                            if (view?.content != null && view.content !is BlockContent.Text) {
                                DropdownMenuItem(text = { Text(stringResource(R.string.kernel_dashboards_exportBlockData)) }, onClick = { menu = false; actions.onExport(blockId, false) })
                                if (canDrill) DropdownMenuItem(text = { Text(stringResource(R.string.kernel_dashboards_exportBlockRows)) }, onClick = { menu = false; actions.onExport(blockId, true) })
                            }
                        }
                    }
                }
            }
            when {
                editable != null -> editable()
                view == null && loading -> Box(Modifier.fillMaxWidth().height(96.dp).background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(8.dp)))
                view?.failure != null -> Text(
                    stringResource(failureText(view.failure!!)),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.testTag(DashTags.blockFailure(blockId)),
                )
                view?.content != null -> BlockBody(blockId, view, followsRange, actions, canDrill)
            }
            if (view != null && editable == null) {
                if (view.info.truncated) Note(stringResource(R.string.kernel_dashboards_blockTruncated))
                if (view.info.skippedRows == 1L) Note(stringResource(R.string.kernel_dashboards_skippedRowsOne))
                if (view.info.skippedRows > 1) Note(stringResource(R.string.kernel_dashboards_skippedRowsMany, view.info.skippedRows.toString()))
                if (view.info.compareFailed) Note(stringResource(R.string.kernel_dashboards_compareFailed))
                val now = LocalDashClock.current()
                agoString(view.info.computedAt, now)?.let { ago ->
                    Note(if (now - (epochOf(view.info.computedAt) ?: now) < 60_000) stringResource(R.string.kernel_dashboards_updatedJustNow) else stringResource(R.string.kernel_dashboards_blockUpdatedAgo, ago))
                }
            }
        }
    }
}

@Composable
private fun Note(text: String) {
    Text(text, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

fun failureText(f: sh.liaison.core.dashboards.BlockFailure): Int = when (f) {
    sh.liaison.core.dashboards.BlockFailure.NO_ACCESS -> R.string.kernel_dashboards_blockNoAccess
    sh.liaison.core.dashboards.BlockFailure.NOT_ALLOWED -> R.string.kernel_dashboards_blockNotAllowed
    sh.liaison.core.dashboards.BlockFailure.SOURCE_GONE -> R.string.kernel_dashboards_blockSourceGone
    sh.liaison.core.dashboards.BlockFailure.MAP_INVALID -> R.string.kernel_dashboards_blockMapInvalid
    sh.liaison.core.dashboards.BlockFailure.RATE_LIMITED -> R.string.kernel_dashboards_blockRateLimited
    sh.liaison.core.dashboards.BlockFailure.SOURCE_ERROR -> R.string.kernel_dashboards_blockSourceError
    sh.liaison.core.dashboards.BlockFailure.NOT_FOUND -> R.string.kernel_dashboards_blockNotFound
    sh.liaison.core.dashboards.BlockFailure.NETWORK -> R.string.kernel_dashboards_blockNetwork
}

@Composable
private fun BlockBody(blockId: String, view: BlockView, followsRange: Boolean, actions: BlockActions, canDrill: Boolean) {
    val loc = locale()
    val fmt = { n: Double -> valueString(DashboardFormat.number(n, view.info.format, view.info.currency), loc) }
    val drill: ((sh.liaison.core.dashboards.DrillTarget) -> Unit)? = if (canDrill) { t -> actions.onDrill(blockId, t) } else null
    when (val c = view.content!!) {
        is BlockContent.Metric -> MetricBody(c.metric, fmt, onDrill = drill?.let { { it(sh.liaison.core.dashboards.DrillTarget()) } })
        is BlockContent.Chart -> if (c.kind == ChartKind.PIE) PieBody(c, fmt, drill) else ChartBody(c, fmt, drill)
        is BlockContent.BarRows -> BarRowsBody(c, fmt, drill)
        is BlockContent.Funnel -> FunnelBody(c, fmt, drill)
        is BlockContent.Table -> TableBody(c, view.info.currency, drill, actions.onOpenLink)
        is BlockContent.Text -> MarkdownView(c.markdown, MarkdownLinks(onOpenLink = { href -> actions.onOpenLink(RecordLink.Path(href)) }))
        is BlockContent.EditableTable -> {}
        BlockContent.Empty -> Text(
            if (followsRange && view.info.window != null) {
                stringResource(R.string.kernel_dashboards_noDataBetween, windowString(DayWindow(view.info.window!!.from, view.info.window!!.from), loc), windowString(DayWindow(view.info.window!!.to, view.info.window!!.to), loc))
            } else {
                stringResource(R.string.kernel_dashboards_noData)
            },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun MetricBody(m: MetricView, fmt: (Double) -> String, onDrill: (() -> Unit)?) {
    val mod = if (onDrill != null) Modifier.clickable(onClickLabel = stringResource(R.string.kernel_dashboards_drillShowAll), onClick = onDrill).testTag("dashboards.metric.drill") else Modifier
    Column(mod.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(m.value?.let(fmt) ?: stringResource(R.string.kernel_dashboards_noValue), style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.SemiBold)
        if (m.previous != null) {
            val delta = m.delta?.let { d -> (if (d >= 0) "▲ " else "▼ ") + valueString(ValueText.Percent(kotlin.math.abs(d)), locale()) }
            Text(
                listOfNotNull(delta, stringResource(R.string.kernel_dashboards_previousValue, fmt(m.previous!!))).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (m.target != null && m.progress != null) {
            LinearProgressIndicator(progress = { m.progress!!.toFloat() }, modifier = Modifier.fillMaxWidth())
            Text(stringResource(R.string.kernel_dashboards_targetOf, fmt(m.value ?: 0.0), fmt(m.target!!)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (m.sparkline.size > 1) {
            val line = paletteColour(0)
            Canvas(Modifier.fillMaxWidth().height(32.dp)) {
                val max = m.sparkline.max()
                val min = m.sparkline.min()
                val span = (max - min).takeIf { it > 0 } ?: 1.0
                val path = Path()
                m.sparkline.forEachIndexed { i, v ->
                    val x = size.width * i / (m.sparkline.size - 1)
                    val y = size.height - (size.height * ((v - min) / span)).toFloat()
                    if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                }
                drawPath(path, line, style = Stroke(width = 2.dp.toPx()))
            }
        }
    }
}

/** A series colour: its own (made readable), else its name's slot when the chart splits, else the palette's first. */
@Composable
private fun seriesColour(s: sh.liaison.core.dashboards.ChartSeries, index: Int, split: Boolean): Color = when {
    s.ownColour != null -> markColour(s.ownColour!!)
    split -> slotColour(s.name)
    else -> paletteColour(index)
}

/**
 * A bar, line, area or combo chart drawn on a Compose Canvas (D23): current series in their
 * colours, the comparison lighter, stacked bars stacked, today's place dotted; a tap on a
 * place opens the rows behind it. The legend names each series and the total.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ChartBody(c: BlockContent.Chart, fmt: (Double) -> String, drill: ((sh.liaison.core.dashboards.DrillTarget) -> Unit)?) {
    val loc = locale()
    val current = c.series.filterNot { it.previous }
    val previous = c.series.filter { it.previous }
    val split = current.size > 1
    val colours = current.mapIndexed { i, s -> seriesColour(s, i, split) }
    val prevColours = previous.map { p -> (current.indexOfFirst { it.name == p.name }.takeIf { it >= 0 }?.let { colours[it] } ?: paletteColour(0)).copy(alpha = 0.35f) }
    val grid = MaterialTheme.colorScheme.outlineVariant
    if (c.headline.isNotEmpty()) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            c.headline.forEach { h ->
                Column {
                    Text(h.label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(h.value?.let(fmt) ?: "–", style = MaterialTheme.typography.titleMedium)
                    h.delta?.let { d -> Text((if (d >= 0) "▲ " else "▼ ") + valueString(ValueText.Percent(kotlin.math.abs(d)), loc), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
            }
        }
    }
    val n = c.labels.size
    val stackedBars = c.stacked && (c.kind == ChartKind.BAR || c.kind == ChartKind.COMBO)
    val leftSeries = current.filterNot { it.rightAxis }
    val rightSeries = current.filter { it.rightAxis }
    fun extent(list: List<sh.liaison.core.dashboards.ChartSeries>, stack: Boolean): Pair<Double, Double> {
        var hi = 0.0
        var lo = 0.0
        for (i in 0 until n) {
            if (stack) {
                val bars = list.filterNot { it.asLine }
                hi = maxOf(hi, bars.sumOf { maxOf(0.0, it.values.getOrNull(i) ?: 0.0) })
                lo = minOf(lo, bars.sumOf { minOf(0.0, it.values.getOrNull(i) ?: 0.0) })
                list.filter { it.asLine }.forEach { s -> s.values.getOrNull(i)?.let { hi = maxOf(hi, it); lo = minOf(lo, it) } }
            } else {
                list.forEach { s -> s.values.getOrNull(i)?.let { hi = maxOf(hi, it); lo = minOf(lo, it) } }
            }
        }
        return lo to (if (hi == lo) lo + 1 else hi)
    }
    val (lo, hi0) = extent(leftSeries + previous.filterNot { it.rightAxis }, stackedBars)
    val (rlo, rhi) = extent(rightSeries, false)
    Canvas(
        Modifier.fillMaxWidth().height(180.dp).semantics { contentDescription = c.labels.joinToString(", ") { axisString(it, loc) } }.pointerInput(c, drill) {
            if (drill != null && n > 0) detectTapGestures { o -> DashboardBlocksPick(c, (o.x / (size.width / n)).toInt().coerceIn(0, n - 1))?.let(drill) }
        },
    ) {
        val w = size.width
        val h = size.height
        val slot = w / n.coerceAtLeast(1)
        fun yOf(v: Double, a: Double, b: Double) = (h - (h * ((v - a) / (b - a)))).toFloat()
        // Baseline and a mid grid line.
        drawLine(grid, Offset(0f, yOf(0.0, lo, hi0)), Offset(w, yOf(0.0, lo, hi0)), strokeWidth = 1f)
        drawLine(grid, Offset(0f, h / 2), Offset(w, h / 2), strokeWidth = 1f, pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 6f)))
        val bars = current.withIndex().filter { (_, s) -> !s.asLine && c.kind != ChartKind.LINE && c.kind != ChartKind.AREA }
        val barPrev = previous.withIndex().filter { (_, s) -> !s.asLine && c.kind != ChartKind.LINE && c.kind != ChartKind.AREA }
        val groups = if (stackedBars) 1 + (if (barPrev.isNotEmpty()) 1 else 0) else bars.size + barPrev.size
        for (i in 0 until n) {
            val dotted = c.inProgressIndex == i
            val gw = slot * 0.8f
            val bw = if (groups > 0) gw / groups else gw
            var gx = i * slot + slot * 0.1f
            if (stackedBars) {
                var up = 0.0
                var down = 0.0
                bars.forEach { (k, s) ->
                    val v = s.values.getOrNull(i) ?: return@forEach
                    val base = if (v >= 0) up else down
                    val top = base + v
                    if (v >= 0) up = top else down = top
                    val colour = s.placeColours?.getOrNull(i)?.let { hex(it) } ?: colours[k]
                    drawRect(colour.copy(alpha = if (dotted) 0.5f else 1f), Offset(gx, minOf(yOf(base, lo, hi0), yOf(top, lo, hi0))), Size(bw, kotlin.math.abs(yOf(top, lo, hi0) - yOf(base, lo, hi0))))
                }
                gx += bw
                if (barPrev.isNotEmpty()) {
                    val total = barPrev.sumOf { (_, s) -> s.values.getOrNull(i) ?: 0.0 }
                    drawRect(prevColours[barPrev.first().index], Offset(gx, minOf(yOf(0.0, lo, hi0), yOf(total, lo, hi0))), Size(bw, kotlin.math.abs(yOf(total, lo, hi0) - yOf(0.0, lo, hi0))))
                }
            } else {
                bars.forEach { (k, s) ->
                    val v = s.values.getOrNull(i)
                    if (v != null) {
                        val colour = s.placeColours?.getOrNull(i)?.let { hex(it) } ?: colours[k]
                        drawRoundRect(colour.copy(alpha = if (dotted) 0.5f else 1f), Offset(gx, minOf(yOf(0.0, lo, hi0), yOf(v, lo, hi0))), Size(bw * 0.9f, kotlin.math.abs(yOf(v, lo, hi0) - yOf(0.0, lo, hi0))), CornerRadius(3f, 3f))
                    }
                    gx += bw
                }
                barPrev.forEach { (k, s) ->
                    s.values.getOrNull(i)?.let { v -> drawRect(prevColours[k], Offset(gx, minOf(yOf(0.0, lo, hi0), yOf(v, lo, hi0))), Size(bw * 0.9f, kotlin.math.abs(yOf(v, lo, hi0) - yOf(0.0, lo, hi0)))) }
                    gx += bw
                }
            }
        }
        // Lines (line, area, combo's line series, the comparison of a line chart).
        fun line(s: sh.liaison.core.dashboards.ChartSeries, colour: Color, fill: Boolean, prev: Boolean) {
            val a = if (s.rightAxis) rlo else lo
            val b = if (s.rightAxis) rhi else hi0
            val path = Path()
            var started = false
            var lastX = 0f
            var firstX = 0f
            s.values.forEachIndexed { i, v ->
                if (v == null) return@forEachIndexed
                val x = i * slot + slot / 2
                val y = yOf(v, a, b)
                if (!started) { path.moveTo(x, y); firstX = x; started = true } else path.lineTo(x, y)
                lastX = x
            }
            if (!started) return
            val dash = if (prev || c.inProgressIndex != null) PathEffect.dashPathEffect(floatArrayOf(8f, 6f)).takeIf { prev } else null
            if (fill) {
                val area = Path().apply { addPath(path); lineTo(lastX, yOf(0.0, a, b)); lineTo(firstX, yOf(0.0, a, b)); close() }
                drawPath(area, colour.copy(alpha = 0.18f))
            }
            drawPath(path, colour, style = Stroke(width = 2.dp.toPx(), pathEffect = dash))
        }
        current.forEachIndexed { k, s ->
            if (c.kind == ChartKind.LINE || c.kind == ChartKind.AREA || s.asLine) line(s, colours[k], c.kind == ChartKind.AREA, false)
        }
        previous.forEachIndexed { k, s ->
            if (c.kind == ChartKind.LINE || c.kind == ChartKind.AREA || s.asLine) line(s, prevColours[k], false, true)
        }
    }
    // The axis: first, middle and last places.
    if (n > 0) {
        Row(Modifier.fillMaxWidth()) {
            val picks = listOf(0, n / 2, n - 1).distinct()
            picks.forEachIndexed { j, i ->
                Text(
                    axisString(c.labels[i], loc),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                    textAlign = when (j) { 0 -> androidx.compose.ui.text.style.TextAlign.Start; picks.size - 1 -> androidx.compose.ui.text.style.TextAlign.End; else -> androidx.compose.ui.text.style.TextAlign.Center },
                )
            }
        }
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        // A lone series is the chart itself: its name is the map's field, never shown (web parity).
        if (sh.liaison.core.dashboards.DashboardBlocks.namesSeries(c)) current.forEachIndexed { k, s ->
            LegendItem(colours[k], if (s.rightAxis) stringResource(R.string.kernel_dashboards_chartRightAxis, s.name) else s.name)
        }
        previous.forEachIndexed { k, s -> LegendItem(prevColours[k], stringResource(R.string.kernel_dashboards_chartVs, s.name)) }
        if (c.inProgressIndex != null) Note(stringResource(R.string.kernel_dashboards_chartInProgress))
        if (current.size > 1 && c.stacked) Note(stringResource(R.string.kernel_dashboards_chartTotal, fmt(c.total)))
    }
    c.layerFailures.forEach { (layer, f) -> Note(stringResource(R.string.kernel_dashboards_layerFailed, layer, stringResource(failureText(f)))) }
}

private fun DashboardBlocksPick(c: BlockContent, i: Int) = sh.liaison.core.dashboards.DashboardBlocks.pick(c, i)

@Composable
private fun LegendItem(colour: Color, label: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(10.dp).background(colour, CircleShape))
        Text(label, style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(start = 4.dp))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PieBody(c: BlockContent.Chart, fmt: (Double) -> String, drill: ((sh.liaison.core.dashboards.DrillTarget) -> Unit)?) {
    val s = c.series.first()
    val values = s.values.map { maxOf(0.0, it ?: 0.0) }
    val total = values.sum().takeIf { it > 0 } ?: 1.0
    val colours = c.labels.mapIndexed { i, l -> s.placeColours?.getOrNull(i)?.let { markColour(it) } ?: slotColour(l) }
    val surface = MaterialTheme.colorScheme.surfaceContainerLow
    Row(verticalAlignment = Alignment.CenterVertically) {
        Canvas(Modifier.size(120.dp)) {
            var start = -90f
            values.forEachIndexed { i, v ->
                val sweep = (v / total * 360).toFloat()
                drawArc(colours[i], start, sweep, useCenter = true)
                drawArc(surface, start, sweep, useCenter = true, style = Stroke(width = 2f))
                start += sweep
            }
        }
        Column(Modifier.padding(start = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            c.labels.forEachIndexed { i, l ->
                Row(Modifier.then(if (drill != null) Modifier.clickable { drill(sh.liaison.core.dashboards.DrillTarget(category = l)) }.testTag("dashboards.pick.$i") else Modifier), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(10.dp).background(colours[i], CircleShape))
                    Text("$l · ${fmt(values[i])}", style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 6.dp))
                }
            }
        }
    }
}

/** A pipeline (one bar of segments, a legend with counts) or people rows (one bar each). */
@Composable
private fun BarRowsBody(c: BlockContent.BarRows, fmt: (Double) -> String, drill: ((sh.liaison.core.dashboards.DrillTarget) -> Unit)?) {
    val colours = c.rows.map { r -> r.ownColour?.let { markColour(it) } ?: slotColour(r.label) }
    val total = c.total.takeIf { it > 0 } ?: 1.0
    if (c.pipeline) {
        Row(Modifier.fillMaxWidth().height(28.dp)) {
            c.rows.forEachIndexed { i, r ->
                if (r.value > 0) Box(Modifier.weight((r.value / total).toFloat()).height(28.dp).padding(end = 2.dp).background(colours[i], RoundedCornerShape(4.dp)))
            }
        }
    }
    val max = c.rows.maxOfOrNull { it.value }?.takeIf { it > 0 } ?: 1.0
    c.rows.forEachIndexed { i, r ->
        Row(
            Modifier.fillMaxWidth().then(if (drill != null) Modifier.clickable(onClickLabel = stringResource(R.string.kernel_dashboards_drillShowFor, r.label)) { drill(sh.liaison.core.dashboards.DrillTarget(category = r.label)) }.testTag("dashboards.pick.$i") else Modifier).padding(vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(10.dp).background(colours[i], CircleShape))
            Text(r.label, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 6.dp).width(110.dp))
            if (!c.pipeline) Box(Modifier.weight(1f)) { Box(Modifier.fillMaxWidth((r.value / max).toFloat()).height(10.dp).background(colours[i], RoundedCornerShape(3.dp))) } else Box(Modifier.weight(1f))
            Text(fmt(r.value), style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 6.dp))
        }
    }
}

@Composable
private fun FunnelBody(c: BlockContent.Funnel, fmt: (Double) -> String, drill: ((sh.liaison.core.dashboards.DrillTarget) -> Unit)?) {
    val loc = locale()
    val max = c.stages.maxOfOrNull { it.value }?.takeIf { it > 0 } ?: 1.0
    c.stages.forEachIndexed { i, s ->
        val colour = paletteColour(0)
        Column(Modifier.fillMaxWidth().then(if (drill != null) Modifier.clickable { drill(sh.liaison.core.dashboards.DrillTarget(category = s.label)) }.testTag("dashboards.pick.$i") else Modifier)) {
            Row { Text(s.label, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f)); Text(fmt(s.value), style = MaterialTheme.typography.bodySmall) }
            Box(Modifier.fillMaxWidth((s.value / max).toFloat().coerceAtLeast(0.01f)).height(14.dp).background(colour.copy(alpha = 1f - i * 0.12f), RoundedCornerShape(3.dp)))
            s.conversion?.let { Note(stringResource(R.string.kernel_dashboards_funnelConversion, valueString(ValueText.Percent(it), loc))) }
        }
    }
}

/** A table block: frozen first column, the others scrolled sideways together; a row opens its rows or its record. */
@Composable
private fun TableBody(c: BlockContent.Table, currency: String?, drill: ((sh.liaison.core.dashboards.DrillTarget) -> Unit)?, onOpen: (RecordLink) -> Unit) {
    val loc = locale()
    val scroll = rememberScrollState()
    val first = c.columns.firstOrNull() ?: return
    val rest = c.columns.drop(1)
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            Box(Modifier.width(130.dp)) { HeaderCell(first.label) }
            Row(Modifier.horizontalScroll(scroll)) { rest.forEach { Box(Modifier.width(120.dp)) { HeaderCell(it.label) } } }
        }
        c.rows.forEachIndexed { i, r ->
            val click = rowClick(c, i, drill, onOpen)
            Row(
                Modifier.fillMaxWidth().height(IntrinsicSize.Min).then(if (click != null) Modifier.clickable(onClick = click).testTag("dashboards.tableRow.$i") else Modifier),
            ) {
                Box(Modifier.width(130.dp)) { DataCell(valueString(DashboardFormat.value(r[first.field] ?: JsonNull, first.format, currency), loc)) }
                Row(Modifier.horizontalScroll(scroll)) {
                    rest.forEach { col -> Box(Modifier.width(120.dp)) { DataCell(valueString(DashboardFormat.value(r[col.field] ?: JsonNull, col.format, currency), loc)) } }
                }
            }
        }
    }
}

private fun rowClick(c: BlockContent.Table, i: Int, drill: ((sh.liaison.core.dashboards.DrillTarget) -> Unit)?, onOpen: (RecordLink) -> Unit): (() -> Unit)? {
    val link = c.links.getOrNull(i)
    return when {
        link != null -> { { onOpen(link) } }
        drill != null -> { { drill(sh.liaison.core.dashboards.DrillTarget(row = i)) } }
        else -> null
    }
}

@Composable
internal fun HeaderCell(text: String) {
    Text(text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(vertical = 6.dp, horizontal = 4.dp))
}

@Composable
internal fun DataCell(text: String, onClick: (() -> Unit)? = null, modifier: Modifier = Modifier) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        modifier = modifier.fillMaxWidth().heightIn(min = 36.dp).then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(vertical = 9.dp, horizontal = 4.dp),
    )
}
