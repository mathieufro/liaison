// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// A screen's read: what it shows, whether that is a stale copy, and why it may be missing.
struct DashLoaded<T> {
    var value: T?
    var loading = true
    var stale = false
    var problem: DashProblem?
}

// ---- index ---------------------------------------------------------------------------------

/// The dashboards index (charter tab:kernel:dashboards): yours, the team's, the tables; the
/// offline copy first, then the server; New table keyed per press.
@MainActor
@Observable
final class DashboardsIndexModel {
    private let service: DashboardsService
    private let offline: () -> Bool
    private let keys = RequestKeys()
    private var seq = 0
    private var watch: Task<Void, Never>?
    private var debounce: Task<Void, Never>?

    private(set) var index = DashLoaded<DashboardsIndex>()
    var query = ""
    private(set) var creating = false
    private(set) var nameTaken: String?
    private(set) var createForbidden = false
    var notice: DashNotice?

    init(service: DashboardsService, offline: @escaping () -> Bool) {
        self.service = service
        self.offline = offline
    }

    var shown: DashboardsIndex? { index.value.map { $0.filtered(query: query) } }

    func start() async {
        if index.value == nil, let c = service.cachedIndex() { index = DashLoaded(value: c.value, loading: true, stale: c.stale) }
        watch?.cancel()
        let stream = service.changes()
        watch = Task { [weak self] in
            for await change in stream where change.concernsIndex { self?.schedule() }
        }
        await load()
    }

    func stop() {
        watch?.cancel()
        debounce?.cancel()
    }

    private func schedule() {
        debounce?.cancel()
        debounce = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            await self?.load()
        }
    }

    func load() async {
        seq += 1
        let mine = seq
        do {
            let idx = try await service.index()
            guard mine == seq else { return }
            index = DashLoaded(value: idx, loading: false)
            service.storeIndex(idx)
        } catch {
            guard mine == seq else { return }
            let had = index.value != nil
            index.loading = false
            index.stale = had
            index.problem = had ? nil : DashProblem.of(error)
        }
    }

    func dismissNotice() { notice = nil }

    /// New table: one create per press, its key kept until an answer. Returns the table's id.
    func createTable(name: String) async -> String? {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !creating, !clean.isEmpty else { return nil }
        if offline() { notice = .offline; return nil }
        let action = "create-table"
        let key = keys.key(action: action, payload: clean)
        creating = true
        nameTaken = nil
        createForbidden = false
        defer { creating = false }
        do {
            let t = try await service.createTable(name: clean, key: key)
            keys.answered(action: action)
            await load()
            return t.id
        } catch {
            let k = dashThrowable(error)
            keys.failed(action: action, error: k)
            let status = (k as? ApiError.Http)?.status
            if status == 409 { nameTaken = clean } else if status == 403 { createForbidden = true } else { notice = .failed }
            return nil
        }
    }
}

// ---- one dashboard ---------------------------------------------------------------------------

/// A block's state: its last view (kept while it re-reads), whether it is reading.
struct BlockSlot {
    var view: BlockView?
    var loading = true
}

/// One dashboard (charter tab:kernel:dashboard): read with the range a link asked for (else the
/// remembered one), then every block in spec order, four at a time, each failing on its own. A
/// range or filter change re-reads every block (latest wins) and is remembered on the server
/// (set-style); offline, the last copy shows and changes refuse.
@MainActor
@Observable
final class DashboardModel {
    let dashboardId: String
    private let service: DashboardsService
    private let link: LinkChoice
    private let offline: () -> Bool
    private let keys = RequestKeys()
    private var seq = 0
    private var raw: [String: GetDashboardBlockDataData] = [:]
    private var watch: Task<Void, Never>?
    private var debounce: Task<Void, Never>?
    private var rememberTask: Task<Void, Never>?

    private(set) var open = DashLoaded<OpenDashboard>()
    private(set) var blocks: [String: BlockSlot] = [:]
    private(set) var busy = false
    var notice: DashNotice?

    init(service: DashboardsService, dashboardId: String, link: LinkChoice, offline: @escaping () -> Bool) {
        self.service = service
        self.dashboardId = dashboardId
        self.link = link
        self.offline = offline
    }

