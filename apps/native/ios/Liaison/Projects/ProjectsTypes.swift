// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation

/// The core object a Swift value was read from (the live client hands it back to the core's
/// board and move functions). Never part of a value's equality: two reads of one task with the
/// same fields are the same row.
final class CoreRef: Hashable, @unchecked Sendable {
    let value: AnyObject
    init(_ value: AnyObject) { self.value = value }
    static func == (lhs: CoreRef, rhs: CoreRef) -> Bool { true }
    func hash(into hasher: inout Hasher) {}
}

// Projects as the screens see them: Swift values only. The live client maps the Kotlin core's
// projects client onto them (parsing, board lanes, move rules and reconcile live in the core);
// tests and the UI-test build use StubProjectsClient.

/// A person as the projects API names them (owner, assignee).
struct ProjectPerson: Hashable, Identifiable, Sendable {
    let id: String
    var name: String
}

/// One row of the projects directory (`GET /api/projects`).
struct ProjectSummary: Hashable, Identifiable, Sendable {
    let id: String
    var key: String
    var name: String
    var description: String?
    var icon: String?
    var color: String?
    var owner: ProjectPerson?
    var taskCount: Int
    var updatedAt: Date?
    var archived: Bool
    /// Open attention items on the project (0 when none or unknown).
    var attentionCount: Int = 0
}

/// One column of a project's board.
struct ProjectStatus: Hashable, Identifiable, Sendable {
    let id: String
    var label: String
    var terminal: Bool
    var color: String?
}

/// A typed field every task of the project carries.
struct ProjectField: Hashable, Identifiable, Sendable {
    let key: String
    var label: String
    /// The wire type: text, number, money, date, select, multiselect, checkbox, url, ...
    var type: String
    var required: Bool
    var choices: [String]
    var currency: String?
    var id: String { key }
}

/// A checklist validation level ("QA", "Product").
struct ValidationLevel: Hashable, Identifiable, Sendable {
    let id: String
    var name: String
}

/// One project (`GET /api/projects/:id`).
struct ProjectDetail: Hashable, Identifiable, Sendable {
    let id: String
    var key: String
    var name: String
    var description: String?
    var icon: String?
    var color: String?
    var owner: ProjectPerson?
    var statuses: [ProjectStatus]
    var fields: [ProjectField]
    var validationLevels: [ValidationLevel]
    var isPipeline: Bool
    var timeBudgets: Bool
    var checklistOnCards: Bool
    var archived: Bool
    var taskCount: Int
    var core: CoreRef? = nil

    var summary: ProjectSummary {
        ProjectSummary(
            id: id, key: key, name: name, description: description, icon: icon, color: color, owner: owner,
            taskCount: taskCount, updatedAt: nil, archived: archived)
    }
}

/// A label value on a task ("Area: Billing").
struct TaskLabel: Hashable, Identifiable, Sendable {
    let groupId: String
    var groupName: String
    let valueId: String
    var valueName: String
    var archived: Bool
    var inheritedFromKey: String?
    var id: String { "\(groupId):\(valueId)" }
}

/// The per-task checklist summary the board shows ("3/5 complete", "1 failing").
struct ChecklistSummary: Hashable, Sendable {
    var total: Int
    var complete: Int
    var failing: Int
}

enum TaskPriority: String, CaseIterable, Hashable, Sendable {
    case low, normal, high, urgent

    var label: String {
        switch self {
        case .low: String(localized: "projects.priorityLevel.low")
        case .normal: String(localized: "projects.priorityLevel.normal")
        case .high: String(localized: "projects.priorityLevel.high")
        case .urgent: String(localized: "projects.priorityLevel.urgent")
        }
    }
}

/// One task as a board card or list row.
struct TaskRow: Hashable, Identifiable, Sendable {
    let id: String
    let projectId: String
    var key: String?
    var title: String
    var statusId: String
    var parentTaskId: String?
    var depth: Int
    var childCount: Int
    var position: Double
    var assignee: ProjectPerson?
    var dueDate: String?
    var priority: TaskPriority
    var release: String?
    var blocked: Bool
    var labels: [TaskLabel]
    var checklist: ChecklistSummary?
    var threadId: String?
    var updatedAt: Date?
    var core: CoreRef? = nil
}

/// Who changed a task's status (charter: an agent by its name, "a routine", "Liaison").
enum TransitionActor: Hashable, Sendable {
    case person(name: String?)
    case agent(name: String?)
    case routine
    case system

    var display: String {
        switch self {
        case .person(let name): name ?? String(localized: "kernel.deletedUser")
        case .agent(let name): name.map(DisplayName.of) ?? String(localized: "projects.statusHistory.byAgent")
        case .routine: String(localized: "projects.statusHistory.byRoutine")
        case .system: String(localized: "projects.statusHistory.bySystem")
        }
    }
}

struct TaskTransition: Hashable, Identifiable, Sendable {
    let id: String
    var fromLabel: String?
    var toLabel: String?
    var actor: TransitionActor
    var at: Date?
}

/// One task with everything its screen shows (`GET .../tasks/:id`).
struct TaskDetail: Hashable, Identifiable, Sendable {
    var row: TaskRow
    var description: String?
    var createdByName: String?
    /// Set when an agent created it: its display name ("Claire's agent").
    var createdByAgent: String?
    var createdAt: Date?
    /// Field key to its value as text ("" or nil: not set).
    var fieldValues: [String: String]
    /// Field key to its value as JSON text (what a field's editor starts from).
    var fieldJSON: [String: String] = [:]
    var timeboxMinutes: Int?
    var transitions: [TaskTransition]
    var id: String { row.id }
}

