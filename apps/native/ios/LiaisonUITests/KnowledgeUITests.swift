// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// P5 T5.3 Knowledge on the stand-in server (`-LiaisonStub -LiaisonStubSignedIn`): Work >
/// Knowledge, the tree and search, a page with autosave and the conflict chooser, a draft
/// back after the app was killed, "You can't open this page", Trash with Undo, folders,
/// synced sources and import. `testKnowledgeScreenshots` captures light and dark at the
/// default size and AX5 (with `LIAISON_SCREENSHOT_DIR`: PNGs `<device>-<name>.png`).
final class KnowledgeUITests: XCTestCase {
    private let doc = "22222222-2222-4222-8222-222222222222"
    private let folder = "33333333-3333-4333-8333-333333333333"

    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String] = [], freshDrafts: Bool = true) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
            + (freshDrafts ? ["-LiaisonStubKnowledgeFreshDrafts"] : []) + extra
        app.launchEnvironment["TZ"] = "UTC"
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    private func wait(_ e: XCUIElement, _ timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
        let found = e.waitForExistence(timeout: timeout)
        if !found { print("KNOWLEDGE-TREE\n" + XCUIApplication().debugDescription) }
        XCTAssertTrue(found, "\(e) never appeared", file: file, line: line)
    }

    /// Scrolls the list until [id] is on screen (the rows below the fold are not built yet).
    private func reveal(_ app: XCUIApplication, _ id: String) {
        let e = element(app, id)
        _ = e.waitForExistence(timeout: 3)
        var tries = 0
        while !(e.exists && e.isHittable) && tries < 6 {
            app.swipeUpColumns()
            tries += 1
        }
        // Above the screen: back up.
        while !(e.exists && e.isHittable) && tries < 12 {
            app.swipeDownColumns()
            tries += 1
        }
    }

    private func openKnowledge(_ app: XCUIApplication) {
        let work = app.tabBars.buttons["Work"].exists ? app.tabBars.buttons["Work"].firstMatch : app.buttons["Work"].firstMatch
        wait(work)
        work.tap()
        reveal(app, "work.row.knowledge")
        wait(element(app, "work.row.knowledge"))
        element(app, "work.row.knowledge").tap()
        wait(element(app, "knowledge.home"))
    }

    private func openPage(_ app: XCUIApplication) {
        openKnowledge(app)
        reveal(app, "knowledge.home.recent.\(doc)")
        let row = element(app, "knowledge.home.recent.\(doc)")
        wait(row)
        row.tap()
        wait(element(app, "knowledge.document.title"))
    }

    private func pageActions(_ app: XCUIApplication, _ id: String) {
        element(app, "knowledge.document.actions").tap()
        wait(element(app, id), 5)
        element(app, id).tap()
    }

    // MARK: Home

    func testHomeShowsTheTreeFirstSearchesAndOpensAPage() {
        let app = launch()
        openKnowledge(app)
        wait(element(app, "knowledge.home.createFrom"))
        XCTAssertTrue(element(app, "knowledge.home.import").exists, "the Imports permission shows Import from Notion")
        wait(element(app, "knowledge.tree.folder.\(folder)"))
        XCTAssertTrue(element(app, "knowledge.home.needsReview").exists)
        let search = app.textFields.firstMatch
        search.tap()
        search.typeText("return")
        wait(element(app, "knowledge.search.hit.knowledge.\(doc)"), 10)
        XCTAssertTrue(element(app, "knowledge.search.hit.google-drive.g1").exists)
        element(app, "knowledge.search.hit.knowledge.\(doc)").tap()
        wait(element(app, "knowledge.document.meta"))
    }

    func testAReaderGetsNoCreateMenuAndNoImport() {
        let app = launch(["-LiaisonStubKnowledgeReader"])
        openKnowledge(app)
        wait(element(app, "knowledge.home.createFrom"))
        XCTAssertFalse(element(app, "knowledge.home.newMenu").exists)
        XCTAssertFalse(element(app, "knowledge.home.import").exists)
    }

    func testAFailedHomeIsNeverEmpty() {
        let app = launch(["-LiaisonStubKnowledgeHomeFails"])
        openKnowledge(app)
        wait(element(app, "knowledge.home.failed.retry"))
        XCTAssertFalse(element(app, "knowledge.home.empty").exists)
    }

    // MARK: Page

    func testAPageThatCannotBeOpenedSaysSo() {
        let app = launch(["-LiaisonStubKnowledgeNoAccess"])
        openKnowledge(app)
        reveal(app, "knowledge.home.recent.\(doc)")
        element(app, "knowledge.home.recent.\(doc)").tap()
        wait(element(app, "knowledge.document.noAccess.action"))
        XCTAssertTrue(app.staticTexts["You can't open this page"].exists || element(app, "knowledge.document.noAccess.title").exists)
    }

    /// P8-F25: a new page opened with no place to type its body.
    func testANewPageHasABodyToTypeIn() {
        let app = launch()
        openKnowledge(app)
        wait(element(app, "knowledge.home.newMenu"))
        element(app, "knowledge.home.newMenu").tap()
        wait(element(app, "knowledge.home.newPage"), 5)
        element(app, "knowledge.home.newPage").tap()
        wait(element(app, "knowledge.document.title"))
        let body = app.textViews.matching(NSPredicate(format: "identifier BEGINSWITH 'editor.block.'")).firstMatch
        wait(body)
        body.tap()
        body.typeText("Shipping notes")
        XCTAssertEqual(body.value as? String, "Shipping notes")
        shoot(app, "p8-new-page-body-light")
    }

    func testAConflictAsksWhatToKeepAndKeepMineSaves() {
        let app = launch(["-LiaisonStubKnowledgeConflict"])
        openPage(app)
        element(app, "knowledge.document.title").coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        app.typeText(" EU")
        wait(element(app, "knowledge.document.choose"), 15)
        element(app, "knowledge.document.choose").tap()
        wait(element(app, "knowledge.conflict.keepMine"))
        XCTAssertTrue(element(app, "knowledge.conflict.takeTheirs").exists)
        XCTAssertTrue(element(app, "knowledge.conflict.seeBoth").exists)
        element(app, "knowledge.conflict.keepMine").tap()
        let status = element(app, "knowledge.document.status")
        let saved = NSPredicate(format: "label == 'Saved'")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: saved, object: status)], timeout: 15), .completed)
        XCTAssertFalse(element(app, "knowledge.document.banner").exists)
    }

    func testUnsavedTextComesBackAfterTheAppWasKilled() {
        let first = launch(["-LiaisonStubKnowledgeSavesOffline"])
        openPage(first)
        element(first, "knowledge.document.title").tap()
        first.typeText(" kept")
        // The save gets no answer: the text stays on the device.
        let status = element(first, "knowledge.document.status")
        let notSaved = NSPredicate(format: "label BEGINSWITH 'Not saved'")
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: notSaved, object: status)], timeout: 15), .completed)
        first.terminate()

        let again = launch(freshDrafts: false)
        openPage(again)
        wait(element(again, "knowledge.document.banner"), 10)
        XCTAssertTrue((element(again, "knowledge.document.title").value as? String ?? "").contains("kept"), "the text is back")
    }

    func testMoveToTrashGoesBackWithUndo() {
        let app = launch()
        openPage(app)
        pageActions(app, "knowledge.document.trash")
        wait(element(app, "knowledge.notice.undo"), 10)
        wait(element(app, "knowledge.home"))
        element(app, "knowledge.notice.undo").tap()
        wait(element(app, "knowledge.notice"), 5)
    }

    func testPageActionsAndHistory() {
        let app = launch()
        openPage(app)
        element(app, "knowledge.document.actions").tap()
        for id in ["knowledge.document.verify", "knowledge.document.share", "knowledge.document.copyLink", "knowledge.document.move", "knowledge.document.history", "knowledge.document.trash"] {
            wait(element(app, id), 5)
        }
        element(app, "knowledge.document.history").tap()
        wait(element(app, "knowledge.history.version.v1"))
        element(app, "knowledge.history.version.v1").tap()
        wait(element(app, "knowledge.version.restore"))
        element(app, "knowledge.version.restore").tap()
        wait(element(app, "knowledge.version.restore.confirm"), 5)
        element(app, "knowledge.version.restore.confirm").tap()
        wait(element(app, "knowledge.document.meta"))
    }

    func testASyncedPageIsReadOnlyWithOpenOriginal() {
        let app = launch(["-LiaisonStubKnowledgeSynced"])
        openPage(app)
        wait(element(app, "knowledge.document.synced"))
        XCTAssertTrue(element(app, "knowledge.document.openOriginal").exists)
        XCTAssertFalse(app.textFields["knowledge.document.title"].exists, "no title field on a synced page")
        element(app, "knowledge.document.actions").tap()
        wait(element(app, "knowledge.document.share"), 5)
        XCTAssertFalse(element(app, "knowledge.document.trash").exists)
        XCTAssertFalse(element(app, "knowledge.document.verify").exists)
    }

    // MARK: Folder, trash, sources, import

    func testFolderDeleteNamesTheFolderAndSaysNoPageIsDeleted() {
        let app = launch()
        openKnowledge(app)
        element(app, "knowledge.tree.folder.\(folder)").tap()
        wait(element(app, "knowledge.folder.inside.page.\(doc)"))
        element(app, "knowledge.folder.actions").tap()
        wait(element(app, "knowledge.folder.delete"), 5)
        element(app, "knowledge.folder.delete").tap()
        wait(element(app, "knowledge.folder.delete.confirm"), 5)
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'Policies'")).count > 0)
        element(app, "knowledge.folder.delete.confirm").tap()
        wait(element(app, "knowledge.home"))
    }

    func testTrashDeleteForGoodConfirmsOnce() {
        let app = launch()
        openKnowledge(app)
        reveal(app, "knowledge.home.trash")
        element(app, "knowledge.home.trash").tap()
        wait(element(app, "knowledge.trash.row.t1.delete"))
        element(app, "knowledge.trash.row.t1.delete").tap()
        wait(element(app, "knowledge.trash.delete.confirm"), 5)
        element(app, "knowledge.trash.delete.confirm").tap()
        XCTAssertTrue(element(app, "knowledge.trash.row.t1").waitForNonExistence(timeout: 5))
    }

    func testSyncedSourcesAndAddSource() {
        let app = launch()
        openKnowledge(app)
        reveal(app, "knowledge.home.syncedSources")
        element(app, "knowledge.home.syncedSources").tap()
        wait(element(app, "knowledge.syncedSources.row.s1.sync"))
        element(app, "knowledge.syncedSources.add").tap()
        wait(element(app, "knowledge.addSource.folderId"))
        element(app, "knowledge.addSource.submit").tap()
        XCTAssertTrue(element(app, "knowledge.addSource").exists, "an invalid folder id is refused on the device")
        element(app, "knowledge.addSource.folderId").tap()
        app.typeText("0AB-xyz_12345")
        element(app, "knowledge.addSource.name").tap()
        app.typeText("Manuals")
        element(app, "knowledge.addSource.submit").tap()
        wait(element(app, "knowledge.syncedSources"))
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

    func testKnowledgeScreenshots() {
        continueAfterFailure = true
        for (name, args) in variants {
            var app = launch(args)
            openKnowledge(app)
            wait(element(app, "knowledge.home.createFrom"))
            shoot(app, "p5knowledge-home-\(name)")
            reveal(app, "knowledge.home.recent.\(doc)")
            element(app, "knowledge.home.recent.\(doc)").tap()
            wait(element(app, "knowledge.document.meta"))
            sleep(1)
            shoot(app, "p5knowledge-document-\(name)")
            app.backToList()
            wait(element(app, "knowledge.home"))
            reveal(app, "knowledge.tree.folder.\(folder)")
            element(app, "knowledge.tree.folder.\(folder)").tap()
            reveal(app, "knowledge.folder.inside.page.\(doc)")
            shoot(app, "p5knowledge-folder-\(name)")
            app.terminate()

            app = launch(args)
            openKnowledge(app)
            reveal(app, "knowledge.home.trash")
            element(app, "knowledge.home.trash").tap()
            reveal(app, "knowledge.trash.row.t1")
            shoot(app, "p5knowledge-trash-\(name)")
            app.backToList()
            reveal(app, "knowledge.home.syncedSources")
            element(app, "knowledge.home.syncedSources").tap()
            reveal(app, "knowledge.syncedSources.row.s1")
            shoot(app, "p5knowledge-synced-sources-\(name)")
            reveal(app, "knowledge.syncedSources.add")
            element(app, "knowledge.syncedSources.add").tap()
            wait(element(app, "knowledge.addSource")) // the screen: at the largest text its fields start below the fold
            shoot(app, "p5knowledge-add-source-\(name)")
            app.terminate()

            app = launch(args + ["-LiaisonStubKnowledgeConflict"])
            openPage(app)
            element(app, "knowledge.document.title").coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
            app.typeText(" EU")
            if element(app, "knowledge.document.choose").waitForExistence(timeout: 15) {
                app.swipeDown()
                shoot(app, "p5knowledge-document-conflict-\(name)")
                element(app, "knowledge.document.choose").tap()
                if element(app, "knowledge.conflict.keepMine").waitForExistence(timeout: 5) { shoot(app, "p5knowledge-conflict-choices-\(name)") }
            }
            app.terminate()

            app = launch(args + ["-LiaisonStubKnowledgeSynced"])
            openPage(app)
            wait(element(app, "knowledge.document.synced"))
            shoot(app, "p5knowledge-document-synced-\(name)")
            app.terminate()

            app = launch(args + ["-LiaisonStubKnowledgeHomeFails"])
            openKnowledge(app)
            wait(element(app, "knowledge.home.failed.retry"))
            shoot(app, "p5knowledge-home-failed-\(name)")
            app.terminate()

            app = launch(args + ["-LiaisonStubKnowledgeNoAccess"])
            openKnowledge(app)
            reveal(app, "knowledge.home.recent.\(doc)")
            element(app, "knowledge.home.recent.\(doc)").tap()
            wait(element(app, "knowledge.document.noAccess.action"))
            shoot(app, "p5knowledge-document-noaccess-\(name)")
            app.terminate()
        }
    }
}
