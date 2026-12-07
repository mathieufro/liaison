// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
import UIKit

/// The chips under the greeting: each a slice of the feed (nil = the overview).
enum HomeSlice: String, CaseIterable, Sendable {
    case needsYou, mentions, queues, agents
}

/// One app's queue: its rows, biggest urgency first.
struct HomeQueue: Equatable, Identifiable {
    var id: String { app }
    let app: String
    let rows: [AttentionRow]
}

/// One row of Needs you: a lone item (`group` nil), or a run's items behind one row.
struct DecisionRun: Equatable, Identifiable {
    var id: String { group?.key ?? rows.first?.id ?? "" }
    let group: RunGroup?
    let rows: [AttentionRow]
}

/// The feed in Home's sections (web home-sections.ts): Needs you holds the decisions
/// (approvals, access requests) and the urgent alerts; Mentions are the kernel's
/// conversation rows; Agents are routine and agent notices; everything else waits in its
/// app's queue. Urgency orders rows, never colours them.
struct HomeSections: Equatable {
    var decisions: [AttentionRow] = []
    var alerts: [AttentionRow] = []
    var mentions: [AttentionRow] = []
    var queues: [HomeQueue] = []
    var agents: [AttentionRow] = []
    /// The approvals and access requests Home's decision queue holds (decided in place above
    /// Needs you, so their feed rows are not listed twice).
    var held = 0

    /// web NOW_URGENCY: from here an item is urgent (it sits in Needs you).
    static let nowUrgency = 70.0
    private static let conversationKinds: Set<String> = ["thread_reply", "thread_followup", "mention"]
    private static let decisionKinds: Set<String> = ["approval_pending", "approval_request", "scope_request", "routine_mailbox_wait"]

    /// "N need you now": the decisions (incl. the queue's) and the alerts.
    var needsCount: Int { decisions.count + alerts.count + held }
    var isEmpty: Bool { needsCount == 0 && mentions.isEmpty && queues.isEmpty && agents.isEmpty }

    func has(_ slice: HomeSlice) -> Bool { slice == .needsYou ? needsCount > 0 : !rows(slice).isEmpty }

    func rows(_ slice: HomeSlice?) -> [AttentionRow] {
        switch slice {
        case nil: decisions + alerts + mentions + queues.flatMap(\.rows) + agents
        case .needsYou: decisions + alerts
        case .mentions: mentions
        case .queues: queues.flatMap(\.rows)
        case .agents: agents
        }
    }

    /// What Mark all as read may read in `slice`: never a decision.
    func readable(_ slice: HomeSlice?) -> [AttentionRow] { rows(slice).filter { !Self.isDecision($0) } }

    /// Needs you's decisions in runs (web collapseApprovalRunGroups): the items of one run sit
    /// together where its first item is; an item outside any run is a run of one.
    func decisionRuns() -> [DecisionRun] {
        var order: [String] = []
        var runs: [String: [AttentionRow]] = [:]
        for row in decisions {
            let key = row.runGroup?.key ?? "row:\(row.id)"
            if runs[key] == nil { order.append(key) }
            runs[key, default: []].append(row)
        }
        return order.map { key in
            let rows = runs[key] ?? []
            return DecisionRun(group: rows.count > 1 ? rows.first?.runGroup : nil, rows: rows)
        }
    }

    /// An approval or access request: the decision queue (AgentDesk) decides it in place.
    static func isHeldByQueue(_ row: AttentionRow) -> Bool {
        row.approvalId != nil || ["approval_pending", "approval_request", "scope_request"].contains(row.kind)
            || (row.app == "kernel" && row.entity == "approval_request")
    }

    /// An approval, access request or run waiting on the user: decided, never just read.
    static func isDecision(_ row: AttentionRow) -> Bool {
        row.approvalId != nil || decisionKinds.contains(row.kind) || (row.app == "kernel" && row.entity == "approval_request")
    }

    private static func isMention(_ row: AttentionRow) -> Bool { row.app == "kernel" && conversationKinds.contains(row.kind) }

    private static func isAgentNotice(_ row: AttentionRow) -> Bool {
        row.kind.hasPrefix("routine_") || row.kind.hasSuffix("notification") || row.app == "agent"
    }

    private static func byUrgency(_ a: AttentionRow, _ b: AttentionRow) -> Bool {
        if a.urgency != b.urgency { return a.urgency > b.urgency }
        return (a.occurredAt ?? .distantPast) > (b.occurredAt ?? .distantPast)
    }

    init() {}

    init(_ rows: [AttentionRow]) {
        var queued: [AttentionRow] = []
        for row in rows {
            if Self.isDecision(row) { decisions.append(row) }
            else if Self.isMention(row) { mentions.append(row) }
            else if Self.isAgentNotice(row) { agents.append(row) }
            else if row.urgency >= Self.nowUrgency { alerts.append(row) }
            else { queued.append(row) }
        }
        decisions.sort(by: Self.byUrgency)
        alerts.sort(by: Self.byUrgency)
        mentions.sort(by: Self.byUrgency)
        agents.sort(by: Self.byUrgency)
        var apps: [String] = []
        var byApp: [String: [AttentionRow]] = [:]
        for row in queued {
            if byApp[row.app] == nil { apps.append(row.app) }
            byApp[row.app, default: []].append(row)
        }
        queues = apps.map { HomeQueue(app: $0, rows: (byApp[$0] ?? []).sorted(by: Self.byUrgency)) }
            .sorted { ($0.rows.first?.urgency ?? 0) > ($1.rows.first?.urgency ?? 0) }
    }
}

