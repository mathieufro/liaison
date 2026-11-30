// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// The Chats list: sections in the web's order, DM twins and Unread rows shown once,
/// muted rows never loud, channels folded after three, and the row actions with rollback.
@MainActor
final class ChatListTests: XCTestCase {
    private let me = ChatParticipant(id: "me", name: "Elodie Vasseur", isAgent: false)
    private let amina = ChatParticipant(id: "u2", name: "Amina Cherif", isAgent: false)
    private let lucas = ChatParticipant(id: "u3", name: "Lucas Pereira", isAgent: false)
    private let mine = ChatParticipant(id: "a1-seat", name: "Elodie's agent", isAgent: true, agentId: "a1")
    private let support = ChatParticipant(id: "a2-seat", name: "Support", isAgent: true, agentId: "a2")

    private func ago(_ m: Double) -> Date { Date().addingTimeInterval(-m * 60) }

    private func build(_ rows: [ThreadRow], query: String = "", all: Bool = false) -> ChatSections {
        ChatSections.build(rows: rows, me: "me", myName: "Elodie Vasseur", query: query, showAllChannels: all)
    }

    func testSectionsFollowTheWebOrderWithTheUsersOwnAgentFirst() {
        let rows = [
            ThreadRow(id: "support", type: "agent_chat", participants: [me, support], lastActivity: ago(1)),
            ThreadRow(id: "mine", type: "agent_chat", participants: [me, mine], lastActivity: ago(50)),
            ThreadRow(id: "dm", participants: [me, amina], lastActivity: ago(2)),
            ThreadRow(id: "chan", title: "Q4 launch", participants: [me, amina, lucas], lastActivity: ago(3)),
            ThreadRow(id: "unread", participants: [me, lucas], lastActivity: ago(4), unreadCount: 2),
        ]
        let s = build(rows)
        XCTAssertEqual(s.agents.map(\.id), ["mine", "support"])
        XCTAssertEqual(s.agents.map(\.mine), [true, false])
        XCTAssertEqual(s.unread.map(\.id), ["unread"])
        XCTAssertEqual(s.directMessages.map(\.id), ["dm"], "a row in Unread is not repeated below")
        XCTAssertEqual(s.channels.map(\.id), ["chan"])
    }

    func testDmTwinsShowOnceTheMostRecent() {
        let rows = [
            ThreadRow(id: "old", participants: [me, amina], lastActivity: ago(90)),
            ThreadRow(id: "new", participants: [me, amina], lastActivity: ago(5)),
        ]
        XCTAssertEqual(build(rows).directMessages.map(\.id), ["new"])
    }

    func testMutedUnreadStaysInItsSectionNotInUnread() {
        let rows = [ThreadRow(id: "m", participants: [me, amina, lucas], unreadCount: 4, isMuted: true)]
        let s = build(rows)
        XCTAssertTrue(s.unread.isEmpty)
        XCTAssertEqual(s.directMessages.map(\.id), ["m"])
        XCTAssertFalse(ChatSections.needsReading(rows[0]))
    }

    func testChannelsFoldAfterThreePinnedAlwaysShown() {
        var rows = (0..<6).map { ThreadRow(id: "c\($0)", title: "Channel \($0)", participants: [me], lastActivity: ago(Double($0))) }
        rows[5].isPinnedByUser = true
        let s = build(rows)
        XCTAssertEqual(s.channels.map(\.id), ["c5", "c0", "c1"], "the pin first, then the most recent up to three")
        XCTAssertEqual(s.foldedChannels.map(\.id), ["c2", "c3", "c4"])
        XCTAssertEqual(build(rows, all: true).channels.count, 6)
    }

