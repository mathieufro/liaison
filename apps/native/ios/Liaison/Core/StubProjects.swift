// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
@preconcurrency import LiaisonCore

/// Projects for unit tests and the UI-test build: a software project with a board, a checklist
/// with validation levels and a status history, and a sales pipeline with deals. Writes change
/// the stub's own rows; `offline` makes every call answer `.offline`; `failNext` refuses the next write.
@MainActor
final class StubProjectsClient: ProjectsClient {
    let settings: ProjectSettingsService = StubProjectSettingsService()
    var offline = false
    var empty = false
    /// Every capacity read answers this failure (a workspace where no project uses time and budgets: 409 `feature_off`).
    var capacityFailure: CoreFailure?
    /// The next write answers this failure (then the stub works again).
    var failNext: CoreFailure?
    /// Runs inside a move before it answers (a realtime reload landing while the move is in flight).
    var duringMove: (() async -> Void)?
    /// What saving a lost reason answers.
    var lostReasonAnswer: ProjectsWriteOutcome = .done
    var grants = ProjectsAbilities(
        projectsWrite: true, tasksWrite: true, dealsWrite: true, capacityRead: true, capacityMove: true, datedSheetRead: true)
    let meId: String? = "u-elodie"
    private(set) var writes: [String] = []
    private var subscribers: [UUID: AsyncStream<ProjectsChange>.Continuation] = [:]

    nonisolated static let statuses = [
        ProjectStatus(id: "s-todo", label: "Todo", terminal: false),
        ProjectStatus(id: "s-doing", label: "In progress", terminal: false),
        ProjectStatus(id: "s-review", label: "In review", terminal: false),
        ProjectStatus(id: "s-done", label: "Done", terminal: true),
    ]
    nonisolated static let stages = [
        ProjectStatus(id: "d-lead", label: "Lead", terminal: false),
        ProjectStatus(id: "d-proposal", label: "Proposal", terminal: false),
        ProjectStatus(id: "d-won", label: "Won", terminal: true),
        ProjectStatus(id: "d-lost", label: "Lost", terminal: true),
    ]
    nonisolated private static let day: TimeInterval = 86_400
    nonisolated private static let base = Date(timeIntervalSince1970: 1_796_000_000) // fixed: goldens never depend on the clock

    var projectsById: [String: ProjectDetail] = [
        "p-app": ProjectDetail(
            id: "p-app", key: "APP", name: "Mobile app 2.0", description: "The native iOS and Android apps.",
            icon: "📱", color: "blue", owner: ProjectPerson(id: "u-elodie", name: "Elodie Vasseur"),
            statuses: statuses,
            fields: [
                ProjectField(key: "platform", label: "Platform", type: "choice", required: false, choices: ["iOS", "Android"]),
                ProjectField(key: "estimate", label: "Estimate", type: "number", required: false, choices: []),
            ],
            validationLevels: [ValidationLevel(id: "l-qa", name: "QA"), ValidationLevel(id: "l-product", name: "Product")],
            isPipeline: false, timeBudgets: true, checklistOnCards: true, archived: false, taskCount: 5),
        "p-sales": ProjectDetail(
            id: "p-sales", key: "SAL", name: "Studio sales", description: nil, icon: "💼", color: "green",
            owner: ProjectPerson(id: "u-amina", name: "Amina Cherif"), statuses: stages, fields: [],
            validationLevels: [], isPipeline: true, timeBudgets: false, checklistOnCards: false, archived: false, taskCount: 3),
        "p-old": ProjectDetail(
            id: "p-old", key: "WEB", name: "Website 2025", description: nil, icon: nil, color: nil,
            owner: ProjectPerson(id: "u-lucas", name: "Lucas Pereira"), statuses: statuses, fields: [],
            validationLevels: [], isPipeline: false, timeBudgets: false, checklistOnCards: false, archived: true, taskCount: 12),
    ]

