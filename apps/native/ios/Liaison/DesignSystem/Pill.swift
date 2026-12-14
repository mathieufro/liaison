// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// The one pill (status, SLA, category, label, mail tag), like Linear's labels: a capsule at
/// caption size with a medium weight. Neutral by default; a `tone` tints both the fill (a
/// light wash) and the word, a `dot` leads with the status colour, a `glyph` with the
/// priority mark. Colour never carries the meaning alone: the word is always there.
struct Pill: View {
    let text: String
    var dot: Color?
    var tone: Color?
    var glyph: String?

    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        HStack(spacing: 5) {
            if let dot { Circle().fill(dot).frame(width: 7, height: 7).accessibilityHidden(true) }
            // The glyph is its own text, hidden from VoiceOver: the word is what is read and found.
            if let glyph { Text(verbatim: glyph).accessibilityHidden(true) }
            Text(verbatim: text)
        }
        .font(.caption.weight(.medium))
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(fill, in: Capsule())
        .overlay {
            if contrast == .increased { Capsule().strokeBorder(Color.primary.opacity(0.25), lineWidth: 1) }
        }
        .foregroundStyle(tone ?? Color.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }

    private var fill: Color { tone.map { $0.opacity(0.14) } ?? LiaisonColor.wellBackground }
}

/// Times in lists, as Mail shows them: the time today, "Yesterday", the weekday this week,
/// the day and month this year, the full date before. Short, so the title keeps the width.
enum ShortTime {
    static func string(_ date: Date, now: Date = Date(), calendar: Calendar = .current) -> String {
        if calendar.isDate(date, inSameDayAs: now) {
            return date.formatted(date: .omitted, time: .shortened)
        }
        if isYesterday(date, now: now, calendar: calendar) {
            return relativeDay.string(from: date)
        }
        let startOfToday = calendar.startOfDay(for: now)
        if let weekAgo = calendar.date(byAdding: .day, value: -6, to: startOfToday), date >= weekAgo, date < now {
            return date.formatted(.dateTime.weekday(.wide))
        }
        if calendar.component(.year, from: date) == calendar.component(.year, from: now) {
            return date.formatted(.dateTime.day().month(.abbreviated))
        }
        return date.formatted(date: .numeric, time: .omitted)
    }

    private static func isYesterday(_ date: Date, now: Date, calendar: Calendar) -> Bool {
        guard let yesterday = calendar.date(byAdding: .day, value: -1, to: now) else { return false }
        return calendar.isDate(date, inSameDayAs: yesterday)
    }

    /// "Yesterday", in the person's language (the system's own word).
    private static let relativeDay: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .short
        f.timeStyle = .none
        f.doesRelativeDateFormatting = true
        return f
    }()
}
