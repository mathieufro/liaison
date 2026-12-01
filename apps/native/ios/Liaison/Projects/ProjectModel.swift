// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// One project (charter `app-tab:projects:project`): its header, the board (lanes from the core)
/// or the list (a tree with subtasks), filters by release and label, moves through a status menu
/// (and drag on iPad) with the refusal said, the trash, archive / restore, and for a pipeline the
/// deal board with Undo. Realtime task and status events update lanes in place (rows keyed by id).
@Observable
@MainActor
final class ProjectModel {
    enum Layout: String, CaseIterable, Sendable { case board, list }

    let client: ProjectsClient
    let projectId: String
    private(set) var project: ProjectDetail?
    private(set) var tasks: [TaskRow] = []
    private(set) var loaded = false
    private(set) var fromCache = false
    private(set) var failure: CoreFailure?
    private(set) var abilities = ProjectsAbilities.none
    private(set) var deals: DealBoard?
    private(set) var dealsFailure: CoreFailure?
    var layout: Layout = .board
    /// The board's filters: the server narrows the tasks (release, one value per label group).
    var filter = BoardFilter() {
        didSet { if filter != oldValue { Task { await reload() } } }
    }
    private(set) var releases: [ReleaseOption] = []
    private(set) var labelGroups: [LabelGroupOption] = []
    var toast: ToastMessage?
    /// The last deal move, for Undo ("{key} moved to {stage}."). It lasts as long as its
    /// message (`undoWindow`), and ends as soon as the deal is seen elsewhere than where it
    /// was moved (a colleague moved it since): Undo never reverses someone else's move.
    private(set) var lastDealMove: (taskId: String, from: String, to: String, key: String)?
    var undoWindow: Duration = .seconds(8)
    private var undoExpiry: Task<Void, Never>?
    /// A deal waiting for its optional lost reason before it moves.
    var askLostReason: LostReasonAsk?
    /// One write at a time.
    private(set) var busy = false
    private var eventsTask: Task<Void, Never>?
    private var reloadTask: Task<Void, Never>?
    var reloadDebounce: Duration = .milliseconds(400)

    init(client: ProjectsClient, projectId: String) {
        self.client = client
        self.projectId = projectId
    }

    var canEdit: Bool { abilities.tasksWrite && project?.archived == false }
    var isPipeline: Bool { project?.isPipeline ?? false }

    var lanes: [BoardLane] {
        guard let project else { return [] }
        return client.lanes(project: project, tasks: tasks)
    }

    /// The list view: every task as a tree (from the core), with its depth.
    var treeRows: [TaskRow] {
        guard let project else { return [] }
        return client.tree(project: project, tasks: tasks)
    }

    func statusLabel(_ id: String) -> String? { project?.statuses.first { $0.id == id }?.label }

    func start() async {
        if eventsTask == nil {
            let stream = client.changes()
            eventsTask = Task { [weak self] in
                for await change in stream { self?.handle(change) }
            }
        }
        abilities = await client.abilities()
        if !loaded, let cached = client.cachedBoard(projectId) {
            project = cached.project
            tasks = cached.tasks
            fromCache = true
            loaded = true
        }
        await reload()
        if let found = try? await client.releases() { releases = found }
        if let found = try? await client.labelGroups() { labelGroups = found }
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
        reloadTask?.cancel()
        undoExpiry?.cancel()
    }

    func reload() async {
        do {
            let fresh = try await client.project(projectId)
            project = fresh
            let asked = filter
            let rows = try await client.tasks(projectId: projectId, filter: asked)
            guard asked == filter else { return }
            tasks = rows
            fromCache = false
            failure = nil
            if fresh.isPipeline { await loadDeals() }
        } catch {
            failure = error
            if case .rejected(let status, _) = error, status == 403 || status == 404 {
                // Gone, or no longer open to this person: the last board is not shown any more
                // (moves would fail one by one); the screen says it cannot be opened.
                project = nil
                tasks = []
                deals = nil
                clearUndo()
            } else if !(error == .offline && fromCache) && project == nil {
                tasks = []
            }
        }
        loaded = true
    }

    func loadDeals() async {
        do {
            let board = try await client.dealBoard(projectId: projectId)
            deals = board
            dealsFailure = nil
            if let last = lastDealMove,
               !board.columns.contains(where: { $0.statusId == last.to && $0.deals.contains { $0.taskId == last.taskId } }) {
                clearUndo()
            }
        } catch {
            dealsFailure = error
        }
    }

    func moveTargets(_ task: TaskRow) -> [ProjectStatus] {
        guard let project, canEdit else { return [] }
        return client.moveTargets(project: project, task: task)
    }

    /// Moves a task to a status (status menu, or a drop on iPad). The card moves at once and goes
    /// back with "Could not move the task." when the server refuses (never silent).
    func move(_ taskId: String, to statusId: String) async {
        guard canEdit, !busy, let index = tasks.firstIndex(where: { $0.id == taskId }) else { return }
        guard tasks[index].statusId != statusId else { return }
        busy = true
        defer { busy = false }
        let previous = tasks
        tasks = client.applyingMove(tasks, taskId: taskId, toStatus: statusId)
        do {
            let moved = try await client.move(projectId: projectId, taskId: taskId, toStatus: statusId)
            if let i = tasks.firstIndex(where: { $0.id == taskId }) { tasks[i] = moved }
        } catch {
            // Only the card goes back where it was: a realtime reload during the move may have
            // brought newer tasks, which stay. The refusal is said (never silent).
            if let before = previous.first(where: { $0.id == taskId }), let i = tasks.firstIndex(where: { $0.id == taskId }) {
                tasks[i] = before
            }
            toast = Self.failureToast(error, "projects.moveFailed")
        }
    }

