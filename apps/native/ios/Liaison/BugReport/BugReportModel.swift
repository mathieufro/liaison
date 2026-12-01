// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// Everything about the device a report carries, shown to the user line by line before Send.
struct DeviceDetails: Equatable, Sendable {
    let appVersion: String
    let coreVersion: String
    let osVersion: String
    let deviceModel: String
    let serverHost: String

    /// The one context line the server stores as the report's user agent.
    var userAgent: String { "Liaison iOS \(appVersion) (core \(coreVersion); iOS \(osVersion); \(deviceModel))" }

    var context: ReportContext { ReportContext(appVersion: appVersion, serverHost: serverHost, userAgent: userAgent) }
}

/// What the sheet says after Send, or why it could not.
enum ReportOutcome: Equatable {
    case sent
    case sentAndQueued
    case sentToTeam(reference: String)
    case sentSomeSkipped
    /// The typed text stays: the user sends again.
    case failed
    /// Offline: nothing is queued to send later.
    case offline
    /// The server holds a newer preview than the one shown: a fresh one loads.
    case changed
    case forwardUnavailable

    var isSent: Bool {
        switch self {
        case .sent, .sentAndQueued, .sentToTeam, .sentSomeSkipped: true
        default: false
        }
    }

    var message: String {
        switch self {
        case .sent: String(localized: "kernel.bugReport.sent")
        case .sentAndQueued: String(localized: "kernel.bugReport.forwardQueued")
        case .sentToTeam(let reference): String(format: String(localized: "kernel.bugReport.teamOnlySent"), reference)
        case .sentSomeSkipped: String(localized: "kernel.bugReport.attachmentsSkipped")
        case .failed: String(localized: "kernel.bugReport.failed")
        case .offline: String(localized: "native.bugReport.offline")
        case .changed: String(localized: "kernel.bugReport.forwardChanged")
        case .forwardUnavailable: String(localized: "kernel.bugReport.forwardUnavailable")
        }
    }
}

/// Why an attachment was refused before it was added.
enum AttachRefusal: Equatable {
    case tooMany, fileTooLarge, totalTooLarge

    var message: String {
        switch self {
        case .tooMany: String(localized: "kernel.bugReport.tooManyFiles")
        case .fileTooLarge: String(localized: "kernel.bugReport.fileTooLarge")
        case .totalTooLarge: String(localized: "kernel.bugReport.totalTooLarge")
        }
    }
}

/// The bug report sheet (web BugReportDialog): the report, its attachments within the
/// limits, the recent app logs and the device details the user reads before sending, and,
/// when the server forwards reports, the exact preview the Liaison team gets (the submit
/// carries its digest). Nothing is queued offline: a send that fails says so and keeps
/// the text. One send per tap: Send is off while one is on its way.
@Observable
@MainActor
final class BugReportModel {
    private let workspace: WorkspaceClient
    let device: DeviceDetails
    /// The logs as they will be sent: this server's lines, fixed when the sheet opened so
    /// the preview and the sheet show exactly what goes.
    let clientLogs: [String]
    var previewDebounce: Duration = .milliseconds(600)
    static let maxFiles = 5
    static let maxFileBytes = 10 * 1024 * 1024
    static let maxTotalBytes = 18 * 1024 * 1024

    private(set) var description = ""
    private(set) var attachments: [ReportAttachment] = []
    private(set) var forwardingAvailable = false
    private(set) var teamOnly = false
    private(set) var forward = false
    private(set) var includeEmail = false
    private(set) var forwardIndexes: Set<Int> = []
    private(set) var preview: BugReportPreview?
    private(set) var previewLoading = false
    private(set) var previewFailed = false
    private(set) var sending = false
    var outcome: ReportOutcome?
    var refusal: AttachRefusal?
    private(set) var drafts: [AgentBugDraft] = []
    /// Prepared reports whose Send is on its way (their Send is off: a double tap sends once).
    private(set) var sendingDrafts: Set<String> = []
    private var previewTask: Task<Void, Never>?
    private var previewGeneration = 0

    init(workspace: WorkspaceClient, device: DeviceDetails) {
        self.workspace = workspace
        self.device = device
        clientLogs = workspace.recentLogLines
    }

    /// The preview is part of what is sent (forward ticked, or a team-only server).
    var previewed: Bool { forward || teamOnly }

    /// Send is off while there is nothing to send, a send runs, or the preview it carries is not ready.
    var canSend: Bool {
        !description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !sending
            && (!previewed || (preview != nil && !previewLoading && !previewFailed))
    }

    var totalBytes: Int { attachments.reduce(0) { $0 + $1.bytes.count } }

    /// Anything typed or attached (a stray swipe asks before it drops them).
    var hasWork: Bool { !description.isEmpty || !attachments.isEmpty }

