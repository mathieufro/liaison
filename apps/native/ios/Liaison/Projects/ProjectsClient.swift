// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Projects for the screens (P4 T4.6): the live client sits on the Kotlin core's
/// `ProjectsClient` (`/api/projects/*` and `/api/app-tools/projects/*`), its board and list
/// layout (`ProjectBoard`), checklist and deal readings, realtime changes and offline copies;
/// StubProjectsClient stands in for tests and the UI-test build. Creates carry a request key
/// kept until they have an answer.
@MainActor
protocol ProjectsClient: AnyObject {
    func abilities() async -> ProjectsAbilities
    /// A project's statuses and fields as the settings screens edit them.
    var settings: ProjectSettingsService { get }
    /// The signed-in person's user id (Assign to me).
    var meId: String? { get }

    // ---- directory -----------------------------------------------------------------
    func cachedProjects(archived: Bool) -> [ProjectSummary]?
    /// Every page, followed to the end.
    func projects(archived: Bool) async throws(CoreFailure) -> [ProjectSummary]
    func releases() async throws(CoreFailure) -> [ReleaseOption]
    /// The org's label groups (the label filter).
    func labelGroups() async throws(CoreFailure) -> [LabelGroupOption]
    /// The cross-project task list of the home filters.
    func filteredTasks(_ filter: ProjectsFilter) async throws(CoreFailure) -> [InvolvedTask]
    func createProject(name: String, description: String?, timeBudgets: Bool) async throws(CoreFailure) -> ProjectSummary

    // ---- one project ---------------------------------------------------------------
    func cachedBoard(_ projectId: String) -> (project: ProjectDetail, tasks: [TaskRow])?
    func project(_ id: String) async throws(CoreFailure) -> ProjectDetail
    /// The live tasks the filter keeps (the server filters by release and labels).
    func tasks(projectId: String, filter: BoardFilter) async throws(CoreFailure) -> [TaskRow]
    func deletedTasks(projectId: String) async throws(CoreFailure) -> [TaskRow]
    func archive(projectId: String) async throws(CoreFailure) -> ProjectDetail
    func restore(projectId: String) async throws(CoreFailure) -> ProjectDetail
    func updateProject(_ id: String, name: String, description: String?) async throws(CoreFailure) -> ProjectDetail
    func dealBoard(projectId: String) async throws(CoreFailure) -> DealBoard

    /// The board's lanes (one per status, in board order, top-level tasks), from the core.
    func lanes(project: ProjectDetail, tasks: [TaskRow]) -> [BoardLane]
    /// The list view: every task as a tree, subtasks under their parent, from the core.
    func tree(project: ProjectDetail, tasks: [TaskRow]) -> [TaskRow]
    /// The statuses "Move to…" lists for a task (the core's `otherStatuses`).
    func moveTargets(project: ProjectDetail, task: TaskRow) -> [ProjectStatus]
    /// The tasks once a move to `statusId` lands (the core's optimistic placement).
    func applyingMove(_ tasks: [TaskRow], taskId: String, toStatus statusId: String) -> [TaskRow]

    // ---- tasks ---------------------------------------------------------------------
    func cachedTask(taskId: String) -> (task: TaskDetail, project: ProjectDetail, checklist: ChecklistView?)?
    /// A task found by id alone (a link or a push): its project.
    func projectOfTask(_ taskId: String) async throws(CoreFailure) -> String
    func task(projectId: String, taskId: String) async throws(CoreFailure) -> TaskDetail
    func createTask(projectId: String, title: String, statusId: String?, parentTaskId: String?) async throws(CoreFailure) -> TaskRow
    func move(projectId: String, taskId: String, toStatus statusId: String) async throws(CoreFailure) -> TaskRow
    func update(taskId: String, _ patch: TaskPatch) async throws(CoreFailure) -> ProjectsWriteOutcome
    /// One task field set (web TaskFieldsSection): only [key] is sent, nothing when it holds the value already.
    func setField(projectId: String, taskId: String, key: String, beforeJSON: String?, valueJSON: String) async throws(CoreFailure)
    func delete(projectId: String, taskId: String) async throws(CoreFailure)
    func restoreTask(projectId: String, taskId: String) async throws(CoreFailure) -> TaskRow

    // ---- checklist -----------------------------------------------------------------
    func checklist(projectId: String, taskId: String) async throws(CoreFailure) -> ChecklistView
    func addChecklistItem(projectId: String, taskId: String, title: String) async throws(CoreFailure)
    /// Sets one item's state (a level, or plain checked without levels); Fail needs its note.
    func setValidation(projectId: String, taskId: String, itemId: String, level: String?, state: ValidationState, note: String?) async throws(CoreFailure)
    func removeChecklistItem(projectId: String, taskId: String, itemId: String) async throws(CoreFailure)

