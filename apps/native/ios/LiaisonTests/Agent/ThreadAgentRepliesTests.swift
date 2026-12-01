// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// The conversation hands the agent replies it loads (first page, older pages, a refetch
/// after a reconnect) to the live turns, so a persisted reply ends its turn's live block.
@MainActor
final class ThreadAgentRepliesTests: XCTestCase {
    func testLoadedAgentRepliesEndTheirLiveTurnsOnce() async {
        let chat = FakeChatClient()
        var reply = ChatMessage(
            id: "r1", threadId: "t1", authorId: "a1-seat", authorName: "Elodie's agent", authorType: "agent",
            content: "Done.", createdAt: Date())
        reply.agentId = "a1"
        reply.turnId = "turn-1"
        reply.metadataJSON = #"{"turnId":"turn-1","timeline":[{"kind":"text","text":"Done."}]}"#
        let person = ChatMessage(id: "m1", threadId: "t1", authorId: "me", authorName: "Elodie", content: "Go", createdAt: Date())
        chat.pages = [MessagePage(messages: [person, reply], olderCursor: nil, hasOlder: false)]
        let agent = FakeAgentClient()
        let model = ThreadModel(threadId: "t1", me: "me", chat: chat)
        model.agentTurns = AgentTurnsModel(threadId: "t1", client: agent)
        await model.start()
        XCTAssertEqual(agent.landed.map(\.id), ["r1"], "only the agent's reply, with its turn")
        XCTAssertEqual(agent.landed.first?.turnId, "turn-1")
        XCTAssertEqual(agent.landed.first?.authorAgentId, "a1")
        XCTAssertTrue(agent.landed.first?.carriesTimeline == true)
        await model.reload()
        XCTAssertEqual(agent.landed.count, 1, "a refetch does not report the same reply again")
    }
}
