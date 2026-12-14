// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@testable import Liaison

/// List times as Mail shows them: the time today, "Yesterday", the weekday this week, the
/// day and month this year, a full date before.
final class ShortTimeTests: XCTestCase {
    private var calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/Paris")!
        return c
    }()

    private func date(_ y: Int, _ m: Int, _ d: Int, _ h: Int = 10) -> Date {
        calendar.date(from: DateComponents(year: y, month: m, day: d, hour: h))!
    }

    func testEachRangeHasItsShortForm() {
        let now = date(2026, 12, 14, 18)
        XCTAssertEqual(ShortTime.string(date(2026, 12, 14, 9), now: now, calendar: calendar),
                       date(2026, 12, 14, 9).formatted(date: .omitted, time: .shortened), "today: the time")
        let yesterday = ShortTime.string(date(2026, 12, 13), now: now, calendar: calendar)
        XCTAssertFalse(yesterday.contains(":"), "yesterday: a word, not a time (\(yesterday))")
        XCTAssertEqual(ShortTime.string(date(2026, 12, 10), now: now, calendar: calendar),
                       date(2026, 12, 10).formatted(.dateTime.weekday(.wide)), "this week: the weekday")
        XCTAssertEqual(ShortTime.string(date(2026, 3, 2), now: now, calendar: calendar),
                       date(2026, 3, 2).formatted(.dateTime.day().month(.abbreviated)), "this year: day and month")
        XCTAssertEqual(ShortTime.string(date(2025, 3, 2), now: now, calendar: calendar),
                       date(2025, 3, 2).formatted(date: .numeric, time: .omitted), "before: the date")
    }
}
