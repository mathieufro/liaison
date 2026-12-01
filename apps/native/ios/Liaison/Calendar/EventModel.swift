// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// How an event belongs to a recurring meeting, from the link that opened it.
enum SeriesContext: Equatable {
    /// The series itself, opened at one of its occurrences (its original start).
    case master(occurrence: CalendarPoint)
    /// An occurrence already edited, with its own row.
    case exception
}

/// What a change to a recurring meeting must ask first.
enum ScopeQuestion: Equatable, Identifiable {
    case rsvp(RsvpResponse)
    case delete
    var id: String {
        switch self {
        case .rsvp(let r): "rsvp-\(r.rawValue)"
        case .delete: "delete"
        }
    }
}

/// An offer to put a deleted event back, shown by the calendar underneath for 8 s. It belongs
/// to the session it was made in (server, organization, person) and to its 8 s: an Undo never
/// creates the old event through another account, and never minutes later.
struct UndoOffer: Identifiable, Equatable {
    static let lifetime: TimeInterval = 8

    let id = UUID()
    let text: String
    let write: EventWrite
    /// The session the event was deleted in (`CalendarClient.sessionKey`).
    let session: String
    let createdAt: Date

    /// Still offered: the same session, and younger than 8 s.
    func usable(session current: String?, now: Date) -> Bool {
        guard let current, current == session else { return false }
        let age = now.timeIntervalSince(createdAt)
        return age >= 0 && age < Self.lifetime
    }
}

/// Hands an Undo from the event screen (which closes) to the calendar it returns to.
@MainActor
@Observable
final class CalendarNotices {
    static let shared = CalendarNotices()
    private(set) var undo: UndoOffer?
    /// "Event saved" from the editor as it closes.
    var saved: String?

    func offer(_ offer: UndoOffer?) { undo = offer }

    /// The offer to show for `session` at `now`: none from another session or past its 8 s.
    func undo(for session: String?, now: Date) -> UndoOffer? {
        guard let undo, undo.usable(session: session, now: now) else { return nil }
        return undo
    }

    /// Taken (Undo pressed) or expired: gone if it is still this one.
    func clear(_ id: UUID? = nil) {
        if id == nil || undo?.id == id { undo = nil }
    }

    /// Sign-out, server switch: nothing of the old session stays offered.
    func reset() {
        undo = nil
        saved = nil
    }
}

/// One event: cached at once, then fresh; RSVP, delete (with Undo for a one-off event); the
/// scope question for a recurring meeting. Writes keep one request key per action until answered.
@MainActor
@Observable
final class EventModel {
    let client: CalendarClient
    let eventId: String
    /// The occurrence a series was opened at.
    let occurrence: CalendarPoint?
    let calendar: Calendar

    private(set) var event: CalendarEvent?
    private(set) var loaded = false
    /// The event is not visible any more (deleted, or no longer shared).
    private(set) var gone = false
    private(set) var failure: CoreFailure?
    private(set) var busy = false
    private(set) var abilities: CalendarAbilities
    var isOffline: Bool
    var question: ScopeQuestion?
    var confirmDelete = false
    /// "Email the guests that it is cancelled": off unless the person ticks it (web, Android).
    var notifyGuests = false
    var toast: ToastMessage?
    /// Set when the screen should close (after a delete).
    private(set) var closed = false
    private let keys = RequestKeys()

    private let now: () -> Date

    init(
        client: CalendarClient, linkId: String, isOffline: Bool, calendar: Calendar = .autoupdatingCurrent,
        now: @escaping () -> Date = Date.init
    ) {
        self.now = now
        self.client = client
        let parsed = CalendarLinks.parse(linkId)
        eventId = parsed.eventId
        occurrence = parsed.occurrence
        self.isOffline = isOffline
        self.calendar = calendar
        abilities = client.abilities
        if let cached = client.cachedEvent(id: parsed.eventId) {
            event = cached
            loaded = true
        }
    }

    var series: SeriesContext? {
        guard let event else { return nil }
        if event.recurringEventId != nil { return .exception }
        guard event.isRecurringMaster else { return nil }
        guard let at = occurrence ?? event.start else { return nil }
        return .master(occurrence: at)
    }

    /// The event as shown: a series at the occurrence it was opened at.
    var shown: CalendarEvent? {
        guard let event else { return nil }
        if case .master(let at)? = series { return Self.occurrenceView(event, at: at) }
        return event
    }

    var calendarInfo: CalendarInfo? { client.cachedCalendars()?.first { $0.id == event?.calendarId } }

    /// The person may change it: a writable calendar, and the organizer when it has guests.
    var canEdit: Bool {
        guard let event, abilities.write else { return false }
        return (calendarInfo?.writable ?? true) && event.organizedByMe
    }

    var canDelete: Bool { canEdit }

    func load() async {
        abilities = await client.loadAbilities()
        do {
            let fresh = try await client.event(id: eventId)
            if let fresh {
                event = fresh
                gone = false
            } else {
                gone = true
            }
            failure = nil
        } catch {
            failure = error.core
            if case .rejected(let status, _) = error.core, status == 404 || status == 403 { gone = true }
        }
        loaded = true
    }

    // ---- RSVP ------------------------------------------------------------------------

    func answer(_ response: RsvpResponse) async {
        if series != nil { question = .rsvp(response); return }
        await answer(response, scope: nil)
    }

