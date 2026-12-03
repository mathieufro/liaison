// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// P5 T5.5 Agents on the stand-in server (`-LiaisonStub -LiaisonStubSignedIn`): Work > Agents
/// opens the person's own agent, a member sees only the tabs they may open, a routine is
/// created and run now. `testAgentsScreenshots` captures light and dark at the default size and
/// AX5 (with `LIAISON_SCREENSHOT_DIR`: PNGs `<device>-<name>.png`).
final class AgentsUITests: XCTestCase {
    private let daily = "r0000000-0000-4000-8000-000000000001"

    override func setUp() { continueAfterFailure = false }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launchEnvironment["TZ"] = "UTC"
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    private func wait(_ e: XCUIElement, _ timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
        let found = e.waitForExistence(timeout: timeout)
        if !found { print("AGENTS-TREE\n" + XCUIApplication().debugDescription) }
        XCTAssertTrue(found, "\(e) never appeared", file: file, line: line)
    }

    private func reveal(_ app: XCUIApplication, _ id: String) {
        let e = element(app, id)
        _ = e.waitForExistence(timeout: 3)
        var tries = 0
        while !(e.exists && e.isHittable) && tries < 10 {
            app.swipeUpColumns()
            tries += 1
        }
        while !(e.exists && e.isHittable) && tries < 20 {
            app.swipeDownColumns()
            tries += 1
        }
    }

    /// Reveals [id] and taps it; at AX5 a row may sit under the tab bar, so one more nudge.
    private func tapRevealed(_ app: XCUIApplication, _ id: String) {
        reveal(app, id)
        let e = element(app, id)
        if e.exists && !e.isHittable { app.swipeUpColumns() }
        if e.exists { e.tap() } else { XCTFail("\(id) never appeared") }
    }

    private func openAgent(_ app: XCUIApplication) {
        let work = app.tabBars.buttons["Work"].exists ? app.tabBars.buttons["Work"].firstMatch : app.buttons["Work"].firstMatch
        wait(work)
        work.tap()
        reveal(app, "work.row.agents")
        wait(element(app, "work.row.agents"))
        element(app, "work.row.agents").tap()
        wait(element(app, "agents.header"))
    }

    private func tab(_ app: XCUIApplication, _ name: String) {
        // At AX5 the tabs are a menu.
        if element(app, "agents.tabs.menu").exists {
            reveal(app, "agents.tabs.menu")
            element(app, "agents.tabs.menu").tap()
            wait(element(app, "agents.tab.\(name)"), 5)
            element(app, "agents.tab.\(name)").tap()
            return
        }
        reveal(app, "agents.tab.\(name)")
        element(app, "agents.tab.\(name)").tap()
    }

    // MARK: Flows

    func testOwnerOpensTheirAgentWithEveryTab() {
        let app = launch()
        openAgent(app)
        XCTAssertTrue(element(app, "agents.header.kind").exists)
        for t in ["overview", "skills", "routines", "memory", "knowledge", "activity", "settings"] {
            XCTAssertTrue(element(app, "agents.tab.\(t)").exists, "\(t) is shown to the owner")
        }
        wait(element(app, "agents.overview.purpose"))
        tab(app, "routines")
        wait(element(app, "agents.routine.\(daily)"))
    }

    func testAMemberSeesNoActivityOrSettings() {
        let app = launch(["-LiaisonStubAgentsMember"])
        openAgent(app)
        wait(element(app, "agents.tab.knowledge"))
        XCTAssertFalse(element(app, "agents.tab.activity").exists, "absent, not disabled")
        XCTAssertFalse(element(app, "agents.tab.settings").exists)
    }

    func testCreateARoutineThenRunItNow() {
        let app = launch()
        openAgent(app)
        tab(app, "routines")
        reveal(app, "agents.routines.new")
        element(app, "agents.routines.new").tap()
        wait(element(app, "agents.form.name"))
        element(app, "agents.form.name").tap()
        app.typeText("weekly-report")
        element(app, "agents.form.description").tap()
        app.typeText("Every Monday")
        element(app, "agents.form.prompt").tap()
        app.typeText("Write the weekly report.")
        element(app, "agents.form.save").tap()
        wait(element(app, "agents.header"))
        let created = app.staticTexts["weekly-report"].firstMatch
        reveal(app, "agents.routines.new")
        wait(created)

        reveal(app, "agents.routine.\(daily)")
        element(app, "agents.routine.\(daily)").tap()
        wait(element(app, "agents.routine.runNow"))
        element(app, "agents.routine.runNow").tap()
        wait(element(app, "agents.notice.text"))
        XCTAssertEqual(element(app, "agents.notice.text").label, "The run has started.")
    }

    func testAnIncompleteRoutineShowsWhatIsMissing() {
        let app = launch()
        openAgent(app)
        tab(app, "routines")
        reveal(app, "agents.routines.new")
        element(app, "agents.routines.new").tap()
        wait(element(app, "agents.form.save"))
        element(app, "agents.form.save").tap()
        wait(element(app, "agents.form.errors"))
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

    func testAgentsScreenshots() {
        continueAfterFailure = true
        for (name, args) in variants {
            // Each group from a fresh launch: no back navigation at large text sizes.
            var app = launch(args)
            openAgent(app)
            reveal(app, "agents.overview.purpose")
            app.swipeDownColumns()
            shoot(app, "p5agents-overview-\(name)")
            tab(app, "skills")
            reveal(app, "agents.skill.s-own")
            shoot(app, "p5agents-skills-\(name)")
            tab(app, "routines")
            reveal(app, "agents.routine.\(daily)")
            shoot(app, "p5agents-routines-\(name)")
            tapRevealed(app, "agents.routine.\(daily)")
            wait(element(app, "agents.routine.status"))
            shoot(app, "p5agents-routine-\(name)")
            tapRevealed(app, "agents.run.run1")
            wait(element(app, "agents.run"))
            sleep(1)
            shoot(app, "p5agents-run-\(name)")
            app.terminate()

            app = launch(args)
            openAgent(app)
            tab(app, "routines")
            tapRevealed(app, "agents.routines.new")
            wait(element(app, "agents.form.name"))
            shoot(app, "p5agents-routine-form-\(name)")
            app.terminate()

            app = launch(args)
            openAgent(app)
            tab(app, "memory")
            reveal(app, "agents.memory.group.topics")
            shoot(app, "p5agents-memory-\(name)")
            tab(app, "activity")
            reveal(app, "agents.activity.0")
            shoot(app, "p5agents-activity-\(name)")
            tab(app, "settings")
            reveal(app, "agents.settings.name")
            shoot(app, "p5agents-settings-\(name)")
            app.terminate()
        }
    }
}
