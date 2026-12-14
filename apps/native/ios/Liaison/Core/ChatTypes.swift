// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// Conversations as the app's chat screens see them (P3 T3.1). Swift values only: the
/// live client maps the core's contract types into these, the stub and the tests build
/// them directly.

/// One seat of a conversation: a person or an agent.
struct ChatParticipant: Hashable, Sendable, Identifiable {
    let id: String
    let name: String
    let isAgent: Bool
    /// The agent behind an agent seat (several seats can be one agent).
    var agentId: String?
    var avatarUrl: String?
    /// `owner` / `admin` / `member` (thread detail only).
    var role: String?
    /// `mention` for an agent seated by a mention (it does not make a DM a group).
    var seatOrigin: String?

    /// The seat's identity across seat rows (an agent's seats share it).
    var identityKey: String { isAgent ? "agent:\(agentId ?? id)" : "user:\(id)" }
    /// What picks the avatar colour, as the web does: the user id, an agent's agent id.
    var avatarSeed: String { isAgent ? (agentId ?? id) : id }
}

/// One conversation in the Chats list.
struct ThreadRow: Identifiable, Equatable, Sendable {
    let id: String
    /// The conversation's own title (channels); nil for a DM, named by its people.
    var title: String?
    var handle: String = ""
    /// `thread`, `agent_chat`, `routine`, ...
    var type: String = "thread"
    var discoverable = false
    var participants: [ChatParticipant] = []
    var preview: String?
    var lastActivity: Date?
    var lastAuthorId: String?
    var lastAuthorName: String?
    var lastAuthorIsAgent = false
    var unreadCount = 0
    var isMuted = false
    /// Pinned for everyone (org pin) / by this user.
    var isPinned = false
    var isPinnedByUser = false
    var isArchived = false
}

/// A reaction on a message: one emoji, who used it, whether the user did.
struct ChatReaction: Hashable, Sendable, Identifiable {
    var id: String { emoji }
    let emoji: String
    var count: Int
    var reacted: Bool
    var users: [ReactionUser]
}

struct ReactionUser: Hashable, Sendable, Identifiable {
    let id: String
    let name: String
}

/// A file attached to a message.
struct ChatAttachment: Hashable, Sendable, Identifiable {
    let id: String
    let filename: String
    let mimeType: String
    let sizeBytes: Int64

    var isImage: Bool { mimeType.hasPrefix("image/") }
}

/// One message of a conversation.
struct ChatMessage: Identifiable, Equatable, Sendable {
    let id: String
    let threadId: String
    let authorId: String
    var authorName: String
    /// `user`, `agent` or `system`.
    var authorType: String = "user"
    var authorAvatarUrl: String?
    var content: String?
    var createdAt: Date
    var editedAt: Date?
    var deletedAt: Date?
    var replyRootId: String?
    var replyCount = 0
    var replyAuthors: [String] = []
    var alsoInChannel = false
    var reactions: [ChatReaction] = []
    var attachments: [ChatAttachment] = []
    /// Ids of the people this message mentions.
    var mentionedUserIds: [String] = []
    /// The message this one quotes (by reference: the screen shows it only while the
    /// quoted message is not deleted).
    var quote: QuoteRef?
    /// A local send not yet confirmed by the server (its id is the client's correlation id).
    var pending = false
    /// An agent's reply: the agent, the turn it answers and the turn it carries
    /// (`metadata` as JSON text: timeline, tool calls, reasoning), drawn as an ended turn.
    var agentId: String?
    var turnId: String?
    var metadataJSON: String?

    var isDeleted: Bool { deletedAt != nil }
    var isAgent: Bool { authorType == "agent" }

    /// The persisted reply's carries its turn's timeline (it is the whole reply, even unnamed).
    var carriesTimeline: Bool { !(JSONValue.parse(metadataJSON)?["timeline"]?.array?.isEmpty ?? true) }
    var isSystem: Bool { authorType == "system" }
}

/// What a message quotes: the server's excerpt of another message, by its id.
struct QuoteRef: Equatable, Sendable {
    let messageId: String
    let excerpt: String
    let authorName: String
}

/// A page of a conversation's messages, oldest first.
struct MessagePage: Equatable, Sendable {
    var messages: [ChatMessage]
    /// Where the next older page starts (nil: none).
    var olderCursor: String?
    var hasOlder: Bool
}

/// The conversation itself (its header, its actions).
struct ThreadDetail: Equatable, Sendable {
    let id: String
    var title: String?
    var type = "thread"
    var discoverable = false
    var topic: String?
    var description: String?
    var participants: [ChatParticipant] = []
    var isMuted = false
    var isPinned = false
    var isPinnedByUser = false
    var isArchived = false
}

/// Someone or something the composer's "@" picker or the "To" field can name.
struct MentionCandidate: Hashable, Sendable, Identifiable {
    enum Kind: String, Sendable { case user, agent, thread, entity }
    let id: String
    let label: String
    var secondaryLabel: String?
    let kind: Kind
}

/// Where an attachment's bytes go (the server's `upload-url` answer).
struct UploadTicket: Equatable, Sendable {
    let fileToken: String
    let uploadUrl: URL
    /// A presigned PUT straight to storage; otherwise the API relay.
    let direct: Bool
}

