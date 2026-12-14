// SPDX-License-Identifier: FSL-1.1-ALv2
import XCTest

@testable import Liaison

/// The chat plumbing under the screens: realtime frames to events, where the bearer token
/// may go, where downloaded files live, cursor paging, and the
/// VoiceOver actions of a message row.
@MainActor
final class ChatPlumbingTests: XCTestCase {
    private func frame(_ entity: String, _ action: String, entityId: String? = nil, _ data: [String: Any]) -> ChatFrame {
        ChatFrame(
            entity: entity, action: action, entityId: entityId,
            string: { data[$0] as? String }, int: { data[$0] as? Int })
    }

    // ---- frames (P3T-7, P3T-8) --------------------------------------------------------

    func testAReadOnAnotherDeviceBecomesAReadStateEvent() {
        let events = frame("read_state", "update", ["forUserId": "u1", "kind": "thread", "threadId": "t1", "unreadCount": 0])
            .events(cached: { _ in nil })
        XCTAssertEqual(events, [.readState(threadId: "t1", unreadCount: 0)])
        let flags = frame("read_state", "update", ["kind": "thread_state", "threadId": "t1", "isMuted": true]).events(cached: { _ in nil })
        XCTAssertEqual(flags, [.threadChanged(threadId: "t1")])
        XCTAssertEqual(frame("read_state", "update", ["kind": "attention", "all": true]).events(cached: { _ in nil }), [])
    }

    func testAnAgentTypingFrameNamesItsThreadInTheEntityIdAndIsKeyedByTheAgent() {
        // The server's agent frame: the thread in entityId, the triggering user in userId.
        let events = frame(
            "typing", "start", entityId: "t1", ["authorType": "agent", "userId": "u1", "agentId": "a1", "replyRootId": "r1"]
        ).events(cached: { _ in nil })
        XCTAssertEqual(events, [.typing(threadId: "t1", userId: "a1", name: "", isAgent: true, started: true, replyRootId: "r1")])
        let person = frame("typing", "stop", ["threadId": "t2", "userId": "u2", "userName": "Amina"]).events(cached: { _ in nil })
        XCTAssertEqual(person, [.typing(threadId: "t2", userId: "u2", name: "Amina", isAgent: false, started: false, replyRootId: nil)])
    }

    func testAMessageFrameUsesTheCachedRowElseAsksForARefetch() {
        let cached = ChatMessage(id: "m1", threadId: "t1", authorId: "u2", authorName: "A", content: "x", createdAt: Date())
        XCTAssertEqual(
            frame("message", "create", ["id": "m1", "threadId": "t1"]).events(cached: { $0 == "m1" ? cached : nil }),
            [.messageCreated(cached), .threadChanged(threadId: "t1")])
        XCTAssertEqual(
            frame("message", "update", ["id": "m9", "threadId": "t1"]).events(cached: { _ in nil }),
            [.messagesChanged(threadId: "t1")])
    }

    // ---- bearer (P3T-2) -----------------------------------------------------------------

    func testTheBearerGoesOnlyToTheServersExactOrigin() {
        let origin = URL(string: "https://acme.example.com")!
        XCTAssertTrue(BearerPolicy.sameOrigin(URL(string: "https://acme.example.com/api/file-relay/x")!, as: origin))
        XCTAssertTrue(BearerPolicy.sameOrigin(URL(string: "https://ACME.example.com:443/x")!, as: origin))
        XCTAssertFalse(BearerPolicy.sameOrigin(URL(string: "http://acme.example.com/x")!, as: origin), "no cleartext downgrade")
        XCTAssertFalse(BearerPolicy.sameOrigin(URL(string: "https://acme.example.com:8443/x")!, as: origin), "another port")
        XCTAssertFalse(BearerPolicy.sameOrigin(URL(string: "https://store.example.net/x")!, as: origin), "another host")
        XCTAssertFalse(BearerPolicy.sameOrigin(URL(string: "https://acme.example.com.evil.net/x")!, as: origin))
    }

    func testARedirectOffTheOriginDropsTheBearer() {
        let original = URL(string: "https://acme.example.com/api/file-relay/x")!
        var away = URLRequest(url: URL(string: "https://bucket.example.net/obj")!)
        away.setValue("Bearer secret", forHTTPHeaderField: "Authorization")
        XCTAssertNil(BearerPolicy.redirected(away, from: original).value(forHTTPHeaderField: "Authorization"))
        var same = URLRequest(url: URL(string: "https://acme.example.com/api/other")!)
        same.setValue("Bearer secret", forHTTPHeaderField: "Authorization")
        XCTAssertEqual(BearerPolicy.redirected(same, from: original).value(forHTTPHeaderField: "Authorization"), "Bearer secret")
    }

    // ---- downloaded files (P3T-14, P3T-19) -----------------------------------------------

