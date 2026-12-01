// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

@testable import Liaison

/// A scripted workspace: every call records itself and answers what the test set. A
/// `gate` holds a call until the test opens it (slow answers, out-of-order answers).
@MainActor
final class FakeWorkspaceClient: WorkspaceClient {
    private(set) var calls: [String] = []
    private let hub = WorkspaceEventHub()

    /// Calls held until `open(name)`.
    private var gates: [String: [CheckedContinuation<Void, Never>]] = [:]
    var gated: Set<String> = []

    func open(_ name: String) {
        gated.remove(name)
        for c in gates[name] ?? [] { c.resume() }
        gates[name] = nil
    }

    private func pass(_ name: String) async {
        guard gated.contains(name) else { return }
        await withCheckedContinuation { gates[name, default: []].append($0) }
    }

    func emit(_ event: WorkspaceEvent) { hub.send(event) }
    func events() -> AsyncStream<WorkspaceEvent> { hub.stream() }

    // attention
    var markResult: Result<MarkReadResult, WorkspaceError>?
    var unreadFailure: WorkspaceError?
    private(set) var markedBulk: [[AttentionRef]] = []
    private(set) var markedOne: [AttentionRef] = []
    private(set) var unreadIds: [[String]] = []
    var brief: Result<HomeBrief, WorkspaceError> = .success(.none)

    func markRead(_ item: AttentionRef) async throws(WorkspaceError) {
        calls.append("markRead:\(item.entityId)")
        markedOne.append(item)
    }

    func markRead(_ items: [AttentionRef]) async throws(WorkspaceError) -> MarkReadResult {
        calls.append("markReadBulk:\(items.map(\.entityId).joined(separator: ","))")
        markedBulk.append(items)
        await pass("markReadBulk")
        if let markResult { return try markResult.get() }
        return MarkReadResult(marked: items.count, eventIds: items.map { "ev-\($0.entityId)" })
    }

    func markUnread(eventIds: [String]) async throws(WorkspaceError) -> Int {
        calls.append("markUnread:\(eventIds.joined(separator: ","))")
        unreadIds.append(eventIds)
        if let unreadFailure { throw unreadFailure }
        return eventIds.count
    }

    func homeBrief() async throws(WorkspaceError) -> HomeBrief { try brief.get() }

    // search
    var searchAnswers: [String: Result<SearchPage, WorkspaceError>] = [:]
    var searchDefault: Result<SearchPage, WorkspaceError> = .success(SearchPage(hits: [], total: 0))
    private(set) var searches: [(query: String, offset: Int, app: String?, type: String?)] = []
    var recentSearches: [String] = []

    func search(_ query: String, offset: Int, limit: Int, app: String?, entityType: String?) async throws(WorkspaceError) -> SearchPage {
        searches.append((query, offset, app, entityType))
        calls.append("search:\(query):\(offset):\(app ?? "-"):\(entityType ?? "-")")
        await pass("search:\(query)")
        let key = "\(query)|\(offset)|\(app ?? "")|\(entityType ?? "")"
        return try (searchAnswers[key] ?? searchAnswers[query] ?? searchDefault).get()
    }

    // sessions
    var sessionPages: [String: Result<SessionPage, WorkspaceError>] = [:]
    var sessionRow: Result<NodeSession, WorkspaceError> = .success(NodeSession(id: "s1", title: "Fix the test", status: "running"))
    var scriptedEvents: [SessionEvent] = []
    var commandFailure: WorkspaceError?
    private(set) var commands: [SessionCommand] = []

    func sessions(group: String, cursor: String?) async throws(WorkspaceError) -> SessionPage {
        calls.append("sessions:\(group):\(cursor ?? "-")")
        return try (sessionPages["\(group)|\(cursor ?? "")"] ?? sessionPages[group] ?? .success(SessionPage(sessions: [], nextCursor: nil))).get()
    }

    func session(id: String) async throws(WorkspaceError) -> NodeSession {
        calls.append("session:\(id)")
        return try sessionRow.get()
    }

    func sessionEvents(id: String, after: Int, limit: Int) async throws(WorkspaceError) -> [SessionEvent] {
        calls.append("events:\(id):\(after)")
        return Array(scriptedEvents.filter { $0.seq > after }.prefix(limit))
    }

    private(set) var commandIds: [String] = []

    func send(_ command: SessionCommand, session id: String, clientCommandId: String) async throws(WorkspaceError) {
        commands.append(command)
        commandIds.append(clientCommandId)
        await pass("command")
        if let commandFailure { throw commandFailure }
    }

