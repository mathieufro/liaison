// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import XCTest

@testable import Liaison

/// Deciding through the desk and the core's decision queue: the Undo window, the payloadHash
/// of the version the person saw, the stored resend and its 15 minute cap.
@MainActor
final class DecisionTests: XCTestCase {
    private func desk(_ client: FakeAgentClient) async -> AgentDesk {
        let desk = AgentDesk(client: client)
        await desk.refresh()
        return desk
    }

    private func waitFor(_ timeout: TimeInterval = 3, _ condition: @escaping @MainActor () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() > deadline { XCTFail("timed out"); return }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    // ---- undo window ----------------------------------------------------------------

    func testADecisionHidesTheCardAndIsSentOnlyAfterTheWindow() async throws {
        let client = FakeAgentClient(windowMs: 400)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        let desk = await desk(client)
        let item = try XCTUnwrap(desk.visibleApprovals.first)
        desk.noteShown(item)
        desk.approve(item)
        try await waitFor { desk.isHidden(approval: "a") }
        XCTAssertTrue(desk.visibleApprovals.isEmpty, "the card hides at once")
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(client.sent, [], "nothing is posted inside the Undo window")
        try await waitFor { client.sent == ["approval:a:approve:h1"] }
        try await waitFor { desk.approvals.isEmpty }
    }

    func testUndoInsideTheWindowSendsNothingAndRestoresTheCard() async throws {
        let client = FakeAgentClient(windowMs: 400)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        let desk = await desk(client)
        desk.approve(desk.visibleApprovals[0])
        try await waitFor { desk.toasts.count == 1 }
        desk.undo(desk.toasts[0])
        try await waitFor { !desk.isHidden(approval: "a") }
        try await Task.sleep(for: .milliseconds(600))
        XCTAssertEqual(client.sent, [])
        XCTAssertEqual(desk.visibleApprovals.map(\.id), ["a"], "Undo puts the card back")
    }

    func testUndoAllUndoesEveryWaitingDecision() async throws {
        let client = FakeAgentClient(windowMs: 500)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        client.approvals["b"] = FakeAgentClient.approval("b", hash: "h2")
        let desk = await desk(client)
        let both = desk.visibleApprovals
        desk.approve(both[0])
        desk.deny(both[1], reason: "not now")
        try await waitFor { desk.toasts.count == 2 }
        desk.undoAll()
        try await Task.sleep(for: .milliseconds(700))
        XCTAssertEqual(client.sent, [])
        XCTAssertEqual(desk.visibleApprovals.count, 2)
    }

    func testTheCountdownEndsWhenTheDecisionIsSent() async throws {
        let client = FakeAgentClient(windowMs: 8_000)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        let desk = await desk(client)
        let before = Date()
        desk.approve(desk.visibleApprovals[0])
        try await waitFor { desk.toasts.count == 1 }
        let row = desk.toasts[0]
        XCTAssertEqual(row.windowSeconds, 8, "the Undo window is the web's 8 s")
        // The toast counts down to the queue's own send time (its clock is the test clock).
        let sendsAt = Double(client.clock.now + 8_000) / 1000
        XCTAssertEqual(row.sendsAt.timeIntervalSince1970, sendsAt, accuracy: 0.001)
        XCTAssertGreaterThan(Date().timeIntervalSince(before), -1)
        desk.undoAll()
    }

    func testBackgroundFlushSendsAtOnce() async throws {
        let client = FakeAgentClient(windowMs: 60_000)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        let desk = await desk(client)
        desk.approve(desk.visibleApprovals[0])
        try await waitFor { desk.toasts.count == 1 }
        desk.flushForBackground(nil)
        try await waitFor { client.sent == ["approval:a:approve:h1"] }
    }

    func testAFailedDecisionBringsTheCardBackWithTheReason() async throws {
        let client = FakeAgentClient(windowMs: 50)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        client.refuseNext = (409, "already_decided")
        let desk = await desk(client)
        desk.approve(desk.visibleApprovals[0])
        try await waitFor { desk.failure(approval: "a") != nil }
        XCTAssertEqual(desk.failure(approval: "a")?.key, "kernel.approvalsUi.err.decidedElsewhere")
        try await waitFor { !desk.isHidden(approval: "a") }
        XCTAssertTrue(desk.toasts.allSatisfy { $0.key != "approval:a" }, "a failure leaves the toast")
    }

    // ---- hash binding ---------------------------------------------------------------

    /// A request changed after it was seen: Approve never goes out with a version not read
    /// (the web refuses it with "edited after you opened it" until the person reads it).
    func testApproveIsHeldWhenTheRequestChangedSinceSeen() async throws {
        let client = FakeAgentClient(windowMs: 30)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "seen")
        let desk = await desk(client)
        desk.noteShown(desk.visibleApprovals[0])
        client.approvals["a"]?.payloadHash = "newer"
        await desk.refresh()
        let changed = desk.visibleApprovals[0]
        desk.noteShown(changed)
        try await waitFor { desk.changedSinceSeen(changed) }
        desk.approve(changed)
        XCTAssertEqual(desk.failure(approval: "a")?.key, "kernel.approvalsUi.err.payloadChanged")
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(client.sent, [])
        XCTAssertTrue(desk.toasts.isEmpty)
    }