    func testFilesLiveUnderTheirServerAndUserAndGoWithTheSession() throws {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("att-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: base) }
        let mine = AttachmentFiles.folder(base: base, server: "https://acme.example.com", userId: "u1")
        let theirs = AttachmentFiles.folder(base: base, server: "https://acme.example.com", userId: "u2")
        let other = AttachmentFiles.folder(base: base, server: "https://other.example.com", userId: "u1")
        XCTAssertNotEqual(mine, theirs)
        XCTAssertNotEqual(mine, other)
        for folder in [mine, theirs, other] {
            try Data("x".utf8).write(to: AttachmentFiles.localURL(in: folder, fileId: "f1", thumbnail: false, filename: "a.txt"))
        }
        AttachmentFiles.wipe(base: base, server: "https://acme.example.com")
        XCTAssertFalse(FileManager.default.fileExists(atPath: mine.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: theirs.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: other.path), "another server's session is not touched")
    }

    func testAnUploadersNameNeverLeavesItsFolder() {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("att-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: base) }
        let folder = base.appendingPathComponent("srv/u1")
        let expected = folder.appendingPathComponent("f1").standardizedFileURL.path
        for name in ["..", ".", "", "  ", "../../etc/passwd", "a/../..", "..\\..\\x"] {
            let url = AttachmentFiles.localURL(in: folder, fileId: "f1", thumbnail: false, filename: name)
            XCTAssertEqual(url.deletingLastPathComponent().standardizedFileURL.path, expected, "name \(name)")
            XCTAssertFalse([".", ".."].contains(url.lastPathComponent), "name \(name)")
        }
        XCTAssertEqual(AttachmentFiles.localURL(in: folder, fileId: "f1", thumbnail: false, filename: "..").lastPathComponent, "f1")
        XCTAssertEqual(AttachmentFiles.localURL(in: folder, fileId: "f1", thumbnail: false, filename: "report.pdf").lastPathComponent, "report.pdf")
    }

    // ---- paging (P3T-11) ----------------------------------------------------------------

    func testTheListFollowsTheCursorToTheLastPage() async throws {
        var asked: [String?] = []
        let pages: [String?: ([Int], String?)] = [nil: ([1, 2], "c1"), "c1": ([3, 4], "c2"), "c2": ([5], nil)]
        let all = try await CursorPaging.all(maxPages: 10) { cursor in
            asked.append(cursor)
            return pages[cursor]!
        }
        XCTAssertEqual(all, [1, 2, 3, 4, 5])
        XCTAssertEqual(asked, [nil, "c1", "c2"])
        let stuck = try await CursorPaging.all(maxPages: 10) { _ in ([0], "same") }
        XCTAssertEqual(stuck.count, 2, "a cursor answered twice ends the walk")
    }

    // ---- VoiceOver (P3T-21) -------------------------------------------------------------

    func testARowsReactionsRepliesAndFilesAreNamedActions() {
        var m = ChatMessage(id: "m1", threadId: "t1", authorId: "u2", authorName: "A", content: "x", createdAt: Date())
        m.reactions = [ChatReaction(emoji: "👍", count: 1, reacted: false, users: [])]
        m.replyCount = 2
        m.attachments = [ChatAttachment(id: "f1", filename: "plan.pdf", mimeType: "application/pdf", sizeBytes: 1)]
        let actions = MessageRow.innerActions(m, showsReplies: true)
        XCTAssertEqual(actions.map(\.id), ["reactions", "replies", "open-f1"])
        XCTAssertEqual(actions[2].label, String(format: String(localized: "native.chat.openFile"), "plan.pdf"))
        XCTAssertEqual(MessageRow.innerActions(m, showsReplies: false).map(\.id), ["reactions", "open-f1"])
        var deleted = m
        ThreadModel.tombstone(&deleted)
        XCTAssertTrue(MessageRow.innerActions(deleted, showsReplies: true).isEmpty)
    }

    func testAReactionStoredAsAShortcodeShowsItsEmojiNeverABox() {
        func shown(_ stored: String) -> String { ChatReaction(emoji: stored, count: 1, reacted: false, users: []).shown }
        XCTAssertEqual(shown("👍"), "👍")
        XCTAssertEqual(shown("thumbsup"), "👍")
        XCTAssertEqual(shown("+1"), "👍")
        XCTAssertEqual(shown(":tada:"), "🎉")
        XCTAssertEqual(shown("thumbsup::skin-tone-3"), "👍")
        XCTAssertEqual(shown("party_parrot"), ":party_parrot:", "an unknown name shows as text")
        let reaction = ChatReaction(emoji: "tada", count: 2, reacted: true, users: [])
        XCTAssertEqual(reaction.id, "tada", "the stored name stays the key the server toggles")
    }

    // ---- a chat with an agent (D35) -----------------------------------------------------

    func testOnlyAChatWithAnAgentDrawsBubblesAndAnswers() {
        let mine = ChatMessage(id: "m1", threadId: "t1", authorId: "me", authorName: "A", content: "x", createdAt: Date())
        var answer = mine
        answer.authorType = "agent"
        var system = mine
        system.authorType = "system"
        XCTAssertEqual(MessageRow.rowLayout(mine, style: .agentChat), .userBubble)
        XCTAssertEqual(MessageRow.rowLayout(answer, style: .agentChat), .agentAnswer)
        XCTAssertEqual(MessageRow.rowLayout(system, style: .agentChat), .log)
        for message in [mine, answer, system] {
            XCTAssertEqual(MessageRow.rowLayout(message, style: .log), .log, "a team thread or a DM keeps its log")
        }
    }
}
