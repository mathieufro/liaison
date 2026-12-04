// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import UIKit

/// The stand-in core's conversations (UI tests, screenshots): the Resonant Audio Labs
/// sample world, a 500-message thread for the scroll budget, and a server that answers
/// sends, edits, deletes, reactions, uploads and new conversations at once. Opening
/// "Studio monitors restock" makes Lucas type for a few seconds.
@MainActor
final class StubChatClient: ChatClient {
    static let me = "u1"
    static let longThreadId = "t-long"

    private let hub = ChatEventHub()
    var offline = false
    private var rows: [ThreadRow]
    private var archived: [ThreadRow]
    private var messagesByThread: [String: [ChatMessage]]
    private var counter = 0

    init() {
        rows = StubChatFixtures.threads
        archived = StubChatFixtures.archived
        messagesByThread = StubChatFixtures.messages
        hub.send(.connection(connected: true))
        hub.send(.presence(["u2": "online", "u3": "online", "u4": "away"]))
    }

    var userId: String? { Self.me }
    var isConnected: Bool { hub.isConnected }
    var presence: [String: String] { hub.presence }
    func events() -> AsyncStream<ChatEvent> { hub.stream() }
    let transport: ByteTransport = StubTransport()

    private func next() -> String {
        counter += 1
        return "s\(counter)"
    }

    private func guardOnline() throws(CoreFailure) {
        if offline { throw .offline }
    }

    func threadRows() -> [ThreadRow] { rows }

    func fetchThreads(archived wantArchived: Bool) async throws(CoreFailure) -> [ThreadRow] {
        try guardOnline()
        return wantArchived ? archived : rows
    }

    func fetchThread(id: String) async throws(CoreFailure) -> ThreadDetail {
        try guardOnline()
        guard let row = (rows + archived).first(where: { $0.id == id }) else { throw .rejected(status: 404, code: "NOT_FOUND") }
        var participants = row.participants
        if let i = participants.firstIndex(where: { $0.id == Self.me }) { participants[i].role = "owner" }
        return ThreadDetail(
            id: row.id, title: row.title, type: row.type, discoverable: row.discoverable,
            topic: row.title == nil ? nil : StubChatFixtures.topic,
            description: row.title == nil ? nil : StubChatFixtures.channelDescription,
            participants: participants, isMuted: row.isMuted, isPinned: row.isPinned, isPinnedByUser: row.isPinnedByUser)
    }

    func cachedMessages(threadId: String) -> [ChatMessage]? { offline ? channel(threadId) : nil }

    private func channel(_ threadId: String) -> [ChatMessage] {
        (messagesByThread[threadId] ?? []).filter { $0.replyRootId == nil || $0.alsoInChannel }
    }

    func fetchMessages(threadId: String, before: String?) async throws(CoreFailure) -> MessagePage {
        try guardOnline()
        if threadId == "t2" { startTyping(threadId) }
        let all = channel(threadId)
        let end = before.flatMap { cursor in all.firstIndex { $0.id == cursor } } ?? all.count
        let start = max(0, end - 50)
        let page = Array(all[start..<end])
        return MessagePage(messages: page, olderCursor: page.first?.id, hasOlder: start > 0)
    }

