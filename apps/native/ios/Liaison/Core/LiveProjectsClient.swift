// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Projects on the Kotlin core (`LiaisonCore.ProjectsClient`): the REST reads and writes, the
/// app's tools, the board and list layout (`ProjectBoard`), checklist and deal readings
/// (`Checklists`, `Deals`), realtime changes (`ProjectChange`) and the offline copies
/// (`ProjectsCache`, per server, org and person, wiped with the session). Creates carry a
/// request key kept until they have an answer (`RequestKeys`).
@MainActor
final class LiveProjectsClient: ProjectsClient {
    private let connection: ServerConnection
    private let core: LiaisonCore.ProjectsClient
    private let chat: ChatClient
    private let keys = RequestKeys()
    private var subscribers: [UUID: AsyncStream<ProjectsChange>.Continuation] = [:]
    private var eventsTask: Task<Void, Never>?
    /// Member names by id (checklist attributions, deal owners), read once per session.
    private var names: [String: String] = [:]
    private var namesLoaded = false
    /// How many members the org has (the first page holds at most 200), and the ids already asked past it.
    private var namesTotal = 0
    private var namesAsked: Set<String> = []

    private(set) lazy var settings: ProjectSettingsService = CoreProjectSettingsService(api: connection.api)

    init(connection: ServerConnection, chat: ChatClient) {
        self.connection = connection
        self.chat = chat
        core = LiaisonCore.ProjectsClient(api: connection.api)
    }

    deinit { eventsTask?.cancel() }

    private var scope: SessionScope? { connection.sessionScope.value }
    var meId: String? { scope?.userId }

    private var cache: ProjectsCache? {
        guard let scope, let store = connection.cache else { return nil }
        return ProjectsCache(cache: store, scope: scope)
    }

    func abilities() async -> ProjectsAbilities {
        guard let p = try? await core.permissions() else { return .none }
        return ProjectsAbilities(
            projectsWrite: p.projectsWrite, tasksWrite: p.tasksWrite, dealsWrite: p.dealsWrite,
            capacityRead: p.capacityRead, capacityMove: p.capacityMove, datedSheetRead: p.datedSheetRead)
    }

    // ---- realtime ------------------------------------------------------------------

    func attach(_ opened: RealtimeSession?) {
        eventsTask?.cancel()
        guard let opened else { return }
        eventsTask = Task { [weak self] in
            for await event in opened.events { self?.handle(event) }
        }
    }

    func detach() {
        eventsTask?.cancel()
        eventsTask = nil
        keys.clear()
        names = [:]
        namesLoaded = false
        namesTotal = 0
        namesAsked = []
    }

