// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

/// The calendar over the real UI on the stand-in core (`-LiaisonStub -LiaisonStubSignedIn`):
/// Work -> Calendar (the agenda on iPhone, the month grid on iPad), an event pushed and back to
/// the same day, New event saved, a link to an event cold and warm, Home's Today opening an event
/// over the calendar (its delete's Undo shows there), offline writes refused.
/// Runs on iPhone and iPad simulators with the `LiaisonUITests` scheme.
final class CalendarUITests: XCTestCase {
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

    private func openCalendar(_ app: XCUIApplication) {
        let work = app.tabItem(.work)
        XCTAssertTrue(work.waitForExistence(timeout: 10))
        work.tap()
        XCTAssertTrue(element(app, "work-calendar").waitForExistence(timeout: 5))
        element(app, "work-calendar").tap()
        XCTAssertTrue(element(app, "calendar-home").waitForExistence(timeout: 5))
    }

    /// Previous / settings / next stay reachable without a floating bottom bar (d35 #11): on iPad
    /// previous and next are top-bar buttons; settings (and on iPhone previous / next month) are
    /// in the top bar's menu.
    func testPreviousSettingsAndNextAreReachableFromTheTopBar() {
        let app = launch()
        openCalendar(app)
        if isPad {
            for id in ["calendar-previous", "calendar-next"] {
                XCTAssertTrue(element(app, id).waitForExistence(timeout: 5), id)
                XCTAssertTrue(element(app, id).isHittable, "\(id) is reachable")
            }
        }
        let menu = element(app, "calendar-actions")
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        XCTAssertTrue(menu.isHittable, "the calendar's menu is reachable")
        menu.tap()
        for id in isPad ? ["calendar-settings"] : ["calendar-previous", "calendar-settings", "calendar-next"] {
            XCTAssertTrue(element(app, id).waitForExistence(timeout: 5), id)
            XCTAssertTrue(element(app, id).isHittable, "\(id) is reachable")
        }
    }

    /// Swiping the week strip moves it a week (Apple Calendar), the way a phone reaches the
    /// weeks around without a previous / next bar.
    func testSwipingTheStripMovesAWeek() throws {
        try XCTSkipIf(isPad, "the strip is the phone's calendar")
        let app = launch()
        openCalendar(app)
        let strip = element(app, "calendar-strip")
        XCTAssertTrue(strip.waitForExistence(timeout: 5))
        let days = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'calendar-strip-'"))
        XCTAssertTrue(days.firstMatch.waitForExistence(timeout: 5))
        let first = element(app, days.element(boundBy: 0).identifier)
        // Drag along the row of days, where a finger swipes: the strip's own frame runs up
        // under the navigation bar (its bar material), so its centre is not on the days.
        let mid = days.element(boundBy: 3)
        let right = mid.coordinate(withNormalizedOffset: CGVector(dx: 2.5, dy: 0.5))
        let left = mid.coordinate(withNormalizedOffset: CGVector(dx: -1.5, dy: 0.5))
        right.press(forDuration: 0.05, thenDragTo: left)
        XCTAssertTrue(first.waitForNonExistence(timeout: 5), "a swipe to the left shows the next week")
        left.press(forDuration: 0.05, thenDragTo: right)
        XCTAssertTrue(first.waitForExistence(timeout: 5), "a swipe to the right comes back")
    }

    /// The agenda lands on a day with its header right under the week strip: no row of the
    /// day before shows cut off at the top (iPhone agenda).
    func testTheAgendaLandsOnTheDayHeaderWithNoCutRowUnderTheStrip() throws {
        try XCTSkipIf(isPad, "the agenda is the phone's calendar")
        let app = launch()
        openCalendar(app)
        let strip = element(app, "calendar-strip")
        XCTAssertTrue(strip.waitForExistence(timeout: 5))
        let days = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'calendar-strip-'"))
        days.element(boundBy: days.count - 1).tap()
        days.element(boundBy: 0).tap()
        let edge = strip.frame.maxY
        let rows = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'calendar-occurrence-'"))
        let cut = rows.allElementsBoundByIndex.filter { $0.exists && $0.frame.minY < edge - 1 && $0.frame.maxY > edge + 1 }
        // A closure, not a key path: `identifier` is main-actor isolated (Swift 6).
        let cutIds = cut.map { $0.identifier }
        XCTAssertTrue(cut.isEmpty, "rows cut by the strip's edge: \(cutIds)")
        // With `LIAISON_SCREENSHOT_DIR` (xcodebuild: `TEST_RUNNER_LIAISON_SCREENSHOT_DIR`): the agenda as landed.
        if let dir = ProcessInfo.processInfo.environment["LIAISON_SCREENSHOT_DIR"], !dir.isEmpty {
            let url = URL(fileURLWithPath: dir)
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            try? XCUIScreen.main.screenshot().pngRepresentation.write(to: url.appendingPathComponent("iphone-calendar-agenda.png"))
        }
    }

