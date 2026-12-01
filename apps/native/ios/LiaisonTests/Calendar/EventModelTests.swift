// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// The event screen and the editor's models: scope questions, Undo, request keys kept until an
/// answer, offline writes refused, guest list rights, recurrence rules kept as they are.
@MainActor
final class EventModelTests: XCTestCase {
    private func client() -> StubCalendarClient {
        StubCalendarClient(calendar: CalendarModelTests.paris, anchor: CalendarModelTests.now)
    }

    private func event(_ c: StubCalendarClient, _ link: String) -> EventModel {
        EventModel(client: c, linkId: link, isOffline: false, calendar: CalendarModelTests.paris)
    }

    private func editor(_ c: StubCalendarClient, _ link: String?) -> EventEditorModel {
        EventEditorModel(client: c, linkId: link, isOffline: false, calendar: CalendarModelTests.paris, now: { CalendarModelTests.now })
    }

    // ---- event screen --------------------------------------------------------------

    func testSeriesOpenedAtAnOccurrenceShowsThatOccurrencesTimes() async {
        let c = client()
        let m = event(c, "ev-standup~20261020T073000Z")
        await m.load()
        XCTAssertEqual(m.series, .master(occurrence: CalendarPoint(dateTime: "2026-10-20T07:30:00.000Z")))
        XCTAssertEqual(m.shown?.start?.apiValue, "2026-10-20T07:30:00.000Z")
        XCTAssertEqual(m.shown?.end?.apiValue, "2026-10-20T07:45:00.000Z")
    }

    func testRsvpOnARecurringMeetingAsksForWhichOccurrences() async {
        let c = client()
        let m = event(c, "ev-standup~20261020T073000Z")
        await m.load()
        await m.answer(.accepted)
        XCTAssertEqual(m.question, .rsvp(.accepted))
        XCTAssertTrue(c.writes.isEmpty)
        await m.answer(.accepted, scope: .occurrence)
        XCTAssertEqual(c.writes, ["respond:ev-standup:accepted:occurrence"])
    }

    func testDeletingAOneOffEventConfirmsThenOffersUndo() async {
        let c = client()
        let m = event(c, "ev-review")
        await m.load()
        XCTAssertTrue(m.canDelete)
        m.askDelete()
        XCTAssertTrue(m.confirmDelete)
        await m.delete(scope: nil)
        XCTAssertTrue(m.closed)
        XCTAssertEqual(c.writes, ["delete:ev-review:-:false"], "the guests are not emailed unless the person ticks it")
        let offer = CalendarNotices.shared.undo
        XCTAssertEqual(offer?.write.title, "Design review: amplifier panel")
        XCTAssertEqual(offer?.write.attendees?.contains("amina@resonantaudiolabs.example"), true)
        CalendarNotices.shared.reset()
    }

    func testCancellationEmailIsOffByDefaultAndSentWhenTicked() async {
        // CAL4-5: web and Android default "Email the guests that it is cancelled" to off.
        let c = client()
        let m = event(c, "ev-standup~20261020T073000Z")
        await m.load()
        XCTAssertFalse(m.notifyGuests)
        m.notifyGuests = true
        await m.delete(scope: .series)
        XCTAssertEqual(c.writes, ["delete:ev-standup:series:true"])
        CalendarNotices.shared.reset()
    }

    // ---- Undo belongs to its session and its 8 s (CAL4-6) -------------------------

    private func deleteReview(_ c: StubCalendarClient, at t: Date) async -> UndoOffer? {
        let m = EventModel(client: c, linkId: "ev-review", isOffline: false, calendar: CalendarModelTests.paris, now: { t })
        await m.load()
        await m.delete(scope: nil)
        return CalendarNotices.shared.undo
    }

