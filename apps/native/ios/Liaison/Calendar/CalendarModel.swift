// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import SwiftUI
import Observation
@preconcurrency import LiaisonCore

/// The calendar's views. A phone shows the agenda (the web's phone tier); iPad the grids.
enum CalendarMode: String, CaseIterable, Hashable, Sendable {
    case agenda, month, week, day
}

/// What the calendar shows when it has no calendar to draw (web `calendarHomeState`).
enum CalendarHomeState: Equatable {
    case loading
    case ready
    /// No account visible: "Connect a Google account to see your calendar here."
    case connect
    case accountsFailed(String)
    /// An account's import failed or its access was revoked.
    case accountFailed(CalendarAccount)
    case importing
    /// Accounts are fine but no calendar is ticked for sync.
    case noneSelected
}

/// One day of the agenda: the occurrences that start on it, in start order.
struct AgendaDay: Identifiable, Equatable {
    let day: CalendarDay
    let occurrences: [CalendarOccurrence]
    var id: String { day.key }
}

/// The calendar home: the window around the focused day, its occurrences (cached first, then
/// fresh), the accounts and calendars, realtime refreshes, and drag-to-move on iPad.
@MainActor
@Observable
final class CalendarModel {
    let client: CalendarClient
    /// The device's calendar and zone (pinned in tests).
    let calendar: Calendar
    private let now: () -> Date

    var mode: CalendarMode
    /// The day the views centre on.
    private(set) var focus: CalendarDay

    private(set) var occurrences: [CalendarOccurrence] = []
    private(set) var calendars: [CalendarInfo] = []
    private(set) var accounts: [CalendarAccount] = []
    private(set) var accountsLoaded = false
    private(set) var accountsError: String?
    /// Events of the window have been read (from the cache or the server).
    private(set) var loaded = false
    /// The last fetch of the window failed (what shows may be out of date).
    private(set) var failure: CoreFailure?
    private(set) var loading = false
    /// The window's rows came from the device's cache and no fresh answer arrived yet.
    private(set) var fromCache = false
    var isOffline: Bool
    var toast: ToastMessage?
    /// A move the person must scope first (a recurring event dragged on iPad).
    var pendingMove: PendingMove?

    private var loadSeq = 0
    private var changesTask: Task<Void, Never>?
    private var refreshTask: Task<Void, Never>?
    private let keys = RequestKeys()

    struct PendingMove: Equatable, Identifiable {
        let occurrence: CalendarOccurrence
        let start: Date
        let end: Date
        /// The scopes offered (the core's `SeriesEdit.moveScopes`).
        var scopes: [SeriesScope] = SeriesScope.allCases
        var id: String { occurrence.id }
    }

    init(
        client: CalendarClient, mode: CalendarMode = .agenda, focus: CalendarDay? = nil, isOffline: Bool = false,
        calendar: Calendar = .autoupdatingCurrent, now: @escaping () -> Date = Date.init
    ) {
        self.client = client
        self.calendar = calendar
        self.now = now
        self.mode = mode
        self.focus = focus ?? CalendarDay(now(), in: calendar)
        self.isOffline = isOffline
        abilities = client.abilities
    }

    var today: CalendarDay { CalendarDay(now(), in: calendar) }
    /// The model's clock (pinned in tests and snapshots).
    var currentDate: Date { now() }
    private(set) var abilities: CalendarAbilities

    // ---- window --------------------------------------------------------------------

    /// The first day of the focused month.
    var monthStart: CalendarDay { CalendarDay(year: focus.year, month: focus.month, day: 1) }

    /// The first day of the week holding `day` (the locale's first weekday).
    func weekStart(_ day: CalendarDay) -> CalendarDay {
        let date = day.start(in: calendar)
        let weekday = calendar.component(.weekday, from: date)
        let back = (weekday - calendar.firstWeekday + 7) % 7
        return day.adding(days: -back, in: calendar)
    }