/// A calm line at the foot of Home after an action, some with Undo.
struct HomeNotice: Equatable, Identifiable {
    enum Kind: Equatable { case marked, noneLeft, markFailed }
    let id = UUID()
    let kind: Kind
    var count = 0
    var decisionsLeft = 0
    /// What Undo restores (the server's event ids).
    var undoEventIds: [String] = []
    /// The rows this notice hid: Undo, or the end of its window, brings back these only.
    var hiddenIds: Set<String> = []

    var canUndo: Bool { kind == .marked && !undoEventIds.isEmpty }

    static func == (a: HomeNotice, b: HomeNotice) -> Bool { a.id == b.id }
}

/// Home's behaviour over the workspace's attention feed (the one model of what needs the
/// user: a push tap, the badge and these rows are the same items). Marking read goes to
/// the attention routes; Mark all as read reads one slice in one request and keeps an
/// Undo for `undoWindow`; decisions are never read, only decided (through the decision
/// queue, with its own Undo window).
@Observable
@MainActor
final class HomeModel {
    private let workspace: WorkspaceClient
    /// Refetches the feed (the app's own refresh: the badge and Chats follow it).
    private let refreshFeed: () async -> Void
    /// The app-wide answer to a failure (offline banner, sign-in).
    private let onFailure: (CoreFailure) -> Void
    var undoWindow: Duration = .seconds(8)
    var refreshDebounce: Duration = .milliseconds(400)
    var now: () -> Date = Date.init
    /// The zone "updated" and the greeting read the clock in (the device's; fixed in screenshots).
    var timeZone: TimeZone = .autoupdatingCurrent

    private(set) var slice: HomeSlice?
    /// Rows read here whose server answer may still be undone: hidden from the feed.
    private(set) var hidden: Set<String> = []
    private(set) var brief: HomeBrief = .unknown
    private(set) var notice: HomeNotice?
    /// When the feed last answered, for "updated".
    private(set) var updatedAt: Date?
    /// Runs whose rows are shown (Show all).
    var expandedRuns: Set<String> = []

    private var noticeTask: Task<Void, Never>?
    private var eventsTask: Task<Void, Never>?
    private var refreshTask: Task<Void, Never>?

    init(workspace: WorkspaceClient, refreshFeed: @escaping () async -> Void, onFailure: @escaping (CoreFailure) -> Void) {
        self.workspace = workspace
        self.refreshFeed = refreshFeed
        self.onFailure = onFailure
    }

    /// The feed's rows in sections, minus the rows read here; `held` is what the decision queue
    /// shows instead of its rows.
    func sections(_ rows: [AttentionRow], held: Int = 0) -> HomeSections {
        var s = HomeSections(rows.filter { !hidden.contains($0.id) })
        s.held = held
        return s
    }

    func select(_ new: HomeSlice?) { slice = slice == new ? nil : new }

    /// Pull to refresh, Retry and the first load: the feed and the brief.
    func refresh() async {
        await refreshFeed()
        await loadBrief()
        updatedAt = now()
    }

    /// The feed answered (any refresh, here or by the app): "updated" moves.
    func noteUpdated() { updatedAt = now() }

    func loadBrief() async {
        do {
            brief = try await workspace.homeBrief()
        } catch {
            // No brief to show is not a failed Home: the card stays out.
            brief = .unknown
        }
    }

    /// The row was opened: read on the server (other devices and the badge follow).
    func opened(_ row: AttentionRow) async {
        guard !HomeSections.isDecision(row), !row.entityId.isEmpty else { return }
        do {
            try await workspace.markRead(row.ref)
            await refreshFeed()
        } catch {
            onFailure(error.failure)
        }
    }

    /// One row's swipe: Mark as read, with Undo.
    func markRead(_ row: AttentionRow) async {
        guard !HomeSections.isDecision(row) else { return }
        await mark([row], decisionsLeft: 0)
    }

    /// Mark all as read, scoped to the selected slice; decisions stay.
    func markAllRead(_ rows: [AttentionRow]) async {
        let s = sections(rows)
        let readable = s.readable(slice)
        let left = s.rows(slice).filter(HomeSections.isDecision).count
        if readable.isEmpty {
            show(HomeNotice(kind: .noneLeft, decisionsLeft: left))
            return
        }
        await mark(readable, decisionsLeft: left)
    }

