// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest
@preconcurrency import LiaisonCore

@testable import Liaison

/// P4 T4.2: the tickets inbox and a ticket (charters `app-tab:tickets:inbox` and `:ticket`).
@MainActor
final class TicketsInboxModelTests: XCTestCase {
    func testPagingFollowsTheCursorToTheEnd() async {
        let client = StubTicketsClient(extra: 7)
        client.pageSize = 3
        let model = TicketsInboxModel(client: client)
        await model.start()
        XCTAssertEqual(model.rows.count, 3)
        while model.hasMore { await model.loadMore() }
        XCTAssertEqual(model.rows.count, 11, "all open: the 4 fixtures and 7 more, every page followed")
        XCTAssertEqual(Set(model.rows.map(\.id)).count, model.rows.count, "no row twice")
        model.stop()
    }

    func testChipsShowACountOnlyOnceCounted() async {
        let client = StubTicketsClient()
        let model = TicketsInboxModel(client: client)
        XCTAssertNil(model.counts[.needsAttention], "no number before the view is counted")
        await model.start()
        XCTAssertEqual(model.counts[.needsAttention], 2)
        XCTAssertEqual(model.counts[.awaitingCustomer], 1)
        XCTAssertEqual(model.counts[.followUps], 1)
        XCTAssertEqual(model.counts[.allOpen], 4)
        model.stop()
    }

    func testALoadFailureIsNeverTheEmptyView() async {
        let client = StubTicketsClient()
        client.failures["fetchPage"] = .server
        let model = TicketsInboxModel(client: client)
        // No cache in this test: a client with nothing cached.
        await model.select(view: .closed)
        XCTAssertTrue(model.rows.isEmpty)
        XCTAssertEqual(model.failure, .server, "the screen shows the error with Retry, not \"No tickets match this view.\"")
        model.stop()
    }

    func testOfflineShowsCachedRowsAndRefusesWrites() async {
        let client = StubTicketsClient()
        client.offline = true
        let model = TicketsInboxModel(client: client)
        await model.start()
        XCTAssertFalse(model.rows.isEmpty, "cached rows show at once offline")
        XCTAssertTrue(model.fromCache)
        XCTAssertEqual(model.failure, .offline)
        await model.assign(["t-1"], to: "u-2")
        XCTAssertEqual(model.toast?.text, String(localized: "native.tickets.offlineWrite"), "a write offline is refused, never queued")
        XCTAssertTrue(client.writes.isEmpty)
        model.stop()
    }

    func testSearchDownKeepsTheViewsWorking() async {
        let client = StubTicketsClient()
        client.failures["search"] = .rejected(status: 503, code: "SEARCH_UNAVAILABLE")
        let model = TicketsInboxModel(client: client)
        model.searchDebounce = .milliseconds(1)
        await model.start()
        model.searchText = "pedal"
        await model.submitSearch()
        XCTAssertTrue(model.searchUnavailable)
        XCTAssertNil(model.failure)
        model.searchText = ""
        await model.submitSearch()
        XCTAssertFalse(model.searchUnavailable)
        XCTAssertFalse(model.rows.isEmpty)
        model.stop()
    }

    func testARealtimeChangeRefreshesRowsInPlace() async {
        let client = StubTicketsClient()
        let model = TicketsInboxModel(client: client)
        model.refreshDebounce = .milliseconds(1)
        await model.start()
        XCTAssertTrue(model.rows.contains { $0.id == "t-3" })
        _ = try? await client.setStatus(ticketId: "t-3", status: "closed")
        model.handle(.ticketChanged(id: "t-3"))
        try? await Task.sleep(for: .milliseconds(200))
        XCTAssertFalse(model.rows.contains { $0.id == "t-3" }, "a row that left the view slides out")
        XCTAssertEqual(model.counts[.allOpen], 3, "chip counts follow the change")
        model.stop()
    }