    func testAnUndoOfferFromAnotherSessionIsNeitherShownNorUsable() async {
        let c = client()
        let t = CalendarModelTests.now
        guard let offer = await deleteReview(c, at: t) else { return XCTFail("no offer") }
        XCTAssertEqual(offer.session, c.sessionKey)
        XCTAssertNotNil(CalendarNotices.shared.undo(for: c.sessionKey, now: t.addingTimeInterval(2)))
        // Signed out, or another server / account: nothing shows, and Undo creates nothing.
        let other = "https://other.liaison.test|org-2|user-2"
        XCTAssertNil(CalendarNotices.shared.undo(for: other, now: t.addingTimeInterval(2)))
        XCTAssertNil(CalendarNotices.shared.undo(for: nil, now: t.addingTimeInterval(2)))
        c.sessionKey = other
        let calendarModel = CalendarModel(client: c, isOffline: false, calendar: CalendarModelTests.paris, now: { t.addingTimeInterval(2) })
        await calendarModel.undo(offer)
        XCTAssertFalse(c.writes.contains { $0.hasPrefix("create:") }, "never the old event through another account")
        CalendarNotices.shared.reset()
        XCTAssertNil(CalendarNotices.shared.undo, "a sign-out or server switch clears it")
    }

    func testAnUndoOfferOlderThanEightSecondsIsNeitherShownNorUsable() async {
        let c = client()
        let t = CalendarModelTests.now
        guard let offer = await deleteReview(c, at: t) else { return XCTFail("no offer") }
        XCTAssertNotNil(CalendarNotices.shared.undo(for: c.sessionKey, now: t.addingTimeInterval(7.5)))
        XCTAssertNil(CalendarNotices.shared.undo(for: c.sessionKey, now: t.addingTimeInterval(8.5)), "minutes later, nothing")
        let late = CalendarModel(client: c, isOffline: false, calendar: CalendarModelTests.paris, now: { t.addingTimeInterval(60) })
        await late.undo(offer)
        XCTAssertFalse(c.writes.contains { $0.hasPrefix("create:") })
        let inTime = CalendarModel(client: c, isOffline: false, calendar: CalendarModelTests.paris, now: { t.addingTimeInterval(3) })
        await inTime.undo(offer)
        XCTAssertEqual(c.writes.filter { $0.hasPrefix("create:") }.count, 1, "within its 8 s Undo puts it back")
        CalendarNotices.shared.reset()
    }

    func testHomesTodayOpensTheEventWithTheCalendarUnderneath() {
        let stub = client()
        let all = stub.expand(from: CalendarModelTests.now.addingTimeInterval(-86_400), to: CalendarModelTests.now.addingTimeInterval(86_400))
        let review = all.first { $0.eventId == "ev-review" }!
        XCTAssertEqual(HomeTodaySection.path(for: review), [.calendar, .calendarEvent(id: "ev-review")])
    }

    func testDeletingARecurringEventAsksTheScopeAndOffersNoUndo() async {
        let c = client()
        let m = event(c, "ev-standup~20261020T073000Z")
        await m.load()
        m.askDelete()
        XCTAssertEqual(m.question, .delete)
        CalendarNotices.shared.reset()
        await m.delete(scope: .following)
        XCTAssertEqual(c.writes.first, "delete:ev-standup:following:false")
        XCTAssertNil(CalendarNotices.shared.undo)
    }

    func testAGuestCannotEditButAnswers() async {
        let c = client()
        let m = event(c, "ev-invite")
        await m.load()
        XCTAssertFalse(m.canEdit)
        XCTAssertTrue(m.shown?.canRespond ?? false)
        let e = editor(c, "ev-invite")
        await e.load()
        XCTAssertFalse(e.guestsEditable, "Only the organizer can change the guest list of this event.")
    }

    func testGoneEventSaysSo() async {
        let c = client()
        let m = event(c, "ev-nope")
        await m.load()
        XCTAssertTrue(m.gone)
    }

    func testOfflineRsvpIsRefusedNotQueued() async {
        let c = client()
        let m = event(c, "ev-invite")
        await m.load()
        m.isOffline = true
        await m.answer(.declined)
        XCTAssertTrue(c.writes.isEmpty)
        XCTAssertNotNil(m.toast)
    }

    // ---- editor --------------------------------------------------------------------

