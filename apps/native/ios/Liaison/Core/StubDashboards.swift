// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
@preconcurrency import LiaisonCore

/// Server-shaped dashboard answers (the contract's dashboard view, block data, table info and
/// rows), the same fixtures as the core's and Android's tests, decoded by the core's JSON.
enum DashFixtures {
    static let dashboardId = "11111111-1111-4111-8111-111111111111"
    static let teamDashboardId = "33333333-3333-4333-8333-333333333333"
    static let tableId = "22222222-2222-4222-8222-222222222222"

    static let spec = """
    {"v":1,"timeRange":{"preset":"last30d"},"compare":"lastYear",
    "filters":[{"id":"region","label":"Region","type":"select"},{"id":"tags","label":"Tags","type":"multi"}],
    "blocks":[
      {"id":"rev","type":"metric","title":"Revenue","map":{"value":"total","format":"currency","currency":"EUR","target":20000}},
      {"id":"orders","type":"bar","title":"Orders by day","width":2,"map":{"x":"day","y":"count"}},
      {"id":"pipe","type":"bar","title":"Pipeline","map":{"x":"stage","y":"count"}},
      {"id":"funnel","type":"funnel","title":"Signup funnel","map":{"stages":[]}},
      {"id":"top","type":"table","title":"Top customers","width":2,"map":{"columns":[{"field":"name","label":"Name"},{"field":"total","label":"Total","format":"number"}]}},
      {"id":"stock","type":"table","title":"Stock","source":{"kind":"table","table":"\(tableId)"},"map":{"editable":true,"staleAfterDays":30}},
      {"id":"note","type":"text","title":"Notes","text":"**Read me**"},
      {"id":"spend","type":"line","title":"Spend","timeRange":"fixed","map":{"x":"day","y":"amount"}}
    ]}
    """

    static func dashboardJson(id: String, title: String, owner: String, canDelete: Bool) -> String {
        """
        {"id":"\(id)","title":"\(title)","visibility":"org","orgAccess":"viewer","shared":true,
        "ownerUserId":"\(owner)","spec":\(spec),"version":7,"createdBy":"\(owner)","updatedBy":"\(owner)","createdAt":"2026-10-01T09:00:00Z",
        "updatedAt":"2026-11-30T09:00:00Z","canEdit":true,"canShare":true,"canDelete":\(canDelete),
        "range":{"timeRange":{"preset":"last7d"},"compare":"previousPeriod","saved":true,"window":{"from":"2026-11-24","to":"2026-11-30"},
                 "compareWindow":{"from":"2026-11-17","to":"2026-11-23"}},
        "defaultRange":{"timeRange":{"preset":"last30d"},"compare":"lastYear"},
        "blockTimeRange":{"spend":"fixed"},"usesTimeRange":true,
        "filters":{"values":{"region":["EU"]},"saved":true},"defaultFilters":{"region":[]},
        "today":"2026-11-30","timeZone":"Europe/Paris"}
        """
    }

    static let blocks: [String: String] = [
        "rev": """
        {"blockId":"rev","kind":"metric","value":15000,"previous":12000,"target":20000,
        "meta":{"sourceRows":40,"truncated":false,"skippedRows":2,"format":"currency","currency":"EUR"},
        "cached":false,"computedAt":"2026-11-30T09:58:00Z","window":{"mode":"dashboard","preset":"last7d","from":"2026-11-24","to":"2026-11-30"},
        "compareWindow":{"mode":"previousPeriod","from":"2026-11-17","to":"2026-11-23"}}
        """,
        "orders": """
        {"blockId":"orders","kind":"bar","labels":["2026-11-28","2026-11-29","2026-11-30"],
        "series":[{"name":"Web","values":[3,5,2]},{"name":"Shop","values":[1,null,4]}],
        "previous":{"labels":["2026-11-21","2026-11-22","2026-11-23"],"series":[{"name":"Web","values":[2,2,2]},{"name":"Shop","values":[null,null,null]}]},
        "display":{"stacked":true},"inProgressLabel":"2026-11-30",
        "headline":[{"key":"total","label":"Orders","value":15,"previous":6}],
        "meta":{"sourceRows":15,"truncated":true,"skippedRows":0},"computedAt":"2026-11-30T09:58:00Z",
        "window":{"mode":"dashboard","preset":"last7d","from":"2026-11-24","to":"2026-11-30"}}
        """,
        "pipe": """
        {"blockId":"pipe","kind":"bar","labels":["Lead","Won"],"series":[{"name":"count","values":[4,1]}],
        "display":{"stackedSingle":true},"paint":{"labels":["#ff0000",null]},
        "meta":{"sourceRows":5,"truncated":false,"skippedRows":0}}
        """,
        "funnel": """
        {"blockId":"funnel","kind":"funnel","labels":["Visit","Signup","Paid"],"series":[{"name":"n","values":[200,50,0]}],
        "meta":{"sourceRows":3,"truncated":false,"skippedRows":0}}
        """,
        "top": """
        {"blockId":"top","kind":"table","columns":[{"field":"name","label":"Name"},{"field":"total","label":"Total","format":"number"}],
        "rows":[{"name":"Acme","total":1200.5},{"name":"Globex","total":800}],
        "links":[{"kind":"entity","app":"kernel","entityType":"company","id":"c1"},null],
        "meta":{"sourceRows":2,"truncated":false,"skippedRows":0}}
        """,
        "note": """
        {"blockId":"note","kind":"text","markdown":"**Read me**"}
        """,
        "spend": """
        {"blockId":"spend","error":"no_access","message":"You don't have access."}
        """,
    ]

