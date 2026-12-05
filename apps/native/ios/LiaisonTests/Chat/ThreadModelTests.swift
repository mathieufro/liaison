// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// One open conversation: cached then fresh, paging back, sends that never duplicate or
/// lose text, edit/delete permissions and rollbacks, reactions, typing, read markers and
/// the socket's events.
@MainActor
final class ThreadModelTests: XCTestCase {
    private var chat: FakeChatClient!

    override func setUp() async throws {
        chat = FakeChatClient()
    }

    private func msg(_ id: String, author: String = "u2", minutesAgo: Double = 10, text: String = "hi", root: String? = nil) -> ChatMessage {
        ChatMessage(
            id: id, threadId: "t1", authorId: author, authorName: author == "me" ? "Elodie Vasseur" : "Amina Cherif",
            content: text, createdAt: Date().addingTimeInterval(-minutesAgo * 60), replyRootId: root)
    }

    private func opened(_ messages: [ChatMessage], hasOlder: Bool = false) async -> ThreadModel {
        chat.pages = [MessagePage(messages: messages, olderCursor: messages.first?.id, hasOlder: hasOlder)]
        let model = ThreadModel(threadId: "t1", me: "me", chat: chat)
        await model.start()
        return model
    }

    func testCachedMessagesShowFirstThenTheServersPage() async {
        chat.cached = [msg("c1")]
        chat.pages = [MessagePage(messages: [msg("m1"), msg("m2")], olderCursor: "m1", hasOlder: true)]
        let model = ThreadModel(threadId: "t1", me: "me", chat: chat)
        let task = Task { await model.start() }
        await task.value
        XCTAssertEqual(model.messages.map(\.id), ["m1", "m2"])
        XCTAssertTrue(model.hasOlder)
        XCTAssertNil(model.failure)
    }

    func testLoadOlderPrependsWithoutDuplicates() async {
        let model = await opened([msg("m3", minutesAgo: 3), msg("m4", minutesAgo: 2)], hasOlder: true)
        chat.pages = [MessagePage(messages: [msg("m1", minutesAgo: 9), msg("m3", minutesAgo: 3)], olderCursor: nil, hasOlder: false)]
        await model.loadOlder()
        XCTAssertEqual(model.messages.map(\.id), ["m1", "m3", "m4"])
        XCTAssertFalse(model.hasOlder)
        XCTAssertEqual(chat.calls.last, "messages:m3")
    }

    func testLoadFailureWithNothingCachedShowsRetry() async {
        chat.failNext = .server
        let model = ThreadModel(threadId: "t1", me: "me", chat: chat)
        await model.start()
        XCTAssertEqual(model.failure, .server)
        XCTAssertTrue(model.loaded)
    }

    func testTimelineHasDaySeparatorsAndGroupsAnAuthorsRun() {
        let cal = Calendar.current
        // Midday, so "two minutes ago" is still today whenever the test runs (just after midnight too).
        let today = cal.date(bySettingHour: 12, minute: 0, second: 0, of: Date())!
        let yesterday = cal.date(byAdding: .day, value: -1, to: today)!
        let items = Timeline.build([
            ChatMessage(id: "a", threadId: "t", authorId: "u2", authorName: "A", content: "1", createdAt: yesterday),
            ChatMessage(id: "b", threadId: "t", authorId: "u2", authorName: "A", content: "2", createdAt: today.addingTimeInterval(-120)),
            ChatMessage(id: "c", threadId: "t", authorId: "u2", authorName: "A", content: "3", createdAt: today.addingTimeInterval(-60)),
            ChatMessage(id: "d", threadId: "t", authorId: "u3", authorName: "B", content: "4", createdAt: today),
        ])
        XCTAssertEqual(items.count, 6)
        guard case .day = items[0], case .message(_, false) = items[1], case .day = items[2],
              case .message(_, false) = items[3], case .message(_, true) = items[4], case .message(_, false) = items[5]
        else { return XCTFail("unexpected timeline \(items)") }
        XCTAssertEqual(Timeline.dayLabel(today), String(localized: "kernel.homeSidebar.today"))
        XCTAssertEqual(Timeline.dayLabel(yesterday), String(localized: "native.conversation.yesterday"))
    }

    // ---- sending -----------------------------------------------------------------------

