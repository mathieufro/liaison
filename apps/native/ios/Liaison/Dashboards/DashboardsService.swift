// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// A cell value or a row's cells as the core carries them (kotlinx JSON).
typealias DashJson = Kotlinx_serialization_jsonJsonElement
/// The core's table typealiases (Kotlin typealiases do not cross to Swift).
typealias DashTableInfo = ListDashboardTablesDataTablesItem
typealias DashTableColumn = ListDashboardTablesDataTablesItemColumnsItem
typealias DashTableRow = ListDashboardTableRowsDataRowsItem

/// Why a dashboards screen has nothing to show: never drawn as an empty state.
enum DashProblem: Equatable {
    case failed, gone

    static func of(_ error: Error) -> DashProblem {
        DashboardsClient.companion.isGone(e: dashThrowable(error)) ? .gone : .failed
    }
}

/// The Kotlin error behind a Swift error of a core call (the stand-in throws one too).
func dashThrowable(_ error: Error) -> KotlinThrowable {
    if let e = error as? DashCallError { return e.cause }
    if let k = (error as NSError).userInfo["KotlinException"] as? KotlinThrowable { return k }
    return ApiError.Offline(traceId: nil, cause: nil)
}

/// An error the stand-in server answers with (the server's shape: an [ApiError]).
struct DashCallError: Error {
    let cause: KotlinThrowable

    static func http(_ status: Int32, code: String? = nil, message: String = "") -> DashCallError {
        DashCallError(cause: ApiError.Http(
            status: status, code: code, serverMessage: message, traceId: nil, workspaceDeletion: nil, details: [:]))
    }

    static let offline = DashCallError(cause: ApiError.Offline(traceId: nil, cause: nil))
}

/// A copy kept on the device, and whether it is older than the server's.
struct DashCached<T> {
    let value: T
    let stale: Bool
}

/// The files a dashboard exports.
enum DashExport: Equatable {
    case pdf
    case data(blockId: String)
    case rows(blockId: String)
}

/// Dashboards and tables for one signed-in session: the core's [DashboardsClient] (typed
/// contract routes, keyed creates and row writes), its offline copies ([DashboardsCache], per
/// server and person, wiped with the session) and the realtime changes. Every rule is the
/// core's; this only carries the calls to the screens (and lets the debug builds answer from
/// a stand-in).
@MainActor
protocol DashboardsService: AnyObject {
    var origin: String { get }
    var selfId: String? { get }
    var sharing: SharingService { get }
    func changes() -> AsyncStream<DashboardChange>

    // dashboards
    func index() async throws -> DashboardsIndex
    func open(_ id: String, link: LinkChoice) async throws -> OpenDashboard
    func readBlock(_ dashboardId: String, _ blockId: String, choice: RangeChoice, filters: FilterState, refresh: Bool) async throws -> GetDashboardBlockDataData
    func drill(_ dashboardId: String, _ blockId: String, target: DrillTarget, choice: RangeChoice, filters: FilterState, offset: Int64) async throws -> DrillPage
    func filterOptions(_ dashboardId: String, _ filterId: String, choice: RangeChoice, filters: FilterState, query: String?) async throws -> FilterOptions
    func remember(_ dashboardId: String, choice: RangeChoice, filters: FilterState) async throws
    func forget(_ dashboardId: String) async throws
    func duplicate(_ dashboardId: String, key: String) async throws -> String
    func versions(_ dashboardId: String) async throws -> [ListDashboardVersionsDataVersionsItem]
    func version(_ dashboardId: String, _ version: Int64) async throws -> GetDashboardVersionData
    func delete(_ dashboardId: String) async throws
    func export(_ dashboardId: String, _ kind: DashExport, choice: RangeChoice, filters: FilterState) async throws -> Data

    // tables
    func table(_ id: String) async throws -> DashTableInfo
    func rows(_ id: String, pages: TablePages) async throws -> TablePages
    func createTable(name: String, key: String) async throws -> DashTableInfo
    func setCell(_ tableId: String, row: DashTableRow, column: String, value: DashJson, key: String) async throws -> UndoDashboardTableChangeData
    func addRow(_ tableId: String, cells: [String: DashJson], key: String) async throws -> UndoDashboardTableChangeData
    func deleteRow(_ tableId: String, row: DashTableRow, key: String) async throws -> UndoDashboardTableChangeData
    func tableChanges(_ tableId: String, rowId: String?) async throws -> [ListDashboardTableChangesDataChangesItem]
    func undo(_ tableId: String, changeId: String) async throws -> UndoDashboardTableChangeData
    func updateTable(_ table: DashTableInfo, name: String?, agentApproval: Bool?) async throws -> DashTableInfo
    func deleteTable(_ tableId: String) async throws
    func linkTargets(_ column: DashTableColumn, query: String) async -> [SearchDashboardTableLinksDataItemsItem]
    /// The org's members (person cells), id and name.
    func people() async -> [(id: String, name: String)]

