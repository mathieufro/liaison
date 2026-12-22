// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// The calendar on the Kotlin core (`CalendarClient`: the `/api/app-tools/calendar/*` routes, the
/// person's scopes and approvals, `CalendarViews.expand` for series, `CalendarChange` for the
/// realtime frames). Each window's rows, each event, the calendars and accounts are kept in the
/// core's offline cache (entity rows, wiped with the session), so the calendar reads offline.
@MainActor
final class LiveCalendarClient: CalendarClient {
    private let connection: ServerConnection
    private let core: LiaisonCore.CalendarClient
    private var subscribers: [UUID: AsyncStream<CalendarChange>.Continuation] = [:]
    private var eventsTask: Task<Void, Never>?
    private(set) var abilities = CalendarAbilities.none
    /// The device's calendar and zone: times are shown and grids drawn in it.
    private let calendar = Calendar.autoupdatingCurrent

    init(connection: ServerConnection) {
        self.connection = connection
        core = LiaisonCore.CalendarClient(api: connection.api)
    }

    deinit { eventsTask?.cancel() }

    private var scope: SessionScope? { connection.sessionScope.value }
    var serverOrigin: String? { connection.origin.origin }
    var meEmail: String? { nil }
    var sessionKey: String? { scope.map { "\($0.server.origin)|\($0.orgId)|\($0.userId)" } }
    private var zone: String { calendar.timeZone.identifier }

    func loadAbilities() async -> CalendarAbilities {
        guard let p = try? await core.permissions() else { return abilities }
        abilities = CalendarAbilities(read: p.read, write: p.write, manageOrg: p.manageOrgAccounts)
        return abilities
    }

    // ---- realtime ------------------------------------------------------------------

    func attach(_ opened: RealtimeSession?) {
        eventsTask?.cancel()
        guard let opened else { return }
        eventsTask = Task { [weak self] in
            for await event in opened.events { self?.handle(event) }
        }
    }

    func detach() {
        eventsTask?.cancel()
        eventsTask = nil
    }

