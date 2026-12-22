// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// The dashboards models on the stand-in service: the index (sections, filter, failure never
/// empty, New table keyed and its refusals), one dashboard (link range, one failing block
/// beside the others, offline refusals, range and filter changes re-read), the drill and
/// history, and the table (cell edit once, conflict named, undo, settings, view only).
@MainActor
final class DashboardsTests: XCTestCase {
    private var offline = false

    /// Waits for the tasks a model started (block reads, a remembered choice).
    private func settle(_ until: @escaping () -> Bool) async {
        for _ in 0..<200 where !until() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    // ---- index ------------------------------------------------------------------------

    func testIndexSplitsYoursAndTheTeamsAndFilters() async {
        let model = DashboardsIndexModel(service: StubDashboardsService(), offline: { false })
        await model.start()
        XCTAssertEqual(model.shown?.yours.map(\.title), ["Sales"])
        XCTAssertEqual(model.shown?.team.map(\.title), ["Support load"])
        XCTAssertEqual(model.shown?.tables.map(\.name), ["Stock"])
        model.query = "support"
        XCTAssertEqual(model.shown?.yours.count, 0)
        XCTAssertEqual(model.shown?.team.map(\.title), ["Support load"])
        XCTAssertEqual(model.shown?.isEmpty, false)
        model.stop()
    }

    func testIndexFailureIsNotTheEmptyState() async {
        let service = StubDashboardsService()
        service.failIndex = true
        let model = DashboardsIndexModel(service: service, offline: { false })
        await model.start()
        XCTAssertNil(model.index.value)
        XCTAssertEqual(model.index.problem, .failed)

        let empty = StubDashboardsService()
        empty.empty = true
        let ok = DashboardsIndexModel(service: empty, offline: { false })
        await ok.start()
        XCTAssertEqual(ok.index.value?.isEmpty, true)
        XCTAssertNil(ok.index.problem)
    }

    func testNewTableRefusesATakenNameAndOffline() async {
        let model = DashboardsIndexModel(service: StubDashboardsService(), offline: { [unowned self] in offline })
        let taken = await model.createTable(name: "stock")
        XCTAssertNil(taken)
        XCTAssertEqual(model.nameTaken, "stock")
        offline = true
        let refused = await model.createTable(name: "Leads")
        XCTAssertNil(refused)
        XCTAssertEqual(model.notice, .offline)
    }

    // ---- one dashboard ------------------------------------------------------------------

    private func openDashboard(link: String? = nil) async -> DashboardModel {
        let model = DashboardModel(
            service: StubDashboardsService(), dashboardId: DashFixtures.dashboardId,
            link: SwiftDashboards.shared.linkChoice(rangeQuery: link), offline: { [unowned self] in offline })
        await model.start()
        return model
    }

    func testBlocksReadOnTheirOwnAndOneFailureLeavesTheRest() async {
        let model = await openDashboard()
        XCTAssertEqual(model.open.value?.choice.timeRange.preset.wire, "last7d", "the remembered range")
        XCTAssertEqual(model.blocks["spend"]?.view?.failure, BlockFailure.noAccess)
        XCTAssertNotNil(model.blocks["rev"]?.view?.content, "a 403 block never blanks the others")
        XCTAssertNotNil(model.blocks["orders"]?.view?.content)
        XCTAssertEqual(model.blocks["stock"]?.loading, false, "an editable table draws its own grid")
        model.stop()
    }

    func testALinkRangeWinsAndABadValueFallsBack() async {
        let linked = await openDashboard(link: "range=last30d&compare=previousPeriod")
        XCTAssertEqual(linked.open.value?.choice.timeRange.preset.wire, "last30d")
        XCTAssertEqual(linked.open.value?.choice.compare, CompareMode.previousPeriod)
        let bad = await openDashboard(link: "range=nope")
        XCTAssertEqual(bad.open.value?.choice.timeRange.preset.wire, "last7d", "a bad preset opens on the remembered range")
    }

    func testRangeAndFilterChangesRefuseOfflineAndReReadOnline() async {
        let model = await openDashboard()
        guard let open = model.open.value else { return XCTFail("no dashboard") }
        offline = true
        model.setChoice(RangeChoice(timeRange: TimeRange(preset: TimePreset.companion.of(wire: "ytd")!, from: nil, to: nil), compare: CompareMode.none))
        XCTAssertEqual(model.notice, .offline)
        XCTAssertEqual(model.open.value?.choice.timeRange.preset.wire, "last7d")
        offline = false
        model.setChoice(RangeChoice(timeRange: TimeRange(preset: TimePreset.companion.of(wire: "ytd")!, from: nil, to: nil), compare: CompareMode.none))
        XCTAssertEqual(model.open.value?.choice.timeRange.preset.wire, "ytd")
        await settle { model.blocks.values.allSatisfy { !$0.loading } }
        XCTAssertNotNil(model.blocks["rev"]?.view?.content)
        model.setFilters(open.filters.set(id: "region", chosen: ["US"]))
        XCTAssertEqual(model.open.value?.filters.of(id: "region"), ["US"])
        XCTAssertTrue(model.open.value?.filters.changed ?? false)
        model.resetRange()
        XCTAssertEqual(model.open.value?.choice.timeRange.preset.wire, "last30d", "back to the dashboard's default")
        model.stop()
    }

    func testExportWritesAFileAndDuplicateOpensTheCopy() async {
        let model = await openDashboard()
        let url = await model.export(.pdf)
        XCTAssertEqual(url?.pathExtension, "pdf")
        if let url { try? FileManager.default.removeItem(at: url) }
        let copy = await model.duplicate()
        XCTAssertNotNil(copy)
    }

    func testDrillAndHistoryAreReadOnly() async {
        let model = await openDashboard()
        guard let open = model.open.value else { return XCTFail("no dashboard") }
        let drill = DrillModel(service: StubDashboardsService(), dashboard: open, blockId: "top", target: DrillTarget(category: nil, series: nil, layer: nil, row: nil))
        await drill.load()
        XCTAssertEqual(drill.page.value?.rows.count, 2)
        XCTAssertEqual(drill.page.value?.hasPrevious, false)

        let versions = VersionsModel(service: StubDashboardsService(), dashboardId: DashFixtures.dashboardId)
        await versions.load()
        XCTAssertEqual(versions.versions.value?.first?.current, true)
        await versions.toggle(6)
        XCTAssertEqual(versions.shown[6].map { versions.blocks($0).count }, 8)
    }

    // ---- table --------------------------------------------------------------------------

    private func openTable(_ service: StubDashboardsService = StubDashboardsService()) async -> TableModel {
        let model = TableModel(service: service, tableId: DashFixtures.tableId, offline: { [unowned self] in offline })
        await model.start()
        return model
    }

    func testACellEditWritesOnceAndShowsTheNewValue() async {
        let service = StubDashboardsService()
        let model = await openTable(service)
        guard let row = model.pages.rows.first, let qty = model.table.value?.columns.first(where: { $0.key == "qty" }) else { return XCTFail("no rows") }
        guard let ok = SwiftDashboards.shared.parseText(column: qty, text: "41") as? ParsedCellOk else { return XCTFail("not a number") }
        await model.setCell(row, column: "qty", value: ok.value)
        XCTAssertEqual(service.writes, 1)
        XCTAssertEqual(model.pages.rows.first?.version, row.version + 1)
        XCTAssertEqual(DashFormat.cell(SwiftDashboards.shared.cell(column: qty, row: model.pages.rows[0]), person: { _ in nil }, locale: Locale(identifier: "en_US")), "41")
        XCTAssertNil(model.rowNotice)
    }

    func testAStaleVersionIsAConflictNamedNeverResolvedSilently() async {
        let model = await openTable()
        guard let row = model.pages.rows.first else { return XCTFail("no rows") }
        await model.setCell(row, column: "item", value: DashFixtures.text("A"))
        // The same press from the old row version: the server refuses it (409).
        await model.setCell(row, column: "item", value: DashFixtures.text("B"))
        XCTAssertTrue(model.rowNotice?.refusal is TableRefusalConflict)
        XCTAssertEqual(model.rowNotice?.by, "Ann")
    }

    func testOfflineWritesRefuseAndComputedCellsAreLocked() async {
        let model = await openTable()
        guard let row = model.pages.rows.first, let t = model.table.value else { return XCTFail("no rows") }
        let formula = t.columns.first { $0.key == "total" }!
        XCTAssertEqual(TableCells.shared.lock(t: t, c: formula), CellLock.formula)
        XCTAssertTrue(TableTexts.lock(formula, .formula).contains("qty * price"))
        offline = true
        await model.deleteRow(row)
        XCTAssertEqual(model.notice, .offline)
        XCTAssertEqual(model.pages.rows.count, 2)
    }

    func testUndoBringsTheValueBackAndHistoryLists() async {
        let model = await openTable()
        guard let row = model.pages.rows.first else { return XCTFail("no rows") }
        await model.setCell(row, column: "item", value: DashFixtures.text("Washers"))
        await model.loadChanges(nil)
        guard let change = model.changes?.value?.first else { return XCTFail("no history") }
        await model.undo(change)
        XCTAssertEqual(model.notice, .undone)
        XCTAssertEqual(model.pages.rows.first.map { SwiftDashboards.shared.jsonText(value: SwiftDashboards.shared.cellOf(row: $0, key: "item")) }, "\"Bolts\"")
    }

    func testAddRowNeedsTheRequiredColumnAndSettingsSave() async {
        let model = await openTable()
        let added = await model.addRow(["item": DashFixtures.text("Pins"), "qty": DashFixtures.number(3)])
        XCTAssertTrue(added)
        XCTAssertEqual(model.pages.rows.count, 3)
        await model.updateSettings(name: "Parts")
        XCTAssertEqual(model.table.value?.name, "Parts")
        await model.updateSettings(agentApproval: false)
        XCTAssertEqual(model.table.value?.agentWritesNeedApproval, false)
    }

    func testAViewerCannotEdit() async {
        let service = StubDashboardsService()
        service.role = "viewer"
        let model = await openTable(service)
        guard let t = model.table.value else { return XCTFail("no table") }
        XCTAssertFalse(TableCells.shared.canEdit(t: t))
        XCTAssertEqual(TableCells.shared.lock(t: t, c: t.columns[0]), CellLock.viewOnly)
    }

    // ---- text ---------------------------------------------------------------------------

    func testFormatsFollowTheCoreDecision() {
        let en = Locale(identifier: "en_US")
        XCTAssertEqual(DashFormat.value(ValueTextPercent(fraction: 0.25), locale: en), "25%")
        XCTAssertEqual(DashFormat.value(ValueTextNumber(value: 1234.567), locale: en), "1,234.57")
        XCTAssertEqual(DashFormat.value(ValueTextMoney(value: 15000, code: "EUR"), locale: en), "€15,000.00")
        XCTAssertEqual(DashFormat.value(ValueTextQuarter(year: 2026, quarter: 4), locale: Locale(identifier: "fr_FR")), "T4 2026")
        XCTAssertEqual(DashFormat.value(ValueTextMonth(year: 2026, month: 11), locale: en), "Nov 2026")
    }

    /// A chart mark reads its category (and its series only when the legend names series): a lone
    /// series' name is the map's field (`grand_total_minor`), never read out.
    func testAChartMarkReadsItsCategoryNotTheMapField() {
        XCTAssertEqual(ChartBody.markLabel(category: "Aug 31", series: "grand_total_minor", namesSeries: false, previous: nil), "Aug 31")
        XCTAssertEqual(ChartBody.markLabel(category: "Aug 31", series: "Web", namesSeries: true, previous: nil), "Aug 31, Web")
        XCTAssertEqual(ChartBody.markLabel(category: "Aug 31", series: "Web", namesSeries: true, previous: "vs last week"), "Aug 31, Web, vs last week")
    }
}
