// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// "New session" (D17, web NewSessionDialog): a prompt, one of the user's computers, a
/// model it offers and optionally one of its shared folders; started through the same
/// route the web uses. A refusal is said in words and keeps what was typed.
@Observable
@MainActor
final class NewSessionModel {
    private let workspace: WorkspaceClient
    private let onFailure: (CoreFailure) -> Void

    private(set) var nodes: [ComputerNode]?
    private(set) var loadFailed = false
    var prompt = ""
    var nodeId: String?
    var model: String?
    /// nil: no folder.
    var folder: String?
    private(set) var starting = false
    private(set) var refusal: String?

    /// A start whose answer was lost: it may have started, so Start stays off (SES-3).
    private(set) var uncertain = false
    /// The device owner's Face ID / passcode, asked right before Start (SES-4).
    private let confirmOwner: (String) async -> Bool
    /// The Sessions list re-reads after a lost answer (where a started session shows).
    var onMaybeStarted: () -> Void = {}

    init(workspace: WorkspaceClient, onFailure: @escaping (CoreFailure) -> Void = { _ in },
         confirmOwner: @escaping (String) async -> Bool) {
        self.workspace = workspace
        self.onFailure = onFailure
        self.confirmOwner = confirmOwner
    }

    /// The computers a session can start on: enabled, offering at least one model.
    var usable: [ComputerNode] { (nodes ?? []).filter { $0.enabled && !$0.models.isEmpty } }
    var node: ComputerNode? { usable.first { $0.id == nodeId } }

    func load() async {
        do {
            nodes = try await workspace.myNodes()
            loadFailed = false
            if node == nil { pick(usable.first(where: \.online) ?? usable.first) }
        } catch {
            loadFailed = true
            onFailure(error.failure)
        }
    }

    func pick(_ node: ComputerNode?) {
        nodeId = node?.id
        if let node, !(node.models.contains { $0.id == model }) { model = node.models.first?.id }
        if let node, let folder, !node.folders.contains(folder) { self.folder = nil }
    }

    var canStart: Bool {
        !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && node != nil && model != nil && !starting && !uncertain
    }

    /// Starts the session once (Start is off while it is on its way); answers it (the screen
    /// opens it), or nil after a refusal, a declined owner check or a lost answer.
    func start() async -> NodeSession? {
        guard canStart, let model, let node else { return nil }
        starting = true
        defer { starting = false }
        refusal = nil
        guard await confirmOwner(String(localized: "native.sessions.authReason")) else {
            refusal = String(localized: "native.sessions.authRequired")
            return nil
        }
        do {
            return try await workspace.startSession(
                prompt: prompt.trimmingCharacters(in: .whitespacesAndNewlines), model: model, folderName: folder, nodeId: node.id)
        } catch {
            if error.failure == .offline {
                // The start may have reached the computer: never offered twice.
                uncertain = true
                refusal = String(localized: "native.sessions.startUncertain")
                onMaybeStarted()
            } else {
                refusal = Self.refusalText(error)
            }
            if error.failure == .signedOut || error.failure == .offline { onFailure(error.failure) }
            return nil
        }
    }

    static func refusalText(_ error: WorkspaceError) -> String {
        if case .rejected(_, .some(let code)) = error.failure {
            // The picked computer is gone or no longer the user's (404).
            if code == "node_not_found" { return String(localized: "native.sessions.nodeNotFound") }
            let key = "kernel.nodeSessions.refusal.\(code)"
            let text = NSLocalizedString(key, comment: "")
            if text != key, !text.contains("%") { return text }
        }
        if error.failure == .offline { return String(localized: "kernel.nodeSessions.confirm.unreachable") }
        return error.message ?? String(localized: "kernel.nodeSessions.confirm.unreachable")
    }
}
