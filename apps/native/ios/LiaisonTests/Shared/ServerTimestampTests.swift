// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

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
}
