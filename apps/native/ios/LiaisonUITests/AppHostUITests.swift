// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// The add-on container on its stand-in (`-LiaisonStubAppHost`): the fixture's view drawn in the
/// sandboxed frame under the native title, an approval the frame asks for decided in the host's
/// own dialog, an in-app link routed by the core and an undeclared one going nowhere, the hostile
/// view getting nothing through, and the error view with Retry. iPhone and iPad.
final class AppHostUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ view: String) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubAppHost", view, "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    func testAnApprovalIsDecidedInTheHostsDialogAndLinksGoWhereTheCoreSays() {
        let app = launch("Fixture")
        XCTAssertTrue(app.navigationBars["Fixture"].waitForExistence(timeout: 10), "the native title")
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.staticTexts["Fixture calls"].waitForExistence(timeout: 20), "the frame rendered")

        web.buttons["Ask to approve"].tap()
        let dialog = element(app, "apphost-decision")
        XCTAssertTrue(dialog.waitForExistence(timeout: 10), "drawn by the host, not the frame")
        XCTAssertTrue(app.staticTexts["Approve this request?"].exists)
        let message = element(app, "apphost-decision-message")
        XCTAssertTrue(message.label.contains("Delete item 1"), message.label)
        XCTAssertTrue(message.label.hasPrefix("parity-fixture asks you to decide"), "the asking app first: \(message.label)")
        // Confirm is live only after the dialog has been on screen for half a second (ACS-1).
        let approve = app.buttons["apphost-decision-confirm"]
        wait(for: [expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: approve)], timeout: 5)
        approve.tap()
        XCTAssertTrue(web.staticTexts["Decision sent"].waitForExistence(timeout: 10))

        web.links["Undeclared site"].tap()
        XCTAssertTrue(web.staticTexts["Fixture calls"].waitForExistence(timeout: 2), "the frame stays")
        XCTAssertEqual(element(app, "apphost-stub-path").label, "none", "an undeclared site opens nothing")

        web.links["Next fixture page"].tap()
        let path = element(app, "apphost-stub-path")
        XCTAssertTrue(path.waitForExistence(timeout: 5))
        wait(for: [expectation(for: NSPredicate(format: "label == %@", "/parity-fixture/next"), evaluatedWith: path)], timeout: 5)
    }

    func testCancellingTheDialogSendsNothing() {
        let app = launch("Fixture")
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.buttons["Ask to approve"].waitForExistence(timeout: 20))
        web.buttons["Ask to approve"].tap()
        XCTAssertTrue(element(app, "apphost-decision").waitForExistence(timeout: 10))
        app.buttons["apphost-decision-cancel"].tap()
        XCTAssertTrue(web.staticTexts.containing(NSPredicate(format: "label BEGINSWITH %@", "Decision refused")).firstMatch
            .waitForExistence(timeout: 10))
    }

    func testTheHostileViewGetsNothingThrough() {
        let app = launch("Hostile")
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.staticTexts["Hostile done"].waitForExistence(timeout: 30))
        let through = web.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", ": ok")).allElementsBoundByIndex
            .map { $0.label }.filter { !$0.hasPrefix("self-navigation") }
        XCTAssertEqual(through, [], "every hostile case refused")
        XCTAssertTrue(web.staticTexts.containing(NSPredicate(format: "label BEGINSWITH %@", "reach-native-handler: refused")).firstMatch.exists)
        XCTAssertEqual(element(app, "apphost-stub-path").label, "none")
        XCTAssertFalse(element(app, "apphost-decision").exists)
        app.terminate()
    }

    func testABundleThatDoesNotLoadShowsRetryAndBackLeaves() {
        let app = launch("Failed")
        let retry = element(app, "apphost-failed.retry")
        XCTAssertTrue(retry.waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["This app did not open"].exists)
        retry.tap()
        XCTAssertTrue(retry.waitForExistence(timeout: 15))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(element(app, "apphost-stub-open").waitForExistence(timeout: 5))
    }
}
