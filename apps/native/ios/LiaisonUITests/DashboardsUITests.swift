// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// Dashboards over the real UI on the stand-in core (`-LiaisonStub -LiaisonStubSignedIn`):
/// Work -> Dashboards -> a dashboard (every block kind, the 403 block's own line beside the
/// others) -> its editable table block; the table screen with a cell edited, and the screens
/// in light and dark for review (LIAISON_KIT_SNAPSHOT_DIR).
final class DashboardsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    private func save(_ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["LIAISON_KIT_SNAPSHOT_DIR"] else { return }
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    private func openIndex(_ app: XCUIApplication) {
        let work = app.tabBars.buttons["Work"].exists ? app.tabBars.buttons["Work"].firstMatch : app.buttons["Work"].firstMatch
        XCTAssertTrue(work.waitForExistence(timeout: 10))
        work.tap()
        let row = element(app, "work.dashboards")
        for _ in 0..<4 where !row.exists { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(element(app, "dashboards.row.11111111-1111-4111-8111-111111111111").waitForExistence(timeout: 5), "the index lists the person's dashboard")
    }

    private func openDashboard(_ app: XCUIApplication) {
        openIndex(app)
        element(app, "dashboards.row.11111111-1111-4111-8111-111111111111").tap()
        XCTAssertTrue(element(app, "dashboards.block.rev").waitForExistence(timeout: 10), "the metric block draws")
    }

    func testOpenADashboardThenItsBlocks() {
        let app = launch()
        openDashboard(app)
        XCTAssertTrue(element(app, "dashboards.range").exists, "the range chip")
        XCTAssertTrue(element(app, "dashboards.filter.region").exists, "a filter chip")
        let failure = element(app, "dashboards.block.spend.failure")
        for _ in 0..<8 where !failure.exists { app.swipeUp() }
        XCTAssertTrue(failure.exists, "the 403 block says why on its own line")
        XCTAssertTrue(element(app, "dashboards.block.note").exists, "the other blocks still draw")
    }

    func testEditACellInTheTable() {
        let app = launch()
        openIndex(app)
        let table = element(app, "dashboards.tableRow.22222222-2222-4222-8222-222222222222")
        XCTAssertTrue(table.waitForExistence(timeout: 5))
        table.tap()
        let cell = element(app, "dashboards.cell.r1.qty")
        XCTAssertTrue(cell.waitForExistence(timeout: 5), "the grid shows the first row")
        cell.tap()
        let input = element(app, "dashboards.cell.input")
        XCTAssertTrue(input.waitForExistence(timeout: 5), "Edit Quantity opens")
        input.tap()
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6) + "41")
        element(app, "dashboards.cell.save").tap()
        let edited = element(app, "dashboards.cell.r1.qty")
        for _ in 0..<25 where edited.label != "Quantity: 41" { usleep(200_000) }
        XCTAssertEqual(edited.label, "Quantity: 41", "the cell shows the saved value")
        save("table-edited")
    }

    /// Light and dark screens of the index, the dashboard, the table and the table history for review.
    func testDashboardsScreenshots() {
        for dark in [false, true] {
            let suffix = dark ? "dark" : "light"
            let app = launch(dark ? ["-LiaisonStubDark"] : [])
            openIndex(app)
            save("index-\(suffix)")
            element(app, "dashboards.row.11111111-1111-4111-8111-111111111111").tap()
            XCTAssertTrue(element(app, "dashboards.block.rev").waitForExistence(timeout: 10))
            sleep(1)
            save("dashboard-\(suffix)")
            app.swipeUp()
            save("dashboard-charts-\(suffix)")
            app.swipeUp()
            save("dashboard-tables-\(suffix)")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            let table = element(app, "dashboards.tableRow.22222222-2222-4222-8222-222222222222")
            XCTAssertTrue(table.waitForExistence(timeout: 5))
            table.tap()
            XCTAssertTrue(element(app, "dashboards.cell.r1.qty").waitForExistence(timeout: 5))
            save("table-\(suffix)")
            app.buttons["Settings"].firstMatch.tap()
            save("table-settings-\(suffix)")
            app.terminate()
        }
    }
}
