// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// Mail over the real UI on the stand-in core (`-LiaisonStub -LiaisonStubSignedIn`): Work ->
/// Mail with the private mailbox locked, the unlock sheet (a wrong password said, the right one
/// opens the sealed rows), a conversation and back, Lock dropping the text, Compose with its
/// refusals, a notification's link opening a conversation over the list, and the downgrade
/// alarm. Runs on iPhone and iPad simulators.
final class MailUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    private func openMail(_ app: XCUIApplication) {
        let work = app.tabBars.buttons["Work"].exists ? app.tabBars.buttons["Work"].firstMatch : app.buttons["Work"].firstMatch
        XCTAssertTrue(work.waitForExistence(timeout: 10))
        work.tap()
        XCTAssertTrue(element(app, "work-mail").waitForExistence(timeout: 5))
        element(app, "work-mail").tap()
        XCTAssertTrue(element(app, "mail.list").waitForExistence(timeout: 5))
    }

    /// A conversation row by its sender (the row reads as one element: sender, time, subject).
    private func row(_ app: XCUIApplication, _ sender: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", sender, ",")).firstMatch
    }

    private func unlock(_ app: XCUIApplication, _ password: String) {
        let field = app.secureTextFields["mail.mailbox.secret"]
        // The form is a lazy list: the field may sit below the fold.
        for _ in 0..<3 where !field.waitForExistence(timeout: 2) { app.swipeUp() }
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(password)
        element(app, "mail.mailbox.submit").tap()
    }

    func testLockedThenUnlockedThenLockedAgain() {
        let app = launch()
        openMail(app)
        XCTAssertTrue(element(app, "mail.mailbox.locked").waitForExistence(timeout: 5))
        let sealedRow = row(app, "Jonas Weber")
        XCTAssertTrue(sealedRow.waitForExistence(timeout: 5))
        XCTAssertTrue(sealedRow.label.contains("Encrypted message"), "a sealed row shows no text while locked")
        XCTAssertFalse(sealedRow.label.contains("Quarterly"))
        XCTAssertTrue(element(app, "mail.mailbox.jobs").exists, "the client jobs say where they finish")
        element(app, "mail.mailbox.unlock").tap()
        XCTAssertTrue(element(app, "mail.mailbox.sheet").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "mail.mailbox.passkey").exists, "the passkey is offered")
        unlock(app, "wrong")
        XCTAssertTrue(element(app, "mail.mailbox.error").waitForExistence(timeout: 5))
        unlock(app, "correct horse")
        XCTAssertTrue(element(app, "mail.mailbox.unlocked").waitForExistence(timeout: 5))
        XCTAssertTrue(
            app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Quarterly figures'")).firstMatch.waitForExistence(timeout: 5),
            "the sealed row opened")
        row(app, "Jonas Weber").tap()
        XCTAssertTrue(element(app, "mail.conversation").waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Hello, the figures are attached."].waitForExistence(timeout: 5) || element(app, "mail.message.html").exists)
        // Mail's header: the subject is the page's heading, the sender row carries the avatar.
        XCTAssertTrue(element(app, "mail.conversation.subject").exists)
        XCTAssertTrue(element(app, "mail.message.sender").exists)
        app.backToList()
        XCTAssertTrue(element(app, "mail.list").waitForExistence(timeout: 5))
        element(app, "mail.mailbox.lock").tap()
        XCTAssertTrue(element(app, "mail.mailbox.locked").waitForExistence(timeout: 5))
        XCTAssertTrue(row(app, "Jonas Weber").label.contains("Encrypted message"), "Lock drops the opened text")
    }

    func testComposeRefusesWithoutARecipientThenSends() {
        let app = launch()
        openMail(app)
        element(app, "mail.compose").tap()
        XCTAssertTrue(element(app, "mail.composer").waitForExistence(timeout: 5))
        element(app, "mail.composer.send").tap()
        XCTAssertTrue(element(app, "mail.composer.error").waitForExistence(timeout: 5), "Add at least one recipient.")
        let to = app.textFields["mail.composer.to"]
        to.tap()
        to.typeText("jonas@weber-music.example")
        XCTAssertTrue(element(app, "mail.composer.commercial").waitForExistence(timeout: 5), "a prospect gets the footer note")
        element(app, "mail.composer.send").tap()
        XCTAssertTrue(element(app, "mail.list").waitForExistence(timeout: 5))
        XCTAssertFalse(element(app, "mail.composer").exists, "sent: the composer closes")
    }

    /// The conversation's actions sit in the bottom bar: the floating tab bar must not cover them.
    func testTheConversationsActionsAreNotUnderTheTabBar() {
        let app = launch(["-LiaisonStubOpen", "liaison://attention/mail/conversation/c-2"])
        XCTAssertTrue(element(app, "mail.conversation").waitForExistence(timeout: 10))
        let reply = element(app, "mail.conversation.reply")
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        XCTAssertTrue(reply.isHittable, "Reply is reachable")
        XCTAssertTrue(element(app, "mail.conversation.archive").isHittable, "Archive is reachable")
        reply.tap()
        XCTAssertTrue(element(app, "mail.composer.from").waitForExistence(timeout: 5), "Reply opens the composer")
    }

    func testANotificationLinkOpensTheConversationOverTheList() {
        let app = launch(["-LiaisonStubOpen", "liaison://attention/mail/conversation/c-2"])
        XCTAssertTrue(element(app, "mail.conversation").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "mail.message.showImages").waitForExistence(timeout: 5), "remote images wait for the person")
        element(app, "mail.message.showImages").tap()
        app.backToList()
        XCTAssertTrue(element(app, "mail.list").waitForExistence(timeout: 5), "back lands on the mail list")
    }

    func testTheDowngradeAlarmShowsAndClearsWithProof() {
        let app = launch(["-LiaisonStubMailAlarm"])
        openMail(app)
        XCTAssertTrue(element(app, "mail.mailbox.alarm").waitForExistence(timeout: 5))
        element(app, "mail.mailbox.alarm.open").tap()
        XCTAssertTrue(element(app, "mail.mailbox.alarm.sheet").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "mail.mailbox.finding-unsealed-row").exists)
        unlock(app, "correct horse")
        XCTAssertTrue(element(app, "mail.list").waitForExistence(timeout: 5))
        XCTAssertFalse(element(app, "mail.mailbox.alarm").exists, "cleared with proof")
    }
}
