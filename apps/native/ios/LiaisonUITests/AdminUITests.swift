// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// P5 T5.6 Workspace admin on the stand-in server (`-LiaisonStub -LiaisonStubSignedIn`): the
/// You row only for an admin, invite a person, change a person's role, one confirm naming the
/// target before a destructive action. `testAdminScreenshots` captures light and dark at the
/// default size and AX5 (with `LIAISON_SCREENSHOT_DIR`: PNGs `<device>-<name>.png`).
final class AdminUITests: XCTestCase {
    private let ada = "u0000000-0000-4000-8000-000000000002"
    private let salesRole = "ro000000-0000-4000-8000-000000000003"
    private let memberRole = "ro000000-0000-4000-8000-000000000002"
    private let template = "dt000000-0000-4000-8000-000000000001"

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
        if !found { print("ADMIN-TREE\n" + XCUIApplication().debugDescription) }
        XCTAssertTrue(found, "\(e) never appeared", file: file, line: line)
    }

    private func reveal(_ app: XCUIApplication, _ id: String) {
        let e = element(app, id)
        _ = e.waitForExistence(timeout: 3)
        var tries = 0
        while !(e.exists && e.isHittable) && tries < 12 {
            app.swipeUpColumns()
            tries += 1
        }
        while !(e.exists && e.isHittable) && tries < 24 {
            app.swipeDownColumns()
            tries += 1
        }
    }

    private func tapRevealed(_ app: XCUIApplication, _ id: String) {
        reveal(app, id)
        let e = element(app, id)
        if e.exists && !e.isHittable { app.swipeUpColumns() }
        if e.exists { e.tap() } else { XCTFail("\(id) never appeared") }
    }

    private func openYou(_ app: XCUIApplication) {
        let you = app.tabBars.buttons["You"].exists ? app.tabBars.buttons["You"].firstMatch : app.buttons["You"].firstMatch
        wait(you)
        you.tap()
        wait(element(app, "you-screen"))
    }

    private func openAdmin(_ app: XCUIApplication) {
        openYou(app)
        tapRevealed(app, "you.admin")
        wait(element(app, "admin.index"))
    }

    private func openSection(_ app: XCUIApplication, _ id: String) {
        openAdmin(app)
        tapRevealed(app, "admin.section.\(id)")
    }

    // MARK: Flows

    func testTheAdminRowIsHiddenForAMember() {
        let app = launch(["-LiaisonStubAdminMember"])
        openYou(app)
        reveal(app, "settings-about")
        wait(element(app, "settings-about"))
        XCTAssertFalse(element(app, "you.admin").exists, "a member without admin scopes sees no Workspace admin")
    }

    func testInviteAUser() {
        let app = launch()
        openSection(app, "users")
        wait(element(app, "admin.person.\(ada)"))
        element(app, "admin.invite.open").tap()
        wait(element(app, "admin.invite.email"))
        element(app, "admin.invite.email").tap()
        element(app, "admin.invite.email").typeText("new.hire@example.com")
        tapRevealed(app, "admin.invite.role.\(memberRole)")
        tapRevealed(app, "admin.invite.send")
        // Sent: the form closes and says to whom.
        let toast = element(app, "toast")
        wait(toast)
        XCTAssertTrue(toast.staticTexts["Invitation sent to new.hire@example.com"].exists)
        wait(element(app, "admin.people"))
    }

    func testChangeAPersonsRole() {
        let app = launch()
        openSection(app, "users")
        tapRevealed(app, "admin.person.\(ada)")
        wait(element(app, "admin.personPage"))
        reveal(app, "admin.person.role.\(salesRole)")
        let toggle = element(app, "admin.person.role.\(salesRole)")
        XCTAssertEqual(toggle.value as? String, "0")
        toggle.switches.firstMatch.exists ? toggle.switches.firstMatch.tap() : toggle.tap()
        let end = Date().addingTimeInterval(10)
        while (toggle.value as? String) != "1" && Date() < end { usleep(200_000) }
        XCTAssertEqual(toggle.value as? String, "1", "the role is held after the tap")
    }

    func testADestructiveActionAsksOnceNamingItsTarget() {
        let app = launch()
        openSection(app, "users")
        tapRevealed(app, "admin.person.\(ada)")
        wait(element(app, "admin.personPage"))
        tapRevealed(app, "admin.person.deactivate")
        wait(app.alerts["Deactivate Ada Lovelace?"])
        element(app, "admin.confirm").tap()
        // The server asks who takes over Ada's companies; nobody, then done.
        wait(element(app, "admin.accounts.nobody"))
        element(app, "admin.accounts.nobody").tap()
        let toast = element(app, "toast")
        wait(toast)
        XCTAssertTrue(toast.staticTexts["User deactivated"].exists)
        reveal(app, "admin.person.reactivate")
        wait(element(app, "admin.person.reactivate"))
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

    private func back(_ app: XCUIApplication) {
        let button = app.navigationBars.buttons.element(boundBy: 0)
        if button.exists { button.tap() }
    }

    func testAdminScreenshots() {
        continueAfterFailure = true
        for (name, args) in variants {
            var app = launch(args)
            openYou(app)
            reveal(app, "you.admin")
            shoot(app, "p5admin-you-\(name)")
            element(app, "you.admin").tap()
            wait(element(app, "admin.index"))
            shoot(app, "p5admin-index-\(name)")
            tapRevealed(app, "admin.section.users")
            wait(element(app, "admin.person.\(ada)"))
            shoot(app, "p5admin-people-\(name)")
            tapRevealed(app, "admin.person.\(ada)")
            wait(element(app, "admin.person.rename"))
            sleep(1)
            shoot(app, "p5admin-person-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "users")
            wait(element(app, "admin.invite.open"))
            element(app, "admin.invite.open").tap()
            wait(element(app, "admin.invite.email"))
            shoot(app, "p5admin-invite-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "roles")
            wait(element(app, "admin.role.\(memberRole)"))
            shoot(app, "p5admin-roles-\(name)")
            tapRevealed(app, "admin.role.\(memberRole)")
            wait(element(app, "admin.rolePage"))
            sleep(1)
            shoot(app, "p5admin-role-\(name)")
            reveal(app, "admin.role.delete")
            element(app, "admin.role.delete").tap()
            wait(element(app, "admin.confirm"))
            shoot(app, "p5admin-role-delete-confirm-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "org")
            wait(element(app, "admin.org.field.name"))
            sleep(1)
            shoot(app, "p5admin-org-\(name)")
            reveal(app, "admin.import.new")
            shoot(app, "p5admin-org-imports-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "usage")
            wait(element(app, "admin.usage.credits"))
            sleep(1)
            shoot(app, "p5admin-usage-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "system")
            // At AX5 the release notes row sits below the fold: the screen, then its rows.
            wait(element(app, "admin.system"))
            reveal(app, "admin.system.releaseNotes")
            app.swipeDownColumns()
            shoot(app, "p5admin-system-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "documents")
            wait(element(app, "admin.template.\(template)"))
            shoot(app, "p5admin-templates-\(name)")
            element(app, "admin.template.\(template)").tap()
            wait(element(app, "admin.template.preview"))
            sleep(1)
            shoot(app, "p5admin-template-\(name)")
            app.terminate()
        }
    }
}