    func testNewEventStartsOnTheNextHalfHourInAWritableCalendar() {
        let c = client()
        let e = editor(c, nil)
        // 10:00:00 is on the mark: it stays (web `nextHalfHour`); a minute later goes to 10:30.
        XCTAssertEqual(CalendarModelTests.paris.dateComponents([.hour, .minute], from: e.start), DateComponents(hour: 10, minute: 0))
        let later = EventEditorModel.nextHalfHour(CalendarModelTests.now.addingTimeInterval(60), calendar: CalendarModelTests.paris)
        XCTAssertEqual(CalendarModelTests.paris.dateComponents([.hour, .minute], from: later), DateComponents(hour: 10, minute: 30))
        XCTAssertEqual(e.end.timeIntervalSince(e.start), 1800)
        XCTAssertEqual(e.calendarId, "cal-work")
        XCTAssertFalse(e.writableCalendars.contains { $0.id == "cal-holidays" })
    }

    func testValidation() async {
        let c = client()
        let e = editor(c, nil)
        await e.save()
        XCTAssertEqual(e.formError, .titleRequired)
        e.title = "Plan"
        e.end = e.start.addingTimeInterval(-60)
        await e.save()
        XCTAssertEqual(e.formError, .endBeforeStart)
        XCTAssertTrue(c.writes.isEmpty)
    }

    func testALostAnswerRetriesWithTheSameKeySoTheEventIsCreatedOnce() async {
        let c = client()
        let e = editor(c, nil)
        e.title = "Supplier call"
        c.failNextWrite = CalendarFailure(.offline)
        c.ranBeforeFailing = true
        await e.save()
        XCTAssertNotNil(e.saveError)
        await e.save()
        XCTAssertNil(e.saveError)
        XCTAssertEqual(c.keysUsed.count, 2)
        XCTAssertEqual(c.keysUsed[0], c.keysUsed[1], "the same key until an answer arrives")
        XCTAssertEqual(c.writes.filter { $0.hasPrefix("create:") }.count, 1, "created once")
    }

    func testARefusalFreesTheKey() async {
        let c = client()
        let e = editor(c, nil)
        e.title = "Supplier call"
        c.failNextWrite = CalendarFailure(.rejected(status: 400, code: nil), message: "Calendar not found")
        await e.save()
        XCTAssertEqual(e.saveError, String(format: String(localized: "calendar.pushRejected"), "Calendar not found"))
        await e.save()
        XCTAssertNotEqual(c.keysUsed[0], c.keysUsed[1])
    }

    func testOfflineSaveIsRefusedAndNothingQueued() async {
        let c = client()
        let e = editor(c, nil)
        e.title = "Plan"
        e.isOffline = true
        await e.save()
        XCTAssertNotNil(e.saveError)
        XCTAssertTrue(c.keysUsed.isEmpty)
    }

    func testCreateSendsAllDayDatesWithAnExclusiveEnd() {
        let c = client()
        let e = editor(c, nil)
        e.title = "Offsite"
        e.allDay = true
        e.startDay = CalendarDay(year: 2026, month: 11, day: 3)
        e.endDay = CalendarDay(year: 2026, month: 11, day: 4)
        let w = e.createWrite()
        XCTAssertEqual(w.start, "2026-11-03")
        XCTAssertEqual(w.end, "2026-11-05")
        XCTAssertEqual(w.allDay, true)
    }

