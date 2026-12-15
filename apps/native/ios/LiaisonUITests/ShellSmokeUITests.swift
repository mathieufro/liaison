// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// Smoke over the real UI on the stand-in core (`-LiaisonStub`, Debug builds): launch,
/// onboarding, the self-hosted path and a password sign-in, the tabs.
/// Not part of the `Liaison` scheme's tests (the merge queue never runs simulator UI
/// tests, S8): run with the `LiaisonUITests` scheme.
final class ShellSmokeUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    func testLaunchShowsCloudEmailFirstWithSelfHostedOneTapAway() {
        let app = launch()
        XCTAssertTrue(app.otherElements["onboarding-cloud"].waitForExistence(timeout: 10) || app.scrollViews["onboarding-cloud"].exists)
        XCTAssertTrue(app.textFields["onboarding-email"].exists)
        XCTAssertTrue(app.buttons["onboarding-use-password"].exists, "password is one tap away")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier CONTAINS[c] 'create'")).firstMatch.exists)
        app.buttons["onboarding-self-hosted"].tap()
        XCTAssertTrue(app.textFields["onboarding-address-input"].waitForExistence(timeout: 5))
    }

    func testSelfHostedPasswordSignInOpensTheTabs() {
        let app = launch()
        app.buttons["onboarding-self-hosted"].tap()
        let address = app.textFields["onboarding-address-input"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap()
        address.typeText("stub.liaison.test")
        app.buttons["onboarding-connect"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["onboarding-server-host"].waitForExistence(timeout: 5))
        app.buttons["onboarding-use-password"].tap()
        let email = app.textFields["onboarding-email"]
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        email.tap()
        email.typeText("elodie@resonantaudiolabs.example")
        let password = app.secureTextFields["onboarding-password-input"]
        password.tap()
        password.typeText("QaPass1!")
        app.buttons["onboarding-sign-in-password"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["home-list"].waitForExistence(timeout: 10))
        app.openTab(.you)
        XCTAssertTrue(app.descendants(matching: .any)["profile-header"].waitForExistence(timeout: 5))
    }

    /// S12: the password is one tap from the email-first screen, then a workspace, the email
    /// and the password sign in; a TOTP account gets its code step. No Google or Apple button.
    func testPasswordIsOneTapFromTheCloudEmailAndTotpFollows() {
        let app = launch()
        XCTAssertTrue(app.textFields["onboarding-email"].waitForExistence(timeout: 10))
        for word in ["Google", "Apple"] {
            XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", word)).firstMatch.exists, word)
        }
        app.buttons["onboarding-use-password"].tap()
        let workspace = app.textFields["onboarding-workspace"]
        XCTAssertTrue(workspace.waitForExistence(timeout: 5))
        workspace.tap()
        workspace.typeText("resonant")
        let email = app.textFields["onboarding-email"]
        email.tap()
        email.typeText("totp@resonantaudiolabs.example")
        let password = app.secureTextFields["onboarding-password-input"]
        password.tap()
        password.typeText("QaPass1!")
        app.buttons["onboarding-sign-in-password"].tap()
        XCTAssertTrue(app.buttons["onboarding-verify-totp"].waitForExistence(timeout: 5), "the TOTP step follows")
    }

    func testInvalidAddressSaysSo() {
        let app = launch()
        app.buttons["onboarding-self-hosted"].tap()
        let address = app.textFields["onboarding-address-input"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap()
        address.typeText("not a url")
        app.buttons["onboarding-connect"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["onboarding-notice"].waitForExistence(timeout: 5))
    }

    /// D35 #25: every tab (Approvals included) is reachable on the iPad in both orientations,
    /// none folded behind an overflow chevron, and each opens its own screen. Landscape opens
    /// on the sidebar beside the content; portrait opens on the top bar, never on a sidebar
    /// floating over a dimmed screen, with Approvals in the sidebar its button shows.
    func testEveryTabIsReachableOnTheIPadWithoutOverflow() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "the sidebar is the iPad's")
        let screens: [MainTab: String] = [
            .home: "home-list", .threads: "threads-list", .work: "work-list",
            .search: "search-screen", .you: "profile-header", .approvals: "approvals-list",
        ]
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
            XCUIDevice.shared.orientation = orientation
            let app = launch(["-LiaisonStubSignedIn"])
            let list = app.descendants(matching: .any)["home-list"]
            XCTAssertTrue(list.waitForExistence(timeout: 10))
            // A control of Home's (the list view itself reports no hit point of its own).
            let home = list.buttons.firstMatch
            _ = app.tabItem(.home)
            let window = app.windows.firstMatch.frame
            if orientation.isLandscape {
                XCTAssertNotNil(app.sidebarMaxX, "landscape shows the tabs as a sidebar beside the content")
            } else {
                XCTAssertNil(app.sidebarMaxX, "portrait opens on the content, no sidebar over it")
                XCTAssertTrue(hittable(home), "Home takes a tap at once in portrait")
            }
            let barTabs = orientation.isLandscape ? MainTab.allCases : MainTab.allCases.filter { $0 != .approvals }
            for tab in barTabs {
                let item = app.tabItem(tab)
                XCTAssertTrue(item.exists && item.isHittable, "\(tab.label) is reachable (\(orientation.rawValue))")
                XCTAssertTrue(window.contains(item.frame), "\(tab.label) lies on screen, not in an overflow (\(orientation.rawValue))")
            }
            // Search last: the checks after the loop are its own.
            for tab in MainTab.allCases.filter({ $0 != .search }) + [.search] {
                if !barTabs.contains(tab) { app.showSidebar() }
                app.openTab(tab)
                let screen = app.descendants(matching: .any)[screens[tab] ?? ""].firstMatch
                XCTAssertTrue(screen.waitForExistence(timeout: 10), "\(tab.label) opens its screen (\(orientation.rawValue))")
            }
            // Search leaves the tabs in reach, also while its field is active.
            XCTAssertTrue(app.tabItem(.home, timeout: 5).isHittable, "the tabs stay in reach on Search (\(orientation.rawValue))")
            let field = app.searchFields.firstMatch
            if field.exists {
                field.tap()
                XCTAssertTrue(app.tabItem(.home, timeout: 5).isHittable, "the tabs stay in reach while searching (\(orientation.rawValue))")
            }
            app.terminate()
        }
        XCUIDevice.shared.orientation = .portrait
    }

    /// A turn of the iPad never leaves the content under a sidebar floating over it, from
    /// either orientation the app opened in.
    func testTurningTheIPadKeepsTheContentTappable() throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "the sidebar is the iPad's")
        for (start, turn) in [(UIDeviceOrientation.portrait, UIDeviceOrientation.landscapeLeft), (.landscapeLeft, .portrait)] {
            XCUIDevice.shared.orientation = start
            let app = launch(["-LiaisonStubSignedIn"])
            let list = app.descendants(matching: .any)["home-list"]
            XCTAssertTrue(list.waitForExistence(timeout: 10))
            // A control of Home's (the list view itself reports no hit point of its own).
            let home = list.buttons.firstMatch
            XCTAssertTrue(hittable(home), "Home takes a tap after opening (\(start.rawValue))")
            XCUIDevice.shared.orientation = turn
            sleep(2)
            XCTAssertTrue(hittable(home), "Home takes a tap after the turn (\(start.rawValue) to \(turn.rawValue))")
            app.terminate()
        }
        XCUIDevice.shared.orientation = .portrait
    }

    private func hittable(_ e: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while !(e.exists && e.isHittable) && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.25)) }
        return e.exists && e.isHittable
    }

    func testTheOfflineLineSitsBelowTheIPadsTabBar() throws {
        // The floating tab bar is the iPad's; a phone keeps its bar at the bottom.
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "the floating tab bar is the iPad's")
        let app = launch(["-LiaisonStubSignedIn", "-LiaisonStubOffline"])
        let banner = app.descendants(matching: .any)["offline-banner"]
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        // The tab's item: the floating bar's button, or the sidebar's row.
        let home = app.tabItem(.home)
        XCTAssertTrue(home.exists)
        // With the sidebar shown the tabs sit beside the content: the line starts past them.
        let besideSidebar = app.sidebarMaxX
        func assertClear(_ screen: String) {
            if let edge = besideSidebar {
                XCTAssertGreaterThanOrEqual(banner.frame.minX, edge - 1, "\(screen)'s offline line is not under the sidebar")
            } else {
                XCTAssertGreaterThanOrEqual(banner.frame.minY, home.frame.maxY, "\(screen)'s offline line is not under the tab bar")
            }
            XCTAssertTrue(banner.isHittable, "\(screen)'s offline line is on screen")
        }
        assertClear("Home")
        app.openTab(.threads)
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        assertClear("Threads")
        app.terminate()
    }
}