/// Changes the server pushes over the socket, already filtered to this user (S16).
enum ChatEvent: Equatable, Sendable {
    case messageCreated(ChatMessage)
    case messageUpdated(ChatMessage)
    case messageDeleted(threadId: String?, messageId: String)
    /// Something changed in a thread's messages that the frame does not carry: refetch.
    case messagesChanged(threadId: String)
    case reaction(threadId: String, messageId: String, emoji: String, userId: String, userName: String, added: Bool)
    /// `userId` is the person, or for an agent its agent id (several agents can work in one
    /// conversation). `replyRootId`: the typing happens in that message's replies.
    case typing(threadId: String, userId: String, name: String, isAgent: Bool, started: Bool, replyRootId: String?)
    /// The user read a conversation (on any device): its unread count now.
    case readState(threadId: String, unreadCount: Int)
    /// A thread row changed (read, pin, mute, archive, participants); nil: the whole list.
    case threadChanged(threadId: String?)
    case presence([String: String])
    /// The socket missed events it cannot replay: refetch what is on screen.
    case resync
    case connection(connected: Bool)
}

/// The chat half of one server's client (on the main actor, like `ServerClient`).
@MainActor
protocol ChatClient: AnyObject {
    func fetchThreads(archived: Bool) async throws(CoreFailure) -> [ThreadRow]
    func fetchThread(id: String) async throws(CoreFailure) -> ThreadDetail
    /// The thread's messages on this device (the offline cache), oldest first.
    func cachedMessages(threadId: String) -> [ChatMessage]?
    /// The newest page (`before` nil) or the page older than `before`.
    func fetchMessages(threadId: String, before: String?) async throws(CoreFailure) -> MessagePage
    /// The root and the newest page of its replies (`before` nil), or the page older than `before`.
    func fetchReplies(threadId: String, rootId: String, before: String?) async throws(CoreFailure) -> (root: ChatMessage, page: MessagePage)

    func send(
        threadId: String, content: String, replyRootId: String?, quote: (messageId: String, excerpt: String)?,
        attachmentSessionId: String?, correlationId: String
    ) async throws(CoreFailure) -> ChatMessage
    /// Answers the edit time the server recorded.
    func edit(threadId: String, messageId: String, content: String) async throws(CoreFailure) -> Date?
    func delete(threadId: String, messageId: String) async throws(CoreFailure)
    func react(threadId: String, messageId: String, emoji: String, add: Bool) async throws(CoreFailure)

    /// Marks the thread read up to `lastMessageId`; answers the unread count left.
    func markRead(threadId: String, lastMessageId: String?) async throws(CoreFailure) -> Int
    func markRepliesRead(threadId: String, rootId: String) async throws(CoreFailure)
    func setState(threadId: String, pinned: Bool?, muted: Bool?, archived: Bool?) async throws(CoreFailure)
    func leave(threadId: String, userId: String) async throws(CoreFailure)

    func searchMentions(_ query: String) async throws(CoreFailure) -> [MentionCandidate]
    func members(_ query: String?) async throws(CoreFailure) -> [MentionCandidate]
    /// A new conversation with these people (a DM when untitled; the server answers an
    /// existing DM with exactly them instead of a twin). Answers its id.
    func createConversation(participantIds: [String], title: String?, discoverable: Bool) async throws(CoreFailure) -> String
    /// The user's DM with an agent (created when there is none). Answers its id.
    func agentConversation(agentId: String) async throws(CoreFailure) -> String

    func createUploadSession() async throws(CoreFailure) -> String
    func requestUpload(sessionId: String, filename: String, mimeType: String, sizeBytes: Int64) async throws(CoreFailure) -> UploadTicket
    /// Confirms a stored upload, always as an `attachment` (the web chat composer's rule,
    /// Android's too: the same photo renders alike on every client).
    func confirmUpload(fileToken: String, ordinal: Int) async throws(CoreFailure) -> ChatAttachment
    /// The API relay for a ticket whose direct PUT failed (or that has none).
    func relayURL(fileToken: String) -> URL?
    /// Headers the API relay needs (the bearer token and the native headers): the token
    /// held now, refreshed only when none is held, or with `refreshing` after a 401 (once).
    func relayHeaders(refreshing: Bool) async throws(CoreFailure) -> [String: String]
    /// Deletes a file; its uploader may always drop one still staged on an upload session.
    func deleteFile(id: String) async throws(CoreFailure)
    /// The file (its thumbnail when `thumbnail` and one exists), downloaded to this device.
    func downloadURL(fileId: String, thumbnail: Bool) async throws(CoreFailure) -> URL

    /// How attachment bytes are PUT (URLSession; the stand-in core's answers locally).
    var transport: ByteTransport { get }
    /// The signed-in user of this server (the session's own id, known before the profile loads).
    var userId: String? { get }
    /// Tells the others this user is typing here (throttled by the caller and the server).
    func sendTyping(threadId: String)
    /// A new subscription to the socket's chat events; ends when the task is cancelled.
    func events() -> AsyncStream<ChatEvent>
    /// The socket is connected now.
    var isConnected: Bool { get }
    /// Presence of the org's people (`online` / `away` / `offline`), last known.
    var presence: [String: String] { get }
}

/// Fans the socket's events out to every screen that listens.
@MainActor
final class ChatEventHub {
    private var subscribers: [UUID: AsyncStream<ChatEvent>.Continuation] = [:]
    private(set) var isConnected = false
    private(set) var presence: [String: String] = [:]

    func stream() -> AsyncStream<ChatEvent> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<ChatEvent>.makeStream(bufferingPolicy: .bufferingNewest(256))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.subscribers[id] = nil }
        }
        return stream
    }

    func send(_ event: ChatEvent) {
        switch event {
        case .connection(let connected):
            guard connected != isConnected else { return }
            isConnected = connected
        case .presence(let users): presence = users
        default: break
        }
        for continuation in subscribers.values { continuation.yield(event) }
    }

    var subscriberCount: Int { subscribers.count }
}
