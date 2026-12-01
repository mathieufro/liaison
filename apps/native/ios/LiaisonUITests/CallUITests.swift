// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// The call screen end to end on the stub app (`-LiaisonStubCall 4`: a live call with four
/// people and a stand-in engine): the controls in the web's order, Mute, More with the
/// transcription switch, the controls hiding and coming back, minimise to the strip, back
/// to the call, and Leave.
final class CallUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-LiaisonStubCall", "4",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func el(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    /// A control of the bar, brought back first if the controls hid (they hide after 4 s).
    private func control(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        let e = el(app, id)
        if !e.exists {
            el(app, "call.screen").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            _ = e.waitForExistence(timeout: 3)
        }
        return e
    }

    func testControlsInTheWebsOrder() {
        let app = launch()
        XCTAssertTrue(el(app, "call.mute").waitForExistence(timeout: 15))
        let xs = ["call.mute", "call.camera", "call.more", "call.leave"].map { el(app, $0).frame.midX }
        XCTAssertEqual(xs, xs.sorted(), "mic, camera, more, Leave from left to right")
        XCTAssertFalse(el(app, "call.share").exists, "this phone cannot present yet: Share is in More, unavailable")
        XCTAssertTrue(el(app, "call.badge").exists, "the transcription state shows")
        XCTAssertFalse(el(app, "call.selfView").exists, "from three people on, this device is a grid tile")
        XCTAssertTrue(el(app, "call.tile.me:phone").exists)
    }

    func testMuteMoreMinimiseBackAndLeave() {
        let app = launch()
        let mute = el(app, "call.mute")
        XCTAssertTrue(mute.waitForExistence(timeout: 15))
        XCTAssertEqual(mute.label, "Mute")
        mute.tap()
        XCTAssertEqual(el(app, "call.mute").label, "Unmute")

        control(app, "call.more").tap()
        XCTAssertTrue(el(app, "call.more.transcription").waitForExistence(timeout: 5))
        el(app, "call.more.transcription").swipeUp()
        XCTAssertTrue(el(app, "call.more.ring").waitForExistence(timeout: 3), "a group call offers Ring…")
        XCTAssertTrue(el(app, "call.more.invite").exists)
        XCTAssertTrue(el(app, "call.more.settings").exists)
        el(app, "call.more.close").tap()

        control(app, "call.minimise").tap()
        XCTAssertTrue(el(app, "call.strip").waitForExistence(timeout: 5))
        el(app, "call.strip.back").tap()
        XCTAssertTrue(el(app, "call.leave").waitForExistence(timeout: 5))

        control(app, "call.leave").tap()
        XCTAssertTrue(el(app, "call.screen").waitForNonExistence(timeout: 5))
        XCTAssertFalse(el(app, "call.strip").exists)
    }

    func testTheControlsHideAndComeBackOnATap() {
        let app = launch()
        let leave = el(app, "call.leave")
        XCTAssertTrue(leave.waitForExistence(timeout: 15))
        XCTAssertTrue(leave.waitForNonExistence(timeout: 8), "hidden after a few seconds untouched")
        XCTAssertTrue(el(app, "call.badge").exists, "the transcription state never hides")
        el(app, "call.screen").tap()
        XCTAssertTrue(el(app, "call.leave").waitForExistence(timeout: 3))
    }

    func testPeopleOpenAsASheetOnIPhone() throws {
        let app = launch()
        XCTAssertTrue(el(app, "call.people").waitForExistence(timeout: 15))
        control(app, "call.people").tap()
        XCTAssertTrue(el(app, "call.panel").waitForExistence(timeout: 5))
        if !el(app, "call.person.u1:device").waitForExistence(timeout: 3) {
            try? app.debugDescription.write(toFile: "/Volumes/Minimac/tmp/mathieu/b4a9-t34-tree.txt", atomically: true, encoding: .utf8)
        }
        XCTAssertTrue(el(app, "call.person.u1:device").exists)
    }
}
