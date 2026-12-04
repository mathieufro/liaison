// SPDX-License-Identifier: FSL-1.1-ALv2
import QuickLook
import SwiftUI
@preconcurrency import LiaisonCore

/// One dashboard for the signed-in server, with a link's range (`?range=&from=&to=&compare=`).
struct DashboardDestination: View {
    let app: AppModel
    let dashboardId: String
    let rangeQuery: String?
    @State private var model: DashboardModel?

    var body: some View {
        ZStack {
            if let model, let service = app.client?.dashboards {
                DashboardScreen(app: app, service: service, model: model)
            } else {
                ProgressView()
            }
        }
        .task(id: app.current) {
            model?.stop()
            guard let service = app.client?.dashboards else { return }
            let made = DashboardModel(
                service: service, dashboardId: dashboardId, link: SwiftDashboards.shared.linkChoice(rangeQuery: rangeQuery),
                offline: { [app] in app.isOffline })
            model = made
            await made.start()
        }
        .onChange(of: app.isOffline) { _, offline in if !offline { Task { await model?.retry() } } }
        .onDisappear { model?.stop() }
    }
}

/// A pushed drill: the block and what was picked on it.
struct DrillRequest: Hashable, Identifiable {
    let blockId: String
    let title: String
    var category: String?
    var series: String?
    var layer: String?
    var row: Int?

    var id: String { "\(blockId)|\(category ?? "")|\(series ?? "")|\(layer ?? "")|\(row ?? -1)" }
    var target: DrillTarget { DrillTarget(category: category, series: series, layer: layer, row: row.map { KotlinInt(int: Int32($0)) }) }

    init(blockId: String, title: String, target: DrillTarget) {
        self.blockId = blockId
        self.title = title
        category = target.category
        series = target.series
        layer = target.layer
        row = target.row.map { Int($0.int32Value) }
    }
}

/// A made file: shared through the system share sheet or opened in Quick Look.
struct DashExportedFile: Identifiable {
    let url: URL
    var id: String { url.path }
}