    /// The days the current view shows: the month's grid weeks, a week, or a day.
    var visibleRange: (first: CalendarDay, afterLast: CalendarDay) {
        switch mode {
        case .agenda, .month:
            let first = weekStart(monthStart)
            let nextMonth = monthStart.adding(days: 40, in: calendar)
            let end = weekStart(CalendarDay(year: nextMonth.year, month: nextMonth.month, day: 1)).adding(days: 7, in: calendar)
            return (first, end)
        case .week:
            let first = weekStart(focus)
            return (first, first.adding(days: 7, in: calendar))
        case .day:
            return (focus, focus.adding(days: 1, in: calendar))
        }
    }

    /// The month grid's weeks (iPad): each seven days.
    var monthWeeks: [[CalendarDay]] {
        let (first, end) = visibleRange
        var weeks: [[CalendarDay]] = []
        var day = first
        while day < end && weeks.count < 7 {
            weeks.append((0..<7).map { day.adding(days: $0, in: calendar) })
            day = day.adding(days: 7, in: calendar)
        }
        return weeks
    }

    /// The week's (or the day's) columns of the time grid.
    var gridDays: [CalendarDay] {
        let (first, end) = visibleRange
        var out: [CalendarDay] = []
        var day = first
        while day < end && out.count < 7 {
            out.append(day)
            day = day.adding(days: 1, in: calendar)
        }
        return out
    }

    /// The seven days of the agenda's strip: the focused day's week.
    var stripDays: [CalendarDay] {
        let first = weekStart(focus)
        return (0..<7).map { first.adding(days: $0, in: calendar) }
    }

    private var window: (Date, Date) {
        let (first, end) = visibleRange
        return (first.start(in: calendar), end.start(in: calendar))
    }

    // ---- what the views draw -------------------------------------------------------

    var selectedCalendarIds: Set<String> { Set(calendars.filter(\.selected).map(\.id)) }

    /// The occurrences of ticked calendars (a calendar list not loaded yet hides nothing).
    var visibleOccurrences: [CalendarOccurrence] {
        let selected = selectedCalendarIds
        guard !calendars.isEmpty else { return occurrences }
        return occurrences.filter { selected.contains($0.calendarId) }
    }

    /// The agenda: one entry per day of the focused month that holds something (empty days never listed).
    var agendaDays: [AgendaDay] {
        let first = monthStart
        let afterLast = CalendarDay(year: first.month == 12 ? first.year + 1 : first.year, month: first.month == 12 ? 1 : first.month + 1, day: 1)
        return CalendarCore.agenda(visibleOccurrences, zone: zone).filter { $0.day >= first && $0.day < afterLast }
    }

    private var zone: String { calendar.timeZone.identifier }

    /// The agenda for the focused week (the phone's week tab).
    var weekAgendaDays: [AgendaDay] {
        let first = weekStart(focus)
        let end = first.adding(days: 7, in: calendar)
        return CalendarCore.agenda(visibleOccurrences, zone: zone).filter { $0.day >= first && $0.day < end }
    }

    /// All day first, then by start, then by title (a stable order).
    static func order(_ a: CalendarOccurrence, _ b: CalendarOccurrence) -> Bool {
        if a.allDay != b.allDay { return a.allDay }
        if a.start != b.start { return a.start < b.start }
        return (a.title ?? "") < (b.title ?? "")
    }

    /// The occurrences touching `day` (a month cell, a grid column's all-day lane).
    func occurrences(on day: CalendarDay) -> [CalendarOccurrence] {
        CalendarCore.onDay(visibleOccurrences, day: day, zone: zone)
    }

    /// The calendar's colour of an occurrence (the event's own Google colour wins).
    func colorHex(_ occurrence: CalendarOccurrence) -> String? {
        if let id = occurrence.colorId, let own = CalendarColors.event[id] { return own }
        return calendars.first(where: { $0.id == occurrence.calendarId })?.color
    }

