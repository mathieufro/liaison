// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// One picture of each main surface on the stand-in core, light and dark, at the default and the
/// largest accessibility text size: the colour roles the web and desktop paint (app identity,
/// avatars, agent identity, statuses, charts) seen together. With `LIAISON_SCREENSHOT_DIR` set
/// (xcodebuild: `TEST_RUNNER_LIAISON_SCREENSHOT_DIR`) they are written there as PNG files;
/// `COLOUR_TOUR_VARIANTS` (comma-separated: light, dark, light-ax5, dark-ax5) narrows the run.
final class ColourTourUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = true
    }

    private struct Variant {
        let name: String
        let args: [String]
    }

    private var variants: [Variant] {
        let all = [
            Variant(name: "light", args: []),
            Variant(name: "dark", args: ["-LiaisonStubDark"]),
            Variant(name: "light-ax5", args: ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
            Variant(name: "dark-ax5", args: ["-LiaisonStubDark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
        ]
        let only = (ProcessInfo.processInfo.environment["COLOUR_TOUR_VARIANTS"] ?? "").split(separator: ",").map(String.init)
        return only.isEmpty ? all : all.filter { only.contains($0.name) }
    }

    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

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

    @discardableResult
    private func wait(_ app: XCUIApplication, _ id: String, _ timeout: TimeInterval = 10) -> Bool {
        let found = element(app, id).waitForExistence(timeout: timeout)
        XCTAssertTrue(found, id)
        return found
    }

    /// Opens a Work row (scrolling to it when the text is large).
    private func openWork(_ app: XCUIApplication, _ row: String) {
        wait(app, "work-list", 15)
        let e = element(app, row)
        for _ in 0..<6 where !(e.exists && e.isHittable) { app.swipeUp() }
        e.tap()
    }

    /// Launches on [tab], runs [then] and saves the picture as `colour-<name>-<variant>`.
    private func tour(_ name: String, tab: String? = nil, open: String? = nil, _ then: (XCUIApplication) -> Void) {
        for v in variants {
            var args = v.args
            if let tab { args += ["-LiaisonStubTab", tab] }
            if let open { args += ["-LiaisonStubOpen", open] }
            let app = launch(args)
            then(app)
            sleep(1)
            shoot(app, "colour-\(name)-\(v.name)")
            app.terminate()
        }
    }

    func testHomeChatsAndThread() {
        tour("home", tab: "home") { app in wait(app, "home-status", 15) }
        tour("chats", tab: "threads") { app in wait(app, "threads-list", 15) }
        tour("thread", open: "liaison://thread/t2") { app in wait(app, "thread-screen", 15) }
    }

    func testWorkTicketsAndProjects() {
        tour("work", tab: "work") { app in wait(app, "work-list", 15) }
        tour("tickets", tab: "work") { app in
            openWork(app, "work-tickets")
            wait(app, "ticket-t-1")
        }
        tour("ticket", tab: "work") { app in
            openWork(app, "work-tickets")
            if wait(app, "ticket-t-1") { element(app, "ticket-t-1").tap() }
            wait(app, "ticket-stream")
        }
        tour("projects", tab: "work") { app in
            openWork(app, "work-projects")
            wait(app, "project-row.APP")
        }
        tour("board", tab: "work") { app in
            openWork(app, "work-projects")
            if wait(app, "project-row.APP") { element(app, "project-row.APP").tap() }
            wait(app, "project-layout")
        }
    }

    func testMailCalendarAgentsContactsAndApps() {
        tour("mail", tab: "work") { app in
            openWork(app, "work-mail")
            wait(app, "mail.list")
        }
        tour("calendar", tab: "work") { app in
            openWork(app, "work-calendar")
            wait(app, "calendar-home")
        }
        tour("agents", tab: "work") { app in
            openWork(app, "work.row.agents")
            sleep(2)
        }
        tour("contacts", tab: "work") { app in
            openWork(app, "work-contacts")
            sleep(2)
        }
        tour("you", tab: "you") { app in sleep(2) }
        tour("addons", tab: "you") { app in
            let row = element(app, "you.row.apps")
            for _ in 0..<6 where !(row.exists && row.isHittable) { app.swipeUp() }
            row.tap()
            // The index itself: at AX5 a given app's section can sit below the fold of the lazy list.
            wait(app, "addons-index", 15)
        }
    }
}
