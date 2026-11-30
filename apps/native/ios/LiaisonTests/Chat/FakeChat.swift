// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

@testable import Liaison

/// A scripted chat client: every call is recorded and answers what the test set; events
/// are pushed with `emit`.
@MainActor
final class FakeChatClient: ChatClient {
    private let hub = ChatEventHub()
    private(set) var calls: [String] = []
    var failNext: CoreFailure?
    var threadsResult: [ThreadRow] = []
    var archivedResult: [ThreadRow] = []
    var detail = ThreadDetail(id: "t1", participants: [ChatParticipant(id: "me", name: "Elodie Vasseur", isAgent: false, role: "member")])
    var cached: [ChatMessage]?
    /// Pages answered in order (newest first, then older ones).
    var pages: [MessagePage] = []
    var replies: (root: ChatMessage, replies: [ChatMessage])?
    /// Reply pages answered in order after the first (`replies`) one.
    var olderReplies: [MessagePage] = []
    var repliesHasOlder = false
    /// Failures the next sends throw, in order (then they succeed).
    var sendFailures: [CoreFailure] = []
    /// The correlation id of every send attempt.
    private(set) var sentCorrelations: [String] = []
    var userId: String? = "me"
    var sendDelay: Duration = .zero
    /// How long edits, deletes and reactions take (their failure lands after it).
    var writeDelay: Duration = .zero
    var mentionResults: [MentionCandidate] = []
    var memberResults: [MentionCandidate] = []
    var createdId = "t-new"
    var uploadDirect = true
    let fakeTransport = FakeTransport()
    var transport: ByteTransport { fakeTransport }
    private var sent = 0
    private var sessions = 0
    /// What the server's upload sessions hold: confirmed file ids, minus deleted ones.
    private(set) var sessionFiles: [String: [String]] = [:]
    private var tokenSessions: [String: String] = [:]
    /// Failures the next deletes throw, in order.
    var deleteFailures: [CoreFailure] = []
    var deleteDelay: Duration = .zero

    func emit(_ event: ChatEvent) { hub.send(event) }
    func events() -> AsyncStream<ChatEvent> { hub.stream() }
    var isConnected: Bool { hub.isConnected }
    var presence: [String: String] { hub.presence }
    var subscriberCount: Int { hub.subscriberCount }

    private func record(_ call: String) throws(CoreFailure) {
        calls.append(call)
        if let failure = failNext {
            failNext = nil
            throw failure
        }
    }

    func fetchThreads(archived: Bool) async throws(CoreFailure) -> [ThreadRow] {
        try record("threads:\(archived)")
        return archived ? archivedResult : threadsResult
    }

    func fetchThread(id: String) async throws(CoreFailure) -> ThreadDetail {
        calls.append("thread:\(id)")
        return detail
    }

    func cachedMessages(threadId: String) -> [ChatMessage]? { cached }

    func fetchMessages(threadId: String, before: String?) async throws(CoreFailure) -> MessagePage {
        try record("messages:\(before ?? "newest")")
        return pages.isEmpty ? MessagePage(messages: [], olderCursor: nil, hasOlder: false) : pages.removeFirst()
    }

    func fetchReplies(threadId: String, rootId: String, before: String?) async throws(CoreFailure) -> (root: ChatMessage, page: MessagePage) {
        try record("replies:\(rootId):\(before ?? "newest")")
        guard let replies else { throw .rejected(status: 404, code: nil) }
        if before != nil {
            let page = olderReplies.isEmpty ? MessagePage(messages: [], olderCursor: nil, hasOlder: false) : olderReplies.removeFirst()
            return (replies.root, page)
        }
        return (replies.root, MessagePage(messages: replies.replies, olderCursor: replies.replies.first?.id, hasOlder: repliesHasOlder))
    }

    func send(
        threadId: String, content: String, replyRootId: String?, quote: (messageId: String, excerpt: String)?,
        attachmentSessionId: String?, correlationId: String
    ) async throws(CoreFailure) -> ChatMessage {
        try record("send:\(content):\(replyRootId ?? "-"):\(attachmentSessionId ?? "-"):\(quote?.messageId ?? "-")")
        sentCorrelations.append(correlationId)
        if sendDelay != .zero { try? await Task.sleep(for: sendDelay) }
        if !sendFailures.isEmpty { throw sendFailures.removeFirst() }
        sent += 1
        return ChatMessage(
            id: "srv-\(sent)", threadId: threadId, authorId: "me", authorName: "Elodie Vasseur", content: content,
            createdAt: Date(), replyRootId: replyRootId)
    }

    func edit(threadId: String, messageId: String, content: String) async throws(CoreFailure) -> Date? {
        if writeDelay != .zero { try? await Task.sleep(for: writeDelay) }
        try record("edit:\(messageId):\(content)")
        return Date()
    }

    func delete(threadId: String, messageId: String) async throws(CoreFailure) {
        if writeDelay != .zero { try? await Task.sleep(for: writeDelay) }
        try record("delete:\(messageId)")
    }

