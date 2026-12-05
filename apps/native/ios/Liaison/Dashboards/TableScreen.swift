// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// One table for the signed-in server.
struct TableDestination: View {
    let app: AppModel
    let tableId: String
    @State private var model: TableModel?

    var body: some View {
        ZStack {
            if let model, let service = app.client?.dashboards {
                TableScreen(app: app, service: service, model: model)
            } else {
                ProgressView()
            }
        }
        .task(id: app.current) {
            model?.stop()
            guard let service = app.client?.dashboards else { return }
            let made = TableModel(service: service, tableId: tableId, offline: { [app] in app.isOffline })
            model = made
            await made.start()
        }
        .onChange(of: app.isOffline) { _, offline in if !offline { Task { await model?.retry() } } }
        .onDisappear { model?.stop() }
    }
}

/// An editable table block: the table's grid inside the dashboard.
struct EmbeddedTable: View {
    let app: AppModel
    let service: DashboardsService
    let tableId: String
    let columns: [String]?
    let staleAfterDays: Int?
    @State private var model: TableModel?

    var body: some View {
        Group {
            if let model {
                if let t = model.table.value {
                    TableGrid(table: t, model: model, offline: app.isOffline, columns: columns, staleAfterDays: staleAfterDays, embedded: true)
                } else if model.table.problem == .gone {
                    Text("kernel.dashboards.tables.notFound").font(.subheadline).foregroundStyle(.secondary)
                } else if model.table.problem != nil {
                    Text("kernel.dashboards.tables.loadFailed").font(.subheadline).foregroundStyle(.secondary)
                } else {
                    RoundedRectangle(cornerRadius: 8).fill(.quaternary.opacity(0.6)).frame(height: 96)
                }
            } else {
                RoundedRectangle(cornerRadius: 8).fill(.quaternary.opacity(0.6)).frame(height: 96)
            }
        }
        .task {
            guard model == nil else { return }
            let made = TableModel(service: service, tableId: tableId, offline: { [app] in app.isOffline })
            model = made
            await made.start()
        }
        .onDisappear { model?.stop() }
    }
}

/// A dashboard table (charter tab:kernel:dashboard-table): Grid / Settings / History.
struct TableScreen: View {
    enum Tab: String, CaseIterable { case grid, settings, history }

    let app: AppModel
    let service: DashboardsService
    @Bindable var model: TableModel
    @State private var tab = Tab.grid
    @State private var sharing = false

    var body: some View {
        content
            .navigationTitle(Text(verbatim: model.table.value?.name ?? DT.text("kernel.dashboards.tables.table")))
            .navigationBarTitleDisplayMode(.inline)
            .dashNotice($model.notice)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(DashIds.table)
            .shareSheet(isPresented: $sharing) {
                DashboardShare(
                    service: service, resource: .dashboardTable, id: model.tableId,
                    title: DT.format("kernel.dashboards.tables.sharingTitle", model.table.value?.name ?? ""),
                    link: "\(service.origin)/dashboard-table/\(model.tableId)", offline: app.isOffline, selfId: service.selfId) { sharing = false }
            }
    }

    @ViewBuilder
    private var content: some View {
        let loaded = model.table
        if loaded.problem == .gone {
            ContentUnavailableView("kernel.dashboards.tables.notFound", systemImage: "tablecells").accessibilityIdentifier(DashIds.tableGone)
        } else if let t = loaded.value {
            VStack(spacing: 0) {
                Picker(selection: $tab) {
                    Text("kernel.dashboards.tables.tab.grid").tag(Tab.grid)
                    Text("kernel.dashboards.tables.tab.settings").tag(Tab.settings)
                    Text("kernel.dashboards.tables.tab.history").tag(Tab.history)
                } label: { Text("kernel.dashboards.tables.table") }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .accessibilityIdentifier(DashIds.tableTabs)
                switch tab {
                case .grid:
                    ScrollView { TableGrid(table: t, model: model, offline: app.isOffline, columns: nil, staleAfterDays: nil, embedded: false) }
                        .refreshable { await model.load() }
                case .settings:
                    TableSettings(table: t, model: model, offline: app.isOffline, onShare: {
                        if app.isOffline { model.notice = .offline } else { sharing = true }
                    }, onDeleted: {
                        var path = app.path(for: .work)
                        if !path.isEmpty { path.removeLast() }
                        app.setPath(path, for: .work)
                    })
                case .history:
                    ChangesList(table: t, model: model, rowId: nil, offline: app.isOffline)
                        .task { await model.loadChanges(nil) }
                }
            }
        } else if loaded.problem != nil {
            ErrorState(title: "kernel.dashboards.tables.loadFailed", id: DashIds.tableFailed) { Task { await model.retry() } }
        } else {
            List { ForEach(0..<5, id: \.self) { _ in SkeletonRow() } }
        }
    }
}