    // offline copies
    func cachedIndex() -> DashCached<DashboardsIndex>?
    func storeIndex(_ value: DashboardsIndex)
    func cachedDashboard(_ id: String) -> DashCached<DashboardSnapshot>?
    func storeDashboard(_ value: DashboardSnapshot)
    func forgetDashboard(_ id: String)
    func cachedTable(_ id: String) -> DashCached<TableSnapshot>?
    func storeTable(_ value: TableSnapshot)
    func forgetTable(_ id: String)
}

/// Dashboards on the server (the core's [DashboardsClient]).
@MainActor
final class LiveDashboardsService: DashboardsService {
    private let connection: ServerConnection
    private let client: DashboardsClient
    private var subscribers: [UUID: AsyncStream<DashboardChange>.Continuation] = [:]
    private var eventsTask: Task<Void, Never>?
    private var members: [(id: String, name: String)]?
    let sharing: SharingService

    init(connection: ServerConnection) {
        self.connection = connection
        client = DashboardsClient(api: connection.api)
        sharing = CoreSharingService(api: connection.api)
    }

    deinit { eventsTask?.cancel() }

    var origin: String { connection.origin.origin }
    var selfId: String? { connection.sessionScope.value?.userId }

    private var cache: DashboardsCache? {
        guard let store = connection.cache, let scope = connection.sessionScope.value else { return nil }
        return DashboardsCache(cache: store, scope: scope)
    }

    // ---- realtime ------------------------------------------------------------------------

    func attach(_ opened: RealtimeSession?) {
        eventsTask?.cancel()
        guard let opened else { return }
        eventsTask = Task { [weak self] in
            for await event in opened.events {
                guard let change = DashboardChangeCompanion.shared.of(event: event) else { continue }
                self?.publish(change)
            }
        }
    }

    func detach() {
        eventsTask?.cancel()
        eventsTask = nil
        members = nil
    }

    private func publish(_ change: DashboardChange) {
        for c in subscribers.values { c.yield(change) }
    }

