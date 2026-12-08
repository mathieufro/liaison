// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

// The calendar as the screens see it: Swift values only (the live client maps the core's
// calendar client onto them; tests and the UI-test build use StubCalendarClient).

/// A local calendar day (no time zone involved): an all-day event's dates, the agenda's day
/// headers. `key` is `YYYY-MM-DD`, stable to sort and to key on.
struct CalendarDay: Hashable, Comparable, Sendable, CustomStringConvertible {
    let year: Int
    let month: Int
    let day: Int

    var key: String { String(format: "%04d-%02d-%02d", year, month, day) }
    var description: String { key }

    static func < (a: CalendarDay, b: CalendarDay) -> Bool {
        (a.year, a.month, a.day) < (b.year, b.month, b.day)
    }

    /// `YYYY-MM-DD` (Google's all-day `date`), nil for anything else.
    init?(key: String) {
        let parts = key.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, (1...12).contains(parts[1]), (1...31).contains(parts[2]) else { return nil }
        self.init(year: parts[0], month: parts[1], day: parts[2])
    }

    init(year: Int, month: Int, day: Int) {
        self.year = year
        self.month = month
        self.day = day
    }

    /// The day `date` falls on in `calendar`'s zone.
    init(_ date: Date, in calendar: Calendar) {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        self.init(year: c.year ?? 1970, month: c.month ?? 1, day: c.day ?? 1)
    }

    /// Local midnight of this day in `calendar`'s zone (on a DST day, the day's first instant).
    func start(in calendar: Calendar) -> Date {
        let comps = DateComponents(year: year, month: month, day: day)
        guard let date = calendar.date(from: comps) else { return Date(timeIntervalSince1970: 0) }
        return calendar.startOfDay(for: date)
    }

    func adding(days: Int, in calendar: Calendar) -> CalendarDay {
        let noon = calendar.date(from: DateComponents(year: year, month: month, day: day, hour: 12)) ?? Date()
        return CalendarDay(calendar.date(byAdding: .day, value: days, to: noon) ?? noon, in: calendar)
    }
}

/// A time point as Google and the API carry it: a date (all day) or an instant, with the
/// event's own zone when Google gives one.
struct CalendarPoint: Hashable, Sendable {
    var date: String?
    var dateTime: String?
    var timeZone: String?

    /// The value an occurrence's original start is sent as (`occurrenceStart`): the date of an
    /// all-day series, else the instant in UTC.
    var apiValue: String? {
        if let date { return date }
        guard let dateTime, let instant = CalendarFormat.instant(dateTime) else { return dateTime }
        return CalendarFormat.iso(instant)
    }

    /// A key that tells two occurrences of one series apart.
    var key: String { apiValue ?? "" }
}

/// The signed-in person's answer to an invitation (Google's responseStatus).
enum RsvpResponse: String, CaseIterable, Sendable {
    case accepted, tentative, declined
}

struct CalendarAttendee: Hashable, Identifiable, Sendable {
    let email: String
    var name: String?
    /// Google's responseStatus: needsAction | accepted | declined | tentative.
    var response: String?
    var organizer = false
    var isSelf = false
    var optional = false

    var id: String { email.lowercased() }
}

/// One event row (`get_event` / `list_events`): a plain event, a recurring series' master,
/// or an occurrence edited on its own (an exception).
struct CalendarEvent: Hashable, Identifiable, Sendable {
    let eventId: String
    var googleEventId: String?
    var calendarId: String
    var title: String?
    var description: String?
    var location: String?
    var start: CalendarPoint?
    var end: CalendarPoint?
    var allDay: Bool
    var recurrence: [String] = []
    var recurringEventId: String?
    var originalStartTime: CalendarPoint?
    var status: String = "confirmed"
    var meetLink: String?
    /// A Liaison call attached to the event (its join link).
    var liaisonCallLink: String?
    var attendees: [CalendarAttendee] = []
    /// False when Google would not apply a guest-list change from this account.
    var attendeesEditable: Bool = true
    /// Google's message when it refused this event's last change from Liaison.
    var pushError: String?
    var colorId: String?

    var id: String { eventId }

    /// A recurring series' own row (not one of its edited occurrences).
    var isRecurringMaster: Bool { recurringEventId == nil && !recurrence.isEmpty }
    /// Part of a recurring meeting: changing it asks which occurrences.
    var isRecurring: Bool { isRecurringMaster || recurringEventId != nil }

    /// The account's own entry in the guest list.
    var me: CalendarAttendee? { attendees.first(where: \.isSelf) }
    /// The organizer is this account (or there is no guest list: the event is the account's own).
    var organizedByMe: Bool {
        guard !attendees.isEmpty else { return true }
        if let organizer = attendees.first(where: \.organizer) { return organizer.isSelf }
        return me == nil
    }
    /// A guest who is not the organizer: answers "Going?".
    var canRespond: Bool { (me.map { !$0.organizer } ?? false) }
}