    func changes() -> AsyncStream<CalendarChange> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<CalendarChange>.makeStream(bufferingPolicy: .bufferingNewest(16))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.subscribers[id] = nil }
        }
        return stream
    }

    private func handle(_ event: RealtimeEvent) {
        guard let change = LiaisonCore.CalendarChangeCompanion.shared.of(event: event) else { return }
        let mine: CalendarChange
        switch onEnum(of: change) {
        case .eventChanged(let e):
            if let id = e.eventId { forget(kind: Self.eventKind, id: id) }
            mine = .events
        case .lists: mine = .lists
        case .resync: mine = .lists
        }
        for continuation in subscribers.values { continuation.yield(mine) }
    }

    // ---- cache ---------------------------------------------------------------------

    private static let windowKind = "calendar-window"
    private static let eventKind = "calendar-event"
    private static let calendarsKind = "calendar-calendars"
    private static let accountsKind = "calendar-accounts"

    private func forget(kind: String, id: String) {
        guard let scope, let cache = connection.cache else { return }
        cache.removeEntity(scope: scope, kind: kind, id: id)
    }

    private func windowKey(_ from: Date, _ to: Date) -> String {
        "\(Int64(from.timeIntervalSince1970 * 1000))-\(Int64(to.timeIntervalSince1970 * 1000))"
    }

    private func cachedList<T>(_ kind: String, _ key: String, _ serializer: Kotlinx_serialization_coreKSerializer) -> [T]? {
        guard let scope, let cache = connection.cache else { return nil }
        let cached = cache.entityList(scope: scope, kind: kind, listKey: key, serializer: serializer)
        guard cached.fetchedAtMillis != nil else { return nil }
        return (cached.value as? [Any])?.compactMap { $0 as? T }
    }

    private func putList<T: AnyObject>(_ kind: String, _ key: String, _ rows: [T], _ serializer: Kotlinx_serialization_coreKSerializer, id: @escaping (T) -> String) {
        guard let scope, let cache = connection.cache else { return }
        cache.putEntityList(scope: scope, kind: kind, listKey: key, rows: rows, serializer: serializer) { row in
            guard let row = row as? T else { return "" }
            return id(row)
        }
    }

    /// Runs one core call, keeping the server's own words when it refused.
    private func call<T>(_ body: () async throws -> T) async throws(CalendarFailure) -> T {
        do { return try await body() } catch { throw Self.failure(error) }
    }

    static func failure(_ error: Error) -> CalendarFailure {
        let core = CoreFailure.from(error)
        guard case .rejected = core,
              let api = (error as NSError).userInfo["KotlinException"] as? ApiError,
              let message = LiaisonCore.CalendarClient.companion.googleMessage(error: api)
        else { return CalendarFailure(core) }
        return CalendarFailure(core, message: message)
    }

    // ---- reads ---------------------------------------------------------------------

    func cachedAccounts() -> [CalendarAccount]? {
        let rows: [LiaisonCore.CalendarAccount]? = cachedList(Self.accountsKind, "all", LiaisonCore.CalendarAccount.companion.serializer())
        return rows?.map(Self.account)
    }

    func accounts() async throws(CalendarFailure) -> [CalendarAccount] {
        let core = core
        let rows = try await call { try await core.accounts() }
        putList(Self.accountsKind, "all", rows, LiaisonCore.CalendarAccount.companion.serializer()) { $0.id }
        return rows.map(Self.account)
    }

    func cachedCalendars() -> [CalendarInfo]? {
        let rows: [LiaisonCore.CalendarInfo]? = cachedList(Self.calendarsKind, "all", LiaisonCore.CalendarInfo.companion.serializer())
        return rows?.map(Self.info)
    }

    func calendars() async throws(CalendarFailure) -> [CalendarInfo] {
        let core = core
        let rows = try await call { try await core.calendars() }
        putList(Self.calendarsKind, "all", rows, LiaisonCore.CalendarInfo.companion.serializer()) { $0.id }
        return rows.map(Self.info)
    }

    func cachedOccurrences(from: Date, to: Date) -> [CalendarOccurrence]? {
        let rows: [LiaisonCore.CalendarEvent]? = cachedList(Self.windowKind, windowKey(from, to), LiaisonCore.CalendarEvent.companion.serializer())
        return rows.map { expand($0, from: from, to: to) }
    }

    func occurrences(from: Date, to: Date) async throws(CalendarFailure) -> [CalendarOccurrence] {
        let core = core
        let fromMs = Int64(from.timeIntervalSince1970 * 1000), toMs = Int64(to.timeIntervalSince1970 * 1000)
        let rows = try await call { try await core.events(fromMs: fromMs, toMs: toMs, calendarId: nil) }
        putList(Self.windowKind, windowKey(from, to), rows, LiaisonCore.CalendarEvent.companion.serializer()) { $0.eventId }
        return expand(rows, from: from, to: to)
    }

    /// Series expanded and exceptions applied by the core (the web's expander), then drawn in the device's zone.
    private func expand(_ rows: [LiaisonCore.CalendarEvent], from: Date, to: Date) -> [CalendarOccurrence] {
        let writable = Set((cachedCalendars() ?? []).filter(\.writable).map(\.id))
        let known = Set((cachedCalendars() ?? []).map(\.id))
        var byId: [String: CalendarEvent] = [:]
        for row in rows { byId[row.eventId] = Self.event(row) }
        let all = Array(byId.values)
        let occurrences = LiaisonCore.CalendarViews.shared.expand(
            events: rows, windowStartMs: Int64(from.timeIntervalSince1970 * 1000), windowEndMs: Int64(to.timeIntervalSince1970 * 1000))
        return occurrences.map { o in
            let event = byId[o.eventId]
            let mayWrite = !known.contains(o.calendarId) || writable.contains(o.calendarId)
            var out = occurrence(o, editable: mayWrite && (event?.organizedByMe ?? true) && !o.recurrenceComplex)
            if let event, event.recurringEventId != nil {
                out.changedOccurrence = true
                out.seriesEventId = CalendarCore.masterOf(event, rows: all)?.eventId
            }
            return out
        }
    }

    private func occurrence(_ o: LiaisonCore.Occurrence, editable: Bool) -> CalendarOccurrence {
        let days = o.days(zone: zone)
        let first = Self.day(days.first as? CivilDate)
        let last = Self.day(days.second as? CivilDate)
        let start: Date
        let end: Date
        let endDay: CalendarDay
        if o.allDay {
            start = first.start(in: calendar)
            endDay = last.adding(days: 1, in: calendar)
            end = endDay.start(in: calendar)
        } else {
            start = Date(timeIntervalSince1970: Double(o.startMs) / 1000)
            end = Date(timeIntervalSince1970: Double(o.endMs) / 1000)
            endDay = last
        }
        return CalendarOccurrence(
            eventId: o.eventId, calendarId: o.calendarId, title: o.title, start: start, end: end, allDay: o.allDay,
            startDay: first, endDay: endDay, colorId: o.colorId, declined: o.declined, recurrenceComplex: o.recurrenceComplex,
            recurring: o.seriesOccurrence, occurrenceStart: Self.point(o.start), editable: editable,
            googleEventId: o.googleEventId)
    }

    func cachedEvent(id: String) -> CalendarEvent? {
        guard let scope, let cache = connection.cache,
              let row = cache.entity(scope: scope, kind: Self.eventKind, id: id, serializer: LiaisonCore.CalendarEvent.companion.serializer())
                as? LiaisonCore.CalendarEvent
        else { return nil }
        return Self.event(row)
    }

    func event(id: String) async throws(CalendarFailure) -> CalendarEvent? {
        let core = core
        let row = try await call { try await core.event(eventId: id) }
        guard let row else {
            forget(kind: Self.eventKind, id: id)
            return nil
        }
        if let scope, let cache = connection.cache {
            cache.putEntity(scope: scope, kind: Self.eventKind, id: id, value: row, serializer: LiaisonCore.CalendarEvent.companion.serializer())
        }
        return Self.event(row)
    }

    // ---- writes --------------------------------------------------------------------

    private static func input(_ w: EventWrite) -> EventInput {
        var times: EventTimes?
        if let s = w.start, let e = w.end { times = EventTimes(start: s, end: e, allDay: w.allDay ?? false) }
        return EventInput(
            title: w.title, description: w.description, location: w.location, times: times, attendees: w.attendees,
            recurrence: w.recurrence, conference: w.conference, notifyGuests: w.sendUpdates == "all")
    }

    private nonisolated static func target(_ t: SeriesTarget?) -> ScopeTarget? {
        guard let t else { return nil }
        let scope: LiaisonCore.SeriesScope = switch t.scope {
        case .occurrence: .occurrence
        case .following: .following
        case .series: .series
        }
        return ScopeTarget(eventId: t.eventId, scope: scope, occurrenceStart: t.occurrenceStart)
    }

    private static func result(_ write: CalendarWrite) -> CalendarWriteResult {
        switch onEnum(of: write) {
        // The screens reload the window; the new id is not needed.
        case .done: .done(eventId: nil)
        case .pending: .pending
        }
    }

    func create(_ write: EventWrite, key: String) async throws(CalendarFailure) -> CalendarWriteResult {
        let core = core
        let input = Self.input(write)
        let calendarId = write.calendarId ?? ""
        return Self.result(try await call { try await core.create(calendarId: calendarId, input: input, key: key) })
    }

    func update(eventId: String, _ write: EventWrite, target: SeriesTarget?, key: String) async throws(CalendarFailure) -> CalendarWriteResult {
        let core = core
        let input = Self.input(write)
        let scoped = Self.target(target)
        let answer = try await call {
            if let scoped { try await core.update(target: scoped, input: input, key: key) } else { try await core.update(eventId: eventId, input: input, key: key) }
        }
        forget(kind: Self.eventKind, id: eventId)
        return Self.result(answer)
    }

    func delete(eventId: String, target: SeriesTarget?, notifyGuests: Bool, key: String) async throws(CalendarFailure) -> CalendarWriteResult {
        let core = core
        let answer = try await call { try await core.delete(target: Self.target(target), eventId: eventId, notifyGuests: notifyGuests, key: key) }
        if case .done = Self.result(answer) { forget(kind: Self.eventKind, id: eventId) }
        return Self.result(answer)
    }

    func respond(eventId: String, _ response: RsvpResponse, target: SeriesTarget?, key: String) async throws(CalendarFailure) -> CalendarWriteResult {
        let core = core
        let answer = try await call {
            let wire: LiaisonCore.RsvpResponse = switch response {
            case .accepted: .accepted
            case .tentative: .tentative
            case .declined: .declined
            }
            return try await core.respond(target: Self.target(target), eventId: eventId, response: wire, key: key)
        }
        forget(kind: Self.eventKind, id: eventId)
        return Self.result(answer)
    }

    func setSelected(calendarId: String, selected: Bool, key: String) async throws(CalendarFailure) -> CalendarWriteResult {
        let core = core
        return Self.result(try await call { try await core.setSelected(calendarId: calendarId, selected: selected, key: key) })
    }

    func retryImport(accountId: String, key: String) async throws(CalendarFailure) {
        let core = core
        _ = try await call { try await core.retryImport(accountId: accountId, key: key) }
    }

    func freeSlots(attendees: [String], durationMinutes: Int, from: Date, to: Date) async throws(CalendarFailure) -> FreeSlots {
        let core = core
        let zone = zone
        let answer = try await call {
            try await core.freeSlots(
                durationMinutes: Int32(durationMinutes), attendees: attendees, fromMs: Int64(from.timeIntervalSince1970 * 1000),
                toMs: Int64(to.timeIntervalSince1970 * 1000), zone: zone, maxResults: 8, maxPerDay: 3)
        }
        let slots = answer.slots.compactMap { s -> FreeSlot? in
            guard let a = s.startMs, let b = s.endMs else { return nil }
            return FreeSlot(start: Date(timeIntervalSince1970: Double(truncating: a) / 1000), end: Date(timeIntervalSince1970: Double(truncating: b) / 1000))
        }
        return FreeSlots(slots: slots, unknown: answer.unknownEmails, consentNeeded: answer.consent?.needed ?? false, noAccount: answer.noAccount)
    }

    func searchPeople(_ text: String) async -> [AttendeeSuggestion] {
        let core = core
        guard let rows = try? await core.suggestAttendees(query: text, limit: 8) else { return [] }
        return rows.map { AttendeeSuggestion(email: $0.email, name: $0.name) }
    }

    // ---- mapping -------------------------------------------------------------------

    static func day(_ d: CivilDate?) -> CalendarDay {
        guard let d else { return CalendarDay(year: 1970, month: 1, day: 1) }
        return CalendarDay(year: Int(d.year), month: Int(d.month), day: Int(d.day))
    }

    static func point(_ p: LiaisonCore.CalendarPoint) -> CalendarPoint {
        CalendarPoint(date: p.date, dateTime: p.dateTime, timeZone: p.timeZone)
    }

    static func event(_ e: LiaisonCore.CalendarEvent) -> CalendarEvent {
        CalendarEvent(
            eventId: e.eventId, googleEventId: e.googleEventId, calendarId: e.calendarId, title: e.title, description: e.description_,
            location: e.location, start: e.start.map(point), end: e.end.map(point), allDay: e.allDay, recurrence: e.recurrence ?? [],
            recurringEventId: e.recurringEventId, originalStartTime: e.originalStartTime.map(point), status: e.status,
            meetLink: e.hangoutLink, liaisonCallLink: nil,
            attendees: e.attendees.map {
                CalendarAttendee(email: $0.email, name: $0.displayName, response: $0.responseStatus, organizer: $0.organizer, isSelf: $0.isSelf, optional: $0.optional)
            },
            attendeesEditable: e.attendeesEditable, pushError: e.pushError, colorId: e.colorId)
    }

    static func info(_ c: LiaisonCore.CalendarInfo) -> CalendarInfo {
        CalendarInfo(id: c.id, name: c.name, color: c.color, accessRole: c.accessRole, selected: c.selected, accountId: nil)
    }

    static func account(_ a: LiaisonCore.CalendarAccount) -> CalendarAccount {
        CalendarAccount(id: a.id, identifier: a.identifier, displayName: a.displayName, isOrg: a.isOrg, status: a.status, lastSyncError: a.lastSyncError)
    }
}
