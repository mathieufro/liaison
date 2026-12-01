// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import XCTest

@testable import Liaison

/// Recorded `agent_stream` frames replayed through the core's AgentStream reducer as the app
/// runs it (SwiftAgentStreams), read back through the app's mapping (AgentCoreMapping).
@MainActor
final class AgentStreamReplayTests: XCTestCase {
    private let thread = "t-1"
    private var snapshot: [String: Any]?
    private var reducer: AgentStreamReducer!

    override func setUp() async throws {
        snapshot = nil
        reducer = SwiftAgentStreams.shared.reducer { [weak self] _ in
            MainActor.assumeIsolated {
                guard let snapshot = self?.snapshot, let data = try? JSONSerialization.data(withJSONObject: snapshot) else { return nil }
                return String(data: data, encoding: .utf8)
            }
        }
    }

    private func frame(_ action: String, agent: String, turn: String, seq: Int?, _ extra: [String: Any] = [:]) {
        var data: [String: Any] = ["threadId": thread, "agentId": agent, "turnId": turn]
        if let seq { data["seq"] = seq }
        data.merge(extra) { $1 }
        let json = String(data: try! JSONSerialization.data(withJSONObject: data), encoding: .utf8)!
        SwiftAgentStreams.shared.handle(reducer: reducer, action: action, dataJson: json)
    }

    private var turns: [AgentTurn] { AgentCoreMapping.liveTurns(reducer, threadId: thread) }

    private func turn(_ agent: String) -> AgentTurn? { turns.first { $0.agentId == agent } }

    /// A full turn: thinking, a read, the answer as deltas, a gated call, done.
    func testReplayBuildsTheTimelineInOrder() {
        frame("start", agent: "a", turn: "t", seq: 1)
        frame("reasoning", agent: "a", turn: "t", seq: 2, ["delta": "Looking ", "itemId": "r1"])
        frame("reasoning", agent: "a", turn: "t", seq: 3, ["delta": "it up", "itemId": "r1"])
        XCTAssertEqual(turn("a")?.reasoningStreaming, true)
        frame("tool_call", agent: "a", turn: "t", seq: 4, ["toolCallId": "c1", "toolName": "tickets__get", "readOnly": true, "itemId": "c1"])
        frame("tool_result", agent: "a", turn: "t", seq: 5, ["toolCallId": "c1", "result": ["ok": true]])
        frame("delta", agent: "a", turn: "t", seq: 6, ["delta": "Hello ", "itemId": "x1"])
        frame("delta", agent: "a", turn: "t", seq: 7, ["delta": "there", "itemId": "x1"])
        frame("tool_call", agent: "a", turn: "t", seq: 8, ["toolCallId": "c2", "toolName": "tickets__reply", "itemId": "c2"])
        frame("tool_result", agent: "a", turn: "t", seq: 9, ["toolCallId": "c2", "result": ["blocked": true, "approvalRequestId": "apr-1"]])

        let live = try! XCTUnwrap(turn("a"))
        XCTAssertEqual(live.phase, .streaming)
        XCTAssertFalse(live.reasoningStreaming, "the thinking block stops being live once the answer begins")
        XCTAssertEqual(live.content, "Hello there")
        XCTAssertEqual(live.timeline.map(\.id), ["r-r1", "c-c1", "t-x1", "c-c2"])
        XCTAssertEqual(live.toolCall("c1")?.status, .completed)
        XCTAssertEqual(live.toolCall("c2")?.approvalId, "apr-1")

        frame("done", agent: "a", turn: "t", seq: 10)
        XCTAssertEqual(turn("a")?.phase, .complete)
    }

    /// A frame delivered twice and a frame overtaken on the wire draw once, in seq order.
    func testRepeatsAndOvertakenFramesApplyOnceInOrder() {
        frame("start", agent: "a", turn: "t", seq: 1)
        frame("delta", agent: "a", turn: "t", seq: 2, ["delta": "one ", "itemId": "x"])
        frame("delta", agent: "a", turn: "t", seq: 2, ["delta": "one ", "itemId": "x"])
        frame("delta", agent: "a", turn: "t", seq: 4, ["delta": "three", "itemId": "x"])
        frame("delta", agent: "a", turn: "t", seq: 3, ["delta": "two ", "itemId": "x"])
        XCTAssertEqual(turn("a")?.content, "one two three")
    }

    /// Two agents in one conversation stream into their own blocks at the same time.
    func testConcurrentAgentsKeepTheirOwnBlocks() {
        frame("start", agent: "a", turn: "ta", seq: 1)
        frame("start", agent: "b", turn: "tb", seq: 1)
        frame("delta", agent: "a", turn: "ta", seq: 2, ["delta": "from a", "itemId": "xa"])
        frame("delta", agent: "b", turn: "tb", seq: 2, ["delta": "from b", "itemId": "xb"])
        XCTAssertEqual(turns.count, 2)
        XCTAssertEqual(turn("a")?.content, "from a")
        XCTAssertEqual(turn("b")?.content, "from b")
        XCTAssertNotEqual(turn("a")?.id, turn("b")?.id)

        // b's persisted reply ends b's block only.
        reducer.onMessageCreated(threadId: thread, message: AgentCoreMapping.landed(LandedAgentMessage(
            id: "m-b", authorType: "agent", authorAgentId: "b", turnId: "tb", content: "from b", carriesTimeline: false)))
        XCTAssertEqual(turns.map(\.agentId), ["a"])
    }