    func testAGatedCloseReadsSubmittedForApproval() async {
        let client = StubTicketsClient()
        let model = TicketsInboxModel(client: client)
        await model.start()
        await model.close(["t-2"], reason: "resolved", finalReply: nil)
        XCTAssertEqual(model.toast?.text, String(localized: "native.tickets.submittedForApproval"))
        XCTAssertEqual(client.writes.first?.tool, "close")
        XCTAssertNotNil(client.writes.first?.key, "close carries its idempotency key")
        model.stop()
    }

    // ---- review batch 1 (TKT-1, 9, 12, 14) ---------------------------------------------

    func testABulkCloseRetriedAfterALostAnswerReusesEachTicketsKey() async {
        let client = StubTicketsClient()
        let model = TicketsInboxModel(client: client)
        await model.start()
        client.failures["close"] = .offline
        await model.close(["t-2"], reason: "resolved", finalReply: "Fixed")
        await model.close(["t-2"], reason: "resolved", finalReply: "Fixed")
        let keys = client.attempts.filter { $0.tool == "close" }.map(\.key)
        XCTAssertEqual(keys.count, 2)
        XCTAssertEqual(keys[0], keys[1], "the retry after a lost answer carries the first key")
        await model.close(["t-2"], reason: "resolved", finalReply: "Fixed")
        let after = client.attempts.filter { $0.tool == "close" }.map(\.key)
        XCTAssertNotEqual(after[2], after[0], "answered: the next close is a new request")
        model.stop()
    }

    func testABulkActionTriesEveryTicketAndSaysHowManyFailed() async {
        let client = StubTicketsClient()
        let model = TicketsInboxModel(client: client)
        await model.start()
        client.failures["close"] = .server
        await model.close(["t-1", "t-2", "t-3"], reason: "resolved", finalReply: nil)
        XCTAssertEqual(client.attempts.filter { $0.tool == "close" }.count, 3, "every ticket is tried")
        XCTAssertEqual(model.toast?.text, String.localizedStringWithFormat(NSLocalizedString("native.tickets.partialFailed", comment: ""), 1))
        model.stop()
    }

    func testASearchFailureOtherThanTheIndexIsAnErrorWithRetry() async {
        let client = StubTicketsClient()
        let model = TicketsInboxModel(client: client)
        model.searchDebounce = .milliseconds(1)
        await model.start()
        client.failures["search"] = .server
        model.searchText = "pedal"
        await model.submitSearch()
        XCTAssertFalse(model.searchUnavailable, "a 500 is not \"search is temporarily unavailable\"")
        XCTAssertEqual(model.failure, .server)
        client.failures["search"] = .rejected(status: 403, code: "forbidden")
        await model.submitSearch()
        XCTAssertFalse(model.searchUnavailable)
        XCTAssertTrue(TicketsInboxModel.isSearchUnavailable(.rejected(status: 503, code: nil)))
        model.stop()
    }

    func testBulkAudienceAndMergeIntoTheChosenTicket() async {
        let client = StubTicketsClient()
        let model = TicketsInboxModel(client: client)
        await model.start()
        await model.setAudience(["t-1", "t-2"], "b2b")
        XCTAssertEqual(client.writes.filter { $0.tool == "setAudience" }.count, 2)
        await model.merge(["t-1", "t-2", "t-3"], into: "t-2")
        let merges = client.attempts.filter { $0.tool == "merge" }
        XCTAssertEqual(merges.count, 2, "the chosen ticket stays; the two others merge into it")
        XCTAssertEqual(Set(client.mergedInto), ["t-2"])
        model.stop()
    }
}

@MainActor
final class TicketModelTests: XCTestCase {
    func testStreamReadsOldestFirstAndLoadsOlder() async {
        let model = TicketModel(client: StubTicketsClient(), ticketId: "t-1")
        await model.start()
        XCTAssertEqual(model.messages.map(\.id), ["m-1", "m-2", "m-3", "m-4"])
        await model.loadOlder()
        XCTAssertEqual(model.messages.first?.id, "t-1-older", "older messages come before")
        XCTAssertNil(model.detail?.olderCursor, "no more")
        model.stop()
    }

