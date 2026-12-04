// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// You on the stand-in core: deletion within three taps of the tab bar (App Store
/// 5.1.1(v)), the code flow to the end, the sole member's workspace deletion, the
/// servers list and About's links. Run with the `LiaisonUITests` scheme.
final class YouUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)["home-list"].waitForExistence(timeout: 10))
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id]
    }

    /// Tap 1: the You tab. Tap 2: Security. Tap 3: Delete my account.
    private func openDeletion(_ app: XCUIApplication) {
        (app.tabBars.buttons["You"].exists ? app.tabBars.buttons["You"] : app.buttons["tab-you"].firstMatch).tap()
        element(app, "settings-security").firstMatch.tap()
        let row = element(app, "security-delete-account").firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(element(app, "account-delete-screen").firstMatch.waitForExistence(timeout: 5), "deletion is 3 taps from You")
    }

    private func enterCodeAndConfirm(_ app: XCUIApplication) {
        element(app, "account-delete-send-code").firstMatch.tap()
        let field = app.textFields["account-delete-code"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "account-delete-demo-code").firstMatch.exists)
        field.tap()
        field.typeText("123456")
        let confirm = app.buttons["account-delete-confirm"]
        if !confirm.isHittable { app.swipeUp() }
        confirm.tap()
        let final = app.buttons["account-delete-final-confirm"].firstMatch
        XCTAssertTrue(final.waitForExistence(timeout: 5), "one last trivial confirm")
        final.tap()
    }

    func testDeleteMyAccountWithTheEmailedCode() {
        let app = launch()
        openDeletion(app)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'email us'")).firstMatch.exists)
        enterCodeAndConfirm(app)
        XCTAssertTrue(element(app, "account-deleted").firstMatch.waitForExistence(timeout: 5))
        attach(app, "you-account-deleted")
        app.buttons["account-deleted-done"].tap()
        XCTAssertTrue(element(app, "onboarding-sign-in").firstMatch.waitForExistence(timeout: 5)
            || element(app, "onboarding-address").firstMatch.exists
            || element(app, "onboarding-cloud").firstMatch.exists)
    }

    func testDeleteMyAccountWithThePasswordInsteadOfACode() {
        let app = launch()
        openDeletion(app)
        let usePassword = app.buttons["account-delete-use-password"]
        if !usePassword.isHittable { app.swipeUp() }
        usePassword.tap()
        let field = app.secureTextFields["account-delete-password"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["account-delete-code"].exists, "no code field on the password path")
        field.tap()
        field.typeText("correct horse")
        attach(app, "you-delete-password")
        let confirm = app.buttons["account-delete-confirm"]
        if !confirm.isHittable { app.swipeUp() }
        confirm.tap()
        let final = app.buttons["account-delete-final-confirm"].firstMatch
        XCTAssertTrue(final.waitForExistence(timeout: 5), "one last trivial confirm")
        final.tap()
        XCTAssertTrue(element(app, "account-deleted").firstMatch.waitForExistence(timeout: 5))
    }

    func testSoleMemberDeletesTheWorkspaceWithTheSameCode() {
        let app = launch(["-LiaisonStubSoleMember"])
        openDeletion(app)
        enterCodeAndConfirm(app)
        let timing = element(app, "account-delete-workspace-timing").firstMatch
        XCTAssertTrue(timing.waitForExistence(timeout: 5))
        // The stand-in is a self-hosted server: the timing it states, not one from the host name.
        XCTAssertTrue(timing.label.contains("at once"), timing.label)
        attach(app, "you-delete-workspace")
        let confirm = app.buttons["account-delete-confirm"]
        if !confirm.isHittable { app.swipeUp() }
        confirm.tap()
        let final = app.buttons["account-delete-final-confirm"].firstMatch
        XCTAssertTrue(final.waitForExistence(timeout: 5))
        final.tap()
        XCTAssertTrue(element(app, "account-deleted").firstMatch.waitForExistence(timeout: 5))
    }

    func testYouRowsServersAndAbout() {
        let app = launch()
        (app.tabBars.buttons["You"].exists ? app.tabBars.buttons["You"] : app.buttons["tab-you"].firstMatch).tap()
        XCTAssertTrue(element(app, "you-screen").firstMatch.waitForExistence(timeout: 5))
        attach(app, "you-root")
        element(app, "settings-security").firstMatch.tap()
        XCTAssertTrue(element(app, "security-two-factor").firstMatch.waitForExistence(timeout: 5))
        attach(app, "you-security")
        app.backToList()
        element(app, "settings-servers").firstMatch.tap()
        XCTAssertTrue(element(app, "server-row-stub.liaison.test").firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "servers-add").firstMatch.exists)
        attach(app, "you-servers")
        app.backToList()
        let about = element(app, "settings-about").firstMatch
        if !about.isHittable { app.swipeUp() }
        about.tap()
        XCTAssertTrue(element(app, "about-privacy").firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "about-terms").firstMatch.exists)
        element(app, "about-licences").firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Ktor"].waitForExistence(timeout: 5))
        attach(app, "you-licences")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
