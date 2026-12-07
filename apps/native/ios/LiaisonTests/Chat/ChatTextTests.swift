// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// A mention reads the same on iOS as on the web chip and in search: the sigil comes from
/// the target ("@" people and agents, "#" everything else), never from the stored token.
final class ChatTextTests: XCTestCase {
    func testTicketMentionReadsWithHashInPreviewAndChip() {
        let content = "see @[ticket-73482013](tickets:ticket:9b1c) now"
        XCTAssertEqual(ChatText.plain(content), "see #ticket-73482013 now")
        XCTAssertEqual(
            ChatText.segments(content),
            [.text("see "), .mention(label: "#ticket-73482013", target: "tickets:ticket:9b1c"), .text(" now")])
    }

    func testUserMentionReadsWithAt() {
        XCTAssertEqual(ChatText.plain("@[Lucas Pereira](user:u3) hi"), "@Lucas Pereira hi")
        XCTAssertEqual(ChatText.plain("#[Lucas Pereira](user:u3)"), "@Lucas Pereira")
    }

    func testLabelAlreadyCarryingTheSigilIsKept() {
        XCTAssertEqual(ChatText.plain("@[#ticket-6507](tickets:ticket:1)"), "#ticket-6507")
        XCTAssertEqual(ChatText.plain("@[@Launch](projects:project:1)"), "#Launch")
        XCTAssertEqual(ChatText.plain("#[general](thread:t1)"), "#general")
    }
}
