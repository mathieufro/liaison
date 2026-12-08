// SPDX-License-Identifier: FSL-1.1-ALv2
import Charts
import SwiftUI
@preconcurrency import LiaisonCore

extension FilterDef: @retroactive Identifiable {}

/// What a block's card can do.
struct BlockActions {
    let drill: (DrillTarget) -> Void
    let refresh: () -> Void
    let export: (_ rows: Bool) -> Void
    let openLink: (RecordLink) -> Void
}

/// A grey placeholder card while a block reads.
struct BlockSkeleton: View {
    var body: some View {
        RoundedRectangle(cornerRadius: 10).fill(.quaternary.opacity(0.6)).frame(height: 96).accessibilityHidden(true)
    }
}

/// A colour of the dashboards palette (D23: the web's `data-colour.ts`), readable on the
/// card's surface in light and dark.
enum DashColour {
    static func colour(_ hex: String?, slot: String, scope: ColourScope, dark: Bool) -> Color {
        let surface = DashboardColours.shared.surface(dark: dark)
        let base = hex ?? scope.colour(value: slot, dark: dark)
        return Color(hex: DashboardColours.shared.readableOn(color: base, surface: surface, min: DashboardColours.shared.MARK_CONTRAST))
    }
}

extension Color {
    /// `#rrggbb` (anything else: the accent).
    init(hex: String) {
        guard let rgb = DashboardColours.shared.parseHex(color: hex), rgb.size == 3 else { self = LiaisonColor.accent; return }
        self = Color(red: Double(rgb.get(index: 0)) / 255, green: Double(rgb.get(index: 1)) / 255, blue: Double(rgb.get(index: 2)) / 255)
    }
}

/// One block: its title, own period, menu (Refresh this block, Show the rows behind it, Data
/// (CSV), Rows behind it (CSV)), its body or its own failure line, and its notes (truncation,
/// skipped rows, comparison failure, Updated). One failing block never blanks the others.
struct BlockCard: View {
    let block: CreateDashboardDataSpecBlocksItem
    let slot: BlockSlot
    let followsRange: Bool
    var compareText = ""
    let canDrill: Bool
    let colours: ColourScope
    let actions: BlockActions
    var editable: AnyView?

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // At the accessibility sizes the own period goes under the title: beside it, the title
            // broke mid-word ("In-voiced").
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: block.title).font(.subheadline.weight(.semibold))
                Spacer()
                if !typeSize.isAccessibilitySize, let period = slot.view?.info.ownPeriod { periodLabel(period) }
                if editable == nil { menu }
            }
            if typeSize.isAccessibilitySize, let period = slot.view?.info.ownPeriod { periodLabel(period) }
            if let editable {
                editable
            } else if let view = slot.view, let failure = view.failure {
                Text(verbatim: DashFormat.failure(failure)).font(.subheadline).foregroundStyle(.secondary)
                    .accessibilityIdentifier(DashIds.blockFailure(block.id))
            } else if let view = slot.view, let content = view.content {
                BlockBody(content: content, info: view.info, followsRange: followsRange, compareText: compareText, canDrill: canDrill, colours: colours, actions: actions)
            } else if slot.loading {
                RoundedRectangle(cornerRadius: 8).fill(.quaternary.opacity(0.6)).frame(height: 96)
            }
            if let view = slot.view, editable == nil { notes(view.info) }
        }
        .padding(14)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(DashIds.block(block.id))
    }

    private func periodLabel(_ period: OwnPeriod) -> some View {
        Text(verbatim: Self.periodText(period)).font(.caption2).foregroundStyle(.secondary)
    }

    private var menu: some View {
        Menu {
            Button { actions.refresh() } label: { Label("kernel.dashboards.refreshBlock", systemImage: "arrow.clockwise") }
            if canDrill, slot.view?.content != nil {
                Button { actions.drill(DrillTarget(category: nil, series: nil, layer: nil, row: nil)) } label: {
                    Label("kernel.dashboards.drillShowAll", systemImage: "list.bullet.rectangle")
                }
            }
            if let content = slot.view?.content, !(content is BlockContentText) {
                Button { actions.export(false) } label: { Label("kernel.dashboards.exportBlockData", systemImage: "tablecells") }
                if canDrill { Button { actions.export(true) } label: { Label("kernel.dashboards.exportBlockRows", systemImage: "arrow.down.doc") } }
            }
        } label: {
            Image(systemName: "ellipsis").frame(width: 32, height: 24).accessibilityLabel(Text("kernel.dashboards.blockMenu"))
        }
        .accessibilityIdentifier(DashIds.blockMenu(block.id))
    }

    @ViewBuilder
    private func notes(_ info: BlockInfo) -> some View {
        if info.truncated { note(DT.text("kernel.dashboards.blockTruncated")) }
        if info.skippedRows == 1 { note(DT.text("kernel.dashboards.skippedRowsOne")) }
        if info.skippedRows > 1 { note(DT.format("kernel.dashboards.skippedRowsMany", String(info.skippedRows))) }
        if info.compareFailed { note(DT.text("kernel.dashboards.compareFailed")) }
        if let at = info.computedAt.flatMap(DashFormat.instant) {
            note(Date().timeIntervalSince(at) < 60 ? DT.text("kernel.dashboards.updatedJustNow")
                 : DT.format("kernel.dashboards.blockUpdatedAgo", DashFormat.ago(info.computedAt) ?? ""))
        }
    }

    private func note(_ text: String) -> some View {
        Text(verbatim: text).font(.caption2).foregroundStyle(.secondary)
    }

    static func periodText(_ p: OwnPeriod) -> String {
        guard let first = p.first else { return DT.text("kernel.dashboards.ownPeriod") }
        if p.last == nil || p.last == first {
            return DT.format("kernel.dashboards.since", CivilDate_.companion.parse(s: first).map { DashFormat.day($0) } ?? first)
        }
        return DashFormat.window(DayWindow(from: first, to: p.last ?? first))
    }
}

