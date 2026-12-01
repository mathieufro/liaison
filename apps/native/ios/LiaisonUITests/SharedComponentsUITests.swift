// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// P5 T5.2 shared components on the stand-in data (`-LiaisonStubShared <page>`): the
/// attachments strip, staged files and lightbox, the file list, the share sheet, the markdown
/// reader and the editor. Behaviour on any device; `testSharedScreenshots` captures light and
/// dark at the default size and AX5 (with `LIAISON_SCREENSHOT_DIR`: PNGs `<device>-<name>.png`).
final class SharedComponentsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ page: String, _ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubShared", page, "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launchEnvironment["TZ"] = "UTC"
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func wait(_ e: XCUIElement, _ timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(e.waitForExistence(timeout: timeout), "\(e) never appeared", file: file, line: line)
    }

    // MARK: Attachments

    func testARemovedStagedFileIsNeverSent() {
        let app = launch("attachments")
        wait(element(app, "files.strip"))
        wait(element(app, "files.staged.staged-1"))
        // Remove the PDF while it uploads, the too-large scan and the file storage refused.
        element(app, "files.staged.staged-1.remove").tap()
        wait(element(app, "files.staged.staged-4.retry"), 10)
        element(app, "files.staged.staged-3.remove").tap()
        element(app, "files.staged.staged-4.remove").tap()
        element(app, "gallery.send").tap()
        let sent = element(app, "gallery.sent")
        let done = NSPredicate(format: "label BEGINSWITH 'sent:'")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: done, object: sent)], timeout: 10), .completed)
        XCTAssertEqual(sent.label, "sent:file-Photo", "only the kept photo goes")
        XCTAssertFalse(element(app, "files.staged.staged-1").exists)
    }

    func testTheLightboxOpensOnTheTappedImageAndCloses() {
        let app = launch("attachments")
        wait(element(app, "files.attachment.f5"))
        element(app, "files.attachment.f5").tap()
        wait(element(app, "files.lightbox"))
        XCTAssertTrue(app.staticTexts["Image 2 of 2"].waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "files.lightbox.share").exists)
        XCTAssertTrue(element(app, "files.lightbox.save").exists)
        XCTAssertTrue(element(app, "files.lightbox.print").exists)
        element(app, "files.lightbox.close").tap()
        XCTAssertTrue(element(app, "files.lightbox").waitForNonExistence(timeout: 5))
    }

    func testOfflineAttachRefusesWithTheOfflineMessage() {
        let app = launch("attachments", ["-LiaisonStubOffline"])
        wait(element(app, "files.attach"))
        element(app, "files.attach").tap()
        XCTAssertTrue(app.staticTexts["You are offline. Try again when you are connected."].waitForExistence(timeout: 5))
    }

    // MARK: File list

    func testDeleteAsksOnceNamingTheFile() {
        let app = launch("filelist")
        wait(element(app, "files.row.f2.menu"))
        element(app, "files.row.f2.menu").tap()
        wait(app.buttons["Save to device"], 5)
        XCTAssertTrue(app.buttons["Share file"].exists || app.buttons["Share"].exists)
        app.buttons["Delete"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Delete Carrier rates.xlsx?"].waitForExistence(timeout: 5))
        element(app, "files.row.f2.confirmDelete").tap()
        XCTAssertTrue(element(app, "files.row.f2").waitForNonExistence(timeout: 5))
        XCTAssertTrue(element(app, "files.row.f1").exists)
    }

    func testAFailedLoadIsNeverAnEmptyList() {
        let app = launch("filelistFailed")
        wait(element(app, "files.list.failed.retry"))
        XCTAssertFalse(element(app, "files.list.empty").exists)
    }

    // MARK: Share sheet

    func testTheOwnerChangesSharingAndDoneSavesIt() {
        let app = launch("share")
        wait(element(app, "share.person.u1"))
        XCTAssertTrue(app.staticTexts["Amina Cherif"].exists, "names, never ids")
        element(app, "share.person.u2.role").tap()
        app.buttons["Editor"].firstMatch.tap()
        element(app, "share.addPeople").tap()
        wait(element(app, "share.picker.u3"))
        XCTAssertFalse(element(app, "share.picker.me").exists, "never the person sharing")
        XCTAssertFalse(element(app, "share.picker.u1").exists, "nor someone already added")
        element(app, "share.picker.u3").tap()
        wait(element(app, "share.person.u3"))
        let general = element(app, "share.general.editor")
        // The sheet's list is lazy: on a form sheet the general access rows start below the fold.
        for _ in 0..<5 where !(general.exists && general.isHittable) { app.swipeUp() }
        general.tap()
        element(app, "share.done").tap()
        XCTAssertTrue(element(app, "share.done").waitForNonExistence(timeout: 5), "saved: the sheet closes")
    }

    func testAFailedSaveKeepsTheSheetAndTheChoices() {
        let app = launch("share", ["-LiaisonStubShareFails"])
        wait(element(app, "share.addPeople"))
        element(app, "share.addPeople").tap()
        wait(element(app, "share.picker.u3"))
        element(app, "share.picker.u3").tap()
        element(app, "share.done").tap()
        wait(element(app, "share.saveError"), 5)
        XCTAssertTrue(element(app, "share.person.u3").exists)
    }

    func testANonOwnerSeesTheReadView() {
        let app = launch("shareReadonly")
        wait(element(app, "share.ownerOnly"))
        XCTAssertTrue(app.staticTexts["Owner: Margot Dufour"].exists)
        XCTAssertFalse(element(app, "share.addPeople").exists)
        XCTAssertFalse(element(app, "share.person.u1.role").isHittable && element(app, "share.person.u1.role").exists)
    }

    // MARK: Editor

    func testTheReaderTicksATask() {
        let app = launch("markdown")
        wait(element(app, "editor.markdown"))
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Carrier claims'")).firstMatch.exists, "a page link reads its title")
        let box = app.switches.matching(NSPredicate(format: "label == 'Done: Check the parcel'")).firstMatch
        wait(box)
        box.tap()
        XCTAssertEqual(box.value as? String, "1")
    }

    func testTheSlashBarConvertsAndAnEditSaves() {
        let app = launch("editor")
        let segment = app.textViews.matching(NSPredicate(format: "value BEGINSWITH 'Customers may return'")).firstMatch
        wait(segment)
        segment.tap()
        app.typeText(" /head")
        wait(element(app, "editor.suggest"), 5)
        element(app, "editor.suggest.heading2").tap()
        XCTAssertTrue(element(app, "editor.suggest").waitForNonExistence(timeout: 5))
        app.buttons["gallery.save"].tap()
        let saved = element(app, "gallery.markdown")
        XCTAssertTrue(saved.label.contains("## Customers may return"), saved.label)
        XCTAssertTrue(saved.label.contains("<details>raw</details>"), "a locked block is kept as written")
    }

    func testAnUnsupportedBodyOpensAsText() {
        let app = launch("source")
        wait(element(app, "editor.source"))
        XCTAssertFalse(element(app, "editor.sourceToggle").isEnabled)
    }

    // MARK: Screenshots

    private let variants: [(String, [String])] = [
        ("light", []),
        ("dark", ["-LiaisonStubDark"]),
        ("light-ax5", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
        ("dark-ax5", ["-LiaisonStubDark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
    ]

    private func shoot(_ app: XCUIApplication, _ name: String) {
        let shot = app.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["LIAISON_SCREENSHOT_DIR"], !dir.isEmpty {
            let device = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
            let url = URL(fileURLWithPath: dir)
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: url.appendingPathComponent("\(device)-\(name).png"))
        }
    }

    func testSharedScreenshots() {
        continueAfterFailure = true
        let pages: [(String, String)] = [
            ("attachments", "files.strip"), ("filelist", "files.list"), ("filelistFailed", "files.list.failed.retry"),
            ("share", "share.person.u1"), ("shareReadonly", "share.ownerOnly"), ("markdown", "editor.markdown"),
            ("editor", "editor.rich"), ("source", "editor.source"),
        ]
        for (name, args) in variants {
            for (page, ready) in pages {
                let app = launch(page, args)
                wait(element(app, ready), 15)
                if page == "attachments" { _ = element(app, "files.staged.staged-4.retry").waitForExistence(timeout: 5) }
                shoot(app, "p5shared-\(page)-\(name)")
                if page == "attachments", !name.hasSuffix("ax5") {
                    element(app, "files.attachment.f3").tap()
                    if element(app, "files.lightbox").waitForExistence(timeout: 5) {
                        sleep(1)
                        shoot(app, "p5shared-lightbox-\(name)")
                    }
                }
                if page == "editor", !name.hasSuffix("ax5") {
                    let segment = app.textViews.matching(NSPredicate(format: "value BEGINSWITH 'Customers may return'")).firstMatch
                    if segment.waitForExistence(timeout: 5) {
                        segment.tap()
                        app.typeText(" /")
                        if element(app, "editor.suggest").waitForExistence(timeout: 5) { shoot(app, "p5shared-editor-suggest-\(name)") }
                    }
                }
                app.terminate()
            }
        }
    }
}