    func testAgendaOrMonthThenAnEventAndBack() {
        let app = launch()
        openCalendar(app)
        if isPad {
            let review = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'calendar-month-occurrence-ev-review'")).firstMatch
            XCTAssertTrue(review.waitForExistence(timeout: 5), "the month grid lists the event")
            review.tap()
        } else {
            let review = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'calendar-occurrence-ev-review'")).firstMatch
            XCTAssertTrue(review.waitForExistence(timeout: 5))
            review.tap()
        }
        XCTAssertTrue(element(app, "event-screen").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "event-title").exists)
        XCTAssertTrue(element(app, "event-edit").exists, "the organizer may edit")
        app.backToList()
        XCTAssertTrue(element(app, "calendar-home").waitForExistence(timeout: 5))
    }

    func testNewEventIsSavedFromAPushedScreen() {
        let app = launch()
        openCalendar(app)
        element(app, "calendar-new").tap()
        XCTAssertTrue(element(app, "event-editor").waitForExistence(timeout: 5))
        element(app, "editor-save").tap()
        XCTAssertTrue(element(app, "editor-title-error").waitForExistence(timeout: 3), "Title is required")
        let title = app.textFields["editor-title"].exists ? app.textFields["editor-title"] : app.textViews["editor-title"]
        title.tap()
        title.typeText("Supplier call")
        element(app, "editor-save").tap()
        XCTAssertTrue(element(app, "calendar-home").waitForExistence(timeout: 5))
    }

    /// A 12-hour time stays on one line in the agenda: "10:00 AM" once wrapped to "10:00 A / M"
    /// in a fixed column, so its row stood taller than a "5:00 PM" one with an equally short title.
    func testTwelveHourTimesKeepOneLineInTheAgenda() throws {
        try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "the phone's agenda list")
        let app = launch()
        openCalendar(app)
        func row(_ event: String) -> XCUIElement {
            app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "calendar-occurrence-\(event)-")).firstMatch
        }
        let late = row("ev-untitled")   // 10:00 AM - 10:30 AM, "Untitled event"
        let short = row("ev-declined")  // 5:00 PM - 6:00 PM, "Quarterly numbers"
        XCTAssertTrue(short.waitForExistence(timeout: 5))
        for _ in 0..<8 where !(late.exists && late.isHittable) { app.swipeUp() }
        XCTAssertTrue(late.exists, "the 10:00 AM event is in the agenda")
        for _ in 0..<8 where !(short.exists && short.isHittable) { app.swipeDown() }
        let shortHeight = short.frame.height
        for _ in 0..<8 where !(late.exists && late.isHittable) { app.swipeUp() }
        XCTAssertEqual(late.frame.height, shortHeight, accuracy: 1, "10:00 AM sits on one line, as 5:00 PM does")
    }

    func testALinkOpensTheEventWithTheCalendarUnderneathColdAndWarm() {
        // The stand-in server's host is not one the core accepts for https links; an attention link routes the same way.
        let app = launch(["-LiaisonStubOpen", "liaison://attention/calendar/event/ev-invite"])
        XCTAssertTrue(element(app, "event-screen").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "event-rsvp").exists, "a guest answers Going?")
        XCTAssertFalse(element(app, "event-edit").exists, "a guest does not edit")
        app.backToList()
        XCTAssertTrue(element(app, "calendar-home").waitForExistence(timeout: 5), "back lands on the calendar")
        // Warm: the app is running; an attention link (a notification's) arrives.
        app.open(URL(string: "liaison://attention/calendar/event/ev-review")!)
        XCTAssertTrue(element(app, "event-screen").waitForExistence(timeout: 10))
    }

    func testHomesTodayOpensTheEventWithTheCalendarUnderneathAndItsDeleteOffersUndoThere() {
        // CAL4-6: an event opened from Home's Today has the calendar underneath, so the Undo of
        // its delete shows there at once (never left pending for a later calendar).
        let app = launch(["-LiaisonStubCalendarToday"])
        let today = element(app, "home-today-ev-today")
        XCTAssertTrue(today.waitForExistence(timeout: 10), "Home's Today lists today's all-day event")
        today.tap()
        XCTAssertTrue(element(app, "event-screen").waitForExistence(timeout: 5))
        let delete = element(app, "event-delete")
        for _ in 0..<4 where !delete.isHittable { app.swipeUp() }
        delete.tap()
        let confirm = element(app, "event-delete-confirm")
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()
        XCTAssertTrue(element(app, "calendar-home").waitForExistence(timeout: 5), "the event closes onto the calendar")
        XCTAssertTrue(element(app, "calendar-undo-bar").waitForExistence(timeout: 3), "Event deleted, with Undo")
        XCTAssertTrue(element(app, "calendar-undo-bar").waitForNonExistence(timeout: 12), "gone after its 8 s")
    }

    func testOfflineShowsTheCachedCalendarAndRefusesWrites() {
        let app = launch(["-LiaisonStubOffline"])
        openCalendar(app)
        XCTAssertTrue(element(app, "offline-banner").waitForExistence(timeout: 5))
        // The cached calendar still shows its events.
        let prefix = isPad ? "calendar-month-occurrence-" : "calendar-occurrence-"
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix)).firstMatch.waitForExistence(timeout: 5))
        element(app, "calendar-new").tap()
        let title = app.textFields["editor-title"].exists ? app.textFields["editor-title"] : app.textViews["editor-title"]
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        title.tap()
        title.typeText("Plan")
        element(app, "editor-save").tap()
        XCTAssertTrue(element(app, "editor-save-error").waitForExistence(timeout: 5), "refused with a message, not queued")
    }
}
