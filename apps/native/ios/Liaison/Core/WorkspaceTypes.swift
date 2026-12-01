// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// Home, Search, Sessions, dictation and bug reports (P3 T3.3) as the screens see them:
/// Swift values only. The live client maps the core's contract types into these; the
/// stand-in core and the tests build them directly.

/// A workspace call that failed: the core's failure, plus the server's own words when it
/// sent some (a dictation refusal, a 409 on Stop), already in the user's language.
struct WorkspaceError: Error, Equatable, Sendable {
    let failure: CoreFailure
    var message: String?
    /// The HTTP status of a refusal or a server error (503: search starting up).
    var status: Int?

    init(_ failure: CoreFailure, message: String? = nil, status: Int? = nil) {
        self.failure = failure
        self.message = message?.isEmpty == true ? nil : message
        if let status { self.status = status } else if case .rejected(let s, _) = failure { self.status = s }
    }
}

// ---- attention (Home) ------------------------------------------------------------------

/// What the server needs to mark one attention item read.
struct AttentionRef: Hashable, Sendable {
    let app: String
    let entityType: String
    let entityId: String
}

/// web run-group.ts: the cards of one run, or the same action for the same people on one day.
struct RunGroup: Hashable, Sendable {
    let key: String
    let count: Int
    /// `run` or `batch`.
    let basis: String
    let label: String?
    let toolName: String?
}

/// Mark read (bulk): how many were marked, and the event ids an Undo restores.
struct MarkReadResult: Equatable, Sendable {
    let marked: Int
    let eventIds: [String]
}

/// Home's "Today's brief".
enum HomeBrief: Equatable, Sendable {
    /// Not known (loading, an old server, a failed call): the card stays out.
    case unknown
    /// No morning-brief routine yet, or it has not written.
    case none
    case ready(text: String, at: Date?, threadId: String)
}

// ---- search ----------------------------------------------------------------------------

/// One search hit as the list shows it.
struct SearchHit: Identifiable, Equatable, Sendable {
    let id: String
    let app: String
    let entityType: String
    let entityId: String
    let title: String?
    let body: String?
    /// For a message hit: its conversation, and its reply root when it lives in replies.
    var threadId: String?
    var replyRootId: String?
}

/// One page of the server's (RLS-scoped) search.
struct SearchPage: Equatable, Sendable {
    let hits: [SearchHit]
    let total: Int
}

// ---- node sessions ---------------------------------------------------------------------

/// A session on one of the user's computers (the list row and the session header).
struct NodeSession: Identifiable, Equatable, Sendable {
    let id: String
    var title: String
    var prompt: String = ""
    /// running, waiting, needs_you, done, stopped, failed, queued, paused.
    var status: String
    var folderName: String?
    var repo: String?
    var worktreePath: String?
    var model: String = ""
    var autonomy: String = ""
    var effort: String?
    var branch: String?
    var prUrl: String?
    var nodeId: String?
    var claudeCode: String?
    var source: String = ""
    var createdAt: Date?
    var startedAt: Date?
    var endedAt: Date?
    var pendingCount: Int = 0
    var waitingReason: String?
    var reasonCode: String?
    var tokensIn: Double = 0
    var tokensOut: Double = 0
    /// A follow-mode import: a read-only mirror of a session another Claude Code drives.
    var following = false
    /// An import's mode (`follow`: a read-only mirror).
    var importMode: String?

    static let endedStatuses: Set<String> = ["done", "stopped", "failed"]

    var ended: Bool { endedAt != nil || Self.endedStatuses.contains(status) }
    var folder: String? { folderName ?? repo }
    /// A Needs you row: it waits on the user.
    var waits: Bool { status == "waiting" || status == "needs_you" || pendingCount > 0 }
    /// A demo's recorded (simulated) computer.
    var isRecorded: Bool { source == "demo" || source == "recorded" }
}

struct SessionPage: Equatable, Sendable {
    let sessions: [NodeSession]
    let nextCursor: String?
}

/// One event of a session's transcript (`payload` as the server sent it).
struct SessionEvent: Equatable, Sendable {
    let seq: Int
    let type: String
    let parentToolUseId: String?
    let payload: WireJSON
}

/// One of the user's own computers, as a new session picks it.
struct ComputerNode: Identifiable, Equatable, Sendable {
    struct Model: Hashable, Sendable {
        let id: String
        let label: String
    }

    let id: String
    let name: String
    var enabled = true
    var online = false
    /// A demo's recorded computer.
    var simulated = false
    /// The shared folders, by name (never a path).
    var folders: [String] = []
    var models: [Model] = []
}