    func open() async {
        do {
            let f = try await workspace.bugReportForwarding()
            forwardingAvailable = f.available
            teamOnly = f.teamOnly
            if f.teamOnly {
                includeEmail = true
                schedulePreview(after: .zero)
                await loadDrafts()
            }
        } catch {
            // No forwarding answer: the report stays on this server.
        }
    }

    func describe(_ text: String) {
        description = text
        if outcome == .failed || outcome == .offline { outcome = nil }
        if previewed { schedulePreview(after: previewDebounce) }
    }

    func attach(_ file: ReportAttachment) {
        let refused: AttachRefusal? =
            attachments.count >= Self.maxFiles ? .tooMany
            : file.bytes.count > Self.maxFileBytes ? .fileTooLarge
            : totalBytes + file.bytes.count > Self.maxTotalBytes ? .totalTooLarge : nil
        refusal = refused
        guard refused == nil else { return }
        attachments.append(file)
        if previewed { schedulePreview(after: .zero) }
    }

    func remove(at index: Int) {
        guard attachments.indices.contains(index) else { return }
        attachments.remove(at: index)
        forwardIndexes = Set(forwardIndexes.compactMap { $0 == index ? nil : $0 > index ? $0 - 1 : $0 })
        refusal = nil
        if previewed { schedulePreview(after: .zero) }
    }

    func setForward(_ on: Bool) {
        guard !teamOnly else { return }
        forward = on
        if on { schedulePreview(after: .zero) } else {
            previewTask?.cancel()
            preview = nil
            previewLoading = false
            previewFailed = false
        }
    }

    func setIncludeEmail(_ on: Bool) {
        guard !teamOnly else { return }
        includeEmail = on
        schedulePreview(after: .zero)
    }

    func setForwardFile(_ index: Int, _ on: Bool) {
        if on { forwardIndexes.insert(index) } else { forwardIndexes.remove(index) }
        schedulePreview(after: .zero)
    }

    private var input: BugReportInput {
        BugReportInput(
            description: description, attachments: attachments, clientLogs: clientLogs, context: device.context,
            includeEmail: includeEmail, forwardIndexes: forwardIndexes.sorted())
    }

    private func schedulePreview(after delay: Duration) {
        guard previewed else { return }
        previewTask?.cancel()
        previewGeneration += 1
        let gen = previewGeneration
        previewLoading = true
        previewFailed = false
        previewTask = Task { [weak self] in
            if delay > .zero {
                try? await Task.sleep(for: delay)
                guard !Task.isCancelled else { return }
            }
            guard let self else { return }
            if description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                preview = nil
                previewLoading = false
                return
            }
            let asked = input
            do {
                let fresh = try await workspace.previewBugReport(asked, snapshotId: preview?.snapshotId)
                guard gen == previewGeneration else { return }
                preview = fresh
                previewLoading = false
            } catch {
                guard gen == previewGeneration else { return }
                // The old preview no longer matches the report: Send stays off until one does.
                preview = nil
                previewLoading = false
                previewFailed = true
            }
        }
    }

    /// Untick and tick again, or the Retry under a failed preview.
    func retryPreview() { schedulePreview(after: .zero) }

    func send() async {
        guard canSend else { return }
        sending = true
        outcome = nil
        defer { sending = false }
        let carried = previewed ? preview : nil
        do {
            let answer = try await workspace.fileBugReport(input, preview: carried, teamOnly: teamOnly)
            if answer.teamOnly {
                outcome = .sentToTeam(reference: answer.reference ?? "")
            } else if answer.forwarded == "queued" {
                outcome = .sentAndQueued
            } else if answer.skippedCount > 0 {
                outcome = .sentSomeSkipped
            } else {
                outcome = .sent
            }
        } catch {
            switch (error.failure, error.status) {
            case (.offline, _): outcome = .offline
            case (.rejected(_, .some("FORWARD_PAYLOAD_CHANGED")), _):
                outcome = .changed
                schedulePreview(after: .zero)
            case (.rejected(_, .some("FORWARDING_UNAVAILABLE")), _):
                outcome = .forwardUnavailable
                forward = false
                preview = nil
            default: outcome = .failed
            }
        }
    }

    private func loadDrafts() async {
        drafts = (try? await workspace.bugReportDrafts()) ?? drafts
    }

    /// Sends one of the agent's prepared reports with the digest its card showed; once,
    /// however often it is tapped.
    func sendDraft(_ draft: AgentBugDraft) async {
        guard !sendingDrafts.contains(draft.draftId) else { return }
        sendingDrafts.insert(draft.draftId)
        defer { sendingDrafts.remove(draft.draftId) }
        do {
            try await workspace.sendBugReportDraft(id: draft.draftId, digest: draft.digest)
            drafts.removeAll { $0.draftId == draft.draftId }
            await loadDrafts()
        } catch {
            outcome = error.failure == .offline ? .offline : .failed
        }
    }
}