/// A checklist item's state for one validation level.
enum ValidationState: String, CaseIterable, Hashable, Sendable {
    case notDone = "not_done", success, fail, na

    var label: String {
        switch self {
        case .notDone: String(localized: "projects.checklist.detail.state.notDone")
        case .success: String(localized: "projects.checklist.detail.state.success")
        case .fail: String(localized: "projects.checklist.detail.state.fail")
        case .na: String(localized: "projects.checklist.detail.state.na")
        }
    }
}

struct ValidationRecord: Hashable, Sendable {
    var state: ValidationState
    /// Who set it, as a name ("you" resolved by the client).
    var byName: String?
    var viaAgent: Bool
    var at: Date?
}

struct ChecklistItem: Hashable, Identifiable, Sendable {
    let id: String
    var title: String
    var details: String?
    var checked: Bool
    /// Level id to its record (absent: not done).
    var validations: [String: ValidationRecord]
}

struct ChecklistView: Hashable, Sendable {
    var levels: [ValidationLevel]
    var items: [ChecklistItem]
    var summary: ChecklistSummary
}

/// A cross-project task the home filters list (involved, assigned to me, a release).
struct InvolvedTask: Hashable, Identifiable, Sendable {
    let id: String
    let projectId: String
    var key: String?
    var title: String
    var projectName: String
    var involvement: String
    var statusLabel: String?
    var dueDate: String?
    var plannedMinutes: Int?
}

struct ReleaseOption: Hashable, Identifiable, Sendable {
    let value: String
    var count: Int
    var id: String { value }
}

/// The home's cross-project filters (charter: involvement and release): the tasks the
/// person was recently involved in, narrowed to a release.
struct ProjectsFilter: Hashable, Sendable {
    var involved = false
    var release: String?
    var isActive: Bool { involved || release != nil }
}

/// A pipeline's deal board (`GET .../deals/board`).
struct DealCard: Hashable, Identifiable, Sendable {
    let taskId: String
    var key: String
    var title: String
    /// Formatted amount; nil with `amountHidden` false = no amount.
    var amount: String?
    var amountHidden: Bool
    var owner: String?
    var nextStep: String?
    var quietDays: Int?
    var closedAt: Date?
    var id: String { taskId }
}

struct DealColumn: Hashable, Identifiable, Sendable {
    let statusId: String
    var label: String
    var outcome: String?
    var count: Int
    var deals: [DealCard]
    var id: String { statusId }
}

struct DealBoard: Hashable, Sendable {
    var columns: [DealColumn]
    var openCount: Int
    var openAmount: String?
}

/// What a write answered: done, or held for a person's approval.
enum ProjectsWriteOutcome: Hashable, Sendable {
    case done
    case pending
    /// The server answered but kept nothing (a lost reason on a deal that is not lost).
    case notSaved
}

/// Realtime changes the screens fold in.
enum ProjectsChange: Hashable, Sendable {
    /// A project (or its statuses) changed; nil: some project.
    case project(id: String?)
    /// A task (or its deal, or its checklist) changed; `projectId` when the event names it.
    case task(projectId: String?, taskId: String)
    case labels
    case resync

    /// Whether a screen showing `projectId` (nil: the home) refetches.
    func concerns(projectId: String?) -> Bool {
        switch self {
        case .resync, .labels: true
        case .project(let id): projectId == nil || id == nil || id == projectId
        case .task(let pid, _): projectId == nil || pid == nil || pid == projectId
        }
    }

    /// Whether the task screen showing `taskId` refetches.
    func concerns(taskId: String, projectId: String?) -> Bool {
        switch self {
        case .resync, .labels: true
        case .task(_, let id): id == taskId
        case .project(let id): id == nil || id == projectId
        }
    }
}

/// What the signed-in person may do (scopes from the token; the server still decides).
struct ProjectsAbilities: Hashable, Sendable {
    var projectsWrite = false
    var tasksWrite = false
    var dealsWrite = false
    var capacityRead = false
    var capacityMove = false
    var datedSheetRead = false
    static let none = ProjectsAbilities()
}

/// Dates on the wire.
enum ProjectDates {
    /// The calendar of every date key sent to the server ("2026-12", ISO weeks): Gregorian, in
    /// the device's time zone, whatever calendar the device shows (Buddhist, Japanese, ...).
    static var gregorian: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = .autoupdatingCurrent
        return c
    }

    static func parse(_ text: String?) -> Date? {
        guard let text, !text.isEmpty else { return nil }
        return ISO8601.parse(text)
    }

    /// A due date (`YYYY-MM-DD`) as the reader's medium date, in UTC so it never shifts a day.
    static func day(_ text: String?) -> String? {
        guard let text, text.count >= 10 else { return nil }
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        guard let date = f.date(from: String(text.prefix(10))) else { return nil }
        let out = DateFormatter()
        out.timeZone = TimeZone(identifier: "UTC")
        out.dateStyle = .medium
        return out.string(from: date)
    }

    /// A due date (`YYYY-MM-DD`) before today, on a task not done: the only due date drawn red.
    static func isOverdue(_ text: String?, done: Bool, now: Date = Date()) -> Bool {
        guard !done, let text, text.count >= 10 else { return false }
        let today = gregorian.dateComponents([.year, .month, .day], from: now)
        let key = String(format: "%04ld-%02ld-%02ld", today.year ?? 0, today.month ?? 0, today.day ?? 0)
        return String(text.prefix(10)) < key
    }
}
