// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import XCTest

@testable import Liaison

/// The review fixes on the desk (P3 iOS batch 1): who may decide, load and step states, the
/// edit bound to its version, the decided status, the bug draft's single send, VoiceOver.
@MainActor
final class AgentDeskFixTests: XCTestCase {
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

    // ---- P3I-2: decide only what the server lets this user decide --------------------

    func testARequestReadByIdButNotInTheDecidableListIsNotDecidable() async {
        let client = FakeAgentClient()
        client.approvals["mine"] = FakeAgentClient.approval("mine", hash: "h1")
        client.approvals["theirs"] = FakeAgentClient.approval("theirs", hash: "h2")
        client.notDecidable = ["theirs"]
        let desk = await desk(client)
        await desk.load(approvalId: "theirs")
        XCTAssertEqual(desk.item("theirs")?.isPending, true, "the conversation card can show it")
        XCTAssertFalse(desk.isDecidable("theirs"), "but offers no decide row: the server would refuse it")
        XCTAssertTrue(desk.isDecidable("mine"))
    }

    // ---- P3I-12: a wedged approving row, the requester's name --------------------------

    func testAnApprovingRowStillWaitsForADecision() {
        let item = FakeAgentClient.approval("a", hash: "h", status: "approving")
        XCTAssertTrue(item.isAwaitingDecision, "deciding again heals a wedged approve")
        XCTAssertFalse(FakeAgentClient.approval("b", hash: "h", status: "approved").isAwaitingDecision)
    }

    func testTheRequesterIsNamedAsConversationsNameAgents() {
        let item = FakeAgentClient.approval("a", hash: "h")
        XCTAssertEqual(item.requesterDisplayName, DisplayName.of("Elodie's agent"))
        XCTAssertEqual(item.requesterDisplayName, String(format: String(localized: "kernel.agents.ownersAgent"), "Elodie"))
    }

    // ---- P3I-8: a card's load that failed is a state, not a blank ----------------------

    func testAFailedLoadByIdIsKeptWithItsReason() async {
        let client = FakeAgentClient()
        client.failApproval = .offline
        let desk = await desk(client)
        await desk.load(approvalId: "x")
        XCTAssertEqual(desk.approvalLoads["x"], .failed(.offline))
        client.failApproval = nil
        client.approvals["x"] = FakeAgentClient.approval("x", hash: "h")
        await desk.load(approvalId: "x")
        XCTAssertNil(desk.approvalLoads["x"], "a retry that reads it clears the failure")
        XCTAssertNotNil(desk.item("x"))
    }

    // ---- P3I-9: Approve waits for a sequence's steps ------------------------------------

    func testApproveWaitsForTheStepsAndAFailedLoadSaysSo() async {
        let client = FakeAgentClient()
        client.approvals["head"] = FakeAgentClient.approval("head", hash: "h1", bundle: "b", position: 0)
        client.approvals["next"] = FakeAgentClient.approval("next", hash: "h2", bundle: "b", position: 1, status: "deferred")
        client.failBundles = .server
        let desk = await desk(client)
        let head = try! XCTUnwrap(desk.item("head"))
        XCTAssertFalse(desk.stepsReady(head), "the steps did not load: no approve without their hashes")
        XCTAssertTrue(desk.bundleFailed(head))
        client.failBundles = nil
        await desk.loadBundle("b")
        XCTAssertTrue(desk.stepsReady(head))
        XCTAssertFalse(desk.bundleFailed(head))
        XCTAssertTrue(desk.stepsReady(FakeAgentClient.approval("solo", hash: "h")), "a single request has nothing to wait for")
    }

    // ---- P3I-14: the decided card says what was decided ---------------------------------

