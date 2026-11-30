// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// S19: the app lock's cover sits above everything the app presents. The sign-out
/// confirmation dialog is open when the app goes to the background; back in front, the
/// cover (its own window, above the alert level) is what takes the taps and the only thing
/// accessibility sees, never the dialog or the screen under it.
/// The stub's Face ID accepts at launch and refuses after. Run with the `LiaisonUITests` scheme.
final class AppLockUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    func testTheCoverIsAboveAnOpenDialogAfterABackground() {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-LiaisonStubAppLock", "-AppleLanguages", "(en)",
                               "-LiaisonStubTab", "you"]
        app.launch()
        let signOut = app.buttons["settings-sign-out"]
        XCTAssertTrue(signOut.waitForExistence(timeout: 10), "the launch prompt unlocked")
        signOut.tap()
        let confirm = app.buttons["settings-sign-out-confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "the dialog is open")

        XCUIDevice.shared.press(.home)
        _ = app.wait(for: .runningBackgroundSuspended, timeout: 5)
        app.activate()
        let unlock = app.buttons["app-lock-unlock"]
        XCTAssertTrue(unlock.waitForExistence(timeout: 10), "the refused prompt leaves the cover up")
        XCTAssertTrue(unlock.isHittable)
        // Accessibility (VoiceOver, and XCUITest, which reads the same tree) sees the cover
        // alone: neither the dialog nor the screen under it can be read or activated.
        XCTAssertFalse(confirm.exists, "the dialog is out of reach while locked")
        XCTAssertFalse(signOut.exists, "the screen under the cover is out of reach while locked")
        XCTAssertFalse(app.tabBars.firstMatch.exists, "the tab bar is out of reach while locked")
    }
}