    func testSendShowsAPendingRowThatTheAnswerReplacesOnce() async {
        let model = await opened([msg("m1")])
        chat.sendDelay = .milliseconds(100)
        model.composer.text = "Hello there"
        let sending = Task { await model.send() }
        let pending = await eventually { model.messages.last?.pending == true }
        XCTAssertTrue(pending)
        XCTAssertEqual(model.composer.text, "", "the composer clears while it sends")
        await sending.value
        XCTAssertEqual(model.messages.map(\.id), ["m1", "srv-1"])
        // The socket echoes it afterwards: no second copy.
        await model.apply(.messageCreated(ChatMessage(id: "srv-1", threadId: "t1", authorId: "me", authorName: "E", content: "Hello there", createdAt: Date())))
        XCTAssertEqual(model.messages.filter { $0.id == "srv-1" }.count, 1)
        XCTAssertEqual(chat.calls.last, "send:Hello there:-:-:-")
    }

    func testEchoBeforeTheAnswerStillLeavesOneMessage() async {
        let model = await opened([])
        chat.sendDelay = .milliseconds(200)
        model.composer.text = "Race"
        let sending = Task { await model.send() }
        _ = await eventually { model.messages.count == 1 }
        await model.apply(.messageCreated(ChatMessage(id: "srv-1", threadId: "t1", authorId: "me", authorName: "E", content: "Race", createdAt: Date())))
        await sending.value
        XCTAssertEqual(model.messages.map(\.id), ["srv-1"])
        XCTAssertFalse(model.messages[0].pending)
    }

    func testFailedSendPutsTheTextBackAndSaysSo() async {
        let model = await opened([])
        model.lostSendRetryDelay = .zero
        chat.sendFailures = [.offline, .offline]
        model.composer.text = "Do not lose me"
        await model.send()
        XCTAssertTrue(model.messages.isEmpty, "never queued silently")
        XCTAssertEqual(model.composer.text, "Do not lose me")
        XCTAssertEqual(model.toast?.text, String(localized: "native.chat.sendOffline"))
    }

    func testRepliesModelSendsUnderItsRootAndMarksRepliesRead() async {
        chat.replies = (msg("root"), [msg("r1", root: "root")])
        let model = ThreadModel(threadId: "t1", rootId: "root", me: "me", chat: chat)
        await model.start()
        XCTAssertEqual(model.root?.id, "root")
        XCTAssertEqual(model.messages.map(\.id), ["r1"])
        XCTAssertTrue(chat.calls.contains("repliesRead:root"))
        model.composer.text = "a reply"
        await model.send()
        XCTAssertEqual(chat.calls.last, "send:a reply:root:-:-")
        // A channel message does not land in the replies list.
        await model.apply(.messageCreated(msg("other")))
        XCTAssertFalse(model.messages.contains { $0.id == "other" })
    }