    // ---- deals, capacity, timesheet, reconcile ---------------------------------------
    func moveDeal(projectId: String, taskId: String, toStatus statusId: String) async throws(CoreFailure)
    func setLostReason(taskId: String, reason: String) async throws(CoreFailure) -> ProjectsWriteOutcome
    func capacity(nextWeek: Bool) async throws(CoreFailure) -> CapacityWeek
    func candidates(taskId: String, nextWeek: Bool) async throws(CoreFailure) -> [CapacityCandidate]
    /// "Move to {name}", or its Undo (`personId` nil: unassigned again). Immediate.
    func capacityMove(taskId: String, toPerson personId: String?) async throws(CoreFailure) -> CapacityMoveResult
    func timesheet(projectId: String, month: String) async throws(CoreFailure) -> Timesheet

    // ---- automations (app-tab:projects:automations) ----------------------------------
    /// The project's automations: own or shared routines whose event filter names it, with their last run.
    func automations(projectId: String) async throws(CoreFailure) -> [ListRoutinesDataItem]
    /// The projects app's flow templates ("New automation").
    func automationTemplates() async throws(CoreFailure) -> [ListRoutineTemplatesDataItem]
    /// On or off; answers the state the server kept.
    func setAutomationEnabled(id: String, on: Bool) async throws(CoreFailure) -> Bool
    /// Creates the routine through the routines create path (its approval rules apply).
    func createAutomation(_ draft: AutomationDraft) async throws(CoreFailure)
    /// Exports the month; a partial month first answers `.needsConfirm`. The file is downloaded
    /// through the files route (bearer only to the server) for preview and share.
    func exportTimesheet(projectId: String, month: String, format: TimesheetFormat, acceptPartial: Bool) async throws(CoreFailure) -> TimesheetExportResult
    func reconcile(id: String) async throws(CoreFailure) -> ReconcileCard

    func changes() -> AsyncStream<ProjectsChange>
}

/// A task edit (nil leaves a field as it is; `clear*` empties it).
struct TaskPatch: Hashable, Sendable {
    var title: String?
    var description: String?
    var assigneeId: String?
    var unassign = false
    var dueDate: String?
    var clearDueDate = false
    var priority: TaskPriority?
    var release: String?
    var clearRelease = false
    var blocked: Bool?
}

/// A board's filters (release, one value per label group), applied by the server.
struct BoardFilter: Hashable, Sendable {
    var release: String?
    /// Label group id to value id.
    var labels: [String: String] = [:]
    var isEmpty: Bool { release == nil && labels.isEmpty }
}

struct LabelGroupOption: Hashable, Identifiable, Sendable {
    struct Value: Hashable, Identifiable, Sendable {
        let id: String
        var name: String
    }
    let id: String
    var name: String
    var values: [Value]
}

/// One status lane of a board: its tasks (top-level cards, in board order).
struct BoardLane: Hashable, Identifiable, Sendable {
    let status: ProjectStatus
    var tasks: [TaskRow]
    var id: String { status.id }
}

// ---- capacity, timesheet, reconcile --------------------------------------------------

struct CapacityTask: Hashable, Identifiable, Sendable {
    let id: String
    var key: String?
    var title: String
    var minutes: Int
}

struct CapacityPerson: Hashable, Identifiable, Sendable {
    let id: String
    var name: String
    var plannedMinutes: Int
    var availableMinutes: Int
    var note: String?
    var tasks: [CapacityTask]
}

struct CapacityWeek: Hashable, Sendable {
    var plannedMinutes: Int
    var availableMinutes: Int
    var people: [CapacityPerson]
    /// Tasks assigned to people who have left.
    var left: [CapacityTask]
    /// The server's words on where planned time comes from.
    var covers: String
    var isEmpty: Bool
}

struct CapacityCandidate: Hashable, Identifiable, Sendable {
    let id: String
    var name: String
    var freeMinutes: Int
}

struct CapacityMoveResult: Hashable, Sendable {
    var taskId: String
    var taskTitle: String
    var toName: String?
    /// Who was told, by name.
    var told: [String]
    /// Whoever had it (nil: unassigned), for Undo.
    var fromPersonId: String?
}

struct TimesheetLine: Hashable, Identifiable, Sendable {
    let id: String
    var date: String
    var person: String
    var task: String
    var hours: String
}

struct Timesheet: Hashable, Sendable {
    var lines: [TimesheetLine]
    var total: String
    var partial: Bool
    var coverage: String
    /// The server's line on why there is no sheet (no access, dated hours off, planning off).
    var message: String
    var note: String
}

enum TimesheetFormat: String, Sendable { case pdf, csv }

enum TimesheetExportResult: Hashable, Sendable {
    case needsConfirm(coverage: String)
    case file(URL)
}

/// A planned vs done card as the server words it (`reconcile_get`).
struct ReconcileCard: Hashable, Sendable {
    struct Row: Hashable, Identifiable, Sendable {
        let id: String
        var name: String
        var why: String?
        var planned: String?
        var real: String?
        var bill: String?
    }
    struct Group: Hashable, Identifiable, Sendable {
        var label: String
        var rows: [Row]
        var id: String { label }
    }
    var title: String
    var sub: String?
    var cover: String?
    var noticeTitle: String?
    var noticeText: String?
    var groups: [Group]
    var notes: [String]
    var foot: String?
}