    /// What the home shows: the views once a calendar is ticked, else why there is none.
    var homeState: CalendarHomeState {
        if !calendars.isEmpty && !selectedCalendarIds.isEmpty { return .ready }
        if !accountsLoaded { return calendars.isEmpty && !loaded ? .loading : .ready }
        if accounts.isEmpty, let accountsError { return .accountsFailed(accountsError) }
        if accounts.isEmpty { return calendars.isEmpty ? .connect : .noneSelected }
        if let failed = accounts.first(where: { $0.failed || $0.needsReconnect }) { return .accountFailed(failed) }
        if accounts.contains(where: \.importing) { return .importing }
        return .noneSelected
    }

    /// A failed fetch with nothing to show is never "Nothing scheduled.".
    var showsLoadFailure: Bool { failure != nil && failure != .offline }

    // ---- navigation ----------------------------------------------------------------

    func goToday() { setFocus(today) }

    func go(_ step: Int) {
        switch mode {
        case .agenda, .month:
            let m = focus.month - 1 + step
            let year = focus.year + Int((Double(m) / 12).rounded(.down))
            let month = ((m % 12) + 12) % 12 + 1
            setFocus(CalendarDay(year: year, month: month, day: 1))
        case .week: setFocus(focus.adding(days: 7 * step, in: calendar))
        case .day: setFocus(focus.adding(days: step, in: calendar))
        }
    }

    func setFocus(_ day: CalendarDay) {
        let before = visibleRange
        focus = day
        if visibleRange != before { Task { await load() } }
    }

    func setMode(_ next: CalendarMode) {
        guard next != mode else { return }
        mode = next
        Task { await load() }
    }

    // ---- loading -------------------------------------------------------------------

    /// Cached window at once, then the server's; accounts and calendars beside it.
    func load() async {
        loadSeq += 1
        let seq = loadSeq
        let (from, to) = window
        if let cached = client.cachedOccurrences(from: from, to: to) {
            occurrences = cached
            loaded = true
            fromCache = true
        } else if !loaded || seq > 1 {
            // A window not seen before: nothing from the last one stays on screen.
            occurrences = []
            loaded = false
        }
        if calendars.isEmpty, let cached = client.cachedCalendars() { calendars = cached }
        if accounts.isEmpty, let cached = client.cachedAccounts() {
            accounts = cached
            accountsLoaded = true
        }
        loading = true
        abilities = await client.loadAbilities()
        let lists = Task { await self.loadLists() }
        do {
            let fresh = try await client.occurrences(from: from, to: to)
            guard seq == loadSeq else { await lists.value; return }
            occurrences = fresh
            failure = nil
            fromCache = false
            loaded = true
        } catch {
            guard seq == loadSeq else { await lists.value; return }
            failure = error.core
            if !loaded { loaded = true }
        }
        await lists.value
        if seq == loadSeq { loading = false }
    }

    func loadLists() async {
        do {
            calendars = try await client.calendars()
        } catch {
            // The calendars keep their last list; the window's own failure line covers it.
        }
        do {
            accounts = try await client.accounts()
            accountsError = nil
        } catch {
            accountsError = CalendarText.failure(error)
        }
        accountsLoaded = true
    }

    /// Realtime: an event, calendar or account change refetches the window once per burst
    /// (400 ms, as the web), keeping what shows meanwhile.
    func startChanges() {
        guard changesTask == nil else { return }
        let stream = client.changes()
        changesTask = Task { [weak self] in
            for await change in stream {
                self?.scheduleRefresh(lists: change == .lists)
            }
        }
    }

    func stopChanges() {
        changesTask?.cancel()
        changesTask = nil
        refreshTask?.cancel()
    }