    func start() async {
        if open.value == nil, let c = service.cachedDashboard(dashboardId) {
            let snap = c.value
            for b in snap.dashboard.blocks {
                if let d = snap.blocks[b.id] { blocks[b.id] = BlockSlot(view: DashboardBlocks.shared.view(block: b, data: d), loading: false) }
            }
            raw = snap.blocks
            open = DashLoaded(value: snap.dashboard, loading: true, stale: c.stale)
        }
        watch?.cancel()
        let stream = service.changes()
        watch = Task { [weak self] in
            for await change in stream { self?.onChange(change) }
        }
        await load(keepChoice: false)
    }

    func stop() {
        watch?.cancel()
        debounce?.cancel()
    }

    func onChange(_ change: DashboardChange) {
        guard change.concernsDashboard(id: dashboardId) else { return }
        if case .dashboard(let d) = onEnum(of: change), d.action == "deleted" {
            open = DashLoaded(value: nil, loading: false, problem: .gone)
            service.forgetDashboard(dashboardId)
            return
        }
        debounce?.cancel()
        debounce = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            await self?.load(keepChoice: true)
        }
    }

    func retry() async { await load(keepChoice: true) }

    /// Reads the dashboard; [keepChoice] keeps the range and filters on screen (a re-read).
    func load(keepChoice: Bool) async {
        seq += 1
        let mine = seq
        do {
            let read = try await service.open(dashboardId, link: keepChoice ? LinkChoice(timeRange: nil, compare: nil) : link)
            guard mine == seq else { return }
            var next = read
            if keepChoice, let shown = open.value {
                next = read.doCopy(view: read.view, choice: shown.choice,
                                   filters: FilterState.companion.of(filters: read.view.spec.filters, values: shown.filters.values, defaults: read.view.defaultFilters))
            }
            open = DashLoaded(value: next, loading: false)
            await readBlocks(next, refresh: false, mine: mine)
        } catch {
            guard mine == seq else { return }
            let problem = DashProblem.of(error)
            if problem == .gone { service.forgetDashboard(dashboardId) }
            let had = open.value != nil
            open.loading = false
            open.stale = had && problem != .gone
            open.problem = (!had || problem == .gone) ? problem : nil
        }
    }

    private func readBlocks(_ dash: OpenDashboard, refresh: Bool, mine: Int) async {
        var next: [String: BlockSlot] = [:]
        for b in dash.blocks {
            var slot = blocks[b.id] ?? BlockSlot()
            // Editable tables draw their own grid.
            slot.loading = DashboardBlocks.shared.editableTableOf(block: b) == nil
            next[b.id] = slot
        }
        blocks = next
        let reads = dash.blocks.filter { DashboardBlocks.shared.editableTableOf(block: $0) == nil }.map(\.id)
        // Four at a time (the server's per-viewer cap).
        await withTaskGroup(of: Void.self) { group in
            var it = reads.makeIterator()
            for _ in 0..<4 {
                guard let id = it.next() else { break }
                group.addTask { await self.readBlock(dash, id, refresh: refresh, mine: mine) }
            }
            while await group.next() != nil {
                if let id = it.next() { group.addTask { await self.readBlock(dash, id, refresh: refresh, mine: mine) } }
            }
        }
        if mine == seq { service.storeDashboard(DashboardSnapshot(dashboard: dash, blocks: raw)) }
    }

    private func readBlock(_ dash: OpenDashboard, _ blockId: String, refresh: Bool, mine: Int) async {
        guard let block = dash.blocks.first(where: { $0.id == blockId }) else { return }
        do {
            let d = try await service.readBlock(dash.view.id, blockId, choice: dash.choice, filters: dash.filters, refresh: refresh)
            guard mine == seq else { return }
            if d.error == nil || raw[blockId] == nil { raw[blockId] = d }
            let view = DashboardBlocks.shared.view(block: block, data: d)
            // A refresh refused as rate limited keeps the figures and says so.
            if view.failure == .rateLimited, blocks[blockId]?.view?.content != nil {
                notice = .rateLimited
                blocks[blockId]?.loading = false
                return
            }
            blocks[blockId] = BlockSlot(view: view, loading: false)
        } catch {
            guard mine == seq else { return }
            let k = dashThrowable(error)
            let failure: BlockFailure
            if k is ApiError.Offline || ((k as? ApiError.Http)?.isServerError ?? false) { failure = .network }
            else if (k as? ApiError.Http)?.status == 404 { failure = .notFound }
            else { failure = .sourceError }
            let kept = blocks[blockId]?.view
            // A cached figure stays drawn with its Updated time; a block with none says why.
            let view = (kept?.content != nil && failure == .network) ? kept
                : BlockView(blockId: blockId, content: nil, failure: failure, failureMessage: nil, info: kept?.info ?? Self.emptyInfo)
            blocks[blockId] = BlockSlot(view: view, loading: false)
        }
    }

    private static let emptyInfo = BlockInfo(
        computedAt: nil, ownPeriod: nil, truncated: false, skippedRows: 0, compareFailed: false, window: nil, format: nil, currency: nil)

    private func refuseOffline() -> Bool {
        if offline() { notice = .offline; return true }
        return false
    }

    /// A new range: every block re-reads, the choice is remembered (latest wins).
    func setChoice(_ choice: RangeChoice) {
        guard let dash = open.value, !refuseOffline(), choice != dash.choice else { return }
        apply(dash.doCopy(view: dash.view, choice: choice, filters: dash.filters))
    }

    func setFilters(_ filters: FilterState) {
        guard let dash = open.value, !refuseOffline(), filters != dash.filters else { return }
        apply(dash.doCopy(view: dash.view, choice: dash.choice, filters: filters))
    }

    /// Back to the dashboard's default range: forgets the remembered range (and keeps filters).
    func resetRange() {
        guard let dash = open.value, !refuseOffline() else { return }
        let next = dash.doCopy(view: dash.view, choice: dash.defaultChoice, filters: dash.filters)
        open.value = next
        seq += 1
        let mine = seq
        Task {
            try? await service.forget(dashboardId)
            if !next.filters.request.isEmpty { remember(next) }
            await readBlocks(next, refresh: false, mine: mine)
        }
    }

    private func apply(_ next: OpenDashboard) {
        open.value = next
        seq += 1
        let mine = seq
        Task { await readBlocks(next, refresh: false, mine: mine) }
        remember(next)
    }

    private func remember(_ next: OpenDashboard) {
        rememberTask?.cancel()
        let id = dashboardId
        // Set-style: the whole choice each time; a lost answer is harmless to send again.
        rememberTask = Task { try? await service.remember(id, choice: next.choice, filters: next.filters) }
    }

    func refreshAll() {
        guard let dash = open.value, !refuseOffline() else { return }
        seq += 1
        let mine = seq
        Task { await readBlocks(dash, refresh: true, mine: mine) }
    }

    func refreshBlock(_ blockId: String) {
        guard let dash = open.value, !refuseOffline() else { return }
        blocks[blockId, default: BlockSlot()].loading = true
        let mine = seq
        Task { await readBlock(dash, blockId, refresh: true, mine: mine) }
    }

    func filterOptions(_ filterId: String, query: String?) async -> FilterOptions {
        guard let dash = open.value else { return FilterOptions(values: [], truncated: false, failed: true) }
        do {
            return try await service.filterOptions(dashboardId, filterId, choice: dash.choice, filters: dash.filters, query: query)
        } catch {
            return FilterOptions(values: [], truncated: false, failed: true)
        }
    }

    /// Duplicate as my own: one copy per press, kept by its key until an answer. The copy's id.
    func duplicate() async -> String? {
        guard !refuseOffline(), !busy else { return nil }
        let action = "duplicate"
        let key = keys.key(action: action, payload: "")
        busy = true
        defer { busy = false }
        do {
            let id = try await service.duplicate(dashboardId, key: key)
            keys.answered(action: action)
            return id
        } catch {
            keys.failed(action: action, error: dashThrowable(error))
            notice = .duplicateFailed
            return nil
        }
    }

    /// Deletes the dashboard (owner); true when it is gone.
    func delete() async -> Bool {
        guard !refuseOffline(), !busy else { return false }
        busy = true
        defer { busy = false }
        do {
            try await service.delete(dashboardId)
            service.forgetDashboard(dashboardId)
            return true
        } catch {
            notice = .deleteFailed
            return false
        }
    }

    /// A file for the share sheet: the PDF, a block's data or its rows, for the range and filters shown.
    func export(_ kind: DashExport) async -> URL? {
        guard let dash = open.value, !refuseOffline() else { return nil }
        do {
            let bytes = try await service.export(dashboardId, kind, choice: dash.choice, filters: dash.filters)
            let name: String
            switch kind {
            case .pdf: name = Self.fileName(dash.view.title) + ".pdf"
            case .data(let b): name = b + ".csv"
            case .rows(let b): name = b + "-rows.csv"
            }
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("dashboards", isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent(name)
            try bytes.write(to: url, options: [.atomic, .completeFileProtection])
            return url
        } catch {
            notice = .exportFailed
            return nil
        }
    }

    static func fileName(_ title: String) -> String {
        let cleaned = title.components(separatedBy: CharacterSet(charactersIn: "/\\:?%*|\"<>")).joined(separator: "-")
        return cleaned.isEmpty ? "dashboard" : String(cleaned.prefix(80))
    }
}