/// What a cell tap opens.
private struct CellEdit: Identifiable {
    let row: DashTableRow
    let column: DashTableColumn
    var id: String { "\(row.id).\(column.key)" }
}

/// Why a cell is not editable here: computed, or edited on the web.
private struct LockInfo: Identifiable {
    let title: String
    let text: String
    var id: String { title + text }
}

private struct RowRef: Identifiable {
    let row: DashTableRow
    var id: String { row.id }
}

/// The grid: a frozen first column, the others scrolled sideways together, one line per row;
/// search, Previous / Next with the page and the row count, Add row for editors.
struct TableGrid: View {
    let table: DashTableInfo
    @Bindable var model: TableModel
    let offline: Bool
    let columns: [String]?
    let staleAfterDays: Int?
    let embedded: Bool
    @State private var query = ""
    @State private var editing: CellEdit?
    @State private var adding = false
    @State private var rowMenu: RowRef?
    @State private var confirmDelete: RowRef?
    @State private var historyOf: RowRef?
    @State private var lock: LockInfo?

    private static let rowHeight: CGFloat = 44
    private static let firstWidth: CGFloat = 156
    private static let cellWidth: CGFloat = 124

    private var canEdit: Bool { TableCells.shared.canEdit(t: table) }
    private var shown: [DashTableColumn] { TableCells.shared.shown(columns: table.columns, keys: columns) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(verbatim: DashFormat.rowCount(table.rowCount)).font(.caption).foregroundStyle(.secondary)
                if !canEdit {
                    Text("kernel.dashboards.tables.readOnly")
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(.quaternary, in: Capsule())
                        .accessibilityIdentifier(DashIds.tableViewOnly)
                }
                Spacer()
                if canEdit {
                    Button { adding = true } label: { Label("kernel.dashboards.tables.add", systemImage: "plus") }
                        .disabled(offline || model.saving)
                        .accessibilityIdentifier(DashIds.tableAdd)
                }
            }
            if !canEdit && !embedded { Text("kernel.dashboards.tables.forbidden").font(.footnote).foregroundStyle(.secondary) }
            TextField("kernel.dashboards.tables.search", text: $query)
                .textFieldStyle(.roundedBorder)
                .accessibilityIdentifier(DashIds.tableSearch)
            if let n = model.rowNotice { RowNoticeLine(notice: n, table: table) { model.rowNotice = nil } }
            rowsView
            HStack {
                Button("kernel.dashboards.tables.previous") { Task { await model.previous() } }
                    .disabled(!model.pages.hasPrevious).accessibilityIdentifier(DashIds.tablePrevious)
                Spacer()
                Text(verbatim: DT.format("kernel.dashboards.tables.page", String(model.pages.page))).font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button("kernel.dashboards.tables.next") { Task { await model.next() } }
                    .disabled(!model.pages.hasNext).accessibilityIdentifier(DashIds.tableNext)
            }
            .buttonStyle(.borderless)
        }
        .padding(embedded ? 0 : 16)
        .task(id: query) {
            guard query != model.pages.query else { return }
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            await model.search(String(query.prefix(100)))
        }
        .sheet(item: $editing) { e in
            CellEditorSheet(column: e.column, before: SwiftDashboards.shared.cellOf(row: e.row, key: e.column.key), people: model.people, linkTargets: { await model.linkTargets(e.column, $0) }) { value in
                editing = nil
                Task { await model.setCell(e.row, column: e.column.key, value: value) }
            }
        }
        .sheet(isPresented: $adding) {
            AddRowSheet(table: table) { cells in
                Task { if await model.addRow(cells) { adding = false } }
            }
        }
        .sheet(item: $historyOf, onDismiss: { model.closeHistory() }) { r in
            NavigationStack {
                ChangesList(table: table, model: model, rowId: r.row.id, offline: offline)
                    .navigationTitle(Text(verbatim: DT.format("kernel.dashboards.tables.historyOf", SwiftDashboards.shared.rowLabel(columns: table.columns, row: r.row))))
                    .navigationBarTitleDisplayMode(.inline)
                    .task { await model.loadChanges(r.row.id) }
            }
            .presentationDetents([.large])
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(DashIds.rowHistory + ".sheet")
        }
        .confirmationDialog(Text(verbatim: rowMenu.map { SwiftDashboards.shared.rowLabel(columns: table.columns, row: $0.row) } ?? ""),
                            isPresented: Binding(get: { rowMenu != nil }, set: { if !$0 { rowMenu = nil } }), titleVisibility: .visible, presenting: rowMenu) { r in
            Button("kernel.dashboards.tables.openHistory") { historyOf = r }.accessibilityIdentifier(DashIds.rowHistory)
            if canEdit && table.backing == nil {
                Button("kernel.dashboards.tables.deleteRow", role: .destructive) { confirmDelete = r }.accessibilityIdentifier(DashIds.rowDelete)
            }
        }
        .alert("kernel.dashboards.tables.deleteRowTitle", isPresented: Binding(get: { confirmDelete != nil }, set: { if !$0 { confirmDelete = nil } }), presenting: confirmDelete) { r in
            Button("kernel.dashboards.tables.deleteRow", role: .destructive) { Task { await model.deleteRow(r.row) } }
                .accessibilityIdentifier(DashIds.rowDelete + ".confirm")
            Button("kernel.dashboards.customCancel", role: .cancel) {}
        } message: { _ in Text("kernel.dashboards.tables.deleteRowBody") }
        .alert(Text(verbatim: lock?.title ?? ""), isPresented: Binding(get: { lock != nil }, set: { if !$0 { lock = nil } }), presenting: lock) { _ in
            Button("kernel.dashboards.tables.close", role: .cancel) {}
        } message: { l in Text(verbatim: l.text) }
    }

    @ViewBuilder
    private var rowsView: some View {
        let rows = model.pages.rows
        if rows.isEmpty && model.rowsFailed {
            ErrorState(title: "kernel.dashboards.tables.loadFailed", id: DashIds.tableFailed) { Task { await model.retry() } }
        } else if rows.isEmpty && model.rowsLoading {
            VStack(alignment: .leading) { ForEach(0..<4, id: \.self) { _ in SkeletonRow() } }
        } else if rows.isEmpty {
            Text(model.pages.query.isEmpty ? "kernel.dashboards.tables.empty" : "kernel.dashboards.tables.noResults")
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, minHeight: 80)
                .accessibilityIdentifier(DashIds.tableEmpty)
        } else if let first = shown.first {
            grid(first: first, rest: Array(shown.dropFirst()), rows: rows)
        }
    }

    private func grid(first: DashTableColumn, rest: [DashTableColumn], rows: [DashTableRow]) -> some View {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        return HStack(alignment: .top, spacing: 0) {
            // The frozen first column.
            VStack(alignment: .leading, spacing: 0) {
                header(first).frame(width: Self.firstWidth, alignment: .leading)
                ForEach(rows, id: \.id) { row in
                    HStack(spacing: 4) {
                        Button { rowMenu = RowRef(row: row) } label: { Image(systemName: "ellipsis").frame(width: 28, height: Self.rowHeight) }
                            .buttonStyle(.borderless)
                            .accessibilityLabel(Text("kernel.dashboards.tables.rowActions"))
                            .accessibilityIdentifier(DashIds.rowMenu(row.id))
                        VStack(alignment: .leading, spacing: 0) {
                            cell(row, first)
                            let updated = DashFormat.instant(row.updatedAt).map { KotlinLong(value: Int64($0.timeIntervalSince1970 * 1000)) }
                            if TableCells.shared.isStale(updatedAtMillis: updated, nowMillis: now, days: staleAfterDays.map { KotlinInt(int: Int32($0)) }) {
                                Text("kernel.dashboards.tables.toConfirm").font(.caption2).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .frame(width: Self.firstWidth, height: Self.rowHeight, alignment: .leading)
                    .accessibilityIdentifier(DashIds.row(row.id))
                    Divider()
                }
            }
            .background(embedded ? Color(.secondarySystemGroupedBackground) : Color(.systemBackground))
            Divider()
            ScrollView(.horizontal, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 0) {
                        ForEach(rest, id: \.key) { c in
                            Button { if !TableCells.shared.isComputed(c: c) { Task { await model.sortBy(c.key) } } } label: { header(c) }
                                .buttonStyle(.plain)
                                .frame(width: Self.cellWidth, alignment: .leading)
                        }
                    }
                    ForEach(rows, id: \.id) { row in
                        HStack(spacing: 0) {
                            ForEach(rest, id: \.key) { c in cell(row, c).frame(width: Self.cellWidth, height: Self.rowHeight, alignment: .leading) }
                        }
                        Divider()
                    }
                }
            }
        }
    }

    private func header(_ c: DashTableColumn) -> some View {
        Text(verbatim: c.label + (c.required?.boolValue == true ? " *" : ""))
            .font(.caption.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1)
            .frame(height: 28, alignment: .leading)
            .padding(.horizontal, 6)
    }

    private func cell(_ row: DashTableRow, _ column: DashTableColumn) -> some View {
        let text = DashFormat.cell(SwiftDashboards.shared.cell(column: column, row: row), person: model.personName)
        let lockKind = TableCells.shared.lock(t: table, c: column)
        return Button { tap(row, column, lockKind) } label: {
            Text(verbatim: text.isEmpty ? " " : text)
                .font(.subheadline).lineLimit(1).foregroundStyle(lockKind == nil ? .primary : .secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 6)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(lockKind == .viewOnly)
        .accessibilityLabel(Text(verbatim: "\(column.label): \(text)"))
        .accessibilityIdentifier(DashIds.cell(row.id, column.key))
    }

    private func tap(_ row: DashTableRow, _ column: DashTableColumn, _ lockKind: CellLock?) {
        if let lockKind {
            if lockKind != .viewOnly { lock = LockInfo(title: column.label, text: TableTexts.lock(column, lockKind)) }
            return
        }
        // Monthly cells, links without a target table and the column settings are edited on the web.
        if TableCells.shared.isMonthly(c: column) {
            lock = LockInfo(title: column.label, text: DT.text("native.dashboards.editOnWebHint"))
            return
        }
        editing = CellEdit(row: row, column: column)
    }
}

/// Copy of the table screens.
enum TableTexts {
    static func lock(_ col: DashTableColumn, _ lock: CellLock) -> String {
        switch lock {
        case .lookup: DT.format("kernel.dashboards.tables.lookupColumn", col.lookup?.source.tool ?? col.label)
        case .formula: DT.format("kernel.dashboards.tables.formulaColumn", col.formula?.expr ?? "")
        case .rollup:
            col.rollup?.value != nil ? DT.format("kernel.dashboards.tables.rollupSumColumn", col.rollup?.value ?? "") : DT.text("kernel.dashboards.tables.rollupCountColumn")
        case .unavailable: DT.text("kernel.dashboards.tables.lookupUnavailable")
        default: DT.text("kernel.dashboards.tables.forbidden")
        }
    }

    static func type(_ t: ListDashboardTablesDataTablesItemColumnsItemType) -> String {
        switch t {
        case .text: DT.text("kernel.dashboards.tables.type.text")
        case .number: DT.text("kernel.dashboards.tables.type.number")
        case .amount: DT.text("kernel.dashboards.tables.type.amount")
        case .date: DT.text("kernel.dashboards.tables.type.date")
        case .choice: DT.text("kernel.dashboards.tables.type.choice")
        case .choices: DT.text("kernel.dashboards.tables.type.choices")
        case .checkbox: DT.text("kernel.dashboards.tables.type.checkbox")
        case .person: DT.text("kernel.dashboards.tables.type.person")
        case .link: DT.text("kernel.dashboards.tables.type.link")
        case .months: DT.text("kernel.dashboards.tables.type.months")
        case .lookup: DT.text("kernel.dashboards.tables.type.lookup")
        case .rollup: DT.text("kernel.dashboards.tables.type.rollup")
        case .formula: DT.text("kernel.dashboards.tables.type.formula")
        default: ""
        }
    }

    static func refusal(_ n: RowNotice, _ table: DashTableInfo) -> String {
        let column = n.column.map { k in table.columns.first { $0.key == k }?.label ?? k }
        switch onEnum(of: n.refusal) {
        case .conflict: return n.by.map { DT.format("kernel.dashboards.tables.changedBy", $0) } ?? DT.text("kernel.dashboards.tables.rowGone")
        case .invalidCell(let r):
            if let column { return DT.format("kernel.dashboards.tables.invalidCellIn", column, r.message ?? "") }
            return r.message ?? DT.text("kernel.dashboards.tables.saveFailed")
        case .forbidden: return DT.text("kernel.dashboards.tables.forbidden")
        case .limit(let l): return l.message ?? DT.text("kernel.dashboards.tables.limit")
        case .notFound: return DT.text("kernel.dashboards.tables.rowGone")
        case .failed: return DT.text("kernel.dashboards.tables.saveFailed")
        }
    }
}

/// A conflict or a refusal under the grid, with Close.
private struct RowNoticeLine: View {
    let notice: RowNotice
    let table: DashTableInfo
    let onDismiss: () -> Void

    var body: some View {
        HStack {
            Text(verbatim: TableTexts.refusal(notice, table)).font(.footnote)
            Spacer()
            Button("kernel.dashboards.tables.close", action: onDismiss).font(.footnote)
        }
        .padding(10)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityIdentifier(DashIds.notice)
    }
}

/// "Edit {column}": the typed editor for one cell, its validation copy, Save and Clear.
struct CellEditorSheet: View {
    let column: DashTableColumn
    let before: DashJson?
    let people: [(id: String, name: String)]
    let linkTargets: (String) async -> [SearchDashboardTableLinksDataItemsItem]
    let onSave: (DashJson) -> Void
    /// Pushed as a screen of its own (a task field), not presented as a sheet.
    let embedded: Bool
    /// The refusal lines when the surface has its own (a task field: "This field is required.").
    let requiredLine: String?
    let numberLine: String?
    @State private var text = ""
    @State private var many: [String] = []
    @State private var checked = false
    @State private var problem: String?
    @State private var linkQuery = ""
    @State private var links: [SearchDashboardTableLinksDataItemsItem] = []
    @Environment(\.dismiss) private var dismiss

    init(
        column: DashTableColumn, before: DashJson?, people: [(id: String, name: String)],
        linkTargets: @escaping (String) async -> [SearchDashboardTableLinksDataItemsItem], onSave: @escaping (DashJson) -> Void,
        embedded: Bool = false, requiredLine: String? = nil, numberLine: String? = nil
    ) {
        self.column = column
        self.before = before
        self.people = people
        self.linkTargets = linkTargets
        self.onSave = onSave
        self.embedded = embedded
        self.requiredLine = requiredLine
        self.numberLine = numberLine
    }

    private var type: ListDashboardTablesDataTablesItemColumnsItemType { column.type }

    var body: some View {
        if embedded {
            form
        } else {
            NavigationStack { form }
                .presentationDetents([.medium, .large])
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(DashIds.cellEditor)
        }
    }

    private var form: some View {
        Form {
            switch type {
            case .checkbox:
                Toggle(isOn: $checked) { Text(verbatim: column.label) }.accessibilityIdentifier(DashIds.cellInput)
            case .choice:
                ForEach(column.choices ?? [], id: \.self) { c in
                    Button { submit(SwiftDashboards.shared.parseText(column: column, text: c)) } label: { check(c, on: text == c) }
                        .accessibilityIdentifier(DashIds.cellInput + ".\(c)")
                }
            case .choices:
                ForEach(column.choices ?? [], id: \.self) { c in
                    Button { many = many.contains(c) ? many.filter { $0 != c } : many + [c] } label: { check(c, on: many.contains(c)) }
                        .accessibilityIdentifier(DashIds.cellInput + ".\(c)")
                }
            case .person:
                ForEach(people, id: \.id) { p in
                    Button { submit(SwiftDashboards.shared.parseText(column: column, text: p.id)) } label: { check(p.name, on: text == p.id) }
                        .accessibilityIdentifier(DashIds.cellInput + ".\(p.id)")
                }
            case .link:
                TextField("kernel.dashboards.tables.search", text: $linkQuery).accessibilityIdentifier(DashIds.cellInput)
                if links.isEmpty { Text("kernel.dashboards.tables.noResults").foregroundStyle(.secondary) }
                ForEach(links, id: \.id) { l in
                    Button { submit(SwiftDashboards.shared.parseLink(column: column, app: l.app, entityType: l.entityType, id: l.id, label: l.label)) } label: {
                        Text(verbatim: l.label)
                    }
                    .accessibilityIdentifier(DashIds.cellInput + ".\(l.id)")
                }
            default:
                TextField(text: $text, axis: type == .text ? .vertical : .horizontal) {
                    Text(verbatim: column.label + (type == .date ? " (YYYY-MM-DD)" : ""))
                }
                .keyboardType(type == .number || type == .amount ? .decimalPad : .default)
                .onChange(of: text) { problem = nil }
                .accessibilityIdentifier(DashIds.cellInput)
            }
            if let problem { Text(verbatim: problem).foregroundStyle(.red).font(.footnote) }
            if type != .checkbox && column.required?.boolValue != true {
                Button("kernel.dashboards.tables.clear", role: .destructive) { submit(SwiftDashboards.shared.parseText(column: column, text: "")) }
                    .accessibilityIdentifier(DashIds.cellClear)
            }
        }
        .navigationTitle(Text(verbatim: DT.format("kernel.dashboards.tables.editCell", column.label)))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !embedded {
                ToolbarItem(placement: .cancellationAction) { Button("kernel.dashboards.customCancel") { dismiss() } }
            }
            if ![.choice, .person, .link].contains(type) {
                ToolbarItem(placement: .confirmationAction) {
                    Button("kernel.dashboards.tables.save") {
                        switch type {
                        case .checkbox: submit(SwiftDashboards.shared.parseCheck(column: column, checked: checked))
                        case .choices: submit(SwiftDashboards.shared.parseChoices(column: column, values: many))
                        default: submit(SwiftDashboards.shared.parseText(column: column, text: text))
                        }
                    }
                    .accessibilityIdentifier(DashIds.cellSave)
                }
            }
        }
        .task(id: linkQuery) {
            guard type == .link else { return }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            links = await linkTargets(linkQuery)
        }
        .onAppear(perform: fill)
    }

    private func fill() {
        if let p = before as? Kotlinx_serialization_jsonJsonPrimitive, !(before is Kotlinx_serialization_jsonJsonNull) {
            text = p.content
            checked = p.content == "true"
        }
        if let before, let data = "\(before)".data(using: .utf8), let arr = try? JSONSerialization.jsonObject(with: data) as? [Any] {
            many = arr.compactMap { $0 as? String }
        }
    }

    private func submit(_ parsed: ParsedCell) {
        switch onEnum(of: parsed) {
        case .ok(let ok):
            if TableCells.shared.unchanged(before: before, next: ok.value) { dismiss() } else { onSave(ok.value) }
        case .required: problem = requiredLine ?? DT.format("kernel.dashboards.tables.required", column.label)
        case .notANumber: problem = numberLine ?? DT.format("kernel.dashboards.tables.notANumber", column.label)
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

/// Add row: the typed columns, required first. Link, person, months and multiple choices are
/// set from the grid once the row exists.
struct AddRowSheet: View {
    let table: DashTableInfo
    let onSave: ([String: DashJson]) -> Void
    @State private var values: [String: String] = [:]
    @State private var checks: [String: Bool] = [:]
    @State private var problem: String?
    @Environment(\.dismiss) private var dismiss

    private var columns: [DashTableColumn] {
        TableCells.shared.addFormColumns(columns: table.columns).filter { ![.link, .person, .months, .choices].contains($0.type) }
    }

    var body: some View {
        NavigationStack {
            Form {
                ForEach(columns, id: \.key) { c in
                    if c.type == .checkbox {
                        Toggle(isOn: Binding(get: { checks[c.key] ?? false }, set: { checks[c.key] = $0 })) { Text(verbatim: c.label) }
                    } else {
                        TextField(text: Binding(get: { values[c.key] ?? "" }, set: { values[c.key] = $0; problem = nil })) {
                            Text(verbatim: c.label + (c.required?.boolValue == true ? " *" : "") + (c.type == .date ? " (YYYY-MM-DD)" : ""))
                        }
                        .keyboardType(c.type == .number || c.type == .amount ? .decimalPad : .default)
                        .accessibilityIdentifier("dashboards.add.\(c.key)")
                    }
                }
                if let problem { Text(verbatim: problem).foregroundStyle(.red).font(.footnote) }
            }
            .navigationTitle(Text("kernel.dashboards.tables.add"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("kernel.dashboards.customCancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("kernel.dashboards.tables.save", action: save).accessibilityIdentifier(DashIds.tableAdd + ".save")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(DashIds.tableAdd + ".sheet")
    }

    private func save() {
        var cells: [String: DashJson] = [:]
        for c in columns {
            let parsed = c.type == .checkbox ? SwiftDashboards.shared.parseCheck(column: c, checked: checks[c.key] ?? false)
                : SwiftDashboards.shared.parseText(column: c, text: values[c.key] ?? "")
            switch onEnum(of: parsed) {
            case .ok(let ok): if !TableCells.shared.isEmpty(v: ok.value) { cells[c.key] = ok.value }
            case .required: problem = DT.format("kernel.dashboards.tables.required", c.label); return
            case .notANumber: problem = DT.format("kernel.dashboards.tables.notANumber", c.label); return
            }
        }
        onSave(cells)
    }
}

/// History: each change ("State: Open → Done", who, when) with Undo when undoable.
struct ChangesList: View {
    let table: DashTableInfo
    @Bindable var model: TableModel
    let rowId: String?
    let offline: Bool

    var body: some View {
        let c = model.changes
        Group {
            if let list = c?.value {
                if list.isEmpty {
                    ContentUnavailableView("kernel.dashboards.tables.historyEmpty", systemImage: "clock").accessibilityIdentifier("dashboards.changes.empty")
                } else {
                    List(list, id: \.id) { ch in
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(verbatim: summary(ch)).font(.subheadline)
                                Text(verbatim: DT.format("kernel.dashboards.tables.lastChangeBy", ch.actor.label, DashFormat.ago(ch.at) ?? ""))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if TableCells.shared.canEdit(t: table) && ch.undoable {
                                Button("kernel.dashboards.tables.undo") { Task { await model.undo(ch) } }
                                    .buttonStyle(.borderless)
                                    .disabled(offline || model.saving)
                                    .accessibilityIdentifier(DashIds.undo(ch.id))
                            }
                        }
                        .accessibilityIdentifier(DashIds.change(ch.id))
                    }
                    .listStyle(.plain)
                }
            } else if c?.problem != nil {
                ErrorState(title: "kernel.dashboards.tables.historyFailed", id: "dashboards.changes.failed") { Task { await model.loadChanges(rowId) } }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }

    private func summary(_ ch: ListDashboardTableChangesDataChangesItem) -> String {
        let byKey = Dictionary(table.columns.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        let empty = DT.text("kernel.dashboards.tables.emptyCell")
        func text(_ key: String, _ v: DashJson?) -> String {
            guard let col = byKey[key] else { return v.map { SwiftDashboards.shared.jsonText(value: $0) } ?? empty }
            let s = DashFormat.cell(TableCells.shared.display(c: col, v: v), person: model.personName)
            return s.isEmpty ? empty : s
        }
        let keys = SwiftDashboards.shared.changeKeys(change: ch)
        switch ch.op {
        case .create:
            return DT.format("kernel.dashboards.tables.changeAdded", keys.map { text($0, SwiftDashboards.shared.changeAfter(change: ch, key: $0)) }.joined(separator: ", "))
        case .delete:
            return DT.text("kernel.dashboards.tables.changeDeleted")
        default:
            let parts = keys.map { k in
                "\(byKey[k]?.label ?? k): \(text(k, SwiftDashboards.shared.changeBefore(change: ch, key: k))) → \(text(k, SwiftDashboards.shared.changeAfter(change: ch, key: k)))"
            }.joined(separator: " · ")
            return ch.op == .undo ? DT.format("kernel.dashboards.tables.changeUndo", parts) : parts
        }
    }
}

/// Settings: name (Rename), Agent row writes need approval, the columns (read; edited on the
/// web), Who can see and edit, Delete table.
struct TableSettings: View {
    let table: DashTableInfo
    @Bindable var model: TableModel
    let offline: Bool
    let onShare: () -> Void
    let onDeleted: () -> Void
    @State private var name = ""
    @State private var confirmDelete = false

    private var canEdit: Bool { TableCells.shared.canEdit(t: table) }

    var body: some View {
        Form {
            if canEdit {
                Section {
                    HStack {
                        TextField("kernel.dashboards.tables.newTableName", text: $name).accessibilityIdentifier(DashIds.tableName)
                        Button("kernel.dashboards.tables.rename") { Task { await model.updateSettings(name: name) } }
                            .disabled(offline || model.saving || name.trimmingCharacters(in: .whitespaces).isEmpty || name.trimmingCharacters(in: .whitespaces) == table.name)
                    }
                }
                Section {
                    Toggle(isOn: Binding(get: { table.agentWritesNeedApproval }, set: { v in Task { await model.updateSettings(agentApproval: v) } })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("kernel.dashboards.tables.agentApproval")
                            Text(table.agentWritesNeedApproval ? "kernel.dashboards.tables.agentApprovalOn" : "kernel.dashboards.tables.agentApprovalOff")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .disabled(offline || model.saving)
                    .accessibilityIdentifier(DashIds.tableApproval)
                }
            } else {
                Section { Text("kernel.dashboards.tables.forbidden").foregroundStyle(.secondary) }
            }
            Section("kernel.dashboards.tables.columns") {
                ForEach(table.columns, id: \.key) { c in
                    let lock = TableCells.shared.lock(t: table, c: c)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: c.label + (c.required?.boolValue == true ? " · " + DT.text("kernel.dashboards.tables.requiredTag") : ""))
                        Text(verbatim: TableTexts.type(c.type) + ((lock != nil && lock != .viewOnly) ? " · " + TableTexts.lock(c, lock!) : ""))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    .accessibilityIdentifier("dashboards.table.column.\(c.key)")
                }
                if canEdit { EditOnWebRow() }
            }
            Section {
                Button("kernel.dashboards.tables.whoCanSee", action: onShare).accessibilityIdentifier(DashIds.tableShare)
                if table.myRole == .owner {
                    Button("native.dashboards.deleteTable", role: .destructive) { confirmDelete = true }.accessibilityIdentifier(DashIds.tableDelete)
                }
            }
        }
        .onAppear { name = table.name }
        .onChange(of: table.version) { name = table.name }
        .alert(Text(verbatim: DT.format("native.dashboards.deleteTableTitle", table.name)), isPresented: $confirmDelete) {
            Button("native.dashboards.deleteTable", role: .destructive) { Task { if await model.deleteTable() { onDeleted() } } }
                .accessibilityIdentifier(DashIds.tableDelete + ".confirm")
            Button("kernel.dashboards.customCancel", role: .cancel) {}
        } message: { Text("native.dashboards.deleteTableBody") }
    }
}
