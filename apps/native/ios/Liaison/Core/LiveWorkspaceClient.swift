// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Home, Search, Sessions, dictation and bug reports of one server on the Kotlin core's
/// typed client (`LiaisonApi`). Recent searches live in the device's secure store, per
/// server and user; log lines come from this server's own `RecentLogs` lines only.
@MainActor
final class LiveWorkspaceClient: WorkspaceClient {
    private let connection: ServerConnection
    private let store: SecureStore
    private let hub = WorkspaceEventHub()
    private var session: RealtimeSession?
    private var eventsTask: Task<Void, Never>?

    init(connection: ServerConnection, store: SecureStore) {
        self.connection = connection
        self.store = store
    }

    deinit { eventsTask?.cancel() }

    private var api: LiaisonApi { connection.api }
    private var origin: String { connection.origin.origin }
    private var userId: String? { connection.sessionScope.value?.userId }
    private func trace() -> String { TraceId.shared.next() }

    // ---- realtime ------------------------------------------------------------------

    func attach(_ opened: RealtimeSession?) {
        guard let opened else { return }
        if let session, session === opened { return }
        session = opened
        eventsTask?.cancel()
        eventsTask = Task { [weak self] in
            for await event in opened.events {
                if let mapped = Self.event(event) { self?.hub.send(mapped) }
            }
        }
    }

    func detach() {
        eventsTask?.cancel()
        eventsTask = nil
        session = nil
    }

    func events() -> AsyncStream<WorkspaceEvent> { hub.stream() }

    /// The frames that change Home (CacheInvalidator's attention rules) or a session.
    static func event(_ event: RealtimeEvent) -> WorkspaceEvent? {
        switch onEnum(of: event) {
        case .resyncRequired: return .resync
        case .event(let e):
            let p = e.payload
            return WorkspaceFrame.event(
                app: p.app, entity: p.entity, entityId: p.entityId,
                sessionId: JsonFields.shared.string(element: p.data, key: "sessionId"))
        default: return nil
        }
    }

    // ---- attention -----------------------------------------------------------------

