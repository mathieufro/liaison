// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// One task (charter `app-tab:projects:task`): meta edits, checklist with validation levels,
/// fields, description, status history, delete (to Trash), and its discussion as the P3 thread.
/// Edits are refused offline with a message (no queue); realtime task and checklist events
/// reload it. One write at a time.
@Observable
@MainActor
final class TaskModel {
    let client: ProjectsClient
    /// Known from the board; a link or a push names the task alone and the core finds it.
    private(set) var projectId: String?
    let taskId: String
    private(set) var project: ProjectDetail?
    private(set) var task: TaskDetail?
    private(set) var checklist: ChecklistView?
    private(set) var checklistFailure: CoreFailure?
    private(set) var loaded = false
    private(set) var fromCache = false
    private(set) var failure: CoreFailure?
    private(set) var abilities = ProjectsAbilities.none
    private(set) var busy = false
    private(set) var deleted = false
    var isOffline = false
    var toast: ToastMessage?
    private var eventsTask: Task<Void, Never>?
    private var reloadTask: Task<Void, Never>?
    var reloadDebounce: Duration = .milliseconds(300)

    init(client: ProjectsClient, projectId: String?, taskId: String) {
        self.client = client
        self.projectId = projectId
        self.taskId = taskId
    }

    /// Edits only on a live project the person may write (never on an archived one).
    var canEdit: Bool { abilities.tasksWrite && project?.archived == false && !deleted }
    var meId: String? { client.meId }

    var moveTargets: [ProjectStatus] {
        guard let project, let row = task?.row, canEdit else { return [] }
        return client.moveTargets(project: project, task: row)
    }

    var statusLabel: String? {
        guard let id = task?.row.statusId else { return nil }
        return project?.statuses.first { $0.id == id }?.label
    }

    var isNotFound: Bool {
        if case .rejected(let status, _) = failure, status == 404 || status == 403 { return task == nil }
        return false
    }

    func start() async {
        if eventsTask == nil {
            let stream = client.changes()
            eventsTask = Task { [weak self] in
                for await change in stream { self?.handle(change) }
            }
        }
        abilities = await client.abilities()
        if !loaded, let cached = client.cachedTask(taskId: taskId) {
            task = cached.task
            project = cached.project
            checklist = cached.checklist
            projectId = projectId ?? cached.project.id
            fromCache = true
            loaded = true
        }
        await reload()
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
        reloadTask?.cancel()
    }

    func reload() async {
        do {
            if projectId == nil { projectId = try await client.projectOfTask(taskId) }
            guard let projectId else { return }
            project = try await client.project(projectId)
            task = try await client.task(projectId: projectId, taskId: taskId)
            fromCache = false
            failure = nil
        } catch {
            failure = error
            // A 403/404 drops what was cached: the task is gone or no longer open to them.
            if case .rejected(let status, _) = error, status == 404 || status == 403 { task = nil }
        }
        loaded = true
        await loadChecklist()
    }

    func loadChecklist() async {
        guard let projectId else { return }
        do {
            checklist = try await client.checklist(projectId: projectId, taskId: taskId)
            checklistFailure = nil
        } catch {
            checklistFailure = error
        }
    }

    // ---- writes ----------------------------------------------------------------------

    /// Runs one write; offline it is refused with a message and nothing is kept to send later.
    private func write(_ fallback: String.LocalizationValue, _ body: () async throws -> Void) async -> Bool {
        guard canEdit else { return false }
        if isOffline {
            toast = ToastMessage(text: String(localized: "native.projects.offlineWrite"), systemImage: "icloud.slash")
            return false
        }
        guard !busy, projectId != nil else { return false }
        busy = true
        defer { busy = false }
        do {
            try await body()
            return true
        } catch {
            toast = ProjectModel.failureToast((error as? CoreFailure) ?? .server, fallback)
            return false
        }
    }

    func move(to statusId: String) async {
        guard let projectId else { return }
        _ = await write("projects.moveFailed") {
            let row = try await client.move(projectId: projectId, taskId: taskId, toStatus: statusId)
            task?.row = row
        }
        await reload()
    }

    func update(_ patch: TaskPatch) async {
        let ok = await write("projects.taskUpdateFailed") {
            if try await client.update(taskId: taskId, patch) == .pending {
                toast = ToastMessage(text: String(localized: "native.projects.pending"), systemImage: "hourglass")
            }
        }
        if ok { await reload() }
    }

    /// One task field set to [valueJSON] (JSON text; "null" empties it): only that key is sent.
    func setField(_ key: String, valueJSON: String) async {
        guard let projectId else { return }
        let before = task?.fieldJSON[key]
        let ok = await write("projects.taskUpdateFailed") {
            try await client.setField(projectId: projectId, taskId: taskId, key: key, beforeJSON: before, valueJSON: valueJSON)
        }
        if ok { await reload() }
    }

    func assignToMe() async {
        guard let me = meId else { return }
        await update(TaskPatch(assigneeId: me))
    }

    func delete() async {
        guard let projectId else { return }
        let ok = await write("projects.taskDeleteFailed") {
            try await client.delete(projectId: projectId, taskId: taskId)
        }
        if ok {
            deleted = true
            toast = ToastMessage(text: String(localized: "projects.taskDeleted"))
        }
    }

    /// Adds an item; true once the server took it (the field clears only then).
    @discardableResult
    func addItem(_ title: String) async -> Bool {
        let text = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return false }
        guard let projectId else { return false }
        let ok = await write("projects.checklist.detail.saveFailed", {
            try await client.addChecklistItem(projectId: projectId, taskId: taskId, title: text)
        })
        if ok { await loadChecklist() }
        return ok
    }

    /// Sets an item's state for a level (nil in plain mode). Fail needs its note. True once the
    /// server took it (the Fail note closes only then).
    @discardableResult
    func set(_ itemId: String, level: String?, state: ValidationState, note: String? = nil) async -> Bool {
        if state == .fail, (note ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return false }
        guard let projectId else { return false }
        let ok = await write("projects.checklist.detail.saveFailed", {
            try await client.setValidation(
                projectId: projectId, taskId: taskId, itemId: itemId, level: level, state: state, note: note)
        })
        if ok { await loadChecklist() }
        return ok
    }

    func removeItem(_ itemId: String) async {
        guard let projectId else { return }
        if await write("projects.checklist.detail.saveFailed", {
            try await client.removeChecklistItem(projectId: projectId, taskId: taskId, itemId: itemId)
        }) { await loadChecklist() }
    }

    private func handle(_ change: ProjectsChange) {
        if change.concerns(taskId: taskId, projectId: projectId) { scheduleReload() }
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
}

/// Text of a checklist record ("Set by Ana, 3 Dec" / "Set by an agent for Ana, 3 Dec").
enum ChecklistText {
    static func attribution(_ record: ValidationRecord) -> String? {
        guard record.state != .notDone else { return nil }
        let name = record.byName ?? String(localized: "projects.checklist.detail.someone")
        let when = record.at?.formatted(date: .abbreviated, time: .shortened) ?? ""
        let key: String.LocalizationValue = record.viaAgent
            ? "projects.checklist.detail.attributionAgent" : "projects.checklist.detail.attributionHuman"
        return String(format: String(localized: key), name, when)
    }
}