    func testASentDecisionKeepsItsOutcome() async throws {
        let client = FakeAgentClient(windowMs: 30)
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "h1")
        client.approvals["d"] = FakeAgentClient.approval("d", hash: "h2")
        let desk = await desk(client)
        desk.approve(try XCTUnwrap(desk.item("a")))
        desk.deny(try XCTUnwrap(desk.item("d")), reason: nil)
        try await waitFor { client.sent.count == 2 }
        try await waitFor { desk.item("a")?.status == "approved" && desk.item("d")?.status == "denied" }
    }

    // ---- P3I-5 (edit): bound to the version opened --------------------------------------

    func testAnEditOverAVersionThatChangedWritesNothingAndRereads() async {
        let client = FakeAgentClient()
        client.approvals["a"] = FakeAgentClient.approval("a", hash: "opened")
        let desk = await desk(client)
        let opened = try! XCTUnwrap(desk.item("a"))
        client.approvals["a"]?.payloadHash = "meanwhile"
        do {
            try await desk.save(opened, fields: ["body": .string("Hi")])
            XCTFail("the server refuses an edit over another version")
        } catch {
            XCTAssertEqual(error, .rejected(status: 409, code: "payload_changed"))
        }
        XCTAssertEqual(client.edits.count, 0, "nothing was written")
        XCTAssertEqual(desk.item("a")?.payloadHash, "meanwhile", "the card reads the current version")
    }

    // ---- P3I-10: only the changed fields, each in its type ------------------------------

    func testAnEditSendsOnlyChangedFieldsInTheirTypes() throws {
        let item = ApprovalItem(
            id: "a", handle: "APR-a", toolName: "shop__order", status: "pending", title: "Order", subtitle: nil, lines: [],
            requesterName: "Elodie's agent", requesterKind: "agent", createdAt: nil, expiresAt: nil, payloadHash: "h",
            payload: [
                ApprovalField(key: "qty", value: .number(2)),
                ApprovalField(key: "to", value: .array([.string("a@x.example"), .string("b@x.example")])),
                ApprovalField(key: "urgent", value: .bool(false)),
                ApprovalField(key: "note", value: .string("Hello")),
            ],
            editableFields: [
                ApprovalEditableField(field: "qty", label: "Quantity", widget: "number"),
                ApprovalEditableField(field: "to", label: "To", widget: "email-list"),
                ApprovalEditableField(field: "urgent", label: "Urgent", widget: "text"),
                ApprovalEditableField(field: "note", label: "Note", widget: "textarea"),
            ],
            threadId: "t", bundleId: nil, bundlePosition: nil, approveScope: nil, resourceOwnerId: nil, lastFailureMessage: nil)
        var values: [String: String] = [:]
        for field in item.editableFields { values[field.field] = EditPayloadScreen.initialText(item, field.field) }
        XCTAssertEqual(try EditPayloadScreen.changedFields(item, values: values), [:], "nothing changed, nothing sent")
        values["qty"] = "3"
        values["urgent"] = "true"
        XCTAssertEqual(try EditPayloadScreen.changedFields(item, values: values), ["qty": .number(3), "urgent": .bool(true)])
        values["qty"] = "three"
        XCTAssertThrowsError(try EditPayloadScreen.changedFields(item, values: values), "a number that is not one fails the save")
    }

    // ---- P3I-13: the bug report goes once ------------------------------------------------

    private func draft() -> BugDraftItem {
        BugDraftItem(
            draftId: "d", digest: "dg", description: "x", page: "/", userAgent: "ua", reporterEmail: nil, attachments: [],
            attachmentsNotSent: [], serverErrors: [], logs: [], logsTruncated: false, sentMessageId: nil)
    }

    func testABugReportIsSentOnceEvenWhenSendIsTappedTwice() async {
        let client = FakeAgentClient()
        client.bugDelay = .milliseconds(200)
        let desk = AgentDesk(client: client)
        desk.cache(draft: "d", .ready(draft()))
        let d = draft()
        let first = Task { await desk.sendBugDraft(d) }
        let second = Task { await desk.sendBugDraft(d) }
        _ = await (first.value, second.value)
        XCTAssertEqual(client.bugSends, 1)
        XCTAssertEqual(desk.bugDrafts["d"], .sent("msg-1"))
    }

    func testAReportAlreadySentReadsAsSentNotGone() async {
        let client = FakeAgentClient()
        client.bugSend = .failure(.rejected(status: 409, code: "DRAFT_ALREADY_SENT"))
        var sent = draft()
        sent = BugDraftItem(
            draftId: sent.draftId, digest: sent.digest, description: sent.description, page: sent.page, userAgent: sent.userAgent,
            reporterEmail: nil, attachments: [], attachmentsNotSent: [], serverErrors: [], logs: [], logsTruncated: false,
            sentMessageId: "msg-9")
        client.bugDrafts["d"] = sent
        let desk = AgentDesk(client: client)
        let failure = await desk.sendBugDraft(draft())
        XCTAssertNil(failure)
        XCTAssertEqual(desk.bugDrafts["d"], .sent("msg-9"), "the report went out: never \"draft gone\"")
    }

    // ---- P3I-11: VoiceOver hears the decisions ------------------------------------------

    func testEachPhaseChangeIsAnnounced() {
        func row(_ phase: DecisionToastRow.Phase) -> DecisionToastRow {
            DecisionToastRow(
                key: "approval:a", isAccessRequest: false, approves: true, title: "Reply to Amina", steps: [], phase: phase,
                sendsAt: Date().addingTimeInterval(8), windowSeconds: 8)
        }
        let queued = AgentDesk.announcements(old: [], new: [row(.queued)])
        XCTAssertEqual(queued.count, 1)
        XCTAssertTrue(queued[0].contains("Reply to Amina"))
        XCTAssertEqual(AgentDesk.announcements(old: [row(.queued)], new: [row(.queued)]), [], "no repeat without a change")
        XCTAssertEqual(AgentDesk.announcements(old: [row(.queued)], new: [row(.sending)]).count, 1)
        XCTAssertEqual(AgentDesk.announcements(old: [row(.sending)], new: [row(.done)]).count, 1)
    }
}

