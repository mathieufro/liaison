// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// iPad: Work's apps open their items beside their list (Tickets, Mail, Projects, Dashboards),
/// the list stays on screen through a second pick and a rotation, Back in the list column goes
/// to the Work menu, and the dashboard grid spans its wide blocks. Light and dark screenshots
/// (`LIAISON_SCREENSHOT_DIR`). Skipped on iPhone, where the stack pushes as before.
final class IPadListDetailUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "iPad only")
    }

    override func tearDown() {
        XCUIDevice.shared.orientation = .portrait
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launchEnvironment["TZ"] = "UTC"
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func shoot(_ app: XCUIApplication, _ name: String) {
        let shot = app.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["LIAISON_SCREENSHOT_DIR"], !dir.isEmpty {
            let url = URL(fileURLWithPath: dir)
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: url.appendingPathComponent("ipad-\(name).png"))
        }
    }

    private func dump(_ app: XCUIApplication, _ name: String) {
        if let dir = ProcessInfo.processInfo.environment["LIAISON_SCREENSHOT_DIR"], !dir.isEmpty {
            try? app.debugDescription.write(toFile: dir + "/ax-\(name).txt", atomically: true, encoding: .utf8)
        }
    }

    /// Back at the top of the list column (the detail's root has none).
    private func listBack(_ app: XCUIApplication) {
        let back = app.navigationBars.buttons.matching(identifier: "BackButton").firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 5), "the list column has Back")
        back.tap()
    }

    private func openWork(_ app: XCUIApplication, row: String) {
        let work = app.tabItem(.work)
        XCTAssertTrue(work.waitForExistence(timeout: 15))
        work.tap()
        let entry = element(app, row)
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
    }

    /// Both on screen side by side: the list's row left of the item.
    private func assertBeside(_ list: XCUIElement, _ detail: XCUIElement, _ message: String) {
        XCTAssertTrue(detail.waitForExistence(timeout: 10), "the item opened: \(message)")
        XCTAssertTrue(list.exists && list.isHittable, "the list stays visible: \(message)")
        XCTAssertLessThan(list.frame.maxX, detail.frame.maxX, "the list is the leading column: \(message)")
    }

    func testATicketOpensBesideTheInboxThroughAPickAndARotation() {
        let app = launch()
        openWork(app, row: "work-tickets")
        XCTAssertTrue(element(app, "ticket-t-1").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "split-placeholder-work").exists, "no ticket yet: Choose an item")
        element(app, "ticket-t-1").tap()
        assertBeside(element(app, "ticket-t-1"), element(app, "ticket-stream"), "first ticket")
        shoot(app, "tickets-split-light")

        // A second pick replaces the item; the detail has no Back to the first one.
        element(app, "ticket-t-2").tap()
        assertBeside(element(app, "ticket-t-2"), element(app, "ticket-stream"), "second ticket")
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Firmware 2.4'")).firstMatch.waitForExistence(timeout: 5),
            "the second ticket shows")

        XCUIDevice.shared.orientation = .landscapeLeft
        assertBeside(element(app, "ticket-t-2"), element(app, "ticket-stream"), "landscape")
        shoot(app, "tickets-split-landscape-light")
        XCUIDevice.shared.orientation = .portrait
        assertBeside(element(app, "ticket-t-2"), element(app, "ticket-stream"), "back to portrait")

        // Back in the list column: the Work menu; the item goes with its app.
        listBack(app)
        XCTAssertTrue(element(app, "work-list").waitForExistence(timeout: 5))
        XCTAssertFalse(element(app, "ticket-stream").exists)
    }

    func testMailProjectsAndDashboardsKeepTheirListBesideTheItem() {
        let app = launch()
        openWork(app, row: "work-mail")
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'mail.row.'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        assertBeside(row, element(app, "mail.conversation"), "mail")
        shoot(app, "mail-split-light")

        // Another app from the menu: Back in the list column, then Projects.
        listBack(app)
        XCTAssertTrue(element(app, "work-projects").waitForExistence(timeout: 5))
        element(app, "work-projects").tap()
        let project = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'project-row.'")).firstMatch
        if project.waitForExistence(timeout: 10) {
            project.tap()
            XCTAssertTrue(project.exists && project.isHittable, "the projects list stays visible")
            shoot(app, "projects-split-light")
        }

        listBack(app)
        XCTAssertTrue(element(app, "work.dashboards").waitForExistence(timeout: 5))
        element(app, "work.dashboards").tap()
        let dash = element(app, "dashboards.row.11111111-1111-4111-8111-111111111111")
        XCTAssertTrue(dash.waitForExistence(timeout: 10))
        dash.tap()
        assertBeside(dash, element(app, "dashboards.block.rev"), "dashboard")
        shoot(app, "dashboard-split-light")
    }

    /// F20: the wide blocks span the grid's columns as on the web, no hole beside them.
    func testTheDashboardGridSpansWideBlocksInLandscape() {
        // Opened in landscape: the tabs sit in the sidebar beside the content.
        XCUIDevice.shared.orientation = .landscapeLeft
        let app = launch()
        openWork(app, row: "work.dashboards")
        let dash = element(app, "dashboards.row.11111111-1111-4111-8111-111111111111")
        XCTAssertTrue(dash.waitForExistence(timeout: 10))
        dash.tap()
        XCTAssertTrue(element(app, "dashboards.block.rev").waitForExistence(timeout: 10))
        // Beside the tab sidebar and the list the dashboard has two columns (672 pt and up, as
        // the web's container query); with the list hidden it has the rest of the width.
        XCTAssertTrue(element(app, "dashboard.grid.2").exists, "two columns beside the list")
        assertWideBlockSpans(app, columns: 2, "beside the list")
        shoot(app, "dashboard-beside-list-landscape-light")
        let hide = app.navigationBars["Dashboards"].buttons["Hide Sidebar"]
        XCTAssertTrue(hide.waitForExistence(timeout: 5))
        hide.tap()
        let three = element(app, "dashboard.grid.3")
        XCTAssertTrue(three.waitForExistence(timeout: 5) || element(app, "dashboard.grid.2").exists, "a grid of two or three columns")
        // Three columns hold the metric and the two-column block on one row, no hole beside them.
        let metric = element(app, "dashboards.block.rev").frame
        let wide = element(app, "dashboards.block.orders").frame
        if three.exists {
            XCTAssertEqual(wide.minY, metric.minY, accuracy: 1, "the two-column block fills the metric's row")
            XCTAssertGreaterThan(wide.width, metric.width * 1.8, "and spans two columns")
        } else {
            assertWideBlockSpans(app, columns: 2, "list hidden")
        }
        shoot(app, "dashboard-grid-landscape-light")
    }

    /// F20: the wide block starts its own row under the metric and spans every column.
    private func assertWideBlockSpans(_ app: XCUIApplication, columns: Int, _ when: String) {
        let metric = element(app, "dashboards.block.rev").frame
        let wide = element(app, "dashboards.block.orders").frame
        XCTAssertGreaterThan(wide.minY, metric.maxY - 1, "the wide block starts its own row (\(when))")
        XCTAssertGreaterThan(wide.width, metric.width * (CGFloat(columns) - 0.2), "and spans all \(columns) columns (\(when))")
    }

    func testDarkScreens() {
        var app = launch(["-LiaisonStubDark"])
        openWork(app, row: "work-tickets")
        XCTAssertTrue(element(app, "ticket-t-1").waitForExistence(timeout: 10))
        shoot(app, "tickets-placeholder-dark")
        element(app, "ticket-t-1").tap()
        assertBeside(element(app, "ticket-t-1"), element(app, "ticket-stream"), "dark")
        shoot(app, "tickets-split-dark")
        listBack(app)
        XCTAssertTrue(element(app, "work-mail").waitForExistence(timeout: 5))
        element(app, "work-mail").tap()
        let row = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'mail.row.'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        assertBeside(row, element(app, "mail.conversation"), "mail dark")
        shoot(app, "mail-split-dark")
        // The dashboard in landscape, opened there: the tabs sit in the sidebar beside it.
        app.terminate()
        XCUIDevice.shared.orientation = .landscapeLeft
        app = launch(["-LiaisonStubDark"])
        openWork(app, row: "work.dashboards")
        let dash = element(app, "dashboards.row.11111111-1111-4111-8111-111111111111")
        XCTAssertTrue(dash.waitForExistence(timeout: 10))
        dash.tap()
        XCTAssertTrue(element(app, "dashboards.block.rev").waitForExistence(timeout: 10))
        app.navigationBars["Dashboards"].buttons["Hide Sidebar"].tap()
        XCTAssertTrue(element(app, "dashboard.grid.3").waitForExistence(timeout: 5) || element(app, "dashboard.grid.2").exists)
        shoot(app, "dashboard-grid-landscape-dark")
    }

    /// Knowledge and a project board beside their list (P8-F31), light and dark screenshots.
    /// The board's lanes start right under its header: the accessibility frames stayed right
    /// while the lanes were drawn lower, so the screenshots carry that check.
    private func boardsBesideTheirLists(_ app: XCUIApplication, _ look: String) {
        openWork(app, row: "work-projects")
        let project = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'project-row.'")).firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 10))
        project.tap()
        let lane = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'lane-header.'")).firstMatch
        XCTAssertTrue(lane.waitForExistence(timeout: 10), "the board opened")
        assertBeside(project, lane, "project board")
        shoot(app, "project-board-split-\(look)")

        listBack(app)
        let knowledge = element(app, "work.row.knowledge")
        XCTAssertTrue(knowledge.waitForExistence(timeout: 5))
        knowledge.tap()
        let page = element(app, "knowledge.home.recent.22222222-2222-4222-8222-222222222222")
        for _ in 0..<6 where !(page.exists && page.isHittable) { app.swipeUpColumns() }
        XCTAssertTrue(page.exists && page.isHittable, "the recent page row")
        page.tap()
        let title = element(app, "knowledge.document.title")
        assertBeside(page, title, "knowledge page")
        XCTAssertLessThanOrEqual(title.frame.width, 760, "the page reads at the web's reading width")
        shoot(app, "knowledge-split-\(look)")
    }

    func testKnowledgeAndAProjectBoardSitBesideTheirLists() {
        boardsBesideTheirLists(launch(), "light")
    }

    func testKnowledgeAndAProjectBoardSitBesideTheirListsDark() {
        boardsBesideTheirLists(launch(["-LiaisonStubDark"]), "dark")
    }

    /// The list column (about 320 pt) keeps its title readable beside the toolbar: Select folds
    /// into the view navigator's menu (Tickets) or the filter menu (Contacts), in both
    /// orientations. Before, the inbox's title was squeezed to "T" by four toolbar buttons.
    func testAListColumnKeepsItsTitleReadable() {
        let app = launch()
        openWork(app, row: "work-tickets")
        XCTAssertTrue(element(app, "ticket-t-1").waitForExistence(timeout: 10))
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
            XCUIDevice.shared.orientation = orientation
            let title = app.navigationBars.staticTexts["Tickets"].firstMatch
            XCTAssertTrue(title.waitForExistence(timeout: 5), "the inbox's title")
            // "Tickets" reads about 60 pt wide; squeezed, the label kept one letter and an ellipsis.
            XCTAssertGreaterThanOrEqual(title.frame.width, 50, "the whole title shows (\(orientation.rawValue))")
            shoot(app, "tickets-column-title-\(orientation.rawValue)")
        }
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(element(app, "tickets-new").exists, "New ticket stays on the bar")
        element(app, "tickets-navigator").tap()
        let select = element(app, "tickets-select")
        XCTAssertTrue(select.waitForExistence(timeout: 5), "Select is in the navigator's menu")
        select.tap()
        XCTAssertTrue(app.navigationBars.buttons["Done"].waitForExistence(timeout: 5), "selecting: Done ends it")
        app.navigationBars.buttons["Done"].tap()

        listBack(app)
        let contacts = element(app, "work-contacts")
        XCTAssertTrue(contacts.waitForExistence(timeout: 10))
        contacts.tap()
        let contactsTitle = app.navigationBars.staticTexts["Contacts"].firstMatch
        XCTAssertTrue(contactsTitle.waitForExistence(timeout: 10), "the contacts' title")
        XCTAssertGreaterThanOrEqual(contactsTitle.frame.width, 55, "the whole contacts title shows")
        element(app, "contacts-filter").tap()
        XCTAssertTrue(element(app, "contacts-select").waitForExistence(timeout: 5), "Select is in the filter menu")
        shoot(app, "contacts-column-filter-menu")
    }
}
