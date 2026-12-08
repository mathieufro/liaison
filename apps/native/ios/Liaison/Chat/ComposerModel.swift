// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
import UniformTypeIdentifiers

/// Puts bytes at a URL with a PUT, reporting progress (0...1). URLSession in the app; a fake
/// in tests.
protocol ByteTransport: Sendable {
    /// Answers the HTTP status.
    func put(_ data: Data, to url: URL, headers: [String: String], progress: @escaping @Sendable (Double) -> Void) async throws -> Int
}

/// URLSession's upload task with a per-task delegate for progress.
struct URLSessionTransport: ByteTransport {
    func put(_ data: Data, to url: URL, headers: [String: String], progress: @escaping @Sendable (Double) -> Void) async throws -> Int {
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        let (_, response) = try await URLSession.shared.upload(for: request, from: data, delegate: ProgressDelegate(progress))
        return (response as? HTTPURLResponse)?.statusCode ?? 0
    }

    /// Reports progress, and keeps the bearer token off a redirect to another origin.
    private final class ProgressDelegate: NSObject, URLSessionTaskDelegate, Sendable {
        let report: @Sendable (Double) -> Void
        init(_ report: @escaping @Sendable (Double) -> Void) { self.report = report }

        func urlSession(
            _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
        ) {
            completionHandler(BearerPolicy.redirected(request, from: task.originalRequest?.url))
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                        totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
            guard totalBytesExpectedToSend > 0 else { return }
            report(Double(totalBytesSent) / Double(totalBytesExpectedToSend))
        }
    }
}

/// A file picked for the next message.
struct PendingAttachment: Identifiable, Equatable {
    enum State: Equatable {
        case uploading(Double)
        case done(ChatAttachment)
        case failed(String)
    }

    let id: UUID
    let filename: String
    let mimeType: String
    let data: Data
    var state: State
    /// Refused before reading (over `ComposerModel.maxFileBytes`): retry cannot help.
    var tooLarge = false

    var isImage: Bool { mimeType.hasPrefix("image/") }
}

/// The composer under a conversation or a replies screen: the text, the "@" picker, the
/// attachments and their uploads (files upload-url, PUT, confirm, then the message names
/// the staging session).
@Observable
@MainActor
final class ComposerModel {
    var text = "" {
        didSet { textChanged(from: oldValue) }
    }
    private(set) var attachments: [PendingAttachment] = []
    /// What the "@" picker offers for the query being typed (empty: hidden).
    private(set) var mentionCandidates: [MentionCandidate] = []
    private(set) var mentionQuery: String?
    /// "Send" was pressed while files were still uploading.
    private(set) var sendQueued = false

    private let chat: ChatClient
    private let transport: ByteTransport
    private var sessionId: String?
    private var mentionSearch: Task<Void, Never>?
    private var lastTypingSent: Date = .distantPast
    /// Called (throttled) while the user types.
    var onTyping: (() -> Void)?
    /// Called when queued sending can go (every upload finished).
    var onUploadsSettled: (() -> Void)?
    var typingInterval: TimeInterval = 3
    var mentionDebounce: Duration = .milliseconds(200)

    init(chat: ChatClient, transport: ByteTransport? = nil) {
        self.chat = chat
        self.transport = transport ?? chat.transport
    }

    /// Files still uploading, or a removed file still being deleted from the session: the
    /// message waits for both (it must never name a session holding a file the strip no
    /// longer shows).
    var isUploading: Bool { discarding > 0 || attachments.contains { if case .uploading = $0.state { true } else { false } } }
    /// Removed files whose delete from the upload session has not answered yet.
    private(set) var discarding = 0
    var hasFailedUpload: Bool { attachments.contains { if case .failed = $0.state { true } else { false } } }
    var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var canSend: Bool { (!trimmed.isEmpty || attachments.contains { if case .done = $0.state { true } else { false } }) && !hasFailedUpload }

    // ---- typing and mentions ---------------------------------------------------------

    private func textChanged(from old: String) {
        if text.count > old.count, Date().timeIntervalSince(lastTypingSent) >= typingInterval {
            lastTypingSent = Date()
            onTyping?()
        }
        let query = ChatText.mentionQuery(in: text)
        guard query != mentionQuery else { return }
        mentionQuery = query
        mentionSearch?.cancel()
        guard let query else {
            mentionCandidates = []
            return
        }
        let debounce = mentionDebounce
        mentionSearch = Task { [weak self, chat] in
            try? await Task.sleep(for: debounce)
            guard !Task.isCancelled else { return }
            let found: [MentionCandidate]
            if query.isEmpty {
                found = (try? await chat.members(nil)) ?? []
            } else {
                found = ((try? await chat.searchMentions(query)) ?? []).filter { $0.kind == .user || $0.kind == .agent }
            }
            guard !Task.isCancelled, let self, self.mentionQuery == query else { return }
            self.mentionCandidates = Array(found.prefix(8))
        }
    }

