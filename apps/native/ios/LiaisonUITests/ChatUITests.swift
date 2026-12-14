// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// The conversations on the stand-in core (`-LiaisonStub`): the Chats list and its
/// sections, a conversation with sending, editing, deleting and reactions, the replies
/// screen, the "@" picker, the new message screen, archived threads, typing, and the
/// 500-message fling budget (S21). Run with the `LiaisonUITests` scheme.
final class ChatUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func openThread(_ id: String, _ extra: [String] = []) -> XCUIApplication {
        let app = launch(["-LiaisonStubOpen", "liaison://thread/\(id)"] + extra)
        XCTAssertTrue(element(app, "thread-screen").waitForExistence(timeout: 10))
        return app
    }

    func testChatsListShowsSectionsAndOpensAConversation() {
        let app = launch(["-LiaisonStubTab", "threads"])
        XCTAssertTrue(element(app, "threads-list").waitForExistence(timeout: 10))
        for section in ["chats-section-agents", "chats-section-unread", "chats-section-dms", "chats-section-channels"] {
            XCTAssertTrue(element(app, section).waitForExistence(timeout: 5), section)
        }
        XCTAssertTrue(element(app, "thread-t2").label.contains("2 unread"), "the unread count shows")
        let more = element(app, "chats-more-channels")
        for _ in 0..<4 where !more.exists { element(app, "threads-list").swipeUp() }
        XCTAssertTrue(more.waitForExistence(timeout: 5), "channels fold after three")
        more.tap()
        for _ in 0..<3 where !element(app, "thread-t9").exists { element(app, "threads-list").swipeUp() }
        XCTAssertTrue(element(app, "thread-t9").waitForExistence(timeout: 5), "the folded channels expand")
        element(app, "threads-list").swipeDown()
        element(app, "threads-list").swipeDown()
        element(app, "thread-t3").tap()
        XCTAssertTrue(element(app, "thread-screen").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "message-m3-2-deleted").waitForExistence(timeout: 5), "a deleted message reads as deleted")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(element(app, "threads-list").waitForExistence(timeout: 5))
    }

    // ---- D34: a conversation replaces the tab bar ----------------------------------------

    /// Whether the tab bar is on screen: present and hittable (a hidden bar can stay in the
    /// tree off screen, so presence alone says nothing).
    private func tabBarShown(_ app: XCUIApplication) -> Bool {
        let bar = app.tabBars.firstMatch
        return bar.exists && bar.isHittable && bar.frame.minY < app.windows.firstMatch.frame.maxY - 1
    }

    private func waitTabBar(_ app: XCUIApplication, shown: Bool, _ why: String, file: StaticString = #filePath, line: UInt = #line) {
        let deadline = Date().addingTimeInterval(5)
        while tabBarShown(app) != shown, Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.2)) }
        XCTAssertEqual(tabBarShown(app), shown, why, file: file, line: line)
    }

    /// On iPhone a conversation opened from Chats takes the tab bar's place, its composer at the
    /// foot of the screen; Back (the button and the edge swipe) returns to Chats with the tabs.
    func testAConversationReplacesTheTabBarAndBackBringsItBack() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "a regular width keeps its sidebar and tabs")
        let app = launch(["-LiaisonStubTab", "threads"])
        XCTAssertTrue(element(app, "threads-list").waitForExistence(timeout: 10))
        waitTabBar(app, shown: true, "Chats shows the tab bar")
        element(app, "thread-t2").tap()
        XCTAssertTrue(element(app, "thread-screen").waitForExistence(timeout: 5))
        waitTabBar(app, shown: false, "the conversation replaces the tab bar")
        let send = element(app, "composer.send")
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        let window = app.windows.firstMatch.frame
        XCTAssertGreaterThan(send.frame.maxY, window.maxY - 90, "the composer sits on the bottom safe area, where the tab bar was")
        XCTAssertTrue(element(app, "composer.attach").isHittable && element(app, "composer.send").isHittable)
        app.tapBack()
        XCTAssertTrue(element(app, "threads-list").waitForExistence(timeout: 5))
        waitTabBar(app, shown: true, "back brings the tab bar back")

        // The edge swipe is a way back too.
        element(app, "thread-t2").tap()
        XCTAssertTrue(element(app, "thread-screen").waitForExistence(timeout: 5))
        waitTabBar(app, shown: false, "hidden again in the conversation")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        XCTAssertTrue(element(app, "threads-list").waitForExistence(timeout: 5), "the edge swipe goes back")
        waitTabBar(app, shown: true, "the tab bar is back after the swipe")
    }

    /// A link (or a notification) opening a conversation lands in the same state: no tab bar,
    /// and Back to Chats with the tabs.
    func testALinkedConversationHasNoTabBarAndAWorkingBack() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "a regular width keeps its sidebar and tabs")
        let app = openThread("t2")
        waitTabBar(app, shown: false, "a linked conversation replaces the tab bar")
        app.tapBack()
        XCTAssertTrue(element(app, "threads-list").waitForExistence(timeout: 5))
        waitTabBar(app, shown: true, "back from a linked conversation brings the tabs")
    }

    /// The composer is one box: attach, the field and Send on its one row (the enclosure itself
    /// is checked in pixels); Send fills only with something to send.
    func testTheComposerIsOneBoxWithSendEnabledOnlyWithText() {
        let app = openThread("t2")
        let attach = element(app, "composer.attach"), field = element(app, "composer.field"), send = element(app, "composer.send")
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertTrue(attach.exists && field.exists)
        XCTAssertLessThan(attach.frame.maxX, field.frame.minX, "attach leads the field")
        XCTAssertLessThan(field.frame.maxX, send.frame.minX, "Send trails the field")
        for e in [attach, send] {
            XCTAssertLessThan(abs(e.frame.midY - field.frame.midY), 12, "\(e.identifier) sits on the field's row")
        }
        XCTAssertFalse(send.isEnabled, "nothing to send yet")
        element(app, "composer.field").takeFocus()
        element(app, "composer.field").typeText("Hello")
        XCTAssertTrue(send.isEnabled, "something to send")
    }

    func testSearchFiltersAndSaysWhenNothingMatches() {
        let app = launch(["-LiaisonStubTab", "threads"])
        XCTAssertTrue(element(app, "threads-list").waitForExistence(timeout: 10))
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("zzzz")
        XCTAssertTrue(element(app, "threads-no-match").waitForExistence(timeout: 5))
    }

    func testSendEditReactAndDeleteOwnMessage() {
        let app = openThread("t2")
        let field = element(app, "composer.field")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.takeFocus()
        field.typeText("Shelf space is booked")
        element(app, "composer.send").tap()
        let sent = app.staticTexts["Shelf space is booked"]
        XCTAssertTrue(sent.waitForExistence(timeout: 5))

        // Edit in place.
        sent.tap()
        XCTAssertTrue(element(app, "message-actions").waitForExistence(timeout: 5))
        element(app, "action-edit").tap()
        XCTAssertTrue(element(app, "composer.save").waitForExistence(timeout: 5))
        let editField = element(app, "composer.field")
        editField.takeFocus()
        editField.typeText(" for Friday")
        element(app, "composer.save").tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'for Friday'")).firstMatch.waitForExistence(timeout: 5))

        // React from the actions sheet.
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'for Friday'")).firstMatch.tap()
        XCTAssertTrue(element(app, "react-🎉").waitForExistence(timeout: 5))
        element(app, "react-🎉").tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier ENDSWITH 'reaction-🎉'")).firstMatch.waitForExistence(timeout: 5))

        // Delete asks first.
        app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'for Friday'")).firstMatch.tap()
        XCTAssertTrue(element(app, "action-delete").waitForExistence(timeout: 5))
        // The whole row shows when the sheet opens (it was cut off by the sheet's edge at .medium).
        XCTAssertLessThanOrEqual(element(app, "action-delete").frame.maxY, app.windows.firstMatch.frame.maxY - 20, "Delete fully on screen")
        element(app, "action-delete").tap()
        let confirm = app.alerts.buttons["delete-confirm"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "delete always asks")
        confirm.tap()
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'for Friday'")).firstMatch.waitForExistence(timeout: 2))
    }

    func testOthersMessagesOfferNoEditAndReactionChipsOpenTheCard() {
        let app = openThread("t2")
        let lucas = element(app, "message-m2-5")
        XCTAssertTrue(lucas.waitForExistence(timeout: 5))
        lucas.tap()
        XCTAssertTrue(element(app, "action-copy").waitForExistence(timeout: 5))
        XCTAssertFalse(element(app, "action-edit").exists, "no edit on another person's message")
        app.swipeDown(velocity: .fast)
        let chip = element(app, "message-m2-2-reaction-👍")
        XCTAssertTrue(chip.waitForExistence(timeout: 5))
        for _ in 0..<5 where !chip.isHittable || chip.frame.minY < 140 {
            element(app, "thread-screen").swipeDown(velocity: .slow)
        }
        chip.tap()
        XCTAssertTrue(element(app, "reactions-card").waitForExistence(timeout: 5), "a chip opens the card, never toggles")
        XCTAssertTrue(element(app, "reaction-remove-👍").exists, "the user's own reaction can be removed")
    }

    func testRepliesOpenAsAPushedScreenAndAcceptAReply() {
        let app = openThread("t2")
        let replies = element(app, "message-m2-2-replies")
        XCTAssertTrue(replies.waitForExistence(timeout: 5))
        replies.tap()
        XCTAssertTrue(element(app, "replies-screen").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "message-m2-r1").waitForExistence(timeout: 5))
        let field = element(app, "composer.field")
        field.takeFocus()
        field.typeText("Tracking comes Thursday")
        element(app, "composer.send").tap()
        XCTAssertTrue(app.staticTexts["Tracking comes Thursday"].waitForExistence(timeout: 5))
    }

    /// P8-F42: the composer field takes the focus from anywhere on its pill, not only from its
    /// one text line (184 x 22 pt on iPad, in a 44 pt pill): beside the line in the pill's
    /// leading margin, below it, and above its trailing end; XCUITest's element tap, whose hit
    /// point is the text view's corner, is `takeFocus` in the tests above. The composer's
    /// controls pass the hit-region audit (the emoji button was a 17 pt glyph).
    func testTheComposerFieldTakesTheFocusFromAnywhereOnItsPill() throws {
        var app = openThread("t2")
        var field = element(app, "composer.field")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        let composerIssues = AuditIssues()
        try app.performAccessibilityAudit(for: [.hitRegion]) { @Sendable issue in
            nonisolated(unsafe) let issue = issue
            MainActor.assumeIsolated {
                let id = issue.element?.identifier ?? ""
                if id.hasPrefix("composer") { composerIssues.list.append("\(id): \(issue.compactDescription)") }
            }
            return true
        }
        XCTAssertEqual(composerIssues.list, [], "the composer's controls are 44 pt targets")
        let frame = field.frame
        let points = [
            CGVector(dx: frame.minX - 10, dy: frame.midY),
            CGVector(dx: frame.midX, dy: frame.maxY + 8),
            CGVector(dx: frame.maxX - 6, dy: frame.minY - 8),
        ]
        for (index, point) in points.enumerated() {
            if index > 0 {
                app = openThread("t2")
                field = element(app, "composer.field")
                XCTAssertTrue(field.waitForExistence(timeout: 5))
            }
            app.coordinate(withNormalizedOffset: .zero).withOffset(point).tap()
            let focused = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hasKeyboardFocus == true"), object: field)
            XCTAssertEqual(XCTWaiter().wait(for: [focused], timeout: 5), .completed, "a tap at \(point) beside the field \(frame) gives it the focus")
        }
        field.typeText("Here")
        XCTAssertEqual(field.value as? String, "Here")
    }

    func testAtOpensTheMentionPickerAndInsertsAChip() {
        let app = openThread("t2")
        let field = element(app, "composer.field")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.takeFocus()
        field.typeText("Thanks @Lu")
        XCTAssertTrue(element(app, "mention-picker").waitForExistence(timeout: 5))
        element(app, "mention-u3").tap()
        XCTAssertTrue((field.value as? String ?? "").contains("@[Lucas Pereira](user:u3)"))
    }

    func testTypingIndicatorAndInlineImage() {
        let app = openThread("t2")
        XCTAssertTrue(element(app, "typing-indicator").waitForExistence(timeout: 5))
        let picture = app.descendants(matching: .any).matching(identifier: "attachment-row").matching(NSPredicate(format: "label == %@", "shelf.jpg")).firstMatch
        XCTAssertTrue(picture.waitForExistence(timeout: 5))
    }

    func testNewMessageIsAPushedScreenAndOpensTheExistingDm() {
        let app = launch(["-LiaisonStubTab", "threads"])
        XCTAssertTrue(element(app, "chats-compose").waitForExistence(timeout: 10))
        element(app, "chats-compose").tap()
        element(app, "chats-new-message").tap()
        XCTAssertTrue(element(app, "new-message").waitForExistence(timeout: 5))
        let to = element(app, "new-conversation-to")
        to.tap()
        to.typeText("Amina")
        let existing = element(app, "new-conversation-existing-t3")
        XCTAssertTrue(existing.waitForExistence(timeout: 5), "existing conversations come first")
        existing.tap()
        XCTAssertTrue(element(app, "thread-screen").waitForExistence(timeout: 5))
    }

    func testNewChannelCreatesAndOpensIt() {
        let app = launch(["-LiaisonStubTab", "threads"])
        XCTAssertTrue(element(app, "chats-compose").waitForExistence(timeout: 10))
        element(app, "chats-compose").tap()
        element(app, "chats-new-channel").tap()
        let title = element(app, "new-channel-title")
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        title.tap()
        title.typeText("Booth team")
        element(app, "new-conversation-start").tap()
        XCTAssertTrue(element(app, "thread-screen").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "thread-empty").waitForExistence(timeout: 5))
    }

    func testArchivedThreadsListAndUnarchive() {
        let app = launch(["-LiaisonStubTab", "threads"])
        XCTAssertTrue(element(app, "chats-compose").waitForExistence(timeout: 10))
        element(app, "chats-compose").tap()
        element(app, "chats-archived").tap()
        XCTAssertTrue(element(app, "archived-threads").waitForExistence(timeout: 5))
        let unarchive = element(app, "unarchive-t-old")
        XCTAssertTrue(unarchive.waitForExistence(timeout: 5))
        unarchive.tap()
        XCTAssertTrue(element(app, "archived-empty").waitForExistence(timeout: 5))
    }

    /// S21 on the simulator (a stand-in: S21 is met only by the device check in the walk).
    /// A 10 s fling over the 500-message thread, fully paged in (mention chips, reactions and
    /// pictures in its rows), measured in the app by a 60 Hz display link (`hitch-probe`,
    /// Debug builds). The probe counts the app's hitch time: a late frame's lateness up to the
    /// main thread's own CPU time past one frame in that interval, so a loaded build machine
    /// keeping the simulator off the CPU is not counted (2026-12-03: 51 and 14 ms/s by the
    /// wall clock at load 20-32), while a main-thread stall is.
    /// The app drives the fling itself (`-LiaisonStubAutoFling`) while the test waits: every
    /// XCTest press or query makes the app snapshot its whole accessibility tree on the main
    /// thread (2026-12-04, iPad: 2,263 of 3,870 busy main-thread samples in the fling window,
    /// about 200 ms a press), the test's own work, which the probe would count as the list's.
    /// The idle ratio is measured first (5 s at rest on the same screen): scrolling may add
    /// less than 5 ms/s, and neither figure may pass an absolute ceiling, so a high baseline
    /// cannot hide a slow list.
    func testFiveHundredMessageFlingStaysInTheHitchBudget() throws {
        let (fling, idle, report) = try flingTheLongThread([])
        XCTAssertLessThan(fling - idle, 5, report)
        XCTAssertLessThan(idle, Self.simulatorHitchCeiling, report)
        XCTAssertLessThan(fling, Self.simulatorHitchCeiling, report)
    }

    /// The fling test's mutation check: the same fling with every row that appears holding the
    /// main thread for 30 ms (`-LiaisonStubHitchStall`) must break the budget, so the probe
    /// counting only the app's own main-thread time still catches a list that stalls.
    func testTheHitchProbeCatchesAListThatStalls() throws {
        let (fling, idle, report) = try flingTheLongThread(["-LiaisonStubHitchStall"])
        XCTAssertGreaterThan(fling - idle, 5, report)
    }

    /// Flings the 500-message thread for 10 s after 5 s at rest; returns the app's hitch
    /// ratio flinging and at rest (ms per s) and a report that also gives the wall-clock ones.
    /// The app pages the thread in, measures and flings on its own schedule
    /// (`-LiaisonStubAutoFling`, the probe's doc); the test touches nothing until it is done.
    private func flingTheLongThread(_ extra: [String]) throws -> (fling: Double, idle: Double, report: String) {
        let app = openThread("t-long", ["-LiaisonStubHitchProbe", "-LiaisonStubAutoFling"] + extra)
        XCTAssertTrue(element(app, "message-long-499").waitForExistence(timeout: 10))
        // Paging in (about 20 s), 5 s at rest, the 10 s fling: no query until then.
        sleep(40)
        XCTAssertTrue(element(app, "hitch-probe-done").waitForExistence(timeout: 60), "the probe finished its schedule")
        func figure(_ id: String) -> String { element(app, id).label }
        let fling = Double(figure("hitch-probe")) ?? .infinity
        let idle = Double(figure("hitch-probe-idle")) ?? .infinity
        let moved = figure("hitch-probe-fling").split(separator: " ").compactMap { Double($0) }
        let wall = "wall clock: \(figure("hitch-probe-wall")) flinging, \(figure("hitch-probe-wall-idle")) at rest"
        let report = "app hitch ratio over a 10 s fling of 500 messages: \(fling) ms/s; at rest: \(idle) ms/s; added by scrolling: \(fling - idle) ms/s (\(wall); fling \(moved): pt travelled, turns, paging-in s, all pages in; hitches at ms:ms \(figure("hitch-probe-frames")))\(extra.isEmpty ? "" : " with \(extra)")"
        let attachment = XCTAttachment(string: report)
        attachment.lifetime = .keepAlways
        add(attachment)
        print("HITCH_REPORT \(report)")
        XCTAssertEqual(moved.count, 4, "the probe reported the fling: \(report)")
        XCTAssertEqual(moved.last, 1, "the whole thread paged in before the fling: \(report)")
        // 4,000 pt/s for 10 s, turning at the ends: the list moved the whole window.
        XCTAssertGreaterThan(moved.first ?? 0, 30_000, "the fling scrolled the list: \(report)")
        return (fling, idle, report)
    }

    /// P3I-7: an agent streaming a long answer into the 500-message thread (every fourth row
    /// an agent's reply drawn as its turn): each delta redraws the live turn only. Measured by the probe at
    /// rest for 9 s while it streams (about 30 deltas a second), on its own schedule.
    func testStreamingIntoTheLongThreadStaysInTheHitchBudget() throws {
        let app = openThread("t-long", ["-LiaisonStubHitchProbe", "-LiaisonStubHitchRest", "-LiaisonStubStreamLong"])
        XCTAssertTrue(element(app, "message-long-499").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "agent-turn-a2").waitForExistence(timeout: 10), "the answer streams at the foot")
        // The probe measures 9 s at rest by itself (`-LiaisonStubHitchRest`): no query until then.
        sleep(14)
        XCTAssertTrue(element(app, "hitch-probe-done").waitForExistence(timeout: 20), "the probe finished its schedule")
        let streaming = Double(element(app, "hitch-probe").label) ?? .infinity
        let report = "hitch ratio while an agent streams into 500 messages (9 s at rest): \(streaming) ms/s (wall clock: \(element(app, "hitch-probe-wall").label))"
        let attachment = XCTAttachment(string: report)
        attachment.lifetime = .keepAlways
        add(attachment)
        print("HITCH_STREAM \(report)")
        XCTAssertLessThan(streaming, Self.simulatorHitchCeiling, report)
    }

    /// The absolute hitch ratio (ms per s) no simulator run may pass, at rest or flinging:
    /// a list that blocks the main thread (a fifth of the frames late) fails here even when
    /// the idle baseline is high. Loose on purpose: the simulator shares the build machine
    /// (measured 2026-11-30 at load 29: 110 ms/s at rest, 84 flinging), so the tight
    /// absolute figure is the device walk's, not this test's.
    static let simulatorHitchCeiling = 200.0

    /// A report, not a gate: the platform profiler's scroll hitch time ratio over flings of
    /// the 500-message thread (xcodebuild prints "Hitch Time Ratio ... ms per s"). XCTest
    /// cannot assert on a `measure` value without a stored baseline, so this run asserts
    /// only that the flings happen; the figure is evidence beside the probe test above.
    func testFiveHundredMessageFlingPlatformHitchRatioReport() {
        let app = openThread("t-long")
        let list = element(app, "thread-screen")
        XCTAssertTrue(element(app, "message-long-499").waitForExistence(timeout: 10))
        let options = XCTMeasureOptions()
        options.iterationCount = 3
        measure(metrics: [XCTOSSignpostMetric.scrollingAndDecelerationMetric], options: options) {
            list.swipeDown(velocity: .fast)
            list.swipeDown(velocity: .fast)
            list.swipeUp(velocity: .fast)
        }
    }
}

/// The accessibility audit's issues the test keeps (the audit's handler is a sendable closure).
private final class AuditIssues: @unchecked Sendable {
    var list: [String] = []
}
