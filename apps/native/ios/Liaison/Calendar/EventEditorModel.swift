// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// The repeat rule the editor shows (web `RepeatRule`): none, daily, weekly (on weekdays),
/// monthly, yearly; every N; ends never, on a date, or after N times.
struct RepeatDraft: Equatable {
    enum Freq: String, CaseIterable, Identifiable { case none, daily, weekly, monthly, yearly; var id: String { rawValue } }
    enum End: Equatable { case never, until(CalendarDay), count(Int) }

    var freq: Freq = .none
    var interval = 1
    /// Weekly: "MO".."SU".
    var byDay: [String] = []
    var end: End = .never

    static var weekdays: [String] { RepeatRule.companion.WEEKDAY_CODES }
    static let none = RepeatDraft()

    /// The core's rule for this draft.
    var core: RepeatRule {
        let f: RepeatFreq = switch freq {
        case .none: RepeatFreq.none
        case .daily: RepeatFreq.daily
        case .weekly: RepeatFreq.weekly
        case .monthly: RepeatFreq.monthly
        case .yearly: RepeatFreq.yearly
        }
        let e: any RepeatEnd = switch end {
        case .never: RepeatEndNever.shared
        case .until(let day): RepeatEndUntil(date: day.core)
        case .count(let n): RepeatEndCount(count: Int32(n))
        }
        return RepeatRule(freq: f, interval: Int32(interval), byDay: byDay, end: e)
    }

    init(freq: Freq = .none, interval: Int = 1, byDay: [String] = [], end: End = .never) {
        self.freq = freq
        self.interval = interval
        self.byDay = byDay
        self.end = end
    }

    init(_ rule: RepeatRule) {
        freq = switch rule.freq {
        case .daily: .daily
        case .weekly: .weekly
        case .monthly: .monthly
        case .yearly: .yearly
        default: .none
        }
        interval = Int(rule.interval)
        byDay = rule.byDay
        switch onEnum(of: rule.end) {
        case .never: end = .never
        case .until(let u): end = .until(CalendarDay(u.date))
        case .count(let c): end = .count(Int(c.count))
        }
    }

    /// The rule of a recurrence list (the core's `RepeatRule.parse`): `.none` for none, nil when this editor cannot show it.
    /// A UTC end reads as the day it falls on in the series' `zone`.
    static func parse(_ recurrence: [String], zone: String) -> RepeatDraft? {
        RepeatRule.companion.parse(recurrence: recurrence, zone: zone).map(RepeatDraft.init)
    }

    /// The RRULE line (nil for no repeat). An end date covers that whole day in the series' `zone`.
    func build(allDay: Bool, zone: String) -> [String]? { core.build(allDay: allDay, zone: zone) }

    /// The other lines of a recurrence (EXDATE, RDATE) an edit of the rule keeps.
    static func withRule(_ recurrence: [String], _ rule: [String]?) -> [String] {
        RepeatRule.companion.withRule(recurrence: recurrence, rule: rule)
    }
}

/// Why a form cannot be saved.
enum EventFormError: String, Equatable {
    case titleRequired = "calendar.titleRequired"
    case endBeforeStart = "calendar.endBeforeStart"
}

/// "Find a time": the free slots for the guests over the next week.
enum FindTimeState: Equatable {
    case idle, loading
    case loaded(FreeSlots)
    case failed(String)
}

/// Create or edit an event: the form, its checks, the scope question of a recurring meeting,
/// one save at a time with a request key kept until the save has an answer.
@MainActor
@Observable
final class EventEditorModel {
    let client: CalendarClient
    let calendar: Calendar
    /// nil: a new event.
    let linkId: String?
    private let now: () -> Date

    // The form.
    var title = ""
    var details = ""
    var location = ""
    var allDay = false {
        didSet { if allDay != oldValue { allDayChanged(allDay) } }
    }
    var start: Date
    var end: Date
    var startDay: CalendarDay
    /// The LAST day shown (inclusive).
    var endDay: CalendarDay
    var calendarId = ""
    var meet = false
    var liaisonCall = false
    var repeatRule = RepeatDraft.none {
        didSet { if repeatRule != oldValue { repeatChanged = true } }
    }
    private(set) var repeatChanged = false
    /// Every guest a save sends, the account's own entry included (the server replaces the
    /// whole list: leaving it out would remove the organizer and their answer).
    var attendees: [String] = []
    /// The account's own entry, kept in `attendees` but not listed on screen.
    private(set) var ownEmails: Set<String> = []
    private(set) var attendeesChanged = false
    /// "Send invitations" as the person set it; nil: the default (the core's `GuestUpdates`).
    var sendInvitations: Bool?
    var attendeeText = ""
    private(set) var suggestions: [AttendeeSuggestion] = []
    var attendeeError: String?

