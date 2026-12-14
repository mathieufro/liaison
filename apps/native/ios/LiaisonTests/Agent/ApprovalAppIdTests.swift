// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@testable import Liaison

/// An approval card wears the acting app's square: the app is the tool name's prefix.
final class ApprovalAppIdTests: XCTestCase {
    func testTheCardsAppIsTheToolsPrefixAndAKernelToolIsTheKernel() {
        XCTAssertEqual(ApprovalCardView.appId(of: "tickets__reply"), "tickets")
        XCTAssertEqual(ApprovalCardView.appId(of: "mail__compose"), "mail")
        XCTAssertEqual(ApprovalCardView.appId(of: "notify_user"), "kernel")
    }
}
