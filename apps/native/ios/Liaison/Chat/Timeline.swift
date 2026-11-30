// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// A conversation's rows as the list draws them: a day separator before each new day, and
/// each message knowing whether it continues its author's group (same author, same day,
/// within five minutes, neither deleted nor a system line).
enum TimelineItem: Identifiable, Equatable {
    case day(Date)
    case message(ChatMessage, grouped: Bool)

    var id: String {
        switch self {
        case .day(let date): "day-\(Int(date.timeIntervalSince1970))"
        case .message(let m, _): m.id
        }
    }
}

enum Timeline {
    static let groupWindow: TimeInterval = 5 * 60

    static func build(_ messages: [ChatMessage], calendar: Calendar = .current) -> [TimelineItem] {
        var items: [TimelineItem] = []
        items.reserveCapacity(messages.count + 8)
        var previous: ChatMessage?
        for message in messages {
            let day = calendar.startOfDay(for: message.createdAt)
            let newDay = previous.map { calendar.startOfDay(for: $0.createdAt) != day } ?? true
            if newDay { items.append(.day(day)) }
            let grouped: Bool = {
                guard !newDay, let previous else { return false }
                return previous.authorId == message.authorId && previous.authorType == message.authorType
                    && !previous.isDeleted && !message.isDeleted && !message.isSystem
                    && message.createdAt.timeIntervalSince(previous.createdAt) < groupWindow
            }()
            items.append(.message(message, grouped: grouped))
            previous = message
        }
        return items
    }

    /// "Today", "Yesterday", then the date (with the year when it is not this year).
    static func dayLabel(_ day: Date, now: Date = Date(), calendar: Calendar = .current) -> String {
        if calendar.isDate(day, inSameDayAs: now) { return String(localized: "kernel.homeSidebar.today") }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(day, inSameDayAs: yesterday) {
            return String(localized: "native.conversation.yesterday")
        }
        if calendar.component(.year, from: day) == calendar.component(.year, from: now) {
            return day.formatted(.dateTime.weekday(.wide).day().month(.wide))
        }
        return day.formatted(.dateTime.day().month(.wide).year())
    }

    /// The typing line: one name, two names, or a count.
    static func typingLine(_ names: [String]) -> String? {
        switch names.count {
        case 0: return nil
        case 1: return String(format: String(localized: "kernel.threadsUi.typingOne"), names[0])
        case 2: return String(format: String(localized: "kernel.threadsUi.typingTwo"), names[0], names[1])
        default: return String(format: String(localized: "kernel.threadsUi.typingMany"), String(names.count))
        }
    }
}