    // State.
    private(set) var original: CalendarEvent?
    private(set) var occurrence: CalendarPoint?
    private(set) var loaded: Bool
    private(set) var gone = false
    private(set) var loadFailure: CoreFailure?
    /// The series' rule cannot be shown: it is kept as it is.
    private(set) var ruleKept = false
    private(set) var calendars: [CalendarInfo] = []
    private(set) var saving = false
    var formError: EventFormError?
    var saveError: String?
    var askScope = false
    var isOffline: Bool
    /// Saved (or parked for approval): the screen closes and says so.
    private(set) var savedMessage: String?
    var findTime: FindTimeState = .idle

    private let keys = RequestKeys()
    private var searchTask: Task<Void, Never>?

    init(
        client: CalendarClient, linkId: String?, defaultStart: Date? = nil, defaultAllDay: Bool = false, isOffline: Bool,
        calendar: Calendar = .autoupdatingCurrent, now: @escaping () -> Date = Date.init
    ) {
        self.client = client
        self.linkId = linkId
        self.isOffline = isOffline
        self.calendar = calendar
        self.now = now
        let s = defaultStart ?? Self.nextHalfHour(now(), calendar: calendar)
        start = s
        end = s.addingTimeInterval(30 * 60)
        startDay = CalendarDay(s, in: calendar)
        endDay = CalendarDay(s, in: calendar)
        loaded = linkId == nil
        calendars = client.cachedCalendars() ?? []
        if linkId == nil {
            calendarId = Self.defaultCalendar(calendars)
            if defaultAllDay { allDay = true }
        } else if let link = linkId {
            let parsed = CalendarLinks.parse(link)
            occurrence = parsed.occurrence
            if let cached = client.cachedEvent(id: parsed.eventId) { fill(cached) }
        }
    }

    var isNew: Bool { linkId == nil }

    /// The guests listed on screen (the account's own entry stays in the list sent, unlisted).
    var shownAttendees: [String] { attendees.filter { !ownEmails.contains($0.lowercased()) } }

    /// The toggle as shown: the person's choice, else on only when the guest list changed
    /// (a new event's guests, a guest added or removed). A typo fixed emails nobody.
    var invitesOn: Bool {
        sendInvitations ?? GuestUpdates.shared.initial(attendeesChanged: isNew || attendeesChanged, attendees: attendees)
    }

    /// Whether this save emails the guests (`sendUpdates: "all"`).
    var notifiesGuests: Bool {
        GuestUpdates.shared.notify(
            choice: sendInvitations.map { KotlinBoolean(bool: $0) }, attendeesChanged: isNew || attendeesChanged, attendees: attendees)
    }

    /// The zone a rule is read and written in: an existing series' own zone, else the form's (the device's).
    var ruleZone: String {
        let form = calendar.timeZone.identifier
        guard let original else { return form }
        return SeriesEdit.shared.ruleZone(event: original.core, fallback: form)
    }
    var writableCalendars: [CalendarInfo] { calendars.filter { $0.selected && $0.writable } }

    var series: SeriesContext? {
        guard let original else { return nil }
        if original.recurringEventId != nil { return .exception }
        guard original.isRecurringMaster, let at = occurrence ?? original.start else { return nil }
        return .master(occurrence: at)
    }

    /// Only the organizer may change the guest list (and only when Google applies it).
    var guestsEditable: Bool {
        guard let original else { return true }
        return original.attendeesEditable && original.organizedByMe
    }

    /// The repeat controls show on a new event and on a series (not on one edited occurrence).
    var showsRepeat: Bool { original == nil || original?.isRecurringMaster == true }

    /// The next half hour (the core's `EventForm.nextHalfHour`: a new event starts on the grid, not at 14:57).
    static func nextHalfHour(_ now: Date, calendar: Calendar) -> Date {
        CalendarCore.nextHalfHour(now, zone: calendar.timeZone.identifier)
    }

    static func defaultCalendar(_ calendars: [CalendarInfo]) -> String {
        calendars.first(where: { $0.selected && $0.writable })?.id ?? calendars.first?.id ?? ""
    }

    // ---- loading ---------------------------------------------------------------------