/// One occurrence to draw: a plain event, an edited occurrence, or one expansion of a series.
struct CalendarOccurrence: Hashable, Identifiable, Sendable {
    let eventId: String
    let calendarId: String
    let title: String?
    /// Timed: the instants. All day: local midnight of the first day, and of the day after the last.
    let start: Date
    let end: Date
    let allDay: Bool
    /// The first day it is on, and the day after its last (all day) or the day it ends (timed).
    let startDay: CalendarDay
    let endDay: CalendarDay
    var colorId: String?
    /// The account declined: drawn faded and struck through.
    var declined = false
    /// A series whose rule the expander cannot follow: shown once, at its first start.
    var recurrenceComplex = false
    /// One occurrence of a series' own row (opening it shows the series at this occurrence).
    var recurring = false
    /// An occurrence already changed: its own row, part of a series (`recurringEventId`).
    var changedOccurrence = false
    /// For a changed occurrence, its series' row when the loaded window holds it (the core's `SeriesEdit.masterOf`).
    var seriesEventId: String?
    /// Where the occurrence sits in its series (the master opens at it).
    var occurrenceStart: CalendarPoint
    /// The person may change it (a writable calendar, and the organizer when there are guests).
    var editable = true
    /// Google's id of the event: the same on every calendar an invitation is on (Home lists it once).
    var googleEventId: String?

    /// An event's id is unique only within its calendar: one meeting on two calendars is two rows.
    var id: String { "\(calendarId)|\(eventId)|\(occurrenceStart.key)" }

    /// Part of a recurring meeting: a change to it asks which occurrences.
    var partOfSeries: Bool { recurring || changedOccurrence }

    /// Its start and end as the API carries them: dates (end exclusive) or UTC instants.
    var startPoint: CalendarPoint { allDay ? CalendarPoint(date: startDay.key) : CalendarPoint(dateTime: CalendarFormat.iso(start)) }
    var endPoint: CalendarPoint { allDay ? CalendarPoint(date: endDay.key) : CalendarPoint(dateTime: CalendarFormat.iso(end)) }

    /// The local days it covers (the core's `Occurrence.days`: an all-day span, or the days a timed one touches).
    func days(in calendar: Calendar) -> [CalendarDay] {
        let pair = core.days(zone: calendar.timeZone.identifier)
        guard let f = pair.first as? CivilDate, let l = pair.second as? CivilDate else { return [startDay] }
        var out: [CalendarDay] = []
        var day = CalendarDay(f)
        let last = CalendarDay(l)
        while day <= last && out.count < 62 {
            out.append(day)
            day = day.adding(days: 1, in: calendar)
        }
        return out.isEmpty ? [startDay] : out
    }
}

struct CalendarInfo: Hashable, Identifiable, Sendable {
    let id: String
    var name: String
    /// `#rrggbb`, nil for the default.
    var color: String?
    /// Google's access role (owner, writer, reader, freeBusyReader); nil for a local calendar.
    var accessRole: String?
    var selected: Bool
    /// The account it comes from (Settings groups by it).
    var accountId: String?

    /// The person may add or change events in it.
    var writable: Bool { accessRole == nil || accessRole == "owner" || accessRole == "writer" }
}

struct CalendarAccount: Hashable, Identifiable, Sendable {
    let id: String
    var identifier: String
    var displayName: String?
    var isOrg: Bool
    /// active | syncing | pre-sync | reauth-required | cancelled | error.
    var status: String
    var lastSyncError: String?

    var needsReconnect: Bool { status == "reauth-required" }
    var failed: Bool { status == "error" }
    var importing: Bool { status == "syncing" || status == "pre-sync" }
}

/// What the person's scopes allow (to SHOW only what they may do; the server decides).
struct CalendarAbilities: Equatable, Sendable {
    var read = false
    var write = false
    /// Org-wide accounts (`calendar:accounts:admin`).
    var manageOrg = false

    static let none = CalendarAbilities()
}

/// Which occurrences of a recurring meeting a change applies to.
enum SeriesScope: String, CaseIterable, Sendable, Identifiable {
    case occurrence, following, series
    var id: String { rawValue }
}

/// The id and scope a change to a recurring meeting sends.
struct SeriesTarget: Equatable, Sendable {
    let eventId: String
    let scope: SeriesScope
    let occurrenceStart: String?
}

