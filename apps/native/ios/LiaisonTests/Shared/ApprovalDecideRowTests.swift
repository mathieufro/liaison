// SPDX-License-Identifier: FSL-1.1-ALv2
import LiaisonCore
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
        // Above the large sizes the one-line labels no longer fit an iPhone card: stacked, never
        // a word broken across lines ("Ap-/prove").
        XCTAssertTrue(ApprovalCardView.stacksDecideRow(typeSize: .xxxLarge, width: 338))
        XCTAssertFalse(ApprovalCardView.stacksDecideRow(typeSize: .xxLarge, width: 338))
        // "Approve all steps" needs a wider row.
        XCTAssertTrue(ApprovalCardView.stacksDecideRow(typeSize: .large, width: 338, isSequence: true))
        XCTAssertFalse(ApprovalCardView.stacksDecideRow(typeSize: .large, width: 420, isSequence: true))
    }
}

/// A card staged after its conversation read outside text lifts that line into a caution row.
final class ApprovalCautionTests: XCTestCase {
    func testTheOutsideTextLineIsACautionNotASummaryLine() {
        let caution = OutsideTextCaution.shared.LINE
        let split = OutsideTextCaution.shared.split(lines: [caution, "To: a@b.example"])
        XCTAssertEqual(split.caution, caution)
        XCTAssertEqual(split.lines, ["To: a@b.example"])
    }
}

/// A channel keeps one tint per id, in the list and the header (the avatar palette).
final class ChannelTintTests: XCTestCase {
    func testTheTintIsStablePerThreadId() {
        XCTAssertEqual(BrandColours.shared.channelTint(threadId: "t1"), BrandColours.shared.channelTint(threadId: "t1"))
        XCTAssertEqual(BrandColours.shared.channelTint(threadId: "t1"), "#db2777")
        XCTAssertEqual(BrandColours.shared.channelTint(threadId: "t1"), BrandColours.shared.personAvatar(seed: "t1"))
    }
}
