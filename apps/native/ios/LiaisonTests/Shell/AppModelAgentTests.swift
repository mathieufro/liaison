// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// The app's agent side across its lifecycle: sign-out releases it, only the background flushes
/// the Undo window, Home never hides approvals it could not read, a workspace switch sends.
@MainActor
final class AppModelAgentTests: XCTestCase {
    private var store: FakeServerStore!
    private var model: AppModel!

    override func setUp() async throws {
        store = FakeServerStore()
        store.makeClient = { FakeAgentServerClient(address: $0) }
        model = AppModel(servers: store, cloud: FakeCloudSignIn())
    }

    private func signedIn(_ host: String, window: Int64 = 5_000) -> FakeAgentServerClient {
        let client = store.signedIn(host) as! FakeAgentServerClient
        client.configure = { agent in
            agent.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
            agent.approvals["b"] = FakeAgentClient.approval("b", hash: "h2")
        }
        client.window = window
        return client
    }

    private func queueApproval(_ id: String) async throws -> AgentDesk {
        let desk = try XCTUnwrap(model.desk)
        let loaded = await eventually(3) { desk.item(id) != nil }
        XCTAssertTrue(loaded)
        desk.approve(try XCTUnwrap(desk.item(id)))
        let queued = await eventually(3) { desk.toasts.contains { $0.key == "approval:\(id)" } }
        XCTAssertTrue(queued)
        return desk
    }

    // ---- P3I-1 ------------------------------------------------------------------------

    func testOpeningAndLeavingConversationsThenSigningOutReleasesTheAgentSide() async throws {
        let client = signedIn("acme.example.com")
        model.start()
        weak var agent = client.fakeAgent
        weak var desk = model.desk
        XCTAssertNotNil(desk)
        for round in 0..<5 {
            let thread = try XCTUnwrap(model.makeThreadModel(threadId: "t\(round % 2)", rootId: nil))
            let screen = Task { await ThreadDestination.run(thread) }
            let opened = await eventually(3) { agent?.openStreams == 1 }
            XCTAssertTrue(opened, "round \(round)")
            screen.cancel()
            let closed = await eventually(3) { agent?.openStreams == 0 }
            XCTAssertTrue(closed, "round \(round): leaving closed the conversation")
        }
        await model.signOut()
        XCTAssertNil(model.desk)
        XCTAssertEqual(client.released, 1, "the session's agent client was released")
        let gone = await eventually(3) { agent == nil && desk == nil }
        XCTAssertTrue(gone, "nothing keeps the agent client or its decision queue (agent: \(agent != nil), desk: \(desk != nil))")
    }

    func testASessionThatEndedByItselfReleasesTheAgentSide() async throws {
        let client = signedIn("acme.example.com")
        model.start()
        _ = try await queueApproval("a")
        client.endSessionRemotely()
        XCTAssertEqual(client.released, 1)
        XCTAssertNil(model.desk)
    }

    // ---- P3I-3 ------------------------------------------------------------------------

    func testOnlyTheBackgroundSendsWhatWaitsInTheUndoWindow() async throws {
        let client = signedIn("acme.example.com")
        model.start()
        let desk = try await queueApproval("a")
        // Control Center, a banner, the app switcher's peek: the app stays on screen.
        model.scenePhaseChanged(active: false, background: false)
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(client.fakeAgent.sent, [], "inactive is not background: Undo stays offered")
        XCTAssertEqual(desk.toasts.first?.phase, .queued)
        model.scenePhaseChanged(active: true)
        model.scenePhaseChanged(active: false, background: true)
        let sent = await eventually(3) { client.fakeAgent.sent == ["approval:a:approve:h1"] }
        XCTAssertTrue(sent, "the background sends it at once")
    }

    // ---- P3I-15 -----------------------------------------------------------------------

    func testSwitchingWorkspaceSendsTheOldWorkspacesQueuedDecisions() async throws {
        let first = signedIn("acme.example.com")
        let second = signedIn("labs.example.com")
        model.enter(first.address)
        _ = try await queueApproval("a")
        model.enter(second.address)
        let sent = await eventually(2) { first.fakeAgent.sent == ["approval:a:approve:h1"] }
        XCTAssertTrue(sent, "the old workspace's decision goes now, not silently after its toast vanished")
    }
}

/// P3I-4: Home's list and placeholder with the approvals queue.
@MainActor
final class HomeApprovalRowsTests: XCTestCase {
    private let approvalRow = AttentionRow(
        id: "a1", summary: "Amina's agent asks to send the quote", app: "kernel", kind: "approval_request", occurredAt: nil,
        urgency: 0.9, link: nil)
    private let mentionRow = AttentionRow(
        id: "a2", summary: "Lucas mentioned you", app: "kernel", kind: "mention", occurredAt: nil, urgency: 0.5, link: nil)

    func testApprovalRowsStayWhenTheApprovalsCouldNotBeRead() async {
        let client = FakeAgentClient()
        client.failList = .offline
        let desk = AgentDesk(client: client)
        await desk.refresh()
        XCTAssertEqual(HomeScreen.visibleRows([approvalRow, mentionRow], desk: desk).map(\.id), ["a1", "a2"])
        XCTAssertEqual(HomeScreen.held(desk: desk), 0)
        XCTAssertFalse(HomeScreen.showsAllClear(HomeSections([]), desk: desk), "never \"All clear\" while the approvals could not be read")
    }

    func testApprovalRowsLeaveWhileTheQueueHoldsThem() async {
        let client = FakeAgentClient()
        let desk = AgentDesk(client: client)
        await desk.refresh()
        XCTAssertEqual(HomeScreen.visibleRows([approvalRow, mentionRow], desk: desk).map(\.id), ["a2"])
        // Only approval rows, all decided in the queue: Home is all clear, not blank.
        var onlyApprovals = HomeSections(HomeScreen.visibleRows([approvalRow], desk: desk))
        onlyApprovals.held = HomeScreen.held(desk: desk)
        XCTAssertTrue(HomeScreen.showsAllClear(onlyApprovals, desk: desk))
    }
}