// ---- drill -----------------------------------------------------------------------------------

/// The rows behind a block or a figure, paged by offset (Previous / Next).
@MainActor
@Observable
final class DrillModel {
    private let service: DashboardsService
    let dashboard: OpenDashboard
    let blockId: String
    let target: DrillTarget
    private var seq = 0
    private(set) var page = DashLoaded<DrillPage>()

    init(service: DashboardsService, dashboard: OpenDashboard, blockId: String, target: DrillTarget) {
        self.service = service
        self.dashboard = dashboard
        self.blockId = blockId
        self.target = target
    }

    func load(offset: Int64 = 0) async {
        seq += 1
        let mine = seq
        page.loading = true
        page.problem = nil
        do {
            let p = try await service.drill(dashboard.view.id, blockId, target: target, choice: dashboard.choice, filters: dashboard.filters, offset: offset)
            if mine == seq { page = DashLoaded(value: p, loading: false) }
        } catch {
            if mine == seq { page = DashLoaded(value: page.value, loading: false, problem: DashProblem.of(error)) }
        }
    }

    func next() async {
        if let n = page.value?.nextOffset?.int64Value { await load(offset: n) }
    }

    func previous() async {
        guard let p = page.value, p.hasPrevious else { return }
        await load(offset: max(0, p.offset - Int64(DashboardsClient.companion.DRILL_PAGE)))
    }
}