/// One dashboard on a phone (charter tab:kernel:dashboard): the title, the range chip and the
/// filter chips in a horizontally scrolling bar, then every block full width in spec order,
/// each with its own state. No layout, filter or title editing (D22): people who may edit see
/// the calm "Edit on desktop or web" row from More. On a tablet the blocks keep the web's
/// grid (`blockGrid`).
struct DashboardScreen: View {
    let app: AppModel
    let service: DashboardsService
    @Bindable var model: DashboardModel
    @State private var rangeSheet = false
    @State private var filterSheet: FilterDef?
    @State private var sharing = false
    @State private var sendRegularly = false
    @State private var confirmDelete = false
    @State private var editRow = false
    @State private var drill: DrillRequest?
    @State private var file: DashExportedFile?
    @State private var preview: URL?
    /// The block grid's width, for its column count and cell widths.
    @State private var gridWidth: CGFloat = 0
    @State private var colours = ColourScope()
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        content
            .navigationTitle(Text(verbatim: model.open.value?.view.title ?? DT.text("kernel.nav.dashboards")))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { if let open = model.open.value { ToolbarItem(placement: .primaryAction) { moreMenu(open) } } }
            .dashNotice($model.notice)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(DashIds.dashboard)
            .navigationDestination(item: $drill) { req in
                if let open = model.open.value {
                    DrillScreen(app: app, model: DrillModel(service: service, dashboard: open, blockId: req.blockId, target: req.target), title: req.title)
                }
            }
            .sheet(isPresented: $rangeSheet) {
                if let open = model.open.value {
                    RangeSheet(open: open, onChoice: { model.setChoice($0); rangeSheet = false }, onReset: { model.resetRange(); rangeSheet = false })
                }
            }
            .sheet(item: $filterSheet) { def in
                if let open = model.open.value {
                    FilterSheet(def: def, filters: open.filters, options: { await model.filterOptions(def.id, query: $0) }) {
                        model.setFilters($0)
                        filterSheet = nil
                    }
                }
            }
            .sheet(isPresented: $sendRegularly) { SendRegularlySheet(title: model.open.value?.view.title ?? "") { sendRegularly = false; app.selectedTab = .threads } }
            .shareSheet(isPresented: $sharing) {
                DashboardShare(
                    service: service, resource: .dashboard, id: model.dashboardId,
                    title: DT.format("kernel.dashboards.sharing.title", model.open.value?.view.title ?? ""),
                    link: "\(service.origin)/dashboard/\(model.dashboardId)", offline: app.isOffline, selfId: service.selfId) { sharing = false }
            }
            .sheet(item: $file) { f in DashExportedSheet(file: f) { preview = f.url } }
            .quickLookPreview($preview)
            .alert(Text(verbatim: DT.format("native.dashboards.deleteDashboardTitle", model.open.value?.view.title ?? "")), isPresented: $confirmDelete) {
                Button("native.dashboards.deleteDashboard", role: .destructive) {
                    Task { if await model.delete() { popSelf() } }
                }
                .accessibilityIdentifier(DashIds.delete + ".confirm")
                Button("kernel.dashboards.customCancel", role: .cancel) {}
            } message: {
                Text("native.dashboards.deleteDashboardBody")
            }
    }

    private func popSelf() {
        var path = app.path(for: .work)
        if !path.isEmpty { path.removeLast() }
        app.setPath(path, for: .work)
    }

    @ViewBuilder
    private var content: some View {
        let loaded = model.open
        if loaded.problem == .gone {
            ContentUnavailableView("kernel.dashboards.notFound", systemImage: "square.dashed").accessibilityIdentifier(DashIds.dashboardGone)
        } else if let open = loaded.value {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    RangeFilterBar(open: open, offline: app.isOffline, onRange: { rangeSheet = true }, onFilter: { filterSheet = $0 },
                                   onResetFilters: { model.setFilters(open.filters.reset()) })
                    if editRow && open.view.canEdit { EditOnWebRow().padding(.horizontal, 16) }
                    if open.blocks.isEmpty {
                        ContentUnavailableView("kernel.dashboards.emptyTitle", systemImage: "rectangle.3.group", description: Text("kernel.dashboards.emptyHint"))
                            .accessibilityElement(children: .contain)
                            .accessibilityIdentifier(DashIds.dashboardEmpty)
                    }
                    blockGrid(open)
                }
                .padding(.vertical, 8)
            }
            .background(Color(.systemGroupedBackground))
            .refreshable { model.refreshAll() }
        } else if loaded.problem != nil {
            ErrorState(title: "kernel.dashboards.loadFailed", id: DashIds.dashboardFailed) { Task { await model.retry() } }
        } else {
            VStack(spacing: 12) { ForEach(0..<4, id: \.self) { _ in BlockSkeleton() } }.padding(16)
        }
    }

    /// The blocks: one column on a phone; on a tablet the web's grid at this panel's width
    /// (`DashboardBlocks.gridRows`: a block spans its width, one that does not fit starts a row).
    @ViewBuilder
    private func blockGrid(_ open: OpenDashboard) -> some View {
        let columns = sizeClass == .regular ? Int(DashboardBlocks.shared.gridColumns(width: Double(gridWidth))) : 1
        let rows = DashboardBlocks.shared.gridRows(blocks: open.blocks, columns: Int32(columns))
        LazyVStack(alignment: .leading, spacing: 12) {
            ForEach(rows, id: \.first?.block.id) { row in
                HStack(alignment: .top, spacing: DashGrid.spacing) {
                    ForEach(row, id: \.block.id) { cell in
                        blockCard(cell.block, open)
                            .frame(width: DashGrid.width(span: Int(cell.span), columns: columns, total: gridWidth))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { gridWidth = $0 }
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(DashIds.grid(columns))
    }

    private func blockCard(_ b: CreateDashboardDataSpecBlocksItem, _ open: OpenDashboard) -> some View {
        let editable = DashboardBlocks.shared.editableTableOf(block: b)
        return BlockCard(
            block: b, slot: model.blocks[b.id] ?? BlockSlot(),
            followsRange: DashboardBlocks.shared.followsRange(block: b, blockTimeRange: open.view.blockTimeRange),
            compareText: DashFormat.compare(open.choice.compare),
            canDrill: editable == nil && b.type != .text,
            colours: colours,
            actions: BlockActions(
                drill: { drill = DrillRequest(blockId: b.id, title: b.title, target: $0) },
                refresh: { model.refreshBlock(b.id) },
                export: { rows in Task { if let url = await model.export(rows ? .rows(blockId: b.id) : .data(blockId: b.id)) { file = DashExportedFile(url: url) } } },
                openLink: openRecord),
            editable: editable.map { e in AnyView(EmbeddedTable(app: app, service: service, tableId: e.tableId, columns: e.columns, staleAfterDays: e.staleAfterDays?.intValue)) })
    }

    /// A record a row links to: an app's entity through the detail dispatcher, a web path
    /// through the router on this server (anything without a screen opens on the web).
    private func openRecord(_ link: RecordLink) {
        switch onEnum(of: link) {
        case .entity(let e): app.push(.detail(app: e.app, entity: e.entityType, entityId: e.id, orderId: nil), on: .work)
        case .path(let p): app.open(link: service.origin + p.href)
        }
    }

    private func moreMenu(_ open: OpenDashboard) -> some View {
        Menu {
            Button { model.refreshAll() } label: { Label("kernel.dashboards.refreshAll", systemImage: "arrow.clockwise") }
                .accessibilityIdentifier(DashIds.refreshAll)
            if open.view.canShare {
                Button { if app.isOffline { model.notice = .offline } else { sharing = true } } label: { Label("kernel.dashboards.share", systemImage: "person.2") }
                    .accessibilityIdentifier(DashIds.share)
            }
            Button {
                Task { if let url = await model.export(.pdf) { file = DashExportedFile(url: url) } }
            } label: { Label("kernel.dashboards.exportPdf", systemImage: "arrow.down.doc") }
                .accessibilityIdentifier(DashIds.pdf)
            Button {
                Task { if let id = await model.duplicate() { app.push(.dashboard(id: id, rangeQuery: nil), on: .work) } }
            } label: { Label("kernel.dashboards.duplicateDashboard", systemImage: "plus.square.on.square") }
                .accessibilityIdentifier(DashIds.duplicate)
            Button { app.push(.dashboardVersions(id: model.dashboardId, canEdit: open.view.canEdit), on: .work) } label: {
                Label("kernel.dashboards.historyMenu", systemImage: "clock.arrow.circlepath")
            }
            .accessibilityIdentifier(DashIds.history)
            Button { sendRegularly = true } label: { Label("kernel.dashboards.sendRegularly", systemImage: "calendar.badge.clock") }
                .accessibilityIdentifier(DashIds.sendRegularly)
            if open.view.canEdit {
                Button { editRow = true } label: { Label("native.dashboards.editOnWeb", systemImage: "desktopcomputer") }
                    .accessibilityIdentifier(DashIds.editOnWeb + ".menu")
            }
            if open.view.canDelete {
                Button(role: .destructive) { confirmDelete = true } label: { Label("native.dashboards.deleteDashboard", systemImage: "trash") }
                    .accessibilityIdentifier(DashIds.delete)
            }
        } label: {
            Image(systemName: "ellipsis.circle").accessibilityLabel(Text("kernel.dashboards.moreMenu"))
        }
        .accessibilityIdentifier(DashIds.more)
    }
}

/// The calm row people who may edit see: the layout, filters, title and restore are on the web.
struct EditOnWebRow: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label("native.dashboards.editOnWeb", systemImage: "desktopcomputer").font(.subheadline.weight(.semibold))
            Text("native.dashboards.editOnWebHint").font(.footnote).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(DashIds.editOnWeb)
    }
}

/// The range chip and one chip per filter, scrolling sideways under the title.
struct RangeFilterBar: View {
    let open: OpenDashboard
    let offline: Bool
    let onRange: () -> Void
    let onFilter: (FilterDef) -> Void
    let onResetFilters: () -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip(DashFormat.range(open.choice), systemImage: "calendar", active: open.rangeChanged, id: DashIds.rangeChip, action: onRange)
                ForEach(open.filters.defs, id: \.id) { def in
                    chip(label(def), systemImage: "line.3.horizontal.decrease", active: !open.filters.of(id: def.id).isEmpty,
                         id: DashIds.filter(def.id)) { onFilter(def) }
                }
                if open.filters.changed {
                    Button("kernel.dashboards.filtersReset", action: onResetFilters)
                        .font(.subheadline)
                        .disabled(offline)
                        .accessibilityIdentifier(DashIds.filtersReset)
                }
            }
            .padding(.horizontal, 16)
        }
    }

    private func label(_ def: FilterDef) -> String {
        let values = open.filters.of(id: def.id)
        return "\(def.label): " + (values.isEmpty ? DT.text("kernel.dashboards.filterAll") : values.joined(separator: ", "))
    }

    private func chip(_ text: String, systemImage: String, active: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label { Text(verbatim: text).lineLimit(1) } icon: { Image(systemName: systemImage) }
                .font(.subheadline)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(active ? AnyShapeStyle(LiaisonColor.accent.opacity(0.15)) : AnyShapeStyle(.quaternary.opacity(0.6)), in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(offline)
        .accessibilityIdentifier(id)
    }
}