    private func startTyping(_ threadId: String) {
        let hub = hub
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(600))
            hub.send(.typing(threadId: threadId, userId: "u3", name: "Lucas Pereira", isAgent: false, started: true, replyRootId: nil))
        }
    }

    func fetchReplies(threadId: String, rootId: String, before: String?) async throws(CoreFailure) -> (root: ChatMessage, page: MessagePage) {
        try guardOnline()
        let all = messagesByThread[threadId] ?? []
        guard let root = all.first(where: { $0.id == rootId }) else { throw .rejected(status: 404, code: "NOT_FOUND") }
        let replies = all.filter { $0.replyRootId == rootId }
        let end = before.flatMap { cursor in replies.firstIndex { $0.id == cursor } } ?? replies.count
        let start = max(0, end - 50)
        let page = Array(replies[start..<end])
        return (root, MessagePage(messages: page, olderCursor: page.first?.id, hasOlder: start > 0))
    }

    func send(
        threadId: String, content: String, replyRootId: String?, quote: (messageId: String, excerpt: String)?,
        attachmentSessionId: String?, correlationId: String
    ) async throws(CoreFailure) -> ChatMessage {
        try guardOnline()
        try? await Task.sleep(for: .milliseconds(150))
        var message = ChatMessage(
            id: next(), threadId: threadId, authorId: Self.me, authorName: StubFixtures.profile.name, content: content,
            createdAt: Date(), replyRootId: replyRootId, attachments: uploaded)
        if let quote {
            let author = messagesByThread[threadId]?.first { $0.id == quote.messageId }?.authorName ?? ""
            message.quote = QuoteRef(messageId: quote.messageId, excerpt: quote.excerpt, authorName: author)
        }
        uploaded = []
        messagesByThread[threadId, default: []].append(message)
        if let replyRootId, let i = messagesByThread[threadId]?.firstIndex(where: { $0.id == replyRootId }) {
            messagesByThread[threadId]?[i].replyCount += 1
        }
        if let i = rows.firstIndex(where: { $0.id == threadId }) {
            rows[i].preview = ChatText.plain(content)
            rows[i].lastActivity = message.createdAt
            rows[i].lastAuthorId = Self.me
            rows[i].lastAuthorName = StubFixtures.profile.name
        }
        hub.send(.messageCreated(message))
        return message
    }

    func edit(threadId: String, messageId: String, content: String) async throws(CoreFailure) -> Date? {
        try guardOnline()
        let now = Date()
        if let i = messagesByThread[threadId]?.firstIndex(where: { $0.id == messageId }) {
            messagesByThread[threadId]?[i].content = content
            messagesByThread[threadId]?[i].editedAt = now
        }
        return now
    }

    func delete(threadId: String, messageId: String) async throws(CoreFailure) {
        try guardOnline()
        if let i = messagesByThread[threadId]?.firstIndex(where: { $0.id == messageId }) {
            ThreadModel.tombstone(&messagesByThread[threadId]![i])
        }
    }

    func react(threadId: String, messageId: String, emoji: String, add: Bool) async throws(CoreFailure) {
        try guardOnline()
        if let i = messagesByThread[threadId]?.firstIndex(where: { $0.id == messageId }) {
            ThreadModel.applyReaction(
                &messagesByThread[threadId]![i], emoji: emoji, userId: Self.me, userName: StubFixtures.profile.name, added: add, mine: true)
        }
    }

    func markRead(threadId: String, lastMessageId: String?) async throws(CoreFailure) -> Int {
        try guardOnline()
        if let i = rows.firstIndex(where: { $0.id == threadId }) { rows[i].unreadCount = 0 }
        return 0
    }

    func markRepliesRead(threadId: String, rootId: String) async throws(CoreFailure) { try guardOnline() }

    func setState(threadId: String, pinned: Bool?, muted: Bool?, archived isArchived: Bool?) async throws(CoreFailure) {
        try guardOnline()
        if let i = rows.firstIndex(where: { $0.id == threadId }) {
            if let pinned { rows[i].isPinnedByUser = pinned }
            if let muted { rows[i].isMuted = muted }
            if isArchived == true {
                var row = rows.remove(at: i)
                row.isArchived = true
                archived.append(row)
            }
        } else if isArchived == false, let i = archived.firstIndex(where: { $0.id == threadId }) {
            var row = archived.remove(at: i)
            row.isArchived = false
            rows.append(row)
        }
    }

    func leave(threadId: String, userId: String) async throws(CoreFailure) {
        try guardOnline()
        rows.removeAll { $0.id == threadId }
    }

    func searchMentions(_ query: String) async throws(CoreFailure) -> [MentionCandidate] {
        try guardOnline()
        let q = query.lowercased()
        return StubChatFixtures.directory.filter { $0.label.lowercased().contains(q) }
    }

    func members(_ query: String?) async throws(CoreFailure) -> [MentionCandidate] {
        try guardOnline()
        return StubChatFixtures.directory.filter { $0.kind == .user }
    }

    func createConversation(participantIds: [String], title: String?, discoverable: Bool) async throws(CoreFailure) -> String {
        try guardOnline()
        let id = "t-new-\(next())"
        let people = participantIds.compactMap { pid in StubChatFixtures.directory.first { $0.id == pid } }
            .map { ChatParticipant(id: $0.id, name: $0.label, isAgent: false) }
        rows.insert(
            ThreadRow(
                id: id, title: title, handle: id, discoverable: discoverable,
                participants: [StubChatFixtures.meSeat] + people, lastActivity: Date()),
            at: 0)
        return id
    }

    func agentConversation(agentId: String) async throws(CoreFailure) -> String {
        try guardOnline()
        if let existing = rows.first(where: { $0.participants.contains { $0.isAgent && $0.agentId == agentId } && $0.title == nil }) {
            return existing.id
        }
        return "t1"
    }

    // Uploads: the stub stores nothing; confirmed files ride the next send.
    private var uploaded: [ChatAttachment] = []
    private var tickets: [String: (String, String, Int64)] = [:]

    func createUploadSession() async throws(CoreFailure) -> String {
        try guardOnline()
        return "session-\(next())"
    }

    func requestUpload(sessionId: String, filename: String, mimeType: String, sizeBytes: Int64) async throws(CoreFailure) -> UploadTicket {
        try guardOnline()
        let token = "token-\(next())"
        tickets[token] = (filename, mimeType, sizeBytes)
        return UploadTicket(fileToken: token, uploadUrl: URL(string: "https://\(StubServerStore.stubHost)/upload/\(token)")!, direct: true)
    }

    func confirmUpload(fileToken: String, ordinal: Int) async throws(CoreFailure) -> ChatAttachment {
        try guardOnline()
        let (name, type, size) = tickets[fileToken] ?? ("file", "application/octet-stream", 0)
        let file = ChatAttachment(id: "f-\(fileToken)", filename: name, mimeType: type, sizeBytes: size)
        uploaded.append(file)
        return file
    }

    func relayURL(fileToken: String) -> URL? { URL(string: "https://\(StubServerStore.stubHost)/relay/\(fileToken)") }
    func relayHeaders(refreshing: Bool) async throws(CoreFailure) -> [String: String] { [:] }

    func deleteFile(id: String) async throws(CoreFailure) {
        try guardOnline()
        uploaded.removeAll { $0.id == id }
    }

    func downloadURL(fileId: String, thumbnail: Bool) async throws(CoreFailure) -> URL {
        try guardOnline()
        let name = (messagesByThread.values.joined().flatMap(\.attachments) + uploaded).first { $0.id == fileId }?.filename ?? "file.txt"
        let folder = AttachmentFiles.folder(server: StubServerStore.stubHost, userId: Self.me)
        let url = AttachmentFiles.localURL(in: folder, fileId: fileId, thumbnail: thumbnail, filename: name)
        if !FileManager.default.fileExists(atPath: url.path) {
            // Drawn and written off the main thread, as the live client's download arrives:
            // the stand-in must not charge a scroll over its pictures with work the server does.
            let picture = name.hasSuffix(".jpg") || name.hasSuffix(".png")
            await Task.detached(priority: .userInitiated) {
                let data = picture ? StubChatFixtures.sampleImageData : Data(StubChatFixtures.sampleFileText.utf8)
                try? data.write(to: url)
            }.value
        }
        return url
    }

    func sendTyping(threadId: String) {}
}