// ---- history ---------------------------------------------------------------------------------

/// A dashboard's saved versions, read-only (restore stays on the web, D26).
@MainActor
@Observable
final class VersionsModel {
    private let service: DashboardsService
    let dashboardId: String
    private(set) var versions = DashLoaded<[ListDashboardVersionsDataVersionsItem]>()
    private(set) var shown: [Int64: GetDashboardVersionData] = [:]

    init(service: DashboardsService, dashboardId: String) {
        self.service = service
        self.dashboardId = dashboardId
    }

    func load() async {
        versions = DashLoaded()
        do {
            versions = DashLoaded(value: try await service.versions(dashboardId), loading: false)
        } catch {
            versions = DashLoaded(value: nil, loading: false, problem: DashProblem.of(error))
        }
    }

    func toggle(_ version: Int64) async {
        if shown[version] != nil { shown[version] = nil; return }
        if let v = try? await service.version(dashboardId, version) { shown[version] = v }
    }

    /// The block titles of a saved version.
    func blocks(_ v: GetDashboardVersionData) -> [String] { SwiftDashboards.shared.versionBlockTitles(version: v) }
}

// ---- table -----------------------------------------------------------------------------------

/// A line under the grid: a conflict, a refusal.
struct RowNotice: Equatable {
    let rowId: String
    let refusal: TableRefusal
    var by: String?
    var column: String?

    static func == (a: RowNotice, b: RowNotice) -> Bool { a.rowId == b.rowId && "\(a.refusal)" == "\(b.refusal)" && a.by == b.by && a.column == b.column }
}

/// A dashboard table (charter tab:kernel:dashboard-table): its columns, a page of rows (cursor
/// paging, search), and the writes a person may make: a cell, a row added or deleted, an
/// undo, the settings. Every row write carries its row's version and the action's request
/// key; a conflict re-reads the page and names who changed the row; an undo is never resent
/// blind (the history is read again).
@MainActor
@Observable
final class TableModel {
    let tableId: String
    private let service: DashboardsService
    private let offline: () -> Bool
    private let keys = RequestKeys()
    private var seq = 0
    private var missed = false
    private var watch: Task<Void, Never>?
    private var debounce: Task<Void, Never>?

