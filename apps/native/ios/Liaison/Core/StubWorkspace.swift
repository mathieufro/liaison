// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation

/// The stand-in core's Home, Search, Sessions, dictation and bug reports (UI tests and
/// screenshots): the Resonant Audio Labs sample world, fiction. Launch arguments:
/// `-LiaisonStubTeamOnly` (a server that sends reports only to the Liaison team, with a
/// prepared draft), `-LiaisonStubSearchDown` (the search index is starting up).
@MainActor
final class StubWorkspaceClient: WorkspaceClient {
    var offline = false
    private let hub = WorkspaceEventHub()
    private var recent: [String] = ["studio monitors"]
    private var marked: Set<String> = []
    private var answered: Set<String> = []
    private var stopped = false
    private var sent: [String] = []
    private var started: [NodeSession] = []
    private let args = ProcessInfo.processInfo.arguments

    private func check() throws(WorkspaceError) {
        if offline { throw WorkspaceError(.offline) }
    }

    func events() -> AsyncStream<WorkspaceEvent> { hub.stream() }

    // ---- attention -------------------------------------------------------------------

    func markRead(_ item: AttentionRef) async throws(WorkspaceError) {
        try check()
        marked.insert(item.entityId)
    }

    func markRead(_ items: [AttentionRef]) async throws(WorkspaceError) -> MarkReadResult {
        try check()
        for i in items { marked.insert(i.entityId) }
        return MarkReadResult(marked: items.count, eventIds: items.map { "ev-\($0.entityId)" })
    }

    func markUnread(eventIds: [String]) async throws(WorkspaceError) -> Int {
        try check()
        for id in eventIds { marked.remove(String(id.dropFirst(3))) }
        return eventIds.count
    }

    /// The feed minus what was read here (the stub server's own read state).
    func unread(_ rows: [AttentionRow]) -> [AttentionRow] { rows.filter { !marked.contains($0.entityId) } }

    func homeBrief() async throws(WorkspaceError) -> HomeBrief {
        try check()
        return .ready(
            text: "Three orders shipped overnight. Atelier Nord asked for a quote on 12 studio monitors; your agent drafted it and waits for your OK. Ticket 1042 is still stuck at 80 %.",
            at: Date().addingTimeInterval(-3 * 3600), threadId: "t1")
    }

    // ---- search ----------------------------------------------------------------------

    static let hits: [SearchHit] = [
        SearchHit(id: "s1", app: "kernel", entityType: "message", entityId: "m2-3",
                  title: nil, body: "The studio monitors restock lands on Thursday, 24 units.", threadId: "t2"),
        SearchHit(id: "s2", app: "kernel", entityType: "thread", entityId: "t2", title: "Studio monitors restock", body: nil),
        // The stand-in tickets' first ticket, so the hit opens its native screen.
        SearchHit(id: "s3", app: "tickets", entityType: "ticket", entityId: "t-1",
                  title: "Pedal board arrived with a cracked footswitch", body: "Shipped with the studio monitors order; the footswitch is cracked."),
        SearchHit(id: "s4", app: "files", entityType: "file", entityId: "f9", title: "Studio monitors datasheet.pdf", body: nil),
        SearchHit(id: "s5", app: "contacts", entityType: "contact", entityId: "c4", title: "Atelier Nord", body: "Studio monitor dealer, Lyon"),
    ]

    func search(_ query: String, offset: Int, limit: Int, app: String?, entityType: String?) async throws(WorkspaceError) -> SearchPage {
        try check()
        try? await Task.sleep(for: .milliseconds(120))
        if args.contains("-LiaisonStubSearchDown") { throw WorkspaceError(.server, status: 503) }
        let q = query.lowercased()
        var all: [SearchHit] = []
        if q.contains("studio") || q.contains("monitor") {
            all = Self.hits
            // A long result set, for paging.
            all += (1...30).map { i in
                SearchHit(id: "sm\(i)", app: "kernel", entityType: "message", entityId: "mm\(i)", title: nil,
                          body: "Studio monitors note \(i)", threadId: "t2")
            }
        }
        let filtered = all.filter { (app == nil || $0.app == app) && (entityType == nil || $0.entityType == entityType) }
        let page = Array(filtered.dropFirst(offset).prefix(limit))
        return SearchPage(hits: page, total: filtered.count)
    }

    var recentSearches: [String] {
        get { recent }
        set { recent = newValue }
    }

    // ---- sessions --------------------------------------------------------------------

    private static func ago(_ minutes: Double) -> Date { Date().addingTimeInterval(-minutes * 60) }

