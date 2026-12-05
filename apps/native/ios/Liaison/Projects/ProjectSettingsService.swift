// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// A project's statuses and fields as the settings screens edit them: the core's
/// [ProjectSettingsClient] on a server, or a stand-in. Every status edit answers the
/// statuses in board order.
@MainActor
protocol ProjectSettingsService: AnyObject {
    func statuses(_ projectId: String) async throws(CoreFailure) -> [EditableStatus]
    func add(_ projectId: String, label: String) async throws(CoreFailure) -> [EditableStatus]
    func relabel(_ projectId: String, statusId: String, label: String) async throws(CoreFailure) -> [EditableStatus]
    func setTerminal(_ projectId: String, statusId: String, terminal: Bool) async throws(CoreFailure) -> [EditableStatus]
    func move(_ projectId: String, current: [EditableStatus], statusId: String, by: Int) async throws(CoreFailure) -> [EditableStatus]
    /// Nil: deleted. Otherwise tasks still use it: the statuses they can move to.
    func delete(_ projectId: String, current: [EditableStatus], statusId: String) async throws(CoreFailure) -> [EditableStatus]?
    func moveTasksAndDelete(_ projectId: String, statusId: String, targetId: String) async throws(CoreFailure)
    func fields(_ projectId: String) async throws(CoreFailure) -> [FieldSummary]
}

@MainActor
final class CoreProjectSettingsService: ProjectSettingsService {
    private let client: ProjectSettingsClient

    init(api: LiaisonApi) { client = ProjectSettingsClient(api: api) }

    private func call<T>(_ body: () async throws -> T) async throws(CoreFailure) -> T {
        do { return try await body() } catch { throw CoreFailure.from(error) }
    }

    func statuses(_ projectId: String) async throws(CoreFailure) -> [EditableStatus] {
        let c = client
        return try await call { try await c.statuses(projectId: projectId) }
    }

    func add(_ projectId: String, label: String) async throws(CoreFailure) -> [EditableStatus] {
        let c = client
        return try await call { try await c.add(projectId: projectId, label: label) }
    }

    func relabel(_ projectId: String, statusId: String, label: String) async throws(CoreFailure) -> [EditableStatus] {
        let c = client
        return try await call { try await c.relabel(projectId: projectId, statusId: statusId, label: label) }
    }

    func setTerminal(_ projectId: String, statusId: String, terminal: Bool) async throws(CoreFailure) -> [EditableStatus] {
        let c = client
        return try await call { try await c.setTerminal(projectId: projectId, statusId: statusId, terminal: terminal) }
    }

    func move(_ projectId: String, current: [EditableStatus], statusId: String, by: Int) async throws(CoreFailure) -> [EditableStatus] {
        let c = client
        let order = current.map(\.id)
        let moved = try await call { try await c.move(projectId: projectId, order: order, statusId: statusId, by: Int32(by)) }
        return moved ?? current
    }

    func delete(_ projectId: String, current: [EditableStatus], statusId: String) async throws(CoreFailure) -> [EditableStatus]? {
        let c = client
        let answer = try await call { try await c.delete(projectId: projectId, statusId: statusId) }
        return (answer as? StatusDeleteInUse)?.targets
    }

    func moveTasksAndDelete(_ projectId: String, statusId: String, targetId: String) async throws(CoreFailure) {
        let c = client
        _ = try await call { try await c.moveTasksAndDelete(projectId: projectId, statusId: statusId, targetId: targetId) }
    }

    func fields(_ projectId: String) async throws(CoreFailure) -> [FieldSummary] {
        let c = client
        return try await call { try await c.fields(projectId: projectId) }
    }
}

/// The stand-in: three statuses, one field; "Doing" still holds tasks (its delete asks where they go).
@MainActor
final class StubProjectSettingsService: ProjectSettingsService {
    private(set) var list: [EditableStatus] = [
        EditableStatus(id: "todo", label: "To do", terminal: false, order: 1),
        EditableStatus(id: "doing", label: "Doing", terminal: false, order: 2),
        EditableStatus(id: "done", label: "Done", terminal: true, order: 3),
    ]
    private(set) var calls: [String] = []
    var offline = false

    private func gate(_ name: String) throws(CoreFailure) {
        calls.append(name)
        if offline { throw .offline }
    }

    private func reorder() { list = list.enumerated().map { EditableStatus(id: $1.id, label: $1.label, terminal: $1.terminal, order: Double($0 + 1)) } }

    func statuses(_ projectId: String) async throws(CoreFailure) -> [EditableStatus] { list }

    func add(_ projectId: String, label: String) async throws(CoreFailure) -> [EditableStatus] {
        try gate("add")
        list.append(EditableStatus(id: "s\(list.count + 1)", label: label, terminal: false, order: Double(list.count + 1)))
        return list
    }

    func relabel(_ projectId: String, statusId: String, label: String) async throws(CoreFailure) -> [EditableStatus] {
        try gate("relabel")
        list = list.map { $0.id == statusId ? EditableStatus(id: $0.id, label: label, terminal: $0.terminal, order: $0.order) : $0 }
        return list
    }

    func setTerminal(_ projectId: String, statusId: String, terminal: Bool) async throws(CoreFailure) -> [EditableStatus] {
        try gate("terminal")
        list = list.map { $0.id == statusId ? EditableStatus(id: $0.id, label: $0.label, terminal: terminal, order: $0.order) : $0 }
        return list
    }

    func move(_ projectId: String, current: [EditableStatus], statusId: String, by: Int) async throws(CoreFailure) -> [EditableStatus] {
        guard let order = ProjectSettingsClient.companion.reordered(current: current, statusId: statusId, by: Int32(by)) else { return current }
        try gate("move")
        list = order.compactMap { id in list.first { $0.id == id } }
        reorder()
        return list
    }

    func delete(_ projectId: String, current: [EditableStatus], statusId: String) async throws(CoreFailure) -> [EditableStatus]? {
        try gate("delete")
        if statusId == "doing" { return current.filter { $0.id != statusId } }
        list.removeAll { $0.id == statusId }
        return nil
    }

    func moveTasksAndDelete(_ projectId: String, statusId: String, targetId: String) async throws(CoreFailure) {
        try gate("moveTasksAndDelete")
        list.removeAll { $0.id == statusId }
    }

    func fields(_ projectId: String) async throws(CoreFailure) -> [FieldSummary] {
        [FieldSummary(key: "due", label: "Due", type: "date", required: true)]
    }
}