/// The evidence screenshots (S20): written when LIAISON_SCREENSHOT_DIR is set
/// (`TEST_RUNNER_LIAISON_SCREENSHOT_DIR=<dir> xcodebuild test -scheme LiaisonUITests ...`).
final class ShellScreenshotUITests: XCTestCase {
    private var dir: URL? {
        ProcessInfo.processInfo.environment["LIAISON_SCREENSHOT_DIR"].map { URL(fileURLWithPath: $0) }
    }

    private func save(_ name: String) {
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        guard let dir else { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? shot.pngRepresentation.write(to: dir.appendingPathComponent("\(name).png"))
    }

    private func launch(_ extra: [String], dark: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra + (dark ? ["-LiaisonStubDark"] : [])
        app.launch()
        return app
    }

    func testCaptureOnboardingScreens() throws {
        try XCTSkipIf(dir == nil, "LIAISON_SCREENSHOT_DIR not set")
        for dark in [false, true] {
            let suffix = dark ? "dark" : "light"
            let app = launch([], dark: dark)
            XCTAssertTrue(app.textFields["onboarding-email"].waitForExistence(timeout: 10))
            save("onboarding-cloud-\(suffix)")
            if dark { app.terminate(); continue }
            app.buttons["onboarding-self-hosted"].tap()
            let address = app.textFields["onboarding-address-input"]
            XCTAssertTrue(address.waitForExistence(timeout: 5))
            address.tap()
            address.typeText("stub.liaison.test")
            save("onboarding-self-hosted-\(suffix)")
            app.buttons["onboarding-connect"].tap()
            let email = app.textFields["onboarding-email"]
            XCTAssertTrue(email.waitForExistence(timeout: 5))
            email.tap()
            email.typeText("elodie@resonantaudiolabs.example")
            app.buttons["onboarding-send-code"].tap()
            XCTAssertTrue(app.textFields["onboarding-code-input"].waitForExistence(timeout: 5))
            save("sign-in-code-\(suffix)")
            app.terminate()
        }
    }

    func testCaptureSignedInScreens() throws {
        try XCTSkipIf(dir == nil, "LIAISON_SCREENSHOT_DIR not set")
        for dark in [false, true] {
            let suffix = dark ? "dark" : "light"
            let app = launch(["-LiaisonStubSignedIn"], dark: dark)
            XCTAssertTrue(app.descendants(matching: .any)["attention-a1"].waitForExistence(timeout: 10))
            save("home-\(suffix)")
            app.openTab(.threads)
            XCTAssertTrue(app.descendants(matching: .any)["thread-t1"].waitForExistence(timeout: 5))
            save("threads-\(suffix)")
            app.openTab(.you)
            XCTAssertTrue(app.descendants(matching: .any)["profile-header"].waitForExistence(timeout: 5))
            save("you-\(suffix)")
            app.terminate()
        }
        let offline = launch(["-LiaisonStubSignedIn", "-LiaisonStubOffline"])
        XCTAssertTrue(offline.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Offline.'")).firstMatch.waitForExistence(timeout: 10)
            || offline.descendants(matching: .any)["offline-banner"].exists)
        save("home-offline-light")
        offline.terminate()
    }
}