    static let tableInfo = """
    {"id":"\(tableId)","name":"Stock","columns":[
      {"key":"item","label":"Item","type":"text","required":true},
      {"key":"qty","label":"Quantity","type":"number"},
      {"key":"price","label":"Price","type":"amount","currency":"EUR"},
      {"key":"due","label":"Due","type":"date"},
      {"key":"state","label":"State","type":"choice","choices":["Open","Done"]},
      {"key":"tags","label":"Tags","type":"choices","choices":["a","b"]},
      {"key":"ok","label":"Checked","type":"checkbox"},
      {"key":"who","label":"Owner","type":"person"},
      {"key":"total","label":"Total","type":"formula","formula":{"expr":"qty * price"}},
      {"key":"live","label":"Live","type":"lookup","lookup":{"source":{"tool":"shop_stock"},"match":{"field":"sku","on":"item"},"value":"stock","valueType":"number"}}
    ],"droppedKeys":[],"agentWritesNeedApproval":true,"orgAccess":"viewer","myRole":"%ROLE%","rowCount":2,"version":4,"updatedAt":"2026-11-30T09:00:00Z"}
    """

    static func row(_ id: String, version: Int, item: String, qty: Int, by: String = "Ann") -> String {
        """
        {"id":"\(id)","cells":{"item":"\(item)","qty":\(qty),"price":2.5,"due":"2026-12-03","state":"Open","tags":["a"],"ok":true,"who":"u1","total":\(Double(qty) * 2.5),"live":7},
        "version":\(version),"updatedAt":"2026-11-30T08:00:00Z","updatedBy":{"type":"user","id":"u1","label":"\(by)"}}
        """
    }

    static func decode<T>(_ serializer: Kotlinx_serialization_coreKSerializer, _ json: String) -> T {
        // swiftlint:disable:next force_cast
        CommonKt.ContractJson.decodeFromString(deserializer: serializer, string: json) as! T
    }

    static func dashboard(id: String = dashboardId, title: String = "Sales", owner: String = "stub-user", canDelete: Bool = true) -> GetDashboardData {
        decode(GetDashboardData.companion.serializer(), dashboardJson(id: id, title: title, owner: owner, canDelete: canDelete))
    }

    static func block(_ id: String) -> GetDashboardBlockDataData? {
        blocks[id].map { decode(GetDashboardBlockDataData.companion.serializer(), $0) }
    }

    static func table(role: String = "editor") -> DashTableInfo {
        decode(ListDashboardTablesDataTablesItem.companion.serializer(), tableInfo.replacingOccurrences(of: "%ROLE%", with: role))
    }

    static func tableRow(_ id: String, version: Int, item: String, qty: Int) -> DashTableRow {
        decode(ListDashboardTableRowsDataRowsItem.companion.serializer(), row(id, version: version, item: item, qty: qty))
    }

    static func summary(_ d: GetDashboardData, owner: String) -> ListDashboardsDataItem {
        decode(ListDashboardsDataItem.companion.serializer(), """
        {"id":"\(d.id)","title":"\(d.title)","ownerUserId":"\(d.ownerUserId ?? "")","ownerName":"\(owner)","blockCount":\(d.spec.blocks.count),
        "orgAccess":"viewer","shared":\(d.shared),"updatedAt":"\(d.updatedAt)","version":\(d.version),"visibility":"org"}
        """)
    }

