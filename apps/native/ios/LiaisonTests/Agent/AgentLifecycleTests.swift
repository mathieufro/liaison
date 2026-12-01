// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import Observation
import XCTest

@testable import Liaison

/// A realtime session as the agent turns see it, over the core's real AgentStream reducer:
/// counts the conversations opened in it and the ones still open (not closed).
@MainActor
final class FakeAgentRealtime: AgentRealtime {
    final class Handle: AgentThreadHandle {
        let threadId: String
        private(set) var closed = false
        init(_ threadId: String) { self.threadId = threadId }
        func close() { closed = true }
    }

    let reducer: AgentStreamReducer
    private(set) var handles: [Handle] = []
    let socket: AsyncStream<AgentFeedInput>.Continuation
    private let stream: AsyncStream<AgentFeedInput>
    private(set) var loaded: [String] = []

    init() {
        reducer = SwiftAgentStreams.shared.reducer { _ in nil }
        (stream, socket) = AsyncStream<AgentFeedInput>.makeStream()
    }

    var open: [String] { handles.filter { !$0.closed }.map(\.threadId).sorted() }
    func inputs() -> AsyncStream<AgentFeedInput> { stream }
    func openThread(_ threadId: String) -> AgentThreadHandle {
        let handle = Handle(threadId)
        handles.append(handle)
        return handle
    }
    func messagesLoaded(threadId: String, _ page: [LandedAgentMessage]) { loaded += page.map(\.id) }
}

@MainActor
private func waitUntil(_ timeout: TimeInterval = 3, _ condition: () -> Bool) async -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if condition() { return true }
        try? await Task.sleep(for: .milliseconds(20))
    }
    return condition()
}

/// P3I-1 / P3I-16: a conversation is open in the core exactly while a screen watches it.
@MainActor
final class AgentTurnSessionsTests: XCTestCase {
    func testOpeningAndLeavingConversationsLeavesNothingOpen() async {
        let sessions = AgentTurnSessions()
        let realtime = FakeAgentRealtime()
        sessions.attach(realtime)
        for round in 0..<6 {
            let thread = "t\(round % 2)"
            let stream = sessions.hub.liveTurns(threadId: thread)
            let reader = Task { for await _ in stream {} }
            let opened = await waitUntil { realtime.open == [thread] }
            XCTAssertTrue(opened, "round \(round): the conversation opened in the session")
            reader.cancel()
            let closed = await waitUntil { realtime.open.isEmpty && sessions.openThreadIds.isEmpty }
            XCTAssertTrue(closed, "round \(round): leaving closed it (open: \(realtime.open))")
        }
        XCTAssertEqual(realtime.handles.count, 6)
    }

    func testAReconnectReopensOnlyTheWatchedConversations() async {
        let sessions = AgentTurnSessions()
        let first = FakeAgentRealtime()
        sessions.attach(first)
        let left = sessions.hub.liveTurns(threadId: "left")
        let leftReader = Task { for await _ in left {} }
        let stays = sessions.hub.liveTurns(threadId: "stays")
        let staysReader = Task { for await _ in stays {} }
        defer { staysReader.cancel() }
        _ = await waitUntil { first.open == ["left", "stays"] }
        leftReader.cancel()
        _ = await waitUntil { first.open == ["stays"] }
        // The socket drops and a new session opens: only the conversation still on screen is reseeded.
        sessions.attach(nil)
        XCTAssertEqual(first.open, [], "a closed socket keeps nothing open")
        let second = FakeAgentRealtime()
        sessions.attach(second)
        XCTAssertEqual(second.open, ["stays"])
    }

    func testShutdownEndsEveryScreensStreamAndClosesItsConversation() async {
        let sessions = AgentTurnSessions()
        let realtime = FakeAgentRealtime()
        sessions.attach(realtime)
        var ended = false
        let stream = sessions.hub.liveTurns(threadId: "t")
        let reader = Task { @MainActor in
            for await _ in stream {}
            ended = true
        }
        defer { reader.cancel() }
        _ = await waitUntil { realtime.open == ["t"] }
        sessions.shutdown()
        let finished = await waitUntil { ended }
        XCTAssertTrue(finished, "sign-out ends the screen's loop, so nothing keeps the conversation or its client")
        XCTAssertEqual(realtime.open, [])
        XCTAssertTrue(sessions.hub.watchedThreads.isEmpty)
    }
}

/// P3I-1: the conversation screen's work is structured; leaving it ends the live turns.
@MainActor
final class ThreadDestinationLifecycleTests: XCTestCase {
    func testLeavingTheConversationEndsItsLiveTurns() async {
        let agent = FakeAgentClient()
        for _ in 0..<4 {
            let chat = FakeChatClient()
            chat.pages = [MessagePage(messages: [], olderCursor: nil, hasOlder: false)]
            let model = ThreadModel(threadId: "t1", me: "me", chat: chat)
            model.agentTurns = AgentTurnsModel(threadId: "t1", client: agent)
            let screen = Task { await ThreadDestination.run(model) }
            let opened = await waitUntil { agent.openStreams == 1 }
            XCTAssertTrue(opened)
            screen.cancel()
            let closed = await waitUntil { agent.openStreams == 0 }
            XCTAssertTrue(closed, "the screen left: its live turns stopped (still open: \(agent.openStreams))")
        }
    }
}

