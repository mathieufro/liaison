// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import SwiftUI

/// Home's "Today": what is left of today's calendar (all day first, then by start, at most
/// five), one tap from the event or the calendar. Shown only when today holds something; a
/// failed read shows nothing here (Home's own feed is the alarm-free place for failures).
@MainActor
@Observable
final class HomeTodayModel {
    let client: CalendarClient
    let calendar: Calendar
    private let now: () -> Date
    private(set) var items: [CalendarOccurrence] = []
    private var changesTask: Task<Void, Never>?

    init(client: CalendarClient, calendar: Calendar = .autoupdatingCurrent, now: @escaping () -> Date = Date.init) {
        self.client = client
        self.calendar = calendar
        self.now = now
        let (from, to) = window
        if let cached = client.cachedOccurrences(from: from, to: to) { items = Self.today(cached, now: now(), calendar: calendar) }
    }

    private var window: (Date, Date) {
        let today = CalendarDay(now(), in: calendar)
        return (today.start(in: calendar), today.adding(days: 1, in: calendar).start(in: calendar))
    }

    func load() async {
        let (from, to) = window
        let selected = Set((client.cachedCalendars() ?? []).filter(\.selected).map(\.id))
        guard let fresh = try? await client.occurrences(from: from, to: to) else { return }
        let visible = selected.isEmpty ? fresh : fresh.filter { selected.contains($0.calendarId) }
        items = Self.today(visible, now: now(), calendar: calendar)
    }

    func start() {
        guard changesTask == nil else { return }
        let stream = client.changes()
        changesTask = Task { [weak self] in
            for await _ in stream { await self?.load() }
        }
    }

    func stop() {
        changesTask?.cancel()
        changesTask = nil
    }

    /// Today's occurrences still to come or under way: all day first, then by start; at most five.
    static func today(_ all: [CalendarOccurrence], now: Date, calendar: Calendar) -> [CalendarOccurrence] {
        CalendarCore.today(all, now: now, zone: calendar.timeZone.identifier)
    }
}

struct HomeTodaySection: View {
    let model: HomeTodayModel
    /// Pushes screens on Home's stack.
    var push: ([AppDestination]) -> Void = { _ in }

    /// An event opens with the calendar underneath (back lands on the calendar, which shows its Undo).
    static func path(for o: CalendarOccurrence) -> [AppDestination] {
        [.calendar, .calendarEvent(id: CalendarLinks.id(eventId: o.eventId, occurrence: o.recurring ? o.occurrenceStart : nil))]
    }

    var body: some View {
        if !model.items.isEmpty {
            Section {
                ForEach(model.items) { o in
                    Button {
                        push(Self.path(for: o))
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(verbatim: o.allDay ? String(localized: "calendar.allDay") : o.start.formatted(Date.FormatStyle(timeZone: model.calendar.timeZone).hour().minute()))
                                .font(.subheadline.monospacedDigit())
                                .foregroundStyle(.secondary)
                                .frame(minWidth: 56, alignment: .leading)
                            Text(verbatim: CalendarText.title(o.title))
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("home-today-\(o.eventId)")
                }
            } header: {
                HStack {
                    Label("calendar.today", systemImage: "calendar")
                    Spacer()
                    Button("native.calendar.openCalendar") { push([.calendar]) }
                        .font(.footnote.weight(.semibold))
                        .textCase(nil)
                        .accessibilityIdentifier("home-today-open")
                }
                .accessibilityIdentifier("home-today")
            }
        }
    }
}