    lazy var tasksById: [String: TaskRow] = {
        func row(_ id: String, _ n: Int, _ title: String, _ status: String, assignee: ProjectPerson? = nil,
                 due: String? = nil, release: String? = nil, blocked: Bool = false, labels: [TaskLabel] = [],
                 checklist: ChecklistSummary? = nil, parent: String? = nil, project: String = "p-app", key: String = "APP") -> TaskRow {
            TaskRow(
                id: id, projectId: project, key: "\(key)-\(n)", title: title, statusId: status, parentTaskId: parent,
                depth: parent == nil ? 0 : 1, childCount: 0, position: Double(n), assignee: assignee, dueDate: due,
                priority: .normal, release: release, blocked: blocked, labels: labels, checklist: checklist,
                threadId: "th-\(id)", updatedAt: Self.base)
        }
        let ana = ProjectPerson(id: "u-amina", name: "Amina Cherif")
        let tobias = ProjectPerson(id: "u-tobias", name: "Tobias Braun")
        let area = TaskLabel(groupId: "g-area", groupName: "Area", valueId: "v-sync", valueName: "Sync", archived: false)
        let rows = [
            row("t1", 1, "Offline cache for the board", "s-doing", assignee: ana, due: "2026-12-04", release: "2.0",
                labels: [area], checklist: ChecklistSummary(total: 3, complete: 1, failing: 1)),
            row("t2", 2, "Status picker on phone lanes", "s-todo", assignee: tobias, release: "2.0"),
            row("t3", 3, "Share the dated hours export", "s-todo", blocked: true),
            row("t4", 4, "Task checklist validation levels", "s-review", assignee: ana, due: "2026-12-02"),
            row("t5", 5, "Board realtime updates", "s-done", assignee: tobias, release: "1.9"),
            row("t6", 6, "Lanes keep their scroll position", "s-doing", parent: "t1"),
            row("d1", 1, "Harbor Studio, 4 seats", "d-lead", assignee: ana, project: "p-sales", key: "SAL"),
            row("d2", 2, "Northlight Audio renewal", "d-proposal", assignee: ana, project: "p-sales", key: "SAL"),
            row("d3", 3, "Basement Records pilot", "d-won", project: "p-sales", key: "SAL"),
        ]
        return Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0) })
    }()
    var deletedIds: Set<String> = []
    var checklists: [String: ChecklistView] = [
        "t1": ChecklistView(
            levels: [ValidationLevel(id: "l-qa", name: "QA"), ValidationLevel(id: "l-product", name: "Product")],
            items: [
                ChecklistItem(id: "c1", title: "Lists render offline", details: nil, checked: false, validations: [
                    "l-qa": ValidationRecord(state: .success, byName: "Amina Cherif", viaAgent: false, at: base),
                    "l-product": ValidationRecord(state: .success, byName: "Elodie Vasseur", viaAgent: true, at: base),
                ]),
                ChecklistItem(id: "c2", title: "Writes refused offline", details: nil, checked: false, validations: [
                    "l-qa": ValidationRecord(state: .fail, byName: "Amina Cherif", viaAgent: false, at: base),
                ]),
                ChecklistItem(id: "c3", title: "Cache wiped on sign-out", details: nil, checked: false, validations: [:]),
            ],
            summary: ChecklistSummary(total: 3, complete: 1, failing: 1)),
    ]

    // ---- plumbing --------------------------------------------------------------------

    private func check() throws(CoreFailure) {
        if offline { throw .offline }
    }

    private func checkWrite(_ name: String) throws(CoreFailure) {
        try check()
        if let failure = failNext {
            failNext = nil
            throw failure
        }
        writes.append(name)
    }

    func emit(_ change: ProjectsChange) {
        for c in subscribers.values { c.yield(change) }
    }

    func changes() -> AsyncStream<ProjectsChange> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<ProjectsChange>.makeStream(bufferingPolicy: .bufferingNewest(16))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { @MainActor in self?.subscribers[id] = nil } }
        return stream
    }

    func abilities() async -> ProjectsAbilities { grants }

    // ---- directory -------------------------------------------------------------------

    private func summaries(archived: Bool) -> [ProjectSummary] {
        guard !empty else { return [] }
        return projectsById.values.filter { $0.archived == archived }.map { p in
            var s = p.summary
            s.taskCount = tasksById.values.filter { $0.projectId == p.id && !deletedIds.contains($0.id) }.count
            s.updatedAt = p.id == "p-app" ? Self.base : Self.base.addingTimeInterval(-3 * Self.day)
            s.attentionCount = p.id == "p-app" ? 2 : 0
            return s
        }
    }

    func cachedProjects(archived: Bool) -> [ProjectSummary]? { offline ? summaries(archived: archived) : nil }
    func projects(archived: Bool) async throws(CoreFailure) -> [ProjectSummary] {
        try check()
        return summaries(archived: archived)
    }

    func releases() async throws(CoreFailure) -> [ReleaseOption] {
        try check()
        return [ReleaseOption(value: "2.0", count: 2), ReleaseOption(value: "1.9", count: 1)]
    }

    func labelGroups() async throws(CoreFailure) -> [LabelGroupOption] {
        try check()
        return [LabelGroupOption(id: "g-area", name: "Area", values: [
            LabelGroupOption.Value(id: "v-sync", name: "Sync"), LabelGroupOption.Value(id: "v-ui", name: "UI"),
        ])]
    }

    func filteredTasks(_ filter: ProjectsFilter) async throws(CoreFailure) -> [InvolvedTask] {
        try check()
        return tasksById.values.filter { row in
            !deletedIds.contains(row.id) && (filter.release == nil || row.release == filter.release)
        }
        .sorted { $0.id < $1.id }
        .map { row in
            InvolvedTask(
                id: row.id, projectId: row.projectId, key: row.key, title: row.title,
                projectName: projectsById[row.projectId]?.name ?? "", involvement: "You commented",
                statusLabel: projectsById[row.projectId]?.statuses.first { $0.id == row.statusId }?.label,
                dueDate: row.dueDate, plannedMinutes: 120)
        }
    }

    func createProject(name: String, description: String?, timeBudgets: Bool) async throws(CoreFailure) -> ProjectSummary {
        try checkWrite("createProject")
        let id = "p-\(projectsById.count + 1)"
        let statuses = Self.statuses
        let made = ProjectDetail(
            id: id, key: "NEW", name: name, description: description, icon: nil, color: nil,
            owner: ProjectPerson(id: "u-elodie", name: "Elodie Vasseur"), statuses: statuses, fields: [],
            validationLevels: [], isPipeline: false, timeBudgets: timeBudgets, checklistOnCards: false, archived: false, taskCount: 0)
        projectsById[id] = made
        return made.summary
    }

    // ---- one project -----------------------------------------------------------------

    private func detail(_ id: String) throws(CoreFailure) -> ProjectDetail {
        guard let p = projectsById[id] else { throw .rejected(status: 404, code: "not_found") }
        return p
    }

    func cachedBoard(_ projectId: String) -> (project: ProjectDetail, tasks: [TaskRow])? {
        guard offline, let p = projectsById[projectId] else { return nil }
        return (p, rows(projectId))
    }
    func project(_ id: String) async throws(CoreFailure) -> ProjectDetail {
        try check()
        return try detail(id)
    }

    private func rows(_ projectId: String) -> [TaskRow] {
        tasksById.values.filter { $0.projectId == projectId && !deletedIds.contains($0.id) }.sorted { $0.position < $1.position }
    }

    func tasks(projectId: String, filter: BoardFilter) async throws(CoreFailure) -> [TaskRow] {
        try check()
        return rows(projectId).filter { row in
            (filter.release == nil || row.release == filter.release)
                && filter.labels.allSatisfy { g, v in row.labels.contains { $0.groupId == g && $0.valueId == v } }
        }
    }

    func deletedTasks(projectId: String) async throws(CoreFailure) -> [TaskRow] {
        try check()
        return tasksById.values.filter { $0.projectId == projectId && deletedIds.contains($0.id) }
    }

    func archive(projectId: String) async throws(CoreFailure) -> ProjectDetail {
        try checkWrite("archive")
        projectsById[projectId]?.archived = true
        return try detail(projectId)
    }

    func restore(projectId: String) async throws(CoreFailure) -> ProjectDetail {
        try checkWrite("restore")
        projectsById[projectId]?.archived = false
        return try detail(projectId)
    }

    func updateProject(_ id: String, name: String, description: String?) async throws(CoreFailure) -> ProjectDetail {
        try checkWrite("updateProject")
        projectsById[id]?.name = name
        projectsById[id]?.description = description
        return try detail(id)
    }

    func lanes(project: ProjectDetail, tasks: [TaskRow]) -> [BoardLane] {
        let roots = tasks.filter { t in t.parentTaskId == nil || !tasks.contains { $0.id == t.parentTaskId } }
        return project.statuses.map { status in
            BoardLane(status: status, tasks: roots.filter { $0.statusId == status.id }.sorted { $0.position < $1.position })
        }
    }

    func tree(project: ProjectDetail, tasks: [TaskRow]) -> [TaskRow] {
        var out: [TaskRow] = []
        func walk(_ t: TaskRow, _ depth: Int) {
            var t = t
            t.depth = depth
            out.append(t)
            for c in tasks.filter({ $0.parentTaskId == t.id }).sorted(by: { $0.position < $1.position }) { walk(c, depth + 1) }
        }
        for lane in lanes(project: project, tasks: tasks) { for t in lane.tasks { walk(t, 0) } }
        return out
    }

    func moveTargets(project: ProjectDetail, task: TaskRow) -> [ProjectStatus] {
        project.statuses.filter { $0.id != task.statusId }
    }

    func applyingMove(_ tasks: [TaskRow], taskId: String, toStatus statusId: String) -> [TaskRow] {
        let end = (tasks.filter { $0.statusId == statusId }.map(\.position).max() ?? 0) + 1
        return tasks.map { t in
            guard t.id == taskId else { return t }
            var moved = t
            moved.statusId = statusId
            moved.position = end
            return moved
        }
    }

    func dealBoard(projectId: String) async throws(CoreFailure) -> DealBoard {
        try check()
        let project = try detail(projectId)
        let columns = project.statuses.map { stage in
            let deals = rows(projectId).filter { $0.statusId == stage.id }.map { row in
                DealCard(
                    taskId: row.id, key: row.key ?? "", title: row.title,
                    amount: row.id == "d2" ? nil : "€12,000", amountHidden: false, owner: row.assignee?.name,
                    nextStep: row.id == "d1" ? "Send the seat quote" : nil, quietDays: row.id == "d2" ? 9 : 0,
                    closedAt: stage.terminal ? Self.base : nil)
            }
            return DealColumn(
                statusId: stage.id, label: stage.label, outcome: stage.id == "d-won" ? "won" : stage.id == "d-lost" ? "lost" : nil,
                count: deals.count, deals: deals)
        }
        return DealBoard(columns: columns, openCount: 2, openAmount: "€12,000")
    }

    // ---- tasks -----------------------------------------------------------------------

    private func row(_ taskId: String) throws(CoreFailure) -> TaskRow {
        guard let r = tasksById[taskId], !deletedIds.contains(taskId) else { throw .rejected(status: 404, code: "not_found") }
        return r
    }

    private func taskDetail(_ r: TaskRow) -> TaskDetail {
        let statusLabel = { (id: String) in self.projectsById[r.projectId]?.statuses.first { $0.id == id }?.label }
        return TaskDetail(
            row: r, description: r.id == "t1" ? "Read the board **from the cache** when offline." : nil,
            createdByName: "Elodie Vasseur", createdByAgent: r.id == "t4" ? "Elodie Vasseur's agent" : nil,
            createdAt: Self.base.addingTimeInterval(-7 * Self.day),
            fieldValues: (fieldJSON[r.id] ?? [:]).compactMapValues(Self.fieldText),
            fieldJSON: fieldJSON[r.id] ?? [:], timeboxMinutes: r.id == "t1" ? 960 : nil,
            transitions: [
                TaskTransition(id: "tr1", fromLabel: nil, toLabel: "Todo", actor: .person(name: "Elodie Vasseur"),
                               at: Self.base.addingTimeInterval(-7 * Self.day)),
                TaskTransition(id: "tr2", fromLabel: "Todo", toLabel: statusLabel(r.statusId), actor: .agent(name: "Amina Cherif's agent"),
                               at: Self.base.addingTimeInterval(-2 * Self.day)),
            ])
    }

    func cachedTask(taskId: String) -> (task: TaskDetail, project: ProjectDetail, checklist: ChecklistView?)? {
        guard offline, let r = try? row(taskId), let p = projectsById[r.projectId] else { return nil }
        return (taskDetail(r), p, checklists[taskId])
    }

    func projectOfTask(_ taskId: String) async throws(CoreFailure) -> String {
        try check()
        return try row(taskId).projectId
    }
    func task(projectId: String, taskId: String) async throws(CoreFailure) -> TaskDetail {
        try check()
        return taskDetail(try row(taskId))
    }

    func createTask(projectId: String, title: String, statusId: String?, parentTaskId: String?) async throws(CoreFailure) -> TaskRow {
        try checkWrite("createTask")
        let id = "t\(tasksById.count + 1)"
        let first = projectsById[projectId]?.statuses.first?.id ?? ""
        let made = TaskRow(
            id: id, projectId: projectId, key: "APP-\(tasksById.count + 1)", title: title, statusId: statusId ?? first,
            parentTaskId: parentTaskId, depth: parentTaskId == nil ? 0 : 1, childCount: 0, position: 99, assignee: nil,
            dueDate: nil, priority: .normal, release: nil, blocked: false, labels: [], checklist: nil, threadId: "th-\(id)",
            updatedAt: Self.base)
        tasksById[id] = made
        return made
    }

    func move(projectId: String, taskId: String, toStatus statusId: String) async throws(CoreFailure) -> TaskRow {
        if let duringMove { await duringMove() }
        try checkWrite("move")
        tasksById[taskId]?.statusId = statusId
        emit(.task(projectId: projectId, taskId: taskId))
        return try row(taskId)
    }

    func update(taskId: String, _ patch: TaskPatch) async throws(CoreFailure) -> ProjectsWriteOutcome {
        try checkWrite("update")
        guard var r = tasksById[taskId] else { throw .rejected(status: 404, code: "not_found") }
        if let t = patch.title { r.title = t }
        if let a = patch.assigneeId { r.assignee = ProjectPerson(id: a, name: a == meId ? "Elodie Vasseur" : a) }
        if patch.unassign { r.assignee = nil }
        if let d = patch.dueDate { r.dueDate = d }
        if patch.clearDueDate { r.dueDate = nil }
        if let p = patch.priority { r.priority = p }
        if let rel = patch.release { r.release = rel }
        if patch.clearRelease { r.release = nil }
        if let b = patch.blocked { r.blocked = b }
        tasksById[taskId] = r
        return .done
    }

    /// Field values per task, as JSON text (t1 is on iOS).
    var fieldJSON: [String: [String: String]] = ["t1": ["platform": "\"iOS\""]]

    func setField(projectId: String, taskId: String, key: String, beforeJSON: String?, valueJSON: String) async throws(CoreFailure) {
        try checkWrite("setField")
        fieldJSON[taskId, default: [:]][key] = valueJSON == "null" ? nil : valueJSON
    }

    /// A field's JSON text as the task page reads it ("iOS", "3", "true").
    private static func fieldText(_ json: String) -> String? {
        guard let data = json.data(using: .utf8), let v = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed) else { return nil }
        switch v {
        case let s as String: return s
        case let a as [Any]: return a.map { "\($0)" }.joined(separator: ", ")
        case let n as NSNumber: return CFGetTypeID(n) == CFBooleanGetTypeID() ? (n.boolValue ? "true" : "false") : n.stringValue
        default: return nil
        }
    }

    func delete(projectId: String, taskId: String) async throws(CoreFailure) {
        try checkWrite("delete")
        deletedIds.insert(taskId)
    }

    func restoreTask(projectId: String, taskId: String) async throws(CoreFailure) -> TaskRow {
        try checkWrite("restoreTask")
        deletedIds.remove(taskId)
        return try row(taskId)
    }

    // ---- checklist -------------------------------------------------------------------

    private func view(_ taskId: String) -> ChecklistView {
        checklists[taskId] ?? ChecklistView(levels: [], items: [], summary: ChecklistSummary(total: 0, complete: 0, failing: 0))
    }

    private func summarize(_ taskId: String) {
        var v = view(taskId)
        let levels = v.levels
        let complete = v.items.filter { item in
            levels.isEmpty ? item.checked : levels.allSatisfy { [.success, .na].contains(item.validations[$0.id]?.state ?? .notDone) }
        }.count
        let failing = v.items.filter { $0.validations.values.contains { $0.state == .fail } }.count
        v.summary = ChecklistSummary(total: v.items.count, complete: complete, failing: failing)
        checklists[taskId] = v
    }

    func checklist(projectId: String, taskId: String) async throws(CoreFailure) -> ChecklistView {
        try check()
        return view(taskId)
    }

    func addChecklistItem(projectId: String, taskId: String, title: String) async throws(CoreFailure) {
        try checkWrite("addChecklistItem")
        var v = view(taskId)
        v.items.append(ChecklistItem(id: "c\(v.items.count + 10)", title: title, details: nil, checked: false, validations: [:]))
        checklists[taskId] = v
        summarize(taskId)
    }

    func setValidation(projectId: String, taskId: String, itemId: String, level: String?, state: ValidationState, note: String?) async throws(CoreFailure) {
        try checkWrite("setValidation")
        var v = view(taskId)
        guard let i = v.items.firstIndex(where: { $0.id == itemId }) else { throw .rejected(status: 404, code: "not_found") }
        if let level {
            v.items[i].validations[level] = ValidationRecord(state: state, byName: "Elodie Vasseur", viaAgent: false, at: Self.base)
        } else {
            v.items[i].checked = state == .success
        }
        checklists[taskId] = v
        summarize(taskId)
    }

    func removeChecklistItem(projectId: String, taskId: String, itemId: String) async throws(CoreFailure) {
        try checkWrite("removeChecklistItem")
        checklists[taskId]?.items.removeAll { $0.id == itemId }
        summarize(taskId)
    }

    // ---- deals, capacity, timesheet, reconcile ----------------------------------------

    func moveDeal(projectId: String, taskId: String, toStatus statusId: String) async throws(CoreFailure) {
        try checkWrite("moveDeal")
        tasksById[taskId]?.statusId = statusId
    }

    func setLostReason(taskId: String, reason: String) async throws(CoreFailure) -> ProjectsWriteOutcome {
        try checkWrite("setLostReason")
        return lostReasonAnswer
    }

    var capacityOwner: [String: String] = ["t1": "u-amina", "t2": "u-tobias", "t4": "u-amina"]

    func capacity(nextWeek: Bool) async throws(CoreFailure) -> CapacityWeek {
        try check()
        if let capacityFailure { throw capacityFailure }
        if empty { return CapacityWeek(plannedMinutes: 0, availableMinutes: 4800, people: [], left: [], covers: "", isEmpty: true) }
        let people = [("u-amina", "Amina Cherif"), ("u-tobias", "Tobias Braun")].map { id, name in
            let tasks = capacityOwner.filter { $0.value == id }.keys.sorted().compactMap { tasksById[$0] }.map {
                CapacityTask(id: $0.id, key: $0.key, title: $0.title, minutes: 480)
            }
            return CapacityPerson(
                id: id, name: name, plannedMinutes: tasks.count * 480, availableMinutes: 1920, note: nil, tasks: tasks)
        }
        return CapacityWeek(
            plannedMinutes: 1440, availableMinutes: 3840, people: people, left: [],
            covers: "Planned time comes from timeboxes on projects that use time and budgets.", isEmpty: false)
    }

    func candidates(taskId: String, nextWeek: Bool) async throws(CoreFailure) -> [CapacityCandidate] {
        try check()
        return [CapacityCandidate(id: "u-tobias", name: "Tobias Braun", freeMinutes: 1440)]
    }

    func capacityMove(taskId: String, toPerson personId: String?) async throws(CoreFailure) -> CapacityMoveResult {
        try checkWrite("capacityMove")
        let from = capacityOwner[taskId]
        capacityOwner[taskId] = personId
        let name = personId == "u-tobias" ? "Tobias Braun" : personId == nil ? nil : "Amina Cherif"
        return CapacityMoveResult(
            taskId: taskId, taskTitle: tasksById[taskId]?.title ?? "", toName: name,
            told: ["Amina Cherif", "Tobias Braun"], fromPersonId: from)
    }

    // ---- automations (decoded from the server's JSON, never hand-built) ----------------
    nonisolated static func routineJSON(id: String, name: String, title: String, projectId: String, enabled: Bool, lastRun: String?) -> String {
        let last = lastRun.map { #","lastRun":{"id":"run-\#(id)","ranAt":"\#($0)","status":"succeeded"}"# } ?? ""
        return #"{"id":"\#(id)","name":"\#(name)","title":"\#(title)","approver":"owner","canWrite":true,"createdAt":"2026-12-01T09:00:00Z","createdByActorType":"user","description":"d","enabled":\#(enabled),"followUp":false,"kind":"event","orgId":"o","ownerUserId":"u-elodie","prompt":"p","runsOn":"server","scopes":[],"sourceKind":"user","status":"active","updatedAt":"2026-12-01T09:00:00Z","visibility":"shared","event":"projects:task:status_changed","eventFilter":{"projectId":"\#(projectId)"}\#(last)}"#
    }

    var automationRows: [String: Bool] = ["r-assign": true, "r-remind": false]
    private(set) var createdAutomations: [AutomationDraft] = []

    func automations(projectId: String) async throws(CoreFailure) -> [ListRoutinesDataItem] {
        try check()
        let rows = [
            Self.routineJSON(id: "r-assign", name: "assign-on-review", title: "Assign the reviewer", projectId: "p-app", enabled: automationRows["r-assign"] ?? true, lastRun: "2026-12-04T10:00:00Z"),
            Self.routineJSON(id: "r-remind", name: "remind-if-still", title: "Remind if still in review", projectId: "p-app", enabled: automationRows["r-remind"] ?? false, lastRun: nil),
        ].map { ProjectAutomations.shared.rowOfJson(text: $0) }
        return ProjectAutomations.shared.forProject(mine: [], shared: rows, projectId: projectId)
    }

    func automationTemplates() async throws(CoreFailure) -> [ListRoutineTemplatesDataItem] {
        try check()
        let t = #"{"appName":"projects","description":"Assign someone when a task reaches a status.","enabled":false,"event":"projects:task:status_changed","kind":"event","templateKey":"assign-on-status","flow":{"steps":[{"kind":"assign","to":{"leastLoaded":true}}]},"eventFilter":{"projectId":"{{projectId}}","toStatusId":"{{status:Ready for QA}}"}}"#
        return ProjectAutomations.shared.templates(all: [ProjectAutomations.shared.templateOfJson(text: t)])
    }

    func setAutomationEnabled(id: String, on: Bool) async throws(CoreFailure) -> Bool {
        try checkWrite("automation.enabled")
        automationRows[id] = on
        return on
    }

    func createAutomation(_ draft: AutomationDraft) async throws(CoreFailure) {
        try checkWrite("automation.create")
        createdAutomations.append(draft)
    }

    func timesheet(projectId: String, month: String) async throws(CoreFailure) -> Timesheet {
        try check()
        return Timesheet(
            lines: [
                TimesheetLine(id: "1", date: "Dec 1, 2026", person: "Amina Cherif", task: "APP-1 Offline cache for the board", hours: "6.0"),
                TimesheetLine(id: "2", date: "Dec 2, 2026", person: "Tobias Braun", task: "APP-2 Status picker on phone lanes", hours: "3.5"),
            ],
            total: "9.5", partial: true, coverage: "Real time entered on 2 of 5 tasks.", message: "", note: "")
    }

    func exportTimesheet(projectId: String, month: String, format: TimesheetFormat, acceptPartial: Bool) async throws(CoreFailure) -> TimesheetExportResult {
        try checkWrite("exportTimesheet")
        if !acceptPartial { return .needsConfirm(coverage: "Real time entered on 2 of 5 tasks.") }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("timesheet-\(month).\(format.rawValue)")
        try? Data("Date,Person,Task,Hours\n".utf8).write(to: url)
        return .file(url)
    }

    func reconcile(id: String) async throws(CoreFailure) -> ReconcileCard {
        try check()
        guard id == "r1" else { throw .rejected(status: 404, code: "not_found") }
        return ReconcileCard(
            title: "Mobile app 2.0, November", sub: "Fits the plan", cover: "Real time entered on 2 of 5 tasks.",
            noticeTitle: nil, noticeText: nil,
            groups: [ReconcileCard.Group(label: "Tasks", rows: [
                ReconcileCard.Row(id: "1", name: "APP-1 Offline cache for the board", why: nil, planned: "16 h", real: "6 h", bill: nil),
                ReconcileCard.Row(id: "2", name: "APP-2 Status picker on phone lanes", why: nil, planned: "4 h", real: "3.5 h", bill: nil),
            ])],
            notes: [], foot: nil)
    }
}
#endif
