// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCore
import XCTest

@testable import Liaison

final class CoreVersionTests: XCTestCase {
    /// The Kotlin core's version reaches Swift through the SKIE-shaped framework.
    func testCoreVersionCrossesTheBridge() {
        XCTAssertEqual(CoreInfo.shared.version(), "0.1.0")
        XCTAssertEqual(CoreVersion.current, "0.1.0")
    }
}
