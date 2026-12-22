// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation

/// A stand-in calendar (UI tests, previews, screenshots): two Google calendars, a weekly
/// stand-up with an edited occurrence, an all-day offsite across two days, an invitation to
/// answer, a declined one. Times are laid out around `anchor` (today by default) in `calendar`'s zone.
@MainActor
final class StubCalendarClient: CalendarClient {
    var abilities = CalendarAbilities(read: true, write: true, manageOrg: true)
    var serverOrigin: String? = "https://stub.liaison.test"
    func loadAbilities() async -> CalendarAbilities { abilities }
    var meEmail: String? = "elodie@resonantaudiolabs.example"
    var sessionKey: String? = "https://stub.liaison.test|org-stub|user-elodie"
    var offline = false
    /// `-LiaisonStubCalendarEmpty`: a connected account and calendars, nothing scheduled.
    var empty = false
    /// `-LiaisonStubCalendarConnect`: no account at all.
    var noAccount = false

    private(set) var events: [String: CalendarEvent] = [:]
    private(set) var writes: [String] = []
    /// Every update sent, with its target, in order (tests).
    private(set) var updates: [(eventId: String, write: EventWrite, target: SeriesTarget?)] = []
    /// Every request key a write was sent with, in order (tests).
    private(set) var keysUsed: [String] = []
    /// The next write fails with this (tests: a lost answer, a refusal), after it ran when `ranBeforeFailing`.
    var failNextWrite: CalendarFailure?
    var ranBeforeFailing = false
    private var keysSeen: [String: CalendarWriteResult] = [:]
    var calendarsList: [CalendarInfo] = [
        CalendarInfo(id: "cal-work", name: "Work", color: "#3f51b5", accessRole: "owner", selected: true, accountId: "acc-1"),
        CalendarInfo(id: "cal-team", name: "Team offsites", color: "#0b8043", accessRole: "writer", selected: true, accountId: "acc-1"),
        CalendarInfo(id: "cal-holidays", name: "Holidays in France", color: "#e67c73", accessRole: "reader", selected: false, accountId: "acc-1"),
    ]
    var accountsList: [CalendarAccount] = [
        CalendarAccount(id: "acc-1", identifier: "elodie@resonantaudiolabs.example", displayName: "Elodie Vasseur", isOrg: false, status: "active"),
    ]
    private var subscribers: [UUID: AsyncStream<CalendarChange>.Continuation] = [:]
    let calendar: Calendar
    let anchor: Date

    init(calendar: Calendar = .autoupdatingCurrent, anchor: Date = Date()) {
        self.calendar = calendar
        self.anchor = anchor
        seed()
    }

    private func at(_ dayOffset: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        let today = CalendarDay(anchor, in: calendar)
        let day = today.adding(days: dayOffset, in: calendar)
        return calendar.date(from: DateComponents(year: day.year, month: day.month, day: day.day, hour: hour, minute: minute)) ?? anchor
    }

    private func point(_ date: Date) -> CalendarPoint {
        CalendarPoint(date: nil, dateTime: CalendarFormat.iso(date), timeZone: calendar.timeZone.identifier)
    }

    private func dayPoint(_ offset: Int) -> CalendarPoint {
        CalendarPoint(date: CalendarDay(anchor, in: calendar).adding(days: offset, in: calendar).key)
    }