    func testAPendingAgentDraftIsAnApprovalCardNotASentReply() async {
        let model = TicketModel(client: StubTicketsClient(), ticketId: "t-1")
        await model.start()
        XCTAssertEqual(model.detail?.pendingDrafts.map(\.approvalId), ["ap-1"])
        XCTAssertFalse(model.messages.contains { $0.body.contains("full refund") }, "a draft is never in the stream as sent")
        await model.approve(model.detail!.pendingDrafts[0])
        XCTAssertTrue(model.detail?.pendingDrafts.isEmpty ?? false)
        model.stop()
    }

    /// Haptics land with the outcome: approve plays success, a send a light tap, a failed
    /// send an error (DesignSystem/Haptics.swift).
    func testDecisionsAndSendsPlayTheirHaptic() async {
        var played: [Haptics.Kind] = []
        Haptics.recorder = { played.append($0) }
        defer { Haptics.recorder = nil }
        let client = StubTicketsClient()
        let model = TicketModel(client: client, ticketId: "t-1")
        await model.start()
        await model.approve(model.detail!.pendingDrafts[0])
        XCTAssertEqual(played, [.success])
        _ = await model.send(mode: .note, text: "Checked.", cc: [], sessionId: nil, fileIds: [])
        XCTAssertEqual(played.last, .sent)
        client.failures["reply"] = .offline
        _ = await model.send(mode: .reply, text: "Hello", cc: [], sessionId: nil, fileIds: [])
        XCTAssertEqual(played.last, .error)
        model.stop()
    }

    func testAGatedReplyIsPendingAndTheSecondApproverNoteShows() async {
        let client = StubTicketsClient()
        let model = TicketModel(client: client, ticketId: "t-1")
        await model.start()
        let ok = await model.send(mode: .reply, text: "Refund started.", cc: [], sessionId: nil, fileIds: [])
        XCTAssertTrue(ok)
        XCTAssertTrue(model.awaitingSecondApprover)
        XCTAssertEqual(model.toast?.text, String(localized: "native.tickets.replyPending"), "pending, never \"sent\"")
        model.stop()
    }

    func testARetriedSendReusesItsKeyAndANewDraftGetsANewOne() async {
        let client = StubTicketsClient()
        client.failures["reply"] = .offline
        let model = TicketModel(client: client, ticketId: "t-1")
        await model.start()
        let first = await model.send(mode: .reply, text: "Hello", cc: [], sessionId: nil, fileIds: [])
        XCTAssertFalse(first, "the composer keeps the text")
        _ = await model.send(mode: .reply, text: "Hello", cc: [], sessionId: nil, fileIds: [])
        _ = await model.send(mode: .reply, text: "Hello again", cc: [], sessionId: nil, fileIds: [])
        let keys = client.writes.filter { $0.tool == "reply" }.compactMap(\.key)
        XCTAssertEqual(keys.count, 2)
        XCTAssertNotEqual(keys[0], keys[1], "a changed draft is a new request")
        model.stop()
    }

    func testTheLostAnswersKeyIsTheOneSentAgain() async {
        let client = StubTicketsClient()
        client.failures["reply"] = .offline
        let model = TicketModel(client: client, ticketId: "t-1")
        await model.start()
        _ = await model.send(mode: .reply, text: "Same", cc: ["a@example.com"], sessionId: "s1", fileIds: ["f1"])
        client.failures["reply"] = .offline
        _ = await model.send(mode: .reply, text: "Same", cc: ["a@example.com"], sessionId: "s1", fileIds: ["f1"])
        _ = await model.send(mode: .reply, text: "Same", cc: ["a@example.com"], sessionId: "s1", fileIds: ["f1"])
        XCTAssertEqual(client.writes.filter { $0.tool == "reply" }.count, 1)
        // Removing an attachment changes the request: it is a new one.
        _ = await model.send(mode: .reply, text: "Same", cc: ["a@example.com"], sessionId: "s1", fileIds: [])
        let keys = client.writes.filter { $0.tool == "reply" }.compactMap(\.key)
        XCTAssertEqual(keys.count, 2)
        XCTAssertNotEqual(keys[0], keys[1])
        model.stop()
    }