/// Period and Compare to, Custom range with two days, Back to the dashboard's default.
struct RangeSheet: View {
    let open: OpenDashboard
    let onChoice: (RangeChoice) -> Void
    let onReset: () -> Void
    @State private var custom = false
    @State private var from = Date()
    @State private var to = Date()
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section("kernel.dashboards.rangePeriod") {
                    ForEach(TimePreset.companion.PICKER, id: \.wire) { p in
                        Button {
                            if p == .custom { custom = true } else { onChoice(RangeChoice(timeRange: TimeRange(preset: p, from: nil, to: nil), compare: open.choice.compare)) }
                        } label: { row(DashFormat.preset(p), on: open.choice.timeRange.preset == p) }
                        .accessibilityIdentifier(DashIds.preset(p.wire))
                    }
                    if custom {
                        DatePicker("kernel.dashboards.customFrom", selection: $from, displayedComponents: .date)
                        DatePicker("kernel.dashboards.customTo", selection: $to, displayedComponents: .date)
                        if from > to { Text("kernel.dashboards.customInvalid").font(.footnote).foregroundStyle(.secondary) }
                        Button("kernel.dashboards.customApply") {
                            onChoice(RangeChoice(timeRange: TimeRange.companion.custom(from: Self.day(from), to: Self.day(to)), compare: open.choice.compare))
                        }
                        .disabled(from > to)
                    }
                }
                Section("kernel.dashboards.rangeCompare") {
                    ForEach([CompareMode.previousPeriod, .lastYear, CompareMode.none], id: \.wire) { c in
                        Button { onChoice(RangeChoice(timeRange: open.choice.timeRange, compare: c)) } label: {
                            row(DashFormat.compare(c), on: open.choice.compare == c)
                        }
                        .accessibilityIdentifier(DashIds.compare(c.wire))
                    }
                }
                if open.rangeChanged {
                    Section {
                        Button("kernel.dashboards.rangeReset", action: onReset).accessibilityIdentifier(DashIds.rangeReset)
                    }
                }
            }
            .navigationTitle(Text("kernel.dashboards.rangePeriod"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("kernel.dashboards.customCancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(DashIds.rangeSheet)
        .onAppear {
            let tr = open.choice.timeRange
            if tr.preset == .custom, let f = tr.from.flatMap(Self.date), let t = tr.to.flatMap(Self.date) { from = f; to = t; custom = true }
        }
    }

    private func row(_ text: String, on: Bool) -> some View {
        HStack {
            Text(verbatim: text).foregroundStyle(.primary)
            Spacer()
            if on { Image(systemName: "checkmark").foregroundStyle(LiaisonColor.accent) }
        }
    }

    static func day(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
    }

    static func date(_ s: String) -> Date? {
        guard let c = CivilDate_.companion.parse(s: s) else { return nil }
        return Calendar.current.date(from: DateComponents(year: Int(c.y), month: Int(c.m), day: Int(c.d)))
    }
}

/// One filter: its values (searched on the server, the first 200), one or several, or a text.
struct FilterSheet: View {
    let def: FilterDef
    let filters: FilterState
    let options: (String?) async -> FilterOptions
    let onApply: (FilterState) -> Void
    @State private var query = ""
    @State private var found: FilterOptions?
    @State private var chosen: [String] = []
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if def.kind == .text {
                    TextField("kernel.dashboards.filterTypeText", text: Binding(get: { chosen.first ?? "" }, set: { chosen = [$0] }))
                        .accessibilityIdentifier(DashIds.filterSearch)
                } else {
                    Button { chosen = [] } label: { check(DT.text("kernel.dashboards.filterAll"), on: chosen.isEmpty) }
                    if let found {
                        if found.failed {
                            Text("kernel.dashboards.filterOptionsFailed").foregroundStyle(.secondary)
                        } else if found.values.isEmpty {
                            Text("kernel.dashboards.filterNoMatch").foregroundStyle(.secondary)
                        }
                        ForEach(found.values, id: \.self) { v in
                            Button { pick(v) } label: { check(v, on: chosen.contains(v)) }
                                .accessibilityIdentifier(DashIds.filterOption(v))
                        }
                        if found.truncated { Text("kernel.dashboards.filterTruncatedSearch").font(.footnote).foregroundStyle(.secondary) }
                    } else {
                        Text("kernel.dashboards.filterLoading").foregroundStyle(.secondary)
                    }
                }
            }
            .searchable(text: $query, prompt: Text(verbatim: DT.format("kernel.dashboards.filterSearch", def.label)))
            .navigationTitle(Text(verbatim: def.label))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("kernel.dashboards.customCancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("kernel.dashboards.customApply") { onApply(filters.set(id: def.id, chosen: chosen)) }
                }
            }
            .task(id: query) {
                guard def.kind != .text else { return }
                if !query.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
                guard !Task.isCancelled else { return }
                found = await options(query.isEmpty ? nil : query)
            }
        }
        .presentationDetents([.medium, .large])
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(DashIds.filterSheet)
        .onAppear { chosen = filters.of(id: def.id) }
    }

    private func pick(_ v: String) {
        if def.kind == .multi {
            chosen = chosen.contains(v) ? chosen.filter { $0 != v } : chosen + [v]
        } else {
            chosen = [v]
        }
    }

    private func check(_ text: String, on: Bool) -> some View {
        HStack {
            Text(verbatim: text).foregroundStyle(.primary)
            Spacer()
            if on { Image(systemName: "checkmark").foregroundStyle(LiaisonColor.accent) }
        }
    }
}