/// The writes a session screen sends through the commands route (D17: the phone drives
/// the session; the web's model, level and autonomy switches stay on the web).
enum SessionCommand: Equatable, Sendable {
    /// A prompt or a follow-up; `confirmDrivenElsewhere` is the owner's second send to a
    /// session another Claude Code drives.
    case message(text: String, confirmDrivenElsewhere: Bool)
    case stop
    case markDone
    case permission(requestId: String, allow: Bool, forSession: Bool)
    case answer(requestId: String, answers: [String: String])
}

// ---- dictation -------------------------------------------------------------------------

struct AssistCapabilities: Equatable, Sendable {
    let dictation: Bool
    let autoClean: Bool
}

struct TranscribedText: Equatable, Sendable {
    let raw: String
    let cleaned: String
}

// ---- bug reports -----------------------------------------------------------------------

struct BugReportForwarding: Equatable, Sendable {
    let available: Bool
    let teamOnly: Bool
}

/// A file the user attached to a report.
struct ReportAttachment: Identifiable, Equatable, Sendable {
    let id = UUID()
    let name: String
    let mimeType: String
    let bytes: Data

    static func == (a: ReportAttachment, b: ReportAttachment) -> Bool { a.id == b.id }
}

/// What a report carries besides the text: shown to the user line by line before Send.
struct ReportContext: Equatable, Sendable {
    let appVersion: String
    let serverHost: String
    let userAgent: String
}

/// What the report sends (the same value for the preview and for the submit).
struct BugReportInput: Equatable, Sendable {
    var description: String
    var attachments: [ReportAttachment]
    var clientLogs: [String]
    var context: ReportContext
    var includeEmail: Bool
    /// Attachments ticked for the Liaison team (indexes into `attachments`).
    var forwardIndexes: [Int]
}

/// The exact content a prepared or previewed report carries to the Liaison team.
struct ForwardContent: Equatable, Sendable {
    struct File: Equatable, Sendable {
        let index: Int
        let filename: String
        let mimeType: String
        let sizeBytes: Int
        var blocked = false
        var tooLarge = false
    }

    struct ServerError: Equatable, Sendable {
        let signature: String
        let count: Int
    }

    let description: String
    let page: String
    let userAgent: String
    let reporterEmail: String?
    let files: [File]
    let logs: [String]
    let logsTruncated: Bool
    var serverErrors: [ServerError] = []
    var notSent: [String] = []
}

/// The forward preview: what the team receives, and the digest the submit carries.
struct BugReportPreview: Equatable, Sendable {
    let content: ForwardContent
    let digest: String
    let snapshotId: String
}

/// The submit's answer.
struct BugReportFiled: Equatable, Sendable {
    let teamOnly: Bool
    let reference: String?
    /// `queued`, `unavailable`, `failed` or nil (not forwarded).
    let forwarded: String?
    let skippedCount: Int
}

/// A report the user's agent prepared (team-only servers): shown in full before Send.
struct AgentBugDraft: Identifiable, Equatable, Sendable {
    var id: String { draftId }
    let draftId: String
    let digest: String
    let content: ForwardContent
    let createdAt: Date?
}

// ---- realtime --------------------------------------------------------------------------

/// The socket frames that change what Home and Sessions show.
enum WorkspaceEvent: Equatable, Sendable {
    /// An attention item, an approval or a read state changed: Home refetches.
    case attentionChanged
    /// A `node_session` (`row` true) or `node_session_event` frame about `sessionId`.
    case sessionChanged(sessionId: String?, row: Bool)
    /// The socket missed frames it cannot replay: refetch what is on screen.
    case resync
}

// ---- the client ------------------------------------------------------------------------

/// The workspace half of one server's client (on the main actor, like `ServerClient`).
@MainActor
protocol WorkspaceClient: AnyObject {
    func markRead(_ item: AttentionRef) async throws(WorkspaceError)
    func markRead(_ items: [AttentionRef]) async throws(WorkspaceError) -> MarkReadResult
    /// Undo of a mark read: answers how many came back.
    func markUnread(eventIds: [String]) async throws(WorkspaceError) -> Int
    func homeBrief() async throws(WorkspaceError) -> HomeBrief

    func search(_ query: String, offset: Int, limit: Int, app: String?, entityType: String?) async throws(WorkspaceError) -> SearchPage
    /// This user's recent searches on this server (this device only, newest first).
    var recentSearches: [String] { get set }

