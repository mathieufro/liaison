// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The week / day time grid (iPad): the all-day lane, hour rows in the device's zone (a DST day
/// is drawn by the instants, so its 23 or 25 hours land where the clock says), the now line,
/// a tap on an empty slot to create, and drag to move or resize an event the person may edit.
struct TimeGridView: View {
    let model: CalendarModel
    let open: (CalendarOccurrence) -> Void
    let create: (Date) -> Void

    static let hourHeight: CGFloat = 52
    private let gutter: CGFloat = 56
    /// Drops land on quarter hours.
    private static let snapMinutes = 15

    var body: some View {
        let days = model.gridDays
        VStack(spacing: 0) {
            header(days)
            allDayLane(days)
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    HStack(alignment: .top, spacing: 0) {
                        hourLabels
                        ForEach(days, id: \.self) { day in
                            DayColumn(model: model, day: day, open: open, create: create)
                                .frame(maxWidth: .infinity)
                                .overlay(alignment: .leading) { Divider() }
                        }
                    }
                    .frame(height: Self.hourHeight * 24)
                    .overlay(alignment: .topLeading) {
                        Color.clear.frame(height: Self.hourHeight).offset(y: Self.hourHeight * 8).id("scroll-anchor")
                    }
                }
                .onAppear { proxy.scrollTo("scroll-anchor", anchor: .top) }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(model.mode == .day ? "calendar-day-grid" : "calendar-week-grid")
    }

    private func header(_ days: [CalendarDay]) -> some View {
        HStack(spacing: 0) {
            Text(verbatim: model.calendar.timeZone.abbreviation() ?? "")
                .font(.caption2).foregroundStyle(.secondary).frame(width: gutter)
                .accessibilityLabel(Text(verbatim: model.calendar.timeZone.identifier))
            ForEach(days, id: \.self) { day in
                let date = day.start(in: model.calendar)
                VStack(spacing: 0) {
                    Text(date, format: Date.FormatStyle(timeZone: model.calendar.timeZone).weekday(.abbreviated))
                        .font(.caption).foregroundStyle(.secondary)
                    Text(day.day, format: .number.grouping(.never))
                        .font(.title3.weight(day == model.today ? .bold : .regular))
                        .foregroundStyle(day == model.today ? LiaisonColor.accent : .primary)
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .combine)
            }
        }
        .padding(.vertical, 6)
    }

    private func allDayLane(_ days: [CalendarDay]) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Text("calendar.allDay").font(.caption2).foregroundStyle(.secondary).frame(width: gutter)
            ForEach(days, id: \.self) { day in
                VStack(spacing: 2) {
                    ForEach(model.occurrences(on: day).filter(\.allDay)) { o in
                        Button { open(o) } label: {
                            Text(verbatim: CalendarText.title(o.title))
                                .font(.caption)
                                .lineLimit(1)
                                .padding(.horizontal, 4)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(RoundedRectangle(cornerRadius: 4).fill((Color(hex: model.colorHex(o)) ?? LiaisonColor.accent).opacity(0.25)))
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("calendar-allday-\(o.eventId)-\(day.key)")
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 24, alignment: .top)
                .padding(2)
            }
        }
        .accessibilityElement(children: .contain)
            .accessibilityIdentifier("calendar-allday-lane")
    }

    private var hourLabels: some View {
        VStack(spacing: 0) {
            ForEach(0..<24, id: \.self) { hour in
                Text(verbatim: hourLabel(hour))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .frame(width: gutter, height: Self.hourHeight, alignment: .topTrailing)
                    .padding(.trailing, 6)
                    .offset(y: -6)
            }
        }
        .frame(width: gutter)
        .accessibilityHidden(true)
    }

    private func hourLabel(_ hour: Int) -> String {
        guard hour > 0 else { return "" }
        let date = model.calendar.date(from: DateComponents(year: 2026, month: 1, day: 5, hour: hour)) ?? Date()
        return date.formatted(Date.FormatStyle(timeZone: model.calendar.timeZone).hour())
    }

    /// The y offset of `date` in `day`'s column: minutes since the day's local midnight, read
    /// off the wall clock (so a DST day's hours sit under their labels).
    static func y(_ date: Date, day: CalendarDay, calendar: Calendar) -> CGFloat {
        let start = day.start(in: calendar)
        if date <= start { return 0 }
        let next = day.adding(days: 1, in: calendar).start(in: calendar)
        if date >= next { return hourHeight * 24 }
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return CGFloat((c.hour ?? 0) * 60 + (c.minute ?? 0)) / 60 * hourHeight
    }

    /// The instant at offset `y` of `day`'s column, snapped to a quarter hour; a wall-clock time
    /// a DST day skips resolves as the core's `TimeZones.instantOf` does.
    static func date(at y: CGFloat, day: CalendarDay, calendar: Calendar) -> Date {
        let minutes = max(0, min(24 * 60 - snapMinutes, Int((y / hourHeight * 60).rounded())))
        return CalendarCore.instant(day, minute: minutes / snapMinutes * snapMinutes, zone: calendar.timeZone.identifier)
    }
}