    func testSearchFiltersByNameAndNeverFolds() {
        let rows = (0..<6).map { ThreadRow(id: "c\($0)", title: "Launch \($0)", participants: [me]) }
            + [ThreadRow(id: "dm", participants: [me, amina])]
        let s = build(rows, query: "launch")
        XCTAssertEqual(s.channels.count, 6)
        XCTAssertTrue(s.foldedChannels.isEmpty)
        XCTAssertTrue(s.directMessages.isEmpty)
        XCTAssertEqual(build(rows, query: "amina").directMessages.map(\.id), ["dm"])
        XCTAssertTrue(build(rows, query: "zzz").isEmpty)
    }

    func testNamesAgentsLocalisedPeopleJoinedChannelsByTitle() {
        let agentDM = ThreadRow(id: "a", type: "agent_chat", participants: [me, mine])
        XCTAssertEqual(Conversation.name(agentDM, me: "me"), String(format: String(localized: "kernel.agents.ownersAgent"), "Elodie"))
        let group = ThreadRow(id: "g", participants: [me, amina, lucas])
        XCTAssertTrue(Conversation.name(group, me: "me").contains("Amina Cherif"))
        XCTAssertTrue(Conversation.name(group, me: "me").contains("Lucas Pereira"))
        XCTAssertFalse(Conversation.name(group, me: "me").contains("Elodie"))
        XCTAssertEqual(Conversation.kind(ThreadRow(id: "c", title: "Ops", participants: [me]), me: "me"), .channel)
        // A mention-seated agent does not make a people DM an agent DM.
        XCTAssertEqual(Conversation.kind(type: "thread", title: nil, participants: [me, amina, support], me: "me"), .peopleDM)
    }

    func testExistingDmIsFoundNeverATwin() {
        let rows = [
            ThreadRow(id: "pair", participants: [me, amina], lastActivity: ago(9)),
            ThreadRow(id: "trio", participants: [me, amina, lucas], lastActivity: ago(1)),
            ThreadRow(id: "titled", title: "Amina", participants: [me, amina], lastActivity: ago(1)),
        ]
        XCTAssertEqual(Conversation.existingDM(with: ["u2"], in: rows, me: "me")?.id, "pair")
        XCTAssertEqual(Conversation.existingDM(with: ["u2", "u3"], in: rows, me: "me")?.id, "trio")
        XCTAssertNil(Conversation.existingDM(with: ["u3"], in: rows, me: "me"))
    }

    // ---- AppModel row actions ------------------------------------------------------

    private func signedInModel(_ rows: [ThreadRow]) async -> (AppModel, FakeServerClient) {
        let store = FakeServerStore()
        let client = store.signedIn("acme.example.com")
        client.threadsResult = .success(Rows(rows: rows, fromCache: false))
        let model = AppModel(servers: store, cloud: FakeCloudSignIn())
        model.threadsReloadDebounce = .milliseconds(10)
        model.start()
        _ = await eventually { model.threads.rows.map(\.id) == rows.map(\.id) }
        return (model, client)
    }

    func testPinMuteArchiveChangeTheRowAtOnceAndRollBackOnRefusal() async {
        let (model, client) = await signedInModel([ThreadRow(id: "t1", participants: [me, amina]), ThreadRow(id: "t2", participants: [me, lucas])])
        let ok = await model.setThreadState("t1", pinned: true)
        XCTAssertTrue(ok)
        XCTAssertTrue(model.threads.rows[0].isPinnedByUser)
        XCTAssertEqual(client.fakeChat.calls.last, "state:t1:true:-:-")

        client.fakeChat.failNext = .server
        let refused = await model.setThreadState("t1", muted: true)
        XCTAssertFalse(refused)
        XCTAssertFalse(model.threads.rows[0].isMuted, "rolled back")
        XCTAssertNotNil(model.chatToast, "said so calmly")

        _ = await model.setThreadState("t2", archived: true)
        XCTAssertEqual(model.threads.rows.map(\.id), ["t1"])
    }