    func pickMention(_ candidate: MentionCandidate) {
        mentionSearch?.cancel()
        mentionQuery = nil
        mentionCandidates = []
        text = ChatText.insertMention(candidate, into: text)
        mentionQuery = nil
        mentionCandidates = []
    }

    func insertEmoji(_ emoji: String) { text += emoji }

    // ---- attachments ------------------------------------------------------------------

    /// The largest file the composer reads into memory. The server's own limit (per
    /// organization, checked at upload-url) is usually lower and says so with a 413.
    static let defaultMaxFileBytes: Int64 = 100 * 1024 * 1024
    var maxFileBytes = ComposerModel.defaultMaxFileBytes

    /// A file over `maxFileBytes`, checked before its bytes are read: it shows as failed
    /// ("too large") and is never read or uploaded.
    func attachTooLarge(filename: String, mimeType: String?) {
        let type = mimeType ?? Self.mimeType(for: filename)
        attachments.append(PendingAttachment(
            id: UUID(), filename: filename, mimeType: type, data: Data(), state: .failed(String(localized: "native.chat.fileTooLarge")),
            tooLarge: true))
    }

    /// A file on disk: refused unread when over `maxFileBytes`, else read and uploaded.
    func attach(fileAt url: URL, filename: String, mimeType: String? = nil) {
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize).map { Int64($0) } ?? 0
        guard size <= maxFileBytes else {
            attachTooLarge(filename: filename, mimeType: mimeType)
            return
        }
        guard let data = try? Data(contentsOf: url) else { return }
        attach(data: data, filename: filename, mimeType: mimeType)
    }

    func attach(data: Data, filename: String, mimeType: String?) {
        let type = mimeType ?? Self.mimeType(for: filename)
        guard Int64(data.count) <= maxFileBytes else {
            attachTooLarge(filename: filename, mimeType: type)
            return
        }
        let pending = PendingAttachment(id: UUID(), filename: filename, mimeType: type, data: data, state: .uploading(0))
        attachments.append(pending)
        Task { await upload(pending.id) }
    }

    static func mimeType(for filename: String) -> String {
        UTType(filenameExtension: (filename as NSString).pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    }

    func retry(_ id: UUID) {
        guard let index = attachments.firstIndex(where: { $0.id == id }), !attachments[index].tooLarge else { return }
        attachments[index].state = .uploading(0)
        Task { await upload(id) }
    }

    /// Drops a file from the strip. One already confirmed is deleted from the upload
    /// session too (one still uploading is deleted once its confirm answers), so the next
    /// message never carries it.
    func remove(_ id: UUID) {
        let removed = attachments.first { $0.id == id }
        attachments.removeAll { $0.id == id }
        if case .done(let file)? = removed?.state, let sessionId { discard(file.id, from: sessionId) }
        settle()
    }

    /// Deletes a file from upload session `session`. When that fails, and the session is
    /// still the next message's, the session is dropped and the kept files upload again
    /// onto a new one.
    private func discard(_ fileId: String, from session: String) {
        discarding += 1
        Task {
            do {
                try await chat.deleteFile(id: fileId)
            } catch CoreFailure.rejected(404, _) {
                // Already gone: nothing rides along.
            } catch {
                restageIfCurrent(session)
            }
            discarding -= 1
            settle()
        }
    }

    private func restageIfCurrent(_ session: String) {
        guard sessionId == session else { return }
        sessionId = nil
        sessionTask = nil
        for item in attachments where !item.tooLarge {
            setState(item.id, .uploading(0))
            Task { await upload(item.id) }
        }
    }

    /// One upload session for every file of the next message, created once even when
    /// several files start together.
    private var sessionTask: Task<String, Error>?

    private func ensureSession() async throws -> String {
        if let sessionId { return sessionId }
        let task = sessionTask ?? Task { [chat] in try await chat.createUploadSession() }
        sessionTask = task
        do {
            let made = try await task.value
            if sessionTask == task { sessionId = made }
            return made
        } catch {
            if sessionTask == task { sessionTask = nil }
            throw error
        }
    }

    private func setState(_ id: UUID, _ state: PendingAttachment.State) {
        guard let index = attachments.firstIndex(where: { $0.id == id }) else { return }
        attachments[index].state = state
    }

    private func upload(_ id: UUID) async {
        guard let item = attachments.first(where: { $0.id == id }) else { return }
        do {
            let session = try await ensureSession()
            let ticket = try await chat.requestUpload(
                sessionId: session, filename: item.filename, mimeType: item.mimeType, sizeBytes: Int64(item.data.count))
            let report: @Sendable (Double) -> Void = { [weak self] fraction in
                Task { @MainActor in
                    guard let self, case .uploading = self.attachments.first(where: { $0.id == id })?.state else { return }
                    self.setState(id, .uploading(min(fraction, 0.99)))
                }
            }
            var stored = false
            if ticket.direct {
                let status = try? await transport.put(item.data, to: ticket.uploadUrl, headers: ["Content-Type": item.mimeType], progress: report)
                stored = status.map { (200..<300).contains($0) } ?? false
            }
            if !stored {
                guard let relay = chat.relayURL(fileToken: ticket.fileToken) else { throw CoreFailure.invalidAnswer }
                var headers = try await chat.relayHeaders(refreshing: false)
                headers["Content-Type"] = item.mimeType
                var status = try await transport.put(item.data, to: relay, headers: headers, progress: report)
                if status == 401 {
                    // The held token was refused: refresh once and send again.
                    headers = try await chat.relayHeaders(refreshing: true)
                    headers["Content-Type"] = item.mimeType
                    status = try await transport.put(item.data, to: relay, headers: headers, progress: report)
                }
                guard (200..<300).contains(status) else { throw CoreFailure.rejected(status: status, code: nil) }
            }
            let ordinal = attachments.firstIndex(where: { $0.id == id }) ?? 0
            let confirmed = try await chat.confirmUpload(fileToken: ticket.fileToken, ordinal: ordinal)
            guard attachments.contains(where: { $0.id == id }), sessionId == session else {
                // Removed (or re-staged on a new session) while it uploaded: it must not ride along.
                discard(confirmed.id, from: session)
                settle()
                return
            }
            setState(id, .done(confirmed))
        } catch {
            setState(id, .failed(Self.reason(error)))
        }
        settle()
    }

    static func reason(_ error: Error) -> String {
        switch error as? CoreFailure {
        case .offline?: String(localized: "kernel.cannotReachTheServer")
        case .rejected(413, _)?: String(localized: "native.chat.fileTooLarge")
        default: String(localized: "native.chat.uploadError")
        }
    }

    private func settle() {
        guard sendQueued, !isUploading else { return }
        sendQueued = false
        onUploadsSettled?()
    }

    /// Send pressed while uploads run: it goes when they finish; pressed again, it does not.
    func toggleQueuedSend() { sendQueued.toggle() }

    /// What the message carries: the text and the staging session of the uploaded files.
    /// Clears the composer; `restore` puts it back when the send fails.
    ///
    /// `correlationId` is the one a failed send of exactly this draft used (restored with
    /// it): sending it again unchanged reuses it, so a send whose first answer was lost is
    /// applied once by the server. A changed draft is a new message and gets a new one.
    func take() -> (text: String, sessionId: String?, attachments: [ChatAttachment], correlationId: String?, snapshot: Snapshot) {
        let done = attachments.compactMap { if case .done(let a) = $0.state { a } else { nil } }
        let reused = restoredCorrelation.flatMap { kept in
            kept.text == text && kept.fileIds == done.map(\.id) ? kept.id : nil
        }
        let snapshot = Snapshot(text: text, attachments: attachments, sessionId: sessionId)
        let session = done.isEmpty ? nil : sessionId
        text = ""
        attachments = []
        sessionId = nil
        sessionTask = nil
        sendQueued = false
        restoredCorrelation = nil
        return (snapshot.text.trimmingCharacters(in: .whitespacesAndNewlines), session, done, reused, snapshot)
    }

    struct Snapshot {
        let text: String
        let attachments: [PendingAttachment]
        let sessionId: String?
    }

    /// The correlation id of a restored draft, with what it held then.
    private var restoredCorrelation: (id: String, text: String, fileIds: [String])?

    func restore(_ snapshot: Snapshot, correlationId: String? = nil) {
        text = snapshot.text
        attachments = snapshot.attachments
        sessionId = snapshot.sessionId
        let files = snapshot.attachments.compactMap { if case .done(let a) = $0.state { a.id } else { nil } }
        restoredCorrelation = correlationId.map { ($0, snapshot.text, files) }
    }
}
