// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// App settings on the stand-in core: You > App settings > an app > a section; a field saved
/// with its state, a gated save waiting for approval, a tree row menu staging an edit behind
/// the Save bar, an API key revealed once, and a staged edit guarding Back. iPhone and iPad.
final class AppSettingsUITests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-LiaisonStub", "-LiaisonStubSignedIn", "-LiaisonStubTab", "you",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func scrollTo(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        let e = element(app, id)
        for _ in 0..<6 where !e.isHittable { app.swipeUp() }
        return e
    }

    private func openSection(_ app: XCUIApplication, _ appId: String, _ section: String) {
        let row = scrollTo(app, "settings-apps")
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        element(app, "app-settings-app-\(appId)").tap()
        let s = element(app, "app-settings-section-\(section)")
        XCTAssertTrue(s.waitForExistence(timeout: 10), section)
        s.tap()
        XCTAssertTrue(element(app, "app-settings-section-screen-\(section)").waitForExistence(timeout: 5))
    }

    func testSignatureSavesAndSaysSaved() {
        let app = launch()
        openSection(app, "tickets", "signature")
        let field = element(app, "app-settings-field-signature-signature.text-control")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(" and friends")
        element(app, "app-settings-keyboard-done").tap()
        XCTAssertTrue(element(app, "app-settings-field-signature-signature.text-state").waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Saved"].waitForExistence(timeout: 5))
    }

    func testAGatedSaveWaitsForApproval() {
        let app = launch(["-LiaisonStubSettingsGated"])
        openSection(app, "tickets", "signature")
        let field = element(app, "app-settings-field-signature-signature.text-control")
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("!")
        element(app, "app-settings-keyboard-done").tap()
        XCTAssertTrue(app.staticTexts["Waiting for approval"].waitForExistence(timeout: 5))
    }

    func testCategoryRenameIsStagedBehindTheSaveBar() {
        let app = launch()
        openSection(app, "tickets", "categories")
        let id = "app-settings-categories-0"
        let menu = element(app, "\(id)-menu-c4")
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        menu.tap()
        app.buttons["Move up"].tap()
        let bar = scrollTo(app, "\(id)-dirty")
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        // Leaving with a staged edit of a unit section is guarded; a tree's Save bar saves it.
        element(app, "\(id)-save").tap()
        XCTAssertTrue(app.staticTexts["Saved"].waitForExistence(timeout: 5) || !element(app, "\(id)-dirty").exists)
    }

    func testANewApiKeyIsShownOnce() {
        let app = launch()
        openSection(app, "tickets", "api-keys")
        let id = "app-settings-api-keys-0"
        let add = scrollTo(app, "\(id)-add")
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        let label = element(app, "\(id)-form-label-control")
        XCTAssertTrue(label.waitForExistence(timeout: 5))
        label.tap()
        label.typeText("Shop")
        element(app, "\(id)-form-done").tap()
        let save = scrollTo(app, "\(id)-save")
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        save.tap()
        XCTAssertTrue(element(app, "\(id)-reveal-secret").waitForExistence(timeout: 5))
        element(app, "\(id)-reveal-copy").tap()
        element(app, "\(id)-reveal-done").tap()
        XCTAssertFalse(element(app, "\(id)-reveal-secret").waitForExistence(timeout: 2), "not shown again")
    }

    func testAUnitSectionGuardsBack() {
        let app = launch()
        openSection(app, "projects", "time")
        let hours = element(app, "app-settings-field-time-hoursPerDay-control")
        XCTAssertTrue(hours.waitForExistence(timeout: 5))
        hours.tap()
        hours.typeText("\u{8}6")
        element(app, "app-settings-keyboard-done").tap()
        let back = element(app, "app-settings-back")
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        back.tap()
        XCTAssertTrue(element(app, "app-settings-discard-confirm").waitForExistence(timeout: 5))
        element(app, "app-settings-discard-confirm").tap()
        XCTAssertTrue(element(app, "app-settings-section-time").waitForExistence(timeout: 5))
    }

    func testIdSegmentsAndInboxesDraw() {
        let app = launch()
        openSection(app, "tickets", "id-segments")
        XCTAssertTrue(element(app, "tickets-id-segment-preview").waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        element(app, "app-settings-section-inboxes").tap()
        XCTAssertTrue(element(app, "tickets-inbox-routing-row-i1").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "tickets-inbox-routing-reconnect-i2").exists, "a broken inbox offers Re-authorize")
        let configure = element(app, "tickets-inbox-routing-configure-i1")
        configure.tap()
        XCTAssertTrue(element(app, "inbox-configure-save").waitForExistence(timeout: 5))
    }

    /// A section's links to other screens open them (P8-F48: on a section pushed as a view, a
    /// path value was dropped, so Manage accounts and Calendars to sync did nothing).
    func testASectionsLinksOpenTheirScreens() {
        let app = launch()
        openSection(app, "calendar", "accounts")
        let choices = element(app, "settings-calendar-choices")
        XCTAssertTrue(choices.waitForExistence(timeout: 5))
        choices.tap()
        let calendars = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'calendar-settings-'")).firstMatch
        XCTAssertTrue(calendars.waitForExistence(timeout: 10), "Calendars to sync opens the calendars screen")
        app.navigationBars.buttons.firstMatch.tap()
        let accounts = element(app, "app-settings-accounts-0-accounts")
        XCTAssertTrue(accounts.waitForExistence(timeout: 5))
        accounts.tap()
        XCTAssertTrue(element(app, "conn.connectorPage").waitForExistence(timeout: 10), "Manage accounts opens the connector page")
    }

    /// iPad: after App settings, a row of Connections and AI shows its page in the detail
    /// (P8-F49: the App settings page stayed on top of it).
    func testAnotherMenuRowReplacesAppSettingsOnTheIPad() throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("list and detail side by side: iPad") }
        let app = launch()
        let apps = scrollTo(app, "settings-apps")
        XCTAssertTrue(apps.waitForExistence(timeout: 10))
        apps.tap()
        XCTAssertTrue(element(app, "app-settings-app-tickets").waitForExistence(timeout: 5))
        element(app, "you.connections").tap()
        let connectors = element(app, "conn.section.connectors")
        XCTAssertTrue(connectors.waitForExistence(timeout: 5))
        connectors.tap()
        XCTAssertTrue(element(app, "conn.connectors").waitForExistence(timeout: 10), "Connectors shows in the detail")
        XCTAssertFalse(element(app, "app-settings-app-tickets").exists, "App settings is gone from the detail")
    }

    /// iPad: with an app's settings section open, a view chosen in You > Apps shows in the detail
    /// (P8-F57: the App settings page and section, pushed as views, stayed over it).
    func testAnAppsViewReplacesAnOpenSettingsSectionOnTheIPad() throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("list and detail side by side: iPad") }
        let app = launch()
        openSection(app, "tickets", "signature")
        let apps = scrollTo(app, "you.row.apps")
        XCTAssertTrue(apps.waitForExistence(timeout: 5))
        apps.tap()
        let view = element(app, "addons-index-view-/parity-fixture/calls")
        XCTAssertTrue(view.waitForExistence(timeout: 10))
        view.tap()
        XCTAssertTrue(app.navigationBars["Host calls"].waitForExistence(timeout: 10), "the add-on view shows in the detail")
        XCTAssertFalse(element(app, "app-settings-section-screen-signature").exists, "the section is gone from the detail")
    }
}