/// The fields a create or update sends (all of them on a create; what changed on an update).
struct EventWrite: Equatable, Sendable {
    var calendarId: String?
    var title: String?
    var description: String?
    var location: String?
    /// Timed: ISO instants. All day: `YYYY-MM-DD`, end exclusive.
    var start: String?
    var end: String?
    var allDay: Bool?
    var attendees: [String]?
    var recurrence: [String]?
    /// "google_meet" | "liaison_call" | "none".
    var conference: String?
    /// "all" when Google emails the guests.
    var sendUpdates: String?

    /// A stable text of the payload (the request key is kept per action and payload).
    var fingerprint: String {
        [calendarId, title, description, location, start, end, allDay.map { "\($0)" }, attendees?.joined(separator: ","),
         recurrence?.joined(separator: "\n"), conference, sendUpdates].map { $0 ?? "-" }.joined(separator: "\u{1F}")
    }
}

/// How a write ended: done, or parked for approval (nothing ran yet).
enum CalendarWriteResult: Equatable, Sendable {
    case done(eventId: String?)
    case pending
}

struct FreeSlot: Hashable, Identifiable, Sendable {
    let start: Date
    let end: Date
    var id: Date { start }
}

/// `find_free_slots`: the free times, and whose calendars it could not read.
struct FreeSlots: Equatable, Sendable {
    var slots: [FreeSlot]
    /// Attendees Google does not show as busy.
    var unknown: [String]
    /// The free/busy consent is missing: these times only count the person's own calendar.
    var consentNeeded: Bool
    /// The person has no Google account connected.
    var noAccount: Bool
}

struct AttendeeSuggestion: Hashable, Identifiable, Sendable {
    let email: String
    let name: String
    var id: String { email.lowercased() }
}

/// A realtime change for the calendar screens (`calendar:event|calendar|account`, or a resync).
enum CalendarChange: Equatable, Sendable {
    case events
    case lists
}

/// Why a calendar call failed: the core's failure, and the server's own words when it refused
/// (Google's message for "Google refused this change: …").
struct CalendarFailure: Error, Equatable, Sendable {
    let core: CoreFailure
    var message: String?

    init(_ core: CoreFailure, message: String? = nil) {
        self.core = core
        self.message = message
    }

    static let offline = CalendarFailure(.offline)
}

/// The calendar on one server.
@MainActor
protocol CalendarClient: AnyObject {
    /// What the person's scopes allow, as last read (`.none` before the first read).
    var abilities: CalendarAbilities { get }
    /// Reads them from the session's token.
    func loadAbilities() async -> CalendarAbilities
    /// The server's origin (connect and consent open its web pages in the system browser).
    var serverOrigin: String? { get }
    /// The person's own email (an attendee list starts without it).
    var meEmail: String? { get }
    /// The signed-in session (server, organization, person); nil when signed out. An Undo
    /// offer belongs to the session it was made in.
    var sessionKey: String? { get }

    func cachedAccounts() -> [CalendarAccount]?
    func accounts() async throws(CalendarFailure) -> [CalendarAccount]
    func cachedCalendars() -> [CalendarInfo]?
    func calendars() async throws(CalendarFailure) -> [CalendarInfo]
    /// The occurrences between two instants (series expanded, exceptions applied).
    func cachedOccurrences(from: Date, to: Date) -> [CalendarOccurrence]?
    func occurrences(from: Date, to: Date) async throws(CalendarFailure) -> [CalendarOccurrence]
    func cachedEvent(id: String) -> CalendarEvent?
    /// nil: the event is not visible any more.
    func event(id: String) async throws(CalendarFailure) -> CalendarEvent?

    func create(_ write: EventWrite, key: String) async throws(CalendarFailure) -> CalendarWriteResult
    func update(eventId: String, _ write: EventWrite, target: SeriesTarget?, key: String) async throws(CalendarFailure) -> CalendarWriteResult
    func delete(eventId: String, target: SeriesTarget?, notifyGuests: Bool, key: String) async throws(CalendarFailure) -> CalendarWriteResult
    func respond(eventId: String, _ response: RsvpResponse, target: SeriesTarget?, key: String) async throws(CalendarFailure) -> CalendarWriteResult
    func setSelected(calendarId: String, selected: Bool, key: String) async throws(CalendarFailure) -> CalendarWriteResult
    func retryImport(accountId: String, key: String) async throws(CalendarFailure)
    func freeSlots(attendees: [String], durationMinutes: Int, from: Date, to: Date) async throws(CalendarFailure) -> FreeSlots
    func searchPeople(_ text: String) async -> [AttendeeSuggestion]

    func changes() -> AsyncStream<CalendarChange>
}

/// ISO formats the calendar sends and reads.
enum CalendarFormat {
    nonisolated(unsafe) private static let withFraction: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    static func instant(_ text: String) -> Date? { ISO8601.parse(text) }
    /// `2026-03-29T09:00:00.000Z`, the form the web sends.
    static func iso(_ date: Date) -> String { withFraction.string(from: date) }
}