    // ---- review batch 1 (TKT-1, 2, 3, 5) ------------------------------------------------

    func testACloseRetriedAfterALostAnswerReusesItsKey() async {
        let client = StubTicketsClient()
        let model = TicketModel(client: client, ticketId: "t-1")
        await model.start()
        client.failures["close"] = .offline
        await model.close(reason: "resolved", finalReply: "All sorted")
        await model.close(reason: "resolved", finalReply: "All sorted")
        await model.nudge(text: "Any news?")
        client.failures["nudge"] = .server
        await model.nudge(text: "Any news?")
        await model.nudge(text: "Any news?")
        let closes = client.attempts.filter { $0.tool == "close" }.map(\.key)
        XCTAssertEqual(closes.count, 2)
        XCTAssertEqual(closes[0], closes[1], "the customer gets one final reply")
        let nudges = client.attempts.filter { $0.tool == "nudge" }.map(\.key)
        XCTAssertEqual(nudges.count, 3)
        XCTAssertNotEqual(nudges[0], nudges[1], "answered: a new nudge")
        XCTAssertEqual(nudges[1], nudges[2], "a 5xx may have sent it: same key")
        model.stop()
    }

    func testASendStillRunningKeepsItsKey() async {
        let client = StubTicketsClient()
        let model = TicketModel(client: client, ticketId: "t-1")
        await model.start()
        client.failures["reply"] = .offline
        _ = await model.send(mode: .reply, text: "On its way", cc: [], sessionId: nil, fileIds: [])
        client.failures["reply"] = .rejected(status: 409, code: "idempotency_in_flight")
        _ = await model.send(mode: .reply, text: "On its way", cc: [], sessionId: nil, fileIds: [])
        _ = await model.send(mode: .reply, text: "On its way", cc: [], sessionId: nil, fileIds: [])
        let keys = client.attempts.filter { $0.tool == "reply" }.map(\.key)
        XCTAssertEqual(keys.count, 3)
        XCTAssertEqual(Set(keys).count, 1, "409 still running is no answer: the third tap is still the same request")
        XCTAssertEqual(client.writes.filter { $0.tool == "reply" }.count, 1)
        model.stop()
    }

    func testNewTicketKeepsItsKeyWhileTheFirstRunsAndRenewsItAfterAnAnswer() async throws {
        let client = StubTicketsClient()
        let request = NewTicketRequest()
        client.failures["create"] = .rejected(status: 409, code: "idempotency_in_flight")
        _ = try? await request.create(client, subject: "Hinge", contactEmail: nil, contactName: nil, priority: "normal", inboxId: nil, message: nil)
        _ = try await request.create(client, subject: "Hinge", contactEmail: nil, contactName: nil, priority: "normal", inboxId: nil, message: nil)
        _ = try await request.create(client, subject: "Hinge", contactEmail: nil, contactName: nil, priority: "normal", inboxId: nil, message: nil)
        let keys = client.attempts.filter { $0.tool == "create" }.map(\.key)
        XCTAssertEqual(keys[0], keys[1], "the first may still be creating it: same key")
        XCTAssertNotEqual(keys[1], keys[2], "answered: a new ticket is a new request")
        client.failures["create"] = .rejected(status: 422, code: "validation")
        _ = try? await request.create(client, subject: "Other", contactEmail: nil, contactName: nil, priority: "normal", inboxId: nil, message: nil)
        _ = try await request.create(client, subject: "Other", contactEmail: nil, contactName: nil, priority: "normal", inboxId: nil, message: nil)
        let all = client.attempts.filter { $0.tool == "create" }.map(\.key)
        XCTAssertNotEqual(all[3], all[4], "a refusal freed the key on the server")
    }

