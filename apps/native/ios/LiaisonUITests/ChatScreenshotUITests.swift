// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// Screenshots of the conversation surfaces, light and dark, at the default text size and
/// at the largest accessibility size (S20). Each is attached to the test result; with
/// `LIAISON_SCREENSHOT_DIR` set (xcodebuild: `TEST_RUNNER_LIAISON_SCREENSHOT_DIR`) they are
/// also written there as PNG files.
final class ChatScreenshotUITests: XCTestCase {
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

    private func wait(_ app: XCUIApplication, _ id: String) {
        XCTAssertTrue(app.descendants(matching: .any)[id].firstMatch.waitForExistence(timeout: 10), id)
    }

    func testChatsList() {
        for v in variants {
            let app = launch(["-LiaisonStubTab", "threads"] + v.args)
            wait(app, "threads-list")
            sleep(1)
            shoot(app, "chats-\(v.name)")
            app.terminate()
        }
    }

    func testConversation() {
        for v in variants {
            let app = launch(["-LiaisonStubOpen", "liaison://thread/t2"] + v.args)
            wait(app, "thread-screen")
            wait(app, "typing-indicator")
            sleep(1)
            shoot(app, "thread-\(v.name)")
            app.terminate()
        }
    }

    /// D34: the conversation without the tab bar and its one composer box: empty with the
    /// keyboard down, typed and long with the keyboard up; back in Chats the tabs return; an
    /// agent's finished answer with nothing spinning (F125); a session and a ticket conversation.
    func testComposerBoxAndConversationsWithoutTheTabBar() {
        let long = (1...9).map { "Line \($0) of a longer reply that wraps." }.joined(separator: "\n")
        for v in variants {
            var app = launch(["-LiaisonStubOpen", "liaison://thread/t2"] + v.args)
            wait(app, "thread-screen")
            sleep(1)
            shoot(app, "d34-thread-empty-\(v.name)")
            let field = app.descendants(matching: .any)["composer.field"].firstMatch
            field.tap()
            _ = app.keyboards.firstMatch.waitForExistence(timeout: 5)
            field.typeText("Hello Amina")
            sleep(1)
            // The box stacks on the first letter; the field keeps the keyboard and every letter.
            XCTAssertEqual(field.value as? String, "Hello Amina")
            XCTAssertTrue(app.keyboards.firstMatch.exists, "the keyboard stays up when the box stacks")
            shoot(app, "d34-thread-typed-keyboard-\(v.name)")
            field.typeText("\n" + long)
            sleep(1)
            shoot(app, "d34-thread-long-keyboard-\(v.name)")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            wait(app, "threads-list")
            sleep(1)
            shoot(app, "d34-chats-after-back-\(v.name)")
            app.terminate()

            app = launch(["-LiaisonStubOpen", "liaison://thread/t-agent"] + v.args)
            wait(app, "thread-screen")
            let answer = app.descendants(matching: .any)["agent-turn-a2.text"].firstMatch
            let done = NSPredicate(format: "label CONTAINS 'It ships today.'")
            _ = XCTWaiter().wait(for: [expectation(for: done, evaluatedWith: answer)], timeout: 20)
            sleep(2)
            shoot(app, "d34-agent-done-\(v.name)")
            app.terminate()

            app = launch(["-LiaisonStubOpen", "liaison://session/ns1"] + v.args)
            wait(app, "session-screen")
            sleep(2)
            shoot(app, "d34-session-\(v.name)")
            app.terminate()

            app = launch(["-LiaisonStubOpen", "liaison://attention/tickets/ticket/t-1"] + v.args)
            sleep(4)
            shoot(app, "d34-ticket-\(v.name)")
            app.terminate()
        }
    }

    func testRepliesActionsAndNewMessage() {
        for v in variants {
            let app = launch(["-LiaisonStubOpen", "liaison://thread/t2"] + v.args)
            wait(app, "thread-screen")
            let message = app.descendants(matching: .any)["message-m2-5"].firstMatch
            if message.waitForExistence(timeout: 5) {
                message.tap()
                wait(app, "message-actions")
                sleep(1)
                shoot(app, "message-actions-\(v.name)")
                app.swipeDown(velocity: .fast)
            }
            app.terminate()

            let replies = launch(["-LiaisonStubOpen", "liaison://thread/t2"] + v.args)
            wait(replies, "thread-screen")
            let link = replies.descendants(matching: .any)["message-m2-2-replies"].firstMatch
            // Swipe in the messages, above the composer (two rows of buttons at the largest sizes).
            let messages = replies.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2))
            for _ in 0..<8 where !(link.exists && link.isHittable && link.frame.minY > 140) {
                messages.press(forDuration: 0.05, thenDragTo: messages.withOffset(CGVector(dx: 0, dy: 220)))
            }
            link.tap()
            wait(replies, "replies-screen")
            sleep(1)
            shoot(replies, "replies-\(v.name)")
            replies.terminate()

            let list = launch(["-LiaisonStubTab", "threads"] + v.args)
            wait(list, "chats-compose")
            list.descendants(matching: .any)["chats-compose"].firstMatch.tap()
            list.descendants(matching: .any)["chats-new-message"].firstMatch.tap()
            wait(list, "new-message")
            sleep(1)
            shoot(list, "new-message-\(v.name)")
            list.terminate()
        }
    }
}