    /// An agent reply arrives twice (persist-agent-turn: the outbox copy without the turn races
    /// the low-latency copy with it): the turn is kept whichever copy lands last.
    func testAnAgentReplyArrivingTwiceKeepsItsTurn() async {
        let model = await opened([msg("m1")])
        let turn = #"{"turnId":"t-1","timeline":[{"kind":"text","text":"**Done**"}]}"#
        func reply(_ id: String, _ metadata: String) -> ChatMessage {
            var m = msg(id, minutesAgo: 0, text: "**Done**")
            m.authorType = "agent"
            m.metadataJSON = metadata
            return m
        }
        await model.apply(.messageCreated(reply("a1", turn)))
        await model.apply(.messageCreated(reply("a1", #"{"agentAuthorLabel":"x"}"#)))
        XCTAssertTrue(model.messages.first { $0.id == "a1" }!.carriesTimeline, "the thin copy does not drop the turn")
        await model.apply(.messageCreated(reply("a2", #"{"agentAuthorLabel":"x"}"#)))
        await model.apply(.messageCreated(reply("a2", turn)))
        XCTAssertTrue(model.messages.first { $0.id == "a2" }!.carriesTimeline, "the turn replaces the thin copy")
        XCTAssertEqual(model.messages.filter { $0.id == "a2" }.count, 1)
    }

    /// P3T-10: a quote travels by reference. The quoted words never enter the new
    /// message's text; a bar shows it and can remove it.
    func testQuoteIsAReferenceNotCopiedText() async {
        let model = await opened([msg("m1", text: "The **original** line")])
        model.composer.text = "my answer"
        model.quote(model.messages[0])
        XCTAssertEqual(model.composer.text, "my answer", "the excerpt is not written into the draft")
        XCTAssertEqual(model.pendingQuote?.id, "m1")
        await model.send()
        XCTAssertEqual(chat.calls.last, "send:my answer:-:-:m1")
        XCTAssertNil(model.pendingQuote, "sent once")
        XCTAssertEqual(model.messages.last?.content, "my answer")
        // Removing it from the bar: the next send quotes nothing.
        model.quote(model.messages[0])
        model.removeQuote()
        model.composer.text = "plain"
        await model.send()
        XCTAssertEqual(chat.calls.last, "send:plain:-:-:-")
    }

    func testAQuotedMessageDeletedLaterIsNoLongerShown() async {
        var quoting = msg("m2", text: "answer")
        quoting.quote = QuoteRef(messageId: "m1", excerpt: "secret words", authorName: "Amina Cherif")
        let model = await opened([msg("m1", text: "secret words"), quoting])
        XCTAssertTrue(model.quoteVisible(model.messages[1].quote!))
        await model.apply(.messageDeleted(threadId: "t1", messageId: "m1"))
        XCTAssertFalse(model.quoteVisible(model.messages[1].quote!), "a deleted message's words show nowhere")
    }

    func testAFailedSendKeepsItsQuote() async {
        let model = await opened([msg("m1")])
        model.lostSendRetryDelay = .zero
        chat.sendFailures = [.server]
        model.quote(model.messages[0])
        model.composer.text = "x"
        await model.send()
        XCTAssertEqual(model.pendingQuote?.id, "m1")
    }

    // ---- lost answers (P3T-5) ----------------------------------------------------------

    func testALostAnswerIsAskedAgainOnceWithTheSameCorrelationId() async {
        let model = await opened([])
        model.lostSendRetryDelay = .zero
        chat.sendFailures = [.offline]
        model.composer.text = "once"
        await model.send()
        XCTAssertEqual(chat.sentCorrelations.count, 2)
        XCTAssertEqual(Set(chat.sentCorrelations).count, 1, "the retry is the same send")
        XCTAssertEqual(model.messages.map(\.content), ["once"])
        XCTAssertNil(model.toast)
    }

    func testASendStillCommittingIsAskedAgainLater() async {
        let model = await opened([])
        model.inFlightRetryDelay = .zero
        chat.sendFailures = [.rejected(status: 409, code: "IDEMPOTENT_IN_FLIGHT"), .rejected(status: 409, code: "IDEMPOTENT_IN_FLIGHT")]
        model.composer.text = "committing"
        await model.send()
        XCTAssertEqual(chat.sentCorrelations.count, 3)
        XCTAssertEqual(Set(chat.sentCorrelations).count, 1)
        XCTAssertEqual(model.messages.count, 1)
    }

    func testOtherRefusalsAreNotRetried() async {
        let model = await opened([])
        chat.sendFailures = [.rejected(status: 422, code: nil)]
        model.composer.text = "no"
        await model.send()
        XCTAssertEqual(chat.sentCorrelations.count, 1)
        XCTAssertEqual(model.composer.text, "no")
    }

    func testResendingTheRestoredDraftReusesItsCorrelationIdAndAChangedOneDoesNot() async {
        let model = await opened([])
        model.lostSendRetryDelay = .zero
        chat.sendFailures = [.offline, .offline]
        model.composer.text = "again"
        await model.send()
        XCTAssertEqual(model.composer.text, "again")
        let first = chat.sentCorrelations[0]
        await model.send()
        XCTAssertEqual(chat.sentCorrelations.last, first, "the server can apply it once")
        chat.sendFailures = [.offline, .offline]
        model.composer.text = "other"
        await model.send()
        model.composer.text = "other, edited"
        await model.send()
        XCTAssertNotEqual(chat.sentCorrelations.last, chat.sentCorrelations[chat.sentCorrelations.count - 2], "a changed draft is a new message")
    }

    // ---- edit, delete, reactions --------------------------------------------------------

    func testOnlyOwnMessagesAreEditableAndDeletableUnlessAdmin() async {
        let model = await opened([msg("mine", author: "me"), msg("theirs")])
        XCTAssertTrue(model.canEdit(model.messages[0]))
        XCTAssertTrue(model.canDelete(model.messages[0]))
        XCTAssertFalse(model.canEdit(model.messages[1]))
        XCTAssertFalse(model.canDelete(model.messages[1]))
        chat.detail = ThreadDetail(id: "t1", participants: [ChatParticipant(id: "me", name: "E", isAgent: false, role: "admin")])
        await model.apply(.threadChanged(threadId: "t1"))
        XCTAssertFalse(model.canEdit(model.messages[1]), "admins never edit others")
        XCTAssertTrue(model.canDelete(model.messages[1]), "a thread admin may delete any message")
    }

    func testEditAppliesAndRollsBackOnRefusal() async {
        let model = await opened([msg("mine", author: "me", text: "before")])
        let saved = await model.edit(model.messages[0], to: "after")
        XCTAssertTrue(saved)
        XCTAssertEqual(model.messages[0].content, "after")
        XCTAssertNotNil(model.messages[0].editedAt)
        chat.failNext = .server
        let refused = await model.edit(model.messages[0], to: "again")
        XCTAssertFalse(refused)
        XCTAssertEqual(model.messages[0].content, "after")
        XCTAssertNotNil(model.toast)
    }

    func testDeleteLeavesATombstoneWithNoTextFilesOrReactions() async {
        var m = msg("mine", author: "me", text: "secret")
        m.attachments = [ChatAttachment(id: "f", filename: "a.pdf", mimeType: "application/pdf", sizeBytes: 1)]
        m.reactions = [ChatReaction(emoji: "👍", count: 1, reacted: false, users: [])]
        let model = await opened([m])
        await model.delete(model.messages[0])
        XCTAssertTrue(model.messages[0].isDeleted)
        XCTAssertNil(model.messages[0].content)
        XCTAssertTrue(model.messages[0].attachments.isEmpty)
        XCTAssertTrue(model.messages[0].reactions.isEmpty)
        XCTAssertEqual(chat.calls.last, "delete:mine")
        // A delete from elsewhere arrives over the socket.
        let other = await opened([msg("x", text: "gone")])
        await other.apply(.messageDeleted(threadId: "t1", messageId: "x"))
        XCTAssertNil(other.messages[0].content)
    }

    func testReactionToggleAndOthersReactionsFromTheSocket() async {
        let model = await opened([msg("m1")])
        await model.toggleReaction("👍", on: model.messages[0])
        XCTAssertEqual(model.messages[0].reactions.first?.count, 1)
        XCTAssertEqual(model.messages[0].reactions.first?.reacted, true)
        await model.apply(.reaction(threadId: "t1", messageId: "m1", emoji: "👍", userId: "u3", userName: "Lucas", added: true))
        XCTAssertEqual(model.messages[0].reactions.first?.count, 2)
        await model.toggleReaction("👍", on: model.messages[0])
        XCTAssertEqual(model.messages[0].reactions.first?.count, 1)
        XCTAssertEqual(model.messages[0].reactions.first?.reacted, false)
        chat.failNext = .server
        await model.toggleReaction("🎉", on: model.messages[0])
        XCTAssertNil(model.messages[0].reactions.first { $0.emoji == "🎉" }, "rolled back")
    }

    // ---- rollbacks touch only what they changed (P3T-16) -----------------------------

    func testAFailedReactionNeverBringsBackAMessageDeletedMeanwhile() async {
        var reacted = msg("m1", text: "secret")
        reacted.reactions = [ChatReaction(emoji: "👍", count: 1, reacted: true, users: [ReactionUser(id: "me", name: "E")])]
        let model = await opened([reacted])
        chat.writeDelay = .milliseconds(150)
        chat.failNext = .server
        // Un-react, then the message is deleted, then the un-react fails.
        let reacting = Task { await model.toggleReaction("👍", on: model.messages[0]) }
        _ = await eventually { model.messages[0].reactions.isEmpty }
        await model.apply(.messageDeleted(threadId: "t1", messageId: "m1"))
        await reacting.value
        XCTAssertTrue(model.messages[0].isDeleted)
        XCTAssertNil(model.messages[0].content)
        XCTAssertTrue(model.messages[0].reactions.isEmpty)
    }

    func testAFailedDeleteNeverUndoesTheServersOwnDelete() async {
        let model = await opened([msg("mine", author: "me", text: "secret")])
        chat.writeDelay = .milliseconds(150)
        chat.failNext = .server
        let deleting = Task { await model.delete(model.messages[0]) }
        _ = await eventually { model.messages[0].isDeleted }
        await model.apply(.messageDeleted(threadId: "t1", messageId: "mine"))
        await deleting.value
        XCTAssertTrue(model.messages[0].isDeleted)
        XCTAssertNil(model.messages[0].content)
    }

    func testAFailedEditRollsBackTheTextOnlyAndKeepsReactionsThatArrived() async {
        let model = await opened([msg("mine", author: "me", text: "before")])
        chat.writeDelay = .milliseconds(150)
        chat.failNext = .server
        let editing = Task { await model.edit(model.messages[0], to: "after") }
        _ = await eventually { model.messages[0].content == "after" }
        await model.apply(.reaction(threadId: "t1", messageId: "mine", emoji: "🎉", userId: "u2", userName: "Amina", added: true))
        _ = await editing.value
        XCTAssertEqual(model.messages[0].content, "before")
        XCTAssertEqual(model.messages[0].reactions.map(\.emoji), ["🎉"], "the reaction that arrived meanwhile stays")
    }

    func testOwnReactionsFromAnotherDeviceShowAndEchoesChangeNothing() async {
        let model = await opened([msg("m1")])
        await model.apply(.reaction(threadId: "t1", messageId: "m1", emoji: "👍", userId: "me", userName: "E", added: true))
        XCTAssertEqual(model.messages[0].reactions.first?.count, 1, "made on the web, shown here")
        XCTAssertEqual(model.messages[0].reactions.first?.reacted, true)
        // Removed here; the server's echo of that removal arrives after.
        await model.toggleReaction("👍", on: model.messages[0])
        XCTAssertTrue(model.messages[0].reactions.isEmpty)
        await model.apply(.reaction(threadId: "t1", messageId: "m1", emoji: "👍", userId: "me", userName: "E", added: false))
        XCTAssertTrue(model.messages[0].reactions.isEmpty)
        // Added here; its echo does not count it twice.
        await model.toggleReaction("🎉", on: model.messages[0])
        await model.apply(.reaction(threadId: "t1", messageId: "m1", emoji: "🎉", userId: "me", userName: "E", added: true))
        XCTAssertEqual(model.messages[0].reactions.first?.count, 1)
    }

    // ---- replies paging (P3T-22) -------------------------------------------------------

    func testRepliesPageBackWithTheCursor() async {
        chat.replies = (msg("root"), [msg("r3", minutesAgo: 3, root: "root")])
        chat.repliesHasOlder = true
        chat.olderReplies = [MessagePage(messages: [msg("r1", minutesAgo: 9, root: "root")], olderCursor: nil, hasOlder: false)]
        let model = ThreadModel(threadId: "t1", rootId: "root", me: "me", chat: chat)
        await model.start()
        XCTAssertTrue(model.hasOlder)
        await model.loadOlder()
        XCTAssertEqual(model.messages.map(\.id), ["r1", "r3"])
        XCTAssertTrue(chat.calls.contains("replies:root:r3"))
        XCTAssertFalse(model.hasOlder)
    }

    // ---- agents at work (P3T-8) --------------------------------------------------------

    func testTheUsersOwnAgentWorkingShowsInItsDm() async {
        chat.detail = ThreadDetail(id: "t1", participants: [
            ChatParticipant(id: "me", name: "Elodie Vasseur", isAgent: false),
            ChatParticipant(id: "seat-a1", name: "Elodie Vasseur's agent", isAgent: true, agentId: "a1"),
        ])
        let model = await opened([])
        // The agent's frame carries the user whose turn it answers; keyed by the agent.
        await model.apply(.typing(threadId: "t1", userId: "a1", name: "", isAgent: true, started: true, replyRootId: nil))
        XCTAssertTrue(model.agentWorking)
        await model.apply(.typing(threadId: "t1", userId: "a1", name: "", isAgent: true, started: false, replyRootId: nil))
        XCTAssertFalse(model.agentWorking)
    }

    func testAnAgentAnsweringInRepliesShowsThereNotOnTheChannel() async {
        let channel = await opened([])
        await channel.apply(.typing(threadId: "t1", userId: "a1", name: "Support", isAgent: true, started: true, replyRootId: "root"))
        XCTAssertFalse(channel.agentWorking)
        chat.replies = (msg("root"), [])
        let replies = ThreadModel(threadId: "t1", rootId: "root", me: "me", chat: chat)
        await replies.start()
        await replies.apply(.typing(threadId: "t1", userId: "a1", name: "Support", isAgent: true, started: true, replyRootId: "root"))
        XCTAssertTrue(replies.agentWorking)
    }

    // ---- realtime, typing, read --------------------------------------------------------

    func testNewMessageWhileReadingAboveShowsNewActivityBelow() async {
        let model = await opened([msg("m1")])
        model.atBottom = false
        await model.apply(.messageCreated(msg("m2", minutesAgo: 0)))
        XCTAssertTrue(model.newActivityBelow)
        model.atBottom = true
        XCTAssertFalse(model.newActivityBelow)
    }

    func testOpeningAtTheBottomMarksReadOnceAndTellsTheList() async {
        var readIds: [String] = []
        let model = await opened([msg("m1"), msg("m2", minutesAgo: 1)])
        model.onRead = { readIds.append($0) }
        model.appeared()
        _ = await eventually { self.chat.calls.contains("read:t1:m2") }
        XCTAssertEqual(readIds, ["t1"])
        model.appeared()
        XCTAssertEqual(readIds, ["t1"], "the same last message is not marked twice")
        await model.apply(.messageCreated(msg("m3", minutesAgo: 0)))
        _ = await eventually { self.chat.calls.contains("read:t1:m3") }
        XCTAssertTrue(chat.calls.contains("read:t1:m3"))
    }

    func testTypingShowsOthersNeverTheUserAndExpires() async {
        let model = await opened([])
        model.typingTTL = 0.2
        await model.apply(.typing(threadId: "t1", userId: "me", name: "Me", isAgent: false, started: true, replyRootId: nil))
        XCTAssertNil(model.typingLine)
        await model.apply(.typing(threadId: "t1", userId: "u2", name: "Amina", isAgent: false, started: true, replyRootId: nil))
        XCTAssertEqual(model.typingLine, String(format: String(localized: "kernel.threadsUi.typingOne"), "Amina"))
        await model.apply(.typing(threadId: "t1", userId: "u3", name: "Lucas", isAgent: false, started: true, replyRootId: nil))
        await model.apply(.typing(threadId: "t1", userId: "u4", name: "Margot", isAgent: false, started: true, replyRootId: nil))
        XCTAssertEqual(model.typingLine, String(format: String(localized: "kernel.threadsUi.typingMany"), "3"))
        let cleared = await eventually(1) { model.typing.isEmpty }
        XCTAssertTrue(cleared)
    }

    func testEditsFromElsewhereAndReconnectRefetch() async {
        let model = await opened([msg("m1", text: "old")])
        var edited = msg("m1", text: "new")
        edited.editedAt = Date()
        await model.apply(.messageUpdated(edited))
        XCTAssertEqual(model.messages[0].content, "new")
        chat.pages = [MessagePage(messages: [msg("m1"), msg("m9", minutesAgo: 0)], olderCursor: nil, hasOlder: false)]
        await model.apply(.connection(connected: false))
        XCTAssertFalse(model.connected)
        await model.apply(.connection(connected: true))
        XCTAssertEqual(model.messages.map(\.id), ["m1", "m9"], "a reconnect refetches what was missed")
    }

    func testReplyInAnotherScreenBumpsTheRootsCount() async {
        let model = await opened([msg("root")])
        await model.apply(.messageCreated(msg("r1", minutesAgo: 0, root: "root")))
        XCTAssertEqual(model.messages.map(\.id), ["root"])
        XCTAssertEqual(model.messages[0].replyCount, 1)
    }

    func testFiveHundredMessagesBuildTheTimelineFast() {
        let messages = (0..<500).map { i in
            ChatMessage(
                id: "m\(i)", threadId: "t", authorId: "u\(i % 3)", authorName: "A", content: "Line \(i)",
                createdAt: Date().addingTimeInterval(Double(i - 500) * 300))
        }
        measure { _ = Timeline.build(messages) }
    }
}