    func testADraftRewrittenSinceTheCardShowedItIsNotApproved() async {
        let client = StubTicketsClient()
        let model = TicketModel(client: client, ticketId: "t-1")
        await model.start()
        let draft = model.detail!.pendingDrafts[0]
        client.draftTextNow[draft.approvalId] = "A different promise."
        await model.approve(draft)
        XCTAssertTrue(client.writes.filter { $0.tool == "approve" }.isEmpty, "nothing approved")
        XCTAssertEqual(model.toast?.text, String(localized: "kernel.approvalsUi.err.payloadChanged"))
        model.stop()
    }

    func testReopenNeedsWriteNotClose() async {
        let client = StubTicketsClient()
        client.granted = TicketsAbilities(canWrite: false, canReply: false, canClose: true)
        let model = TicketModel(client: client, ticketId: "t-1")
        await model.start()
        await model.reopen()
        XCTAssertTrue(client.writes.filter { $0.tool == "reopen" }.isEmpty)
        model.stop()
    }

    func testInlineFilesAreListed() {
        let item = LiveTicketsClient.message(LiaisonCoreTicketMessageFixtures.withInlineImage)
        XCTAssertEqual(item.attachments.map(\.filename), ["screenshot.png", "invoice.pdf"], "an inline screenshot stays reachable")
    }

    func testTheThreadMapsFirstLineAndThreshold() {
        XCTAssertFalse(ThreadMap.shared.available(messages: 2))
        XCTAssertTrue(ThreadMap.shared.available(messages: 3))
        XCTAssertEqual(ThreadMap.shared.firstLine(text: "Hi Lina,\nThe parcel never arrived."), "The parcel never arrived.")
    }

    func testOnlyMyOwnNotesAreEditable() async {
        let model = TicketModel(client: StubTicketsClient(), ticketId: "t-1")
        await model.start()
        let note = model.messages.first { $0.isNote }!
        XCTAssertTrue(model.canEditNote(note))
        var theirs = note
        theirs.createdBy = "u-2"
        XCTAssertFalse(model.canEditNote(theirs))
        XCTAssertFalse(model.canEditNote(model.messages[0]), "a customer message is never editable")
        model.stop()
    }

    func testWithoutScopesNothingIsOffered() async {
        let client = StubTicketsClient()
        client.granted = .none
        let model = TicketModel(client: client, ticketId: "t-1")
        await model.start()
        XCTAssertFalse(model.abilities.canReply)
        XCTAssertFalse(model.canEditNote(model.messages.first { $0.isNote }!))
        XCTAssertTrue(model.members.isEmpty, "no assign list for a reader")
        model.stop()
    }

    func testAGoneTicketCannotBeOpened() async {
        let model = TicketModel(client: StubTicketsClient(), ticketId: "missing")
        await model.start()
        XCTAssertEqual(model.state, .unavailable)
        model.stop()
    }

    func testOfflineReadsTheCachedTicket() async {
        let client = StubTicketsClient()
        client.offline = true
        let model = TicketModel(client: client, ticketId: "t-1")
        await model.start()
        XCTAssertEqual(model.state, .loaded)
        XCTAssertTrue(model.fromCache)
        await model.setPriority("urgent")
        XCTAssertEqual(model.toast?.text, String(localized: "native.tickets.offlineWrite"))
        model.stop()
    }