    func react(threadId: String, messageId: String, emoji: String, add: Bool) async throws(CoreFailure) {
        if writeDelay != .zero { try? await Task.sleep(for: writeDelay) }
        try record("react:\(messageId):\(emoji):\(add)")
    }

    func markRead(threadId: String, lastMessageId: String?) async throws(CoreFailure) -> Int {
        try record("read:\(threadId):\(lastMessageId ?? "-")")
        return 0
    }

    func markRepliesRead(threadId: String, rootId: String) async throws(CoreFailure) { try record("repliesRead:\(rootId)") }

    func setState(threadId: String, pinned: Bool?, muted: Bool?, archived: Bool?) async throws(CoreFailure) {
        try record("state:\(threadId):\(pinned.map(String.init) ?? "-"):\(muted.map(String.init) ?? "-"):\(archived.map(String.init) ?? "-")")
    }

    func leave(threadId: String, userId: String) async throws(CoreFailure) { try record("leave:\(threadId):\(userId)") }

    func searchMentions(_ query: String) async throws(CoreFailure) -> [MentionCandidate] {
        try record("mentions:\(query)")
        return mentionResults
    }

    func members(_ query: String?) async throws(CoreFailure) -> [MentionCandidate] {
        try record("members:\(query ?? "-")")
        return memberResults
    }

    func createConversation(participantIds: [String], title: String?, discoverable: Bool) async throws(CoreFailure) -> String {
        try record("create:\(participantIds.joined(separator: ",")):\(title ?? "-"):\(discoverable)")
        return createdId
    }

    func agentConversation(agentId: String) async throws(CoreFailure) -> String {
        try record("agentDM:\(agentId)")
        return "t-agent"
    }

    func createUploadSession() async throws(CoreFailure) -> String {
        try record("uploadSession")
        sessions += 1
        return "sess-\(sessions)"
    }

    func requestUpload(sessionId: String, filename: String, mimeType: String, sizeBytes: Int64) async throws(CoreFailure) -> UploadTicket {
        try record("uploadUrl:\(sessionId):\(filename):\(mimeType):\(sizeBytes)")
        tokenSessions["tok-\(filename)"] = sessionId
        return UploadTicket(fileToken: "tok-\(filename)", uploadUrl: URL(string: "https://store.example/put/\(filename)")!, direct: uploadDirect)
    }

    func confirmUpload(fileToken: String, ordinal: Int) async throws(CoreFailure) -> ChatAttachment {
        try record("confirm:\(fileToken):\(ordinal)")
        if let session = tokenSessions[fileToken] { sessionFiles[session, default: []].append("f-\(fileToken)") }
        return ChatAttachment(id: "f-\(fileToken)", filename: String(fileToken.dropFirst(4)), mimeType: "image/png", sizeBytes: 3)
    }

    func relayURL(fileToken: String) -> URL? { URL(string: "https://acme.example.com/api/file-relay/\(fileToken)") }

    func relayHeaders(refreshing: Bool) async throws(CoreFailure) -> [String: String] {
        try record("relayHeaders:\(refreshing)")
        return ["Authorization": refreshing ? "Bearer t2" : "Bearer t"]
    }

    func deleteFile(id: String) async throws(CoreFailure) {
        try record("deleteFile:\(id)")
        if deleteDelay != .zero { try? await Task.sleep(for: deleteDelay) }
        if !deleteFailures.isEmpty { throw deleteFailures.removeFirst() }
        for key in sessionFiles.keys { sessionFiles[key]?.removeAll { $0 == id } }
    }

    func downloadURL(fileId: String, thumbnail: Bool) async throws(CoreFailure) -> URL {
        try record("download:\(fileId)")
        return URL(fileURLWithPath: "/tmp/\(fileId)")
    }

    private(set) var typingSent: [String] = []
    func sendTyping(threadId: String) { typingSent.append(threadId) }
}

/// Records PUTs and answers the scripted statuses (default 200), reporting progress.
final class FakeTransport: ByteTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var _puts: [(url: URL, headers: [String: String])] = []
    var statuses: [String: Int] = [:]
    /// Statuses answered once each, in order, before `statuses` (by host).
    var statusQueue: [String: [Int]] = [:]
    /// How long each PUT takes.
    var putDelay: Duration = .zero
    var throwFor: Set<String> = []

    var puts: [(url: URL, headers: [String: String])] { lock.withLock { _puts } }

    func put(_ data: Data, to url: URL, headers: [String: String], progress: @escaping @Sendable (Double) -> Void) async throws -> Int {
        lock.withLock { _puts.append((url, headers)) }
        if putDelay != .zero { try? await Task.sleep(for: putDelay) }
        if throwFor.contains(url.host ?? "") { throw URLError(.cannotConnectToHost) }
        progress(0.5)
        progress(1)
        let host = url.host ?? ""
        let queued: Int? = lock.withLock {
            guard var q = statusQueue[host], !q.isEmpty else { return nil }
            let first = q.removeFirst()
            statusQueue[host] = q
            return first
        }
        return queued ?? statuses[host] ?? 200
    }
}