    static func number(_ n: Double) -> DashJson { CommonKt.ContractJson.parseToJsonElement(string: String(n)) }
    static func text(_ s: String) -> DashJson { CommonKt.ContractJson.parseToJsonElement(string: "\"\(s)\"") }
}

/// Dashboards for the stub server (debug builds, UI tests): two dashboards (one the person's,
/// one the team's), one table, every block kind; writes change the in-memory rows. Launch
/// arguments: `-LiaisonStubDashboardsEmpty` (nothing yet), `-LiaisonStubDashboardsFail` (the
/// index fails), `-LiaisonStubTableViewOnly` (the table is view only).
@MainActor
final class StubDashboardsService: DashboardsService {
    var offline = false
    var empty = false
    var failIndex = false
    var role = "editor"
    let origin = "https://\(StubServerStore.stubHost)"
    let selfId: String? = "stub-user"
    let sharing: SharingService = StubSharingService(canManage: true)
    private var rows: [DashTableRow] = [DashFixtures.tableRow("r1", version: 1, item: "Bolts", qty: 40), DashFixtures.tableRow("r2", version: 1, item: "Nuts", qty: 12)]
    private var history: [ListDashboardTableChangesDataChangesItem] = []
    private var deleted: Set<String> = []
    private(set) var writes = 0

    private func check() throws {
        if offline { throw DashCallError.offline }
    }

    func changes() -> AsyncStream<DashboardChange> { AsyncStream { _ in } }

    private var dashboards: [GetDashboardData] {
        [DashFixtures.dashboard(), DashFixtures.dashboard(id: DashFixtures.teamDashboardId, title: "Support load", owner: "u2", canDelete: false)]
            .filter { !deleted.contains($0.id) }
    }

    func index() async throws -> DashboardsIndex {
        try check()
        if failIndex { throw DashCallError.http(500) }
        if empty { return DashboardsIndex.companion.of(all: [], tables: [], selfId: selfId) }
        let all = dashboards.map { DashFixtures.summary($0, owner: $0.ownerUserId == selfId ? "You" : "Ann Lee") }
        return DashboardsIndex.companion.of(all: all, tables: deleted.contains(DashFixtures.tableId) ? [] : [table()], selfId: selfId)
    }

    func open(_ id: String, link: LinkChoice) async throws -> OpenDashboard {
        try check()
        guard let view = dashboards.first(where: { $0.id == id }) else { throw DashCallError.http(404) }
        let saved = DashboardsClient.companion.choiceOf(tr: view.range.timeRange, compare: view.range.compare)
        let choice = DashboardTime.shared.initialChoice(link: link, saved: saved)
        let filters = FilterState.companion.of(filters: view.spec.filters, values: view.filters.values, defaults: view.defaultFilters)
        return OpenDashboard(view: view, choice: choice, filters: filters)
    }

    func readBlock(_ dashboardId: String, _ blockId: String, choice: RangeChoice, filters: FilterState, refresh: Bool) async throws -> GetDashboardBlockDataData {
        try check()
        guard let d = DashFixtures.block(blockId) else { throw DashCallError.http(404) }
        return d
    }

    func drill(_ dashboardId: String, _ blockId: String, target: DrillTarget, choice: RangeChoice, filters: FilterState, offset: Int64) async throws -> DrillPage {
        try check()
        guard let d = DashFixtures.block("top") else { throw DashCallError.http(404) }
        return SwiftDashboards.shared.drillOf(data: d, offset: offset)
    }

    func filterOptions(_ dashboardId: String, _ filterId: String, choice: RangeChoice, filters: FilterState, query: String?) async throws -> FilterOptions {
        try check()
        let all = filterId == "region" ? ["EU", "US", "APAC"] : ["new", "vip", "late"]
        let q = (query ?? "").lowercased()
        return FilterOptions(values: q.isEmpty ? all : all.filter { $0.lowercased().contains(q) }, truncated: false, failed: false)
    }

    func remember(_ dashboardId: String, choice: RangeChoice, filters: FilterState) async throws { try check() }
    func forget(_ dashboardId: String) async throws { try check() }