/// UI tests can upload without a network: the stub's PUT answers 200 with progress steps.
struct StubTransport: ByteTransport {
    func put(_ data: Data, to url: URL, headers: [String: String], progress: @escaping @Sendable (Double) -> Void) async throws -> Int {
        for step in 1...4 {
            try? await Task.sleep(for: .milliseconds(150))
            progress(Double(step) / 4)
        }
        return 200
    }
}

@MainActor
enum StubChatFixtures {
    private static func ago(_ minutes: Double) -> Date { Date().addingTimeInterval(-minutes * 60) }

    static let meSeat = ChatParticipant(id: "u1", name: "Elodie Vasseur", isAgent: false)
    static let amina = ChatParticipant(id: "u2", name: "Amina Cherif", isAgent: false)
    static let lucas = ChatParticipant(id: "u3", name: "Lucas Pereira", isAgent: false)
    static let margot = ChatParticipant(id: "u4", name: "Margot Dufour", isAgent: false)
    static let tobias = ChatParticipant(id: "u5", name: "Tobias Braun", isAgent: false)
    static let myAgent = ChatParticipant(id: "a1-seat", name: "Elodie's agent", isAgent: true, agentId: "a1")
    static let support = ChatParticipant(id: "a2-seat", name: "Support", isAgent: true, agentId: "a2")

    static let topic = "Restock planning for the studio monitor line"
    static let channelDescription = "Where the team plans stock, suppliers and shipping dates."