    private(set) var table = DashLoaded<DashTableInfo>()
    private(set) var pages = TablePages(cursors: [nil], rows: [], nextCursor: nil, query: "", sort: nil, descending: false)
    private(set) var rowsLoading = true
    private(set) var rowsFailed = false
    private(set) var saving = false
    var rowNotice: RowNotice?
    private(set) var changes: DashLoaded<[ListDashboardTableChangesDataChangesItem]>?
    private(set) var historyRow: String?
    private(set) var people: [(id: String, name: String)] = []
    var notice: DashNotice?

    init(service: DashboardsService, tableId: String, offline: @escaping () -> Bool) {
        self.service = service
        self.tableId = tableId
        self.offline = offline
    }

    func start() async {
        if table.value == nil, let c = service.cachedTable(tableId) {
            table = DashLoaded(value: c.value.table, loading: true, stale: c.stale)
            pages = pages.loaded(rows: c.value.rows, nextCursor: c.value.nextCursor)
        }
        watch?.cancel()
        let stream = service.changes()
        watch = Task { [weak self] in
            for await change in stream { self?.onChange(change) }
        }
        await load()
        people = await service.people()
    }

    func stop() {
        watch?.cancel()
        debounce?.cancel()
    }

    func personName(_ id: String) -> String? { people.first { $0.id == id }?.name }

    func onChange(_ change: DashboardChange) {
        guard change.concernsTable(id: tableId) else { return }
        if case .table(let t) = onEnum(of: change), t.action == "deleted" {
            table = DashLoaded(value: nil, loading: false, problem: .gone)
            return
        }
        // A cell being saved reads its own row: show the rest once it is done.
        if saving { missed = true } else { schedule(400) }
    }