/// P3I-5: a secret card's typed values are submitted once and every refusal is a sentence.
@MainActor
final class SecretSubmitTests: XCTestCase {
    private func request() -> SecretRequestItem {
        SecretRequestItem(
            id: "sec", kind: "byok", target: ["provider": .string("openai")], status: "pending", hint: nil, canSubmit: true,
            canCancel: true, fields: [SecretField(name: "apiKey", label: nil, secret: true, required: true)],
            destination: [], fixed: [:], agentName: "Elodie's agent", requesterName: "Elodie Vasseur", connectProvider: nil,
            expiresAt: nil)
    }

    private func saved() -> SecretRequestItem {
        let r = request()
        return SecretRequestItem(
            id: r.id, kind: r.kind, target: r.target, status: "saved", hint: "…abcd", canSubmit: false, canCancel: false,
            fields: r.fields, destination: [], fixed: [:], agentName: r.agentName, requesterName: r.requesterName,
            connectProvider: nil, expiresAt: nil)
    }

    func testASaveIsSubmittedOnceAndSettlesTheCard() async {
        let client = FakeAgentClient()
        client.secretAnswers = [.saved(saved(), reconnectToMove: 2)]
        let desk = AgentDesk(client: client)
        let submission = desk.submission(secret: "sec")
        let r = request()
        let first = Task { await submission.submit(r, entered: ["apiKey": "sk-1234abcd"], takeOver: false, desk: desk) }
        let second = Task { await submission.submit(r, entered: ["apiKey": "sk-1234abcd"], takeOver: false, desk: desk) }
        let (a, b) = await (first.value, second.value)
        XCTAssertEqual(client.secretSubmits, ["sec:false"], "a double tap sends once")
        XCTAssertTrue(a || b)
        XCTAssertEqual(desk.secretRequests["sec"]?.status, "saved")
        XCTAssertEqual(submission.reconnectToMove, 2)
        XCTAssertNil(submission.refusal)
    }