    func load() async {
        if calendars.isEmpty || isNew {
            if let fresh = try? await client.calendars() {
                calendars = fresh
                if isNew && (calendarId.isEmpty || !fresh.contains { $0.id == calendarId }) { calendarId = Self.defaultCalendar(fresh) }
            }
        }
        guard let linkId else { return }
        let eventId = CalendarLinks.parse(linkId).eventId
        do {
            if let fresh = try await client.event(id: eventId) {
                // Never overwrite what the person is typing: fill only the first time.
                if original == nil { fill(fresh) } else { original = fresh }
            } else {
                gone = true
            }
            loadFailure = nil
        } catch {
            loadFailure = error.core
        }
        loaded = true
    }

    private func fill(_ event: CalendarEvent) {
        original = event
        let shown: CalendarEvent
        if case .master(let at)? = series { shown = EventModel.occurrenceView(event, at: at) } else { shown = event }
        title = shown.title ?? ""
        details = shown.description ?? ""
        location = shown.location ?? ""
        calendarId = shown.calendarId
        meet = shown.meetLink != nil
        attendees = shown.attendees.map(\.email)
        ownEmails = Set(shown.attendees.filter(\.isSelf).map { $0.email.lowercased() })
        if shown.allDay, let first = shown.start?.date.flatMap(CalendarDay.init(key:)) {
            let afterLast = shown.end?.date.flatMap(CalendarDay.init(key:)) ?? first.adding(days: 1, in: calendar)
            allDay = true
            startDay = first
            endDay = max(first, afterLast.adding(days: -1, in: calendar))
            start = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: first.start(in: calendar)) ?? first.start(in: calendar)
            end = start.addingTimeInterval(30 * 60)
        } else if let s = shown.start?.dateTime.flatMap(CalendarFormat.instant) {
            start = s
            end = shown.end?.dateTime.flatMap(CalendarFormat.instant) ?? s.addingTimeInterval(30 * 60)
            startDay = CalendarDay(s, in: calendar)
            endDay = CalendarDay(end, in: calendar)
        }
        if let rule = RepeatDraft.parse(event.recurrence, zone: ruleZone) {
            repeatRule = rule
            ruleKept = false
        } else {
            ruleKept = true
        }
        repeatChanged = false
        attendeesChanged = false
        loaded = true
    }

    /// Ticking All day keeps the day the event was on; unticking keeps the times or 09:00-09:30.
    private func allDayChanged(_ on: Bool) {
        if on {
            startDay = CalendarDay(start, in: calendar)
            endDay = max(startDay, CalendarDay(end, in: calendar))
        } else {
            let base = startDay.start(in: calendar)
            let h = calendar.component(.hour, from: start), m = calendar.component(.minute, from: start)
            start = calendar.date(bySettingHour: h == 0 && m == 0 ? 9 : h, minute: m, second: 0, of: base) ?? base
            if end <= start { end = start.addingTimeInterval(30 * 60) }
        }
    }

    // ---- attendees -------------------------------------------------------------------

    func searchAttendees(_ text: String) {
        attendeeText = text
        searchTask?.cancel()
        let q = text.trimmingCharacters(in: .whitespaces)
        guard q.count >= 1 else { suggestions = []; return }
        searchTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled, let self else { return }
            let found = await self.client.searchPeople(q)
            guard !Task.isCancelled else { return }
            let taken = Set(self.attendees.map { $0.lowercased() })
            self.suggestions = found.filter { !taken.contains($0.email.lowercased()) }
        }
    }

    /// Adds a typed email (comma-separated works too) or a suggestion.
    func addAttendees(_ text: String) {
        // The core's `Attendees.add`: nothing is added while one of the typed addresses is invalid.
        let (list, invalid) = CalendarCore.addAttendees(attendees, typed: text)
        if let invalid {
            attendeeError = String(format: String(localized: "calendar.attendeeInvalid"), invalid)
            return
        }
        attendeeError = nil
        if list != attendees {
            attendees = list
            attendeesChanged = true
        }
        attendeeText = ""
        suggestions = []
    }

    func removeAttendee(_ email: String) {
        attendees.removeAll { $0 == email }
        attendeesChanged = true
    }


    // ---- find a time -----------------------------------------------------------------

    var durationMinutes: Int { max(15, Int(end.timeIntervalSince(start) / 60)) }

    func findTimes() async {
        guard !isOffline else { findTime = .failed(String(localized: "native.calendar.offline")); return }
        findTime = .loading
        let from = now()
        do {
            let slots = try await client.freeSlots(
                attendees: shownAttendees, durationMinutes: durationMinutes, from: from, to: from.addingTimeInterval(7 * 86_400))
            findTime = .loaded(slots)
        } catch {
            findTime = .failed(String(format: String(localized: "calendar.findTimeError"), CalendarText.failure(error)))
        }
    }

    func pick(_ slot: FreeSlot) {
        allDay = false
        start = slot.start
        end = slot.end
        findTime = .idle
    }

    // ---- saving ----------------------------------------------------------------------

    func validate() -> EventFormError? {
        if title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .titleRequired }
        if allDay { return endDay < startDay ? .endBeforeStart : nil }
        return end <= start ? .endBeforeStart : nil
    }

    /// The start / end / allDay a save sends: dates for all day (exclusive end), instants otherwise.
    var times: (start: String, end: String, allDay: Bool) {
        if allDay { return (startDay.key, endDay.adding(days: 1, in: calendar).key, true) }
        return (CalendarFormat.iso(start), CalendarFormat.iso(end), false)
    }

    /// Save pressed: checks, then the scope question for a recurring meeting.
    func save() async {
        formError = validate()
        guard formError == nil, !saving else { return }
        if !isNew, series != nil {
            askScope = true
            return
        }
        await commit(scope: nil)
    }

    func commit(scope: SeriesScope?) async {
        askScope = false
        guard !saving else { return }
        guard !isOffline else { saveError = String(localized: "native.calendar.offline"); return }
        saving = true
        saveError = nil
        defer { saving = false }
        let write = isNew ? createWrite() : updateWrite(scope: scope)
        let action = isNew ? "create" : "update"
        do {
            let result: CalendarWriteResult
            let key = keys.key(action: action, payload: "\(scope?.rawValue ?? "")|\(write.fingerprint)")
            if isNew {
                result = try await client.create(write, key: key)
            } else {
                guard let original else { return }
                result = try await client.update(eventId: original.eventId, write, target: target(original, scope), key: key)
            }
            keys.answered(action: action)
            savedMessage = result == .pending
                ? String(localized: "native.agent.waitingForApprovalLong")
                : String(localized: isNew ? "native.calendar.created" : "native.calendar.saved")
        } catch {
            keys.failed(action, error.core)
            saveError = CalendarText.failure(error)
        }
    }

    private func target(_ event: CalendarEvent, _ scope: SeriesScope?) -> SeriesTarget? {
        guard let scope else { return nil }
        switch series {
        case nil: return nil
        case .exception?: return SeriesTarget(eventId: event.eventId, scope: scope, occurrenceStart: nil)
        case .master(let at)?:
            return SeriesTarget(eventId: event.eventId, scope: scope, occurrenceStart: scope == .series ? nil : at.apiValue)
        }
    }

    func createWrite() -> EventWrite {
        var w = EventWrite()
        let t = times
        w.calendarId = calendarId
        w.title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        w.description = details
        w.location = location
        w.start = t.start
        w.end = t.end
        w.allDay = t.allDay
        w.recurrence = repeatRule.build(allDay: allDay, zone: ruleZone)
        if !attendees.isEmpty {
            w.attendees = attendees
            if notifiesGuests { w.sendUpdates = "all" }
        }
        if liaisonCall { w.conference = "liaison_call" } else if meet { w.conference = "google_meet" }
        return w
    }

    func updateWrite(scope: SeriesScope?) -> EventWrite {
        var w = EventWrite()
        w.title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        w.description = details
        w.location = location
        // The core's `SeriesEdit.saveTimes`: the whole series moves by what the form moved the
        // occurrence it was opened at; an occurrence already changed sends no times then (they
        // would become the series' first occurrence, every earlier one gone).
        if let t = CalendarCore.saveTimes(original, occurrence: occurrence, scope: scope, times: times) {
            w.start = t.start
            w.end = t.end
            w.allDay = t.allDay
        }
        if repeatChanged, !ruleKept, scope != .occurrence {
            w.recurrence = RepeatDraft.withRule(original?.recurrence ?? [], repeatRule.build(allDay: allDay, zone: ruleZone))
        }
        if attendeesChanged, guestsEditable { w.attendees = attendees }
        let hadMeet = original?.meetLink != nil
        if meet != hadMeet { w.conference = meet ? "google_meet" : "none" }
        if notifiesGuests { w.sendUpdates = "all" }
        return w
    }
}