    var nodes: Result<[ComputerNode], WorkspaceError> = .success([])
    var startAnswer: Result<NodeSession, WorkspaceError> = .success(NodeSession(id: "new", title: "New", status: "queued"))
    private(set) var starts: [(prompt: String, model: String, folder: String?, node: String?)] = []

    func myNodes() async throws(WorkspaceError) -> [ComputerNode] { try nodes.get() }

    func startSession(prompt: String, model: String, folderName: String?, nodeId: String?) async throws(WorkspaceError) -> NodeSession {
        starts.append((prompt, model, folderName, nodeId))
        await pass("start")
        return try startAnswer.get()
    }

    // assist
    var capabilities = AssistCapabilities(dictation: true, autoClean: true)
    var transcribeAnswers: [Result<TranscribedText, WorkspaceError>] = []
    private(set) var uploads: [Data] = []
    private(set) var cleaned: [String] = []
    var proofreadAnswer: Result<String, WorkspaceError> = .success("")
    private(set) var proofread: [String] = []

    func assistCapabilities() async throws(WorkspaceError) -> AssistCapabilities { capabilities }

    func transcribe(audio: Data, contentType: String, clean: Bool?, language: String?) async throws(WorkspaceError) -> TranscribedText {
        uploads.append(audio)
        calls.append("transcribe:\(clean.map(String.init) ?? "nil")")
        await pass("transcribe")
        guard !transcribeAnswers.isEmpty else { return TranscribedText(raw: "raw", cleaned: "Clean.") }
        return try transcribeAnswers.removeFirst().get()
    }

    func cleanDictation(_ text: String, language: String?) async throws(WorkspaceError) -> String {
        cleaned.append(text)
        return text + " (cleaned)"
    }

    func proofread(_ text: String, html: Bool) async throws(WorkspaceError) -> String {
        proofread.append(text)
        await pass("proofread")
        return try proofreadAnswer.get()
    }

    // bug reports
    var forwarding = BugReportForwarding(available: true, teamOnly: false)
    var previewAnswer: Result<BugReportPreview, WorkspaceError>?
    var fileAnswer: Result<BugReportFiled, WorkspaceError> = .success(BugReportFiled(teamOnly: false, reference: "T-1", forwarded: nil, skippedCount: 0))
    private(set) var previews: [BugReportInput] = []
    private(set) var filed: [(input: BugReportInput, preview: BugReportPreview?)] = []
    var drafts: [AgentBugDraft] = []
    private(set) var sentDrafts: [String] = []
    var recentLogLines: [String] = []

    func bugReportForwarding() async throws(WorkspaceError) -> BugReportForwarding { forwarding }

    func previewBugReport(_ input: BugReportInput, snapshotId: String?) async throws(WorkspaceError) -> BugReportPreview {
        previews.append(input)
        await pass("preview")
        if let previewAnswer { return try previewAnswer.get() }
        return BugReportPreview(
            content: ForwardContent(
                description: input.description, page: input.context.serverHost, userAgent: input.context.userAgent,
                reporterEmail: input.includeEmail ? "me@example.com" : nil, files: [], logs: input.clientLogs, logsTruncated: false),
            digest: "d-\(previews.count)", snapshotId: "snap")
    }

    func fileBugReport(_ input: BugReportInput, preview: BugReportPreview?, teamOnly: Bool) async throws(WorkspaceError) -> BugReportFiled {
        filed.append((input, preview))
        await pass("file")
        return try fileAnswer.get()
    }

    func bugReportDrafts() async throws(WorkspaceError) -> [AgentBugDraft] { drafts }

    func sendBugReportDraft(id: String, digest: String) async throws(WorkspaceError) {
        sentDrafts.append("\(id):\(digest)")
        await pass("draft")
        drafts.removeAll { $0.draftId == id }
    }
}

/// A microphone under the test's control.
@MainActor
final class FakeAudioCapture: AudioCapture {
    var levelValue: Float = 0.5
    var failStartAfter: Int?
    var failLevel = false
    private(set) var starts = 0
    private(set) var cancelled = false
    private(set) var stopped = 0

    func start(_ file: URL) throws {
        starts += 1
        if let n = failStartAfter, starts > n { throw CocoaError(.fileWriteUnknown) }
        try Data(repeating: 7, count: 32).write(to: file)
    }

    func level() throws -> Float {
        if failLevel { throw CocoaError(.fileReadUnknown) }
        return levelValue
    }

    func stop() { stopped += 1 }
    func cancel() { cancelled = true }
}

@MainActor
final class FakeMicPermission: MicrophonePermission {
    var granted: Bool?
    var answer = true
    private(set) var asked = 0

    init(granted: Bool? = true) { self.granted = granted }

    func request() async -> Bool {
        asked += 1
        granted = answer
        return answer
    }
}