    func sessions(group: String, cursor: String?) async throws(WorkspaceError) -> SessionPage
    func session(id: String) async throws(WorkspaceError) -> NodeSession
    func sessionEvents(id: String, after: Int, limit: Int) async throws(WorkspaceError) -> [SessionEvent]
    /// `clientCommandId`: the command's own id, reused when it is sent again after a lost
    /// answer; the server applies one id once (a repeat answers 409 `duplicate`).
    func send(_ command: SessionCommand, session id: String, clientCommandId: String) async throws(WorkspaceError)
    /// The user's own computers (not revoked), with what each offers a new session.
    func myNodes() async throws(WorkspaceError) -> [ComputerNode]
    /// Starts a session on one of the user's computers (a refusal's code names why).
    /// `nodeId`: the computer the user picked (the server refuses another user's).
    func startSession(prompt: String, model: String, folderName: String?, nodeId: String?) async throws(WorkspaceError) -> NodeSession

    func assistCapabilities() async throws(WorkspaceError) -> AssistCapabilities
    func transcribe(audio: Data, contentType: String, clean: Bool?, language: String?) async throws(WorkspaceError) -> TranscribedText
    func cleanDictation(_ text: String, language: String?) async throws(WorkspaceError) -> String
    func proofread(_ text: String, html: Bool) async throws(WorkspaceError) -> String

    func bugReportForwarding() async throws(WorkspaceError) -> BugReportForwarding
    func previewBugReport(_ input: BugReportInput, snapshotId: String?) async throws(WorkspaceError) -> BugReportPreview
    func fileBugReport(_ input: BugReportInput, preview: BugReportPreview?, teamOnly: Bool) async throws(WorkspaceError) -> BugReportFiled
    func bugReportDrafts() async throws(WorkspaceError) -> [AgentBugDraft]
    func sendBugReportDraft(id: String, digest: String) async throws(WorkspaceError)
    /// This server's recent app log lines (never another server's), oldest first.
    var recentLogLines: [String] { get }

    /// A new subscription to the socket's Home and Sessions frames.
    func events() -> AsyncStream<WorkspaceEvent>
}

/// Fans the socket's workspace frames out to every screen that listens.
@MainActor
final class WorkspaceEventHub {
    private var subscribers: [UUID: AsyncStream<WorkspaceEvent>.Continuation] = [:]

    func stream() -> AsyncStream<WorkspaceEvent> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<WorkspaceEvent>.makeStream(bufferingPolicy: .bufferingNewest(64))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.subscribers[id] = nil }
        }
        return stream
    }

    func send(_ event: WorkspaceEvent) {
        for continuation in subscribers.values { continuation.yield(event) }
    }
}

/// A JSON value read from the wire (a session event's payload), Sendable.
enum WireJSON: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([WireJSON])
    case object([String: WireJSON])

    /// Parses JSON text (the core's `JsonElement.toString()`); nil when it is not JSON.
    static func parse(_ text: String) -> WireJSON? {
        guard let data = text.data(using: .utf8),
              let any = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        else { return nil }
        return from(any)
    }

    static func from(_ any: Any) -> WireJSON {
        switch any {
        case let n as NSNumber:
            if CFGetTypeID(n) == CFBooleanGetTypeID() { return .bool(n.boolValue) }
            return .number(n.doubleValue)
        case let s as String: return .string(s)
        case let a as [Any]: return .array(a.map(from))
        case let o as [String: Any]: return .object(o.mapValues(from))
        default: return .null
        }
    }

    subscript(key: String) -> WireJSON? {
        if case .object(let o) = self { return o[key] }
        return nil
    }

    /// The text of a string (or a number / bool as written); "" otherwise.
    var text: String {
        switch self {
        case .string(let s): s
        case .number(let n): n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)
        case .bool(let b): b ? "true" : "false"
        default: ""
        }
    }

    var bool: Bool {
        switch self {
        case .bool(let b): b
        case .string(let s): s == "true"
        default: false
        }
    }

    var array: [WireJSON] {
        if case .array(let a) = self { return a }
        return []
    }

    func string(_ key: String) -> String { self[key]?.text ?? "" }

    /// JSON text of this value (sorted keys).
    func json(pretty: Bool = false) -> String {
        var options: JSONSerialization.WritingOptions = [.fragmentsAllowed, .sortedKeys]
        if pretty { options.insert(.prettyPrinted) }
        guard let data = try? JSONSerialization.data(withJSONObject: any, options: options),
              let text = String(data: data, encoding: .utf8)
        else { return text }
        return text
    }

    private var any: Any {
        switch self {
        case .null: NSNull()
        case .bool(let b): b
        case .number(let n): n
        case .string(let s): s
        case .array(let a): a.map(\.any)
        case .object(let o): o.mapValues(\.any)
        }
    }
}