    func duplicate(_ dashboardId: String, key: String) async throws -> String {
        try check()
        return DashFixtures.dashboardId
    }

    func versions(_ dashboardId: String) async throws -> [ListDashboardVersionsDataVersionsItem] {
        try check()
        return (5...7).reversed().map { v in
            DashFixtures.decode(ListDashboardVersionsDataVersionsItem.companion.serializer(), """
            {"version":\(v),"title":"Sales","blockCount":\(v + 1),"current":\(v == 7),"savedAt":"2026-11-\(20 + v)T09:00:00Z","savedByName":"Ann Lee"}
            """)
        }
    }

    func version(_ dashboardId: String, _ version: Int64) async throws -> GetDashboardVersionData {
        try check()
        return DashFixtures.decode(GetDashboardVersionData.companion.serializer(), """
        {"version":\(version),"title":"Sales","savedAt":"2026-11-27T09:00:00Z","savedByName":"Ann Lee","spec":\(DashFixtures.spec)}
        """)
    }

    func delete(_ dashboardId: String) async throws {
        try check()
        deleted.insert(dashboardId)
    }

    func export(_ dashboardId: String, _ kind: DashExport, choice: RangeChoice, filters: FilterState) async throws -> Data {
        try check()
        return Data((kind == .pdf ? "%PDF-1.4\n" : "name,total\nAcme,1200.5\n").utf8)
    }

    // ---- tables ----------------------------------------------------------------------------

    private func table() -> DashTableInfo {
        let t = DashFixtures.table(role: role)
        return t.doCopy(agentWritesNeedApproval: t.agentWritesNeedApproval, backing: t.backing, columns: t.columns, description: t.description_,
                        droppedKeys: t.droppedKeys, id: t.id, myRole: t.myRole, name: tableName, orgAccess: t.orgAccess,
                        rowCount: Int64(rows.count), syncRules: t.syncRules, updatedAt: t.updatedAt, version: tableVersion)
    }

    private var tableName = "Stock"
    private var tableVersion: Int64 = 4

    func table(_ id: String) async throws -> DashTableInfo {
        try check()
        guard id == DashFixtures.tableId, !deleted.contains(id) else { throw DashCallError.http(404) }
        return table()
    }

    func rows(_ id: String, pages: TablePages) async throws -> TablePages {
        try check()
        let q = pages.query.lowercased()
        let found = q.isEmpty ? rows : rows.filter { SwiftDashboards.shared.rowMatches(row: $0, query: q) }
        return pages.loaded(rows: found, nextCursor: nil)
    }

    func createTable(name: String, key: String) async throws -> DashTableInfo {
        try check()
        if name.lowercased() == tableName.lowercased() { throw DashCallError.http(409) }
        return table()
    }

    private static let at = "2026-11-30T09:59:00Z"

    /// A write's answer, built from the row's JSON (a Swift map cannot hold JSON arrays).
    private func answer(_ row: DashTableRow) -> UndoDashboardTableChangeData {
        DashFixtures.decode(UndoDashboardTableChangeData.companion.serializer(), """
        {"id":"\(row.id)","cells":\(SwiftDashboards.shared.cellsJson(row: row)),"version":\(row.version),"updatedAt":"\(row.updatedAt)",
        "updatedBy":{"type":"user","id":"u1","label":"\(row.updatedBy.label)"}}
        """)
    }

    /// A history line; [before] and [after] are JSON object texts (or null).
    private func change(_ op: String, _ row: String, before: String?, after: String?) {
        let made: ListDashboardTableChangesDataChangesItem = DashFixtures.decode(ListDashboardTableChangesDataChangesItem.companion.serializer(), """
        {"id":"ch\(history.count + 1)","rowId":"\(row)","op":"\(op)","at":"\(Self.at)","undoable":\(op != "undo"),
        "actor":{"type":"user","id":"stub-user","label":"You"},"before":\(before ?? "null"),"after":\(after ?? "null")}
        """)
        history.insert(made, at: 0)
        undoBefore[made.id] = before ?? "{}"
    }

    private var undoBefore: [String: String] = [:]

    private static func one(_ key: String, _ value: DashJson?) -> String {
        "{\"\(key)\":\(SwiftDashboards.shared.jsonText(value: value))}"
    }

