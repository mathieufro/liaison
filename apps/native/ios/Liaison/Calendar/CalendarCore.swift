// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

// The calendar's rules live in the shared core (sh.liaison.core.calendar): the agenda, the day
// lists, Today, the grid's columns, repeat rules, series scopes and times, the next half hour and
// the attendee list. These bridges hand the screens' Swift values to them and back.

extension CalendarPoint {
    var core: LiaisonCore.CalendarPoint { LiaisonCore.CalendarPoint(date: date, dateTime: dateTime, timeZone: timeZone) }

    init(_ p: LiaisonCore.CalendarPoint) {
        self.init(date: p.date, dateTime: p.dateTime, timeZone: p.timeZone)
    }
}

extension CalendarDay {
    var core: CivilDate { CivilDate(year: Int32(year), month: Int32(month), day: Int32(day)) }

    init(_ d: CivilDate) {
        self.init(year: Int(d.year), month: Int(d.month), day: Int(d.day))
    }
}

extension CalendarEvent {
    var core: LiaisonCore.CalendarEvent {
        LiaisonCore.CalendarEvent(
            eventId: eventId, googleEventId: googleEventId, calendarId: calendarId, title: title, description: description,
            location: location, start: start?.core, end: end?.core, allDay: allDay, recurrence: recurrence.isEmpty ? nil : recurrence,
            recurringEventId: recurringEventId, originalStartTime: originalStartTime?.core, status: status, hangoutLink: meetLink,
            attendees: attendees.map {
                LiaisonCore.CalendarAttendee(
                    email: $0.email, displayName: $0.name, responseStatus: $0.response, organizer: $0.organizer, self: $0.isSelf,
                    optional: $0.optional)
            },
            attendeesEditable: attendeesEditable, pushError: pushError, pushNotice: nil, colorId: colorId)
    }
}

extension CalendarOccurrence {
    /// The core's occurrence (its points), for the core's views.
    var core: LiaisonCore.Occurrence {
        LiaisonCore.Occurrence(
            eventId: eventId, calendarId: calendarId, title: title, start: startPoint.core, end: endPoint.core, allDay: allDay,
            recurrenceComplex: recurrenceComplex, colorId: colorId, declined: declined, seriesOccurrence: recurring,
            googleEventId: googleEventId)
    }

    /// The core's key of an occurrence (`<calendar>/<event>@<start>`, core `Occurrence.key`): one
    /// meeting seen through two calendars is two occurrences.
    var coreKey: String { "\(calendarId)/\(eventId)@\(startPoint.date ?? startPoint.dateTime ?? "")" }
}

extension SeriesScope {
    var core: LiaisonCore.SeriesScope {
        switch self {
        case .occurrence: .occurrence
        case .following: .following
        case .series: .series
        }
    }

    init(_ scope: LiaisonCore.SeriesScope) {
        switch scope {
        case .occurrence: self = .occurrence
        case .following: self = .following
        default: self = .series
        }
    }
}

/// The core's calendar views over the screens' occurrences, in the device's zone.
enum CalendarCore {
    private static func byKey(_ occurrences: [CalendarOccurrence]) -> [String: CalendarOccurrence] {
        Dictionary(occurrences.map { ($0.coreKey, $0) }, uniquingKeysWith: { a, _ in a })
    }

    /// The agenda: one entry per day that holds something (first day of a multi-day one), all day first.
    static func agenda(_ occurrences: [CalendarOccurrence], zone: String) -> [AgendaDay] {
        let index = byKey(occurrences)
        return LiaisonCore.CalendarViews.shared.agenda(occurrences: occurrences.map(\.core), zone: zone).map { day in
            AgendaDay(day: CalendarDay(day.date), occurrences: day.occurrences.compactMap { index[$0.key] })
        }
    }

    /// The occurrences on one day (multi-day ones on each of their days), all day first, then by start.
    static func onDay(_ occurrences: [CalendarOccurrence], day: CalendarDay, zone: String) -> [CalendarOccurrence] {
        let index = byKey(occurrences)
        return LiaisonCore.CalendarViews.shared.onDay(occurrences: occurrences.map(\.core), date: day.core, zone: zone)
            .compactMap { index[$0.key] }
    }

    /// Today's occurrences still to come or under way: all day first, then by start; at most five.
    static func today(_ occurrences: [CalendarOccurrence], now: Date, zone: String) -> [CalendarOccurrence] {
        let index = byKey(occurrences)
        return LiaisonCore.CalendarViews.shared.today(
            occurrences: occurrences.map(\.core), nowMs: Int64(now.timeIntervalSince1970 * 1000), zone: zone, max: 5
        ).compactMap { index[$0.occurrence.key] }
    }

    /// One placed block of a day column: minutes of the day, and its column among overlapping ones.
    struct Block: Identifiable {
        let occurrence: CalendarOccurrence
        let startMinute: Int
        let endMinute: Int
        let column: Int
        let columns: Int
        var id: String { occurrence.id }
    }

