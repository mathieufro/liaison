// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// One open conversation (or, with `rootId`, the replies under one message): its messages
/// (cached first, then fresh, older pages on demand), sending with an optimistic row that
/// the server's answer or its realtime echo replaces once, edits, deletes, reactions,
/// typing, the read marker and the socket's events.
@Observable
@MainActor
final class ThreadModel {
    let threadId: String
    /// Set: this model is the replies screen of that root message.
    let rootId: String?
    let me: String

    private(set) var detail: ThreadDetail?
    private(set) var root: ChatMessage?
    private(set) var messages: [ChatMessage] = [] {
        didSet {
            timeline = Timeline.build(messages)
            noteAgentReplies()
        }
    }
    /// The live agent turns of this conversation (nil: no agent client, or the replies screen).
    var agentTurns: AgentTurnsModel?
    private var reportedReplies: Set<String> = []
    private(set) var timeline: [TimelineItem] = []
    private(set) var loaded = false
    private(set) var failure: CoreFailure?
    private(set) var hasOlder = false
    private(set) var loadingOlder = false
    /// Who is typing here now, by id (agents included).
    private(set) var typing: [String: Typist] = [:]
    /// A message arrived while the user was reading further up.
    private(set) var newActivityBelow = false
    private(set) var connected = true
    private(set) var presence: [String: String] = [:]
    var toast: ToastMessage?
    /// The list is scrolled to its newest message (the screen keeps it current).
    var atBottom = true {
        didSet { if atBottom { newActivityBelow = false; markReadIfNeeded() } }
    }
    /// The screen is on show (marks read only then).
    var visible = false

    struct Typist: Equatable {
        let name: String
        let isAgent: Bool
        let until: Date
    }

    let composer: ComposerModel
    private let chat: ChatClient
    var chatClient: ChatClient { chat }
    private var olderCursor: String?
    private var eventsTask: Task<Void, Never>?
    private var lastReadId: String?
    /// Told when this conversation was read (the Chats list zeroes its count).
    var onRead: ((String) -> Void)?
    var typingTTL: TimeInterval = 7

    init(threadId: String, rootId: String? = nil, me: String, chat: ChatClient, composer: ComposerModel? = nil) {
        self.threadId = threadId
        self.rootId = rootId
        self.me = me
        self.chat = chat
        self.composer = composer ?? ComposerModel(chat: chat)
        connected = chat.isConnected
        presence = chat.presence
        self.composer.onTyping = { [weak self] in
            guard let self else { return }
            self.chat.sendTyping(threadId: self.threadId)
        }
        self.composer.onUploadsSettled = { [weak self] in
            Task { await self?.send() }
        }
    }

    // ---- loading -----------------------------------------------------------------------

    /// Opens the conversation: cached rows at once, then the server, then the socket.
    func start() async {
        listen()
        if rootId == nil, messages.isEmpty, let cached = chat.cachedMessages(threadId: threadId), !cached.isEmpty {
            messages = cached
            loaded = true
        }
        await reload()
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
    }

    func reload() async {
        async let detailLoad: Void = loadDetail()
        do {
            let page: MessagePage
            if let rootId {
                let answer = try await chat.fetchReplies(threadId: threadId, rootId: rootId, before: nil)
                root = answer.root
                page = answer.page
                try? await chat.markRepliesRead(threadId: threadId, rootId: rootId)
            } else {
                page = try await chat.fetchMessages(threadId: threadId, before: nil)
            }
            messages = merge(page.messages)
            hasOlder = page.hasOlder
            olderCursor = page.olderCursor
            failure = nil
        } catch {
            if messages.isEmpty { failure = error }
        }
        loaded = true
        await detailLoad
        markReadIfNeeded()
    }

    private func loadDetail() async {
        if let fresh = try? await chat.fetchThread(id: threadId) { detail = fresh }
    }

    /// Keeps local sends not yet confirmed (they are not on the server's page yet).
    private func merge(_ fresh: [ChatMessage]) -> [ChatMessage] {
        let ids = Set(fresh.map(\.id))
        return fresh + messages.filter { $0.pending && !ids.contains($0.id) }
    }

