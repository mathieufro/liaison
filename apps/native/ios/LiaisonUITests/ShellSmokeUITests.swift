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
        app.tabBars.buttons["You"].tap()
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

    func testTheOfflineLineSitsBelowTheIPadsTabBar() throws {
        // The floating tab bar is the iPad's; a phone keeps its bar at the bottom.
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .pad, "the floating tab bar is the iPad's")
        let app = launch(["-LiaisonStubSignedIn", "-LiaisonStubOffline"])
        let banner = app.descendants(matching: .any)["offline-banner"]
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        // The tab bar nests two elements with this identifier: the first is the tab.
        let home = app.descendants(matching: .any)["tab-home"].firstMatch
        XCTAssertTrue(home.exists)
        XCTAssertGreaterThanOrEqual(banner.frame.minY, home.frame.maxY, "Home's offline line is not under the tab bar")
        app.descendants(matching: .any)["tab-threads"].firstMatch.tap()
        XCTAssertTrue(banner.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(banner.frame.minY, home.frame.maxY, "Threads' offline line is not under the tab bar")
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
            app.tabBars.buttons["Threads"].tap()
            XCTAssertTrue(app.descendants(matching: .any)["thread-t1"].waitForExistence(timeout: 5))
            save("threads-\(suffix)")
            app.tabBars.buttons["You"].tap()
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