    func answer(_ response: RsvpResponse, scope: SeriesScope?) async {
        question = nil
        guard let event, !busy else { return }
        guard !isOffline else { toast = CalendarText.offlineToast(); return }
        busy = true
        defer { busy = false }
        let target = scope.flatMap { self.target(event, $0) }
        let action = "rsvp"
        do {
            let result = try await client.respond(
                eventId: target?.eventId ?? event.eventId, response, target: target,
                key: keys.key(action: action, payload: "\(response.rawValue)|\(scope?.rawValue ?? "")"))
            keys.answered(action: action)
            if result == .pending {
                toast = ToastMessage(text: String(localized: "native.agent.waitingForApproval"), systemImage: "hourglass")
            }
            await load()
        } catch {
            keys.failed(action, error.core)
            toast = ToastMessage(text: CalendarText.failure(error), systemImage: "exclamationmark.circle")
        }
    }

    // ---- delete ----------------------------------------------------------------------

    func askDelete() {
        if series != nil { question = .delete } else { confirmDelete = true }
    }

    func delete(scope: SeriesScope?) async {
        question = nil
        confirmDelete = false
        guard let event, let shown, !busy else { return }
        guard !isOffline else { toast = CalendarText.offlineToast(); return }
        busy = true
        defer { busy = false }
        let target = scope.flatMap { self.target(event, $0) }
        let notify = notifyGuests && !event.attendees.isEmpty
        let action = "delete"
        do {
            let result = try await client.delete(
                eventId: target?.eventId ?? event.eventId, target: target, notifyGuests: notify,
                key: keys.key(action: action, payload: "\(scope?.rawValue ?? "")|\(notify)"))
            keys.answered(action: action)
            if result == .pending {
                toast = ToastMessage(text: String(localized: "native.agent.waitingForApproval"), systemImage: "hourglass")
                return
            }
            // Undo puts a deleted one-off event back (a cancelled occurrence comes back with the series).
            if series == nil, let session = client.sessionKey {
                CalendarNotices.shared.offer(UndoOffer(
                    text: String(localized: "calendar.eventDeleted"), write: Self.recreate(shown), session: session, createdAt: now()))
            } else {
                CalendarNotices.shared.offer(nil)
            }
            closed = true
        } catch {
            keys.failed(action, error.core)
            toast = ToastMessage(text: CalendarText.failure(error), systemImage: "exclamationmark.circle")
        }
    }

    /// The create that puts a deleted event back as it was (its guests, its times, its calendar).
    static func recreate(_ e: CalendarEvent) -> EventWrite {
        var w = EventWrite()
        w.calendarId = e.calendarId
        w.title = e.title ?? ""
        w.description = e.description ?? ""
        w.location = e.location ?? ""
        w.allDay = e.allDay
        w.start = e.allDay ? e.start?.date : e.start?.apiValue
        w.end = e.allDay ? e.end?.date : e.end?.apiValue
        if !e.attendees.isEmpty { w.attendees = e.attendees.map(\.email) }
        return w
    }

    // ---- series ----------------------------------------------------------------------

    /// The id and scope fields a change to a recurring meeting sends (web `scopeTarget`).
    func target(_ event: CalendarEvent, _ scope: SeriesScope) -> SeriesTarget? {
        switch series {
        case nil: return nil
        case .exception?: return SeriesTarget(eventId: event.eventId, scope: scope, occurrenceStart: nil)
        case .master(let at)?:
            return SeriesTarget(eventId: event.eventId, scope: scope, occurrenceStart: scope == .series ? nil : at.apiValue)
        }
    }

    /// The series shown at one occurrence (the core's `SeriesEdit.occurrenceView`).
    static func occurrenceView(_ master: CalendarEvent, at occurrence: CalendarPoint) -> CalendarEvent {
        CalendarCore.occurrenceView(master, at: occurrence)
    }

    // ---- display ---------------------------------------------------------------------

    /// "Tuesday 1 December, 14:00 – 15:00", or the days of an all-day event; device zone.
    func whenText(_ e: CalendarEvent) -> String {
        var day = Date.FormatStyle(timeZone: calendar.timeZone).weekday(.wide).day().month(.wide).year()
        day.calendar = calendar
        if e.allDay {
            guard let first = e.start?.date.flatMap(CalendarDay.init(key:)) else { return String(localized: "calendar.allDay") }
            let last = (e.end?.date.flatMap(CalendarDay.init(key:)) ?? first.adding(days: 1, in: calendar)).adding(days: -1, in: calendar)
            let a = first.start(in: calendar).formatted(day)
            let span = last > first ? "\(a) – \(last.start(in: calendar).formatted(day))" : a
            return "\(span) · \(String(localized: "calendar.allDay"))"
        }
        guard let s = e.start?.dateTime.flatMap(CalendarFormat.instant), let en = e.end?.dateTime.flatMap(CalendarFormat.instant) else { return "" }
        var time = Date.FormatStyle(timeZone: calendar.timeZone).hour().minute()
        time.calendar = calendar
        if CalendarDay(s, in: calendar) == CalendarDay(en, in: calendar) {
            return "\(s.formatted(day)), \(s.formatted(time)) – \(en.formatted(time))"
        }
        return "\(s.formatted(day)), \(s.formatted(time)) – \(en.formatted(day)), \(en.formatted(time))"
    }

    /// "Times are in your zone (Europe/Paris). This event's zone: America/New_York." when they differ.
    func zoneNote(_ e: CalendarEvent) -> String? {
        guard !e.allDay, let zone = e.start?.timeZone, !zone.isEmpty, zone != calendar.timeZone.identifier else { return nil }
        return String(format: String(localized: "calendar.eventZoneNote"), calendar.timeZone.identifier, zone)
    }
}