    private func seed() {
        let me = CalendarAttendee(email: "elodie@resonantaudiolabs.example", name: "Elodie Vasseur", response: "accepted", organizer: true, isSelf: true)
        let amina = CalendarAttendee(email: "amina@resonantaudiolabs.example", name: "Amina Cherif", response: "accepted")
        let lucas = CalendarAttendee(email: "lucas@resonantaudiolabs.example", name: "Lucas Pereira", response: "needsAction")
        let list: [CalendarEvent] = [
            CalendarEvent(
                eventId: "ev-standup", googleEventId: "gstandup", calendarId: "cal-work", title: "Product stand-up",
                description: "Ten minutes, what moved since yesterday.", location: nil, start: point(at(-14, 9, 30)), end: point(at(-14, 9, 45)),
                allDay: false, recurrence: ["RRULE:FREQ=DAILY;COUNT=60"], meetLink: "https://meet.google.com/abc-defg-hij",
                attendees: [me, amina, lucas]),
            CalendarEvent(
                eventId: "ev-review", calendarId: "cal-work", title: "Design review: amplifier panel",
                description: "Walk through the panel layout and the knob labels.", location: "Studio 2",
                start: point(at(0, 14)), end: point(at(0, 15)), allDay: false, attendees: [me, amina]),
            CalendarEvent(
                eventId: "ev-offsite", calendarId: "cal-team", title: "Team offsite", location: "Annecy",
                start: dayPoint(2), end: dayPoint(4), allDay: true),
            CalendarEvent(
                eventId: "ev-invite", calendarId: "cal-work", title: "Dealer call with the Lyon shop",
                start: point(at(1, 11)), end: point(at(1, 11, 45)), allDay: false,
                attendees: [
                    CalendarAttendee(email: "margot@resonantaudiolabs.example", name: "Margot Dufour", response: "accepted", organizer: true),
                    CalendarAttendee(email: "elodie@resonantaudiolabs.example", name: "Elodie Vasseur", response: "needsAction", isSelf: true),
                ], attendeesEditable: false),
            CalendarEvent(
                eventId: "ev-declined", calendarId: "cal-work", title: "Quarterly numbers",
                start: point(at(0, 17)), end: point(at(0, 18)), allDay: false,
                attendees: [
                    CalendarAttendee(email: "tobias@resonantaudiolabs.example", name: "Tobias Braun", response: "accepted", organizer: true),
                    CalendarAttendee(email: "elodie@resonantaudiolabs.example", name: "Elodie Vasseur", response: "declined", isSelf: true),
                ]),
            CalendarEvent(
                eventId: "ev-untitled", calendarId: "cal-work", title: nil,
                start: point(at(6, 10)), end: point(at(6, 10, 30)), allDay: false),
        ]
        events = Dictionary(uniqueKeysWithValues: list.map { ($0.eventId, $0) })
    }

    /// An all-day event today with no guests (UI tests: Home's Today lists it whatever the hour).
    func addAllDayToday() {
        let e = CalendarEvent(eventId: "ev-today", calendarId: "cal-work", title: "Studio day", start: dayPoint(0), end: dayPoint(1), allDay: true)
        events[e.eventId] = e
    }

    // ---- reads ---------------------------------------------------------------------

    private func check() throws(CalendarFailure) {
        if offline { throw .offline }
    }

    func cachedAccounts() -> [CalendarAccount]? { noAccount ? [] : accountsList }
    func accounts() async throws(CalendarFailure) -> [CalendarAccount] {
        try check()
        return noAccount ? [] : accountsList
    }

    func cachedCalendars() -> [CalendarInfo]? { noAccount ? [] : calendarsList }
    func calendars() async throws(CalendarFailure) -> [CalendarInfo] {
        try check()
        return noAccount ? [] : calendarsList
    }

    func cachedOccurrences(from: Date, to: Date) -> [CalendarOccurrence]? { expand(from: from, to: to) }

    func occurrences(from: Date, to: Date) async throws(CalendarFailure) -> [CalendarOccurrence] {
        try check()
        return expand(from: from, to: to)
    }