    /// The timed occurrences of a day column by wall clock (DST days included), side by side when they overlap.
    static func dayColumns(_ occurrences: [CalendarOccurrence], day: CalendarDay, zone: String) -> [Block] {
        let index = byKey(occurrences)
        return LiaisonCore.CalendarViews.shared.dayColumns(day: day.core, occurrences: occurrences.map(\.core), zone: zone, minMinutes: 20)
            .compactMap { b in
                index[b.occurrence.key].map {
                    Block(occurrence: $0, startMinute: Int(b.startMinute), endMinute: Int(b.endMinute), column: Int(b.column), columns: Int(b.columns))
                }
            }
    }

    /// The instant of a wall-clock time of `day` in `zone` (a time a DST day skips resolves as the core does).
    static func instant(_ day: CalendarDay, minute: Int, zone: String) -> Date {
        let wall = WallTime.companion.of(date: day.core, hour: Int32(minute / 60), minute: Int32(minute % 60))
        return Date(timeIntervalSince1970: Double(TimeZones.shared.instantOf(wall: wall, zone: zone)) / 1000)
    }

    /// The next half hour after `now` (a new event starts on the grid, not at 14:57).
    static func nextHalfHour(_ now: Date, zone: String) -> Date {
        let wall = EventForm.companion.nextHalfHour(nowMs: Int64(now.timeIntervalSince1970 * 1000), zone: zone)
        return Date(timeIntervalSince1970: Double(TimeZones.shared.instantOf(wall: wall, zone: zone)) / 1000)
    }

    /// The series shown at one occurrence (the master's fields at that occurrence's time).
    static func occurrenceView(_ master: CalendarEvent, at occurrence: CalendarPoint) -> CalendarEvent {
        var out = master
        let shown = SeriesEdit.shared.occurrenceView(master: master.core, occurrence: occurrence.core)
        out.start = shown.start.map(CalendarPoint.init)
        out.end = shown.end.map(CalendarPoint.init)
        return out
    }

    /// The times an edit's save sends for `scope` (the core's `SeriesEdit.saveTimes`): the form's
    /// own; for All events the series' first occurrence moved by what the form moved (nil when
    /// unchanged); nil for an occurrence already changed (its times would re-base the series).
    static func saveTimes(
        _ event: CalendarEvent?, occurrence: CalendarPoint?, scope: SeriesScope?, times: (start: String, end: String, allDay: Bool)
    ) -> (start: String, end: String, allDay: Bool)? {
        guard let event else { return times }
        let next = EventTimes(start: times.start, end: times.end, allDay: times.allDay)
        // The core's `SeriesContext.of`: an occurrence already changed, or the series opened at one.
        let context: (any LiaisonCore.SeriesContext)?
        if event.recurringEventId != nil {
            context = SeriesContextException.shared
        } else if event.isRecurringMaster, let at = occurrence ?? event.start {
            context = SeriesContextMaster(occurrence: at.core)
        } else {
            context = nil
        }
        return SeriesEdit.shared.saveTimes(event: event.core, context: context, scope: scope?.core, times: next)
            .map { ($0.start, $0.end, $0.allDay) }
    }

    /// The scopes a drag of `event` offers (the core's `SeriesEdit.moveScopes`): All events on an
    /// occurrence already changed only when its series row (`master`) is known.
    static func moveScopes(_ event: CalendarEvent, master: CalendarEvent?) -> [SeriesScope] {
        SeriesEdit.shared.moveScopes(event: event.core, master: master?.core).map(SeriesScope.init)
    }

    /// The times a drag sends for `scope` (the core's `SeriesEdit.movedTimes`); nil: nothing to send.
    static func movedTimes(
        _ event: CalendarEvent?, occurrence: CalendarOccurrence, start: Date, end: Date, scope: SeriesScope?, master: CalendarEvent?
    ) -> (start: String, end: String, allDay: Bool)? {
        let startMs = Int64((start.timeIntervalSince1970 * 1000).rounded())
        let endMs = Int64((end.timeIntervalSince1970 * 1000).rounded())
        guard let event else { return (CalendarFormat.iso(start), CalendarFormat.iso(end), false) }
        return SeriesEdit.shared.movedTimes(
            event: event.core, occurrence: occurrence.core, newStartMs: startMs, newEndMs: endMs, scope: scope?.core, master: master?.core
        ).map { ($0.start, $0.end, $0.allDay) }
    }

    /// The series row of an occurrence already changed among `rows` (the core's `SeriesEdit.masterOf`).
    static func masterOf(_ exception: CalendarEvent, rows: [CalendarEvent]) -> CalendarEvent? {
        guard let row = SeriesEdit.shared.masterOf(exception: exception.core, rows: rows.map(\.core)) else { return nil }
        return rows.first { $0.eventId == row.eventId }
    }

    /// The addresses `typed` adds to `current` (split on spaces, commas, semicolons), or the first one that is not an address.
    static func addAttendees(_ current: [String], typed: String) -> (list: [String], invalid: String?) {
        let pair = Attendees.shared.add(current: current, typed: typed)
        return ((pair.first as? [String]) ?? current, pair.second as? String)
    }
}