    func markRead(_ item: AttentionRef) async throws(WorkspaceError) {
        do {
            try await api.markAttentionRead(
                body: MarkAttentionReadRequest(app: item.app, entityId: item.entityId, entityType: item.entityType), traceId: trace())
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func markRead(_ items: [AttentionRef]) async throws(WorkspaceError) -> MarkReadResult {
        do {
            let body = MarkAttentionReadBulkRequest(
                items: items.map { MarkAttentionReadRequest(app: $0.app, entityId: $0.entityId, entityType: $0.entityType) })
            let data = try await api.markAttentionReadBulk(body: body, traceId: trace()).data.need()
            return MarkReadResult(marked: Int(data.marked), eventIds: data.eventIds)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func markUnread(eventIds: [String]) async throws(WorkspaceError) -> Int {
        do {
            let data = try await api.markAttentionUnread(body: MarkAttentionUnreadRequest(eventIds: eventIds), traceId: trace()).data.need()
            return Int(data.restored)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    /// Home's "Today's brief": none without a morning-brief routine or before it wrote.
    func homeBrief() async throws(WorkspaceError) -> HomeBrief {
        do {
            guard let data = try await api.getHomeBrief(traceId: trace()).data as? GetHomeBriefData, let message = data.message else {
                return .none
            }
            return .ready(text: message.text, at: ISO8601.parse(message.at), threadId: message.threadId)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    // ---- search --------------------------------------------------------------------

    func search(_ query: String, offset: Int, limit: Int, app: String?, entityType: String?) async throws(WorkspaceError) -> SearchPage {
        do {
            let page = try await api.searchPage(
                q: query, limit: KotlinInt(int: Int32(limit)), offset: KotlinInt(int: Int32(offset)), app: app,
                entityType: entityType, traceId: trace())
            let items = (page.data as? [SearchPageDataItem]) ?? []
            let total = (page.meta as? SearchPageMeta).map { Int($0.total) } ?? items.count
            return SearchPage(hits: items.map(Self.hit), total: total)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    static func hit(_ item: SearchPageDataItem) -> SearchHit {
        SearchHit(
            id: item.id, app: item.app, entityType: item.entity_type, entityId: item.entity_id ?? item.id,
            title: item.title.flatMap { $0.isEmpty ? nil : $0 }, body: item.body.flatMap { $0.isEmpty ? nil : $0 },
            threadId: item.thread_id, replyRootId: item.replyRootId)
    }

    var recentSearches: [String] {
        get {
            guard let key = recentKey, let text = store.get(key: key), let data = text.data(using: .utf8),
                  let list = try? JSONDecoder().decode([String].self, from: data)
            else { return [] }
            return list
        }
        set {
            guard let key = recentKey else { return }
            if newValue.isEmpty {
                store.remove(key: key)
            } else if let data = try? JSONEncoder().encode(newValue), let text = String(data: data, encoding: .utf8) {
                store.set(key: key, value: text)
            }
        }
    }

    private var recentKey: String? { userId.map { RecentSearches.key(origin: origin, userId: $0) } }

    /// Sign-out (or a session that ended): this user's recent searches and this server's
    /// log lines go. Runs while the session's user id is still known.
    func forgetUser(_ userId: String?) {
        if let userId { store.remove(key: RecentSearches.key(origin: origin, userId: userId)) }
        RecentLogs.shared.clear(origin: origin)
    }

    // ---- sessions ------------------------------------------------------------------

    func sessions(group: String, cursor: String?) async throws(WorkspaceError) -> SessionPage {
        do {
            let data = try await api.listNodeSessions(group: group, cursor: cursor, traceId: trace()).data.need()
            return SessionPage(sessions: data.sessions.map(Self.session), nextCursor: data.nextCursor)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func session(id: String) async throws(WorkspaceError) -> NodeSession {
        do {
            guard let row = try await api.getNodeSession(id: id, traceId: trace()).data as? ListNodeSessionsDataSessionsItem else {
                throw CoreFailure.invalidAnswer
            }
            return Self.session(row)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    /// One transcript event. The payload crosses as JSON text: Kotlin/Native hands a JsonObject to
    /// Swift as an NSDictionary, whose `description` is not JSON (every row then read as empty).
    nonisolated static func event(_ e: ListNodeSessionEventsDataEventsItem) -> SessionEvent {
        SessionEvent(
            seq: Int(e.seq), type: e.type, parentToolUseId: e.parentToolUseId,
            payload: SwiftJson.shared.text(element: e.payload).flatMap(WireJSON.parse) ?? .null)
    }

    func sessionEvents(id: String, after: Int, limit: Int) async throws(WorkspaceError) -> [SessionEvent] {
        do {
            let data = try await api.listNodeSessionEvents(
                id: id, after: KotlinInt(int: Int32(after)), before: nil, limit: KotlinInt(int: Int32(limit)), scope: "top",
                parent: nil, traceId: trace()).data.need()
            return data.events.map(Self.event)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func send(_ command: SessionCommand, session id: String, clientCommandId: String) async throws(WorkspaceError) {
        let body: SendNodeSessionCommandRequest
        switch command {
        case .message(let text, let confirm):
            body = SendNodeSessionCommandRequestMessage(
                clientCommandId: clientCommandId,
                payload: SendNodeSessionCommandRequestMessagePayload(
                    confirmDrivenElsewhere: confirm ? KotlinBoolean(bool: true) : nil, text: text))
        case .stop:
            body = SendNodeSessionCommandRequestStop(clientCommandId: clientCommandId, payload: SendNodeSessionCommandRequestStopPayload())
        case .markDone:
            body = SendNodeSessionCommandRequestMarkDone(clientCommandId: clientCommandId, payload: SendNodeSessionCommandRequestMarkDonePayload(summary: nil))
        case .permission(let requestId, let allow, let forSession):
            body = SendNodeSessionCommandRequestPermissionDecision(
                clientCommandId: clientCommandId,
                payload: SendNodeSessionCommandRequestPermissionDecisionPayload(
                    allow: allow, requestId: requestId, scope: forSession ? .session : .once))
        case .answer(let requestId, let answers):
            body = SendNodeSessionCommandRequestAnswer(
                clientCommandId: clientCommandId,
                payload: SendNodeSessionCommandRequestAnswerPayload(answers: answers, requestId: requestId))
        }
        do {
            _ = try await api.sendNodeSessionCommand(id: id, body: body, traceId: trace())
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func myNodes() async throws(WorkspaceError) -> [ComputerNode] {
        do {
            let data = try await api.listMyNodes(traceId: trace()).data.need()
            return data.nodes.map { n in
                ComputerNode(
                    id: n.id, name: n.name, enabled: n.enabled, online: n.online, simulated: n.simulated,
                    folders: n.sharedFolderNames ?? [], models: (n.models ?? []).map { .init(id: $0.id, label: $0.label) })
            }
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func startSession(prompt: String, model: String, folderName: String?, nodeId: String?) async throws(WorkspaceError) -> NodeSession {
        do {
            let body = CreateNodeSessionRequest(agentId: nil, folderName: folderName, model: model, nodeId: nodeId, prompt: prompt)
            guard let row = try await api.createNodeSession(body: body, traceId: trace()).data as? ListNodeSessionsDataSessionsItem else {
                throw CoreFailure.invalidAnswer
            }
            return Self.session(row)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    static func session(_ s: ListNodeSessionsDataSessionsItem) -> NodeSession {
        NodeSession(
            id: s.id, title: s.title, prompt: s.prompt, status: s.status, folderName: s.folderName, repo: s.repo,
            worktreePath: s.worktreePath, model: s.model, autonomy: s.autonomy, effort: s.effort, branch: s.branch,
            prUrl: s.prUrl, nodeId: s.nodeId, claudeCode: s.claudeCode, source: s.source,
            createdAt: ISO8601.parse(s.createdAt), startedAt: s.startedAt.flatMap(ISO8601.parse),
            endedAt: s.endedAt.flatMap(ISO8601.parse), pendingCount: Int(s.pendingCount), waitingReason: s.waitingReason,
            reasonCode: s.reasonCode, tokensIn: s.tokensIn, tokensOut: s.tokensOut, following: s.following, importMode: s.importMode)
    }

    // ---- dictation -----------------------------------------------------------------

    func assistCapabilities() async throws(WorkspaceError) -> AssistCapabilities {
        do {
            let data = try await api.getAssistCapabilities(traceId: trace()).data.need()
            return AssistCapabilities(dictation: data.dictation, autoClean: data.autoClean)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func transcribe(audio: Data, contentType: String, clean: Bool?, language: String?) async throws(WorkspaceError) -> TranscribedText {
        do {
            let data = try await api.transcribeAudio(
                audio: Self.bytes(audio), contentType: contentType, clean: clean.map { KotlinBoolean(bool: $0) },
                language: language, traceId: trace()).data.need()
            return TranscribedText(raw: data.raw, cleaned: data.cleaned)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func cleanDictation(_ text: String, language: String?) async throws(WorkspaceError) -> String {
        do {
            return try await api.cleanDictation(body: CleanDictationRequest(language: language, text: text), traceId: trace()).data.need().cleaned
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func proofread(_ text: String, html: Bool) async throws(WorkspaceError) -> String {
        do {
            let body = ProofreadTextRequest(format: html ? .html : .text, text: text)
            return try await api.proofreadText(body: body, traceId: trace()).data.need().text
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    static func bytes(_ data: Data) -> KotlinByteArray {
        let array = KotlinByteArray(size: Int32(data.count))
        data.withUnsafeBytes { raw in
            for (i, b) in raw.bindMemory(to: Int8.self).enumerated() { array.set(index: Int32(i), value: b) }
        }
        return array
    }

    // ---- bug reports ---------------------------------------------------------------

    var recentLogLines: [String] { RecentLogs.shared.lines(origin: origin) }

    func bugReportForwarding() async throws(WorkspaceError) -> BugReportForwarding {
        do {
            let data = try await api.getBugReportForwarding(traceId: trace()).data.need()
            return BugReportForwarding(available: data.available, teamOnly: data.teamOnly)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    private static func wire(_ a: ReportAttachment) -> FileBugReportRequestAttachmentsItem {
        FileBugReportRequestAttachmentsItem(bytesBase64: a.bytes.base64EncodedString(), filename: a.name, mimeType: a.mimeType)
    }

    private static func context(_ c: ReportContext) -> FileBugReportRequestContext {
        FileBugReportRequestContext(appVersion: c.appVersion, url: c.serverHost, userAgent: c.userAgent)
    }

    func previewBugReport(_ input: BugReportInput, snapshotId: String?) async throws(WorkspaceError) -> BugReportPreview {
        do {
            let body = PreviewBugReportForwardRequest(
                attachmentIndexes: input.forwardIndexes.sorted().map { KotlinLong(value: Int64($0)) },
                attachments: input.attachments.map(Self.wire), clientLogs: input.clientLogs, context: Self.context(input.context),
                description: input.description, includeEmail: KotlinBoolean(bool: input.includeEmail), snapshotId: snapshotId)
            let data = try await api.previewBugReportForward(body: body, traceId: trace()).data.need()
            var content = Self.content(data.data)
            content = ForwardContent(
                description: content.description, page: content.page, userAgent: content.userAgent,
                reporterEmail: content.reporterEmail,
                files: data.attachments.map { a in
                    ForwardContent.File(
                        index: Int(a.index), filename: a.filename, mimeType: a.mimeType, sizeBytes: Int(a.sizeBytes),
                        blocked: a.blocked, tooLarge: a.tooLarge)
                },
                logs: content.logs, logsTruncated: content.logsTruncated, serverErrors: content.serverErrors)
            return BugReportPreview(content: content, digest: data.digest, snapshotId: data.snapshotId)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func fileBugReport(_ input: BugReportInput, preview: BugReportPreview?, teamOnly: Bool) async throws(WorkspaceError) -> BugReportFiled {
        do {
            let forward = preview.map { p in
                FileBugReportRequestForward(
                    attachmentIndexes: input.forwardIndexes.sorted().map { KotlinLong(value: Int64($0)) }, digest: p.digest,
                    includeEmail: input.includeEmail, snapshotId: p.snapshotId,
                    teamOnly: teamOnly ? KotlinBoolean(bool: true) : nil)
            }
            let body = FileBugReportRequest(
                attachments: input.attachments.isEmpty ? nil : input.attachments.map(Self.wire), clientLogs: input.clientLogs,
                context: Self.context(input.context), description: input.description, forward: forward)
            let data = try await api.fileBugReport(body: body, traceId: trace()).data.need()
            return BugReportFiled(
                teamOnly: data.teamOnly?.boolValue == true, reference: data.messageId ?? data.ticketHandle,
                forwarded: data.forwarded.map(Self.forwarded), skippedCount: data.attachmentsSkipped.count)
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    private static func forwarded(_ f: FileBugReportDataForwarded) -> String {
        switch f {
        case .queued: "queued"
        case .unavailable: "unavailable"
        case .failed: "failed"
        default: "unknown"
        }
    }

    func bugReportDrafts() async throws(WorkspaceError) -> [AgentBugDraft] {
        do {
            let drafts = (try await api.listBugReportDrafts(traceId: trace()).data as? [ListBugReportDraftsDataItem]) ?? []
            return drafts.filter { $0.sentMessageId == nil }.map { d in
                var content = Self.content(d.data)
                content.notSent = d.attachmentsNotSent.map(\.filename)
                return AgentBugDraft(draftId: d.draftId, digest: d.digest, content: content, createdAt: ISO8601.parse(d.createdAt))
            }
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    func sendBugReportDraft(id: String, digest: String) async throws(WorkspaceError) {
        do {
            _ = try await api.sendBugReportDraft(draftId: id, body: SendBugReportDraftRequest(digest: digest), traceId: trace())
        } catch {
            throw WorkspaceError.from(error)
        }
    }

    private static func content(_ d: ListBugReportDraftsDataItemData) -> ForwardContent {
        let r = d.report
        return ForwardContent(
            description: r.description_, page: r.page, userAgent: r.userAgent, reporterEmail: d.reporter?.email,
            files: r.attachments.map { a in
                ForwardContent.File(index: Int(a.index), filename: a.filename, mimeType: a.mimeType, sizeBytes: Int(a.sizeBytes))
            },
            logs: r.logs, logsTruncated: r.logsTruncated,
            serverErrors: (r.serverErrors ?? []).map { ForwardContent.ServerError(signature: $0.signature, count: Int($0.count1h)) })
    }
}

/// One realtime frame as Home and Sessions read it (pure, for tests).
enum WorkspaceFrame {
    static func event(app: String, entity: String, entityId: String?, sessionId: String?) -> WorkspaceEvent? {
        if entity.hasPrefix("node_session") {
            return .sessionChanged(sessionId: sessionId ?? entityId, row: entity == "node_session")
        }
        if entity.hasPrefix("attention") || entity == "approval_request" || entity == "scope_request"
            || (app == "kernel" && (entity == "message" || entity == "read_state")) {
            return .attentionChanged
        }
        return nil
    }
}

extension WorkspaceError {
    /// The core's `ApiError` (with the server's message when it sent one).
    static func from(_ error: Error) -> WorkspaceError {
        if let e = error as? WorkspaceError { return e }
        if let failure = error as? CoreFailure { return WorkspaceError(failure) }
        let failure = CoreFailure.from(error)
        if let apiError = (error as NSError).userInfo["KotlinException"] as? ApiError, case .http(let http) = onEnum(of: apiError) {
            return WorkspaceError(failure, message: http.serverMessage, status: Int(http.status))
        }
        return WorkspaceError(failure)
    }
}

/// The key of one user's recent searches on one server.
enum RecentSearches {
    static let max = 8

    static func key(origin: String, userId: String) -> String { "liaison.native.recentSearches@\(origin)#\(userId)" }

    /// `query` first, without a case-insensitive twin, at most `max`.
    static func adding(_ query: String, to list: [String]) -> [String] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return list }
        return Array(([q] + list.filter { $0.caseInsensitiveCompare(q) != .orderedSame }).prefix(max))
    }
}

extension Optional {
    /// A contract envelope's `data` (optional on the Swift side of the bridge): an answer
    /// without it is one the app cannot read.
    func need() throws(CoreFailure) -> Wrapped {
        guard let value = self else { throw .invalidAnswer }
        return value
    }
}
