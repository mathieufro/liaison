// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// Screenshots of Home, Search, Sessions, the recorder and the bug report, light and dark,
/// at the default and the largest accessibility text size (S20). The stand-in core pins
/// its clock and time zone, so they read the same on every machine. With
/// `LIAISON_SCREENSHOT_DIR` set (xcodebuild: `TEST_RUNNER_LIAISON_SCREENSHOT_DIR`) they are
/// also written there as PNG files.
final class HomeScreenshotUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = true
    }

    private struct Variant {
        let name: String
        let args: [String]
    }

    private let variants = [
        Variant(name: "light", args: []),
        Variant(name: "dark", args: ["-LiaisonStubDark"]),
        Variant(name: "light-ax5", args: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
        Variant(name: "dark-ax5", args: ["-LiaisonStubDark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
    ]

    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func shoot(_ app: XCUIApplication, _ name: String) {
        let shot = app.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["LIAISON_SCREENSHOT_DIR"], !dir.isEmpty {
            let device = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
            let url = URL(fileURLWithPath: dir).appendingPathComponent("\(device)-\(name).png")
            try? FileManager.default.createDirectory(at: URL(fileURLWithPath: dir), withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: url)
        }
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func wait(_ app: XCUIApplication, _ id: String) {
        XCTAssertTrue(element(app, id).waitForExistence(timeout: 10), id)
    }

    /// P8-F32: the approval card's "Last message" time reads as a date and time on the device, never as the server wrote it.
    func testApprovalCardTimeReadsInTheDevicesWords() {
        let app = launch([])
        wait(app, "home-status")
        // The cards sit under the approvals row, below the fold of a lazy list.
        let line = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Last message: Dec 2, 2026'")).firstMatch
        for _ in 0..<6 where !(line.exists && line.isHittable) { app.swipeUp() }
        XCTAssertTrue(line.waitForExistence(timeout: 10), app.debugDescription)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS '2026-12-02T'")).firstMatch.exists)
        shoot(app, "p8-approval-time-light")
    }

    func testHome() {
        for v in variants {
            let app = launch(v.args)
            wait(app, "home-status")
            sleep(1)
            shoot(app, "home-\(v.name)")
            (element(app, "home-mark-all").exists ? element(app, "home-mark-all") : app.buttons["Mark all as read"]).tap()
            wait(app, "home-notice-undo")
            shoot(app, "home-marked-\(v.name)")
            app.terminate()
        }
    }

    func testSearch() {
        for v in variants {
            let app = launch(["-LiaisonStubTab", "search"] + v.args)
            wait(app, "search-screen")
            sleep(1)
            shoot(app, "search-recent-\(v.name)")
            // At the largest sizes the recent row sits under the keyboard: type the query instead.
            let recent = element(app, "search-recent-studio monitors")
            if !v.name.hasSuffix("ax5") && recent.isHittable {
                recent.tap()
            } else {
                app.searchFields.firstMatch.typeText("studio monitors\n")
            }
            wait(app, "search-range")
            sleep(1)
            shoot(app, "search-results-\(v.name)")
            app.terminate()
        }
    }

    func testSessions() {
        for v in variants {
            let app = launch(["-LiaisonStubOpen", "liaison://session/ns1"] + v.args)
            wait(app, "session-composer")
            sleep(2)
            shoot(app, "session-\(v.name)")
            app.navigationBars.buttons.firstMatch.tap()
            wait(app, "session-row-ns1")
            sleep(1)
            shoot(app, "sessions-\(v.name)")
            app.terminate()
        }
    }

    func testRecorderAndBugReport() {
        for v in variants {
            let app = launch(["-LiaisonStubOpen", "liaison://thread/t2"] + v.args)
            wait(app, "dictation.mic")
            element(app, "dictation.mic").tap()
            wait(app, "dictation.stop")
            sleep(2)
            shoot(app, "recorder-\(v.name)")
            element(app, "dictation.discard").tap()
            app.terminate()

            let you = launch(["-LiaisonStubTab", "you"] + v.args)
            let entry = element(you, "settings-bug-report")
            for _ in 0..<6 where !(entry.exists && entry.isHittable) { you.swipeUp(velocity: .slow) }
            entry.tap()
            wait(you, "bug-report-text")
            element(you, "bug-report-text").tap()
            element(you, "bug-report-text").typeText("The export drops the last row")
            let attached = element(you, "bug-report-show-attached")
            // The keyboard is up and the text is large: scroll as far as it takes.
            for _ in 0..<16 where !(attached.exists && attached.isHittable) { you.swipeUp(velocity: .slow) }
            attached.tap()
            wait(you, "bug-report-attached")
            sleep(1)
            shoot(you, "bug-report-\(v.name)")
            you.terminate()
        }
    }
}
