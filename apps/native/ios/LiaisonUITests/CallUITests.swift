// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// The call screen end to end on the stub app (`-LiaisonStubCall 4`: a live call with four
/// people and a stand-in engine): the controls in the web's order, Mute, More with the
/// transcription switch, the controls hiding and coming back, minimise to the strip, back
/// to the call, Leave, and the guest invite's "email them the summary and transcript" option.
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
        let xs = ["call.mute", "call.camera", "call.share", "call.more", "call.leave"].map { el(app, $0).frame.midX }
        XCTAssertEqual(xs, xs.sorted(), "mic, camera, share, more, Leave from left to right")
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
        XCTAssertTrue(el(app, "call.more.invite").waitForExistence(timeout: 3), "the sheet may still be settling after the swipe")
        XCTAssertTrue(el(app, "call.more.settings").waitForExistence(timeout: 3))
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

    /// Invite a guest from More: "Email them the summary and transcript after the call" shows,
    /// off by default, and turns on with a tap (#738). The screenshot goes to the run's
    /// attachments, and to LIAISON_SCREENSHOT_DIR when the runner sets it.
    func testTheGuestInviteOffersTheSummaryEmailOffByDefault() {
        let app = launch()
        XCTAssertTrue(el(app, "call.more").waitForExistence(timeout: 15))
        control(app, "call.more").tap()
        XCTAssertTrue(el(app, "call.more.transcription").waitForExistence(timeout: 5))
        el(app, "call.more.transcription").swipeUp()
        XCTAssertTrue(el(app, "call.more.invite").waitForExistence(timeout: 3))
        el(app, "call.more.invite").tap()

        let field = el(app, "call.invite.field")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        let toggle = app.switches["call.invite.emailAfterCall"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 3))
        XCTAssertTrue(toggle.label.contains("summary and transcript"), toggle.label)
        XCTAssertEqual(toggle.value as? String, "0", "off until the inviter ticks it")
        field.tap()
        field.typeText("paul@example.com")
        toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        XCTAssertEqual(toggle.value as? String, "1")
        XCTAssertTrue(el(app, "call.invite.send").isEnabled)
        shoot(app, "call-invite-email-after-call")
    }

    /// Share presents this phone's screen (the stand-in engine says yes as the system picker
    /// would): "You are presenting" shows with Stop; Stop ends it; Share again and the Share
    /// control itself (now "Stop presenting") ends it too.
    func testShareStartsAndStopsPresenting() {
        let app = launch()
        XCTAssertTrue(el(app, "call.share").waitForExistence(timeout: 15))
        XCTAssertEqual(el(app, "call.share").label, "Share screen")
        control(app, "call.share").tap()
        XCTAssertTrue(el(app, "call.presenting").waitForExistence(timeout: 5))
        XCTAssertEqual(el(app, "call.share").label, "Stop presenting")
        shoot(app, "call-presenting")
        el(app, "call.stopPresenting").tap()
        XCTAssertTrue(el(app, "call.presenting").waitForNonExistence(timeout: 5))

        control(app, "call.share").tap()
        XCTAssertTrue(el(app, "call.presenting").waitForExistence(timeout: 5))
        control(app, "call.share").tap()
        XCTAssertTrue(el(app, "call.presenting").waitForNonExistence(timeout: 5))
    }

    /// The invite sheet lists the call's guests with where they are, and Withdraw takes one
    /// out (their row then says Withdrawn, with no button).
    func testTheGuestListShowsAndWithdraws() {
        let app = launch()
        XCTAssertTrue(el(app, "call.more").waitForExistence(timeout: 15))
        control(app, "call.more").tap()
        XCTAssertTrue(el(app, "call.more.transcription").waitForExistence(timeout: 5))
        el(app, "call.more.transcription").swipeUp()
        XCTAssertTrue(el(app, "call.more.invite").waitForExistence(timeout: 3))
        el(app, "call.more.invite").tap()

        XCTAssertTrue(el(app, "call.invite.field").waitForExistence(timeout: 5))
        let paul = el(app, "call.guest.link-a")
        // The sheet opens at half height: the list may sit below its fold.
        if !paul.waitForExistence(timeout: 3) { el(app, "call.invite.field").swipeUp() }
        XCTAssertTrue(paul.waitForExistence(timeout: 5))
        XCTAssertTrue(el(app, "call.guests").exists, "the Guests heading")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Paul Durand'")).firstMatch.exists)
        XCTAssertTrue(el(app, "call.guest.link-b").exists, "an invited guest is listed by address")
        shoot(app, "call-guests")
        el(app, "call.guest.link-a.withdraw").tap()
        XCTAssertTrue(el(app, "call.guest.link-a.withdraw").waitForNonExistence(timeout: 5))
        XCTAssertTrue(el(app, "call.guest.link-b.withdraw").exists)
    }

    private func shoot(_ app: XCUIApplication, _ name: String) {
        let shot = app.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["LIAISON_SCREENSHOT_DIR"], !dir.isEmpty {
            let url = URL(fileURLWithPath: dir).appendingPathComponent("iphone-\(name).png")
            try? FileManager.default.createDirectory(at: URL(fileURLWithPath: dir), withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: url)
        }
    }
}