    func testAMembersAccountIsReplacedOnlyAfterConfirming() async {
        let client = FakeAgentClient()
        client.secretAnswers = [.takeover(member: "Lucas Pereira"), .saved(saved(), reconnectToMove: 0)]
        let desk = AgentDesk(client: client)
        let submission = desk.submission(secret: "sec")
        let cleared = await submission.submit(request(), entered: ["apiKey": "k"], takeOver: false, desk: desk)
        XCTAssertFalse(cleared, "what was typed waits for the confirm")
        XCTAssertEqual(submission.takeover?.member, "Lucas Pereira")
        XCTAssertNil(desk.secretRequests["sec"])
        let pending = try! XCTUnwrap(submission.takeover)
        let done = await submission.submit(request(), entered: pending.entered, takeOver: true, desk: desk)
        XCTAssertTrue(done)
        XCTAssertEqual(client.secretSubmits, ["sec:false", "sec:true"])
        XCTAssertNil(submission.takeover)
    }

    func testARefusalIsASentenceAndASettledCardRereads() async {
        let client = FakeAgentClient()
        client.secretAnswers = [.refused(.settled)]
        client.secretRows["sec"] = saved()
        let desk = AgentDesk(client: client)
        let submission = desk.submission(secret: "sec")
        let cleared = await submission.submit(request(), entered: ["apiKey": "k"], takeOver: false, desk: desk)
        XCTAssertTrue(cleared, "a settled card keeps nothing typed")
        XCTAssertEqual(submission.refusal, .settled)
        XCTAssertEqual(desk.secretRequests["sec"]?.status, "saved", "the card shows its state from the server")
        XCTAssertFalse(SecretRequestCard.sentence(.settled).isEmpty)
    }

    /// The server's refusals, as the core decodes its envelope (status, code, message, details).
    func testTheServersRefusalsMapToTheCardsWords() {
        func http(_ status: Int32, _ code: String?, _ message: String, _ details: [String: String] = [:]) -> SecretSubmitResult {
            SecretSubmitResult.from(ApiError.Http(
                status: status, code: code, serverMessage: message, traceId: nil, workspaceDeletion: nil, details: details))
        }
        XCTAssertEqual(http(409, "secret_request_busy", "busy"), .refused(.busy))
        XCTAssertEqual(http(409, "CONFLICT", "This request is no longer pending."), .refused(.settled))
        XCTAssertEqual(http(403, "FORBIDDEN", "You cannot save this secret."), .refused(.noPermission))
        XCTAssertEqual(http(404, "NOT_FOUND", "Not found"), .refused(.gone))
        XCTAssertEqual(http(422, "host_not_allowed", "imapHost is not allowed"), .refused(.hostNotAllowed))
        XCTAssertEqual(
            http(400, "BAD_REQUEST", "OpenAI refused this key."), .refused(.refused(reason: "OpenAI refused this key.")))
        XCTAssertEqual(http(502, nil, "unreachable"), .refused(.unreachable))
        XCTAssertEqual(
            http(409, "connection_held_by_member", "held", ["memberName": "Lucas Pereira"]), .takeover(member: "Lucas Pereira"))
        XCTAssertEqual(http(409, "connection_held_by_member", "held"), .takeover(member: nil))
        XCTAssertEqual(SecretSubmitResult.from(ApiError.Offline(traceId: nil, cause: nil)), .refused(.offline))
    }

    /// An approval card's tool panels get the request as the web gives them (ApprovalDetailPanels.tsx).
    func testApprovalPanelPropsCarryTheRequest() throws {
        let item = FakeAgentClient.approval("a1", hash: "h1")
        let json = try XCTUnwrap(ApprovalPanelPropsJSON.of(item, canDecide: true, viewerScopes: ["invoicing:approve"]))
        let props = try XCTUnwrap(JSONValue.parse(json)?.object)
        XCTAssertEqual(props["approvalId"], .string("a1"))
        XCTAssertEqual(props["status"], .string("pending"))
        XCTAssertEqual(props["payloadHash"], .string("h1"))
        XCTAssertEqual(props["canDecide"], .bool(true))
        XCTAssertEqual(props["payload"]?.object?["body"], .string("Hello"))
        XCTAssertEqual(props["viewerScopes"], .array([.string("invoicing:approve")]))
    }
}
