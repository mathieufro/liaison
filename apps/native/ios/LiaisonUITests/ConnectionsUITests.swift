// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// P5 T5.7 Connections and AI on the stand-in server (`-LiaisonStub -LiaisonStubSignedIn`): the
/// sections from You, the connected tools list, adding an MCP server, an AI provider key that is
/// never shown back, and removing a computer after one confirm naming it.
/// `testConnectionsScreenshots` captures light and dark at the default size and AX5 (with
/// `LIAISON_SCREENSHOT_DIR`: PNGs `<device>-<name>.png`).
final class ConnectionsUITests: XCTestCase {
    private let mac = "n0000000-0000-4000-8000-000000000001"
    private let client = "mc000000-0000-4000-8000-000000000001"
    private let linear = "ms000000-0000-4000-8000-000000000001"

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
        if !found { print("CONN-TREE\n" + XCUIApplication().debugDescription) }
        XCTAssertTrue(found, "\(e) never appeared", file: file, line: line)
    }

    private func reveal(_ app: XCUIApplication, _ id: String) {
        let e = element(app, id)
        _ = e.waitForExistence(timeout: 3)
        var tries = 0
        while !(e.exists && e.isHittable) && tries < 12 {
            app.swipeUp()
            tries += 1
        }
        while !(e.exists && e.isHittable) && tries < 24 {
            app.swipeDown()
            tries += 1
        }
    }

    private func tapRevealed(_ app: XCUIApplication, _ id: String) {
        reveal(app, id)
        let e = element(app, id)
        if e.exists { e.tap() } else { XCTFail("\(id) never appeared") }
    }

    private func openYou(_ app: XCUIApplication) {
        let you = app.tabBars.buttons["You"].exists ? app.tabBars.buttons["You"].firstMatch : app.buttons["You"].firstMatch
        wait(you)
        you.tap()
        wait(element(app, "you-screen"))
    }

    private func openSection(_ app: XCUIApplication, _ id: String) {
        openYou(app)
        tapRevealed(app, "you.connections")
        wait(element(app, "conn.index"))
        tapRevealed(app, "conn.section.\(id)")
    }

    // MARK: Flows

    func testConnectedToolsListShowsClientsAndYourServers() {
        let app = launch()
        openSection(app, "connected-tools")
        wait(element(app, "conn.connectedTools"))
        wait(element(app, "conn.client.\(client)"))
        reveal(app, "conn.server.\(linear)")
        wait(element(app, "conn.server.\(linear)"))
        XCTAssertTrue(element(app, "conn.copy.cli").exists || { reveal(app, "conn.copy.cli"); return element(app, "conn.copy.cli").exists }())
    }

    func testAddAnMcpServerWithATokenThatIsNeverShown() {
        let app = launch()
        openSection(app, "connected-tools")
        tapRevealed(app, "conn.server.add")
        wait(element(app, "conn.add.url"))
        element(app, "conn.add.url").tap()
        element(app, "conn.add.url").typeText("https://mcp.notion.example.com/mcp")
        element(app, "conn.add.check").tap()
        let token = app.secureTextFields["conn.add.token"]
        wait(token)
        token.tap()
        token.typeText("tok-SECRET-2")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "tok-SECRET-2")).firstMatch.exists, "the token is never on screen")
        XCTAssertNotEqual(token.value as? String, "tok-SECRET-2", "a secure field shows dots")
        tapRevealed(app, "conn.add.connect")
        wait(element(app, "conn.add.policy.gate_writes"))
        tapRevealed(app, "conn.add.done")
        wait(element(app, "conn.serverPage"))
    }

    func testAnAiProviderKeyIsWriteOnly() {
        let app = launch()
        openSection(app, "ai-models")
        wait(element(app, "ai.models"))
        tapRevealed(app, "ai.provider.openai.addKey")
        let field = app.secureTextFields["ai.provider.openai.key"]
        wait(field)
        field.tap()
        field.typeText("sk-SECRET-1")
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "sk-SECRET-1")).firstMatch.exists, "the key is never on screen")
        tapRevealed(app, "ai.provider.openai.save")
        let toast = element(app, "toast")
        wait(toast)
        // Saved: the provider shows only its masked hint; the key field is gone.
        XCTAssertFalse(app.secureTextFields["ai.provider.openai.key"].exists)
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "sk-SECRET-1")).firstMatch.exists)
    }

    func testRemoveAComputerAsksOnceNamingIt() {
        let app = launch()
        openSection(app, "computers")
        tapRevealed(app, "conn.computer.\(mac)")
        wait(element(app, "conn.computerPage"))
        tapRevealed(app, "conn.remove")
        wait(app.alerts.firstMatch)
        XCTAssertTrue(app.alerts.firstMatch.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Studio Mac")).firstMatch.exists, "the confirm names the computer")
        element(app, "conn.confirm").tap()
        let toast = element(app, "toast")
        wait(toast)
        wait(element(app, "conn.computers"))
        XCTAssertFalse(element(app, "conn.computer.\(mac)").exists)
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

    func testConnectionsScreenshots() {
        continueAfterFailure = true
        for (name, args) in variants {
            var app = launch(args)
            openYou(app)
            tapRevealed(app, "you.connections")
            wait(element(app, "conn.index"))
            shoot(app, "p5conn-index-\(name)")
            tapRevealed(app, "conn.section.computers")
            wait(element(app, "conn.computer.\(mac)"))
            shoot(app, "p5conn-computers-\(name)")
            tapRevealed(app, "conn.computer.\(mac)")
            wait(element(app, "conn.computerPage"))
            sleep(1)
            shoot(app, "p5conn-computer-\(name)")
            tapRevealed(app, "conn.remove")
            wait(element(app, "conn.confirm"))
            shoot(app, "p5conn-computer-remove-confirm-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "connected-tools")
            wait(element(app, "conn.connectedTools"))
            reveal(app, "conn.client.\(client)")
            sleep(1)
            shoot(app, "p5conn-connected-tools-\(name)")
            tapRevealed(app, "conn.server.\(linear)")
            wait(element(app, "conn.serverPage"))
            sleep(1)
            shoot(app, "p5conn-server-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "connected-tools")
            tapRevealed(app, "conn.server.add")
            wait(element(app, "conn.add.url"))
            shoot(app, "p5conn-add-address-\(name)")
            element(app, "conn.add.url").tap()
            element(app, "conn.add.url").typeText("https://mcp.notion.example.com/mcp")
            element(app, "conn.add.check").tap()
            wait(app.secureTextFields["conn.add.token"])
            shoot(app, "p5conn-add-token-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "connectors")
            wait(element(app, "conn.connector.gitlab"))
            sleep(1)
            shoot(app, "p5conn-connectors-\(name)")
            element(app, "conn.connector.gitlab").tap()
            wait(element(app, "conn.connectorPage"))
            sleep(1)
            shoot(app, "p5conn-connector-\(name)")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            // Google Drive has no account yet: its Connect opens the form.
            tapRevealed(app, "conn.connector.google-drive")
            tapRevealed(app, "conn.connection.google.connect")
            wait(element(app, "conn.form"))
            sleep(1)
            shoot(app, "p5conn-connect-form-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "ai-models")
            wait(element(app, "ai.models"))
            sleep(1)
            shoot(app, "p5conn-ai-models-\(name)")
            tapRevealed(app, "ai.provider.openai.addKey")
            wait(app.secureTextFields["ai.provider.openai.key"])
            shoot(app, "p5conn-ai-key-\(name)")
            reveal(app, "ai.history.budget")
            shoot(app, "p5conn-ai-history-\(name)")
            app.terminate()

            app = launch(args)
            openSection(app, "agent-behavior")
            wait(element(app, "ai.behavior"))
            reveal(app, "ai.behavior.protection")
            sleep(1)
            shoot(app, "p5conn-agent-behavior-\(name)")
            app.terminate()
        }
    }
}