    func loadOlder() async {
        guard hasOlder, !loadingOlder, let cursor = olderCursor ?? messages.first?.id else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        do {
            let page: MessagePage
            if let rootId {
                page = try await chat.fetchReplies(threadId: threadId, rootId: rootId, before: cursor).page
            } else {
                page = try await chat.fetchMessages(threadId: threadId, before: cursor)
            }
            let known = Set(messages.map(\.id))
            messages = page.messages.filter { !known.contains($0.id) } + messages
            hasOlder = page.hasOlder
            olderCursor = page.olderCursor
        } catch {
            toast = ToastMessage(text: String(localized: "native.shell.loadFailed"), systemImage: "exclamationmark.circle")
        }
    }

    // ---- read marker -------------------------------------------------------------------

    private func markReadIfNeeded() {
        guard rootId == nil, visible, atBottom, let last = messages.last(where: { !$0.pending }), last.id != lastReadId else { return }
        lastReadId = last.id
        let threadId = threadId
        onRead?(threadId)
        Task { _ = try? await chat.markRead(threadId: threadId, lastMessageId: last.id) }
    }

    func appeared() {
        visible = true
        markReadIfNeeded()
    }

    // ---- permissions -------------------------------------------------------------------

    var isThreadAdmin: Bool {
        guard let role = detail?.participants.first(where: { $0.id == me && !$0.isAgent })?.role else { return false }
        return role == "owner" || role == "admin"
    }

    func isOwn(_ message: ChatMessage) -> Bool { message.authorId == me && message.authorType == "user" }
    func canEdit(_ message: ChatMessage) -> Bool { isOwn(message) && !message.isDeleted && !message.pending }
    func canDelete(_ message: ChatMessage) -> Bool { (isOwn(message) || isThreadAdmin) && !message.isDeleted && !message.pending }

    var title: String {
        guard let detail else { return String(localized: "native.chat.threadFallbackTitle") }
        return Conversation.name(type: detail.type, title: detail.title, participants: detail.participants, me: me)
    }

    /// The agent this conversation is a chat with (one agent, no other person), else nil: such a
    /// chat draws the person's turns as bubbles and the agent's as answers.
    var chatAgent: ChatParticipant? {
        guard let detail else { return nil }
        if case .agentDM(let agent) = Conversation.kind(type: detail.type, title: detail.title, participants: detail.participants, me: me) {
            return agent
        }
        return nil
    }

    var isChannel: Bool {
        guard let detail else { return false }
        return Conversation.kind(type: detail.type, title: detail.title, participants: detail.participants, me: me) == .channel
    }

    /// People of this conversation online now (the user aside).
    var onlineCount: Int {
        let people = detail?.participants.filter { !$0.isAgent && $0.id != me } ?? []
        return people.filter { presence[$0.id] == "online" }.count
    }

    var typingLine: String? {
        let now = Date()
        let names = typing.values.filter { $0.until > now }.map(\.name).sorted()
        return Timeline.typingLine(names)
    }

    var agentWorking: Bool {
        typing.values.contains { $0.isAgent && $0.until > Date() } || (agentTurns?.working ?? false)
    }

    /// Agent replies the conversation holds (a page, a refetch after a reconnect, one that
    /// arrived) end the live blocks of their turns, so the persisted reply takes their place.
    private func noteAgentReplies() {
        guard let agentTurns else { return }
        let fresh = messages.filter { $0.isAgent && !$0.pending && !reportedReplies.contains($0.id) }
        guard !fresh.isEmpty else { return }
        for m in fresh { reportedReplies.insert(m.id) }
        agentTurns.messagesLoaded(fresh.map {
            LandedAgentMessage(
                id: $0.id, authorType: $0.authorType, authorAgentId: $0.agentId, turnId: $0.turnId,
                content: $0.content, carriesTimeline: $0.carriesTimeline)
        })
    }

    // ---- sending -----------------------------------------------------------------------

