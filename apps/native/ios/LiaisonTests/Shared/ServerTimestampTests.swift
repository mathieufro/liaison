// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// P8 walk: routes that read rows with raw SQL send Postgres text, not ISO 8601. A strict parse
/// turned every message time into "now" and scrambled the thread's order.
final class ServerTimestampTests: XCTestCase {
    private let at = Date(timeIntervalSince1970: 1_796_221_881.386)

    private func assertSame(_ text: String, _ expected: Date, file: StaticString = #filePath, line: UInt = #line) {
        guard let d = ISO8601.parse(text) else { return XCTFail("unread: \(text)", file: file, line: line) }
        XCTAssertEqual(d.timeIntervalSince1970, expected.timeIntervalSince1970, accuracy: 0.001, file: file, line: line)
    }

    func testIsoAndPostgresTextReadTheSameInstant() {
        assertSame("2026-12-02T14:31:21.386Z", at)
        assertSame("2026-12-02T15:31:21.386+01:00", at)
        assertSame("2026-12-02 14:31:21.386+00", at)
        assertSame("2026-12-02 14:31:21.386000+00", at)
        assertSame("2026-12-02 14:31:21.386+0000", at)
        assertSame("2026-12-02 14:31:21.386", at)
        assertSame("2026-12-02 13:31:21.386-01", at)
    }

    func testEveryAreaReadsPostgresText() {
        let pg = "2026-12-02 14:31:21.386+00"
        XCTAssertNotNil(TicketDates.parse(pg))
        XCTAssertNotNil(CalendarFormat.instant(pg))
    }

    func testWhatIsNotADateTimeIsNil() {
        XCTAssertNil(ISO8601.parse(""))
        XCTAssertNil(ISO8601.parse("2026-12-02"))
        XCTAssertNil(ISO8601.parse("yesterday"))
    }
    /// P8-F32: the Home approval card read "Last message: 2026-12-02 19:15" as the server wrote it.
    func testApprovalSummaryTimesReadInTheDevicesWords() {
        let paris = TimeZone(identifier: "Europe/Paris")!
        let us = ReaderTimes.summary(locale: Locale(identifier: "en_US"), timeZone: paris)
        let uk = ReaderTimes.summary(locale: Locale(identifier: "en_GB"), timeZone: paris)
        let line = "Last message: 2026-12-02T19:15+01:00"
        let usText = SummaryLines.shared.localTimes(text: line, times: us)
        XCTAssertTrue(usText.contains("7:15"), usText)
        XCTAssertTrue(usText.contains("PM"), usText)
        XCTAssertFalse(usText.contains("2026-12-02"), usText)
        let ukText = SummaryLines.shared.localTimes(text: line, times: uk)
        XCTAssertTrue(ukText.contains("19:15"), ukText)
        // An older card's bare time is UTC, as the web reads it.
        XCTAssertEqual(SummaryLines.shared.localTimes(text: "Last message: 2026-12-02 18:15", times: uk), ukText)
        XCTAssertEqual(SummaryLines.shared.localTimes(text: "Due: 2026-12-02", times: uk), "Due: 2026-12-02")
    }
}