    /// A deal move: to a lost stage it first asks the optional reason.
    func requestDealMove(_ taskId: String, to statusId: String) {
        let column = deals?.columns.first { $0.statusId == statusId }
        if column?.outcome == "lost" {
            askLostReason = LostReasonAsk(taskId: taskId, statusId: statusId)
        } else {
            Task { await moveDeal(taskId, to: statusId, lostReason: nil) }
        }
    }

    func moveDeal(_ taskId: String, to statusId: String, lostReason: String?) async {
        guard canEdit, !busy, let board = deals else { return }
        guard let fromColumn = board.columns.first(where: { $0.deals.contains { $0.taskId == taskId } }),
              let deal = fromColumn.deals.first(where: { $0.taskId == taskId }),
              let stage = board.columns.first(where: { $0.statusId == statusId })
        else { return }
        busy = true
        defer { busy = false }
        do {
            try await client.moveDeal(projectId: projectId, taskId: taskId, toStatus: statusId)
            offerUndo((taskId, fromColumn.statusId, statusId, deal.key))
            toast = ToastMessage(text: String(format: String(localized: "projects.deals.movedTo"), deal.key, stage.label))
            if let reason = lostReason {
                do {
                    switch try await client.setLostReason(taskId: taskId, reason: reason) {
                    case .pending:
                        toast = ToastMessage(text: String(localized: "native.projects.pending"), systemImage: "hourglass")
                    case .notSaved:
                        toast = ToastMessage(text: String(localized: "projects.deals.lostReasonFailed"), systemImage: "exclamationmark.triangle")
                    case .done:
                        break
                    }
                } catch {
                    toast = Self.failureToast(error, "projects.deals.lostReasonFailed")
                }
            }
        } catch {
            toast = Self.failureToast(error, "projects.deals.moveFailed")
        }
        await loadDeals()
    }

    private func offerUndo(_ move: (taskId: String, from: String, to: String, key: String)) {
        lastDealMove = move
        undoExpiry?.cancel()
        undoExpiry = Task { [weak self] in
            guard let window = self?.undoWindow else { return }
            try? await Task.sleep(for: window)
            guard !Task.isCancelled else { return }
            self?.lastDealMove = nil
        }
    }

    private func clearUndo() {
        undoExpiry?.cancel()
        undoExpiry = nil
        lastDealMove = nil
    }

    func undoDealMove() async {
        guard let last = lastDealMove, !busy else { return }
        clearUndo()
        busy = true
        defer { busy = false }
        do {
            try await client.moveDeal(projectId: projectId, taskId: last.taskId, toStatus: last.from)
        } catch {
            toast = Self.failureToast(error, "projects.deals.undoFailed")
        }
        await loadDeals()
    }

    func archive() async {
        guard abilities.projectsWrite, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            project = try await client.archive(projectId: projectId)
            toast = ToastMessage(text: String(localized: "projects.projectArchived"))
        } catch {
            toast = Self.failureToast(error, "projects.projectArchiveFailed")
        }
    }

    func restore() async {
        guard abilities.projectsWrite, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            project = try await client.restore(projectId: projectId)
            toast = ToastMessage(text: String(localized: "projects.projectRestored"))
        } catch {
            toast = Self.failureToast(error, "projects.projectRestoreFailed")
        }
    }

    private func handle(_ change: ProjectsChange) {
        guard change.concerns(projectId: projectId) else { return }
        scheduleReload()
        // A change to the deal just moved: read the board now, so a colleague's move ends Undo.
        if case .task(_, let taskId) = change, taskId == lastDealMove?.taskId { Task { await loadDeals() } }
    }

    private func scheduleReload() {
        reloadTask?.cancel()
        reloadTask = Task { [weak self] in
            guard let delay = self?.reloadDebounce else { return }
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.reload()
        }
    }

    static func failureToast(_ error: CoreFailure, _ fallback: String.LocalizationValue) -> ToastMessage {
        ToastMessage(text: ProjectsText.failure(error, fallback: fallback), systemImage: "exclamationmark.triangle")
    }
}

/// The project's trash: deleted tasks, each with "Put back".
@Observable
@MainActor
final class ProjectTrashModel {
    let client: ProjectsClient
    let projectId: String
    private(set) var rows: [TaskRow] = []
    private(set) var loaded = false
    private(set) var failure: CoreFailure?
    private(set) var busy = false
    var toast: ToastMessage?

    init(client: ProjectsClient, projectId: String) {
        self.client = client
        self.projectId = projectId
    }

    func load() async {
        do {
            rows = try await client.deletedTasks(projectId: projectId)
            failure = nil
        } catch {
            failure = error
        }
        loaded = true
    }

    func putBack(_ taskId: String) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await client.restoreTask(projectId: projectId, taskId: taskId)
            rows.removeAll { $0.id == taskId }
            toast = ToastMessage(text: String(localized: "projects.taskRestored"))
        } catch {
            toast = ProjectModel.failureToast(error, "projects.taskRestoreFailed")
        }
    }
}

/// A deal about to move to a lost stage, waiting for its optional reason.
struct LostReasonAsk: Identifiable, Hashable {
    let taskId: String
    let statusId: String
    var id: String { taskId + statusId }
}
