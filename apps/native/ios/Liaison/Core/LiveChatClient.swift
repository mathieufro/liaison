// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// The chat calls of one server on the Kotlin core: the typed client (`LiaisonApi`) for
/// every route, the device cache for offline reads (kept in step by the core's
/// `CacheInvalidator`), and the realtime session's events mapped to `ChatEvent`s.
@MainActor
final class LiveChatClient: ChatClient {
    private let connection: ServerConnection
    private let hub = ChatEventHub()
    private var session: RealtimeSession?
    private var eventsTask: Task<Void, Never>?
    private var statusTask: Task<Void, Never>?
    private var downloads: [String: URL] = [:]

    init(connection: ServerConnection) {
        self.connection = connection
    }

    deinit {
        eventsTask?.cancel()
        statusTask?.cancel()
    }

    private var api: LiaisonApi { connection.api }
    private var scope: SessionScope? { connection.sessionScope.value }
    private func trace() -> String { TraceId.shared.next() }

    // ---- realtime ------------------------------------------------------------------

    /// The socket the app opened (or reused): its events feed the screens.
    func attach(_ opened: RealtimeSession?) {
        guard let opened else { return }
        if let session, session === opened { return }
        session = opened
        eventsTask?.cancel()
        statusTask?.cancel()
        eventsTask = Task { [weak self] in
            for await event in opened.events {
                self?.handle(event)
            }
        }
        statusTask = Task { [weak self] in
            for await status in opened.status {
                self?.hub.send(.connection(connected: status == .connected))
            }
        }
    }

    func detach() {
        eventsTask?.cancel()
        statusTask?.cancel()
        eventsTask = nil
        statusTask = nil
        session = nil
        hub.send(.connection(connected: false))
    }

    func events() -> AsyncStream<ChatEvent> { hub.stream() }
    var userId: String? { scope?.userId }
    let transport: ByteTransport = URLSessionTransport()
    var isConnected: Bool { hub.isConnected }
    var presence: [String: String] { hub.presence }

    func sendTyping(threadId: String) {
        session?.client.sendTyping(threadId: threadId)
    }

    private func handle(_ event: RealtimeEvent) {
        switch onEnum(of: event) {
        case .event(let e):
            let p = e.payload
            guard p.app == "kernel" else { return }
            let data = p.data
            let frame = ChatFrame(
                entity: p.entity, action: p.action, entityId: p.entityId,
                string: { JsonFields.shared.string(element: data, key: $0) },
                int: { JsonFields.shared.int(element: data, key: $0).map { Int(truncating: $0) } })
            let cache = connection.cache
            let scope = scope
            for chatEvent in frame.events(cached: { id in
                guard let scope, let cached = cache?.message(scope: scope, messageId: id) else { return nil }
                return Self.message(cached)
            }) {
                hub.send(chatEvent)
            }
        case .presenceSync(let sync):
            hub.send(.presence(sync.users))
        case .resyncRequired:
            hub.send(.resync)
        case .visibilityInvalidate(let v):
            for id in v.threadIds { hub.send(.messagesChanged(threadId: id)) }
            hub.send(.threadChanged(threadId: nil))
        default:
            return
        }
    }

    // ---- reads ---------------------------------------------------------------------

    /// Every conversation: the list follows the server's cursor until the last page (the
    /// Chats search filters what is loaded, so it must all be there). Bounded, in case a
    /// server never says it is done.
    func fetchThreads(archived: Bool) async throws(CoreFailure) -> [ThreadRow] {
        let api = api
        let trace = trace
        var items: [ListThreadsDataItem]
        do {
            items = try await CursorPaging.all(maxPages: Self.maxThreadPages) { cursor in
                let page = try await api.listThreads(
                    limit: KotlinInt(int: Self.threadPageSize), cursor: cursor, archived: KotlinBoolean(bool: archived),
                    traceId: trace())
                let meta = page.meta as? PageMeta
                return ((page.data as? [ListThreadsDataItem]) ?? [], meta?.hasMore == true ? meta?.cursor : nil)
            }
        } catch {
            throw CoreFailure.from(error)
        }
        var seen = Set<String>()
        items = items.filter { seen.insert($0.id).inserted }
        if !archived, let scope, let cache = connection.cache { cache.putThreads(scope: scope, threads: items) }
        return items.map { Self.threadRow($0, archived: archived) }
    }