/// Send regularly…: the agent sets it up as a routine; the sheet gives the web's example.
struct SendRegularlySheet: View {
    let title: String
    let onAskAgent: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("kernel.dashboards.sendRegularly").font(.headline)
            Text("kernel.dashboards.sendRegularlyHint").foregroundStyle(.secondary)
            Text(verbatim: DT.format("kernel.dashboards.sendRegularlyExample", title)).italic()
            PrimaryButton(title: "native.dashboards.askAgent", id: DashIds.askAgent, action: onAskAgent)
        }
        .padding(20)
        .presentationDetents([.medium])
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(DashIds.sendRegularly + ".sheet")
    }
}

/// The shared share sheet over one dashboard or table (PUT replaces the sharing).
struct DashboardShare: View {
    let service: DashboardsService
    let resource: ShareResource
    let id: String
    let title: String
    let link: String
    let offline: Bool
    let selfId: String?
    let onClose: () -> Void
    @State private var model: ShareSheetModel?

    var body: some View {
        ZStack {
            if let model {
                ShareSheetView(title: title, model: model, offline: offline, selfId: selfId, copyLink: { UIPasteboard.general.string = link }, onClose: onClose)
            } else {
                ProgressView()
            }
        }
        .task { if model == nil { model = ShareSheetModel(service: service.sharing, resource: resource, id: id) } }
    }
}