    private func mark(_ rows: [AttentionRow], decisionsLeft: Int) async {
        let ids = Set(rows.map(\.id))
        hidden.formUnion(ids)
        do {
            let answer = try await workspace.markRead(rows.map(\.ref))
            var marked = HomeNotice(
                kind: .marked, count: answer.marked, decisionsLeft: decisionsLeft, undoEventIds: answer.eventIds, hiddenIds: ids)
            // A second Mark as read inside the window joins the first: one Undo undoes both.
            if let open = notice, open.canUndo {
                marked.count += open.count
                marked.undoEventIds = open.undoEventIds + marked.undoEventIds
                marked.hiddenIds.formUnion(open.hiddenIds)
            }
            show(marked)
            await refreshFeed()
        } catch {
            hidden.subtract(ids)
            show(HomeNotice(kind: .markFailed))
            onFailure(error.failure)
        }
    }

    /// Undo of the last Mark as read: the rows come back unread everywhere.
    func undo() async {
        guard let open = notice, open.canUndo else { return }
        noticeTask?.cancel()
        notice = nil
        do {
            _ = try await workspace.markUnread(eventIds: open.undoEventIds)
        } catch {
            show(HomeNotice(kind: .markFailed))
            onFailure(error.failure)
        }
        await refreshFeed()
        // Only the rows this Undo restores come back.
        hidden.subtract(open.hiddenIds)
    }

    func dismissNotice() {
        noticeTask?.cancel()
        if let open = notice { hidden.subtract(open.hiddenIds) }
        notice = nil
    }

    private func show(_ new: HomeNotice) {
        noticeTask?.cancel()
        notice = new
        let window = undoWindow
        noticeTask = Task { [weak self] in
            try? await Task.sleep(for: window)
            guard !Task.isCancelled, let self, self.notice?.id == new.id else { return }
            // The window ended: the read stays, and the refetched feed no longer holds the rows.
            self.notice = nil
            self.hidden.subtract(new.hiddenIds)
        }
    }

    // ---- realtime ----------------------------------------------------------------------

    /// Socket frames that touch the feed refetch it (debounced) without a pull.
    func listen() {
        guard eventsTask == nil else { return }
        let stream = workspace.events()
        eventsTask = Task { [weak self] in
            for await event in stream {
                guard !Task.isCancelled else { return }
                switch event {
                case .attentionChanged, .resync: self?.scheduleRefresh()
                case .sessionChanged: break
                }
            }
        }
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
        refreshTask?.cancel()
        noticeTask?.cancel()
    }

    private func scheduleRefresh() {
        refreshTask?.cancel()
        let delay = refreshDebounce
        refreshTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.refreshFeed()
            self?.updatedAt = self?.now()
        }
    }

    // ---- words -------------------------------------------------------------------------

    /// "Good morning, Elodie" (the hour of `now` in `calendar`'s time zone).
    /// Whether [text] fits on one line of a bold large title [width] points wide.
    static func fitsLargeTitle(_ text: String, width: CGFloat) -> Bool {
        let size = UIFont.preferredFont(forTextStyle: .largeTitle).pointSize
        let font = UIFont.systemFont(ofSize: size, weight: .bold)
        return (text as NSString).size(withAttributes: [.font: font]).width <= width
    }

    static func greeting(firstName: String?, now: Date, calendar: Calendar = .current) -> String {
        let hour = calendar.component(.hour, from: now)
        let hello = hour < 12 ? String(localized: "kernel.homeGreetingMorning")
            : hour < 18 ? String(localized: "kernel.homeGreetingAfternoon") : String(localized: "kernel.homeGreetingEvening")
        let name = firstName?.trimmingCharacters(in: .whitespaces).nilIfEmpty ?? String(localized: "kernel.homeGreetingFallbackName")
        return "\(hello), \(name)"
    }

    /// "2 need you now" / "Nothing needs you now", then "· updated 09:41".
    static func statusLine(needs: Int, otherWork: Bool, updated: String?) -> String {
        var status: String
        if needs == 0 {
            status = String(localized: otherWork ? "native.home.statusNothingOther" : "kernel.homeStatusNothingUrgent")
        } else {
            status = String.localizedStringWithFormat(NSLocalizedString("native.home.statusNeeds", comment: ""), needs)
        }
        guard let updated else { return status }
        return String(format: String(localized: "native.home.statusUpdated"), status, updated)
    }

    /// The notice's words.
    static func noticeText(_ n: HomeNotice) -> String {
        switch n.kind {
        case .markFailed: return String(localized: "kernel.homeReadAll.failed")
        case .noneLeft, .marked:
            var parts: [String] = []
            if n.kind == .marked {
                parts.append(String(format: String(localized: n.count == 1 ? "kernel.homeReadAll.doneOne" : "kernel.homeReadAll.doneMany"), "\(n.count)"))
            } else {
                parts.append(String(localized: "kernel.homeReadAll.noneLeft"))
            }
            if n.decisionsLeft > 0 {
                parts.append(String(format: String(localized: n.decisionsLeft == 1 ? "kernel.homeReadAll.decisionsLeftOne" : "kernel.homeReadAll.decisionsLeftMany"), "\(n.decisionsLeft)"))
            }
            return parts.joined(separator: " ")
        }
    }
}

extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