    func changes() -> AsyncStream<DashboardChange> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<DashboardChange>.makeStream(bufferingPolicy: .bufferingNewest(16))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { @MainActor in self?.subscribers[id] = nil } }
        return stream
    }

    // ---- dashboards ----------------------------------------------------------------------

    func index() async throws -> DashboardsIndex { try await client.index(selfId: selfId) }
    func open(_ id: String, link: LinkChoice) async throws -> OpenDashboard { try await client.open(id: id, link: link) }

    func readBlock(_ dashboardId: String, _ blockId: String, choice: RangeChoice, filters: FilterState, refresh: Bool) async throws -> GetDashboardBlockDataData {
        try await client.readBlock(dashboardId: dashboardId, blockId: blockId, choice: choice, filters: filters, refresh: refresh)
    }

    func drill(_ dashboardId: String, _ blockId: String, target: DrillTarget, choice: RangeChoice, filters: FilterState, offset: Int64) async throws -> DrillPage {
        try await client.drill(dashboardId: dashboardId, blockId: blockId, target: target, choice: choice, filters: filters, offset: offset)
    }

    func filterOptions(_ dashboardId: String, _ filterId: String, choice: RangeChoice, filters: FilterState, query: String?) async throws -> FilterOptions {
        try await client.filterOptions(dashboardId: dashboardId, filterId: filterId, choice: choice, filters: filters, query: query)
    }

    func remember(_ dashboardId: String, choice: RangeChoice, filters: FilterState) async throws {
        try await client.remember(dashboardId: dashboardId, choice: choice, filters: filters)
    }

    func forget(_ dashboardId: String) async throws { try await client.forget(dashboardId: dashboardId) }
    func duplicate(_ dashboardId: String, key: String) async throws -> String { try await client.duplicate(dashboardId: dashboardId, key: key).id }
    func versions(_ dashboardId: String) async throws -> [ListDashboardVersionsDataVersionsItem] { try await client.versions(dashboardId: dashboardId) }
    func version(_ dashboardId: String, _ version: Int64) async throws -> GetDashboardVersionData { try await client.version(dashboardId: dashboardId, version: version) }
    func delete(_ dashboardId: String) async throws { try await client.delete(dashboardId: dashboardId) }

    func export(_ dashboardId: String, _ kind: DashExport, choice: RangeChoice, filters: FilterState) async throws -> Data {
        let answer: BinaryAnswer
        switch kind {
        case .pdf: answer = try await client.pdf(dashboardId: dashboardId, choice: choice, filters: filters)
        case .data(let b): answer = try await client.blockCsv(dashboardId: dashboardId, blockId: b, choice: choice, filters: filters)
        case .rows(let b): answer = try await client.rowsCsv(dashboardId: dashboardId, blockId: b, choice: choice, filters: filters)
        }
        return Self.data(answer.bytes)
    }

    static func data(_ bytes: KotlinByteArray) -> Data {
        var data = Data(count: Int(bytes.size))
        for i in 0..<Int(bytes.size) { data[i] = UInt8(bitPattern: bytes.get(index: Int32(i))) }
        return data
    }

    // ---- tables --------------------------------------------------------------------------

    func table(_ id: String) async throws -> DashTableInfo { try await client.table(id: id) }
    func rows(_ id: String, pages: TablePages) async throws -> TablePages { try await client.rows(tableId: id, pages: pages) }
    func createTable(name: String, key: String) async throws -> DashTableInfo { try await client.createTable(name: name, key: key) }

    func setCell(_ tableId: String, row: DashTableRow, column: String, value: DashJson, key: String) async throws -> UndoDashboardTableChangeData {
        try await client.setCell(tableId: tableId, row: row, column: column, value: value, key: key)
    }

    func addRow(_ tableId: String, cells: [String: DashJson], key: String) async throws -> UndoDashboardTableChangeData {
        nonisolated(unsafe) let payload = cells
        return try await client.addRow(tableId: tableId, cells: payload, key: key)
    }

    func deleteRow(_ tableId: String, row: DashTableRow, key: String) async throws -> UndoDashboardTableChangeData {
        try await client.deleteRow(tableId: tableId, row: row, key: key)
    }

    func tableChanges(_ tableId: String, rowId: String?) async throws -> [ListDashboardTableChangesDataChangesItem] {
        try await client.changes(tableId: tableId, rowId: rowId, cursor: nil).changes
    }

    func undo(_ tableId: String, changeId: String) async throws -> UndoDashboardTableChangeData { try await client.undo(tableId: tableId, changeId: changeId) }

    func updateTable(_ table: DashTableInfo, name: String?, agentApproval: Bool?) async throws -> DashTableInfo {
        try await client.updateTable(table: table, name: name, agentApproval: agentApproval.map { KotlinBoolean(value: $0) })
    }

    func deleteTable(_ tableId: String) async throws { try await client.deleteTable(tableId: tableId) }

    func linkTargets(_ column: DashTableColumn, query: String) async -> [SearchDashboardTableLinksDataItemsItem] {
        (try? await client.linkTargets(column: column, query: query)) ?? []
    }

    func people() async -> [(id: String, name: String)] {
        if let members { return members }
        guard let found = try? await sharing.members(.dashboardTable) else { return [] }
        let made = found.map { (id: $0.userId, name: $0.name) }
        members = made
        return made
    }

    // ---- offline copies ------------------------------------------------------------------

    func cachedIndex() -> DashCached<DashboardsIndex>? {
        guard let c = cache?.index(), let v = c.value else { return nil }
        return DashCached(value: v, stale: c.stale)
    }

    func storeIndex(_ value: DashboardsIndex) { cache?.putIndex(value: value) }

    func cachedDashboard(_ id: String) -> DashCached<DashboardSnapshot>? {
        guard let c = cache?.dashboard(id: id), let v = c.value else { return nil }
        return DashCached(value: v, stale: c.stale)
    }

    func storeDashboard(_ value: DashboardSnapshot) { cache?.putDashboard(value: value) }
    func forgetDashboard(_ id: String) { cache?.forgetDashboard(id: id) }

    func cachedTable(_ id: String) -> DashCached<TableSnapshot>? {
        guard let c = cache?.table(id: id), let v = c.value else { return nil }
        return DashCached(value: v, stale: c.stale)
    }

    func storeTable(_ value: TableSnapshot) { cache?.putTable(value: value) }
    func forgetTable(_ id: String) { cache?.forgetTable(id: id) }
}
