// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// One question of a request: `multiSelect` lets the user pick several options; no options
/// is free text.
struct QuestionPrompt: Equatable {
    let question: String
    let header: String?
    let options: [String]
    var multiSelect = false
}

/// One line of the transcript, in seq order.
enum TranscriptItem: Equatable, Identifiable {
    enum RequestKind: Equatable { case permission, question, plan }

    struct Request: Equatable {
        let seq: Int
        let requestId: String
        let kind: RequestKind
        let tool: String
        let argument: String
        /// The whole input the request would run (SES-5): the full command, else the
        /// tool's input as written. Shown before Allow, never cut.
        var fullInput: String = ""
        let reason: String
        let questions: [QuestionPrompt]
        let plan: String
        var pending: Bool
        /// How it was decided (allow, allow_session, deny, answered, expired), here or elsewhere.
        var outcome: String?
    }

    case user(seq: Int, text: String)
    case text(seq: Int, text: String, thinking: Bool)
    /// A tool call folded with its result (tap to expand).
    case tool(seq: Int, id: String, name: String, argument: String, result: String?, failed: Bool)
    case request(Request)
    case status(seq: Int, status: String, reason: String)
    case result(seq: Int, text: String, isError: Bool)

    var seq: Int {
        switch self {
        case .user(let s, _), .text(let s, _, _), .tool(let s, _, _, _, _, _), .status(let s, _, _), .result(let s, _, _): s
        case .request(let r): r.seq
        }
    }

    var id: Int { seq }
}

/// The transcript reducer (web transcript.ts): events applied by seq, each seq once (a
/// reconnect's replay or a frame after a pull adds nothing twice), a tool result folded
/// into its call, a decision closing its request card. Paths are shown relative to the
/// session's folder; a home folder never shows.
struct Transcript {
    private(set) var items: [TranscriptItem] = []
    private var seen: Set<Int> = []
    private var earlyResults: [String: (String, Bool)] = [:]
    private var earlyDecisions: [String: String] = [:]
    private(set) var lastSeq = 0
    let folderPath: String?

    init(folderPath: String? = nil) { self.folderPath = folderPath }

    mutating func apply(_ events: [SessionEvent]) { for e in events { apply(e) } }

    mutating func apply(_ e: SessionEvent) {
        guard seen.insert(e.seq).inserted else { return }
        lastSeq = max(lastSeq, e.seq)
        guard e.parentToolUseId == nil else { return }
        let p = e.payload
        switch e.type {
        case "tool_result":
            let id = p.string("id")
            let text = shown(Self.resultText(p["output"] ?? p["content"] ?? p["text"]))
            let failed = p["isError"]?.bool ?? false
            if let i = items.firstIndex(where: { if case .tool(_, id, _, _, _, _) = $0 { true } else { false } }),
               case .tool(let s, _, let name, let arg, _, _) = items[i] {
                items[i] = .tool(seq: s, id: id, name: name, argument: arg, result: text, failed: failed)
            } else {
                earlyResults[id] = (text, failed)
            }
            return
        case "decision":
            let id = p.string("requestId")
            let outcome = p.string("outcome")
            if !close(id, outcome: outcome) { earlyDecisions[id] = outcome }
            return
        default:
            break
        }
        guard let item = item(seq: e.seq, type: e.type, p) else { return }
        if let at = items.firstIndex(where: { $0.seq > item.seq }) { items.insert(item, at: at) } else { items.append(item) }
    }

    /// An answer sent from this device: the card closes before the decision event lands.
    mutating func answered(_ requestId: String, outcome: String) { _ = close(requestId, outcome: outcome) }

    private mutating func close(_ requestId: String, outcome: String) -> Bool {
        guard let i = items.firstIndex(where: { if case .request(let r) = $0 { r.requestId == requestId } else { false } }),
              case .request(var r) = items[i]
        else { return false }
        r.pending = false
        r.outcome = outcome
        items[i] = .request(r)
        return true
    }

    /// The oldest request still waiting (a push to a waiting session opens at it).
    var oldestPending: TranscriptItem.Request? {
        for item in items { if case .request(let r) = item, r.pending { return r } }
        return nil
    }