    var sessionRows: [NodeSession] {
        [
            NodeSession(id: "ns1", title: "Fix the failing export test", status: stopped ? "stopped" : (answered.contains("rq1") ? "running" : "needs_you"),
                        folderName: "studio-site", worktreePath: "/Users/elodie/code/studio-site", model: "claude-sonnet-4-5",
                        autonomy: "guided", effort: "medium", branch: "fix/export-test", source: "app",
                        createdAt: Self.ago(42), startedAt: Self.ago(41), endedAt: stopped ? Self.ago(0) : nil,
                        pendingCount: answered.contains("rq1") ? 0 : 1, waitingReason: answered.contains("rq1") ? nil : "permission: Bash",
                        tokensIn: 182_000, tokensOut: 9_400),
            NodeSession(id: "ns2", title: "Draft the Q4 dealer newsletter", status: "running", folderName: "marketing",
                        model: "claude-haiku-4-5", autonomy: "autonomous", source: "routine", createdAt: Self.ago(12), startedAt: Self.ago(12)),
            NodeSession(id: "ns3", title: "Update the firmware changelog", status: "done", folderName: "firmware", model: "claude-sonnet-4-5",
                        source: "app", createdAt: Self.ago(300), startedAt: Self.ago(299), endedAt: Self.ago(260)),
        ]
    }

    func sessions(group: String, cursor: String?) async throws(WorkspaceError) -> SessionPage {
        try check()
        let rows = sessionRows
        let picked: [NodeSession]
        switch group {
        case "needs_you": picked = rows.filter(\.waits)
        case "running": picked = started + rows.filter { !$0.waits && !$0.ended }
        case "done": picked = rows.filter { $0.status == "done" }
        case "failed": picked = rows.filter { $0.status == "failed" || $0.status == "stopped" }
        default: picked = []
        }
        return SessionPage(sessions: picked, nextCursor: nil)
    }

    func myNodes() async throws(WorkspaceError) -> [ComputerNode] {
        try check()
        return [
            ComputerNode(id: "n1", name: "Studio Mac", online: true, folders: ["studio-site", "firmware", "marketing"],
                         models: [.init(id: "claude-sonnet-4-5", label: "Sonnet 4.5"), .init(id: "claude-haiku-4-5", label: "Haiku 4.5")]),
            ComputerNode(id: "n2", name: "Travel laptop", online: false, folders: ["studio-site"],
                         models: [.init(id: "claude-sonnet-4-5", label: "Sonnet 4.5")]),
        ]
    }

    func startSession(prompt: String, model: String, folderName: String?, nodeId: String?) async throws(WorkspaceError) -> NodeSession {
        try check()
        let row = NodeSession(id: "ns\(4 + started.count)", title: String(prompt.prefix(60)), prompt: prompt, status: "queued",
                              folderName: folderName, model: model, source: "app", createdAt: Date())
        started.append(row)
        return row
    }

    func session(id: String) async throws(WorkspaceError) -> NodeSession {
        try check()
        if let row = started.first(where: { $0.id == id }) { return row }
        guard let row = sessionRows.first(where: { $0.id == id }) else { throw WorkspaceError(.rejected(status: 404, code: "NOT_FOUND")) }
        return row
    }