/// A made file: Share (the system share sheet) or Open (Quick Look).
struct DashExportedSheet: View {
    let file: DashExportedFile
    let onOpen: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label { Text(verbatim: file.url.lastPathComponent) } icon: { Image(systemName: "doc") }.font(.headline)
            HStack(spacing: 12) {
                SecondaryButton(title: "native.projects.open", id: "dashboards.file.open", action: onOpen)
                ShareLink(item: file.url) { Label("native.projects.share", systemImage: "square.and.arrow.up") }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("dashboards.file.share")
            }
        }
        .padding(20)
        .presentationDetents([.height(180)])
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("dashboards.file")
    }
}

// ---- drill -------------------------------------------------------------------------------

/// The rows behind a block or a figure, paged, with Open on linked records.
struct DrillScreen: View {
    let app: AppModel
    @State var model: DrillModel
    let title: String

    var body: some View {
        content
            .navigationTitle(Text(verbatim: DT.format("kernel.dashboards.drillTitle", title)))
            .navigationBarTitleDisplayMode(.inline)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(DashIds.drill)
            .task { if model.page.value == nil { await model.load() } }
    }

    @ViewBuilder
    private var content: some View {
        let loaded = model.page
        if let page = loaded.value {
            List {
                if let f = page.failure { Text(verbatim: DashFormat.failure(f)).foregroundStyle(.secondary) }
                let count = Int(SwiftDashboards.shared.drillRowCount(page: page))
                if count == 0 && page.failure == nil { Text("kernel.dashboards.drillEmpty").foregroundStyle(.secondary) }
                ForEach(0..<count, id: \.self) { i in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: DT.format("kernel.dashboards.drillRow", String(Int(page.offset) + i + 1))).font(.caption).foregroundStyle(.secondary)
                        ForEach(page.columns, id: \.field) { c in
                            LabeledContent {
                                Text(verbatim: DashFormat.value(SwiftDashboards.shared.drillValue(page: page, index: Int32(i), field: c.field, format: c.format)))
                            } label: { Text(verbatim: c.label) }
                        }
                        if let link = page.links[safe: i] as? RecordLink {
                            Button("kernel.dashboards.drillOpen") { open(link) }.font(.subheadline)
                        }
                    }
                    .accessibilityIdentifier(DashIds.drillRow(i))
                }
                if page.truncated { Text("kernel.dashboards.drillTruncated").font(.footnote).foregroundStyle(.secondary) }
                Section {
                    HStack {
                        Button("kernel.dashboards.drillPrevious") { Task { await model.previous() } }
                            .disabled(!page.hasPrevious).accessibilityIdentifier(DashIds.drillPrevious)
                        Spacer()
                        if let r = page.range { Text(verbatim: Self.rangeText(r)).font(.caption).foregroundStyle(.secondary) }
                        Spacer()
                        Button("kernel.dashboards.drillNext") { Task { await model.next() } }
                            .disabled(page.nextOffset == nil).accessibilityIdentifier(DashIds.drillNext)
                    }
                    .buttonStyle(.borderless)
                }
            }
        } else if loaded.problem != nil {
            ErrorState(title: "kernel.dashboards.blockSourceError", id: "dashboards.drill.failed") { Task { await model.load() } }
        } else {
            ProgressView()
        }
    }

    private func open(_ link: RecordLink) {
        switch onEnum(of: link) {
        case .entity(let e): app.push(.detail(app: e.app, entity: e.entityType, entityId: e.id, orderId: nil), on: .work)
        case .path(let p): app.open(link: (app.client?.dashboards.origin ?? "") + p.href)
        }
    }

    /// "1 to 50 of 120".
    static func rangeText(_ r: KotlinTriple<KotlinLong, KotlinLong, KotlinLong>) -> String {
        let from = r.first?.int64Value ?? 0
        let to = r.second?.int64Value ?? 0
        let total = r.third?.int64Value ?? 0
        return DT.format("kernel.dashboards.drillRange", String(from), String(to), String(total))
    }
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}