    /// Sends what the composer holds. While files upload, Send queues the message instead
    /// (and pressing it again un-queues it). A send whose answer was lost (no answer, or the
    /// server still committing the first try) is asked again with the same correlation id,
    /// which the server applies once. A failure puts the text, files and quote back, with
    /// that id, so sending the same draft again is deduplicated too.
    func send() async {
        if composer.isUploading {
            composer.toggleQueuedSend()
            return
        }
        guard composer.canSend else { return }
        let taken = composer.take()
        let quoted = pendingQuote
        pendingQuote = nil
        let correlation = taken.correlationId ?? "local-\(UUID().uuidString)"
        let optimistic = ChatMessage(
            id: correlation, threadId: threadId, authorId: me, authorName: detail?.participants.first { $0.id == me }?.name ?? "",
            content: taken.text, createdAt: Date(), replyRootId: rootId, attachments: taken.attachments,
            quote: quoted.map { QuoteRef(messageId: $0.id, excerpt: Self.excerpt($0), authorName: $0.authorName) }, pending: true)
        messages.append(optimistic)
        atBottom = true
        do {
            let sent = try await postRetryingLostAnswers(
                content: taken.text, quote: quoted.map { ($0.id, Self.excerpt($0)) }, sessionId: taken.sessionId,
                correlationId: correlation)
            replace(localId: correlation, with: sent)
            Haptics.play(.sent)
        } catch {
            Haptics.play(.error)
            messages.removeAll { $0.id == correlation }
            composer.restore(taken.snapshot, correlationId: correlation)
            if pendingQuote == nil { pendingQuote = quoted }
            toast = ToastMessage(text: Self.sendFailure(error), systemImage: "exclamationmark.circle")
        }
    }

    /// The wait before asking again about a send whose answer was lost.
    var lostSendRetryDelay: Duration = .seconds(1)
    /// The wait before asking again about a send the server says is still committing.
    var inFlightRetryDelay: Duration = .seconds(2)
    /// Bounded: the server's pending key lives 60 s.
    static let maxInFlightRetries = 10

    private func postRetryingLostAnswers(
        content: String, quote: (messageId: String, excerpt: String)?, sessionId: String?, correlationId: String
    ) async throws(CoreFailure) -> ChatMessage {
        var lostRetried = false
        var inFlightRetries = 0
        while true {
            do {
                return try await chat.send(
                    threadId: threadId, content: content, replyRootId: rootId, quote: quote,
                    attachmentSessionId: sessionId, correlationId: correlationId)
            } catch {
                if error == .offline, !lostRetried {
                    lostRetried = true
                    try? await Task.sleep(for: lostSendRetryDelay)
                    continue
                }
                if case .rejected(409, "IDEMPOTENT_IN_FLIGHT") = error, inFlightRetries < Self.maxInFlightRetries {
                    inFlightRetries += 1
                    try? await Task.sleep(for: inFlightRetryDelay)
                    continue
                }
                throw error
            }
        }
    }

    /// The message the next send quotes (the message actions' "Quote"), shown in a bar
    /// above the composer with a remove control. Only the reference and the server's
    /// excerpt travel; the quoted words never enter the new message's text.
    private(set) var pendingQuote: ChatMessage?

    func quote(_ message: ChatMessage) {
        guard !message.isDeleted, !message.pending else { return }
        pendingQuote = message
    }

    func removeQuote() { pendingQuote = nil }

    /// A quoted message's excerpt shows only while that message stands: once it is
    /// deleted (here, or as the server says), its words are shown nowhere.
    func quoteVisible(_ quote: QuoteRef) -> Bool {
        if serverDeleted.contains(quote.messageId) { return false }
        let quoted = messages.first { $0.id == quote.messageId } ?? (root?.id == quote.messageId ? root : nil)
        return quoted?.isDeleted != true
    }

    private static func excerpt(_ message: ChatMessage) -> String {
        String(ChatText.plain(message.content ?? "").prefix(280))
    }

    static func sendFailure(_ error: CoreFailure) -> String {
        error == .offline ? String(localized: "native.chat.sendOffline") : String(localized: "native.chat.sendFailed")
    }

    private func replace(localId: String, with sent: ChatMessage) {
        if messages.contains(where: { $0.id == sent.id }) {
            // The socket's echo came first: keep it, drop the local row.
            messages.removeAll { $0.id == localId }
        } else if let index = messages.firstIndex(where: { $0.id == localId }) {
            messages[index] = sent
        } else {
            messages.append(sent)
        }
        markReadIfNeeded()
    }

    // ---- edit, delete, react -----------------------------------------------------------