    static let directory: [MentionCandidate] = [
        MentionCandidate(id: "u2", label: "Amina Cherif", secondaryLabel: "amina@resonantaudiolabs.example", kind: .user),
        MentionCandidate(id: "u3", label: "Lucas Pereira", secondaryLabel: "lucas@resonantaudiolabs.example", kind: .user),
        MentionCandidate(id: "u4", label: "Margot Dufour", secondaryLabel: "margot@resonantaudiolabs.example", kind: .user),
        MentionCandidate(id: "u5", label: "Tobias Braun", secondaryLabel: "tobias@resonantaudiolabs.example", kind: .user),
        MentionCandidate(id: "a2", label: "Support", secondaryLabel: nil, kind: .agent),
    ]

    static let threads: [ThreadRow] = [
        ThreadRow(
            id: StubAgentClient.agentThread, title: "Shipping for Amina", handle: "shipping-amina",
            participants: [meSeat, myAgent, support], preview: "Is Amina's cable in stock?", lastActivity: ago(1),
            lastAuthorId: "u1", lastAuthorName: "Elodie Vasseur"),
        ThreadRow(
            id: "t1", type: "agent_chat", participants: [meSeat, myAgent],
            preview: "The supplier confirmed delivery for Thursday.", lastActivity: ago(3), lastAuthorId: "a1-seat",
            lastAuthorName: "Elodie's agent", lastAuthorIsAgent: true),
        ThreadRow(
            id: "t6", type: "agent_chat", participants: [meSeat, support], preview: "Ticket 1042 is answered.",
            lastActivity: ago(200), lastAuthorName: "Support", lastAuthorIsAgent: true),
        ThreadRow(
            id: "t2", title: "Studio monitors restock", handle: "studio-monitors", discoverable: true,
            participants: [meSeat, amina, lucas, margot], preview: "can you check the warehouse count?", lastActivity: ago(26),
            lastAuthorId: "u3", lastAuthorName: "Lucas Pereira", unreadCount: 2),
        ThreadRow(
            id: "t3", participants: [meSeat, amina], preview: "Thanks, I'll send it tonight.", lastActivity: ago(80),
            lastAuthorId: "u2", lastAuthorName: "Amina Cherif"),
        ThreadRow(
            id: "t4", title: "Q4 launch", handle: "q4-launch", participants: [meSeat, margot, tobias],
            preview: "the checklist is up to date.", lastActivity: ago(300), lastAuthorId: "u4", lastAuthorName: "Margot Dufour",
            isPinnedByUser: true),
        ThreadRow(
            id: "t5", participants: [meSeat, lucas, tobias], preview: "Lunch at 12:30?", lastActivity: ago(500),
            lastAuthorId: "u5", lastAuthorName: "Tobias Braun", unreadCount: 1, isMuted: true),
        ThreadRow(
            id: longThreadId, title: "Support escalations", handle: "support-escalations", participants: [meSeat, amina, lucas],
            preview: "Closing the loop on this one.", lastActivity: ago(900), lastAuthorId: "u2", lastAuthorName: "Amina Cherif"),
        ThreadRow(
            id: "t7", title: "Dealers", handle: "dealers", participants: [meSeat, tobias], preview: "New price list attached.",
            lastActivity: ago(1500), lastAuthorId: "u5", lastAuthorName: "Tobias Braun"),
        ThreadRow(
            id: "t8", title: "Firmware", handle: "firmware", participants: [meSeat, lucas], preview: "2.4.1 is out.",
            lastActivity: ago(2500), lastAuthorId: "u3", lastAuthorName: "Lucas Pereira"),
        ThreadRow(
            id: "t9", title: "Trade shows", handle: "trade-shows", participants: [meSeat, margot], preview: "Booth confirmed.",
            lastActivity: ago(4000), lastAuthorId: "u4", lastAuthorName: "Margot Dufour"),
    ]

    static var longThreadId: String { StubChatClient.longThreadId }

    static let archived: [ThreadRow] = [
        ThreadRow(
            id: "t-old", title: "Summer sale 2026", handle: "summer-sale", participants: [meSeat, amina],
            preview: "Wrapped up, thanks all.", lastActivity: ago(60 * 24 * 40), lastAuthorId: "u2",
            lastAuthorName: "Amina Cherif", isArchived: true),
    ]