    private func schedule(_ ms: Int) {
        debounce?.cancel()
        debounce = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(ms))
            guard !Task.isCancelled else { return }
            await self?.load()
        }
    }

    func retry() async { await load() }

    func load() async {
        seq += 1
        let mine = seq
        do {
            let t = try await service.table(tableId)
            guard mine == seq else { return }
            table = DashLoaded(value: t, loading: false)
            await readRows(mine)
        } catch {
            guard mine == seq else { return }
            let problem = DashProblem.of(error)
            if problem == .gone { service.forgetTable(tableId) }
            let had = table.value != nil
            table.loading = false
            table.stale = had && problem != .gone
            table.problem = (!had || problem == .gone) ? problem : nil
            rowsLoading = false
        }
    }

    private func readRows(_ mine: Int) async {
        rowsLoading = true
        rowsFailed = false
        do {
            let p = try await service.rows(tableId, pages: pages)
            guard mine == seq else { return }
            pages = p
            rowsLoading = false
            if let t = table.value, p.page == 1, p.query.isEmpty {
                service.storeTable(TableSnapshot(table: t, rows: p.rows, nextCursor: p.nextCursor))
            }
        } catch {
            guard mine == seq else { return }
            rowsLoading = false
            rowsFailed = pages.rows.isEmpty
        }
    }

    private func movePages(_ f: (TablePages) -> TablePages) async {
        pages = f(pages)
        seq += 1
        await readRows(seq)
    }

    func next() async { await movePages { $0.next() } }
    func previous() async { await movePages { $0.previous() } }
    func search(_ q: String) async { await movePages { $0.search(q: q) } }
    func sortBy(_ key: String) async { await movePages { $0.sortBy(key: key) } }

    private func refuseOffline() -> Bool {
        if offline() { notice = .offline; return true }
        return false
    }

    /// A cell's new value. One save at a time.
    func setCell(_ row: DashTableRow, column: String, value: DashJson) async {
        guard !refuseOffline(), !saving else { return }
        let action = "cell:\(row.id):\(column)"
        let key = keys.key(action: action, payload: "\(row.version)|\(value)")
        await write(rowId: row.id, action: action) { try await self.service.setCell(self.tableId, row: row, column: column, value: value, key: key) }
    }

    /// Add row; true when it went through.
    @discardableResult
    func addRow(_ cells: [String: DashJson]) async -> Bool {
        guard !refuseOffline(), !saving else { return false }
        let action = "add"
        let key = keys.key(action: action, payload: cells.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ","))
        return await write(rowId: nil, action: action) { try await self.service.addRow(self.tableId, cells: cells, key: key) }
    }

    func deleteRow(_ row: DashTableRow) async {
        guard !refuseOffline(), !saving else { return }
        let action = "delete:\(row.id)"
        let key = keys.key(action: action, payload: String(row.version))
        await write(rowId: row.id, action: action) { try await self.service.deleteRow(self.tableId, row: row, key: key) }
    }

    @discardableResult
    private func write(rowId: String?, action: String, call: () async throws -> UndoDashboardTableChangeData) async -> Bool {
        saving = true
        rowNotice = nil
        defer {
            saving = false
            if missed {
                missed = false
                schedule(0)
            }
        }
        do {
            let out = try await call()
            keys.answered(action: action)
            let columns = table.value?.columns ?? []
            pages = pages.written(answer: out, columns: columns)
            // A write answers no formula: read the page again for the values it changed.
            if columns.contains(where: { TableCells.shared.isComputed(c: $0) }) || rowId == nil { await readRows(seq) }
            if let h = historyRow { await loadChanges(h) }
            return true
        } catch {
            let k = dashThrowable(error)
            keys.failed(action: action, error: k)
            await refused(rowId, k)
            return false
        }
    }

    private func refused(_ rowId: String?, _ e: KotlinThrowable) async {
        let r = TableRefusalCompanion.shared.of(e: e)
        if r is TableRefusalConflict {
            // The row shows the other person's version, with their name: never resolved silently.
            await readRows(seq)
            let latest = rowId.flatMap { id in pages.rows.first { $0.id == id } }
            let refusal: TableRefusal = (rowId != nil && latest == nil) ? TableRefusalNotFound.shared : r
            rowNotice = RowNotice(rowId: rowId ?? "", refusal: refusal, by: latest?.updatedBy.label)
            return
        }
        if r is TableRefusalFailed { notice = .saveFailed }
        rowNotice = RowNotice(rowId: rowId ?? "", refusal: r, column: (r as? TableRefusalInvalidCell)?.column)
    }

    // ---- history ----------------------------------------------------------------------

    func loadChanges(_ rowId: String?) async {
        historyRow = rowId
        changes = DashLoaded()
        do {
            changes = DashLoaded(value: try await service.tableChanges(tableId, rowId: rowId), loading: false)
        } catch {
            changes = DashLoaded(value: nil, loading: false, problem: DashProblem.of(error))
        }
    }

    func closeHistory() {
        historyRow = nil
        changes = nil
    }

    /// Undo a change: on a lost answer the history is read again before it is offered again.
    func undo(_ change: ListDashboardTableChangesDataChangesItem) async {
        guard !refuseOffline(), !saving else { return }
        saving = true
        do {
            let out = try await service.undo(tableId, changeId: change.id)
            pages = pages.written(answer: out, columns: table.value?.columns ?? [])
            notice = .undone
            await readRows(seq)
        } catch {
            if TableRefusalCompanion.shared.of(e: dashThrowable(error)) is TableRefusalConflict {
                await readRows(seq)
                notice = .undoRefused(pages.rows.first { $0.id == change.rowId }?.updatedBy.label)
            } else {
                notice = .undoFailed
            }
        }
        saving = false
        await loadChanges(historyRow)
    }

    // ---- settings ---------------------------------------------------------------------

    /// Rename or the agent approval toggle, at the table's version; a 409 re-reads and says so.
    func updateSettings(name: String? = nil, agentApproval: Bool? = nil) async {
        guard let t = table.value, !refuseOffline(), !saving else { return }
        saving = true
        defer { saving = false }
        do {
            table = DashLoaded(value: try await service.updateTable(t, name: name, agentApproval: agentApproval), loading: false)
        } catch {
            if (dashThrowable(error) as? ApiError.Http)?.status == 409 {
                notice = .settingsConflict
                await load()
            } else {
                notice = .saveFailed
            }
        }
    }

    /// Deletes the table (owner); true when it is gone.
    func deleteTable() async -> Bool {
        guard !refuseOffline(), !saving else { return false }
        saving = true
        defer { saving = false }
        do {
            try await service.deleteTable(tableId)
            service.forgetTable(tableId)
            return true
        } catch {
            notice = .deleteFailed
            return false
        }
    }

    func linkTargets(_ column: DashTableColumn, _ q: String) async -> [SearchDashboardTableLinksDataItemsItem] {
        await service.linkTargets(column, query: q)
    }
}