    func testRecurrenceRoundTripsAndUnknownRulesAreKept() {
        let weekly = RepeatDraft(freq: .weekly, interval: 2, byDay: ["FR", "MO"], end: .count(5))
        XCTAssertEqual(weekly.build(allDay: false, zone: "UTC"), ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=5"])
        XCTAssertEqual(
            RepeatDraft.parse(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=5"], zone: "UTC"),
            RepeatDraft(freq: .weekly, interval: 2, byDay: ["MO", "FR"], end: .count(5)))
        let until = RepeatDraft(freq: .daily, end: .until(CalendarDay(year: 2026, month: 12, day: 24)))
        XCTAssertEqual(until.build(allDay: false, zone: "UTC"), ["RRULE:FREQ=DAILY;UNTIL=20261224T235959Z"])
        XCTAssertEqual(until.build(allDay: true, zone: "UTC"), ["RRULE:FREQ=DAILY;UNTIL=20261224"])
        XCTAssertNil(RepeatDraft.parse(["RRULE:FREQ=MONTHLY;BYDAY=2TU"], zone: "UTC"), "a rule this editor cannot show")
        XCTAssertEqual(RepeatDraft.withRule(["RRULE:FREQ=DAILY", "EXDATE:20261021T073000Z"], ["RRULE:FREQ=WEEKLY"]), ["RRULE:FREQ=WEEKLY", "EXDATE:20261021T073000Z"])
    }

    func testAnEditOfASeriesWithAnUnshownRuleNeverRewritesIt() async {
        let c = client()
        var complex = c.events["ev-standup"]!
        complex.recurrence = ["RRULE:FREQ=MONTHLY;BYDAY=2TU"]
        c.externalChange(complex)
        let e = editor(c, "ev-standup")
        await e.load()
        XCTAssertTrue(e.ruleKept)
        e.title = "Stand-up"
        XCTAssertNil(e.updateWrite(scope: .series).recurrence)
    }

    func testSavingARecurringEventAsksTheScopeAndShiftsTheSeries() async {
        let c = client()
        let e = editor(c, "ev-standup~20261020T073000Z")
        await e.load()
        e.start = e.start.addingTimeInterval(3600)
        e.end = e.end.addingTimeInterval(3600)
        await e.save()
        XCTAssertTrue(e.askScope)
        XCTAssertTrue(c.writes.isEmpty)
        let w = e.updateWrite(scope: .series)
        // The series' FIRST start (6 October 07:30Z) moves by the same hour.
        XCTAssertEqual(w.start, "2026-10-06T08:30:00.000Z")
        await e.commit(scope: .series)
        XCTAssertEqual(c.writes, ["update:ev-standup:series"])
    }

    /// An occurrence of the stand-up already changed on its own (moved to 12:00 on 21 October).
    private func addChangedOccurrence(_ c: StubCalendarClient, series: String = "gstandup") {
        c.externalChange(CalendarEvent(
            eventId: "ev-standup-x", calendarId: "cal-work", title: "Product stand-up (moved)",
            start: CalendarPoint(dateTime: "2026-10-21T10:00:00.000Z", timeZone: "Europe/Paris"),
            end: CalendarPoint(dateTime: "2026-10-21T10:15:00.000Z", timeZone: "Europe/Paris"), allDay: false,
            recurringEventId: series, originalStartTime: CalendarPoint(dateTime: "2026-10-21T07:30:00.000Z")))
    }

    func testSavingAChangedOccurrenceForAllEventsNeverSendsItsTimesAsTheSeriesStart() async {
        // CAL4-1: its times would become the series' first occurrence (every earlier one gone).
        let c = client()
        addChangedOccurrence(c)
        let e = editor(c, "ev-standup-x")
        await e.load()
        e.title = "Stand-up"
        await e.save()
        XCTAssertTrue(e.askScope, "an occurrence already changed asks which occurrences")
        let series = e.updateWrite(scope: .series)
        XCTAssertEqual(series.title, "Stand-up")
        XCTAssertNil(series.start)
        XCTAssertNil(series.end)
        XCTAssertNil(series.allDay)
        // This event alone keeps its own times.
        XCTAssertEqual(e.updateWrite(scope: .occurrence).start, "2026-10-21T10:00:00.000Z")
        await e.commit(scope: .series)
        XCTAssertEqual(c.updates.last?.target?.scope, .series)
        XCTAssertNil(c.updates.last?.write.start)
    }

    func testInvitationsGoOnlyWhenTheGuestListChanged() async {
        // CAL4-3: a typo fixed in a meeting with guests emails nobody; a guest added does (web, Android).
        let c = client()
        let e = editor(c, "ev-review")
        await e.load()
        XCTAssertFalse(e.invitesOn)
        e.details = "Walk through the panel layout."
        XCTAssertNil(e.updateWrite(scope: nil).sendUpdates)
        e.addAttendees("lucas@resonantaudiolabs.example")
        XCTAssertTrue(e.invitesOn)
        XCTAssertEqual(e.updateWrite(scope: nil).sendUpdates, "all")
        e.sendInvitations = false
        XCTAssertFalse(e.invitesOn)
        XCTAssertNil(e.updateWrite(scope: nil).sendUpdates, "the person's choice wins")
        // Ticked on an unchanged list: the person asked for it.
        let f = editor(c, "ev-review")
        await f.load()
        f.sendInvitations = true
        XCTAssertEqual(f.updateWrite(scope: nil).sendUpdates, "all")
        // A new event: on with guests, nothing without.
        let n = editor(c, nil)
        n.title = "Plan"
        XCTAssertNil(n.createWrite().sendUpdates)
    }

    func testAddingAGuestKeepsTheAccountsOwnEntry() async {
        // CAL4-7: the list sent replaces the whole guest list; self stays in it (unlisted on screen).
        let c = client()
        let e = editor(c, "ev-review")
        await e.load()
        XCTAssertEqual(e.shownAttendees, ["amina@resonantaudiolabs.example"])
        e.addAttendees("lucas@resonantaudiolabs.example")
        XCTAssertEqual(
            e.updateWrite(scope: nil).attendees,
            ["elodie@resonantaudiolabs.example", "amina@resonantaudiolabs.example", "lucas@resonantaudiolabs.example"])
        e.removeAttendee("amina@resonantaudiolabs.example")
        XCTAssertEqual(e.updateWrite(scope: nil).attendees, ["elodie@resonantaudiolabs.example", "lucas@resonantaudiolabs.example"])
    }

    func testEndsOnIsTheSeriesOwnDayInItsZone() async {
        // CAL4-9: a daily 09:00 Auckland series "ending 10 Dec" ends at the end of 10 Dec in
        // Auckland (10:59:59Z), not UTC midnight (which would add 11 Dec 09:00).
        let c = client()
        var series = c.events["ev-standup"]!
        series.start?.timeZone = "Pacific/Auckland"
        series.end?.timeZone = "Pacific/Auckland"
        series.recurrence = ["RRULE:FREQ=DAILY;UNTIL=20261210T105959Z"]
        c.externalChange(series)
        let e = editor(c, "ev-standup")
        await e.load()
        XCTAssertEqual(e.ruleZone, "Pacific/Auckland")
        XCTAssertEqual(e.repeatRule.end, .until(CalendarDay(year: 2026, month: 12, day: 10)), "read as the series' own day")
        e.repeatRule.end = .until(CalendarDay(year: 2026, month: 12, day: 12))
        XCTAssertEqual(e.updateWrite(scope: .series).recurrence, ["RRULE:FREQ=DAILY;UNTIL=20261212T105959Z"])
        // A new event: the form's zone (Paris, +1 in December).
        let n = editor(c, nil)
        n.repeatRule = RepeatDraft(freq: .daily, end: .until(CalendarDay(year: 2026, month: 12, day: 10)))
        n.title = "Plan"
        XCTAssertEqual(n.createWrite().recurrence, ["RRULE:FREQ=DAILY;UNTIL=20261210T225959Z"])
    }

    func testAttendeesFromSearchOrTypedEmails() async {
        let c = client()
        let e = editor(c, nil)
        e.addAttendees("not-an-email")
        XCTAssertNotNil(e.attendeeError)
        e.addAttendees("a@example.com, b@example.com")
        XCTAssertEqual(e.attendees, ["a@example.com", "b@example.com"])
        e.searchAttendees("lucas")
        let found = await eventually(2) { !e.suggestions.isEmpty }
        XCTAssertTrue(found)
        XCTAssertEqual(e.suggestions.first?.email, "lucas@resonantaudiolabs.example")
        e.title = "Plan"
        XCTAssertEqual(e.createWrite().sendUpdates, "all")
    }

    func testFindATimePicksASlot() async {
        let c = client()
        let e = editor(c, nil)
        e.attendees = ["amina@resonantaudiolabs.example", "guest@other.example"]
        await e.findTimes()
        guard case .loaded(let slots) = e.findTime else { return XCTFail("\(e.findTime)") }
        XCTAssertEqual(slots.unknown, ["guest@other.example"])
        e.pick(slots.slots[0])
        XCTAssertEqual(e.start, slots.slots[0].start)
        XCTAssertEqual(e.findTime, .idle)
    }
}