    private func scheduleRefresh(lists: Bool) {
        refreshTask?.cancel()
        refreshTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled, let self else { return }
            await self.refresh(lists: lists)
        }
    }

    /// A quiet refetch: the rows on screen stay until the answer replaces them.
    func refresh(lists: Bool = false) async {
        let seq = loadSeq
        let (from, to) = window
        if lists { await loadLists() }
        do {
            let fresh = try await client.occurrences(from: from, to: to)
            guard seq == loadSeq else { return }
            occurrences = fresh
            failure = nil
            fromCache = false
            loaded = true
        } catch {
            guard seq == loadSeq else { return }
            failure = error.core
        }
    }

    // ---- writes (iPad drag) --------------------------------------------------------

    /// Retry of a failed account import ("Import restarted. Check back in a minute.").
    func retryImport(_ account: CalendarAccount) async {
        guard !isOffline else { toast = CalendarText.offlineToast(); return }
        let action = "retry:\(account.id)"
        do {
            try await client.retryImport(accountId: account.id, key: keys.key(action: action, payload: ""))
            keys.answered(action: action)
            toast = ToastMessage(text: String(localized: "calendar.retryQueued"))
            await loadLists()
        } catch {
            keys.failed(action, error.core)
            toast = ToastMessage(text: CalendarText.failure(error), systemImage: "exclamationmark.circle")
        }
    }

    /// A drop on the time grid: a recurring event (an occurrence already changed included)
    /// asks which occurrences first; All events on a changed occurrence only when its series
    /// row is known (the series then moves by the drag).
    func move(_ occurrence: CalendarOccurrence, toStart start: Date, end: Date) async {
        guard occurrence.editable, !occurrence.allDay else { return }
        guard start != occurrence.start || end != occurrence.end else { return }
        if occurrence.partOfSeries {
            var scopes = SeriesScope.allCases
            if occurrence.changedOccurrence {
                let event = await row(occurrence.eventId)
                let master = await row(occurrence.seriesEventId)
                scopes = event.map { CalendarCore.moveScopes($0, master: master) } ?? [.occurrence, .following]
            }
            pendingMove = PendingMove(occurrence: occurrence, start: start, end: end, scopes: scopes)
            return
        }
        await commitMove(occurrence, start: start, end: end, scope: nil)
    }

    /// An event's row: the cached one, else fetched.
    private func row(_ id: String?) async -> CalendarEvent? {
        guard let id else { return nil }
        if let cached = client.cachedEvent(id: id) { return cached }
        return try? await client.event(id: id)
    }

    func commitMove(_ occurrence: CalendarOccurrence, start: Date, end: Date, scope: SeriesScope?) async {
        pendingMove = nil
        guard !isOffline else { toast = CalendarText.offlineToast(); return }
        let resized = start == occurrence.start
        var write = EventWrite()
        write.start = CalendarFormat.iso(start)
        write.end = CalendarFormat.iso(end)
        write.allDay = false
        var target: SeriesTarget?
        if let scope, occurrence.partOfSeries {
            // A series' occurrence names its original start; a changed occurrence its own row.
            target = SeriesTarget(
                eventId: occurrence.eventId, scope: scope,
                occurrenceStart: scope == .series || occurrence.changedOccurrence ? nil : occurrence.occurrenceStart.apiValue)
            if scope == .series {
                // The core's `SeriesEdit.movedTimes`: the series' first occurrence moves by the drag
                // (from the series' row for a changed occurrence); nothing goes when it cannot.
                guard let event = await row(occurrence.eventId) else { return }
                var master: CalendarEvent?
                if occurrence.changedOccurrence { master = await row(occurrence.seriesEventId) }
                guard let moved = CalendarCore.movedTimes(event, occurrence: occurrence, start: start, end: end, scope: scope, master: master)
                else { return }
                write.start = moved.start
                write.end = moved.end
                write.allDay = moved.allDay
            }
        }
        // Optimistic: the block lands where it was dropped; the answer (or the echo) settles it.
        let before = occurrences
        if scope != .series {
            occurrences = occurrences.map { o in
                guard o.id == occurrence.id else { return o }
                var moved = CalendarOccurrence(
                    eventId: o.eventId, calendarId: o.calendarId, title: o.title, start: start, end: end, allDay: false,
                    startDay: CalendarDay(start, in: calendar), endDay: CalendarDay(end, in: calendar), colorId: o.colorId,
                    declined: o.declined, recurrenceComplex: o.recurrenceComplex, recurring: o.recurring,
                    occurrenceStart: o.occurrenceStart, editable: o.editable)
                moved.changedOccurrence = o.changedOccurrence
                moved.seriesEventId = o.seriesEventId
                return moved
            }
        }
        let action = "move:\(occurrence.id)"
        do {
            let result = try await client.update(
                eventId: occurrence.eventId, write, target: target, key: keys.key(action: action, payload: "\(scope?.rawValue ?? "")|\(write.fingerprint)"))
            keys.answered(action: action)
            switch result {
            case .done:
                toast = ToastMessage(text: String(localized: resized ? "calendar.eventResized" : "calendar.eventMoved"))
            case .pending:
                occurrences = before
                toast = ToastMessage(text: String(localized: "native.agent.waitingForApproval"), systemImage: "hourglass")
            }
            await refresh()
        } catch {
            keys.failed(action, error.core)
            occurrences = before
            toast = ToastMessage(
                text: String(format: String(localized: "calendar.moveFailed"), CalendarText.failure(error)),
                systemImage: "exclamationmark.circle")
        }
    }

    /// Undo of a delete (the event screen hands it over as it closes): the event is created again.
    func undo(_ offer: UndoOffer) async {
        // Only this session's offer, within its 8 s: never the old event through another account.
        guard offer.usable(session: client.sessionKey, now: now()) else { return }
        guard !isOffline else { toast = CalendarText.offlineToast(); return }
        let action = "undo:\(offer.id)"
        do {
            _ = try await client.create(offer.write, key: keys.key(action: action, payload: offer.write.fingerprint))
            keys.answered(action: action)
            await refresh()
        } catch {
            keys.failed(action, error.core)
            toast = ToastMessage(text: CalendarText.failure(error), systemImage: "exclamationmark.circle")
        }
    }
}