    /// A lost frame opens a gap: the turn reseeds from the stream-state snapshot and continues
    /// without duplicating or losing text.
    func testAGapReseedsFromTheSnapshotWithoutDuplicates() async throws {
        frame("start", agent: "a", turn: "t", seq: 1)
        frame("delta", agent: "a", turn: "t", seq: 2, ["delta": "The ", "itemId": "x"])
        // seq 3 ("cable ") is lost; the server's record holds it.
        snapshot = ["active": true, "streams": [[
            "agentId": "a", "turnId": "t", "seq": 3, "content": "The cable ",
            "timeline": [["kind": "text", "text": "The cable ", "itemId": "x"]],
        ]]]
        frame("delta", agent: "a", turn: "t", seq: 4, ["delta": "ships.", "itemId": "x"])
        XCTAssertEqual(turn("a")?.content, "The ", "a frame after a gap waits")
        try await waitFor { self.turn("a")?.content == "The cable ships." }
        XCTAssertEqual(turn("a")?.timeline.count, 1)
    }

    /// D11: an unsequenced frame is a gap; nothing newer applies before the snapshot.
    func testAnUnsequencedFrameReseedsFirst() async throws {
        frame("start", agent: "a", turn: "t", seq: 1)
        snapshot = ["active": true, "streams": [["agentId": "a", "turnId": "t", "seq": 2, "content": "Hi there"]]]
        frame("delta", agent: "a", turn: "t", seq: nil, ["delta": "there", "unsequenced": true])
        try await waitFor { self.turn("a")?.content == "Hi there" }
    }

    /// After a reconnect the open conversation reseeds with replace: a snapshot ahead of the
    /// partial block replaces it; frames that follow continue it.
    func testResumeAfterReconnectReplacesThePartialBlock() async throws {
        frame("start", agent: "a", turn: "t", seq: 1)
        frame("delta", agent: "a", turn: "t", seq: 2, ["delta": "Part", "itemId": "x"])
        snapshot = ["active": true, "streams": [[
            "agentId": "a", "turnId": "t", "seq": 6, "content": "Partly done, then",
            "timeline": [["kind": "text", "text": "Partly done, then", "itemId": "x"]],
        ]]]
        await AgentCoreMapping.seed(reducer, threadId: thread, replace: true)
        XCTAssertEqual(turn("a")?.content, "Partly done, then")
        frame("delta", agent: "a", turn: "t", seq: 7, ["delta": " more.", "itemId": "x"])
        XCTAssertEqual(turn("a")?.content, "Partly done, then more.")
        frame("delta", agent: "a", turn: "t", seq: 5, ["delta": "stale", "itemId": "x"])
        XCTAssertEqual(turn("a")?.content, "Partly done, then more.", "a frame the snapshot covered is dropped")
    }

    /// Opening a conversation mid-turn shows the running turn at once.
    func testOpeningMidTurnSeedsTheRunningTurn() async throws {
        snapshot = ["active": true, "streams": [["agentId": "a", "turnId": "t", "seq": 3, "content": "Working on it"]]]
        await AgentCoreMapping.seed(reducer, threadId: thread, replace: false)
        XCTAssertEqual(turn("a")?.phase, .streaming)
        XCTAssertEqual(turn("a")?.content, "Working on it")
    }

    /// A persisted reply draws with the same block as the live turn.
    func testAPersistedReplyBecomesAnEndedTurn() {
        let metadata = #"{"turnId":"t","reasoning":"Thinking","toolCalls":[{"toolCallId":"c1","toolName":"kernel__request_scope","status":"completed","result":{"requestId":"s-1"}}]}"#
        let ended = AgentCoreMapping.persisted(id: "m1", agentId: "a", content: "Done.", metadataJSON: metadata)
        XCTAssertEqual(ended.phase, .complete)
        XCTAssertEqual(ended.timeline.map(\.id), ["r-0", "c-c1", "t-2"])
        XCTAssertEqual(ended.toolCall("c1")?.scopeRequestId, "s-1")
    }

    private func waitFor(_ condition: @escaping @MainActor () -> Bool, timeout: TimeInterval = 5) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() > deadline { XCTFail("timed out"); return }
            try await Task.sleep(for: .milliseconds(50))
        }
    }
}