    func testReadingTheNewVersionBindsApproveToIt() async throws {
        let client = FakeAgentClient(windowMs: 30)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "seen")
        let desk = await desk(client)
        desk.noteShown(desk.visibleApprovals[0])
        client.approvals["a"]?.payloadHash = "newer"
        await desk.refresh()
        let changed = desk.visibleApprovals[0]
        try await waitFor { desk.changedSinceSeen(changed) }
        desk.acknowledge(changed)
        try await waitFor { !desk.changedSinceSeen(changed) }
        desk.approve(changed)
        try await waitFor { client.sent == ["approval:a:approve:newer"] }
    }

    func testAnEditBindsTheCardToTheEditedVersion() async throws {
        let client = FakeAgentClient(windowMs: 30)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        let desk = await desk(client)
        desk.noteShown(desk.visibleApprovals[0])
        try await desk.save(desk.visibleApprovals[0], fields: ["body": .string("Edited")])
        let edited = desk.visibleApprovals[0]
        XCTAssertEqual(edited.value("body"), .string("Edited"))
        try await waitFor { !desk.changedSinceSeen(edited) }
        desk.approve(edited)
        try await waitFor { client.sent == ["approval:a:approve:edited-h1"] }
    }

    /// The server's shape: the head is `pending` and decidable, later steps are `deferred` and
    /// only come back from the bundle list. Approve carries each step's seen hash.
    func testASequenceLoadsItsDeferredStepsAndSendsEachStepsSeenHash() async throws {
        let client = FakeAgentClient(windowMs: 30)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1", bundle: "b", position: 0)
        client.approvals["b"] = FakeAgentClient.approval("b", hash: "h2", title: "Then", bundle: "b", position: 1, status: "deferred")
        let desk = await desk(client)
        XCTAssertEqual(desk.visibleApprovals.map(\.id), ["a"], "a deferred step is not decidable on its own")
        let head = desk.visibleApprovals[0]
        XCTAssertEqual(desk.steps(of: head).map(\.id), ["a", "b"])
        desk.noteShown(head)
        try await waitFor { desk.seen["b"] == "h2" }
        desk.approve(head)
        try await waitFor { !client.stepHashes.isEmpty }
        XCTAssertEqual(client.sent, ["approval:a:approve:h1"])
        XCTAssertEqual(client.stepHashes, [["b": "h2"]])
    }

    /// A later step edited after the card was seen: the card says so and Approve waits for "I have read it".
    func testAChangedStepHoldsApproveUntilRead() async throws {
        let client = FakeAgentClient(windowMs: 30)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1", bundle: "b", position: 0)
        client.approvals["b"] = FakeAgentClient.approval("b", hash: "h2", bundle: "b", position: 1, status: "deferred")
        let desk = await desk(client)
        desk.noteShown(desk.visibleApprovals[0])
        try await waitFor { desk.seen["b"] == "h2" }
        client.approvals["b"]?.payloadHash = "h2-edited"
        await desk.refresh()
        let head = desk.visibleApprovals[0]
        XCTAssertTrue(desk.changedSinceSeen(head), "a changed step counts, not only the head")
        desk.approve(head)
        XCTAssertEqual(desk.failure(approval: "a")?.key, "kernel.approvalsUi.err.payloadChanged")
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(client.sent, [], "nothing is sent for a version not read")
        desk.acknowledge(head)
        try await waitFor { !desk.changedSinceSeen(head) }
        desk.approve(head)
        try await waitFor { !client.stepHashes.isEmpty }
        XCTAssertEqual(client.stepHashes, [["b": "h2-edited"]])
    }

    /// Leaving for sign-in while signed in (another server's link, "add a server") never
    /// drops a decision still in its Undo window: the desk goes, the queue sends it.
    func testADecisionSurvivesTheDeskGoing() async throws {
        let client = FakeAgentClient(windowMs: 300)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        let desk = await desk(client)
        desk.approve(desk.visibleApprovals[0])
        try await waitFor { desk.toasts.count == 1 }
        desk.stop()
        try await waitFor { client.sent == ["approval:a:approve:h1"] }
    }

    /// A failed first load is an error, never "Nothing waiting on you".
    func testAFailedLoadIsNotAnEmptyList() async throws {
        let client = FakeAgentClient(windowMs: 30)
        client.failList = .offline
        let desk = await desk(client)
        XCTAssertTrue(desk.loaded)
        XCTAssertFalse(desk.loadedOnce)
        XCTAssertEqual(desk.failure, .offline)
    }

    // ---- stored decisions ----------------------------------------------------------

    func testAStoredDecisionIsResentAtTheNextStart() async throws {
        let client = FakeAgentClient(windowMs: 60_000)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        let desk = await desk(client)
        desk.approve(desk.visibleApprovals[0])
        try await waitFor { desk.toasts.count == 1 }
        desk.decisionsForTests.close()  // the app was killed inside the window
        let next = client.makeHost(windowMs: 60_000)
        client.clock.now += 5 * 60_000
        _ = next.queue.resendStored()
        try await waitFor { client.sent == ["approval:a:approve:h1"] }
    }

    func testAStoredDecisionOlderThanFifteenMinutesIsNeverSent() async throws {
        let client = FakeAgentClient(windowMs: 60_000)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        let desk = await desk(client)
        desk.approve(desk.visibleApprovals[0])
        try await waitFor { desk.toasts.count == 1 }
        desk.decisionsForTests.close()
        let next = client.makeHost(windowMs: 60_000)
        client.clock.now += 16 * 60_000
        _ = next.queue.resendStored()
        try await waitFor { next.queue.isNotSent(kind: .approval, id: "a") }
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(client.sent, [], "a decision more than 15 minutes old is never sent")
    }

    func testAnotherAccountsStoredDecisionIsDiscarded() async throws {
        let client = FakeAgentClient(windowMs: 60_000)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        let desk = await desk(client)
        desk.approve(desk.visibleApprovals[0])
        try await waitFor { desk.toasts.count == 1 }
        desk.decisionsForTests.close()
        client.user = "u-2"
        let next = client.makeHost(windowMs: 60_000)
        _ = next.queue.resendStored()
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(client.sent, [])
        XCTAssertNil(client.store.get(key: DecisionQueue.companion.STORAGE_KEY))
    }

    func testSignOutSendsWhatIsQueuedThenForgetsIt() async throws {
        let client = FakeAgentClient(windowMs: 60_000)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        let desk = await desk(client)
        desk.approve(desk.visibleApprovals[0])
        try await waitFor { desk.toasts.count == 1 }
        await desk.signOut()
        XCTAssertEqual(client.sent, ["approval:a:approve:h1"])
        XCTAssertNil(client.store.get(key: DecisionQueue.companion.STORAGE_KEY))
    }

    // ---- access requests ----------------------------------------------------------

    func testGrantGoesThroughTheSameWindow() async throws {
        let client = FakeAgentClient(windowMs: 200)
        client.scopes = [ScopeRequestItem(
            id: "s", status: "pending", requesterName: "Elodie's agent", appName: nil, access: ["Tickets"], reason: nil, createdAt: nil)]
        let desk = await desk(client)
        desk.grant(desk.visibleScopeRequests[0])
        try await waitFor { desk.toasts.first?.isAccessRequest == true }
        XCTAssertEqual(client.sent, [])
        try await waitFor { client.sent == ["scope:s:approve:-"] }
    }

    // ---- copy ----------------------------------------------------------------------

    func testFailureCopyFollowsTheWeb() {
        XCTAssertEqual(DecideFailure(status: 409, code: "payload_changed").key, "kernel.approvalsUi.err.payloadChanged")
        XCTAssertEqual(DecideFailure(status: 0, code: nil).key, "kernel.approvalsUi.err.offline")
        XCTAssertEqual(DecideFailure(status: 404, code: nil).key, "kernel.approvalsUi.err.gone")
        XCTAssertEqual(DecideFailure(status: 409, code: "x").key, "kernel.approvalsUi.err.decidedElsewhere")
    }
}

extension AgentDesk {
    var decisionsForTests: DecisionHost { client.decisions }
}