    private mutating func item(seq: Int, type: String, _ p: WireJSON) -> TranscriptItem? {
        switch type {
        case "user_message": return p["synthetic"]?.bool == true ? nil : .user(seq: seq, text: shown(p.string("text")))
        case "assistant_text": return .text(seq: seq, text: shown(p.string("text")), thinking: false)
        case "thinking": return .text(seq: seq, text: shown(p.string("text")), thinking: true)
        case "tool_call":
            let id = p.string("id")
            let early = earlyResults.removeValue(forKey: id)
            return .tool(seq: seq, id: id, name: p.string("name"), argument: shown(Self.argument(p["input"])), result: early?.0, failed: early?.1 ?? false)
        case "permission_request", "question", "plan_request":
            let requestId = p.string("requestId")
            let decided = earlyDecisions.removeValue(forKey: requestId)
            let kind: TranscriptItem.RequestKind = type == "permission_request" ? .permission : type == "question" ? .question : .plan
            return .request(TranscriptItem.Request(
                seq: seq, requestId: requestId, kind: kind, tool: p.string("tool"),
                argument: kind == .permission ? shown(Self.argument(p["input"])) : "",
                fullInput: kind == .permission ? Self.fullInput(p["input"]) : "", reason: shown(p.string("reason")),
                questions: kind == .question ? Self.questions(p["questions"]) : [], plan: kind == .plan ? shown(p.string("plan")) : "",
                pending: decided == nil, outcome: decided))
        case "status": return .status(seq: seq, status: p.string("status"), reason: shown(p.string("reason")))
        case "result": return .result(seq: seq, text: shown(p.string("text")), isError: p["isError"]?.bool ?? false)
        default: return nil
        }
    }

    private static func questions(_ v: WireJSON?) -> [QuestionPrompt] {
        (v?.array ?? []).compactMap { q in
            guard case .object = q else { return nil }
            let options = (q["options"]?.array ?? []).map { opt -> String in
                if case .object = opt { return opt.string("label") }
                return opt.text
            }.filter { !$0.isEmpty }
            let header = q.string("header")
            return QuestionPrompt(question: q.string("question"), header: header.isEmpty ? nil : header, options: options,
                                  multiSelect: q["multiSelect"]?.bool ?? false)
        }
    }

    /// The whole input of a permission request: the full command (every line), else the
    /// tool's input as JSON. Paths are left as the node sent them, so nothing is hidden.
    static func fullInput(_ input: WireJSON?) -> String {
        guard let input else { return "" }
        let command = input.string("command")
        if !command.isEmpty { return command }
        guard case .object = input else { return input.text }
        return input.json(pretty: true)
    }

    /// The one-line argument of a call: its command, path or pattern, else nothing.
    private static func argument(_ input: WireJSON?) -> String {
        guard let input else { return "" }
        for key in ["command", "file_path", "path", "pattern", "url", "query", "description"] {
            let v = input.string(key)
            if !v.isEmpty { return String(v.split(separator: "\n", omittingEmptySubsequences: false).first ?? "") }
        }
        return ""
    }

    private static func resultText(_ v: WireJSON?) -> String {
        switch v {
        case nil: ""
        case .array(let a)?: a.map { item in if case .object = item { item.string("text") } else { item.text } }.joined(separator: "\n")
        case .object?: v!.string("text")
        default: v!.text
        }
    }

    nonisolated(unsafe) private static let home = try! NSRegularExpression(pattern: #"(/Users|/home)/[^/\s"']+"#)

    /// Paths relative to the folder; a home folder as `~`.
    func shown(_ text: String) -> String {
        var out = text
        if let folder = folderPath?.trimmingCharacters(in: CharacterSet(charactersIn: "/")), !folder.isEmpty {
            let root = "/" + folder
            out = out.replacingOccurrences(of: root + "/", with: "").replacingOccurrences(of: root, with: ".")
        }
        return Self.home.stringByReplacingMatches(in: out, range: NSRange(out.startIndex..., in: out), withTemplate: "~")
    }
}

/// One session's screen (web SessionView, read-mostly): the row, the transcript pulled by
/// seq and kept live by `node_session_event` frames (a frame only says "pull"), Stop
/// after a confirm, Mark done, and the request cards answered through the commands route.
@Observable
@MainActor
final class SessionModel {
    let id: String
    private let workspace: WorkspaceClient
    private let onFailure: (CoreFailure) -> Void
    static let pageSize = 200
    static let maxPages = 25

    private(set) var session: NodeSession?
    private(set) var loading = true
    private(set) var failed = false
    private(set) var transcript = Transcript()
    /// Transcript lines that arrived while the user read older output.
    private(set) var newSinceScroll = 0
    private(set) var stopping = false
    private(set) var markingDone = false
    /// Requests whose answer is on its way (their buttons are off).
    private(set) var answering: Set<String> = []
    /// The server's refusal in words ("" when it gave none).
    var refusal: String?
    /// The steering composer's text (kept when a send fails).
    var draft = "" {
        // A confirmation to resume a session driven elsewhere is for the text it was asked for.
        didSet { if draft != oldValue && !sending { drivenAsk = false } }
    }
    private(set) var sending = false
    /// Another Claude Code drives the session: the next Send confirms resuming it here too.
    private(set) var drivenAsk = false
    private var pulling = false
    private var pullAgain = false
    private var eventsTask: Task<Void, Never>?

