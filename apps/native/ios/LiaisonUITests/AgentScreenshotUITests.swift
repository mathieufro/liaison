// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// Screenshots of the agent and approval surfaces, light and dark, at the default text size
/// and the largest accessibility size (S20). Attached to the result; with
/// `LIAISON_SCREENSHOT_DIR` set (xcodebuild: `TEST_RUNNER_LIAISON_SCREENSHOT_DIR`) also
/// written there as PNG files.
final class AgentScreenshotUITests: XCTestCase {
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
            try? FileManager.default.createDirectory(at: URL(fileURLWithPath: dir), withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(device)-\(name).png"))
        }
    }

    private func el(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    private func wait(_ app: XCUIApplication, _ id: String) {
        XCTAssertTrue(el(app, id).waitForExistence(timeout: 15), id)
    }

    func testAgentConversation() {
        for v in variants {
            let app = launch(["-LiaisonStubOpen", "liaison://thread/t-agent"] + v.args)
            wait(app, "agent-turn-a1")
            sleep(3)
            shoot(app, "agent-turns-\(v.name)")
            // Scroll through the cards under the calls.
            for (i, id) in ["agent-turn-a1.author", "approval-a-1", "scope-request-s-1", "secret-request-sec-1", "bug-draft-d-1"].enumerated() {
                let card = el(app, id)
                let window = app.windows.firstMatch.frame
                for _ in 0..<12 {
                    if card.exists && card.frame.minY > window.minY + 90 && card.frame.minY < window.midY { break }
                    if card.exists && card.frame.minY >= window.midY { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
                }
                shoot(app, "agent-card-\(i + 1)-\(id)-\(v.name)")
            }
            app.terminate()
        }
    }

    func testHomeQueueApprovalsAndToast() {
        for v in variants {
            let app = launch(v.args)
            // The queue sits in Needs you, below the greeting and the brief: scroll to it.
            let all = el(app, "home-decisions-all")
            let window = app.windows.firstMatch.frame
            for _ in 0..<12 where !(all.waitForExistence(timeout: 1) && all.isHittable && all.frame.minY > window.minY + 120 && all.frame.maxY < window.maxY - 100) {
                if all.exists && all.frame.minY <= window.minY + 120 { app.swipeDown(velocity: .slow) } else { app.swipeUp(velocity: .slow) }
            }
            wait(app, "home-decisions")
            sleep(1)
            shoot(app, "home-decisions-\(v.name)")
            el(app, "home-decisions-all").tap()
            wait(app, "approvals-list")
            sleep(1)
            shoot(app, "approvals-\(v.name)")
            let approve = el(app, "approval-a-2.approve")
            for _ in 0..<6 where !(approve.exists && approve.isHittable) { app.swipeUp(velocity: .slow) }
            approve.tap()
            wait(app, "decision-toast")
            shoot(app, "decision-toast-\(v.name)")
            el(app, "decision-toast-undo-approval:a-2").tap()
            let deny = el(app, "approval-a-1.deny")
            for _ in 0..<6 where !(deny.exists && deny.isHittable) { app.swipeDown(velocity: .slow) }
            deny.tap()
            wait(app, "approval-a-1.denyReason")
            sleep(1)
            shoot(app, "deny-sheet-\(v.name)")
            el(app, "approval-a-1.denyCancel").tap()
            let edit = el(app, "approval-a-1.edit")
            if edit.waitForExistence(timeout: 5) {
                edit.tap()
                wait(app, "edit-payload")
                sleep(1)
                shoot(app, "edit-payload-\(v.name)")
            }
            app.terminate()
        }
    }
}