    func edit(_ message: ChatMessage, to content: String) async -> Bool {
        let text = content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canEdit(message), !text.isEmpty else { return false }
        guard text != message.content else { return true }
        let before = message
        update(message.id) { $0.content = text; $0.editedAt = Date() }
        do {
            let editedAt = try await chat.edit(threadId: threadId, messageId: message.id, content: text)
            update(message.id) { $0.editedAt = editedAt ?? $0.editedAt }
            return true
        } catch {
            // Only the text goes back, and only if nothing newer replaced it.
            update(message.id) { current in
                guard !current.isDeleted, current.content == text else { return }
                current.content = before.content
                current.editedAt = before.editedAt
            }
            toast = ToastMessage(text: String(localized: "native.chat.editFailed"), systemImage: "exclamationmark.circle")
            return false
        }
    }

    func delete(_ message: ChatMessage) async {
        guard canDelete(message) else { return }
        let before = message
        update(message.id) { Self.tombstone(&$0) }
        do {
            try await chat.delete(threadId: threadId, messageId: message.id)
        } catch {
            // Never un-delete a message the server itself said is deleted meanwhile.
            if !serverDeleted.contains(message.id) {
                update(message.id) { current in
                    current.deletedAt = before.deletedAt
                    current.content = before.content
                    current.attachments = before.attachments
                    current.quote = before.quote
                    current.reactions = before.reactions
                }
            }
            toast = ToastMessage(text: String(localized: "native.chat.deleteFailed"), systemImage: "exclamationmark.circle")
        }
    }

    /// A deleted message keeps its place with no text, quote, files or reactions.
    nonisolated static func tombstone(_ m: inout ChatMessage) {
        m.deletedAt = m.deletedAt ?? Date()
        m.content = nil
        m.attachments = []
        m.reactions = []
        m.quote = nil
    }

    /// Messages the server said are deleted (a rollback never brings them back).
    private var serverDeleted: Set<String> = []

    /// Adds the user's reaction, or removes it when they already used that emoji.
    func toggleReaction(_ emoji: String, on message: ChatMessage) async {
        guard !message.isDeleted, !message.pending else { return }
        let had = message.reactions.first { $0.emoji == emoji }?.reacted ?? false
        let myName = detail?.participants.first { $0.id == me }?.name ?? ""
        update(message.id) { Self.applyReaction(&$0, emoji: emoji, userId: me, userName: myName, added: !had, mine: true) }
        do {
            try await chat.react(threadId: threadId, messageId: message.id, emoji: emoji, add: !had)
        } catch {
            update(message.id) { Self.applyReaction(&$0, emoji: emoji, userId: me, userName: myName, added: had, mine: true) }
            toast = ToastMessage(text: String(localized: "native.chat.reactionFailed"), systemImage: "exclamationmark.circle")
        }
    }

    nonisolated static func applyReaction(_ m: inout ChatMessage, emoji: String, userId: String, userName: String, added: Bool, mine: Bool) {
        guard !m.isDeleted else { return }
        if added {
            if let i = m.reactions.firstIndex(where: { $0.emoji == emoji }) {
                guard !m.reactions[i].users.contains(where: { $0.id == userId }) else { return }
                m.reactions[i].users.append(ReactionUser(id: userId, name: userName))
                m.reactions[i].count += 1
                if mine { m.reactions[i].reacted = true }
            } else {
                m.reactions.append(ChatReaction(emoji: emoji, count: 1, reacted: mine, users: [ReactionUser(id: userId, name: userName)]))
            }
        } else if let i = m.reactions.firstIndex(where: { $0.emoji == emoji }) {
            // Idempotent: a removal the list already shows (the echo of the user's own
            // toggle) changes nothing.
            guard m.reactions[i].users.contains(where: { $0.id == userId }) || (mine && m.reactions[i].reacted) else { return }
            m.reactions[i].users.removeAll { $0.id == userId }
            m.reactions[i].count = max(0, m.reactions[i].count - 1)
            if mine { m.reactions[i].reacted = false }
            if m.reactions[i].count == 0 { m.reactions.remove(at: i) }
        }
    }

    private func update(_ id: String, _ change: (inout ChatMessage) -> Void) {
        if let i = messages.firstIndex(where: { $0.id == id }) { change(&messages[i]) }
        if root?.id == id, var r = root {
            change(&r)
            root = r
        }
    }

    // ---- realtime ----------------------------------------------------------------------