/// A block's figures, by kind: metric, chart (Swift Charts), bar rows, funnel, table, text.
struct BlockBody: View {
    let content: BlockContent
    let info: BlockInfo
    let followsRange: Bool
    let compareText: String
    let canDrill: Bool
    let colours: ColourScope
    let actions: BlockActions
    @Environment(\.colorScheme) private var scheme

    private var dark: Bool { scheme == .dark }
    private func value(_ v: Double?) -> String {
        guard let v else { return DT.text("kernel.dashboards.noValue") }
        return DashFormat.value(DashboardFormat.shared.number(n: v, format: info.format, currency: info.currency))
    }

    var body: some View {
        switch onEnum(of: content) {
        case .metric(let m): metric(m.metric)
        case .chart(let c): ChartBody(chart: c, info: info, compareText: compareText, colours: colours, dark: dark, value: value) { i, s in pick(i, s) }
        case .barRows(let b): barRows(b)
        case .funnel(let f): funnel(f)
        case .table(let t): table(t)
        case .editableTable: EmptyView()
        case .text(let t): MarkdownView(markdown: t.markdown, links: MarkdownLinks())
        case .empty:
            if followsRange, let w = info.window {
                Text(verbatim: DT.format("kernel.dashboards.noDataBetween", DashFormat.window(DayWindow(from: w.from, to: w.from)), DashFormat.window(DayWindow(from: w.to, to: w.to))))
                    .font(.subheadline).foregroundStyle(.secondary)
            } else {
                Text("kernel.dashboards.noData").font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }

    private func pick(_ index: Int, _ series: Int) {
        guard canDrill, let t = DashboardBlocks.shared.pick(content: content, index: Int32(index), seriesIndex: Int32(series)) else { return }
        actions.drill(t)
    }

    private func metric(_ m: MetricView) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: value(m.value?.doubleValue)).font(.title.weight(.semibold)).monospacedDigit()
            if let delta = m.delta?.doubleValue {
                let up = delta >= 0
                Label {
                    Text(verbatim: delta.formatted(.percent.precision(.fractionLength(0...1))))
                } icon: { Image(systemName: up ? "arrow.up.right" : "arrow.down.right") }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
            }
            if let previous = m.previous?.doubleValue {
                Text(verbatim: DT.format("kernel.dashboards.previousValue", value(previous))).font(.caption).foregroundStyle(.secondary)
            }
            if let target = m.target?.doubleValue {
                Text(verbatim: DT.format("kernel.dashboards.targetOf", value(m.value?.doubleValue), value(target))).font(.caption).foregroundStyle(.secondary)
                ProgressView(value: m.progress?.doubleValue ?? 0).tint(LiaisonColor.accent)
            }
            if m.sparkline.count > 1 {
                Chart(Array(m.sparkline.enumerated()), id: \.offset) { i, v in
                    LineMark(x: .value("i", i), y: .value("v", (v as? KotlinDouble)?.doubleValue ?? 0))
                        .foregroundStyle(LiaisonColor.accent)
                }
                .chartXAxis(.hidden).chartYAxis(.hidden)
                .frame(height: 36)
                .accessibilityHidden(true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func barRows(_ b: BlockContentBarRows) -> some View {
        let total = max(b.total, 1)
        return VStack(alignment: .leading, spacing: 8) {
            if b.pipeline {
                GeometryReader { geo in
                    HStack(spacing: 2) {
                        ForEach(Array(b.rows.enumerated()), id: \.offset) { i, r in
                            Rectangle().fill(DashColour.colour(r.ownColour, slot: r.label, scope: colours, dark: dark))
                                .frame(width: max(2, geo.size.width * r.value / total))
                                .onTapGesture { pick(i, 0) }
                        }
                    }
                }
                .frame(height: 14)
                .clipShape(Capsule())
            }
            ForEach(Array(b.rows.enumerated()), id: \.offset) { i, r in
                Button { pick(i, 0) } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack {
                            Circle().fill(DashColour.colour(r.ownColour, slot: r.label, scope: colours, dark: dark)).frame(width: 8, height: 8)
                            Text(verbatim: r.label).font(.subheadline).foregroundStyle(.primary)
                            Spacer()
                            Text(verbatim: value(r.value)).font(.subheadline).monospacedDigit().foregroundStyle(.secondary)
                        }
                        if !b.pipeline {
                            GeometryReader { geo in
                                Capsule().fill(DashColour.colour(r.ownColour, slot: r.label, scope: colours, dark: dark))
                                    .frame(width: max(2, geo.size.width * r.value / total))
                            }
                            .frame(height: 6)
                        }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityHint(Text(verbatim: DT.format("kernel.dashboards.drillShowFor", r.label)))
            }
        }
    }

    private func funnel(_ f: BlockContentFunnel) -> some View {
        let top = max(f.stages.first?.value ?? 1, 1)
        return VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(f.stages.enumerated()), id: \.offset) { i, s in
                Button { pick(i, 0) } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack {
                            Text(verbatim: s.label).font(.subheadline).foregroundStyle(.primary)
                            Spacer()
                            Text(verbatim: value(s.value)).font(.subheadline).monospacedDigit().foregroundStyle(.secondary)
                        }
                        GeometryReader { geo in
                            Capsule().fill(DashColour.colour(nil, slot: f.stages.first?.label ?? "", scope: colours, dark: dark))
                                .frame(width: max(2, geo.size.width * s.value / top))
                        }
                        .frame(height: 8)
                        if let c = s.conversion?.doubleValue {
                            Text(verbatim: DT.format("kernel.dashboards.funnelConversion", c.formatted(.percent.precision(.fractionLength(0...1)))))
                                .font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func table(_ t: BlockContentTable) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                GridRow {
                    ForEach(t.columns, id: \.field) { c in Text(verbatim: c.label).font(.caption.weight(.semibold)).foregroundStyle(.secondary) }
                }
                Divider()
                ForEach(0..<Int(SwiftDashboards.shared.rowCount(table: t)), id: \.self) { i in
                    GridRow {
                        ForEach(t.columns, id: \.field) { c in
                            Text(verbatim: DashFormat.value(SwiftDashboards.shared.tableValue(table: t, index: Int32(i), field: c.field, format: c.format, currency: info.currency)))
                                .font(.subheadline).lineLimit(1)
                        }
                    }
                    .contentShape(Rectangle())
                    .onTapGesture {
                        if let link = t.links[safe: i] as? RecordLink { actions.openLink(link) } else { pick(i, 0) }
                    }
                }
            }
        }
    }
}

/// A chart drawn with Swift Charts (D23): bars (stacked or grouped, horizontal), lines, areas,
/// combos and pies; the comparison series lighter, today's place dotted ("Today, still
/// counting"), a right-axis series named so, the headline figures and the total.
struct ChartBody: View {
    let chart: BlockContentChart
    let info: BlockInfo
    let compareText: String
    let colours: ColourScope
    let dark: Bool
    let value: (Double?) -> String
    let onPick: (Int, Int) -> Void

    private struct Point: Identifiable {
        let id: String
        let place: Int
        let label: String
        let series: String
        let seriesIndex: Int
        let value: Double
        let previous: Bool
        let line: Bool
        let colour: Color
    }

    private var current: [ChartSeries] { chart.series.filter { !$0.previous } }

    private func colour(_ s: ChartSeries, place: Int) -> Color {
        if let own = s.placeColours?[safe: place] as? String { return DashColour.colour(own, slot: s.name, scope: colours, dark: dark) }
        return DashColour.colour(s.ownColour, slot: s.name, scope: colours, dark: dark)
    }

    private var points: [Point] {
        var out: [Point] = []
        for (si, s) in chart.series.enumerated() {
            // A horizontal bar chart draws the current figures only (no line across categories).
            if s.previous && chart.horizontal { continue }
            let ci = current.firstIndex { $0.name == s.name } ?? 0
            for (i, raw) in s.values.enumerated() {
                guard let v = (raw as? KotlinDouble)?.doubleValue else { continue }
                let label = chart.labels[safe: i] ?? ""
                let c = colour(current.first { $0.name == s.name } ?? s, place: i)
                out.append(Point(id: "\(si)-\(i)", place: i, label: DashFormat.axis(label), series: s.name, seriesIndex: ci, value: v,
                                 previous: s.previous, line: s.asLine || chart.kind == .line || chart.kind == .area, colour: s.previous ? c.opacity(0.35) : c))
            }
        }
        return out
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !chart.headline.isEmpty {
                HStack(spacing: 16) {
                    ForEach(chart.headline, id: \.key) { h in
                        VStack(alignment: .leading) {
                            Text(verbatim: h.label).font(.caption).foregroundStyle(.secondary)
                            Text(verbatim: value(h.value?.doubleValue)).font(.title3.weight(.semibold)).monospacedDigit()
                        }
                    }
                }
            }
            if chart.kind == .pie { pie } else { cartesian }
            legend
            if chart.inProgressIndex != nil { Text("kernel.dashboards.chartInProgress").font(.caption2).foregroundStyle(.secondary) }
            ForEach(Array(chart.layerFailures.enumerated()), id: \.offset) { _, f in
                Text(verbatim: DT.format("kernel.dashboards.layerFailed", (f.first as String?) ?? "", (f.second as BlockFailure?).map(DashFormat.failure) ?? ""))
                    .font(.caption2).foregroundStyle(.secondary)
            }
        }
    }

    /// What VoiceOver reads for one mark: its category, then its series only when the legend names
    /// series (a lone series' name is the map's field), then the comparison it belongs to.
    private func spoken(_ p: Point) -> String {
        Self.markLabel(category: p.label, series: p.series, namesSeries: DashboardBlocks.shared.namesSeries(content: chart),
                       previous: p.previous ? DT.format("kernel.dashboards.chartVs", compareText) : nil)
    }

    nonisolated static func markLabel(category: String, series: String, namesSeries: Bool, previous: String?) -> String {
        ([category] + (namesSeries ? [series] : []) + (previous.map { [$0] } ?? [])).joined(separator: ", ")
    }

    private var cartesian: some View {
        let pts = points
        let inProgress = chart.inProgressIndex.map { Int($0.int32Value) }
        return Chart(pts) { p in
            if p.line || p.previous {
                LineMark(x: .value("x", p.label), y: .value("y", p.value), series: .value("s", p.series + (p.previous ? "·" : "")))
                    .foregroundStyle(p.colour)
                    .lineStyle(StrokeStyle(lineWidth: 2, dash: p.previous ? [4, 3] : []))
                    .accessibilityLabel(Text(verbatim: spoken(p)))
                    .accessibilityValue(Text(verbatim: value(p.value)))
                if chart.kind == .area && !p.previous {
                    AreaMark(x: .value("x", p.label), y: .value("y", p.value), stacking: chart.stacked ? .standard : .unstacked)
                        .foregroundStyle(p.colour.opacity(0.25))
                        .accessibilityHidden(true)
                }
            } else if chart.horizontal {
                BarMark(x: .value("y", p.value), y: .value("x", p.label), stacking: chart.stacked ? .standard : .unstacked)
                    .foregroundStyle(p.colour)
                    .position(by: .value("s", chart.stacked ? "" : p.series + (p.previous ? "·" : "")))
                    .accessibilityLabel(Text(verbatim: spoken(p)))
                    .accessibilityValue(Text(verbatim: value(p.value)))
            } else {
                BarMark(x: .value("x", p.label), y: .value("y", p.value), stacking: chart.stacked ? .standard : .unstacked)
                    .foregroundStyle(p.colour)
                    .opacity(p.place == inProgress ? 0.55 : 1)
                    .position(by: .value("s", chart.stacked ? "" : p.series + (p.previous ? "·" : "")))
                    .accessibilityLabel(Text(verbatim: spoken(p)))
                    .accessibilityValue(Text(verbatim: value(p.value)))
            }
        }
        .chartLegend(.hidden)
        .chartYAxis {
            AxisMarks { v in
                AxisGridLine()
                AxisValueLabel { if let d = v.as(Double.self) { Text(verbatim: value(d)) } }
            }
        }
        .chartOverlay { proxy in
            GeometryReader { geo in
                Rectangle().fill(.clear).contentShape(Rectangle())
                    .onTapGesture { location in
                        guard let plot = proxy.plotFrame else { return }
                        let x = location.x - geo[plot].origin.x
                        let y = location.y - geo[plot].origin.y
                        let label: String? = chart.horizontal ? proxy.value(atY: y) : proxy.value(atX: x)
                        if let label, let i = pts.first(where: { $0.label == label })?.place { onPick(i, 0) }
                    }
            }
        }
        .frame(height: 180)
        .accessibilityLabel(Text(verbatim: DashboardBlocks.shared.namesSeries(content: chart)
                ? current.map(\.name).joined(separator: ", ")
                : chart.labels.map { DashFormat.axis($0) }.joined(separator: ", ")))
    }

    private var pie: some View {
        let s = chart.series.first
        let values = (s?.values ?? []).enumerated().compactMap { i, v -> (Int, String, Double)? in
            guard let d = (v as? KotlinDouble)?.doubleValue, d > 0 else { return nil }
            return (i, chart.labels[safe: i] ?? "", d)
        }
        return Chart(values, id: \.0) { item in
            SectorMark(angle: .value("v", item.2), innerRadius: .ratio(0.55), angularInset: 1)
                .foregroundStyle(DashColour.colour(s?.placeColours?[safe: item.0] as? String, slot: item.1, scope: colours, dark: dark))
        }
        .chartLegend(.hidden)
        .frame(height: 180)
    }

    private var legend: some View {
        let total = chart.total
        return VStack(alignment: .leading, spacing: 4) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { legendItems }
                VStack(alignment: .leading, spacing: 4) { legendItems }
            }
            Text(verbatim: DT.format("kernel.dashboards.chartTotal", value(total))).font(.caption).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private var legendItems: some View {
        if chart.kind == .pie {
            ForEach(Array(chart.labels.enumerated()), id: \.offset) { i, l in
                legendItem(DashFormat.axis(l), DashColour.colour(nil, slot: l, scope: colours, dark: dark))
                    .onTapGesture { onPick(i, 0) }
            }
        } else {
            // A lone series is the chart itself: its name is the map's field, never shown (web parity).
            if DashboardBlocks.shared.namesSeries(content: chart) {
                ForEach(Array(current.enumerated()), id: \.offset) { _, s in
                    legendItem(s.rightAxis ? DT.format("kernel.dashboards.chartRightAxis", s.name) : s.name, colour(s, place: -1))
                }
            }
            if chart.series.contains(where: \.previous) {
                legendItem(DT.format("kernel.dashboards.chartVs", compareText), .secondary.opacity(0.4))
            }
        }
    }

    private func legendItem(_ text: String, _ colour: Color) -> some View {
        HStack(spacing: 4) {
            RoundedRectangle(cornerRadius: 2).fill(colour).frame(width: 10, height: 10)
            Text(verbatim: text).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
    }
}