    /// The device owner's Face ID / passcode, asked right before Allow, Allow for this
    /// session and Approve plan (SES-4), whatever the app lock says. False sends nothing.
    private let confirmOwner: (String) async -> Bool

    init(
        id: String, workspace: WorkspaceClient, onFailure: @escaping (CoreFailure) -> Void = { _ in },
        confirmOwner: @escaping (String) async -> Bool
    ) {
        self.id = id
        self.workspace = workspace
        self.onFailure = onFailure
        self.confirmOwner = confirmOwner
    }

    var items: [TranscriptItem] { transcript.items }

    /// Stop is offered while the session can still be stopped.
    var canStop: Bool { session.map { !$0.ended } ?? false }

    /// The composer shows unless the session is a read-only mirror: a follow-mode import
    /// (the server refuses `follow_read_only`, commands.ts). An in-place follow driven from
    /// VS Code keeps it, with the second-Send confirmation.
    var canSteer: Bool { session.map { !($0.source == "import" && $0.importMode == "follow") } ?? false }

    /// Several questions wait: they are answered in their card, not by a message.
    var answerInCard: Bool {
        transcript.items.contains { if case .request(let r) = $0 { r.pending && r.kind == .question && r.questions.count > 1 } else { false } }
    }

    /// Sends the composer's text to the session (a follow-up, or the prompt that resumes an
    /// ended one). The text stays when the send fails; once, however often it is tapped.
    func sendDraft() async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !sending, canSteer else { return }
        sending = true
        defer { sending = false }
        refusal = nil
        let key = "message:\(text)"
        do {
            try await send(.message(text: text, confirmDrivenElsewhere: drivenAsk), key: key)
        } catch {
            if case .rejected(409, .some("driven_elsewhere_confirm")) = error.failure {
                // Another Claude Code drives it: the next Send confirms (the text stays).
                drivenAsk = true
                refusal = String(localized: "kernel.nodeSessions.steer.composer.drivenAsk.elsewhere")
            } else if Self.lost(error) {
                // The answer did not arrive: it may have been delivered. Nothing is resent by
                // itself; Send again reuses the same command id, so it is applied once.
                refusal = String(localized: "native.sessions.sendUncertain")
                onFailure(error.failure)
            } else {
                refusal = error.message.map { String(format: String(localized: "kernel.nodeSessions.steer.composer.sendFailed"), $0) } ?? ""
                onFailure(error.failure)
            }
            return
        }
        drivenAsk = false
        if draft.trimmingCharacters(in: .whitespacesAndNewlines) == text { draft = "" }
        if let row = try? await workspace.session(id: id) { session = row }
        try? await pull()
    }

    /// The composer's hint for the session's state (web placeholder rules).
    var composerPlaceholder: String {
        if let pending = transcript.oldestPending {
            switch pending.kind {
            case .permission: return String(localized: "kernel.nodeSessions.steer.composer.placeholder.waitingPermission")
            case .plan: return String(localized: "kernel.nodeSessions.steer.composer.placeholder.waitingPlan")
            case .question: return String(localized: "kernel.nodeSessions.steer.composer.placeholder.waiting")
            }
        }
        guard let s = session else { return String(localized: "kernel.nodeSessions.steer.composer.placeholder.running") }
        if s.ended { return String(localized: "kernel.nodeSessions.steer.composer.placeholder.ended") }
        if s.status == "queued" { return String(localized: "kernel.nodeSessions.steer.composer.placeholder.queued") }
        return String(localized: "kernel.nodeSessions.steer.composer.placeholder.running")
    }

    func open() async {
        loading = true
        failed = false
        do {
            let row = try await workspace.session(id: id)
            if session == nil { transcript = Transcript(folderPath: row.worktreePath) }
            session = row
            try await pull()
            // What was there on open is not "new".
            newSinceScroll = 0
            loading = false
        } catch {
            loading = false
            failed = true
            if error.failure == .signedOut { onFailure(error.failure) }
        }
    }

    /// Every event after the last one held, page by page, one pull at a time.
    private func pull() async throws(WorkspaceError) {
        if pulling {
            pullAgain = true
            return
        }
        pulling = true
        defer { pulling = false }
        repeat {
            pullAgain = false
            var pages = 0
            while pages < Self.maxPages {
                pages += 1
                let events = try await workspace.sessionEvents(id: id, after: transcript.lastSeq, limit: Self.pageSize)
                if events.isEmpty { break }
                let before = transcript.items.count
                transcript.apply(events)
                newSinceScroll += max(0, transcript.items.count - before)
                if events.count < Self.pageSize { break }
            }
        } while pullAgain
    }