/// P3I-7: a streamed delta redraws the live turn only.
@MainActor
final class AgentTurnsRedrawTests: XCTestCase {
    private func turn(_ content: String, live: Bool) -> AgentTurn {
        AgentTurn(
            id: "a:turn", agentId: "a", phase: live ? .streaming : .complete, content: content, reasoning: "",
            reasoningStreaming: false, toolCalls: [], timeline: [.text(id: "x", text: content)])
    }

    func testDeltasDoNotInvalidateTheWorkingState() async {
        let agent = FakeAgentClient()
        let model = AgentTurnsModel(threadId: "t", client: agent)
        let runner = Task { await model.start() }
        defer { runner.cancel() }
        _ = await waitUntil { agent.openStreams == 1 }
        agent.pushTurns([turn("The", live: true)])
        _ = await waitUntil { model.working }
        let invalidated = Counter()
        func arm() { withObservationTracking { _ = model.working } onChange: { invalidated.bump() } }
        arm()
        for word in ["The cable", "The cable ships", "The cable ships today"] {
            agent.pushTurns([turn(word, live: true)])
            _ = await waitUntil { model.live.first?.content == word }
        }
        XCTAssertEqual(invalidated.value, 0, "the header's working state did not change, so it was not redrawn")
        agent.pushTurns([turn("The cable ships today.", live: false)])
        _ = await waitUntil { !model.working }
        XCTAssertEqual(invalidated.value, 1, "it changes when the turn ends")
    }

    func testAPersistedReplyIsReadOncePerVersion() {
        let agent = FakeAgentClient()
        let model = AgentTurnsModel(threadId: "t", client: agent)
        let meta = #"{"turnId":"x","timeline":[{"kind":"text","text":"Done."}]}"#
        for _ in 0..<5 { _ = model.persistedTurn(id: "m1", agentId: "a", content: "Done.", metadataJSON: meta) }
        XCTAssertEqual(agent.persistedReads, 1, "redraws of the list reuse the turn read once")
        let edited = model.persistedTurn(id: "m1", agentId: "a", content: "Done, shipped.", metadataJSON: meta)
        XCTAssertEqual(agent.persistedReads, 2, "an edited reply is read again")
        XCTAssertEqual(edited.content, "Done, shipped.")
    }

    func testMarkdownParsesEachClosedParagraphOnce() {
        AgentMarkdown.resetCache()
        let paragraphs = ["The **cable** ships today.", "Tracking follows by mail.", "Anything else"]
        var text = ""
        for (index, paragraph) in paragraphs.enumerated() {
            for word in paragraph.split(separator: " ") {
                text += (text.isEmpty || text.hasSuffix("\n\n") ? "" : " ") + word
                _ = AgentMarkdown.blocks(text)
            }
            if index < paragraphs.count - 1 { text += "\n\n" }
        }
        // Each delta re-parses only the open paragraph; closed ones come from the cache.
        let words = paragraphs.map { $0.split(separator: " ").count }.reduce(0, +)
        XCTAssertLessThanOrEqual(AgentMarkdown.parseCount, words + paragraphs.count, "parses: \(AgentMarkdown.parseCount)")
        XCTAssertEqual(AgentMarkdown.blocks(text).count, 3)
    }
}

/// P3I-17 / P3I-18: the decision queue's clock and the stand-in sender.
@MainActor
final class DecisionPlumbingTests: XCTestCase {
    func testTheBootIdIsTheBootSessionsAndStable() {
        let clock = DeviceMonotonicClock()
        let id = clock.bootId()
        XCTAssertNotNil(id)
        XCTAssertNotNil(UUID(uuidString: id ?? ""), "the boot session UUID, not a wall-clock boot time: \(id ?? "nil")")
        XCTAssertEqual(clock.bootId(), id)
    }

    func testASenderAnsweredTwiceFromManyThreadsCountsOnce() async throws {
        let client = FakeAgentClient(windowMs: 50)
        let sender = CallbackDecisionSender { _, _, _, done in
            DispatchQueue.concurrentPerform(iterations: 16) { i in _ = done(i == 0 ? nil : KotlinInt(int: 409), "late") }
        }
        let host = DecisionHost(
            sender: sender, store: InMemorySecureStore(), clock: client.clock,
            owner: { DecisionOwner(userId: "u", origin: "https://test.example") }, windowMs: 50, monotonic: nil, window: nil)
        var outcomes = 0
        _ = host.decide(kind: .approval, id: "a", body: DecisionBody.companion.approve(payloadHash: "h", stepPayloadHashes: nil), label: DecisionLabel(title: "x", detail: nil, steps: nil)) { _ in
            outcomes += 1
        }
        let answered = await waitUntil { outcomes == 1 }
        XCTAssertTrue(answered)
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(outcomes, 1)
        host.close()
    }

    func testTheUndoWindowIsLongerForVoiceOverAndSwitchControl() {
        XCTAssertEqual(DecisionWindow.ms(voiceOver: false, switchControl: false), 8_000)
        XCTAssertGreaterThan(DecisionWindow.ms(voiceOver: true, switchControl: false), 8_000)
        XCTAssertGreaterThan(DecisionWindow.ms(voiceOver: false, switchControl: true), 8_000)
    }
}

/// Counts observation invalidations (fired from any thread).
final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    func bump() { lock.lock(); n += 1; lock.unlock() }
    var value: Int { lock.lock(); defer { lock.unlock() }; return n }
}
