// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// Projects over the real UI on the stand-in core (`-LiaisonStub -LiaisonStubSignedIn`):
/// Work -> Projects -> a project's board (iPhone: lists with a status picker; iPad: columns),
/// a task moved through its status menu, the task screen and back, a link to a task cold and
/// warm with the projects home underneath, offline writes refused.
/// Runs on iPhone and iPad simulators with the `LiaisonUITests` scheme.
final class ProjectsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    /// A real-device screenshot for review, when LIAISON_KIT_SNAPSHOT_DIR is set.
    private func save(_ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["LIAISON_KIT_SNAPSHOT_DIR"] else { return }
        let png = XCUIScreen.main.screenshot().pngRepresentation
        try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("ui-\(name).png"))
    }

    /// A compact width draws one lane at a time with a status picker: the iPhone, and on iPad
    /// the board beside the projects list (columns again once the list is hidden).
    private func oneLane(_ app: XCUIApplication) -> Bool {
        !isPad || element(app, "lane-pick.Todo").waitForExistence(timeout: 2)
    }

    private func openProject(_ app: XCUIApplication) {
        let work = app.tabBars.buttons["Work"].exists ? app.tabBars.buttons["Work"].firstMatch : app.buttons["Work"].firstMatch
        XCTAssertTrue(work.waitForExistence(timeout: 10))
        work.tap()
        XCTAssertTrue(element(app, "work-projects").waitForExistence(timeout: 5))
        element(app, "work-projects").tap()
        XCTAssertTrue(element(app, "project-row.APP").waitForExistence(timeout: 5))
        element(app, "project-row.APP").tap()
        XCTAssertTrue(element(app, "project-layout").waitForExistence(timeout: 5), "the project's board opens")
    }

    /// The phone's status picker is drawn, not only laid out: each chip's pixels are not one colour
    /// (a band of empty board where the chips should be read as a board without lanes).
    func testThePhoneStatusPickerIsDrawn() {
        let app = launch()
        openProject(app)
        guard oneLane(app) else { return }
        let chip = element(app, "lane-pick.Todo")
        XCTAssertTrue(chip.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1.5)
        save("board-picker-\(isPad ? "ipad" : "iphone")")
        XCTAssertFalse(Self.isOneColour(chip.screenshot().image), "the Todo chip is drawn")
    }

    /// Opened by a link, the board is drawn before the header's add-on chips arrive and the header
    /// grows under the navigation bar: the picker is still drawn then (S20: a blank band on a
    /// board opened by its link whose first lane holds work).
    func testThePhoneStatusPickerIsDrawnOnABoardOpenedByLink() throws {
        try XCTSkipIf(isPad, "the iPad draws columns")
        let app = launch(["-LiaisonStubSlowSlots", "-LiaisonStubOpen", "liaison://attention/projects/project/p-app"])
        XCTAssertTrue(element(app, "project-layout").waitForExistence(timeout: 10), "the board opens from its link")
        XCTAssertTrue(element(app, "addons-slots").waitForExistence(timeout: 10), "the header's add-on chips arrive")
        let chip = element(app, "lane-pick.Todo")
        XCTAssertTrue(chip.waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 1.5)
        save("board-picker-link-iphone")
        XCTAssertFalse(Self.isOneColour(chip.screenshot().image), "the Todo chip is drawn")
        XCTAssertTrue(element(app, "task-card.APP-2").isHittable, "the first lane's work shows under the picker")
    }

    /// At the accessibility text sizes the project's key takes its own line in the header, above
    /// the "About" button: squeezed beside another control, a key such as "BACKLOG" broke mid-word
    /// ("BACK-LOG", S20 close walk). The view picker is a menu in the bar.
    func testTheProjectKeyTakesItsOwnLineAtAccessibilitySizes() {
        // Opened by its link: at this text size Work's menu rows sit below the fold.
        let app = launch(["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
                          "-LiaisonStubOpen", "liaison://attention/projects/project/p-app"])
        let key = element(app, "project-key")
        let about = element(app, "project-about")
        let picker = element(app, "project-layout")
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "the board opens from its link")
        XCTAssertTrue(key.exists)
        XCTAssertTrue(about.exists, "the description sits behind About")
        XCTAssertLessThanOrEqual(key.frame.maxY, about.frame.minY + 1, "the key sits above About, not beside it")
        save("board-key-ax5-\(isPad ? "ipad" : "iphone")")
    }

    /// The view picker is a menu in the bar: List shows the task rows, Kanban the board again.
    func testTheViewMenuSwitchesBetweenBoardAndList() {
        let app = launch(["-LiaisonStubOpen", "liaison://attention/projects/project/p-app"])
        let picker = element(app, "project-layout")
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "the board opens from its link")
        picker.tap()
        let list = app.buttons["List view"].firstMatch
        XCTAssertTrue(list.waitForExistence(timeout: 5), "the menu offers List view")
        list.tap()
        XCTAssertTrue(element(app, "project-list").waitForExistence(timeout: 5), "the list shows")
        XCTAssertTrue(element(app, "task-row.APP-1").exists)
        picker.tap()
        app.buttons["Kanban view"].firstMatch.tap()
        XCTAssertTrue(element(app, "project-board").waitForExistence(timeout: 5), "the board again")
    }

    /// Whether every pixel of `image` is the same colour (within a small tolerance).
    static func isOneColour(_ image: UIImage) -> Bool {
        guard let cg = image.cgImage else { return true }
        let w = cg.width, h = cg.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        guard let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return true }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        let (r0, g0, b0) = (Int(px[0]), Int(px[1]), Int(px[2]))
        for i in stride(from: 0, to: px.count, by: 4) where abs(Int(px[i]) - r0) + abs(Int(px[i + 1]) - g0) + abs(Int(px[i + 2]) - b0) > 24 {
            return false
        }
        return true
    }

    func testBoardThenATaskAndBack() {
        let app = launch()
        openProject(app)
        if oneLane(app) {
            XCTAssertTrue(element(app, "lane-pick.Todo").exists, "a compact width: one lane at a time with a status picker")
            element(app, "lane-pick.In progress").tap()
        }
        let card = element(app, "task-card.APP-1")
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        save("board-\(isPad ? "ipad" : "iphone")")
        card.tap()
        XCTAssertTrue(element(app, "task-screen").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "task-title").exists)
        XCTAssertTrue(element(app, "task-status").exists)
        let checklist = element(app, "checklist-item.Lists render offline")
        for _ in 0..<6 where !checklist.exists { app.swipeUp() }
        XCTAssertTrue(checklist.exists, "the checklist with its validation levels")
        save("task-\(isPad ? "ipad" : "iphone")")
        app.backToList()
        XCTAssertTrue(element(app, "project-layout").waitForExistence(timeout: 5))
    }

    func testBATaskMovesThroughItsStatusMenu() {
        let app = launch()
        openProject(app)
        let card = element(app, "task-card.APP-2")
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        card.press(forDuration: 1.0)
        let moveTo = app.buttons["Move to…"].firstMatch
        XCTAssertTrue(moveTo.waitForExistence(timeout: 5), "the card's status menu")
        moveTo.tap()
        let done = app.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 15), "the status submenu")
        done.tap()
        if oneLane(app) { element(app, "lane-pick.Done").tap() }
        // Columns narrower than the board (beside the projects list on iPad): Done is off to the right.
        let moved = element(app, "task-card.APP-2")
        for _ in 0..<4 where !moved.waitForExistence(timeout: 2) {
            // An empty spot low on the board: a drag there scrolls the lanes (on a card it moves it).
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.8))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.8)))
        }
        XCTAssertTrue(moved.waitForExistence(timeout: 5), "the card is in Done")
    }

    /// A task's field opens its editor as a screen of its own; the web's check and words, then
    /// only that field is saved and the task shows it.
    func testAFieldIsEditedOnItsOwnScreen() {
        let app = launch(["-LiaisonStubOpen", "liaison://attention/projects/task/t1"])
        XCTAssertTrue(element(app, "task-screen").waitForExistence(timeout: 10))
        let field = element(app, "task-field.estimate")
        for _ in 0..<6 where !field.isHittable { app.swipeUp() }
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        XCTAssertTrue(element(app, "task-field-editor").waitForExistence(timeout: 5))
        let input = element(app, "dashboards.cell.input")
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        input.tap()
        input.typeText("abc")
        element(app, "dashboards.cell.save").tap()
        XCTAssertTrue(app.staticTexts["Enter a number."].waitForExistence(timeout: 5), "the web's words")
        input.tap()
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 3) + "3")
        element(app, "dashboards.cell.save").tap()
        XCTAssertTrue(element(app, "task-screen").waitForExistence(timeout: 5), "back on the task")
        let saved = app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'task-field.estimate' AND label CONTAINS '3'")).firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 5), "the task shows it")
    }

    func testALinkOpensTheTaskWithTheProjectsHomeUnderneathColdAndWarm() {
        let app = launch(["-LiaisonStubOpen", "liaison://attention/projects/task/t4"])
        XCTAssertTrue(element(app, "task-screen").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "task-title").waitForExistence(timeout: 5))
        app.backToList()
        XCTAssertTrue(element(app, "projects-home").waitForExistence(timeout: 5), "back lands on the projects home")
        app.open(URL(string: "liaison://attention/projects/task/t1")!)
        XCTAssertTrue(element(app, "task-screen").waitForExistence(timeout: 10))
    }

    func testOfflineShowsTheCachedBoardAndRefusesWrites() {
        let app = launch(["-LiaisonStubOffline"])
        openProject(app)
        XCTAssertTrue(element(app, "offline-banner").waitForExistence(timeout: 5))
        if oneLane(app) { element(app, "lane-pick.In progress").tap() }
        element(app, "task-card.APP-1").tap()
        XCTAssertTrue(element(app, "task-screen").waitForExistence(timeout: 5))
        element(app, "task-actions").tap()
        let delete = element(app, "task-delete")
        XCTAssertTrue(delete.waitForExistence(timeout: 5))
        delete.tap()
        let confirm = element(app, "task-delete-confirm")
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        let refused = app.staticTexts.containing(NSPredicate(format: "label CONTAINS[c] %@", "Nothing was changed")).firstMatch
        if !refused.waitForExistence(timeout: 5) { save("debug-offline") }
        XCTAssertTrue(refused.exists, "refused with a message, not queued")
        XCTAssertTrue(element(app, "task-title").exists, "the task stays (nothing deleted)")
    }
}
