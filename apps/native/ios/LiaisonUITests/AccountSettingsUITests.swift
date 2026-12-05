// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// You's in-place settings and the account screens before a session, on the stand-in core:
/// Notifications preferences, Sidebar (the Work list follows), two-step setup from Security,
/// forgot password, joining from an invitation, and the admins' two-step gate.
/// Run with the `LiaisonUITests` scheme.
final class AccountSettingsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(signedIn: Bool, _ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub"] + (signedIn ? ["-LiaisonStubSignedIn"] : []) + ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    private func tapYou(_ app: XCUIApplication) {
        (app.tabBars.buttons["You"].exists ? app.tabBars.buttons["You"] : app.buttons["tab-you"].firstMatch).tap()
    }

    /// Back to You's menu from one of its screens. On the iPad the menu stays beside the screen
    /// (the bar's first button there hides the sidebar instead).
    private func backToYou(_ app: XCUIApplication) {
        guard UIDevice.current.userInterfaceIdiom != .pad else { return }
        app.navigationBars.buttons.element(boundBy: 0).tap()
    }

    private func scrollTo(_ app: XCUIApplication, _ e: XCUIElement, _ tries: Int = 8) {
        var n = 0
        while !e.isHittable && n < tries { app.swipeUp(); n += 1 }
    }

    private func type(_ app: XCUIApplication, _ field: XCUIElement, _ text: String) {
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(text)
    }

    private func selfHostedPassword(_ app: XCUIApplication) {
        app.buttons["onboarding-self-hosted"].tap()
        type(app, app.textFields["onboarding-address-input"], "stub.liaison.test")
        app.buttons["onboarding-connect"].tap()
        XCTAssertTrue(element(app, "onboarding-server-host").waitForExistence(timeout: 5))
        app.buttons["onboarding-use-password"].tap()
        type(app, app.textFields["onboarding-email"], "elodie@resonantaudiolabs.example")
    }

    func testNotificationsSidebarAndTwoStepSetupFromYou() {
        let app = launch(signedIn: true)
        XCTAssertTrue(element(app, "home-list").waitForExistence(timeout: 10))
        tapYou(app)
        element(app, "settings-notifications").tap()
        let off = element(app, "you.notifications.kind.direct.off")
        scrollTo(app, off)
        XCTAssertTrue(off.waitForExistence(timeout: 5))
        off.tap()
        XCTAssertTrue(off.isSelected)
        backToYou(app)

        element(app, "you.row.sidebar").tap()
        let tickets = app.switches["you.sidebar.switch.tickets"]
        XCTAssertTrue(tickets.waitForExistence(timeout: 5))
        tickets.switches.firstMatch.exists ? tickets.switches.firstMatch.tap() : tickets.tap()
        backToYou(app)
        (app.tabBars.buttons["Work"].exists ? app.tabBars.buttons["Work"] : app.buttons["tab-work"].firstMatch).tap()
        XCTAssertTrue(element(app, "work-contacts").waitForExistence(timeout: 5))
        XCTAssertFalse(element(app, "work-tickets").exists, "a hidden row leaves the Work list")

        tapYou(app)
        element(app, "settings-security").tap()
        element(app, "security-two-factor").tap()
        element(app, "you.twoFactor.send").tap()
        type(app, app.textFields["you.twoFactor.emailCode"], "123456")
        element(app, "you.twoFactor.continue").tap()
        XCTAssertTrue(element(app, "you.twoFactor.secret").waitForExistence(timeout: 5))
        let saved = element(app, "you.twoFactor.saved")
        scrollTo(app, saved)
        saved.tap()
        type(app, app.textFields["you.twoFactor.code"], "123456")
        element(app, "you.twoFactor.confirm").tap()
        XCTAssertTrue(element(app, "you.twoFactor.done").waitForExistence(timeout: 5))
    }

    func testForgotPasswordSetsANewOneFromTheEmailedLink() {
        let app = launch(signedIn: false)
        selfHostedPassword(app)
        element(app, "onboarding-forgot-password").tap()
        element(app, "onboarding-reset-send").tap()
        type(app, app.textFields["onboarding-reset-link-input"], "https://stub.liaison.test/reset-password/confirm?token=reset-token-for-tests-00000")
        element(app, "onboarding-reset-link-continue").tap()
        type(app, app.secureTextFields["onboarding-reset-password"], "correct horse battery")
        type(app, app.secureTextFields["onboarding-reset-password-again"], "correct horse battery")
        element(app, "onboarding-reset-save").tap()
        XCTAssertTrue(element(app, "onboarding-reset-done").waitForExistence(timeout: 5))
        element(app, "onboarding-reset-sign-in").tap()
        XCTAssertTrue(app.secureTextFields["onboarding-password-input"].waitForExistence(timeout: 5))
    }

    func testAPastedInvitationJoinsAndAnAdminMustSetUpTwoStepFirst() {
        let app = launch(signedIn: false, ["-LiaisonStubSecondFactorGate"])
        app.buttons["onboarding-self-hosted"].tap()
        type(app, app.textFields["onboarding-address-input"], "https://stub.liaison.test/register?token=invite-token-for-tests-0000")
        app.buttons["onboarding-connect"].tap()
        type(app, app.textFields["onboarding-join-name"], "Ada Lovelace")
        element(app, "onboarding-join-submit").tap()
        XCTAssertTrue(element(app, "you.twoFactor.gate").waitForExistence(timeout: 10), "the gate comes before the tabs")
        XCTAssertFalse(element(app, "home-list").exists)
        element(app, "you.twoFactor.send").tap()
        type(app, app.textFields["you.twoFactor.emailCode"], "123456")
        element(app, "you.twoFactor.continue").tap()
        let saved = element(app, "you.twoFactor.saved")
        XCTAssertTrue(saved.waitForExistence(timeout: 5))
        scrollTo(app, saved)
        saved.tap()
        type(app, app.textFields["you.twoFactor.code"], "123456")
        element(app, "you.twoFactor.confirm").tap()
        XCTAssertTrue(element(app, "home-list").waitForExistence(timeout: 10), "on: the tabs open")
    }
}