    func testSwipeReadZeroesTheCountAndRestoresItOnFailure() async {
        let (model, client) = await signedInModel([ThreadRow(id: "t1", participants: [me, amina], unreadCount: 3)])
        client.fakeChat.failNext = .offline
        await model.markThreadRead("t1")
        XCTAssertEqual(model.threads.rows[0].unreadCount, 3)
        await model.markThreadRead("t1")
        XCTAssertEqual(model.threads.rows[0].unreadCount, 0)
        XCTAssertEqual(client.fakeChat.calls.last, "read:t1:-")
    }

    func testSocketEventsReloadTheListOnce() async {
        let (model, client) = await signedInModel([ThreadRow(id: "t1", participants: [me, amina])])
        client.threadsResult = .success(Rows(rows: [ThreadRow(id: "t1", participants: [me, amina], unreadCount: 1)], fromCache: false))
        client.fakeChat.emit(.threadChanged(threadId: "t1"))
        client.fakeChat.emit(.messageCreated(ChatMessage(id: "m", threadId: "t1", authorId: "u2", authorName: "Amina", createdAt: Date())))
        let updated = await eventually { model.threads.rows.first?.unreadCount == 1 }
        XCTAssertTrue(updated, "new messages and reads from elsewhere update rows without a manual refresh")
    }

    /// P3T-7: a read made on another device (the server's read-state frame) clears the
    /// row's count and its place in Unread, with no reload.
    func testReadsFromAnotherDeviceClearTheCount() async {
        let (model, client) = await signedInModel([ThreadRow(id: "t1", participants: [me, amina], unreadCount: 3)])
        XCTAssertEqual(ChatSections.build(rows: model.threads.rows, me: "u1", myName: "", query: "", showAllChannels: false).unread.map(\.id), ["t1"])
        client.fakeChat.emit(.readState(threadId: "t1", unreadCount: 0))
        let cleared = await eventually { model.threads.rows.first?.unreadCount == 0 }
        XCTAssertTrue(cleared)
    }

    /// P3T-23: the user's id comes from the session, so a conversation opened before the
    /// profile loads still knows the user's own messages.
    func testAConversationOpenedBeforeTheProfileKnowsTheUser() async {
        let store = FakeServerStore()
        let client = store.signedIn("acme.example.com")
        client.profileResult = .failure(.offline)
        client.fakeChat.userId = "u1"
        let model = AppModel(servers: store, cloud: FakeCloudSignIn())
        model.start()
        _ = await eventually { client.calls.contains("loadProfile") || model.phase == .signedIn }
        XCTAssertNil(model.profile)
        let thread = model.makeThreadModel(threadId: "t1", rootId: nil)
        XCTAssertEqual(thread?.me, "u1")
        XCTAssertEqual(model.meId, "u1")
    }

    func testMentionedThreadsComeFromTheAttentionFeed() async {
        let store = FakeServerStore()
        let client = store.signedIn("acme.example.com")
        client.attentionResult = .success(Rows(rows: [
            AttentionRow(id: "a", summary: "", app: "kernel", kind: "mention", occurredAt: nil, urgency: 1, link: "liaison://thread/t9"),
            AttentionRow(id: "b", summary: "", app: "kernel", kind: "approval_request", occurredAt: nil, urgency: 1, link: "liaison://thread/t8"),
        ], fromCache: false))
        let model = AppModel(servers: store, cloud: FakeCloudSignIn())
        model.start()
        _ = await eventually { !model.attention.rows.isEmpty }
        XCTAssertEqual(model.mentionedThreadIds, ["t9"])
    }

    func testLeavingRemovesTheRowAndClosesItsScreen() async {
        let (model, client) = await signedInModel([ThreadRow(id: "t1", participants: [me, amina])])
        model.setPath([.thread(id: "t1", replyRootId: nil, focusMessageId: nil)], for: .threads)
        let left = await model.leaveThread("t1")
        XCTAssertTrue(left)
        XCTAssertTrue(model.threads.rows.isEmpty)
        XCTAssertEqual(model.path(for: .threads), [])
        XCTAssertEqual(client.fakeChat.calls.last, "leave:t1:u1")
    }
}
