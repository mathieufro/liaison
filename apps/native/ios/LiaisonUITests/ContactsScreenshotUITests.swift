// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit
import XCTest

/// P4 T4.5 surfaces on the stand-in core: the contacts list, a contact, the companies list,
/// a company and Read and sign, light and dark, default size and
/// AX5. Attached to the result; with `LIAISON_SCREENSHOT_DIR` set also written as PNGs.
final class ContactsScreenshotUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = true
    }

    private let variants: [(String, [String])] = [
        ("light", []),
        ("dark", ["-LiaisonStubDark"]),
        ("light-ax5", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
        ("dark-ax5", ["-LiaisonStubDark", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]),
    ]

    private func launch(_ extra: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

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

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func openContacts(_ app: XCUIApplication) {
        let work = app.tabBars.buttons["tab-work"].exists ? app.tabBars.buttons["tab-work"] : element(app, "tab-work")
        XCTAssertTrue(work.waitForExistence(timeout: 15))
        work.tap()
        let entry = element(app, "work-contacts")
        XCTAssertTrue(entry.waitForExistence(timeout: 10))
        entry.tap()
        XCTAssertTrue(element(app, "contact-c-1").waitForExistence(timeout: 10))
    }

    func testContactsSurfaces() {
        for (name, args) in variants {
            let app = launch(args)
            openContacts(app)
            shoot(app, "contacts-list-\(name)")
            element(app, "contact-c-1").tap()
            XCTAssertTrue(element(app, "contact-header").waitForExistence(timeout: 10))
            shoot(app, "contact-detail-\(name)")
            app.navigationBars.buttons.element(boundBy: 0).tap()
            let companies = element(app, "contacts-companies")
            XCTAssertTrue(companies.waitForExistence(timeout: 10))
            companies.tap()
            XCTAssertTrue(element(app, "company-co-1").waitForExistence(timeout: 10))
            shoot(app, "companies-list-\(name)")
            element(app, "company-co-1").tap()
            XCTAssertTrue(element(app, "company-sections").waitForExistence(timeout: 10))
            shoot(app, "company-detail-\(name)")
            app.terminate()
        }
    }

    func testReadAndSign() {
        for (name, args) in variants {
            let app = launch(args + ["-LiaisonStubOpen", "liaison://attention/kernel/client_action/ca-1"])
            XCTAssertTrue(element(app, "sign-header").waitForExistence(timeout: 15))
            shoot(app, "sign-read-\(name)")
            app.terminate()
        }
    }

    func testSignFlowReachesTheDecision() {
        let app = launch(["-LiaisonStubOpen", "liaison://attention/kernel/client_action/ca-1"])
        XCTAssertTrue(element(app, "sign-header").waitForExistence(timeout: 15))
        let end = element(app, "sign-document-end")
        for _ in 0..<12 where !end.isHittable { app.swipeUp() }
        let next = element(app, "sign-continue")
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        next.tap()
        let code = element(app, "sign-code")
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        code.tap()
        code.typeText("123456")
        element(app, "sign-name").tap()
        element(app, "sign-name").typeText("Elodie Vasseur")
        element(app, "sign-verify").tap()
        XCTAssertTrue(element(app, "sign-submit").waitForExistence(timeout: 5))
        shoot(app, "sign-decide-light")
    }
}