/// One day's column: hour lines, the timed occurrences, the now line, tap to create.
private struct DayColumn: View {
    let model: CalendarModel
    let day: CalendarDay
    let open: (CalendarOccurrence) -> Void
    let create: (Date) -> Void

    var body: some View {
        // The core's day columns: wall-clock minutes (DST days included), overlapping events side by side.
        let blocks = CalendarCore.dayColumns(model.visibleOccurrences, day: day, zone: model.calendar.timeZone.identifier)
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                VStack(spacing: 0) {
                    ForEach(0..<24, id: \.self) { _ in
                        Rectangle().fill(Color.clear).frame(height: TimeGridView.hourHeight)
                            .overlay(alignment: .top) { Divider() }
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture(coordinateSpace: .local) { point in
                    guard model.abilities.write else { return }
                    create(TimeGridView.date(at: point.y, day: day, calendar: model.calendar))
                }
                .accessibilityElement()
                .accessibilityLabel(Text("calendar.newEvent"))
                .accessibilityAddTraits(.isButton)
                .accessibilityAction { create(TimeGridView.date(at: TimeGridView.hourHeight * 9, day: day, calendar: model.calendar)) }
                .accessibilityIdentifier("calendar-grid-slot-\(day.key)")
                ForEach(blocks) { block in
                    let width = geo.size.width / CGFloat(max(1, block.columns))
                    GridBlock(model: model, day: day, block: block, open: open)
                        .frame(width: max(0, width - 2))
                        .offset(x: CGFloat(block.column) * width + 1)
                }
                if day == model.today {
                    let y = TimeGridView.y(model.currentDate, day: day, calendar: model.calendar)
                    Rectangle().fill(LiaisonColor.accent).frame(height: 2).offset(y: y)
                        .accessibilityHidden(true)
                        .accessibilityIdentifier("calendar-now-line")
                }
            }
        }
    }
}

/// An occurrence on the grid: tap opens it; an editable one drags to move (whole block) or
/// to resize (its bottom edge). Recurring ones ask which occurrences on drop.
private struct GridBlock: View {
    let model: CalendarModel
    let day: CalendarDay
    let block: CalendarCore.Block
    let open: (CalendarOccurrence) -> Void
    private var occurrence: CalendarOccurrence { block.occurrence }
    @State private var dragY: CGFloat = 0
    @State private var resizeY: CGFloat = 0

    var body: some View {
        let top = CGFloat(block.startMinute) / 60 * TimeGridView.hourHeight
        let bottom = CGFloat(block.endMinute) / 60 * TimeGridView.hourHeight
        let height = max(18, bottom - top + resizeY)
        let color = Color(hex: model.colorHex(occurrence)) ?? LiaisonColor.accent
        VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: CalendarText.title(occurrence.title))
                .font(.caption.weight(.semibold))
                .strikethrough(occurrence.declined)
                .lineLimit(height > 36 ? 2 : 1)
            if height > 36 {
                Text(verbatim: CalendarText.timeRange(occurrence, calendar: model.calendar)).font(.caption2).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .padding(4)
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .frame(height: height)
        .background(RoundedRectangle(cornerRadius: 6).fill(color.opacity(occurrence.declined ? 0.12 : 0.25)))
        .overlay(alignment: .leading) { RoundedRectangle(cornerRadius: 2).fill(color).frame(width: 3) }
        .overlay(alignment: .bottom) {
            // The resize handle only on a block tall enough to keep its title clear.
            if canDrag && height >= 40 {
                Capsule().fill(color.opacity(0.6)).frame(width: 24, height: 4).padding(.bottom, 2)
                    .frame(maxWidth: .infinity, minHeight: 14)
                    .contentShape(Rectangle())
                    .gesture(resize)
                    .accessibilityHidden(true)
            }
        }
        .offset(y: top + dragY)
        .onTapGesture { open(occurrence) }
        .gesture(canDrag ? move : nil)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("calendar-grid-occurrence-\(occurrence.eventId)-\(day.key)")
    }

    /// Only what the person may change (organizer of a guest list, a writable calendar), timed, and online.
    private var canDrag: Bool { occurrence.editable && !occurrence.allDay && model.abilities.write && !model.isOffline }

    private var move: some Gesture {
        DragGesture(minimumDistance: 8)
            .onChanged { dragY = $0.translation.height }
            .onEnded { value in
                let top = CGFloat(block.startMinute) / 60 * TimeGridView.hourHeight
                let start = TimeGridView.date(at: top + value.translation.height, day: day, calendar: model.calendar)
                let end = start.addingTimeInterval(occurrence.end.timeIntervalSince(occurrence.start))
                dragY = 0
                Task { await model.move(occurrence, toStart: start, end: end) }
            }
    }

    private var resize: some Gesture {
        DragGesture(minimumDistance: 4)
            .onChanged { resizeY = $0.translation.height }
            .onEnded { value in
                let bottom = CGFloat(block.endMinute) / 60 * TimeGridView.hourHeight
                var end = TimeGridView.date(at: bottom + value.translation.height, day: day, calendar: model.calendar)
                if end <= occurrence.start { end = occurrence.start.addingTimeInterval(15 * 60) }
                resizeY = 0
                Task { await model.move(occurrence, toStart: occurrence.start, end: end) }
            }
    }
}
