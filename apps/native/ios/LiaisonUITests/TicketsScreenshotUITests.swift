// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// P4 T4.2 surfaces on the stand-in core: the tickets inbox, a ticket (stream, agent draft
/// card, summary), its More sheet and composer, and the offline inbox; light and dark, default
/// size and AX5, time zone pinned to UTC. Attached to the result; with `LIAISON_SCREENSHOT_DIR`
/// set also written as PNGs (`<device>-<name>.png`).
final class TicketsScreenshotUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = true
    }

    private let variants: [(String, [String])] = [
        ("light", []),
        ("dark", ["-LiaisonStubDark"]),
        ("light-ax5", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
        ("dark-ax5", ["-LiaisonStubDark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
    ]

    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launchEnvironment["TZ"] = "UTC"
        app.launch()
        return app
    }

    private func shoot(_ app: XCUIApplication, _ name: String) {
        let shot = app.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["LIAISON_SCREENSHOT_DIR"], !dir.isEmpty {
            let device = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
            let url = URL(fileURLWithPath: dir)
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: url.appendingPathComponent("\(device)-\(name).png"))
        }
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func openInbox(_ app: XCUIApplication) {
        let work = app.tabBars.buttons["tab-work"].exists ? app.tabBars.buttons["tab-work"] : element(app, "tab-work")
        XCTAssertTrue(work.waitForExistence(timeout: 15))
        work.tap()
        let entry = element(app, "work-tickets")
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
        XCTAssertTrue(element(app, "ticket-t-1").waitForExistence(timeout: 10))
    }

    func testTicketsSurfaces() {
        for (name, args) in variants {
            let app = launch(args)
            openInbox(app)
            shoot(app, "tickets-inbox-\(name)")
            element(app, "ticket-t-1").tap()
            // The stream opens scrolled to the agent's pending draft (charter).
            XCTAssertTrue(element(app, "ticket-stream").waitForExistence(timeout: 10))
            shoot(app, "ticket-\(name)")
            XCTAssertTrue(element(app, "ticket-draft-ap-1").waitForExistence(timeout: 5), "the agent's draft is an approval card")
            shoot(app, "ticket-draft-\(name)")
            if name == "light" || name == "dark" {
                element(app, "ticket-more").tap()
                XCTAssertTrue(element(app, "ticket-more-sheet").waitForExistence(timeout: 5))
                shoot(app, "ticket-more-\(name)")
                element(app, "more-done").tap()
                element(app, "ticket-reply").tap()
                XCTAssertTrue(element(app, "ticket-composer").waitForExistence(timeout: 5))
                shoot(app, "ticket-composer-\(name)")
            }
            app.terminate()
        }
    }

    /// F127: the action bar insets the stream, so scrolled to the end the agent draft's
    /// Approve sits clear of the bar, never under it (iPhone, and iPad with the list beside).
    func testTheDraftsApproveClearsTheActionBarAtTheEnd() {
        let app = launch([])
        openInbox(app)
        element(app, "ticket-t-1").tap()
        let stream = element(app, "ticket-stream")
        XCTAssertTrue(stream.waitForExistence(timeout: 10))
        let approve = element(app, "ticket-draft-ap-1.approve")
        XCTAssertTrue(approve.waitForExistence(timeout: 10), "the agent's draft offers Approve")
        for _ in 0..<6 { stream.swipeUp() }
        let bar = ["ticket-note", "ticket-reply", "ticket-more"].map { element(app, $0) }.filter { $0.exists }
        XCTAssertFalse(bar.isEmpty, "the ticket shows its action bar")
        let barTop = bar.map { $0.frame.minY }.min() ?? app.frame.maxY
        XCTAssertTrue(approve.isHittable, "Approve can be tapped at the end of the stream")
        XCTAssertLessThanOrEqual(approve.frame.maxY, barTop, "Approve sits above the action bar, not under it")
        shoot(app, "ticket-draft-end")
    }

    func testOfflineInboxShowsCachedRows() {
        for (name, args) in variants.prefix(2) {
            let app = launch(args + ["-LiaisonStubOffline"])
            openInbox(app)
            shoot(app, "tickets-inbox-offline-\(name)")
            app.terminate()
        }
    }

    func testTicketLinkOpensOverTheInbox() {
        let app = launch(["-LiaisonStubOpen", "liaison://attention/tickets/ticket/t-1"])
        XCTAssertTrue(element(app, "ticket-stream").waitForExistence(timeout: 15))
        app.backToList()
        XCTAssertTrue(element(app, "tickets-list").waitForExistence(timeout: 10), "back returns to the inbox")
    }

    func testANoteIsAddedFromTheComposer() {
        let app = launch([])
        openInbox(app)
        element(app, "ticket-t-1").tap()
        XCTAssertTrue(element(app, "ticket-note").waitForExistence(timeout: 10))
        element(app, "ticket-note").tap()
        let field = element(app, "composer.field")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("Called the carrier")
        element(app, "ticket-composer-send").tap()
        XCTAssertTrue(app.staticTexts["Called the carrier"].waitForExistence(timeout: 10), "the note shows in the stream")
    }

    func testTheThreadMapJumpsToAMessage() {
        let app = launch([])
        openInbox(app)
        element(app, "ticket-t-1").tap()
        let open = element(app, "ticket-thread-map")
        XCTAssertTrue(open.waitForExistence(timeout: 10), "a thread of 3 or more messages offers the thread map")
        open.tap()
        XCTAssertTrue(element(app, "thread-map").waitForExistence(timeout: 5))
        shoot(app, "ticket-thread-map")
        let first = element(app, "thread-map-row-m-1")
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        first.tap()
        XCTAssertFalse(element(app, "thread-map").waitForExistence(timeout: 2), "the sheet closes on a jump")
        XCTAssertTrue(element(app, "ticket-message-m-1-author").waitForExistence(timeout: 5), "the first message is in view")
    }

    func testTheBulkBarSetsTheAudience() {
        let app = launch([])
        openInbox(app)
        // In an iPad's list column, Select sits in the view navigator's menu.
        if UIDevice.current.userInterfaceIdiom == .pad { element(app, "tickets-navigator").tap() }
        let select = element(app, "tickets-select")
        XCTAssertTrue(select.waitForExistence(timeout: 5))
        select.tap()
        let row = element(app, "ticket-t-1")
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        let actions = element(app, "tickets-bulk-actions")
        XCTAssertTrue(actions.waitForExistence(timeout: 5), "one ticket selected: the bulk bar shows, its controls findable by id")
        actions.tap()
        let audience = element(app, "tickets-bulk-audience")
        XCTAssertTrue(audience.waitForExistence(timeout: 5))
        audience.tap()
        XCTAssertTrue(element(app, "tickets-audience-sheet-b2b").waitForExistence(timeout: 5))
        element(app, "tickets-audience-sheet-b2b").tap()
    }
}