    /// The stub's own little expander (daily series only); the live client uses the core's.
    func expand(from: Date, to: Date) -> [CalendarOccurrence] {
        guard !empty, !noAccount else { return [] }
        var out: [CalendarOccurrence] = []
        for event in events.values where event.status != "cancelled" {
            guard let start = event.start, let end = event.end else { continue }
            if event.allDay, let first = start.date.flatMap(CalendarDay.init(key:)), let after = end.date.flatMap(CalendarDay.init(key:)) {
                let s = first.start(in: calendar), e = after.start(in: calendar)
                if s < to && e > from {
                    out.append(occurrence(event, s, e, allDay: true, first, after, start, recurring: false))
                }
                continue
            }
            guard let s = start.dateTime.flatMap(CalendarFormat.instant), let e = end.dateTime.flatMap(CalendarFormat.instant) else { continue }
            if event.isRecurringMaster {
                let count = Int(event.recurrence.first?.split(separator: "=").last ?? "1") ?? 1
                for i in 0..<count {
                    let os = calendar.date(byAdding: .day, value: i, to: s) ?? s
                    let oe = os.addingTimeInterval(e.timeIntervalSince(s))
                    if os < to && oe > from {
                        out.append(occurrence(event, os, oe, allDay: false, CalendarDay(os, in: calendar), CalendarDay(oe, in: calendar), point(os), recurring: true))
                    }
                }
            } else if s < to && e > from {
                out.append(occurrence(event, s, e, allDay: false, CalendarDay(s, in: calendar), CalendarDay(e, in: calendar), start, recurring: false))
            }
        }
        // An occurrence already changed: part of its series, with the series' row when known.
        let rows = Array(events.values)
        for i in out.indices {
            guard let event = events[out[i].eventId], event.recurringEventId != nil else { continue }
            out[i].changedOccurrence = true
            out[i].seriesEventId = CalendarCore.masterOf(event, rows: rows)?.eventId
        }
        return out.sorted(by: CalendarModel.order)
    }

    private func occurrence(
        _ e: CalendarEvent, _ s: Date, _ end: Date, allDay: Bool, _ first: CalendarDay, _ after: CalendarDay, _ at: CalendarPoint, recurring: Bool
    ) -> CalendarOccurrence {
        let writable = calendarsList.first(where: { $0.id == e.calendarId })?.writable ?? true
        return CalendarOccurrence(
            eventId: e.eventId, calendarId: e.calendarId, title: e.title, start: s, end: end, allDay: allDay,
            startDay: first, endDay: after, colorId: e.colorId,
            declined: e.attendees.contains { $0.isSelf && $0.response == "declined" }, recurring: recurring,
            occurrenceStart: at, editable: writable && e.organizedByMe, googleEventId: e.googleEventId)
    }

    func cachedEvent(id: String) -> CalendarEvent? { events[id] }
    func event(id: String) async throws(CalendarFailure) -> CalendarEvent? {
        try check()
        return events[id]
    }

    // ---- writes --------------------------------------------------------------------

    private func once(_ key: String, _ body: () -> CalendarWriteResult) throws(CalendarFailure) -> CalendarWriteResult {
        keysUsed.append(key)
        if let failure = failNextWrite {
            failNextWrite = nil
            if ranBeforeFailing { keysSeen[key] = body() }
            throw failure
        }
        if let seen = keysSeen[key] { return seen }
        let result = body()
        keysSeen[key] = result
        return result
    }

    func create(_ write: EventWrite, key: String) async throws(CalendarFailure) -> CalendarWriteResult {
        try check()
        return try once(key) {
            let id = "ev-new-\(events.count + 1)"
            let allDay = write.allDay ?? false
            func pt(_ v: String?) -> CalendarPoint? { v.map { allDay ? CalendarPoint(date: $0) : CalendarPoint(dateTime: $0) } }
            events[id] = CalendarEvent(
                eventId: id, calendarId: write.calendarId ?? "cal-work", title: write.title, description: write.description,
                location: write.location, start: pt(write.start), end: pt(write.end), allDay: allDay,
                recurrence: write.recurrence ?? [],
                attendees: (write.attendees ?? []).map { CalendarAttendee(email: $0, response: "needsAction") })
            writes.append("create:\(id)")
            emit(.events)
            return .done(eventId: id)
        }
    }

