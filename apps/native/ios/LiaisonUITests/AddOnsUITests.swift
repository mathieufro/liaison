// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// P6 T6.3 add-on surfaces on the stand-in server (`-LiaisonStub -LiaisonStubSignedIn`, the
/// add-ons of StubAddOns): You > Apps lists the add-ons drawn here and opens a view in the
/// container; a universal link opens its view; a ticket's slot card opens the contribution in a
/// pushed screen; an app needing the next host API or settings format gets one calm update row
/// (N+1). `testAddOnScreenshots` captures light, dark and AX5 (with `LIAISON_SCREENSHOT_DIR`).
final class AddOnsUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launchEnvironment["TZ"] = "UTC"
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    private func wait(_ e: XCUIElement, _ timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
        let found = e.waitForExistence(timeout: timeout)
        if !found { print("ADDONS-TREE\n" + XCUIApplication().debugDescription) }
        XCTAssertTrue(found, "\(e) never appeared", file: file, line: line)
    }

    /// Scrolls until [id] can take a tap: hittable, and clear of the bars over the content. On
    /// the iPad a row scrolled under the floating tab bar still reports hittable, and a tap on it
    /// lands on the tab bar (a ticket's stream opens at its foot, its slot cards at its head).
    /// The iPad scrolls both columns (You's rows are in the list, a ticket's in the item).
    private func reveal(_ app: XCUIApplication, _ id: String) {
        let e = element(app, id)
        _ = e.waitForExistence(timeout: 3)
        func clear() -> Bool {
            guard e.exists, e.isHittable else { return false }
            let bars = [app.descendants(matching: .any)["tab-home"].firstMatch, app.navigationBars.firstMatch]
            // Only bars across the top (the iPhone's tab bar sits at the foot).
            let top = bars.filter { $0.exists && $0.frame.minY < app.frame.midY }.map { $0.frame.maxY }.max() ?? 0
            // The bars across the foot: the phone's tab bar, a ticket's action bar (the stream
            // ends above it). Without one, keep off the screen's last strip.
            let footBars = [app.tabBars.firstMatch, element(app, "ticket-reply"), element(app, "ticket-note")]
            let foot = footBars.filter { $0.exists && $0.frame.minY > app.frame.midY }.map { $0.frame.minY }.min()
                ?? app.frame.maxY * 0.85
            return e.frame.midY > top && e.frame.midY < foot
        }
        var tries = 0
        while !clear() && tries < 8 {
            app.swipeUpColumns()
            tries += 1
        }
        while !clear() && tries < 18 {
            app.swipeDownColumns()
            tries += 1
        }
    }

    private func tab(_ app: XCUIApplication, _ id: String) {
        let button = MainTab.allCases.first { $0.id == id }.map { app.tabItem($0) } ?? element(app, id)
        wait(button, 15)
        button.tap()
    }

    private func openAppsIndex(_ app: XCUIApplication) {
        tab(app, "tab-you")
        reveal(app, "you.row.apps")
        element(app, "you.row.apps").tap()
        wait(element(app, "addons-index-app-parity-fixture"))
    }

    // MARK: Flows

    func testTheAppsIndexListsDrawnAppsAndOpensAViewInTheContainer() {
        let app = launch()
        openAppsIndex(app)
        XCTAssertFalse(element(app, "addons-index-app-no-ui").exists, "an add-on with nothing to draw here is not listed")
        XCTAssertTrue(element(app, "addons-index-share-/parity-fixture/calls").exists, "each view shares its universal link")
        XCTAssertFalse(app.staticTexts["App store"].exists, "no App store on iOS (D2)")
        element(app, "addons-index-view-/parity-fixture/calls").tap()
        XCTAssertTrue(app.navigationBars["Host calls"].waitForExistence(timeout: 10), "the tab type's label as the native title")
        XCTAssertTrue(app.webViews.firstMatch.staticTexts["Fixture calls"].waitForExistence(timeout: 20), "the frame rendered (ready)")
        XCTAssertFalse(element(app, "addons-update-row").exists, "the app fits this host API")
    }

    func testAUniversalLinkOpensTheAddOnView() {
        let app = launch(["-LiaisonStubCloud", "-LiaisonStubOpen", "https://acme.liaison.sh/parity-fixture/calls"])
        XCTAssertTrue(app.navigationBars["Host calls"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.webViews.firstMatch.staticTexts["Fixture calls"].waitForExistence(timeout: 20))
    }

    func testADetailLinkOfAnAddOnEntityOpensItsDetailView() {
        let app = launch(["-LiaisonStubCloud", "-LiaisonStubOpen", "https://acme.liaison.sh/detail/parity-fixture/item/i1"])
        XCTAssertTrue(app.navigationBars["Parity fixture"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.webViews.firstMatch.staticTexts["Fixture calls"].waitForExistence(timeout: 20))
    }

    func testATicketsSlotCardOpensTheContributionInAPushedScreen() {
        let app = launch()
        tab(app, "tab-work")
        wait(element(app, "work-tickets"))
        element(app, "work-tickets").tap()
        wait(element(app, "ticket-t-1"))
        element(app, "ticket-t-1").tap()
        wait(element(app, "ticket-stream"))
        // The ticket folds its apps into one "N apps" row after the conversation.
        reveal(app, "addons-slots-disclosure")
        element(app, "addons-slots-disclosure").tap()
        reveal(app, "addons-slot-parity-fixture-fixture-panel")
        XCTAssertFalse(element(app, "addons-slot-no-ui-hidden").exists, "a card of an app not drawn here is left out")
        element(app, "addons-slot-parity-fixture-fixture-panel").tap()
        XCTAssertTrue(app.navigationBars["Fixture panel"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.webViews.firstMatch.staticTexts["Fixture calls"].waitForExistence(timeout: 20))
    }

    func testAnAppNeedingTheNextHostOrSettingsFormatShowsOneUpdateRow() {
        let app = launch()
        openAppsIndex(app)
        reveal(app, "addons-index-view-/next-fixture")
        element(app, "addons-index-view-/next-fixture").tap()
        XCTAssertTrue(app.navigationBars["Board"].waitForExistence(timeout: 10))
        wait(element(app, "addons-update-row"))
        XCTAssertTrue(app.webViews.firstMatch.staticTexts["Fixture calls"].waitForExistence(timeout: 20), "the frame still loads")

        let settings = launch()
        tab(settings, "tab-you")
        reveal(settings, "settings-apps")
        element(settings, "settings-apps").tap()
        reveal(settings, "app-settings-app-next-fixture")
        element(settings, "app-settings-app-next-fixture").tap()
        wait(element(settings, "addons-update-row"))
        XCTAssertTrue(element(settings, "app-settings-section-general").exists, "what it knows is still drawn")
        settings.navigationBars.buttons.firstMatch.tap()
        reveal(settings, "app-settings-app-parity-fixture")
        element(settings, "app-settings-app-parity-fixture").tap()
        wait(element(settings, "app-settings-section-preferences"))
        XCTAssertFalse(element(settings, "addons-update-row").exists)
        element(settings, "app-settings-section-preferences").tap()
        wait(element(settings, "addons-inline-frame-Fixture"), 15)
        XCTAssertTrue(settings.webViews.firstMatch.staticTexts["Fixture calls"].waitForExistence(timeout: 20), "the app's own block in its frame")
    }

    // MARK: Screenshots

    private let variants: [(String, [String])] = [
        ("light", []),
        ("dark", ["-LiaisonStubDark"]),
        ("light-ax5", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
        ("dark-ax5", ["-LiaisonStubDark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
    ]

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

    /// An add-on view's own text in the frame stylesheet the host page ships (the web's CSS
    /// variables, base text and background): light, dark and AX5, into evidence (p6-frame-style).
    func testFrameStyleScreenshots() {
        continueAfterFailure = true
        for (name, args) in variants {
            let app = launch(args + ["-LiaisonStubCloud", "-LiaisonStubOpen", "https://acme.liaison.sh/parity-fixture/calls"])
            XCTAssertTrue(app.webViews.firstMatch.staticTexts["Fixture calls"].waitForExistence(timeout: 20), "the frame rendered")
            shoot(app, "p6frame-style-view-\(name)")
            app.terminate()
        }
    }

    func testAddOnScreenshots() {
        continueAfterFailure = true
        for (name, args) in variants {
            var app = launch(args)
            openAppsIndex(app)
            shoot(app, "p6addons-index-\(name)")
            reveal(app, "addons-index-view-/next-fixture")
            element(app, "addons-index-view-/next-fixture").tap()
            _ = app.webViews.firstMatch.staticTexts["Fixture calls"].waitForExistence(timeout: 20)
            shoot(app, "p6addons-view-update-row-\(name)")
            app.terminate()

            app = launch(args + ["-LiaisonStubCloud", "-LiaisonStubOpen", "https://acme.liaison.sh/parity-fixture/calls"])
            _ = app.webViews.firstMatch.staticTexts["Fixture calls"].waitForExistence(timeout: 20)
            shoot(app, "p6addons-view-\(name)")
            app.terminate()

            app = launch(args)
            tab(app, "tab-work")
            wait(element(app, "work-tickets"))
            element(app, "work-tickets").tap()
            wait(element(app, "ticket-t-1"))
            element(app, "ticket-t-1").tap()
            reveal(app, "addons-slot-parity-fixture-fixture-panel")
            shoot(app, "p6addons-slot-cards-\(name)")
            app.terminate()

            app = launch(args)
            tab(app, "tab-you")
            reveal(app, "settings-apps")
            element(app, "settings-apps").tap()
            reveal(app, "app-settings-app-next-fixture")
            shoot(app, "p6addons-settings-index-\(name)")
            element(app, "app-settings-app-next-fixture").tap()
            _ = element(app, "addons-update-row").waitForExistence(timeout: 10)
            shoot(app, "p6addons-settings-update-row-\(name)")
            app.terminate()
        }
    }
}