/// Google's event colours (colorId 1-11), as the web draws them.
enum CalendarColors {
    static let event: [String: String] = [
        "1": "#7986cb", "2": "#33b679", "3": "#8e24aa", "4": "#e67c73", "5": "#f6bf26", "6": "#f4511e",
        "7": "#039be5", "8": "#616161", "9": "#3f51b5", "10": "#0b8043", "11": "#d50000",
    ]
}

/// Copy the calendar screens build.
enum CalendarText {
    /// A failure as one line ("Google refused this change: …" when the server said why).
    static func failure(_ error: CalendarFailure) -> String {
        switch error.core {
        case .offline: return String(localized: "kernel.cannotReachTheServer")
        case .rejected:
            guard let message = error.message, !message.isEmpty else { return String(localized: "native.calendar.failed") }
            return String(format: String(localized: "calendar.pushRejected"), message)
        default: return String(localized: "native.calendar.failed")
        }
    }

    static func offlineToast() -> ToastMessage {
        ToastMessage(text: String(localized: "native.calendar.offline"), systemImage: "icloud.slash")
    }
}

extension CalendarText {
    static func scopeKey(_ scope: SeriesScope) -> LocalizedStringKey {
        switch scope {
        case .occurrence: "native.calendar.scopeOccurrence"
        case .following: "native.calendar.scopeFollowing"
        case .series: "native.calendar.scopeSeries"
        }
    }

    static func rsvpKey(_ response: RsvpResponse) -> LocalizedStringKey {
        switch response {
        case .accepted: "native.calendar.rsvpYes"
        case .tentative: "native.calendar.rsvpMaybe"
        case .declined: "native.calendar.rsvpNo"
        }
    }

    /// `none` / `daily` / `weekly` / `monthly` / `yearly` -> its label key.
    static func repeatKeyName(_ freq: String) -> String {
        "native.calendar.repeat\(freq.prefix(1).uppercased())\(freq.dropFirst())"
    }

    static func repeatKey(_ freq: String) -> LocalizedStringKey { LocalizedStringKey(repeatKeyName(freq)) }
}
