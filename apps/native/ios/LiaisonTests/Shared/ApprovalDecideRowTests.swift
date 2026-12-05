// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
import XCTest

@testable import Liaison

/// The approval card's Approve / Edit / Reject row: side by side where they fit with their words,
/// stacked in a narrow column (the iPad Home sidebar squeezed Approve into a tall pill with no
/// word) and at the accessibility text sizes.
final class ApprovalDecideRowTests: XCTestCase {
    func testNarrowColumnsAndAccessibilitySizesStackTheButtons() {
        XCTAssertFalse(ApprovalCardView.stacksDecideRow(typeSize: .large, width: 338), "an iPhone card keeps one row")
        XCTAssertFalse(ApprovalCardView.stacksDecideRow(typeSize: .large, width: .infinity), "not measured yet: one row")
        XCTAssertTrue(ApprovalCardView.stacksDecideRow(typeSize: .large, width: 210), "the iPad sidebar column stacks")
        XCTAssertTrue(ApprovalCardView.stacksDecideRow(typeSize: .accessibility3, width: 900))
    }
}