    static let threadPageSize: Int32 = 100
    static let maxThreadPages = 50

    func cachedThreadRows() -> [ThreadRow]? {
        guard let scope, let cache = connection.cache else { return nil }
        let cached = cache.threads(scope: scope)
        guard cached.fetchedAtMillis != nil else { return nil }
        return ((cached.value as? [ListThreadsDataItem]) ?? []).map { Self.threadRow($0, archived: false) }
    }

    func fetchThread(id: String) async throws(CoreFailure) -> ThreadDetail {
        do {
            let data = try await api.getThread(threadId: id, traceId: trace())
            guard let member = data as? GetThreadDataMember else {
                // A thread the user can only preview (a public channel they have not joined).
                throw CoreFailure.rejected(status: 403, code: "NOT_A_PARTICIPANT")
            }
            return ThreadDetail(
                id: member.id, title: member.title, type: member.type, discoverable: member.discoverable,
                topic: member.topic, description: member.description_,
                participants: member.participants.compactMap(Self.participant),
                isMuted: member.isMuted, isPinned: member.isPinned, isPinnedByUser: member.isPinnedByUser,
                isArchived: member.isArchived)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func cachedMessages(threadId: String) -> [ChatMessage]? {
        guard let scope, let cache = connection.cache else { return nil }
        let cached = cache.messages(scope: scope, threadId: threadId)
        guard cached.fetchedAtMillis != nil else { return nil }
        return ((cached.value as? [ListThreadMessagesDataItem]) ?? []).map(Self.message)
    }

    func fetchMessages(threadId: String, before: String?) async throws(CoreFailure) -> MessagePage {
        do {
            let page = try await api.listThreadMessages(
                threadId: threadId, limit: KotlinInt(int: 50), before: before, after: nil, traceId: trace())
            let items = (page.data as? [ListThreadMessagesDataItem]) ?? []
            let meta = page.meta as? ListThreadMessagesMeta
            let hasOlder = meta?.hasMore ?? false
            let cursor = meta?.cursor
            if let scope, let cache = connection.cache {
                cache.putMessages(
                    scope: scope, threadId: threadId, messages: items, olderCursor: cursor, hasOlder: hasOlder,
                    newest: before == nil)
            }
            let messages = items.map(Self.message).sorted { $0.createdAt < $1.createdAt }
            return MessagePage(messages: messages, olderCursor: cursor, hasOlder: hasOlder)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func fetchReplies(threadId: String, rootId: String, before: String?) async throws(CoreFailure) -> (root: ChatMessage, page: MessagePage) {
        do {
            let page = try await api.listMessageReplies(
                threadId: threadId, messageId: rootId, limit: KotlinInt(int: 50), before: before, after: nil, traceId: trace())
            guard let data = page.data as? ListMessageRepliesData else { throw CoreFailure.invalidAnswer }
            let meta = page.meta as? ListThreadMessagesMeta
            let replies = data.replies.map(Self.message).sorted { $0.createdAt < $1.createdAt }
            return (Self.message(data.root), MessagePage(messages: replies, olderCursor: meta?.cursor, hasOlder: meta?.hasMore ?? false))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    // ---- writes --------------------------------------------------------------------

    func send(
        threadId: String, content: String, replyRootId: String?, quote: (messageId: String, excerpt: String)?,
        attachmentSessionId: String?, correlationId: String
    ) async throws(CoreFailure) -> ChatMessage {
        let body = PostThreadMessageRequest(
            alsoSendToChannel: nil, attachmentSessionId: attachmentSessionId, clientSurface: .mobile,
            content: content, correlationId: correlationId, currentView: nil, localAgentId: nil,
            parentMessageId: nil,
            quote: quote.map { PostThreadMessageRequestQuote(excerpt: $0.excerpt, messageId: $0.messageId) },
            replyRootId: replyRootId, turnNonce: nil)
        do {
            let sent = try await api.postThreadMessage(threadId: threadId, body: body, traceId: trace())
            return Self.message(sent)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func edit(threadId: String, messageId: String, content: String) async throws(CoreFailure) -> Date? {
        do {
            let answer = try await api.editThreadMessage(
                threadId: threadId, messageId: messageId,
                body: CreateThreadRequestInitialMessage(content: content), traceId: trace())
            return (answer.data as? EditThreadMessageData)?.editedAt.flatMap(ISO8601.parse) ?? Date()
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func delete(threadId: String, messageId: String) async throws(CoreFailure) {
        do {
            _ = try await api.deleteThreadMessage(threadId: threadId, messageId: messageId, traceId: trace())
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func react(threadId: String, messageId: String, emoji: String, add: Bool) async throws(CoreFailure) {
        do {
            if add {
                _ = try await api.addMessageReaction(
                    threadId: threadId, messageId: messageId, body: AddMessageReactionRequest(emoji: emoji), traceId: trace())
            } else {
                _ = try await api.removeMessageReaction(threadId: threadId, messageId: messageId, emoji: emoji, traceId: trace())
            }
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func markRead(threadId: String, lastMessageId: String?) async throws(CoreFailure) -> Int {
        do {
            let answer = try await api.markThreadRead(
                threadId: threadId, body: MarkThreadReadRequest(lastReadMessageId: lastMessageId), traceId: trace())
            return Int((answer.data as? MarkThreadReadData)?.unreadCount ?? 0)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func markRepliesRead(threadId: String, rootId: String) async throws(CoreFailure) {
        do {
            _ = try await api.markRepliesRead(threadId: threadId, messageId: rootId, traceId: trace())
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func setState(threadId: String, pinned: Bool?, muted: Bool?, archived: Bool?) async throws(CoreFailure) {
        let body = UpdateThreadStateRequest(
            isArchived: archived.map { KotlinBoolean(bool: $0) }, isMuted: muted.map { KotlinBoolean(bool: $0) },
            isPinned: pinned.map { KotlinBoolean(bool: $0) }, notifyAllPosts: nil)
        do {
            _ = try await api.updateThreadState(threadId: threadId, body: body, traceId: trace())
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func leave(threadId: String, userId: String) async throws(CoreFailure) {
        do {
            _ = try await api.removeThreadParticipant(threadId: threadId, userId: userId, traceId: trace())
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func searchMentions(_ query: String) async throws(CoreFailure) -> [MentionCandidate] {
        do {
            let answer = try await api.searchMentions(q: query, type: nil, limit: KotlinInt(int: 20), traceId: trace())
            let items = (answer.data as? [SearchMentionsDataItem]) ?? []
            return items.compactMap { item in
                guard let kind = MentionCandidate.Kind(rawValue: item.type) else { return nil }
                return MentionCandidate(id: item.id, label: item.label, secondaryLabel: item.secondaryLabel, kind: kind)
            }
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func members(_ query: String?) async throws(CoreFailure) -> [MentionCandidate] {
        do {
            let answer = try await api.listMembers(q: query, limit: KotlinInt(int: 50), ids: nil, traceId: trace())
            let items = (answer.data as? [ListMembersDataItem]) ?? []
            return items.map { MentionCandidate(id: $0.id, label: $0.name, secondaryLabel: $0.email, kind: .user) }
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func createConversation(participantIds: [String], title: String?, discoverable: Bool) async throws(CoreFailure) -> String {
        let named = title?.isEmpty == false ? title : nil
        let body = CreateThreadRequest(
            createdFrom: nil, discoverable: named == nil ? nil : KotlinBoolean(bool: discoverable), forceCreate: nil,
            initialMessage: nil, isPinned: nil, participantIds: participantIds, references: nil, title: named,
            type: nil)
        do {
            let answer = try await api.createThread(body: body, traceId: trace())
            guard let id = JsonFields.shared.string(element: answer.data as? Kotlinx_serialization_jsonJsonElement, key: "id")
            else { throw CoreFailure.invalidAnswer }
            return id
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func agentConversation(agentId: String) async throws(CoreFailure) -> String {
        do {
            let answer = try await api.createAgentDm(body: CreateAgentDmRequest(agentId: agentId), traceId: trace())
            return answer.id
        } catch {
            throw CoreFailure.from(error)
        }
    }

    // ---- files ---------------------------------------------------------------------

    func createUploadSession() async throws(CoreFailure) -> String {
        do {
            let made = try await api.createUploadSession(
                body: CreateUploadSessionRequest(targetApp: "kernel", targetEntityId: nil, targetEntityType: "message"),
                traceId: trace())
            return made.id
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func requestUpload(sessionId: String, filename: String, mimeType: String, sizeBytes: Int64) async throws(CoreFailure) -> UploadTicket {
        do {
            let ticket = try await api.requestFileUpload(
                body: RequestFileUploadRequest(
                    app: "kernel", entityId: sessionId, entityType: "file_upload_session", filename: filename,
                    mimeType: mimeType, sizeBytes: sizeBytes),
                traceId: trace())
            guard let url = resolve(ticket.uploadUrl) else { throw CoreFailure.invalidAnswer }
            return UploadTicket(fileToken: ticket.fileToken, uploadUrl: url, direct: ticket.uploadMode == .direct)
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func confirmUpload(fileToken: String, ordinal: Int) async throws(CoreFailure) -> ChatAttachment {
        do {
            let file = try await api.confirmFileUpload(
                body: ConfirmFileUploadRequest(
                    contentId: nil, disposition: .attachment, fileToken: fileToken, ordinal: KotlinLong(value: Int64(ordinal))),
                traceId: trace())
            return ChatAttachment(id: file.id, filename: file.filename, mimeType: file.mimeType, sizeBytes: Int64(file.sizeBytes))
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func relayURL(fileToken: String) -> URL? {
        let token = fileToken.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(.init(charactersIn: "/"))) ?? fileToken
        return URL(string: "\(connection.origin.origin)/api/file-relay/\(token)")
    }

    /// The held token (the core refreshes only when none is held); after a 401 the caller
    /// asks once with `refreshing`, which rotates the refresh token. Never one rotation per
    /// download or upload.
    func relayHeaders(refreshing: Bool) async throws(CoreFailure) -> [String: String] {
        do {
            if refreshing {
                let token = try await api.refreshAccessToken(traceId: trace())
                var headers = api.nativeHeaders(traceId: trace())
                headers["Authorization"] = "Bearer \(token)"
                return headers
            }
            return try await api.authorizedHeaders(traceId: trace())
        } catch {
            throw CoreFailure.from(error)
        }
    }

    func deleteFile(id: String) async throws(CoreFailure) {
        do {
            try await api.deleteFile(id: id, traceId: trace())
        } catch {
            throw CoreFailure.from(error)
        }
    }

    /// Downloads the file once to the app's caches (with the bearer token when the server
    /// relays it) and answers the local copy: images render from it, Quick Look opens it.
    func downloadURL(fileId: String, thumbnail: Bool) async throws(CoreFailure) -> URL {
        let key = "\(fileId)-\(thumbnail)"
        if let local = downloads[key], FileManager.default.fileExists(atPath: local.path) { return local }
        let meta: GetFileDownloadUrlData
        do {
            meta = try await api.getFileDownloadUrl(id: fileId, traceId: trace())
        } catch {
            throw CoreFailure.from(error)
        }
        let remote = (thumbnail ? meta.thumbnailUrl : nil) ?? meta.downloadUrl
        guard let url = resolve(remote), let folder = attachmentFolder else { throw CoreFailure.invalidAnswer }
        // The bearer goes to the server's own origin only (its relay), never elsewhere,
        // whatever the delivery says; the guard strips it from a redirect off that origin.
        let authorized = URL(string: connection.origin.origin).map { BearerPolicy.sameOrigin(url, as: $0) } ?? false
        let local = AttachmentFiles.localURL(in: folder, fileId: fileId, thumbnail: thumbnail, filename: meta.filename)
        do {
            var (temp, status) = try await fetch(url, authorized: authorized, refreshing: false)
            if status == 401, authorized {
                // The held token was refused: refresh it once and ask again.
                try? FileManager.default.removeItem(at: temp)
                (temp, status) = try await fetch(url, authorized: true, refreshing: true)
            }
            guard (200..<300).contains(status) else { throw CoreFailure.server }
            try? FileManager.default.removeItem(at: local)
            try FileManager.default.moveItem(at: temp, to: local)
        } catch let failure as CoreFailure {
            throw failure
        } catch {
            throw CoreFailure.offline
        }
        downloads[key] = local
        return local
    }

    private func fetch(_ url: URL, authorized: Bool, refreshing: Bool) async throws -> (URL, Int) {
        var request = URLRequest(url: url)
        if authorized {
            for (name, value) in try await relayHeaders(refreshing: refreshing) { request.setValue(value, forHTTPHeaderField: name) }
        }
        let (temp, response) = try await URLSession.shared.download(for: request, delegate: BearerRedirectGuard())
        return (temp, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    /// This user's attachment folder on this server (nil while signed out).
    private var attachmentFolder: URL? {
        guard let scope else { return nil }
        return AttachmentFiles.folder(server: connection.origin.origin, userId: scope.userId)
    }

    private func resolve(_ link: String) -> URL? {
        if link.hasPrefix("http://") || link.hasPrefix("https://") { return URL(string: link) }
        let path = link.hasPrefix("/") ? link : "/\(link)"
        return URL(string: connection.origin.origin + path)
    }

    // ---- mapping -------------------------------------------------------------------

    static func participant(_ item: Any) -> ChatParticipant? {
        switch item {
        case let u as ListThreadsDataItemParticipantsItemUser:
            return ChatParticipant(id: u.id, name: u.name ?? "", isAgent: false, avatarUrl: u.avatarUrl)
        case let a as ListThreadsDataItemParticipantsItemAgent:
            return ChatParticipant(
                id: a.id, name: a.name ?? "", isAgent: true, agentId: a.agentId, role: a.role, seatOrigin: a.seatOrigin)
        case let u as GetThreadDataMemberParticipantsItemUser:
            return ChatParticipant(id: u.id, name: u.name ?? "", isAgent: false, avatarUrl: u.avatarUrl, role: u.role)
        case let a as GetThreadDataMemberParticipantsItemAgent:
            return ChatParticipant(
                id: a.id, name: a.name ?? "", isAgent: true, agentId: a.agentId, role: a.role, seatOrigin: a.seatOrigin)
        default:
            return nil
        }
    }

    static func threadRow(_ item: ListThreadsDataItem, archived: Bool) -> ThreadRow {
        let last = item.lastMessage
        return ThreadRow(
            id: item.id, title: item.title?.isEmpty == false ? item.title : nil, handle: item.handle, type: item.type,
            discoverable: item.discoverable, participants: item.participants.compactMap(participant),
            preview: last?.content.map(ChatText.plain), lastActivity: ISO8601.parse(last?.createdAt ?? item.updatedAt),
            lastAuthorId: last?.authorId, lastAuthorName: last?.authorName, lastAuthorIsAgent: last?.authorType == "agent",
            unreadCount: Int(item.unreadCount), isMuted: item.isMuted, isPinned: item.isPinned,
            isPinnedByUser: item.isPinnedByUser, isArchived: archived)
    }

    private static func reactions(_ items: [ListThreadMessagesDataItemReactionsItem]) -> [ChatReaction] {
        items.map { r in
            ChatReaction(
                emoji: r.emoji, count: Int(r.count), reacted: r.reacted,
                users: r.users.map { ReactionUser(id: $0.id, name: $0.name ?? "") })
        }
    }

    private static func attachments(_ items: [ListThreadMessagesDataItemAttachmentsItem]) -> [ChatAttachment] {
        items.sorted { $0.ordinal < $1.ordinal }.map {
            ChatAttachment(id: $0.id, filename: $0.filename, mimeType: $0.mimeType, sizeBytes: Int64($0.sizeBytes))
        }
    }

    private static func mentionedUsers(_ items: [Any]?) -> [String] {
        (items ?? []).compactMap {
            ($0 as? ListThreadMessagesDataItemMentionsItemUser)?.id ?? ($0 as? PostThreadMessageDataMentionsItemUser)?.id
        }
    }

    /// The quote the server stored with a message (`metadata.quote`).
    private static func quote(_ metadataJSON: String?) -> QuoteRef? {
        let q = JSONValue.parse(metadataJSON)?["quote"]
        guard let id = q?["messageId"]?.string else { return nil }
        return QuoteRef(messageId: id, excerpt: q?["excerpt"]?.string ?? "", authorName: q?["authorName"]?.string ?? "")
    }

    static func message(_ m: ListThreadMessagesDataItem) -> ChatMessage {
        withTurn(baseMessage(m), agentId: m.authorAgentId, metadataJSON: SwiftJson.shared.listedMessageMetadata(message: m))
    }

    static func message(_ m: PostThreadMessageData) -> ChatMessage {
        withTurn(baseMessage(m), agentId: m.authorAgentId, metadataJSON: SwiftJson.shared.postedMessageMetadata(message: m))
    }

    /// An agent reply keeps its turn, so the conversation draws it with the live block's view.
    private static func withTurn(
        _ message: ChatMessage, agentId: String?, metadataJSON: String?
    ) -> ChatMessage {
        guard message.isAgent else {
            // A call card (metadata.type "call", ui:call-card) keeps its metadata for the card.
            guard CallCards.shared.cardOfJson(metadataJson: metadataJSON) != nil else { return message }
            var card = message
            card.metadataJSON = metadataJSON
            return card
        }
        var out = message
        out.agentId = agentId
        out.metadataJSON = metadataJSON
        out.turnId = JSONValue.parse(out.metadataJSON)?.text("turnId")
        return out
    }

    private static func baseMessage(_ m: ListThreadMessagesDataItem) -> ChatMessage {
        ChatMessage(
            id: m.id, threadId: m.threadId, authorId: m.authorId, authorName: m.authorName ?? "",
            authorType: m.authorType, authorAvatarUrl: m.authorAvatarUrl, content: m.deletedAt == nil ? m.content : nil,
            createdAt: ISO8601.parse(m.createdAt) ?? Date(), editedAt: m.editedAt.flatMap(ISO8601.parse),
            deletedAt: m.deletedAt.flatMap(ISO8601.parse), replyRootId: m.replyRootId, replyCount: Int(m.replyCount),
            replyAuthors: m.replyAuthors.compactMap(\.name), alsoInChannel: m.alsoInChannel,
            reactions: m.deletedAt == nil ? reactions(m.reactions) : [],
            attachments: m.deletedAt == nil ? attachments(m.attachments) : [],
            mentionedUserIds: mentionedUsers(m.mentions), quote: m.deletedAt == nil ? quote(SwiftJson.shared.listedMessageMetadata(message: m)) : nil)
    }

    private static func baseMessage(_ m: PostThreadMessageData) -> ChatMessage {
        ChatMessage(
            id: m.id, threadId: m.threadId, authorId: m.authorId, authorName: m.authorName ?? "",
            authorType: m.authorType, authorAvatarUrl: m.authorAvatarUrl, content: m.content,
            createdAt: ISO8601.parse(m.createdAt) ?? Date(), editedAt: m.editedAt.flatMap(ISO8601.parse),
            replyRootId: m.replyRootId, alsoInChannel: m.alsoInChannel, reactions: reactions(m.reactions),
            attachments: attachments(m.attachments), mentionedUserIds: mentionedUsers(m.mentions), quote: quote(SwiftJson.shared.postedMessageMetadata(message: m)))
    }
}

/// Where downloaded attachments live: the app's caches, one folder per server and user,
/// deleted when that server's session ends (sign-out, a refused refresh, a revoked
/// device), so another user of a shared device never finds them.
enum AttachmentFiles {
    static var base: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("attachments", isDirectory: true)
    }

    /// The folder name of a server (its origin, made safe for a path).
    static func serverKey(_ server: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: ".-"))
        let key = String(server.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" })
        return safeName(key, fallback: "server")
    }

    /// The files of one user of one server.
    static func folder(base: URL = base, server: String, userId: String) -> URL {
        base.appendingPathComponent(serverKey(server), isDirectory: true)
            .appendingPathComponent(safeName(userId, fallback: "user"), isDirectory: true)
    }

    static func localURL(in folder: URL, fileId: String, thumbnail: Bool, filename: String) -> URL {
        let id = safeName(fileId, fallback: "file")
        let dir = folder.appendingPathComponent(thumbnail ? "\(id)-thumb" : id, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent(safeName(filename, fallback: id))
    }

    /// The last path component of an uploader's name, never `.`, `..` or empty (then the
    /// fallback): a name can never point outside its folder.
    static func safeName(_ name: String, fallback: String) -> String {
        let last = (name.replacingOccurrences(of: "\\", with: "/") as NSString).lastPathComponent
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\u{0}", with: "")
        let trimmed = last.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed == "." || trimmed == ".." || trimmed == "/" { return fallback }
        return trimmed
    }

    /// Deletes every file downloaded from that server (all its users).
    static func wipe(base: URL = base, server: String) {
        try? FileManager.default.removeItem(at: base.appendingPathComponent(serverKey(server), isDirectory: true))
    }
}