// ---- versions ------------------------------------------------------------------------------

/// Version history, read-only (Restore is an edit: on the web, D26).
struct VersionsDestination: View {
    let app: AppModel
    let dashboardId: String
    let canEdit: Bool
    @State private var model: VersionsModel?

    var body: some View {
        ZStack {
            if let model { VersionsScreen(model: model, canEdit: canEdit) } else { ProgressView() }
        }
        .navigationTitle(Text("kernel.dashboards.historyTitle"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: app.current) {
            guard let service = app.client?.dashboards else { return }
            let made = VersionsModel(service: service, dashboardId: dashboardId)
            model = made
            await made.load()
        }
    }
}

struct VersionsScreen: View {
    @Bindable var model: VersionsModel
    let canEdit: Bool

    var body: some View {
        let loaded = model.versions
        Group {
            if let list = loaded.value {
                List {
                    if canEdit { EditOnWebRow().listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16)) }
                    if list.isEmpty { Text("kernel.dashboards.historyEmpty").foregroundStyle(.secondary) }
                    ForEach(list, id: \.version) { v in versionRow(v) }
                }
            } else if loaded.problem != nil {
                ErrorState(title: "kernel.dashboards.historyFailed", id: "dashboards.versions.failed") { Task { await model.load() } }
            } else {
                ProgressView()
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(DashIds.versions)
    }

