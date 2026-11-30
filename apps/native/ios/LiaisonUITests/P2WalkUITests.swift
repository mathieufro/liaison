// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// Findings of the P2 close walk on screen (P2W-6, -7, -11, -13, -14), on the stand-in core.
/// Run with the `LiaisonUITests` scheme.
final class P2WalkUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = [], waitFor id: String = "home-list") -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        XCTAssertTrue(app.descendants(matching: .any)[id].firstMatch.waitForExistence(timeout: 10))
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// P2W-6: the trivial confirm points at the button that opened it.
    func testTheSignOutConfirmOpensAtItsButton() {
        let app = launch(["-LiaisonStubTab", "you"], waitFor: "you-screen")
        let signOut = app.buttons["settings-sign-out"].firstMatch
        XCTAssertTrue(signOut.waitForExistence(timeout: 5))
        if !signOut.isHittable { app.swipeUp() }
        signOut.tap()
        let confirm = app.buttons["settings-sign-out-confirm"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        let distance = abs(confirm.frame.midY - signOut.frame.midY)
        XCTAssertLessThan(distance, 260, "the dialog sits by Sign out (\(confirm.frame) vs \(signOut.frame))")
    }

    /// P2W-7: no passcode, so no lock; the row says what to do.
    func testAppLockWithoutAPasscodeSaysWhy() {
        let app = launch(["-LiaisonStubTab", "you", "-LiaisonStubNoDeviceLock"], waitFor: "you-screen")
        XCTAssertTrue(element(app, "app-lock-unavailable").waitForExistence(timeout: 5))
        XCTAssertFalse(app.switches["settings-app-lock"].firstMatch.isEnabled)
    }

    /// P2W-11: VoiceOver reads the name once.
    func testTheProfileHeaderReadsTheNameOnce() {
        let app = launch(["-LiaisonStubTab", "you"], waitFor: "you-screen")
        let header = element(app, "profile-header")
        XCTAssertTrue(header.waitForExistence(timeout: 5))
        XCTAssertEqual(header.label.components(separatedBy: "Elodie Vasseur").count - 1, 1, header.label)
        XCTAssertTrue(header.label.contains("elodie@resonantaudiolabs.example"), header.label)
        XCTAssertFalse(header.label.contains("\u{200B}"), "the address reads as written")
    }

    /// P2W-13: the confirm sheet's controls keep their own ids under the container's.
    func testTheConnectLinkConfirmControlsHaveTheirOwnIds() {
        let app = launch(["-LiaisonStubOpen", "liaison://connect?server=https%3A%2F%2Fexample.org"], waitFor: "server-switch-confirm")
        XCTAssertTrue(app.buttons["server-switch-connect"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["server-switch-cancel"].exists)
        XCTAssertTrue(element(app, "server-switch-host").exists)
    }

    /// P2W-13: the 426 screen's Update keeps its id.
    func testTheUpdateRequiredActionHasItsOwnId() {
        let app = launch(["-LiaisonStubUpdateRequired"], waitFor: "client-update-required")
        XCTAssertTrue(app.buttons["update-required-action"].waitForExistence(timeout: 5))
    }

    /// P2W-14: every licence row can be addressed.
    func testLicenceRowsHaveIds() {
        let app = launch(["-LiaisonStubTab", "you"], waitFor: "you-screen")
        let about = element(app, "settings-about")
        if !about.isHittable { app.swipeUp() }
        about.tap()
        element(app, "about-licences").tap()
        XCTAssertTrue(element(app, "licence-Ktor").waitForExistence(timeout: 5))
    }
}