    /// The list is at its end again: no "N new" count.
    func sawLatest() { newSinceScroll = 0 }

    func listen() {
        guard eventsTask == nil else { return }
        let stream = workspace.events()
        eventsTask = Task { [weak self] in
            for await event in stream {
                guard !Task.isCancelled, let self else { return }
                switch event {
                case .resync: await self.reload(row: true)
                case .sessionChanged(let sessionId, let row) where sessionId == self.id: await self.reload(row: row)
                default: break
                }
            }
        }
    }

    func stopListening() {
        eventsTask?.cancel()
        eventsTask = nil
    }

    private func reload(row: Bool) async {
        do {
            if row { session = try await workspace.session(id: id) }
            try await pull()
        } catch {
            // The next frame or a reopen pulls again.
        }
    }

    /// Stop, after the screen's confirm; a second tap while it is on its way sends nothing.
    func stop() async {
        guard !stopping, canStop else { return }
        stopping = true
        defer { stopping = false }
        await command(.stop)
    }

    func markDone() async {
        guard !markingDone else { return }
        markingDone = true
        defer { markingDone = false }
        await command(.markDone)
    }

    func decidePermission(_ requestId: String, allow: Bool, forSession: Bool) async {
        if allow, !(await ownerConfirmed()) { return }
        await answer(requestId, outcome: !allow ? "deny" : forSession ? "allow_session" : "allow",
                     .permission(requestId: requestId, allow: allow, forSession: forSession))
    }

    /// A plan is decided like a permission: allow approves it (web session-actions).
    func decidePlan(_ requestId: String, approve: Bool) async {
        if approve, !(await ownerConfirmed()) { return }
        await answer(requestId, outcome: approve ? "allow" : "deny", .permission(requestId: requestId, allow: approve, forSession: false))
    }

    /// Every question's answer (a multi-select's picks joined by ", "), keyed by its question.
    func answerQuestions(_ requestId: String, answers: [String: String]) async {
        await answer(requestId, outcome: "answered", .answer(requestId: requestId, answers: answers))
    }

    private func answer(_ requestId: String, outcome: String, _ command: SessionCommand) async {
        guard !answering.contains(requestId) else { return }
        answering.insert(requestId)
        defer { answering.remove(requestId) }
        if await self.command(command) { transcript.answered(requestId, outcome: outcome) }
    }

    private func ownerConfirmed() async -> Bool {
        guard await confirmOwner(String(localized: "native.sessions.authReason")) else {
            refusal = String(localized: "native.sessions.authRequired")
            return false
        }
        return true
    }

    /// Each command's id until it is known to be applied or refused: a lost answer or a
    /// server error keeps it, so sending the same command again reuses it (SES-2).
    private var commandIds: [String: String] = [:]

    private func send(_ command: SessionCommand, key: String) async throws(WorkspaceError) {
        let clientId = commandIds[key] ?? UUID().uuidString.lowercased()
        commandIds[key] = clientId
        do {
            try await workspace.send(command, session: id, clientCommandId: clientId)
        } catch {
            // The server already applied this id: that is the answer that was lost.
            if case .rejected(409, .some("duplicate")) = error.failure {
                commandIds[key] = nil
                return
            }
            if !Self.lost(error) { commandIds[key] = nil }
            throw error
        }
        commandIds[key] = nil
    }

    /// No answer, or a server error: the command may have been applied.
    private static func lost(_ error: WorkspaceError) -> Bool {
        error.failure == .offline || error.failure == .server
    }

    private static func key(_ command: SessionCommand) -> String {
        switch command {
        case .message(let text, _): "message:\(text)"
        case .stop: "stop"
        case .markDone: "markDone"
        case .permission(let requestId, _, _), .answer(let requestId, _): "request:\(requestId)"
        }
    }

    @discardableResult
    private func command(_ command: SessionCommand) async -> Bool {
        refusal = nil
        do {
            try await send(command, key: Self.key(command))
        } catch {
            refusal = error.message ?? ""
            onFailure(error.failure)
            return false
        }
        if let row = try? await workspace.session(id: id) { session = row }
        return true
    }
}

/// The answers a question card sends: every question answered (picks, or typed Other).
enum QuestionAnswers {
    /// nil until every question has an answer.
    static func build(_ questions: [QuestionPrompt], picked: [Int: Set<String>], other: [Int: String]) -> [String: String]? {
        var out: [String: String] = [:]
        for (i, q) in questions.enumerated() {
            var parts = q.options.filter { picked[i]?.contains($0) == true }
            let typed = other[i]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !typed.isEmpty { parts.append(typed) }
            guard !parts.isEmpty else { return nil }
            out[q.question] = parts.joined(separator: ", ")
        }
        return out.isEmpty ? nil : out
    }
}