    private func versionRow(_ v: ListDashboardVersionsDataVersionsItem) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(verbatim: DT.format("kernel.dashboards.historyVersion", String(v.version))).font(.body.weight(.semibold))
                if v.current { Text("kernel.dashboards.historyCurrent").font(.caption).foregroundStyle(.secondary) }
            }
            Text(verbatim: DT.format("kernel.dashboards.historySavedBy", v.savedByName ?? "", DashFormat.ago(v.savedAt) ?? v.savedAt))
                .font(.caption).foregroundStyle(.secondary)
            Text(verbatim: v.blockCount == 1 ? DT.text("kernel.dashboards.historyBlocksOne") : DT.format("kernel.dashboards.historyBlocksMany", String(v.blockCount)))
                .font(.caption).foregroundStyle(.secondary)
            Button(model.shown[v.version] == nil ? "kernel.dashboards.historyShowBlocks" : "kernel.dashboards.historyHideBlocks") {
                Task { await model.toggle(v.version) }
            }
            .font(.subheadline)
            .buttonStyle(.borderless)
            if let shown = model.shown[v.version] {
                ForEach(Array(model.blocks(shown).enumerated()), id: \.offset) { _, title in
                    Text(verbatim: "• \(title)").font(.footnote)
                }
            }
        }
        .accessibilityIdentifier(DashIds.version(v.version))
    }
}

/// The tablet grid's cell widths: [span] of [columns] equal tracks with the gaps between them.
enum DashGrid {
    static let spacing: CGFloat = 12

    static func width(span: Int, columns: Int, total: CGFloat) -> CGFloat? {
        guard columns > 1, total > 0 else { return nil }
        let track = (total - spacing * CGFloat(columns - 1)) / CGFloat(columns)
        return max(0, track * CGFloat(span) + spacing * CGFloat(span - 1))
    }
}