    func update(eventId: String, _ write: EventWrite, target: SeriesTarget?, key: String) async throws(CalendarFailure) -> CalendarWriteResult {
        try check()
        updates.append((eventId, write, target))
        return try once(key) {
            guard var event = events[eventId] else { return .done(eventId: nil) }
            let allDay = write.allDay ?? event.allDay
            if let v = write.title { event.title = v }
            if let v = write.description { event.description = v }
            if let v = write.location { event.location = v }
            if let v = write.calendarId { event.calendarId = v }
            if let v = write.start { event.start = allDay ? CalendarPoint(date: v) : CalendarPoint(dateTime: v) }
            if let v = write.end { event.end = allDay ? CalendarPoint(date: v) : CalendarPoint(dateTime: v) }
            if let v = write.recurrence { event.recurrence = v }
            if let v = write.attendees { event.attendees = v.map { CalendarAttendee(email: $0, response: "needsAction") } }
            event.allDay = allDay
            events[eventId] = event
            writes.append("update:\(eventId):\(target?.scope.rawValue ?? "-")")
            emit(.events)
            return .done(eventId: eventId)
        }
    }

    func delete(eventId: String, target: SeriesTarget?, notifyGuests: Bool, key: String) async throws(CalendarFailure) -> CalendarWriteResult {
        try check()
        return try once(key) {
            events[eventId] = nil
            writes.append("delete:\(eventId):\(target?.scope.rawValue ?? "-"):\(notifyGuests)")
            emit(.events)
            return .done(eventId: eventId)
        }
    }

    func respond(eventId: String, _ response: RsvpResponse, target: SeriesTarget?, key: String) async throws(CalendarFailure) -> CalendarWriteResult {
        try check()
        return try once(key) {
            if var event = events[eventId] {
                event.attendees = event.attendees.map { a in
                    var a = a
                    if a.isSelf { a.response = response.rawValue }
                    return a
                }
                events[eventId] = event
            }
            writes.append("respond:\(eventId):\(response.rawValue):\(target?.scope.rawValue ?? "-")")
            emit(.events)
            return .done(eventId: eventId)
        }
    }

    func setSelected(calendarId: String, selected: Bool, key: String) async throws(CalendarFailure) -> CalendarWriteResult {
        try check()
        if let i = calendarsList.firstIndex(where: { $0.id == calendarId }) { calendarsList[i].selected = selected }
        writes.append("select:\(calendarId):\(selected)")
        emit(.lists)
        return .done(eventId: nil)
    }

    func retryImport(accountId: String, key: String) async throws(CalendarFailure) {
        try check()
        writes.append("retry:\(accountId)")
    }

    func freeSlots(attendees: [String], durationMinutes: Int, from: Date, to: Date) async throws(CalendarFailure) -> FreeSlots {
        try check()
        let slots = [(1, 10), (1, 15), (2, 9)].map { d, h in
            FreeSlot(start: at(d, h), end: at(d, h).addingTimeInterval(TimeInterval(durationMinutes * 60)))
        }
        return FreeSlots(slots: slots, unknown: attendees.filter { !$0.hasSuffix("resonantaudiolabs.example") }, consentNeeded: false, noAccount: false)
    }

    func searchPeople(_ text: String) async -> [AttendeeSuggestion] {
        let people = [
            AttendeeSuggestion(email: "amina@resonantaudiolabs.example", name: "Amina Cherif"),
            AttendeeSuggestion(email: "lucas@resonantaudiolabs.example", name: "Lucas Pereira"),
            AttendeeSuggestion(email: "tobias@resonantaudiolabs.example", name: "Tobias Braun"),
            AttendeeSuggestion(email: "margot@resonantaudiolabs.example", name: "Margot Dufour"),
        ]
        let q = text.lowercased()
        return q.isEmpty ? [] : people.filter { $0.name.lowercased().contains(q) || $0.email.contains(q) }
    }

    // ---- realtime ------------------------------------------------------------------

    func changes() -> AsyncStream<CalendarChange> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<CalendarChange>.makeStream(bufferingPolicy: .bufferingNewest(16))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { @MainActor in self?.subscribers[id] = nil } }
        return stream
    }

    func emit(_ change: CalendarChange) {
        for c in subscribers.values { c.yield(change) }
    }

    /// Someone else's change arriving over realtime (tests).
    func externalChange(_ event: CalendarEvent) {
        events[event.eventId] = event
        emit(.events)
    }
}
#endif
