// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// Home, Search, Sessions, dictation, the magic wand and the bug report on the stand-in
/// core (`-LiaisonStub`). Run with the `LiaisonUITests` scheme.
final class HomeSearchSessionsUITests: XCTestCase {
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

    /// Polls `condition` until it holds or `timeout` passes.
    private func until(_ timeout: TimeInterval = 8, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return condition()
    }

    private func gone(_ app: XCUIApplication, _ id: String) {
        XCTAssertTrue(element(app, id).waitForNonExistence(timeout: 8), "\(id) still shown")
    }

    private func wait(_ app: XCUIApplication, _ id: String, _ timeout: TimeInterval = 8) {
        XCTAssertTrue(element(app, id).waitForExistence(timeout: timeout), id)
    }

    /// On screen and clear of the navigation bar and the tab bar: an element under a bar is
    /// "hittable" for XCUITest, but a tap there lands on the bar.
    private func clear(_ app: XCUIApplication, _ e: XCUIElement) -> Bool {
        let window = app.windows.firstMatch.frame
        return e.exists && e.isHittable && e.frame.minY > window.minY + 120 && e.frame.maxY < window.maxY - 100
    }

    /// A slow scroll of Home: on iPad Home is the list column beside the item, so the swipe
    /// goes on that column (a swipe mid-screen lands on the item's side and scrolls nothing).
    private func scrollHome(_ app: XCUIApplication, up: Bool) {
        if UIDevice.current.userInterfaceIdiom == .pad {
            if up { app.swipeUpColumns() } else { app.swipeDownColumns() }
        } else {
            if up { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
        }
    }

    /// Home's decision queue (approval cards) sits above the rest of Needs you: scroll down to
    /// a row the lazy list has not built yet.
    @discardableResult
    private func reveal(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        let e = element(app, id)
        for _ in 0..<12 where !(e.waitForExistence(timeout: 1) && clear(app, e)) {
            if e.exists && e.frame.minY <= app.windows.firstMatch.frame.minY + 120 { scrollHome(app, up: false) } else { scrollHome(app, up: true) }
        }
        XCTAssertTrue(e.exists, id)
        return e
    }

    /// Back to the top of Home (the chips and the brief), with the chips clear of the bar.
    private func toTop(_ app: XCUIApplication, _ id: String) {
        let e = element(app, id)
        for _ in 0..<12 where !(e.waitForExistence(timeout: 1) && clear(app, e)) { scrollHome(app, up: false) }
        XCTAssertTrue(e.exists, id)
    }

    // ---- Home --------------------------------------------------------------------------

    func testHomeShowsTheFeedAndMarkAllReadKeepsDecisionsWithUndo() {
        let app = launch()
        wait(app, "home-list")
        XCTAssertTrue(app.navigationBars["Good morning, Elodie"].waitForExistence(timeout: 5), "the greeting is the large title")
        wait(app, "home-status")
        wait(app, "home-chip-needsYou")
        wait(app, "home-brief")
        reveal(app, "home-decisions")
        reveal(app, "attention-a2")
        let markAll = element(app, "home-mark-all").exists ? element(app, "home-mark-all") : app.buttons["Mark all as read"]
        markAll.tap()
        wait(app, "home-notice-undo")
        XCTAssertTrue(element(app, "home-notice-text").label.contains("still need"), element(app, "home-notice-text").label)
        XCTAssertFalse(element(app, "attention-a2").exists, "read rows leave the feed")
        // The approval is decided in the queue above, never listed twice nor marked read.
        XCTAssertFalse(element(app, "attention-a1").exists)
        element(app, "home-notice-undo").tap()
        reveal(app, "attention-a2")
    }

    func testAChipNarrowsHomeAndTappingItAgainGoesBack() {
        let app = launch()
        reveal(app, "attention-a5")
        toTop(app, "home-chip-mentions")
        element(app, "home-chip-mentions").tap()
        wait(app, "attention-a2")
        XCTAssertFalse(element(app, "attention-a5").exists, "only the slice shows")
        XCTAssertFalse(element(app, "home-brief").exists)
        XCTAssertFalse(element(app, "home-decisions").exists, "the queue belongs to Needs you")
        element(app, "home-chip-mentions").tap()
        wait(app, "home-brief")
        reveal(app, "attention-a5")
    }

    func testSwipeMarksOneRowRead() {
        let app = launch()
        let row = reveal(app, "attention-a5")
        // Drag half way to show Mark as read: XCUITest's swipeLeft can run past the full-swipe
        // point (the row is read before the button shows), always in the iPad's narrow column.
        row.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: row.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.5)))
        element(app, "attention-a5-read").tap()
        wait(app, "home-notice-undo")
        gone(app, "attention-a5")
    }

    // ---- Search ------------------------------------------------------------------------

    func testSearchShowsRecentResultsChipsAndOpensAHit() {
        let app = launch(["-LiaisonStubTab", "search"])
        wait(app, "search-screen")
        wait(app, "search-recent-studio monitors")
        element(app, "search-recent-studio monitors").tap()
        wait(app, "search-hit-s3")
        wait(app, "search-range")
        // The tickets app reads like its record type: one chip, "Tickets".
        XCTAssertFalse(element(app, "search-chip-app-tickets").exists)
        element(app, "search-chip-type-ticket").tap()
        gone(app, "search-hit-s2")
        wait(app, "search-chip-type-ticket")
        // A ticket opens its native screen; a record the phone does not show yet opens "elsewhere".
        element(app, "search-hit-s3").tap()
        wait(app, "ticket-stream")
        gone(app, "destination-pending")
        app.tapBack()
        element(app, "search-chip-type-ticket").tap()
        wait(app, "search-hit-s4")
        element(app, "search-hit-s4").tap()
        wait(app, "destination-pending")
        wait(app, "elsewhere-open")
        app.tapBack()
        wait(app, "search-hit-s2")
        element(app, "search-hit-s2").tap()
        wait(app, "thread-screen")
    }

    func testSearchSaysWhenTheIndexIsStartingUp() {
        let app = launch(["-LiaisonStubTab", "search", "-LiaisonStubSearchDown"])
        wait(app, "search-screen")
        app.searchFields.firstMatch.tap()
        app.searchFields.firstMatch.typeText("studio")
        wait(app, "search-unavailable")
        XCTAssertFalse(element(app, "search-empty").exists)
    }

    // ---- Sessions ----------------------------------------------------------------------

    func testSessionsListOpensASessionAndItsCardsAreAnswered() {
        let app = launch(["-LiaisonStubTab", "work"])
        wait(app, "work-sessions")
        element(app, "work-sessions").tap()
        wait(app, "sessions-list")
        wait(app, "sessions-group-needs_you")
        wait(app, "session-row-ns1")
        element(app, "session-row-ns1").tap()
        wait(app, "session-screen")
        wait(app, "request-rq2")
        // Two questions, the first multi-select: Answer waits for both.
        let submit = element(app, "request-rq2-submit")
        for _ in 0..<4 where !submit.isHittable { app.scrollViews.firstMatch.swipeUp(velocity: .slow) }
        element(app, "request-rq2-q0-CSV").tap()
        element(app, "request-rq2-q0-PDF").tap()
        XCTAssertFalse(submit.isEnabled, "every question needs an answer")
        element(app, "request-rq2-q1-Lucas").tap()
        XCTAssertTrue(submit.isEnabled)
        submit.tap()
        wait(app, "request-rq2-answered")
        let allow = element(app, "request-rq1-allow")
        for _ in 0..<4 where !(allow.exists && allow.isHittable) { app.scrollViews.firstMatch.swipeUp(velocity: .slow) }
        allow.tap()
        wait(app, "request-rq1-answered")
        // Stop asks first.
        element(app, "session-stop").tap()
        XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 5))
        app.alerts.firstMatch.buttons["Stop"].firstMatch.tap()
        gone(app, "session-stop")
    }

    func testASessionLinkOpensWithSessionsBehindIt() {
        let app = launch(["-LiaisonStubOpen", "liaison://session/ns1"])
        wait(app, "session-screen")
        wait(app, "request-rq1")
        app.navigationBars.buttons.firstMatch.tap()
        wait(app, "sessions-list")
    }

    func testASessionIsSteeredFromThePhone() {
        let app = launch(["-LiaisonStubOpen", "liaison://session/ns1"])
        wait(app, "session-composer-field")
        element(app, "session-composer-field").tap()
        element(app, "session-composer-field").typeText("Also update the changelog")
        element(app, "session-composer-send").tap()
        // Reading older output, the user is not pulled down: "Jump to latest (N new)" offers it.
        let sent = app.staticTexts["Also update the changelog"]
        if element(app, "session-jump-latest").waitForExistence(timeout: 5) { element(app, "session-jump-latest").tap() }
        for _ in 0..<6 where !sent.exists { app.scrollViews.firstMatch.swipeUp(velocity: .slow) }
        XCTAssertTrue(sent.waitForExistence(timeout: 8), "the follow-up joins the transcript")
    }

    func testANewSessionStartsOnAComputerAndOpens() {
        let app = launch(["-LiaisonStubTab", "work"])
        wait(app, "work-sessions")
        element(app, "work-sessions").tap()
        wait(app, "sessions-node-line")
        XCTAssertTrue(element(app, "sessions-node-line").label.contains("Studio Mac · Online"))
        element(app, "sessions-new").tap()
        wait(app, "new-session-prompt")
        element(app, "new-session-prompt").typeText("Draft the release notes")
        element(app, "new-session-start").tap()
        wait(app, "session-screen")
        app.navigationBars.buttons.firstMatch.tap()
        wait(app, "sessions-list")
        XCTAssertFalse(element(app, "new-session").exists, "back from the new session goes to Sessions")
    }

    // ---- dictation and the wand --------------------------------------------------------

    func testDictationRecordsOnlyAfterTheTapAndInsertsTheText() {
        let app = launch(["-LiaisonStubOpen", "liaison://thread/t2"])
        wait(app, "thread-screen")
        wait(app, "dictation.mic")
        XCTAssertFalse(element(app, "dictation.recorder").exists)
        element(app, "dictation.mic").tap()
        wait(app, "dictation.stop")
        wait(app, "dictation.timer")
        sleep(1)
        element(app, "dictation.stop").tap()
        let field = element(app, "composer.field")
        XCTAssertTrue(until { (field.value as? String ?? "").contains("Ship the monitors on Thursday.") })
        XCTAssertFalse(element(app, "dictation.recorder").exists)
    }

    func testDiscardDropsTheTake() {
        let app = launch(["-LiaisonStubOpen", "liaison://thread/t2"])
        wait(app, "dictation.mic", 15)
        element(app, "dictation.mic").tap()
        wait(app, "dictation.discard")
        element(app, "dictation.discard").tap()
        wait(app, "dictation.mic")
        XCTAssertFalse((element(app, "composer.field").value as? String ?? "").contains("Thursday"))
    }

    func testTheWandFixesTheText() {
        let app = launch(["-LiaisonStubOpen", "liaison://thread/t2"])
        wait(app, "composer.field")
        element(app, "composer.field").focusByTouch()
        element(app, "composer.field").typeText("teh order")
        element(app, "composer.attach").tap()
        wait(app, "composer.wand")
        element(app, "composer.wand").tap()
        XCTAssertTrue(until { (self.element(app, "composer.field").value as? String) == "the order" })
    }

    // ---- bug report --------------------------------------------------------------------

    /// You's "Report a bug" row sits below the fold on an iPhone: scroll to it, then open it.
    private func openBugReport(_ app: XCUIApplication) {
        let entry = element(app, "settings-bug-report")
        for _ in 0..<6 where !(entry.exists && entry.isHittable) { app.swipeUpColumns() }
        XCTAssertTrue(entry.exists && entry.isHittable, "settings-bug-report")
        entry.tap()
    }

    func testTheBugReportShowsWhatItSendsAndSendsOnce() {
        let app = launch(["-LiaisonStubTab", "you"])
        openBugReport(app)
        wait(app, "bug-report")
        element(app, "bug-report-text").tap()
        element(app, "bug-report-text").typeText("The export drops the last row")
        element(app, "bug-report-show-attached").tap()
        wait(app, "bug-report-attached")
        let line = app.staticTexts["2026-11-30T09:41:02Z WARN POST /api/threads/t2/messages 503, retried trace=t-43"]
        for _ in 0..<5 where !line.exists { element(app, "bug-report").collectionViews.firstMatch.swipeUp(velocity: .slow) }
        XCTAssertTrue(line.exists, "every log line is shown")
        let forward = element(app, "bug-report-forward")
        for _ in 0..<5 where !(forward.exists && forward.isHittable) { element(app, "bug-report").collectionViews.firstMatch.swipeUp(velocity: .slow) }
        forward.switches.firstMatch.exists ? forward.switches.firstMatch.tap() : forward.tap()
        let preview = element(app, "bug-report-preview")
        for _ in 0..<8 where !preview.waitForExistence(timeout: 1) { element(app, "bug-report").collectionViews.firstMatch.swipeUp(velocity: .slow) }
        wait(app, "bug-report-preview")
        element(app, "bug-report-send").tap()
        wait(app, "bug-report-sent")
        XCTAssertFalse(element(app, "bug-report-send").exists, "one send")
    }

    func testATypedReportIsNotLostToAStraySwipe() {
        let app = launch(["-LiaisonStubTab", "you"])
        openBugReport(app)
        wait(app, "bug-report-text")
        element(app, "bug-report-text").tap()
        element(app, "bug-report-text").typeText("Crash")
        element(app, "bug-report-cancel").tap()
        XCTAssertTrue(app.buttons["Discard"].waitForExistence(timeout: 5), "a typed report asks before it goes")
        if app.buttons["Keep editing"].exists { app.buttons["Keep editing"].tap() } else { app.buttons["Discard"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: -3)).tap() }
        wait(app, "bug-report-text")
    }

    func testATeamOnlyServerListsTheAgentsDraftInFull() {
        let app = launch(["-LiaisonStubTab", "you", "-LiaisonStubTeamOnly"])
        openBugReport(app)
        wait(app, "bug-report-team-only")
        let draft = element(app, "bug-report-draft-d1")
        for _ in 0..<8 where !draft.exists { app.collectionViews.firstMatch.swipeUp(velocity: .slow) }
        wait(app, "bug-report-draft-d1")
        let send = element(app, "bug-report-draft-send-d1")
        for _ in 0..<8 where !(send.exists && send.isHittable) { app.collectionViews.firstMatch.swipeUp(velocity: .slow) }
        XCTAssertTrue(app.staticTexts["09:12:03 WARN approvals refetch skipped (socket closed)"].exists, "the draft shows its logs")
        send.tap()
        gone(app, "bug-report-draft-d1")
    }
}
