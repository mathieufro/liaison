// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// The calendar's models on the stand-in client, with the zone and clock pinned (Europe/Paris,
/// 2026-10-20 10:00 local), so every expectation holds on any machine, CI included (UTC).
@MainActor
final class CalendarModelTests: XCTestCase {
    static var paris: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/Paris")!
        c.locale = Locale(identifier: "en_GB")
        c.firstWeekday = 2
        return c
    }
    /// Tuesday 20 October 2026, 10:00 in Paris (08:00Z).
    static let now = Date(timeIntervalSince1970: 1_792_483_200)

    private func client() -> StubCalendarClient { StubCalendarClient(calendar: Self.paris, anchor: Self.now) }

    private func model(_ client: StubCalendarClient, mode: CalendarMode = .agenda) -> CalendarModel {
        CalendarModel(client: client, mode: mode, isOffline: false, calendar: Self.paris, now: { Self.now })
    }

    // ---- agenda --------------------------------------------------------------------

    func testAgendaListsOnlyDaysWithSomethingInStartOrderAllDayFirst() async {
        let m = model(client())
        await m.load()
        let days = m.agendaDays
        XCTAssertFalse(days.isEmpty)
        for day in days { XCTAssertFalse(day.occurrences.isEmpty, "an empty day is never an agenda row: \(day.day)") }
        XCTAssertEqual(days.map(\.day), days.map(\.day).sorted())
        let today = days.first { $0.day == CalendarDay(year: 2026, month: 10, day: 20) }
        XCTAssertEqual(today?.occurrences.map(\.title), ["Product stand-up", "Design review: amplifier panel", "Quarterly numbers"])
        let offsite = days.first { $0.day == CalendarDay(year: 2026, month: 10, day: 22) }
        XCTAssertEqual(offsite?.occurrences.first?.title, "Team offsite")
        XCTAssertTrue(offsite?.occurrences.first?.allDay ?? false, "all day first")
    }

    func testAllDayEventStaysOnItsLocalDaysWhateverTheZone() async {
        for zone in ["Pacific/Auckland", "America/Los_Angeles", "UTC"] {
            var cal = Self.paris
            cal.timeZone = TimeZone(identifier: zone)!
            let stub = StubCalendarClient(calendar: cal, anchor: Self.now)
            let m = CalendarModel(client: stub, isOffline: false, calendar: cal, now: { Self.now })
            await m.load()
            let offsite = m.visibleOccurrences.first { $0.eventId == "ev-offsite" }
            XCTAssertNotNil(offsite, zone)
            XCTAssertEqual(offsite?.days(in: cal).map(\.key), ["2026-10-22", "2026-10-23"], zone)
        }
    }

    func testEmptyMonthReadsNothingScheduledButAFailedLoadNeverDoes() async {
        let stub = client()
        stub.empty = true
        let m = model(stub)
        await m.load()
        XCTAssertTrue(m.agendaDays.isEmpty)
        XCTAssertFalse(m.showsLoadFailure)

        let failing = client()
        failing.offline = true
        let f = model(failing)
        f.isOffline = false
        await f.load()
        XCTAssertEqual(f.failure, .offline)
        // The cached window still shows; offline is the banner's job, not "Nothing scheduled".
        XCTAssertFalse(f.agendaDays.isEmpty)
    }

    func testUncheckedCalendarIsHidden() async {
        let stub = client()
        stub.calendarsList[0].selected = false
        let m = model(stub)
        await m.load()
        XCTAssertFalse(m.visibleOccurrences.contains { $0.calendarId == "cal-work" })
        XCTAssertTrue(m.visibleOccurrences.contains { $0.calendarId == "cal-team" })
    }

    func testHomeStates() async {
        let none = client()
        none.noAccount = true
        let m = model(none)
        await m.load()
        XCTAssertEqual(m.homeState, .connect)

        let unticked = client()
        for i in unticked.calendarsList.indices { unticked.calendarsList[i].selected = false }
        let u = model(unticked)
        await u.load()
        XCTAssertEqual(u.homeState, .noneSelected)

        let importing = client()
        for i in importing.calendarsList.indices { importing.calendarsList[i].selected = false }
        importing.accountsList[0].status = "syncing"
        let i = model(importing)
        await i.load()
        XCTAssertEqual(i.homeState, .importing)

        let failed = client()
        for k in failed.calendarsList.indices { failed.calendarsList[k].selected = false }
        failed.accountsList[0].status = "error"
        let f = model(failed)
        await f.load()
        if case .accountFailed(let a) = f.homeState { XCTAssertEqual(a.id, "acc-1") } else { XCTFail("\(f.homeState)") }

        let ready = model(client())
        await ready.load()
        XCTAssertEqual(ready.homeState, .ready)
    }

    func testNavigationMovesByMonthWeekAndDay() async {
        let m = model(client())
        m.go(1)
        XCTAssertEqual(m.focus, CalendarDay(year: 2026, month: 11, day: 1))
        m.go(-2)
        XCTAssertEqual(m.focus, CalendarDay(year: 2026, month: 9, day: 1))
        m.goToday()
        XCTAssertEqual(m.focus, CalendarDay(year: 2026, month: 10, day: 20))
        m.mode = .week
        XCTAssertEqual(m.gridDays.first, CalendarDay(year: 2026, month: 10, day: 19), "weeks start on the locale's first weekday")
        XCTAssertEqual(m.gridDays.count, 7)
        m.mode = .month
        XCTAssertTrue(m.monthWeeks.allSatisfy { $0.count == 7 })
        XCTAssertTrue(m.monthWeeks.flatMap { $0 }.contains(CalendarDay(year: 2026, month: 10, day: 31)))
    }

    func testRealtimeChangeElsewhereShowsWithoutARefresh() async {
        let stub = client()
        let m = model(stub)
        m.startChanges()
        await m.load()
        var moved = stub.events["ev-review"]!
        moved.title = "Design review (moved)"
        stub.externalChange(moved)
        let landed = await eventually(3) { m.visibleOccurrences.contains { $0.title == "Design review (moved)" } }
        XCTAssertTrue(landed)
        m.stopChanges()
    }

    // ---- time grid (DST) -----------------------------------------------------------

    func testGridPlacesTimesByTheWallClockOnDstDays() {
        let cal = Self.paris
        // 25 October 2026: clocks go back at 03:00 (a 25-hour day).
        let back = CalendarDay(year: 2026, month: 10, day: 25)
        let tenLocal = cal.date(from: DateComponents(year: 2026, month: 10, day: 25, hour: 10))!
        XCTAssertEqual(TimeGridView.y(tenLocal, day: back, calendar: cal), TimeGridView.hourHeight * 10, accuracy: 0.5)
        XCTAssertEqual(TimeGridView.date(at: TimeGridView.hourHeight * 10, day: back, calendar: cal), tenLocal)
        // 29 March 2026: clocks go forward at 02:00 (a 23-hour day).
        let fwd = CalendarDay(year: 2026, month: 3, day: 29)
        let nineLocal = cal.date(from: DateComponents(year: 2026, month: 3, day: 29, hour: 9))!
        XCTAssertEqual(TimeGridView.y(nineLocal, day: fwd, calendar: cal), TimeGridView.hourHeight * 9, accuracy: 0.5)
        XCTAssertEqual(fwd.start(in: cal), cal.date(from: DateComponents(year: 2026, month: 3, day: 29))!)
    }

    func testCoreExpansionKeepsTheLocalHourAcrossDst() {
        // A weekly 09:30 Paris series across the 25 October change: 09:30 local both sides.
        let start = LiaisonCore.CalendarPoint(date: nil, dateTime: "2026-10-19T07:30:00.000Z", timeZone: "Europe/Paris")
        let end = LiaisonCore.CalendarPoint(date: nil, dateTime: "2026-10-19T08:00:00.000Z", timeZone: "Europe/Paris")
        let series = LiaisonCore.CalendarEvent(
            eventId: "s1", googleEventId: "g1", calendarId: "c", title: "Weekly", description: nil, location: nil, start: start, end: end,
            allDay: false, recurrence: ["RRULE:FREQ=WEEKLY"], recurringEventId: nil, originalStartTime: nil, status: "confirmed",
            hangoutLink: nil, attendees: [], attendeesEditable: true, pushError: nil, pushNotice: nil, colorId: nil)
        let from = Int64(1_792_000_000_000), to = Int64(1_793_500_000_000)
        let occ = LiaisonCore.CalendarViews.shared.expand(events: [series], windowStartMs: from, windowEndMs: to)
        XCTAssertGreaterThanOrEqual(occ.count, 2)
        let hours = occ.map { Self.paris.dateComponents([.hour, .minute], from: Date(timeIntervalSince1970: Double($0.startMs) / 1000)) }
        for h in hours { XCTAssertEqual(h.hour, 9); XCTAssertEqual(h.minute, 30) }
    }

    func testCoreDayColumnsSplitOverlappingEvents() async {
        let stub = client()
        let cal = Self.paris
        let at = { (h: Int) in cal.date(from: DateComponents(year: 2026, month: 10, day: 20, hour: h))! }
        stub.externalChange(CalendarEvent(
            eventId: "ev-overlap", calendarId: "cal-work", title: "Overlap", start: CalendarPoint(dateTime: CalendarFormat.iso(at(14))),
            end: CalendarPoint(dateTime: CalendarFormat.iso(at(16))), allDay: false))
        let m = model(stub, mode: .week)
        await m.load()
        let blocks = CalendarCore.dayColumns(m.visibleOccurrences, day: CalendarDay(year: 2026, month: 10, day: 20), zone: "Europe/Paris")
        let review = blocks.first { $0.occurrence.eventId == "ev-review" }
        let overlap = blocks.first { $0.occurrence.eventId == "ev-overlap" }
        XCTAssertEqual(review?.columns, 2)
        XCTAssertNotEqual(review?.column, overlap?.column)
        XCTAssertEqual(review?.startMinute, 14 * 60, "wall-clock minutes in the device's zone")
        XCTAssertNil(blocks.first { $0.occurrence.eventId == "ev-offsite" }, "all-day events go to the all-day lane")
    }

    // ---- drag to move --------------------------------------------------------------

    func testMovingARecurringEventAsksWhichOccurrencesFirst() async {
        let stub = client()
        let m = model(stub, mode: .week)
        await m.load()
        let standup = m.visibleOccurrences.first { $0.eventId == "ev-standup" && $0.startDay == CalendarDay(year: 2026, month: 10, day: 20) }!
        await m.move(standup, toStart: standup.start.addingTimeInterval(3600), end: standup.end.addingTimeInterval(3600))
        XCTAssertNotNil(m.pendingMove)
        XCTAssertTrue(stub.writes.isEmpty, "nothing moved before the scope was chosen")
        await m.commitMove(standup, start: standup.start.addingTimeInterval(3600), end: standup.end.addingTimeInterval(3600), scope: .occurrence)
        XCTAssertEqual(stub.writes, ["update:ev-standup:occurrence"])
    }

    /// An occurrence of the stand-up already changed on its own row (12:00 on 21 October), of `series`.
    private func addChangedOccurrence(_ stub: StubCalendarClient, series: String) {
        stub.externalChange(CalendarEvent(
            eventId: "ev-standup-x", calendarId: "cal-work", title: "Product stand-up (moved)",
            start: CalendarPoint(dateTime: "2026-10-21T10:00:00.000Z", timeZone: "Europe/Paris"),
            end: CalendarPoint(dateTime: "2026-10-21T10:15:00.000Z", timeZone: "Europe/Paris"), allDay: false,
            recurringEventId: series, originalStartTime: CalendarPoint(dateTime: "2026-10-21T07:30:00.000Z")))
    }

    func testDraggingAChangedOccurrenceAsksWhichOccurrencesAndMovesTheSeriesFromItsOwnRow() async {
        // CAL4-4: an occurrence already changed is part of its series: the drag asks the scope
        // (without one the server refuses), and All events moves the series' first occurrence.
        let stub = client()
        addChangedOccurrence(stub, series: "gstandup")
        let m = model(stub, mode: .week)
        await m.load()
        let moved = m.visibleOccurrences.first { $0.eventId == "ev-standup-x" }!
        XCTAssertTrue(moved.partOfSeries)
        XCTAssertEqual(moved.seriesEventId, "ev-standup")
        let hour: TimeInterval = 3600
        await m.move(moved, toStart: moved.start.addingTimeInterval(hour), end: moved.end.addingTimeInterval(hour))
        XCTAssertEqual(m.pendingMove?.scopes, [.occurrence, .following, .series])
        XCTAssertTrue(stub.updates.isEmpty, "nothing moved before the scope was chosen")
        await m.commitMove(moved, start: moved.start.addingTimeInterval(hour), end: moved.end.addingTimeInterval(hour), scope: .series)
        let sent = stub.updates.last
        XCTAssertEqual(sent?.target, SeriesTarget(eventId: "ev-standup-x", scope: .series, occurrenceStart: nil))
        // The series' first start (6 October 07:30Z) moves by the hour, never to 21 October.
        XCTAssertEqual(sent?.write.start, "2026-10-06T08:30:00.000Z")
        XCTAssertEqual(sent?.write.end, "2026-10-06T08:45:00.000Z")
        await m.commitMove(moved, start: moved.start.addingTimeInterval(hour), end: moved.end.addingTimeInterval(hour), scope: .occurrence)
        XCTAssertEqual(stub.updates.last?.target, SeriesTarget(eventId: "ev-standup-x", scope: .occurrence, occurrenceStart: nil))
        XCTAssertEqual(stub.updates.last?.write.start, "2026-10-21T11:00:00.000Z")
    }

    func testDraggingAChangedOccurrenceWhoseSeriesIsNotLoadedNeverOffersAllEvents() async {
        let stub = client()
        addChangedOccurrence(stub, series: "gelsewhere")
        let m = model(stub, mode: .week)
        await m.load()
        let moved = m.visibleOccurrences.first { $0.eventId == "ev-standup-x" }!
        XCTAssertTrue(moved.partOfSeries)
        XCTAssertNil(moved.seriesEventId)
        await m.move(moved, toStart: moved.start.addingTimeInterval(1800), end: moved.end.addingTimeInterval(1800))
        XCTAssertEqual(m.pendingMove?.scopes, [.occurrence, .following])
        // All events without its series sends nothing (never its own times as the series' start).
        await m.commitMove(moved, start: moved.start.addingTimeInterval(1800), end: moved.end.addingTimeInterval(1800), scope: .series)
        XCTAssertTrue(stub.updates.isEmpty)
    }

    func testANotEditableEventIsNeverMoved() async {
        let stub = client()
        let m = model(stub, mode: .week)
        await m.load()
        let invite = m.visibleOccurrences.first { $0.eventId == "ev-invite" }!
        XCTAssertFalse(invite.editable, "a guest, not the organizer")
        await m.move(invite, toStart: invite.start.addingTimeInterval(3600), end: invite.end.addingTimeInterval(3600))
        XCTAssertTrue(stub.writes.isEmpty)
    }

    func testRefusedMoveSnapsBackWithTheServersWords() async {
        let stub = client()
        let m = model(stub, mode: .week)
        await m.load()
        let review = m.visibleOccurrences.first { $0.eventId == "ev-review" }!
        stub.failNextWrite = CalendarFailure(.rejected(status: 422, code: nil), message: "Calendar is read-only")
        await m.move(review, toStart: review.start.addingTimeInterval(3600), end: review.end.addingTimeInterval(3600))
        XCTAssertEqual(m.visibleOccurrences.first { $0.eventId == "ev-review" }?.start, review.start)
        XCTAssertTrue(m.toast?.text.contains("Calendar is read-only") ?? false, m.toast?.text ?? "")
    }

    func testOfflineMoveIsRefusedNotQueued() async {
        let stub = client()
        let m = model(stub, mode: .week)
        await m.load()
        m.isOffline = true
        let review = m.visibleOccurrences.first { $0.eventId == "ev-review" }!
        await m.move(review, toStart: review.start.addingTimeInterval(3600), end: review.end.addingTimeInterval(3600))
        XCTAssertTrue(stub.writes.isEmpty)
        XCTAssertNotNil(m.toast)
    }

    // ---- Home's Today --------------------------------------------------------------

    func testTodayListsWhatIsLeftOfTodayAllDayFirst() {
        let stub = client()
        let all = stub.expand(from: Self.now.addingTimeInterval(-86_400), to: Self.now.addingTimeInterval(86_400))
        let items = HomeTodayModel.today(all, now: Self.now, calendar: Self.paris)
        // The core's Today: the 09:30 stand-up is over at 10:00; what is still to come, by start.
        XCTAssertEqual(items.map(\.eventId), ["ev-review", "ev-declined"])
    }

    func testTodayListsAnInvitationSeenThroughTwoCalendarsOnce() {
        // Each calendar's copy of a one-off invitation is its own row under one Google id.
        let stub = client()
        for (id, cal) in [("ev-conf-mine", "cal-work"), ("ev-conf-team", "cal-team")] {
            stub.externalChange(CalendarEvent(
                eventId: id, googleEventId: "gdealerconf", calendarId: cal, title: "Dealer conference",
                start: CalendarPoint(date: "2026-10-20"), end: CalendarPoint(date: "2026-10-22"), allDay: true))
        }
        let all = stub.expand(from: Self.now.addingTimeInterval(-86_400), to: Self.now.addingTimeInterval(86_400))
        let items = HomeTodayModel.today(all, now: Self.now, calendar: Self.paris)
        XCTAssertEqual(items.filter { $0.title == "Dealer conference" }.count, 1)
    }

    func testEventLinksRoundTripThroughTheCore() {
        let at = CalendarPoint(dateTime: "2026-10-20T07:30:00.000Z")
        let id = CalendarLinks.id(eventId: "ev-standup", occurrence: at)
        XCTAssertEqual(id, "ev-standup~20261020T073000Z")
        XCTAssertEqual(CalendarLinks.parse(id).eventId, "ev-standup")
        XCTAssertEqual(CalendarLinks.parse(id).occurrence?.apiValue, "2026-10-20T07:30:00.000Z")
        XCTAssertEqual(CalendarLinks.id(eventId: "ev-offsite", occurrence: CalendarPoint(date: "2026-10-22")), "ev-offsite~20261022")
        XCTAssertNil(CalendarLinks.parse("ev-review").occurrence)
    }

    func testCalendarLinksOpenTheEventWithTheCalendarUnderneath() {
        let cold = CoreRouting.route(
            link: "https://acme.liaison.sh/calendar/event/ev-standup~20261020T073000Z",
            current: ServerAddress(origin: "https://acme.liaison.sh", host: "acme.liaison.sh", isLiaisonCloud: true),
            signedIn: [ServerAddress(origin: "https://acme.liaison.sh", host: "acme.liaison.sh", isLiaisonCloud: true)])
        guard case .open(_, let tab, let path, _) = cold else { return XCTFail("\(cold)") }
        XCTAssertEqual(tab, .work)
        XCTAssertEqual(path, [.calendar, .calendarEvent(id: "ev-standup~20261020T073000Z")])
    }

    /// A phone's calendar title fits its bar: the month alone this year, a short month and the
    /// year otherwise; iPad keeps the full month and year.
    func testThePhoneTitleIsCompactSoALongFrenchMonthIsNotCut() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Europe/Paris")!
        let fr = Locale(identifier: "fr_FR")
        let now = cal.date(from: DateComponents(year: 2026, month: 12, day: 15, hour: 12))!
        let december = cal.date(from: DateComponents(year: 2026, month: 12, day: 1))!
        let september = cal.date(from: DateComponents(year: 2027, month: 9, day: 1))!
        XCTAssertEqual(CalendarHomeScreen.monthTitle(december, calendar: cal, compact: true, now: now, locale: fr), "décembre")
        XCTAssertEqual(CalendarHomeScreen.monthTitle(september, calendar: cal, compact: true, now: now, locale: fr), "sept. 2027")
        XCTAssertEqual(CalendarHomeScreen.monthTitle(december, calendar: cal, compact: false, now: now, locale: fr), "décembre 2026")
    }
}