    /// S17: offline, the opened ticket reads from the cache; a reply is refused with the
    /// offline words and never sent; back online, the socket's resync refetches it.
    func testOfflineTheCachedTicketShowsAReplyIsRefusedWithItsMessageAndReconnectResyncs() async {
        let client = StubTicketsClient()
        client.offline = true
        let model = TicketModel(client: client, ticketId: "t-1")
        model.reloadDebounce = .milliseconds(1)
        await model.start()
        XCTAssertEqual(model.state, .loaded, "the cached ticket opens offline")
        XCTAssertTrue(model.fromCache)
        XCTAssertEqual(model.info?.row.subject, "Pedal board arrived with a cracked footswitch")
        XCTAssertFalse(model.messages.isEmpty, "its conversation reads from the cache")

        let sent = await model.send(mode: .reply, text: "We are shipping a new one today.", cc: [], sessionId: nil, fileIds: [])
        XCTAssertFalse(sent, "the composer keeps the text")
        XCTAssertEqual(model.toast?.text, String(localized: "native.tickets.offlineWrite"))
        XCTAssertTrue(client.writes.isEmpty, "a write offline is refused, never queued or sent")

        client.offline = false
        _ = try? await client.addNote(ticketId: "t-1", text: "Picked up by the warehouse.", attachmentSessionId: nil, key: "k-elsewhere")
        client.emit(.resync)
        for _ in 0..<50 where model.fromCache || !model.messages.contains(where: { $0.body == "Picked up by the warehouse." }) {
            try? await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertFalse(model.fromCache, "the resync replaced the cached read")
        XCTAssertTrue(model.messages.contains { $0.body == "Picked up by the warehouse." }, "what changed while offline shows")
        model.stop()
    }

    func testFollowupIsNineInTheMorningAcrossADaylightSavingChange() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/Paris")!
        // Saturday 2026-03-28 18:00 Paris; clocks go forward on Sunday the 29th.
        let now = calendar.date(from: DateComponents(year: 2026, month: 3, day: 28, hour: 18))!
        let tomorrow = TicketModel.followupDate(.tomorrow, from: now, calendar: calendar)
        let parts = calendar.dateComponents([.day, .hour, .minute], from: tomorrow)
        XCTAssertEqual(parts.day, 29)
        XCTAssertEqual(parts.hour, 9)
        XCTAssertEqual(parts.minute, 0)
        let week = calendar.dateComponents([.day, .hour], from: TicketModel.followupDate(.nextWeek, from: now, calendar: calendar))
        XCTAssertEqual(week.day, 4)
        XCTAssertEqual(week.hour, 9)
    }
}

@MainActor
final class TicketsPresentationTests: XCTestCase {
    func testAgentAndRoutineAuthorsAreNamedAsAgentsInTheUsersLanguage() {
        XCTAssertEqual(TicketAuthor.agent(name: "Elodie's agent").display, String(format: String(localized: "kernel.agents.ownersAgent"), "Elodie"))
        XCTAssertTrue(TicketAuthor.agent(name: "Support").isAgent)
        XCTAssertEqual(TicketAuthor.routine(name: "Morning triage").display, String(format: String(localized: "native.tickets.routine"), "Morning triage"))
        XCTAssertFalse(TicketAuthor.person(name: "Elodie Vasseur").isAgent)
    }

    func testPillsFollowTheChartersOrder() {
        let row = StubTicketsClient().tickets[0]
        XCTAssertEqual(TicketRowView.pills(for: row), [
            String(localized: "native.tickets.slaRisk"), String(localized: "native.tickets.waitingOnUs"),
            String(localized: "native.tickets.draftReady"), TicketLabels.status("open"),
        ])
    }

    func testScopesCoverTheirChildren() {
        XCTAssertEqual(TicketsAbilities(scopes: ["tickets:tickets"]), .all)
        XCTAssertEqual(TicketsAbilities(scopes: ["*"]), .all)
        XCTAssertEqual(TicketsAbilities(scopes: ["tickets:tickets:read"]), .none)
        XCTAssertEqual(TicketsAbilities(scopes: ["tickets:tickets:reply"]), TicketsAbilities(canWrite: false, canReply: true, canClose: false))
        XCTAssertEqual(TicketsAbilities(scopes: ["ticketsx"]), .none)
    }

    func testQuotedHistoryIsSplitOffAndHTMLReadsAsText() {
        let split = TicketText.splitQuoted("Thanks!\n\nOn Mon, Jonas wrote:\n> Hello")
        XCTAssertEqual(split.body, "Thanks!")
        XCTAssertEqual(split.quoted, "On Mon, Jonas wrote:\n> Hello")
        XCTAssertNil(TicketText.splitQuoted("Just text").quoted)
        XCTAssertEqual(TicketText.plain(fromHTML: "<p>Hi &amp; bye</p><script>alert(1)</script><p>Two<br>lines</p>"), "Hi & bye\n\nTwo\nlines")
    }