/// The UI-test stand-in's scripted turn, through the real reducer.
@MainActor
final class StubAgentScriptTests: XCTestCase {
    private func run(_ args: [String]) async throws -> [AgentTurn] {
        let stub = StubAgentClient(args: args)
        var latest: [AgentTurn] = []
        let stream = stub.liveTurns(threadId: StubAgentClient.agentThread)
        let reader = Task { @MainActor in for await turns in stream { latest = turns } }
        await stub.seedTurns(threadId: StubAgentClient.agentThread)
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline, !(latest.count == 2 && latest.allSatisfy { $0.phase == .complete }) {
            try await Task.sleep(for: .milliseconds(100))
        }
        reader.cancel()
        return latest
    }

    func testTheScriptedTurnsEnd() async throws {
        let turns = try await run([])
        XCTAssertEqual(turns.first { $0.agentId == StubAgentClient.personalAgent }?.content, "I drafted a reply to Amina for you to approve.")
        XCTAssertEqual(turns.first { $0.agentId == StubAgentClient.roleAgent }?.content, "Amina's cable is **in stock**. It ships today.")
    }

    func testALostFrameIsFilledFromTheSnapshot() async throws {
        let turns = try await run(["-LiaisonStubAgentGap"])
        XCTAssertEqual(turns.first { $0.agentId == StubAgentClient.personalAgent }?.content, "I drafted a reply to Amina for you to approve.")
    }
}

/// Resume through the hub the live client runs: the socket drops mid-turn, the server goes on,
/// the socket comes back, and the open conversation reseeds from the snapshot, then continues.
@MainActor
final class AgentReconnectTests: XCTestCase {
    func testAReconnectReseedsOpenConversationsWithoutDuplicates() async throws {
        var snapshot: [String: Any]?
        var asked = 0
        let reducer = SwiftAgentStreams.shared.reducer { _ in
            MainActor.assumeIsolated {
                asked += 1
                guard let snapshot, let data = try? JSONSerialization.data(withJSONObject: snapshot) else { return nil }
                return String(data: data, encoding: .utf8)
            }
        }
        let hub = AgentStreamHub()
        let (inputs, socket) = AsyncStream<AgentFeedInput>.makeStream()
        hub.attach(reducer, inputs: inputs)
        var latest: [AgentTurn] = []
        let turns = hub.liveTurns(threadId: "t")
        let reader = Task { @MainActor in for await t in turns { latest = t } }
        defer { reader.cancel() }
        func frame(_ action: String, _ seq: Int, _ extra: [String: Any] = [:]) {
            var data: [String: Any] = ["threadId": "t", "agentId": "a", "turnId": "x", "seq": seq]
            data.merge(extra) { $1 }
            let json = String(data: try! JSONSerialization.data(withJSONObject: data), encoding: .utf8)!
            SwiftAgentStreams.shared.handle(reducer: reducer, action: action, dataJson: json)
        }
        func waitFor(_ condition: @escaping @MainActor () -> Bool) async throws {
            let deadline = Date().addingTimeInterval(5)
            while !condition() {
                if Date() > deadline { XCTFail("timed out: \(latest.map(\.content))"); return }
                try await Task.sleep(for: .milliseconds(30))
            }
        }

        socket.yield(.connected(true))
        frame("start", 1)
        frame("delta", 2, ["delta": "The cable ", "itemId": "x1"])
        try await waitFor { latest.first?.content == "The cable " }
        // The socket drops; the turn goes on on the server (frames 3 and 4 never arrive).
        socket.yield(.connected(false))
        snapshot = ["active": true, "streams": [[
            "agentId": "a", "turnId": "x", "seq": 4, "content": "The cable ships today",
            "timeline": [["kind": "text", "text": "The cable ships today", "itemId": "x1"]],
        ]]]
        let before = asked
        socket.yield(.connected(true))
        try await waitFor { latest.first?.content == "The cable ships today" }
        XCTAssertGreaterThan(asked, before, "the reconnect asked the server for the snapshot")
        frame("delta", 5, ["delta": ".", "itemId": "x1"])
        frame("delta", 4, ["delta": " ships today", "itemId": "x1"])
        try await waitFor { latest.first?.content == "The cable ships today." }

        // The reply landed while the socket was away: the conversation's refetch ends the block.
        hub.messagesLoaded(threadId: "t", [LandedAgentMessage(
            id: "m", authorType: "agent", authorAgentId: "a", turnId: "x", content: "The cable ships today.", carriesTimeline: true)])
        try await waitFor { latest.isEmpty }
    }

    func testASyncFrameReseedsToo() async throws {
        var asked = 0
        let reducer = SwiftAgentStreams.shared.reducer { _ in MainActor.assumeIsolated { asked += 1; return nil } }
        let hub = AgentStreamHub()
        let (inputs, socket) = AsyncStream<AgentFeedInput>.makeStream()
        hub.attach(reducer, inputs: inputs)
        let turns = hub.liveTurns(threadId: "t")
        let reader = Task { for await _ in turns {} }
        defer { reader.cancel() }
        socket.yield(.resyncRequired)
        let deadline = Date().addingTimeInterval(3)
        while asked == 0, Date() < deadline { try await Task.sleep(for: .milliseconds(30)) }
        XCTAssertEqual(asked, 1)
    }
}