    func changes() -> AsyncStream<ProjectsChange> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<ProjectsChange>.makeStream(bufferingPolicy: .bufferingNewest(16))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { @MainActor in self?.subscribers[id] = nil }
        }
        return stream
    }

    private func handle(_ event: RealtimeEvent) {
        guard let change = LiaisonCore.ProjectChangeCompanion.shared.of(event: event) else { return }
        let mine: ProjectsChange
        switch onEnum(of: change) {
        case .projectChanged(let p): mine = .project(id: p.projectId)
        case .statuses(let s): mine = .project(id: s.projectId)
        case .taskChanged(let t): mine = .task(projectId: t.projectId, taskId: t.taskId)
        case .labels: mine = .labels
        case .reconcile: return
        case .resync: mine = .resync
        }
        for continuation in subscribers.values { continuation.yield(mine) }
    }

    /// Runs one core call, mapping its error.
    private func call<T>(_ body: () async throws -> T) async throws(CoreFailure) -> T {
        do { return try await body() } catch { throw CoreFailure.from(error) }
    }

    /// A create with its request key: kept while it may have run (no answer, 5xx, 409 running).
    private func keyed<T>(_ action: String, _ payload: String, _ body: (String) async throws -> T) async throws(CoreFailure) -> T {
        let key = keys.key(action: action, payload: payload)
        do {
            let value = try await body(key)
            keys.answered(action: action)
            return value
        } catch {
            let failure = CoreFailure.from(error)
            let answer = failure.httpAnswer
            keys.failedWith(action: action, status: Int32(answer.status), code: answer.code)
            throw failure
        }
    }

    private func loadNames() async {
        guard !namesLoaded else { return }
        namesLoaded = true
        guard let page = try? await connection.api.listMembers(q: nil, limit: KotlinInt(int: 200), ids: nil, traceId: TraceId.shared.next()) else { return }
        for case let m as ListMembersDataItem in (page.data as? [Any]) ?? [] { names[m.id] = m.name }
        namesTotal = Int((page.meta as? ListMembersMeta)?.total ?? 0)
    }

    /// The names a screen shows that the first page did not hold (an org past 200 members):
    /// asked by id, each once per session.
    private func resolveNames(_ ids: [String]) async {
        await loadNames()
        guard namesTotal > names.count else { return }
        let missing = Array(Set(ids).subtracting(names.keys).subtracting(namesAsked).subtracting([meId ?? ""]))
        guard !missing.isEmpty else { return }
        namesAsked.formUnion(missing)
        for start in stride(from: 0, to: missing.count, by: 200) {
            let chunk = Array(missing[start..<min(start + 200, missing.count)])
            guard let page = try? await connection.api.listMembers(
                q: nil, limit: KotlinInt(int: 200), ids: chunk, traceId: TraceId.shared.next()) else { continue }
            for case let m as ListMembersDataItem in (page.data as? [Any]) ?? [] { names[m.id] = m.name }
        }
    }

    // ---- directory -----------------------------------------------------------------

    func cachedProjects(archived: Bool) -> [ProjectSummary]? {
        guard let snap = cache?.home()?.value else { return nil }
        return (archived ? snap.archived : snap.projects).map(Self.summary)
    }

    func projects(archived: Bool) async throws(CoreFailure) -> [ProjectSummary] {
        let core = core
        let rows = try await call { try await core.allProjects(archived: archived ? "only" : "exclude") }
        if let cache {
            let previous = cache.home()?.value
            cache.putHome(value: ProjectsHomeSnapshot(
                projects: archived ? (previous?.projects ?? []) : rows,
                archived: archived ? rows : (previous?.archived ?? [])))
        }
        return rows.map(Self.summary)
    }

    func releases() async throws(CoreFailure) -> [ReleaseOption] {
        let core = core
        return try await call { try await core.releases() }.map { ReleaseOption(value: $0.value, count: Int($0.count)) }
    }

    func labelGroups() async throws(CoreFailure) -> [LabelGroupOption] {
        let core = core
        return try await call { try await core.labels() }.map { g in
            LabelGroupOption(id: g.id, name: g.name, values: g.values.map { LabelGroupOption.Value(id: $0.id, name: $0.name) })
        }
    }

    func filteredTasks(_ filter: ProjectsFilter) async throws(CoreFailure) -> [InvolvedTask] {
        let core = core
        let f = SwiftProjects.shared.filter(release: filter.release, labels: [:])
        let rows = try await call {
            try await core.involved(days: LiaisonCore.ProjectsClient.companion.INVOLVED_DEFAULT_DAYS, filter: f, projectId: nil)
        }
        return rows.map { t in
            InvolvedTask(
                id: t.id, projectId: t.projectId, key: t.key, title: t.title, projectName: t.projectName,
                involvement: t.involvement.summary, statusLabel: t.statusLabel, dueDate: t.dueDate,
                plannedMinutes: t.timeboxMinutes.map { Int($0.int64Value) })
        }
    }

    func createProject(name: String, description: String?, timeBudgets: Bool) async throws(CoreFailure) -> ProjectSummary {
        let core = core
        let made = try await keyed("createProject", "\(name)|\(description ?? "")|\(timeBudgets)") { key in
            try await core.createProject(name: name, description: description, timeBudgets: timeBudgets, key: key)
        }
        return Self.detail(made).summary
    }

    // ---- one project ---------------------------------------------------------------

    func cachedBoard(_ projectId: String) -> (project: ProjectDetail, tasks: [TaskRow])? {
        guard let snap = cache?.board(projectId: projectId)?.value else { return nil }
        return (Self.detail(snap.project), snap.tasks.map(Self.row))
    }

    func project(_ id: String) async throws(CoreFailure) -> ProjectDetail {
        let core = core
        do {
            return Self.detail(try await call { try await core.project(projectId: id) })
        } catch {
            if case .rejected(let status, _) = error, status == 403 || status == 404 { cache?.forgetBoard(projectId: id) }
            throw error
        }
    }

    func tasks(projectId: String, filter: BoardFilter) async throws(CoreFailure) -> [TaskRow] {
        let core = core
        let f = SwiftProjects.shared.filter(release: filter.release, labels: filter.labels)
        let rows = try await call { try await core.tasks(projectId: projectId, filter: f) }
        // Only the unfiltered board is kept offline (a filter's terms stay off the disk).
        if filter.isEmpty, let cache, let project = try? await core.project(projectId: projectId) {
            cache.putBoard(value: BoardSnapshot(project: project, tasks: rows))
        }
        return rows.map(Self.row)
    }

    func deletedTasks(projectId: String) async throws(CoreFailure) -> [TaskRow] {
        let core = core
        return try await call { try await core.trash(projectId: projectId) }.map(Self.row)
    }

    func archive(projectId: String) async throws(CoreFailure) -> ProjectDetail {
        let core = core
        return Self.detail(try await call { try await core.archive(projectId: projectId) })
    }

    func restore(projectId: String) async throws(CoreFailure) -> ProjectDetail {
        let core = core
        return Self.detail(try await call { try await core.restore(projectId: projectId) })
    }

    func updateProject(_ id: String, name: String, description: String?) async throws(CoreFailure) -> ProjectDetail {
        let api = connection.api
        let body = UpdateProjectRequest(
            checklistOnCards: nil, color: nil, companyId: nil, description: description, group: nil, icon: nil, key: nil,
            name: name, timeBudgets: nil)
        return Self.detail(try await call { try await api.updateProject(projectId: id, body: body, traceId: TraceId.shared.next()) })
    }

    func dealBoard(projectId: String) async throws(CoreFailure) -> DealBoard {
        let core = core
        let board = try await call { try await core.dealBoard(projectId: projectId) }
        await resolveNames(board.columns.flatMap { $0.deals.compactMap(\.assigneeId) })
        return dealBoard(board)
    }

    func lanes(project: ProjectDetail, tasks: [TaskRow]) -> [BoardLane] {
        guard let coreProject = project.core?.value as? CreateProjectData else { return [] }
        let byId = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return ProjectBoard.shared.lanes(project: coreProject, tasks: tasks.compactMap { $0.core?.value as? ListProjectTasksDataItemsItem })
            .map { lane in
                BoardLane(status: Self.status(lane.status), tasks: lane.tasks.compactMap { byId[$0.id] })
            }
    }

    func tree(project: ProjectDetail, tasks: [TaskRow]) -> [TaskRow] {
        guard let coreProject = project.core?.value as? CreateProjectData else { return [] }
        let byId = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return ProjectBoard.shared.tree(project: coreProject, tasks: tasks.compactMap { $0.core?.value as? ListProjectTasksDataItemsItem })
            .compactMap { row in
                guard var t = byId[row.task.id] else { return nil }
                t.depth = Int(row.depth)
                return t
            }
    }

    func moveTargets(project: ProjectDetail, task: TaskRow) -> [ProjectStatus] {
        guard let p = project.core?.value as? CreateProjectData, let t = task.core?.value as? ListProjectTasksDataItemsItem else { return [] }
        return ProjectBoard.shared.otherStatuses(project: p, task: t).map(Self.status)
    }

    func applyingMove(_ tasks: [TaskRow], taskId: String, toStatus statusId: String) -> [TaskRow] {
        let coreTasks = tasks.compactMap { $0.core?.value as? ListProjectTasksDataItemsItem }
        guard coreTasks.count == tasks.count else { return tasks }
        return ProjectBoard.shared.applyMove(tasks: coreTasks, taskId: taskId, move: ProjectBoard.shared.moveToStatus(statusId: statusId))
            .map(Self.row)
    }

    // ---- tasks ---------------------------------------------------------------------

    func cachedTask(taskId: String) -> (task: TaskDetail, project: ProjectDetail, checklist: ChecklistView?)? {
        guard let snap = cache?.task(taskId: taskId)?.value else { return nil }
        return (Self.task(snap.task), Self.detail(snap.project), snap.checklist.map { checklistView($0) })
    }

    func projectOfTask(_ taskId: String) async throws(CoreFailure) -> String {
        let core = core
        return try await call { try await core.projectOfTask(taskId: taskId) }
    }

    func task(projectId: String, taskId: String) async throws(CoreFailure) -> TaskDetail {
        let core = core
        do {
            let detail = try await call { try await core.task(projectId: projectId, taskId: taskId) }
            if let cache, let project = try? await core.project(projectId: projectId) {
                let checklist = try? await core.checklist(projectId: projectId, taskId: taskId)
                cache.putTask(value: TaskSnapshot(task: detail, project: project, checklist: checklist))
            }
            return Self.task(detail)
        } catch {
            // Gone or no longer open to them: its offline copy goes too.
            if case .rejected(let status, _) = error, status == 403 || status == 404 { cache?.forgetTask(taskId: taskId) }
            throw error
        }
    }

    func createTask(projectId: String, title: String, statusId: String?, parentTaskId: String?) async throws(CoreFailure) -> TaskRow {
        let core = core
        let made = try await keyed("createTask:\(projectId)", "\(title)|\(statusId ?? "")|\(parentTaskId ?? "")") { key in
            try await core.createTask(projectId: projectId, title: title, statusId: statusId, key: key, parentTaskId: parentTaskId)
        }
        return Self.row(made)
    }

    func move(projectId: String, taskId: String, toStatus statusId: String) async throws(CoreFailure) -> TaskRow {
        let core = core
        let move = ProjectBoard.shared.moveToStatus(statusId: statusId)
        return Self.row(try await call { try await core.move(projectId: projectId, taskId: taskId, move: move) })
    }

    func update(taskId: String, _ patch: TaskPatch) async throws(CoreFailure) -> ProjectsWriteOutcome {
        let core = core
        let edit = SwiftProjects.shared.edit(
            title: patch.title, description: patch.description, statusId: nil, priority: patch.priority?.rawValue,
            blocked: patch.blocked.map { KotlinBoolean(bool: $0) }, assigneeId: patch.assigneeId, clearAssignee: patch.unassign,
            dueDate: patch.dueDate, clearDueDate: patch.clearDueDate, release: patch.release, clearRelease: patch.clearRelease)
        // A gated edit sent again after a lost answer parks one approval, not two.
        let answer = try await keyed(ProjectsKeys.shared.update(taskId: taskId), edit.fingerprint) { key in
            try await core.update(taskId: taskId, edit: edit, key: key)
        }
        switch onEnum(of: answer) {
        case .done: return .done
        case .pending: return .pending
        }
    }

    func setField(projectId: String, taskId: String, key: String, beforeJSON: String?, valueJSON: String) async throws(CoreFailure) {
        guard let change = SwiftProjects.shared.fieldChange(key: key, beforeJson: beforeJSON, valueJson: valueJSON) else { return }
        let core = core
        _ = try await call { try await core.setField(projectId: projectId, taskId: taskId, change: change) }
    }

    func delete(projectId: String, taskId: String) async throws(CoreFailure) {
        let core = core
        try await call { try await core.delete(projectId: projectId, taskId: taskId) }
        cache?.forgetTask(taskId: taskId)
    }

    func restoreTask(projectId: String, taskId: String) async throws(CoreFailure) -> TaskRow {
        let core = core
        return Self.row(try await call { try await core.restoreTask(projectId: projectId, taskId: taskId) })
    }

    // ---- checklist -----------------------------------------------------------------

    func checklist(projectId: String, taskId: String) async throws(CoreFailure) -> ChecklistView {
        let core = core
        let read = try await call { try await core.checklist(projectId: projectId, taskId: taskId) }
        let by = Checklists.shared.items(checklist: read).flatMap { item in
            Checklists.shared.cells(checklist: read, item: item).compactMap { $0.attribution?.userId }
        }
        await resolveNames(by)
        return checklistView(read)
    }

    func addChecklistItem(projectId: String, taskId: String, title: String) async throws(CoreFailure) {
        let core = core
        // Sent again after a lost answer, the same add runs once (the server holds the key).
        _ = try await keyed(ProjectsKeys.shared.checklistAdd(taskId: taskId), ProjectsKeys.shared.checklistAddPayload(title: title)) { key in
            try await core.addChecklistItem(projectId: projectId, taskId: taskId, title: title, key: key)
        }
    }

    func setValidation(projectId: String, taskId: String, itemId: String, level: String?, state: ValidationState, note: String?) async throws(CoreFailure) {
        let core = core
        let coreState: ChecklistState = switch state {
        case .notDone: .notDone
        case .success: .success
        case .fail: .fail
        case .na: .na
        }
        // A state with a note posts the note to the discussion: once per key.
        _ = try await keyed(
            ProjectsKeys.shared.checklistState(itemId: itemId, levelId: level),
            ProjectsKeys.shared.checklistStatePayload(state: coreState, note: note)
        ) { key in
            try await core.setValidation(projectId: projectId, taskId: taskId, itemId: itemId, levelId: level, state: coreState, note: note, key: key)
        }
    }

    func removeChecklistItem(projectId: String, taskId: String, itemId: String) async throws(CoreFailure) {
        let core = core
        try await call { try await core.removeChecklistItem(projectId: projectId, taskId: taskId, itemId: itemId) }
    }

    // ---- deals, capacity, timesheet, reconcile ---------------------------------------

    func moveDeal(projectId: String, taskId: String, toStatus statusId: String) async throws(CoreFailure) {
        _ = try await move(projectId: projectId, taskId: taskId, toStatus: statusId)
    }

    func setLostReason(taskId: String, reason: String) async throws(CoreFailure) -> ProjectsWriteOutcome {
        let core = core
        let answer = try await keyed(ProjectsKeys.shared.lostReason(taskId: taskId), ProjectsKeys.shared.lostReasonPayload(reason: reason)) { key in
            try await core.setLostReason(taskId: taskId, reason: reason, key: key)
        }
        switch onEnum(of: answer) {
        case .saved: return .done
        case .pending: return .pending
        // The tool kept no reason (the deal is not lost): never said as saved.
        case .notSaved: return .notSaved
        }
    }

    private func week(_ next: Bool) -> String {
        // The ISO week of today's civil date, read in the Gregorian calendar whatever the
        // device's calendar is (a Buddhist or Japanese year would name the wrong week).
        let c = ProjectDates.gregorian.dateComponents([.year, .month, .day], from: Date())
        let day = CivilDay(year: Int32(c.year ?? 1970), month: Int32(c.month ?? 1), day: Int32(c.day ?? 1))
        return next ? ProjectCalendar.shared.nextIsoWeek(day: day) : ProjectCalendar.shared.isoWeek(day: day)
    }

    func capacity(nextWeek: Bool) async throws(CoreFailure) -> CapacityWeek {
        let core = core
        let w = week(nextWeek)
        let c = try await call { try await core.capacity(week: w, taskId: nil) }
        return CapacityWeek(
            plannedMinutes: Int(c.plannedMinutes), availableMinutes: Int(c.availableMinutes),
            people: c.people.map { p in
                CapacityPerson(
                    id: p.userId, name: p.name, plannedMinutes: Int(p.plannedMinutes), availableMinutes: Int(p.availableMinutes),
                    note: p.note, tasks: p.tasks.map(Self.capacityTask))
            },
            left: c.left.map(Self.capacityTask), covers: c.covers, isEmpty: c.isEmpty)
    }

    func candidates(taskId: String, nextWeek: Bool) async throws(CoreFailure) -> [CapacityCandidate] {
        let core = core
        let w = week(nextWeek)
        let c = try await call { try await core.capacity(week: w, taskId: taskId) }
        return (c.candidates ?? []).map { CapacityCandidate(id: $0.userId, name: $0.name, freeMinutes: Int($0.freeMinutes)) }
    }

    func capacityMove(taskId: String, toPerson personId: String?) async throws(CoreFailure) -> CapacityMoveResult {
        let core = core
        let m = try await call { try await core.capacityMove(taskId: taskId, toUserId: personId) }
        return CapacityMoveResult(
            taskId: m.task.id, taskTitle: m.task.title, toName: m.to?.name, told: m.told, fromPersonId: m.undoTo)
    }

    func automations(projectId: String) async throws(CoreFailure) -> [ListRoutinesDataItem] {
        let api = connection.api
        let mine = try await call { try await api.listRoutines(visibility: "mine", ownerAgentId: nil, includeLastRun: "1", traceId: TraceId.shared.next()) }
        let shared = try await call { try await api.listRoutines(visibility: "shared", ownerAgentId: nil, includeLastRun: "1", traceId: TraceId.shared.next()) }
        return ProjectAutomations.shared.forProject(mine: mine, shared: shared, projectId: projectId)
    }

    func automationTemplates() async throws(CoreFailure) -> [ListRoutineTemplatesDataItem] {
        let api = connection.api
        let all = try await call { try await api.listRoutineTemplates(traceId: TraceId.shared.next()) }
        return ProjectAutomations.shared.templates(all: all)
    }

    func setAutomationEnabled(id: String, on: Bool) async throws(CoreFailure) -> Bool {
        let api = connection.api
        let body = ProjectAutomations.shared.enabledRequest(on: on)
        let saved = try await call { try await api.updateRoutine(id: id, body: body, traceId: TraceId.shared.next()) }
        return saved.enabled
    }

    func createAutomation(_ draft: AutomationDraft) async throws(CoreFailure) {
        let api = connection.api
        let request = ProjectAutomations.shared.request(d: draft)
        _ = try await keyed("automation", draft.name) { key in
            try await api.createRoutine(body: request, idempotencyKey: key, traceId: TraceId.shared.next())
        }
    }

    func timesheet(projectId: String, month: String) async throws(CoreFailure) -> Timesheet {
        let core = core
        let t = try await call { try await core.timesheet(projectId: projectId, month: month) }
        return Timesheet(
            lines: t.lines.map { l in
                TimesheetLine(
                    id: l.entryId, date: ProjectDates.day(l.date) ?? l.date, person: l.person,
                    task: [l.taskKey, l.task].compactMap { $0 }.joined(separator: " "), hours: l.hours)
            },
            total: t.total, partial: t.partial, coverage: t.coverageLine, message: t.message, note: t.note)
    }

    func exportTimesheet(projectId: String, month: String, format: TimesheetFormat, acceptPartial: Bool) async throws(CoreFailure) -> TimesheetExportResult {
        let core = core
        let answer = try await call {
            try await core.exportTimesheet(projectId: projectId, month: month, format: format.rawValue, acceptPartial: acceptPartial)
        }
        switch onEnum(of: answer) {
        case .needsConfirm(let n): return .needsConfirm(coverage: n.coverageLine)
        case .file(let f): return .file(try await chat.downloadURL(fileId: f.fileId, thumbnail: false))
        }
    }

    func reconcile(id: String) async throws(CoreFailure) -> ReconcileCard {
        let core = core
        let c = try await call { try await core.reconcile(reconciliationId: id) }
        return ReconcileCard(
            title: c.title, sub: c.sub, cover: c.cover, noticeTitle: c.notice?.title.nonEmpty, noticeText: c.notice?.text.nonEmpty,
            groups: c.groups.map { g in
                ReconcileCard.Group(label: g.label, rows: g.rows.map {
                    ReconcileCard.Row(id: $0.id, name: $0.name, why: $0.why, planned: $0.planned, real: $0.real, bill: $0.bill)
                })
            },
            notes: c.notes.map(\.text), foot: c.foot)
    }

    // ---- mapping -------------------------------------------------------------------

    static func summary(_ p: ListProjectsDataItemsItem) -> ProjectSummary {
        ProjectSummary(
            id: p.id, key: p.key, name: p.name, description: p.description_, icon: p.icon, color: p.color,
            owner: ProjectPerson(id: p.owner.id, name: p.owner.name), taskCount: Int(p.taskCount),
            updatedAt: ProjectDates.parse(p.updatedAt), archived: p.archivedAt != nil)
    }

    static func status(_ s: CreateProjectDataStatusesItem) -> ProjectStatus {
        ProjectStatus(id: s.id, label: s.label, terminal: s.terminal, color: s.color)
    }

    static func detail(_ p: CreateProjectData) -> ProjectDetail {
        ProjectDetail(
            id: p.id, key: p.key, name: p.name, description: p.description_, icon: p.icon, color: p.color,
            owner: ProjectPerson(id: p.owner.id, name: p.owner.name),
            statuses: ProjectBoard.shared.statuses(project: p).map(status),
            fields: p.fields.map { f in
                ProjectField(
                    key: f.key, label: f.label, type: f.type.wire, required: f.required?.boolValue ?? false,
                    choices: f.choices ?? [], currency: f.currency)
            },
            validationLevels: p.validationLevels.map { ValidationLevel(id: $0.id, name: $0.name) },
            isPipeline: p.kind == .pipeline, timeBudgets: p.timeBudgets?.boolValue ?? false,
            checklistOnCards: p.checklistOnCards, archived: p.archivedAt != nil, taskCount: Int(p.taskCount),
            core: CoreRef(p))
    }

    static func row(_ t: ListProjectTasksDataItemsItem) -> TaskRow {
        TaskRow(
            id: t.id, projectId: t.projectId, key: t.key, title: t.title, statusId: t.statusId, parentTaskId: t.parentTaskId,
            depth: Int(t.depth), childCount: Int(t.childCount), position: t.position,
            assignee: t.assignee.map { ProjectPerson(id: $0.id, name: $0.name) }, dueDate: t.dueDate,
            priority: TaskPriority(rawValue: t.priority) ?? .normal, release: SwiftProjects.shared.releaseOf(task: t), blocked: t.blocked,
            labels: t.labels.map(label), checklist: t.checklist.map(summary), threadId: t.threadId,
            updatedAt: ProjectDates.parse(t.updatedAt), core: CoreRef(t))
    }

    static func label(_ l: ListProjectTasksDataItemsItemLabelsItem) -> TaskLabel {
        TaskLabel(
            groupId: l.groupId, groupName: l.groupName, valueId: l.valueId, valueName: l.valueName,
            archived: l.archived || l.groupArchived, inheritedFromKey: l.inheritedFromKey)
    }

    static func summary(_ c: ListProjectTasksDataItemsItemChecklist) -> ChecklistSummary {
        ChecklistSummary(total: Int(c.total), complete: Int(c.complete), failing: Int(c.failing))
    }

    static func task(_ t: GetTaskData) -> TaskDetail {
        let row = TaskRow(
            id: t.id, projectId: t.projectId, key: t.key, title: t.title, statusId: t.statusId, parentTaskId: t.parentTaskId,
            depth: Int(t.depth), childCount: Int(t.childCount), position: t.position,
            assignee: t.assignee.map { ProjectPerson(id: $0.id, name: $0.name) }, dueDate: t.dueDate,
            priority: TaskPriority(rawValue: t.priority) ?? .normal, release: SwiftProjects.shared.releaseOfDetail(task: t), blocked: t.blocked,
            labels: t.labels.map(label), checklist: summary(t.checklist), threadId: t.threadId,
            updatedAt: ProjectDates.parse(t.updatedAt))
        return TaskDetail(
            row: row, description: t.description_, createdByName: t.createdByName, createdByAgent: t.createdByAgentLabel,
            createdAt: ProjectDates.parse(t.createdAt), fieldValues: SwiftProjects.shared.fieldTexts(task: t),
            fieldJSON: SwiftProjects.shared.fieldJson(task: t),
            timeboxMinutes: t.timeboxMinutes.map { Int($0.int64Value) },
            transitions: t.transitions.map { tr in
                let actor: TransitionActor = switch tr.actorType {
                case .agent: .agent(name: tr.actorName)
                case .routine: .routine
                case .system: .system
                default: .person(name: tr.actorName)
                }
                return TaskTransition(
                    id: tr.id, fromLabel: tr.fromStatusId == nil ? nil : (tr.fromStatusLabel ?? ""),
                    toLabel: tr.toStatusLabel, actor: actor, at: ProjectDates.parse(tr.at))
            })
    }

    func checklistView(_ c: GetTaskChecklistData) -> ChecklistView {
        let me = meId
        let items = Checklists.shared.items(checklist: c).map { item in
            var records: [String: ValidationRecord] = [:]
            for cell in Checklists.shared.cells(checklist: c, item: item) {
                guard let a = cell.attribution else { continue }
                let state: ValidationState = switch cell.state {
                case .success: .success
                case .fail: .fail
                case .na: .na
                default: .notDone
                }
                let name = a.userId == me ? String(localized: "projects.checklist.detail.you") : names[a.userId]
                records[cell.level.id] = ValidationRecord(state: state, byName: name, viaAgent: a.byAgent, at: ProjectDates.parse(a.at))
            }
            return ChecklistItem(id: item.id, title: item.title, details: item.details, checked: item.checked, validations: records)
        }
        return ChecklistView(
            levels: c.levels.map { ValidationLevel(id: $0.id, name: $0.name) }, items: items,
            summary: ChecklistSummary(total: Int(c.status.total), complete: Int(c.status.complete), failing: Int(c.status.failing)))
    }

    static func capacityTask(_ t: LiaisonCore.CapacityTask) -> CapacityTask {
        CapacityTask(id: t.id, key: t.key, title: t.title, minutes: Int(t.minutes))
    }

    private func dealBoard(_ b: GetDealBoardData) -> DealBoard {
        let columns = b.columns.map { c in
            DealColumn(
                statusId: c.statusId, label: c.label, outcome: c.dealOutcome?.wire,
                count: Int(c.count),
                deals: c.deals.map { d in
                    let amount = Deals.shared.amount(board: b, deal: d)
                    var text: String?
                    if case .of(let a) = onEnum(of: amount) { text = Self.money(a.minor, a.currency, period: a.period) }
                    let outcome = Deals.shared.outcome(column: c, deal: d)
                    return DealCard(
                        taskId: d.taskId, key: d.key, title: d.title, amount: text,
                        amountHidden: amount is DealAmountNeedsAccess, owner: d.assigneeId.flatMap { names[$0] },
                        nextStep: d.nextStep, quietDays: d.quietDays.map { Int($0.int64Value) },
                        closedAt: outcome.flatMap { ProjectDates.parse($0.second as? String) })
                })
        }
        let totals = Deals.shared.openTotals(board: b)
        let sums = (totals.second as? [CurrencySum]) ?? []
        let amount = sums.isEmpty ? nil : sums.map { Self.money($0.minor, $0.currency, period: "once") }.joined(separator: " + ")
        return DealBoard(columns: columns, openCount: totals.first?.intValue ?? 0, openAmount: amount)
    }

    /// An amount in minor units as money, "per month" / "per year" for a recurring one.
    static func money(_ minor: Int64, _ currency: String, period: String) -> String {
        let amount = (Decimal(minor) / 100).formatted(.currency(code: currency))
        switch period {
        case "month": return String(format: String(localized: "projects.deals.perMonth"), amount)
        case "year": return String(format: String(localized: "projects.deals.perYear"), amount)
        default: return amount
        }
    }
}

private extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}