    func testServerAgentRepliesAreNeverTheApprovers() {
        let author = LiveTicketsClient.author(LiaisonCoreTicketMessageFixtures.agentReply)
        XCTAssertEqual(author, .agent(name: "Lin's agent"))
    }
}

/// Core message fixtures in the server's shape (the camelCase projection `tickets:get` answers).
enum LiaisonCoreTicketMessageFixtures {
    static var agentReply: LiaisonCore.TicketMessage {
        LiaisonCore.TicketMessage(
            id: "m2", ticketId: "t1", kind: "outbound", fromEmail: "help@acme.test", fromName: "Acme", authorName: "Lin's agent",
            approvedBy: "u1", approverName: "Lin", authorLabel: nil, toEmails: nil, ccEmails: nil, subject: nil, htmlBody: "<p>On it.</p>",
            textBody: "On it.", snippet: nil, sentAt: "2026-12-01T09:30:00.000Z", createdBy: "u1", createdAt: nil, updatedAt: nil,
            attachments: [], approvalRequestId: nil, isAcknowledgement: false, senderAuth: nil)
    }

    static var withInlineImage: LiaisonCore.TicketMessage {
        LiaisonCore.TicketMessage(
            id: "m5", ticketId: "t1", kind: "inbound", fromEmail: "ada@example.com", fromName: "Ada", authorName: nil,
            approvedBy: nil, approverName: nil, authorLabel: nil, toEmails: nil, ccEmails: nil, subject: nil, htmlBody: nil,
            textBody: "See the screenshot.", snippet: nil, sentAt: "2026-12-01T09:30:00.000Z", createdBy: nil, createdAt: nil, updatedAt: nil,
            attachments: [
                LiaisonCore.TicketAttachment(
                    id: "f1", filename: "screenshot.png", mimeType: "image/png", sizeBytes: 1200, thumbnailUrl: nil, disposition: "inline",
                    contentId: "img1", ordinal: nil),
                LiaisonCore.TicketAttachment(
                    id: "f2", filename: "invoice.pdf", mimeType: "application/pdf", sizeBytes: 5000, thumbnailUrl: nil, disposition: "attachment",
                    contentId: nil, ordinal: nil),
            ],
            approvalRequestId: nil, isAcknowledgement: false, senderAuth: nil)
    }
}

@MainActor
final class TicketsRoutingTests: XCTestCase {
    private var store: FakeServerStore!
    private var model: AppModel!

    override func setUp() async throws {
        store = FakeServerStore()
        model = AppModel(servers: store, cloud: FakeCloudSignIn())
        store.signedIn("acme.example.com")
        model.start()
    }

    func testATicketPushOpensOnWorkWithTheInboxUnderneath() {
        model.selectedTab = .you
        model.openPush(["deepLink": "liaison://attention/tickets/ticket/t-41"])
        XCTAssertEqual(model.selectedTab, .work)
        XCTAssertEqual(model.path(for: .work), [.ticketsInbox, .ticket(id: "t-41")])
    }

    func testAWarmLinkReplacesTheWorkStack() {
        model.setPath([.ticketsInbox, .ticket(id: "old")], for: .work)
        model.open(link: "liaison://attention/tickets/ticket/ticket-B2B-12")
        XCTAssertEqual(model.path(for: .work), [.ticketsInbox, .ticket(id: "ticket-B2B-12")])
    }

    func testAColdPushTapWaitsForTheAppThenOpens() {
        let cold = FakeServerStore()
        let app = AppModel(servers: cold, cloud: FakeCloudSignIn())
        cold.signedIn("acme.example.com")
        // The tap that launched the app arrives before the tabs exist.
        app.openPush(["deepLink": "liaison://attention/tickets/ticket/t-7"])
        app.start()
        XCTAssertEqual(app.selectedTab, .work)
        XCTAssertEqual(app.path(for: .work), [.ticketsInbox, .ticket(id: "t-7")])
    }
}
