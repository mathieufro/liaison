// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// The list's groups, in order (the API's `?group`).
enum SessionGroup: String, CaseIterable, Sendable {
    case needsYou = "needs_you"
    case running
    case done
    case failed
    case older
}

/// Why a Needs you row waits, said from the row's own reason (web waitingLine).
enum WaitingReason: Equatable {
    case question
    case permission(tool: String)
    case plan
    /// The session's own words, shown as plain text.
    case text(String)

    static func of(_ reason: String?) -> WaitingReason {
        guard let reason, !reason.trimmingCharacters(in: .whitespaces).isEmpty else { return .question }
        let parts = reason.split(separator: ":", maxSplits: 1).map { String($0).trimmingCharacters(in: .whitespaces) }
        switch parts.first {
        case "permission": return .permission(tool: parts.count > 1 ? parts[1] : "")
        case "plan": return .plan
        case "question": return .question
        default: return .text(reason)
        }
    }

    var line: String {
        switch self {
        case .question: String(localized: "kernel.nodeSessions.card.waitingQuestion")
        case .permission(let tool): String(format: String(localized: "kernel.nodeSessions.card.waitingPermission"), tool)
        case .plan: String(localized: "kernel.nodeSessions.card.waitingPlan")
        case .text(let text): String(format: String(localized: "native.sessions.saysText"), text)
        }
    }
}

struct SessionGroupState: Equatable {
    var rows: [NodeSession]?
    var loading = false
    var failed = false
    var cursor: String?

    var loaded: Bool { rows != nil }
}

/// The Sessions list (web SessionList, owner only: the API answers the caller's own
/// sessions, an org admin included). Groups load on their own; Older on first open. A
/// `node_session*` frame refetches the loaded groups, so a row answered on another device
/// leaves Needs you without a pull to refresh.
@Observable
@MainActor
final class SessionsModel {
    private let workspace: WorkspaceClient
    private let onFailure: (CoreFailure) -> Void
    var refreshDebounce: Duration = .milliseconds(400)
    private(set) var groups: [SessionGroup: SessionGroupState] = Dictionary(
        uniqueKeysWithValues: SessionGroup.allCases.map { ($0, SessionGroupState()) })
    var olderOpen = false
    /// The user's computers (the node line, New session); nil until they answered.
    private(set) var nodes: [ComputerNode]?
    private var eventsTask: Task<Void, Never>?
    private var refreshTask: Task<Void, Never>?

    init(workspace: WorkspaceClient, onFailure: @escaping (CoreFailure) -> Void = { _ in }) {
        self.workspace = workspace
        self.onFailure = onFailure
    }

    func state(_ group: SessionGroup) -> SessionGroupState { groups[group] ?? SessionGroupState() }

    /// Every group but Older (opened by hand), in parallel.
    func refresh() async {
        await withTaskGroup(of: Void.self) { tasks in
            tasks.addTask { await self.loadNodes() }
            for g in SessionGroup.allCases where g != .older || state(g).loaded {
                tasks.addTask { await self.load(g, append: false) }
            }
        }
    }

    func loadNodes() async {
        if let fresh = try? await workspace.myNodes() { nodes = fresh }
    }

    /// "Studio Mac · Online, Laptop · Offline", or "No computer yet" (enabled computers only).
    var nodeLine: String? {
        guard let nodes else { return nil }
        let enabled = nodes.filter(\.enabled)
        if enabled.isEmpty { return String(localized: "kernel.nodeSessions.empty.noNodeTitle") }
        return enabled.map(Self.nodeState).joined(separator: ", ")
    }

    /// "Studio Mac · Online".
    static func nodeState(_ n: ComputerNode) -> String {
        String(format: String(localized: "native.sessions.nodeState"), n.name,
               String(localized: n.online ? "kernel.homeSidebar.online" : "kernel.homeSidebar.offline"))
    }

    func openOlder() async {
        olderOpen.toggle()
        if olderOpen, !state(.older).loaded { await load(.older, append: false) }
    }

    func loadMore(_ group: SessionGroup) async { await load(group, append: true) }

    func load(_ group: SessionGroup, append: Bool) async {
        let current = state(group)
        if append && current.cursor == nil { return }
        groups[group]?.loading = true
        groups[group]?.failed = false
        do {
            let page = try await workspace.sessions(group: group.rawValue, cursor: append ? current.cursor : nil)
            var rows = append ? (state(group).rows ?? []) : []
            let known = Set(rows.map(\.id))
            rows += page.sessions.filter { !known.contains($0.id) }
            groups[group] = SessionGroupState(rows: rows, loading: false, failed: false, cursor: page.nextCursor)
        } catch {
            groups[group]?.loading = false
            groups[group]?.failed = true
            if error.failure == .signedOut { onFailure(error.failure) }
        }
    }

    /// Running reads Paused when every row's computer is away.
    var runningTitle: String {
        let rows = state(.running).rows ?? []
        if !rows.isEmpty, rows.allSatisfy({ $0.status == "paused" }) { return String(localized: "kernel.nodeSessions.list.paused") }
        return String(localized: "kernel.nodeSessions.list.running")
    }

    /// Nothing at all, in any group that loaded (Older aside).
    var isEmpty: Bool {
        let main = SessionGroup.allCases.filter { $0 != .older }
        return main.allSatisfy { state($0).loaded && (state($0).rows ?? []).isEmpty }
    }

    var allFailed: Bool {
        SessionGroup.allCases.filter { $0 != .older }.allSatisfy { state($0).failed && !state($0).loaded }
    }

    var isLoading: Bool {
        SessionGroup.allCases.filter { $0 != .older }.contains { !state($0).loaded && !state($0).failed }
    }

    // ---- realtime ----------------------------------------------------------------------

    func listen() {
        guard eventsTask == nil else { return }
        let stream = workspace.events()
        eventsTask = Task { [weak self] in
            for await event in stream {
                guard !Task.isCancelled else { return }
                switch event {
                case .sessionChanged, .resync: self?.scheduleRefresh()
                case .attentionChanged: break
                }
            }
        }
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
        refreshTask?.cancel()
    }

    private func scheduleRefresh() {
        guard groups.values.contains(where: \.loaded) else { return }
        refreshTask?.cancel()
        let delay = refreshDebounce
        refreshTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.refresh()
        }
    }
}

extension NodeSession {
    /// The list row's line under the title: folder · model · elapsed (the end time once ended).
    func subtitle(now: Date) -> String {
        var parts: [String] = []
        if let folder { parts.append(folder) }
        if !model.isEmpty { parts.append(model) }
        if let endedAt {
            parts.append(endedAt.formatted(.relative(presentation: .named)))
        } else if let start = startedAt ?? createdAt {
            parts.append(SessionFormat.elapsed(from: start, to: now))
        }
        return parts.joined(separator: " · ")
    }

    var statusLabel: String {
        let key = "kernel.nodeSessions.status.\(status)"
        let text = NSLocalizedString(key, comment: "")
        return text == key ? status : text
    }
}

enum SessionFormat {
    static func elapsed(from start: Date, to end: Date) -> String {
        let f = DateComponentsFormatter()
        f.allowedUnits = end.timeIntervalSince(start) >= 3600 ? [.hour, .minute] : [.minute, .second]
        f.unitsStyle = .abbreviated
        f.maximumUnitCount = 2
        return f.string(from: max(0, end.timeIntervalSince(start))) ?? ""
    }
}
