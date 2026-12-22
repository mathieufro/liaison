// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// Agent turns, approvals and the agent's request cards on the stand-in core, which drives
/// scripted frames through the core's real AgentStream reducer and decides through the core's
/// real DecisionQueue (8 s Undo window). The stub server's decision log is a hidden label
/// (`stub-decisions`: `kind:id:verb:payloadHash`). Run with the `LiaisonUITests` scheme.
final class AgentUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func openAgentThread(_ extra: [String] = []) -> XCUIApplication {
        firstDirectionUp = false
        return launch(["-LiaisonStubOpen", "liaison://thread/t-agent"] + extra)
    }

    private func el(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func waitFor(_ app: XCUIApplication, _ id: String, _ timeout: TimeInterval = 10) -> XCUIElement {
        let e = el(app, id)
        XCTAssertTrue(e.waitForExistence(timeout: timeout), "\(id) never showed")
        return e
    }

    /// Scrolls the conversation until `id` is on screen.
    /// Home and Approvals open at their top; a conversation at its newest end.
    private var firstDirectionUp = true

    private func reveal(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        let e = el(app, id)
        // A lazy list builds a row only near the screen: look the other way first (a
        // conversation opens at its newest end), then back.
        if !e.waitForExistence(timeout: 3) {
            let back = firstDirectionUp
            for _ in 0..<6 where !e.waitForExistence(timeout: 1) { back ? app.swipeUp(velocity: .slow) : app.swipeDown(velocity: .slow) }
            for _ in 0..<10 where !e.waitForExistence(timeout: 1) { back ? app.swipeDown(velocity: .slow) : app.swipeUp(velocity: .slow) }
        }
        XCTAssertTrue(e.waitForExistence(timeout: 10), "\(id) never showed")
        let window = app.windows.firstMatch.frame
        // On screen, clear of the navigation bar and of the bottom bars.
        func visible() -> Bool { e.exists && e.frame.minY > window.minY + 100 && e.frame.maxY < window.maxY - 110 }
        for _ in 0..<10 where !visible() {
            if e.frame.maxY >= window.maxY - 110 { app.swipeUp(velocity: .slow) } else { app.swipeDown(velocity: .slow) }
        }
        return e
    }

    private func decisions(_ app: XCUIApplication) -> String {
        el(app, "stub-decisions").label
    }

    private func waitForDecision(_ app: XCUIApplication, _ entry: String, timeout: TimeInterval = 12) {
        let predicate = NSPredicate(format: "label CONTAINS %@", entry)
        let e = el(app, "stub-decisions")
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: predicate, evaluatedWith: e)], timeout: timeout), .completed,
                       "\(entry) not sent; log: \(e.label)")
    }

    // ---- streaming ------------------------------------------------------------------

    func testTwoAgentsStreamIntoTheirOwnBlocks() {
        let app = openAgentThread()
        // Each agent's text stays in its own block (Support answers at the foot).
        let supportText = reveal(app, "agent-turn-a2.text")
        let done = NSPredicate(format: "label CONTAINS 'It ships today.'")
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: done, evaluatedWith: supportText)], timeout: 15), .completed)
        XCTAssertFalse(supportText.label.contains("drafted"))
        XCTAssertTrue(reveal(app, "agent-turn-a2.author").label.contains("Support"))
        XCTAssertTrue(reveal(app, "agent-turn-a1.author").label.contains("Elodie's agent"))
        // The thinking block is collapsed and the reads are rolled up.
        XCTAssertTrue(reveal(app, "agent-turn-a1.rollup-c-read-1").exists)
        XCTAssertFalse(el(app, "agent-turn-a1.thinking.text").exists)
    }

    /// F125: once the answers are done, no stage of either turn still spins (a finished thinking
    /// block, a finished read, and a read whose result frame was lost all show a done state).
    func testNothingSpinsOnceTheAnswersAreDone() {
        let app = openAgentThread()
        let supportText = reveal(app, "agent-turn-a2.text")
        let done = NSPredicate(format: "label CONTAINS 'It ships today.'")
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: done, evaluatedWith: supportText)], timeout: 15), .completed)
        let spinners = app.descendants(matching: .any).matching(identifier: "agent-stage-spinner")
        let none = NSPredicate(format: "count == 0")
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: none, evaluatedWith: spinners)], timeout: 5), .completed,
                       "\(spinners.count) stage(s) still spinning after the answers ended")
        XCTAssertEqual(app.activityIndicators.count, 0, "no progress indicator remains in the conversation")
    }

    func testAGapOnTheWireResumesFromTheSnapshotWithoutDuplicates() {
        let app = openAgentThread(["-LiaisonStubAgentGap"])
        let text = reveal(app, "agent-turn-a1.text")
        let full = NSPredicate(format: "label == 'I drafted a reply to Amina for you to approve.'")
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: full, evaluatedWith: text)], timeout: 15), .completed,
                       "text after the reseed: \(text.label)")
    }

    // ---- approvals ------------------------------------------------------------------

    func testTheGatedReplyIsApprovedWithTheSeenHashAfterTheUndoWindow() {
        let app = openAgentThread()
        let approve = reveal(app, "approval-a-1.approve")
        approve.tap()
        XCTAssertTrue(waitFor(app, "decision-toast").exists)
        XCTAssertFalse(el(app, "approval-a-1").exists, "the card hides at once")
        XCTAssertTrue(waitFor(app, "decision-toast-status-approval:a-1").label.hasPrefix("Approving in"))
        sleep(4)
        XCTAssertFalse(decisions(app).contains("a-1"), "nothing is sent inside the Undo window")
        waitForDecision(app, "approval:a-1:approve:h1")
    }

    func testUndoPutsTheCardBackAndSendsNothing() {
        let app = launch()
        reveal(app, "approval-a-2.approve").tap()
        waitFor(app, "decision-toast-undo-approval:a-2").tap()
        XCTAssertTrue(waitFor(app, "approval-a-2.approve").exists, "Undo puts the card back")
        sleep(9)
        XCTAssertFalse(decisions(app).contains("a-2"))
    }

    func testDenyAsksWhyInASmallSheetThenWaitsForUndo() {
        let app = launch()
        reveal(app, "approval-a-2.deny").tap()
        let reason = waitFor(app, "approval-a-2.denyReason")
        reason.tap()
        reason.typeText("Not this week")
        el(app, "approval-a-2.denyConfirm").tap()
        XCTAssertTrue(waitFor(app, "decision-toast-status-approval:a-2").label.hasPrefix("Rejecting in"))
        // An undo bar, not a slab: one status line, the title on one line, Undo beside them.
        let bar = waitFor(app, "decision-toast")
        XCTAssertLessThan(bar.frame.height, 140, "the undo bar stays a strip: \(bar.frame)")
        waitForDecision(app, "approval:a-2:deny")
    }

    func testEditIsAFullHeightSheetAndApproveBindsTheEditedVersion() {
        let app = launch()
        waitFor(app, "home-decisions-all").tap()
        waitFor(app, "approvals-list")
        waitFor(app, "approval-a-1.edit").tap()
        let field = waitFor(app, "edit-payload-field-body")
        field.tap()
        field.typeText(" Thanks!")
        el(app, "edit-payload-save").tap()
        XCTAssertTrue(el(app, "edit-payload").waitForNonExistence(timeout: 5))
        waitFor(app, "approval-a-1.approve").tap()
        waitForDecision(app, "approval:a-1:approve:h1e")
    }

    func testAChangedRequestStaysBoundToTheSeenVersionUntilRead() {
        let app = openAgentThread(["-LiaisonStubApprovalChanged"])
        _ = reveal(app, "approval-a-1.approve")
        let notice = waitFor(app, "approval-a-1.changed", 15)
        XCTAssertTrue(notice.exists)
        // The notice grows the card upward (a conversation keeps its newest end in place), so
        // its button can sit under the navigation bar: bring it on screen before the tap.
        reveal(app, "approval-a-1.acknowledge").tap()
        XCTAssertTrue(el(app, "approval-a-1.changed").waitForNonExistence(timeout: 5))
        el(app, "approval-a-1.approve").tap()
        waitForDecision(app, "approval:a-1:approve:h1b")
    }

    func testAFailedDecisionBringsTheCardBackWithTheReason() {
        let app = launch(["-LiaisonStubDecideFails"])
        reveal(app, "approval-a-2.approve").tap()
        let failure = waitFor(app, "approval-a-2.failure", 15)
        XCTAssertTrue(failure.label.contains("decided by someone else"))
        XCTAssertTrue(el(app, "approval-a-2.approve").exists)
    }

    func testADecisionIsSentAtOnceWhenTheAppGoesToTheBackground() {
        let app = launch()
        reveal(app, "approval-a-2.approve").tap()
        _ = waitFor(app, "decision-toast")
        XCUIDevice.shared.press(.home)
        sleep(2)
        app.activate()
        // Well inside the 8 s window: only the background flush can have sent it.
        waitForDecision(app, "approval:a-2:approve:h2", timeout: 3)
    }

    // ---- request cards --------------------------------------------------------------

    func testAccessRequestGrantGoesThroughTheUndoWindow() {
        let app = openAgentThread()
        let grant = reveal(app, "scope-request-s-1.grant")
        XCTAssertTrue(el(app, "scope-request-s-1.title").label.contains("Elodie's agent asks for access"))
        grant.tap()
        XCTAssertTrue(waitFor(app, "decision-toast-status-scope-request:s-1").label.hasPrefix("Granting in"))
        waitForDecision(app, "scope:s-1:approve")
    }

    func testAUserWhoCannotGrantSeesNoAccessCard() {
        let app = openAgentThread(["-LiaisonStubNoGrant"])
        _ = reveal(app, "secret-request-sec-1")
        XCTAssertFalse(el(app, "scope-request-s-1").exists)
    }

    func testASecretIsTypedInASecureFieldAndOnlyItsHintComesBack() {
        let app = openAgentThread()
        _ = reveal(app, "secret-request-sec-1.save")
        let field = app.secureTextFields["secret-request-sec-1.field-apiKey"]
        XCTAssertTrue(field.exists, "a secret field is a secure field")
        field.tap()
        field.typeText("sk-test-secret-9876")
        el(app, "secret-request-sec-1.save").tap()
        let saved = waitFor(app, "secret-request-sec-1.saved")
        XCTAssertEqual(saved.label, "Saved (…9876).")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'sk-test-secret'")).firstMatch.exists)
    }

    func testTheBugReportIsSentOnlyByTheReportersTap() {
        let app = openAgentThread()
        let send = reveal(app, "bug-draft-d-1.send")
        XCTAssertTrue(el(app, "bug-draft-d-1.field-report").exists)
        XCTAssertTrue(el(app, "bug-draft-d-1.field-notSent").label.contains("notes.txt"))
        el(app, "bug-draft-d-1.full").tap()
        XCTAssertTrue(waitFor(app, "bug-draft-d-1.sheet.field-logs").exists)
        el(app, "bug-draft-d-1.sheet.close").tap()
        send.tap()
        XCTAssertTrue(waitFor(app, "bug-draft-d-1.sent").label.contains("msg-7f3a"))
    }

    func testApprovalsListShowsTheCountAndEmptiesAsDecided() {
        let app = launch()
        waitFor(app, "home-decisions-all").tap()
        let count = waitFor(app, "approvals-count")
        XCTAssertTrue(count.label.hasPrefix("3 waiting"), count.label)  // a-1, a-2 and the access request; a-3 is not decidable
        waitFor(app, "approval-a-2.approve").tap()
        let two = NSPredicate(format: "label BEGINSWITH '2 waiting'")
        XCTAssertEqual(XCTWaiter().wait(for: [expectation(for: two, evaluatedWith: count)], timeout: 5), .completed)
    }

    // ---- review fixes (P3 iOS batch 1) -------------------------------------------------

    /// P3I-6: an agent's reply drawn as its turn keeps the message's file, reactions, replies
    /// link and time, and its message actions.
    func testAnAgentsReplyKeepsItsFileReactionsRepliesAndTime() {
        let app = openAgentThread()
        _ = reveal(app, "message-ma-0")
        XCTAssertTrue(el(app, "agent-turn-ma-0.text").label.contains("Monday"), "the reply is drawn as its turn")
        XCTAssertTrue(el(app, "message-ma-0-reaction-👍").exists, "its reaction")
        XCTAssertTrue(el(app, "message-ma-0-replies").exists, "its replies link")
        XCTAssertTrue(el(app, "message-ma-0-time").exists, "its time")
        let file = app.descendants(matching: .any).matching(identifier: "attachment-row")
            .matching(NSPredicate(format: "label CONTAINS %@", "shipping-note.pdf")).firstMatch
        XCTAssertTrue(file.exists, "its file")
        el(app, "message-ma-0-replies").tap()
        XCTAssertTrue(waitFor(app, "replies-screen").exists, "the replies link opens the replies")
    }

    /// D35: a chat with one agent names it at the top, and each of its turns starts with its
    /// avatar and name, so the two voices read apart; VoiceOver hears who wrote each turn.
    func testAChatWithAnAgentNamesItOnceAndKeepsWhoWroteEachTurn() {
        firstDirectionUp = false
        let app = launch(["-LiaisonStubOpen", "liaison://thread/t1"])
        let answer = reveal(app, "message-m1-3-header")
        XCTAssertTrue(answer.label.contains("Elodie's agent"), answer.label)
        let mine = reveal(app, "message-m1-1")
        XCTAssertTrue(mine.label.contains("Elodie Vasseur"), mine.label)
        XCTAssertTrue(reveal(app, "agent-chat-header").label.contains("Elodie's agent"))
        XCTAssertFalse(el(app, "message-m1-3-author").exists, "the turn's author line is the agent's, not a log header")
    }

    /// P3I-2: a request this user may see but not decide shows no decide row.
    func testARequestThisUserCannotDecideShowsNoDecideRow() {
        let app = openAgentThread()
        _ = reveal(app, "approval-a-3")
        XCTAssertTrue(el(app, "approval-a-3.waiting").exists)
        XCTAssertFalse(el(app, "approval-a-3.approve").exists, "no Approve for someone the server would refuse")
        XCTAssertFalse(el(app, "approval-a-3.deny").exists)
        XCTAssertTrue(reveal(app, "approval-a-1.approve").exists, "a request this user decides keeps its row")
    }

    /// P3I-4: approvals that could not be loaded never read as "All clear" on Home.
    func testHomeSaysTheApprovalsCouldNotBeLoaded() {
        let app = launch(["-LiaisonStubApprovalsFail"])
        XCTAssertTrue(waitFor(app, "home-decisions-failed").exists)
        // Needs you sits below the greeting, the brief and the failure notice: scroll to it.
        XCTAssertTrue(reveal(app, "attention-a1").exists, "the approval row stays listed")
        XCTAssertFalse(el(app, "home-empty").exists)
    }

    /// P3I-5: a typed secret is submitted; a member's account is replaced only after "Replace it".
    func testASecretMeetingAMembersAccountIsSavedOnlyAfterReplaceIt() {
        let app = openAgentThread(["-LiaisonStubSecretTakeover"])
        _ = reveal(app, "secret-request-sec-1.save")
        let field = app.secureTextFields["secret-request-sec-1.field-apiKey"]
        field.tap()
        field.typeText("sk-test-secret-4321")
        el(app, "secret-request-sec-1.save").tap()
        XCTAssertTrue(waitFor(app, "secret-request-sec-1.takeover").exists)
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Lucas Pereira'")).firstMatch.exists,
                      "the notice names the member whose account it replaces")
        XCTAssertFalse(decisions(app).contains("secret:"), "nothing stored before the confirm")
        el(app, "secret-request-sec-1.takeoverConfirm").tap()
        XCTAssertEqual(waitFor(app, "secret-request-sec-1.saved").label, "Saved (…4321).")
        waitForDecision(app, "secret:sec-1:takeover")
    }

    func testARefusedSecretSaysWhyAndNothingWasStored() {
        let app = openAgentThread(["-LiaisonStubSecretRefused"])
        _ = reveal(app, "secret-request-sec-1.save")
        let field = app.secureTextFields["secret-request-sec-1.field-apiKey"]
        field.tap()
        field.typeText("not-a-key")
        el(app, "secret-request-sec-1.save").tap()
        let refusal = waitFor(app, "secret-request-sec-1.refusal")
        XCTAssertTrue(refusal.label.contains("Nothing was saved"), refusal.label)
        XCTAssertTrue(refusal.label.contains("OpenAI refused this key"), refusal.label)
        XCTAssertTrue(el(app, "secret-request-sec-1.save").exists, "the card stays open to try again")
    }
}