    func setCell(_ tableId: String, row: DashTableRow, column: String, value: DashJson, key: String) async throws -> UndoDashboardTableChangeData {
        try check()
        guard let i = rows.firstIndex(where: { $0.id == row.id }) else { throw DashCallError.http(404) }
        guard rows[i].version == row.version else { throw DashCallError.http(409, code: "version_conflict") }
        writes += 1
        let before = SwiftDashboards.shared.cellOf(row: rows[i], key: column)
        let next = SwiftDashboards.shared.rowWith(row: rows[i], key: column, value: value, version: row.version + 1, at: Self.at)
        rows[i] = next
        change("update", row.id, before: Self.one(column, before), after: Self.one(column, value))
        return answer(next)
    }

    func addRow(_ tableId: String, cells: [String: DashJson], key: String) async throws -> UndoDashboardTableChangeData {
        try check()
        writes += 1
        let json = "{" + cells.sorted { $0.key < $1.key }.map { "\"\($0.key)\":\(SwiftDashboards.shared.jsonText(value: $0.value))" }.joined(separator: ",") + "}"
        let empty: DashTableRow = DashFixtures.decode(ListDashboardTableRowsDataRowsItem.companion.serializer(), """
        {"id":"r\(rows.count + 1)","cells":{},"version":1,"updatedAt":"\(Self.at)","updatedBy":{"type":"user","id":"stub-user","label":"You"}}
        """)
        let next = SwiftDashboards.shared.rowWithAll(row: empty, cellsJson: json, version: 1)
        rows.append(next)
        change("create", next.id, before: nil, after: json)
        return answer(next)
    }

    func deleteRow(_ tableId: String, row: DashTableRow, key: String) async throws -> UndoDashboardTableChangeData {
        try check()
        writes += 1
        rows.removeAll { $0.id == row.id }
        change("delete", row.id, before: SwiftDashboards.shared.cellsJson(row: row), after: nil)
        return UndoDashboardTableChangeData(cells: nil, deleted: true, id: row.id, recordVersion: nil, terminal: nil, updatedAt: nil, updatedBy: nil, version: nil)
    }

    func tableChanges(_ tableId: String, rowId: String?) async throws -> [ListDashboardTableChangesDataChangesItem] {
        try check()
        return rowId.map { id in history.filter { $0.rowId == id } } ?? history
    }

    func undo(_ tableId: String, changeId: String) async throws -> UndoDashboardTableChangeData {
        try check()
        guard let ch = history.first(where: { $0.id == changeId }), let i = rows.firstIndex(where: { $0.id == ch.rowId }) else {
            throw DashCallError.http(409, code: "conflict")
        }
        let next = SwiftDashboards.shared.rowWithAll(row: rows[i], cellsJson: undoBefore[changeId] ?? "{}", version: rows[i].version + 1)
        rows[i] = next
        change("undo", next.id, before: nil, after: undoBefore[changeId])
        return answer(next)
    }

    func updateTable(_ table: DashTableInfo, name: String?, agentApproval: Bool?) async throws -> DashTableInfo {
        try check()
        guard table.version == tableVersion else { throw DashCallError.http(409) }
        if let name { tableName = name }
        tableVersion += 1
        let t = self.table()
        return agentApproval.map { a in
            t.doCopy(agentWritesNeedApproval: a, backing: t.backing, columns: t.columns, description: t.description_, droppedKeys: t.droppedKeys,
                     id: t.id, myRole: t.myRole, name: t.name, orgAccess: t.orgAccess, rowCount: t.rowCount, syncRules: t.syncRules, updatedAt: t.updatedAt, version: t.version)
        } ?? t
    }

    func deleteTable(_ tableId: String) async throws {
        try check()
        deleted.insert(tableId)
    }

    func linkTargets(_ column: DashTableColumn, query: String) async -> [SearchDashboardTableLinksDataItemsItem] { [] }

    func people() async -> [(id: String, name: String)] { [("u1", "Ann Lee"), ("stub-user", "You")] }

    func cachedIndex() -> DashCached<DashboardsIndex>? { nil }
    func storeIndex(_ value: DashboardsIndex) {}
    func cachedDashboard(_ id: String) -> DashCached<DashboardSnapshot>? { nil }
    func storeDashboard(_ value: DashboardSnapshot) {}
    func forgetDashboard(_ id: String) {}
    func cachedTable(_ id: String) -> DashCached<TableSnapshot>? { nil }
    func storeTable(_ value: TableSnapshot) {}
    func forgetTable(_ id: String) {}
}
#endif