    func sessionEvents(id: String, after: Int, limit: Int) async throws(WorkspaceError) -> [SessionEvent] {
        try check()
        guard id == "ns1" else { return [] }
        func e(_ seq: Int, _ type: String, _ json: String) -> SessionEvent {
            SessionEvent(seq: seq, type: type, parentToolUseId: nil, payload: WireJSON.parse(json) ?? .null)
        }
        let all = [
            e(1, "user_message", #"{"text":"Fix the failing export test in studio-site"}"#),
            e(2, "assistant_text", #"{"text":"I will run the export tests first to see what fails."}"#),
            e(3, "tool_call", #"{"id":"tc1","name":"Bash","input":{"command":"bun test src/export.test.ts"}}"#),
            e(4, "tool_result", #"{"id":"tc1","output":"1 fail: expected 24 rows, got 23 (/Users/elodie/code/studio-site/src/export.ts:88)","isError":true}"#),
            e(5, "assistant_text", #"{"text":"The last row is dropped by an off-by-one in src/export.ts. I fixed the loop bound."}"#),
            e(6, "question", #"{"requestId":"rq2","questions":[{"question":"Which formats should the export keep?","header":"Formats","multiSelect":true,"options":[{"label":"CSV"},{"label":"XLSX"},{"label":"PDF"}]},{"question":"Who should review the change?","header":"Review","options":[{"label":"Lucas"},{"label":"Amina"}]}]}"#),
            e(7, "permission_request", #"{"requestId":"rq1","tool":"Bash","input":{"command":"bun test src/export.test.ts"},"reason":"Run the export tests again"}"#),
        ]
        var all2 = all
        for (i, text) in sent.enumerated() {
            let json = String(data: (try? JSONEncoder().encode(["text": text])) ?? Data(), encoding: .utf8) ?? "{}"
            all2.append(e(20 + i, "user_message", json))
        }
        var out = all2.filter { $0.seq > after }
        if answered.contains("rq2") { out.append(e(8, "decision", #"{"requestId":"rq2","outcome":"answered"}"#)) }
        return Array(out.filter { $0.seq > after }.prefix(limit))
    }

    func send(_ command: SessionCommand, session id: String, clientCommandId: String) async throws(WorkspaceError) {
        try check()
        switch command {
        case .message(let text, _): sent.append(text)
        case .stop: stopped = true
        case .markDone: break
        case .permission(let requestId, _, _): answered.insert(requestId)
        case .answer(let requestId, _): answered.insert(requestId)
        }
    }

    // ---- dictation -------------------------------------------------------------------

    func assistCapabilities() async throws(WorkspaceError) -> AssistCapabilities {
        try check()
        return AssistCapabilities(dictation: true, autoClean: true)
    }

    func transcribe(audio: Data, contentType: String, clean: Bool?, language: String?) async throws(WorkspaceError) -> TranscribedText {
        try check()
        try? await Task.sleep(for: .milliseconds(300))
        return TranscribedText(raw: "um ship the monitors on thursday", cleaned: "Ship the monitors on Thursday.")
    }

    func cleanDictation(_ text: String, language: String?) async throws(WorkspaceError) -> String {
        try check()
        return text
    }

    func proofread(_ text: String, html: Bool) async throws(WorkspaceError) -> String {
        try check()
        try? await Task.sleep(for: .milliseconds(200))
        return text.replacingOccurrences(of: "teh", with: "the").replacingOccurrences(of: "recieve", with: "receive")
    }

    // ---- bug reports -----------------------------------------------------------------

    var recentLogLines: [String] {
        [
            "2026-11-30T09:40:12Z INFO GET /api/attention-items 200 trace=t-41",
            "2026-11-30T09:40:13Z INFO realtime connected trace=t-42",
            "2026-11-30T09:41:02Z WARN POST /api/threads/t2/messages 503, retried trace=t-43",
        ]
    }

    func bugReportForwarding() async throws(WorkspaceError) -> BugReportForwarding {
        try check()
        return BugReportForwarding(available: true, teamOnly: args.contains("-LiaisonStubTeamOnly"))
    }

    func previewBugReport(_ input: BugReportInput, snapshotId: String?) async throws(WorkspaceError) -> BugReportPreview {
        try check()
        try? await Task.sleep(for: .milliseconds(150))
        let content = ForwardContent(
            description: input.description, page: input.context.serverHost, userAgent: input.context.userAgent,
            reporterEmail: input.includeEmail ? StubFixtures.profile.email : nil,
            files: input.forwardIndexes.compactMap { i in
                input.attachments.indices.contains(i)
                    ? ForwardContent.File(index: i, filename: input.attachments[i].name, mimeType: input.attachments[i].mimeType, sizeBytes: input.attachments[i].bytes.count)
                    : nil
            },
            logs: input.clientLogs, logsTruncated: false)
        return BugReportPreview(content: content, digest: "digest-\(input.description.count)", snapshotId: "snap-1")
    }

    func fileBugReport(_ input: BugReportInput, preview: BugReportPreview?, teamOnly: Bool) async throws(WorkspaceError) -> BugReportFiled {
        try check()
        return BugReportFiled(teamOnly: teamOnly, reference: teamOnly ? "LR-2041" : "T-311", forwarded: preview != nil && !teamOnly ? "queued" : nil, skippedCount: 0)
    }

    private var draftSent = false

    func bugReportDrafts() async throws(WorkspaceError) -> [AgentBugDraft] {
        try check()
        guard args.contains("-LiaisonStubTeamOnly"), !draftSent else { return [] }
        return [AgentBugDraft(
            draftId: "d1", digest: "draft-digest",
            content: ForwardContent(
                description: "The approvals list on the phone does not refresh after deciding on the web.",
                page: "/approvals", userAgent: "Liaison web 2.0.0", reporterEmail: StubFixtures.profile.email,
                files: [ForwardContent.File(index: 0, filename: "approvals.png", mimeType: "image/png", sizeBytes: 182_400)],
                logs: ["09:12:03 WARN approvals refetch skipped (socket closed)"], logsTruncated: false,
                serverErrors: [ForwardContent.ServerError(signature: "GET /api/approvals 500", count: 2)]),
            createdAt: Date().addingTimeInterval(-600))]
    }

    func sendBugReportDraft(id: String, digest: String) async throws(WorkspaceError) {
        try check()
        draftSent = true
    }
}

/// A microphone that records silence-free fake audio into a tiny file (UI tests).
@MainActor
final class StubAudioCapture: AudioCapture {
    private var n = 0
    func start(_ file: URL) throws { try Data([0, 1, 2, 3]).write(to: file) }
    func level() throws -> Float {
        n += 1
        return 0.25 + 0.2 * Float(sin(Double(n) / 2))
    }
    func stop() {}
    func cancel() {}
}

@MainActor
final class StubMicrophonePermission: MicrophonePermission {
    var granted: Bool? { true }
    func request() async -> Bool { true }
}
#endif