    private func listen() {
        eventsTask?.cancel()
        let stream = chat.events()
        eventsTask = Task { [weak self] in
            for await event in stream {
                guard !Task.isCancelled else { return }
                await self?.apply(event)
            }
        }
    }

    /// Belongs in this list: the channel view (top-level messages and replies also sent
    /// to the channel), or the replies of `rootId`.
    private func belongs(_ m: ChatMessage) -> Bool {
        guard m.threadId == threadId else { return false }
        if let rootId { return m.replyRootId == rootId }
        return m.replyRootId == nil || m.alsoInChannel
    }

    func apply(_ event: ChatEvent) async {
        switch event {
        case .messageCreated(let m):
            if rootId == nil, m.threadId == threadId, let parent = m.replyRootId, !m.alsoInChannel {
                update(parent) { root in
                    root.replyCount += 1
                    if !root.replyAuthors.contains(m.authorName) { root.replyAuthors.append(m.authorName) }
                }
            }
            guard belongs(m) else { return }
            if let held = messages.firstIndex(where: { $0.id == m.id }) {
                // The same row twice: an agent reply's outbox copy (written before the turn's
                // metadata) races its low-latency copy (timeline, tool cards). The turn is kept,
                // whichever copy lands last.
                if m.carriesTimeline && !messages[held].carriesTimeline {
                    messages[held].metadataJSON = m.metadataJSON
                    messages[held].turnId = m.turnId ?? messages[held].turnId
                }
                return
            }
            // Our own send echoing before its POST answered: the local row becomes it.
            if isOwn(m), let local = messages.firstIndex(where: { $0.pending && $0.content == m.content }) {
                messages[local] = m
            } else {
                messages.append(m)
                messages.sort { $0.createdAt < $1.createdAt }
                if !atBottom && !isOwn(m) { newActivityBelow = true }
            }
            typing[m.authorId] = nil
            markReadIfNeeded()
        case .messageUpdated(let m):
            guard m.threadId == threadId else { return }
            if m.isDeleted { serverDeleted.insert(m.id) }
            update(m.id) { current in
                let pendingFlag = current.pending
                current = m
                current.pending = pendingFlag
                if m.isDeleted { Self.tombstone(&current) }
            }
        case .messageDeleted(_, let id):
            serverDeleted.insert(id)
            update(id) { Self.tombstone(&$0) }
        case .messagesChanged(let id):
            if id == threadId { await reload() }
        case .reaction(let threadId, let messageId, let emoji, let userId, let userName, let added):
            // The user's own reactions count too (made on another device); applying is
            // idempotent, so the echo of a toggle made here changes nothing.
            guard threadId == self.threadId else { return }
            let mine = userId == me
            update(messageId) { Self.applyReaction(&$0, emoji: emoji, userId: userId, userName: userName, added: added, mine: mine) }
        case .typing(let threadId, let userId, let name, let isAgent, let started, let replyRootId):
            // An agent's frame names the user whose turn it answers, so "not me" holds
            // for people only. Typing in a reply thread shows on that replies screen only.
            guard threadId == self.threadId, isAgent || userId != me, replyRootId == nil || replyRootId == rootId else { return }
            if started {
                let shown = isAgent ? DisplayName.of(name.isEmpty ? agentName(userId) : name) : name
                typing[userId] = Typist(name: shown, isAgent: isAgent, until: Date().addingTimeInterval(isAgent ? 600 : typingTTL))
                let ttl = typingTTL
                Task { [weak self] in
                    try? await Task.sleep(for: .seconds(ttl + 0.1))
                    self?.expireTyping()
                }
            } else {
                typing[userId] = nil
            }
        case .threadChanged(let id):
            if id == threadId { await loadDetail() }
        case .resync:
            await reload()
        case .connection(let isConnected):
            let wasDown = !connected
            connected = isConnected
            if isConnected && wasDown { await reload() }
        case .presence(let users):
            presence = users
        case .readState:
            break
        }
    }

    /// An agent's name from its seat here (agent frames carry only its id).
    private func agentName(_ agentId: String) -> String {
        detail?.participants.first { $0.isAgent && ($0.agentId == agentId || $0.id == agentId) }?.name ?? ""
    }

    private func expireTyping() {
        let now = Date()
        typing = typing.filter { $0.value.until > now }
    }

    func jumpedToBottom() {
        newActivityBelow = false
    }
}
