// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

final class BuiltKeyTextTests: XCTestCase {
    private static let ios = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent() // ios/

    /// `LocalizedStringKey("prefix.\(x)")` looks up the format "prefix.%@" and draws the raw
    /// key; a key built at run time goes through `Text(builtKey:)`.
    func testNoInterpolatedLocalizedStringKey() throws {
        let pattern = try NSRegularExpression(pattern: #"LocalizedStringKey\("[^"]*\\\("#)
        var scanned = 0
        let walker = FileManager.default.enumerator(at: Self.ios.appendingPathComponent("Liaison"), includingPropertiesForKeys: nil)
        while let url = walker?.nextObject() as? URL {
            guard url.pathExtension == "swift" else { continue }
            let text = try String(contentsOf: url, encoding: .utf8)
            scanned += 1
            let hits = pattern.numberOfMatches(in: text, range: NSRange(text.startIndex..., in: text))
            XCTAssertEqual(hits, 0, "\(url.lastPathComponent) interpolates into LocalizedStringKey: use Text(builtKey:)")
        }
        XCTAssertGreaterThan(scanned, 100, "the iOS sources were read")
    }

    /// The keys those screens build exist in the app's catalog.
    func testTheBuiltCalendarKeysResolve() {
        for key in ["calendar.attendeeStatus.accepted", "calendar.attendeeStatus.needsAction", "native.calendar.weekday.MO"] {
            XCTAssertNotEqual(Bundle.main.localizedString(forKey: key, value: nil, table: nil), key, key)
        }
    }
}