    private static func message(
        _ id: String, _ thread: String, _ author: ChatParticipant, _ text: String, _ minutesAgo: Double,
        replyRootId: String? = nil, replyCount: Int = 0, reactions: [ChatReaction] = [], attachments: [ChatAttachment] = [],
        edited: Bool = false
    ) -> ChatMessage {
        let created = ago(minutesAgo)
        return ChatMessage(
            id: id, threadId: thread, authorId: author.id, authorName: author.name, authorType: author.isAgent ? "agent" : "user",
            content: text, createdAt: created, editedAt: edited ? created.addingTimeInterval(60) : nil, replyRootId: replyRootId,
            replyCount: replyCount, replyAuthors: replyCount > 0 ? ["Amina Cherif"] : [], reactions: reactions,
            attachments: attachments)
    }

    static let messages: [String: [ChatMessage]] = {
        var out: [String: [ChatMessage]] = [:]
        // An earlier answer from Support: a persisted agent reply with a file, a reaction and
        // replies (the conversation keeps those around the turn it draws).
        var earlier = message(
            "ma-0", StubAgentClient.agentThread, support, "Amina's last order shipped on Monday.", 30, replyCount: 2,
            reactions: [ChatReaction(emoji: "👍", count: 1, reacted: true, users: [ReactionUser(id: "u1", name: "Elodie Vasseur")])],
            attachments: [ChatAttachment(id: "f-ship", filename: "shipping-note.pdf", mimeType: "application/pdf", sizeBytes: 64_000)])
        earlier.agentId = StubAgentClient.roleAgent
        earlier.turnId = "turn-earlier"
        earlier.metadataJSON = #"{"turnId":"turn-earlier","timeline":[{"kind":"text","text":"Amina's last order shipped on **Monday**.","itemId":"e-text"}]}"#
        out[StubAgentClient.agentThread] = [
            earlier,
            message("ma-1", StubAgentClient.agentThread, meSeat, "Is Amina's cable in stock? Draft her a reply.", 2),
        ]
        out["t1"] = [
            message("m1-1", "t1", meSeat, "Can you check when the KT-8 monitors arrive?", 60 * 26),
            message("m1-2", "t1", myAgent, "I asked the supplier. I'll tell you as soon as they answer.", 60 * 26 - 1),
            message("m1-3", "t1", myAgent, "The supplier confirmed delivery for Thursday.", 3),
        ]
        out["t2"] = [
            message("m2-1", "t2", margot, "Morning! Where are we on the KT-8 restock? 📦", 60 * 25),
            message(
                "m2-2", "t2", amina, "Supplier says Thursday. I put the order confirmation here.", 60 * 25 - 2,
                replyCount: 2, reactions: [ChatReaction(emoji: "👍", count: 2, reacted: true, users: [ReactionUser(id: "u1", name: "Elodie Vasseur"), ReactionUser(id: "u4", name: "Margot Dufour")])],
                attachments: [ChatAttachment(id: "f-po", filename: "order-confirmation.pdf", mimeType: "application/pdf", sizeBytes: 182_400)]),
            message("m2-r1", "t2", lucas, "Do we have the tracking number?", 60 * 24, replyRootId: "m2-2"),
            message("m2-r2", "t2", amina, "Not yet, they send it on dispatch.", 60 * 24 - 3, replyRootId: "m2-2"),
            message("m2-3", "t2", meSeat, "Great. @[Lucas Pereira](user:u3) can you plan the shelf space?", 60 * 3, edited: true),
            message(
                "m2-4", "t2", lucas, "Here is the current shelf.", 30,
                attachments: [ChatAttachment(id: "f-shelf", filename: "shelf.jpg", mimeType: "image/jpeg", sizeBytes: 240_000)]),
            message("m2-5", "t2", lucas, "can you check the warehouse count?", 26),
        ]
        var deleted = message("m3-2", "t3", amina, "", 85)
        ThreadModel.tombstone(&deleted)
        out["t3"] = [
            message("m3-1", "t3", meSeat, "Could you send me the dealer quote for Atelier Nord?", 90),
            deleted,
            message("m3-3", "t3", amina, "Thanks, I'll send it tonight.", 80),
        ]
        out["t4"] = [message("m4-1", "t4", margot, "the checklist is up to date.", 300)]
        out["t5"] = [message("m5-1", "t5", tobias, "Lunch at 12:30?", 500)]
        out["t6"] = [message("m6-1", "t6", support, "Ticket 1042 is answered.", 200)]
        out["t7"] = []
        out["t8"] = [message("m8-1", "t8", lucas, "2.4.1 is out.", 2500)]
        out["t9"] = [message("m9-1", "t9", margot, "Booth confirmed.", 4000)]
        let authors = [meSeat, amina, lucas]
        let lines = [
            "Customer reports crackling on the left channel after the update.",
            "Can you ask for the serial number and the firmware version?",
            "Done, waiting for the answer.",
            "They sent a video, the noise starts after about ten minutes.",
            "Looks like the known thermal issue. Replacement unit?",
            "Yes, ship a replacement and ask for the faulty one back.",
            "Closing the loop on this one.",
        ]
        // The scroll budget's thread (S21) holds what real rows hold: every 7th a mention
        // chip, every 5th reactions, every 13th a picture.
        // `-LiaisonStubStreamLong` (S21 with an agent): every fourth row is an agent's reply
        // drawn as its turn, and an agent streams a long answer at the foot.
        let agentHeavy = ProcessInfo.processInfo.arguments.contains(StubAgentClient.streamLongArg)
        out[StubChatClient.longThreadId] = (0..<500).map { i in
            if agentHeavy, i % 4 == 2 {
                let text = lines[i % lines.count] + " **" + lines[(i + 2) % lines.count] + "**"
                var reply = message("long-\(i)", StubChatClient.longThreadId, support, text, Double(500 - i) * 7 + 900)
                reply.agentId = StubAgentClient.roleAgent
                reply.turnId = "turn-long-\(i)"
                let timeline: [[String: Any]] = [
                    ["kind": "tool", "toolCallId": "c-\(i)", "itemId": "c-\(i)"],
                    ["kind": "text", "text": text, "itemId": "t-\(i)"],
                ]
                let meta: [String: Any] = [
                    "turnId": "turn-long-\(i)", "timeline": timeline,
                    "toolCalls": [["toolCallId": "c-\(i)", "toolName": "tickets__get", "status": "completed", "readOnly": true, "appLabel": "Tickets"]],
                ]
                reply.metadataJSON = (try? JSONSerialization.data(withJSONObject: meta)).flatMap { String(data: $0, encoding: .utf8) }
                return reply
            }
            let author = authors[(i / 3) % authors.count]
            var text = lines[i % lines.count] + (i % 11 == 0 ? " " + lines[(i + 3) % lines.count] : "")
            if i % 7 == 0 { text = "@[Amina Cherif](user:u2) " + text }
            let reactions = i % 5 == 0
                ? [ChatReaction(emoji: "👍", count: 2, reacted: i % 10 == 0, users: [ReactionUser(id: "u2", name: "Amina Cherif"), ReactionUser(id: "u3", name: "Lucas Pereira")]),
                   ChatReaction(emoji: "🎉", count: 1, reacted: false, users: [ReactionUser(id: "u3", name: "Lucas Pereira")])]
                : []
            let files = i % 13 == 0
                ? [ChatAttachment(id: "f-long-\(i)", filename: "unit-\(i).jpg", mimeType: "image/jpeg", sizeBytes: 240_000)]
                : []
            return message(
                "long-\(i)", StubChatClient.longThreadId, author, text, Double(500 - i) * 7 + 900,
                reactions: reactions, attachments: files)
        }
        return out
    }()

    nonisolated static let sampleFileText = "Order confirmation\nKT-8 studio monitors x 24\nDelivery: Thursday\n"

    /// The sample picture, drawn once.
    nonisolated static let sampleImageData = sampleImage()

    /// A small picture drawn on the fly (a shelf in the brand's colours).
    nonisolated static func sampleImage() -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 480, height: 320))
        let image = renderer.image { context in
            UIColor(red: 0.93, green: 0.91, blue: 0.97, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: 480, height: 320))
            UIColor(red: 0.42, green: 0.33, blue: 0.85, alpha: 1).setFill()
            for row in 0..<3 {
                context.fill(CGRect(x: 30, y: 90 + row * 80, width: 420, height: 10))
                for box in 0..<5 {
                    context.fill(CGRect(x: 40 + box * 80, y: 40 + row * 80, width: 60, height: 48))
                }
            }
        }
        return image.jpegData(compressionQuality: 0.8) ?? Data()
    }
}
#endif
