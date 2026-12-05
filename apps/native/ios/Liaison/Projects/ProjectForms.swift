// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// "New project" (pushed): name required, description, columns, the time and budgets switch.
struct NewProjectScreen: View {
    let app: AppModel
    @State private var name = ""
    @State private var description = ""
    @State private var timeBudgets = false
    @State private var saving = false
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            Section {
                TextField("projects.projectName", text: $name).accessibilityIdentifier("new-project-name")
                TextField("projects.descriptionOptional", text: $description, axis: .vertical)
                    .lineLimit(2...6).accessibilityIdentifier("new-project-description")
            }
            Section {
                Toggle("projects.time.switchLabel", isOn: $timeBudgets).accessibilityIdentifier("new-project-time")
            } footer: {
                Text("projects.time.switchHelp")
            }
            if let error {
                Section { Text(error).foregroundStyle(.secondary).accessibilityIdentifier("new-project-error") }
            }
        }
        .navigationTitle("projects.newProject")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("projects.createProject", action: create)
                    .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || saving)
                    .accessibilityIdentifier("new-project-create")
            }
        }
        .accessibilityIdentifier("new-project")
    }

    private func create() {
        guard let client = app.client?.projects else { return }
        if app.isOffline {
            error = String(localized: "native.projects.offlineWrite")
            return
        }
        saving = true
        Task {
            defer { saving = false }
            do {
                let made = try await client.createProject(
                    name: name.trimmingCharacters(in: .whitespaces),
                    description: description.isEmpty ? nil : description, timeBudgets: timeBudgets)
                // Replace this form with the new project.
                var path = app.path(for: app.selectedTab)
                if path.last == .newProject { path.removeLast() }
                app.setPath(path + [.project(id: made.id)], for: app.selectedTab)
            } catch {
                self.error = ProjectsText.failure((error as? CoreFailure) ?? .server, fallback: "projects.createFailed")
            }
        }
    }
}

/// "New task" / "New deal" (pushed): a title and the status it starts in.
struct NewTaskScreen: View {
    let app: AppModel
    let projectId: String
    let statusId: String?
    let parentTaskId: String?
    @State private var project: ProjectDetail?
    @State private var title = ""
    @State private var status: String?
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                TextField("projects.whatNeedsDoing", text: $title, axis: .vertical)
                    .lineLimit(1...4)
                    .accessibilityIdentifier("new-task-title")
            }
            if let project {
                Section {
                    Picker("native.projects.status", selection: $status) {
                        Text("projects.defaultFirstStatus").tag(String?.none)
                        ForEach(project.statuses) { Text($0.label).tag(Optional($0.id)) }
                    }
                    .accessibilityIdentifier("new-task-status")
                }
            }
            if let error {
                Section { Text(error).foregroundStyle(.secondary).accessibilityIdentifier("new-task-error") }
            }
        }
        .navigationTitle(project?.isPipeline == true ? "projects.deals.newDeal" : "projects.newTask")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("projects.create", action: create)
                    .disabled(title.trimmingCharacters(in: .whitespaces).isEmpty || saving)
                    .accessibilityIdentifier("new-task-create")
            }
        }
        .task(id: app.current) {
            status = statusId
            guard let client = app.client?.projects else { return }
            project = client.cachedBoard(projectId)?.project
            if let fresh = try? await client.project(projectId) { project = fresh }
        }
        .accessibilityIdentifier("new-task")
    }

    private func create() {
        guard let client = app.client?.projects else { return }
        if app.isOffline {
            error = String(localized: "native.projects.offlineWrite")
            return
        }
        saving = true
        Task {
            defer { saving = false }
            do {
                let made = try await client.createTask(
                    projectId: projectId, title: title.trimmingCharacters(in: .whitespaces), statusId: status,
                    parentTaskId: parentTaskId)
                var path = app.path(for: app.selectedTab)
                if case .newTask = path.last { path.removeLast() }
                app.setPath(path + [.task(projectId: projectId, taskId: made.id)], for: app.selectedTab)
            } catch {
                self.error = ProjectsText.failure((error as? CoreFailure) ?? .server, fallback: "projects.createFailed")
            }
        }
    }
}

/// "Edit project" (pushed): name and description.
struct EditProjectScreen: View {
    let app: AppModel
    let projectId: String
    @State private var name = ""
    @State private var description = ""
    @State private var loaded = false
    @State private var saving = false
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            Section {
                TextField("projects.projectName", text: $name).accessibilityIdentifier("edit-project-name")
                TextField("projects.descriptionOptional", text: $description, axis: .vertical)
                    .lineLimit(2...8).accessibilityIdentifier("edit-project-description")
            }
            if let error { Section { Text(error).foregroundStyle(.secondary) } }
        }
        .navigationTitle("projects.editProject")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("projects.save", action: save)
                    .disabled(!loaded || name.trimmingCharacters(in: .whitespaces).isEmpty || saving)
                    .accessibilityIdentifier("edit-project-save")
            }
        }
        .task(id: app.current) {
            guard let client = app.client?.projects, !loaded else { return }
            let project = client.cachedBoard(projectId)?.project
            if let p = (try? await client.project(projectId)) ?? project {
                name = p.name
                description = p.description ?? ""
                loaded = true
            }
        }
    }

    private func save() {
        guard let client = app.client?.projects else { return }
        if app.isOffline {
            error = String(localized: "native.projects.offlineWrite")
            return
        }
        saving = true
        Task {
            defer { saving = false }
            do {
                _ = try await client.updateProject(projectId, name: name.trimmingCharacters(in: .whitespaces), description: description)
                dismiss()
            } catch {
                self.error = ProjectsText.failure((error as? CoreFailure) ?? .server, fallback: "projects.projectUpdateFailed")
            }
        }
    }
}

/// The project's statuses (web StatusManager, DeleteStatusDialog), in board order: add, rename,
/// "Counts as done", move up or down, delete (tasks still on it move to another status first).
/// Without the projects write scope the list is read only. Writes are refused offline.
@Observable
@MainActor
final class ProjectStatusesModel {
    let service: ProjectSettingsService
    let projectId: String
    private(set) var statuses: [EditableStatus] = []
    private(set) var loaded = false
    private(set) var failed = false
    private(set) var busy = false
    var error: String?
    /// Deleting this status found tasks still on it: where they can go.
    var inUse: (status: EditableStatus, targets: [EditableStatus])?
    private let isOffline: () -> Bool

    init(service: ProjectSettingsService, projectId: String, isOffline: @escaping () -> Bool) {
        self.service = service
        self.projectId = projectId
        self.isOffline = isOffline
    }

    func load() async {
        do {
            statuses = try await service.statuses(projectId)
            loaded = true
            failed = false
        } catch {
            failed = !loaded
        }
    }

    private func write(_ body: () async throws(CoreFailure) -> Void) async {
        if isOffline() {
            error = String(localized: "native.projects.offlineWrite")
            return
        }
        guard !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do { try await body() } catch {
            self.error = ProjectsText.failure(error, fallback: "projects.projectUpdateFailed")
        }
    }

    func add(_ label: String) async -> Bool {
        let l = label.trimmingCharacters(in: .whitespaces)
        guard !l.isEmpty else { return false }
        var ok = false
        await write { () throws(CoreFailure) in
            statuses = try await service.add(projectId, label: l)
            ok = true
        }
        return ok
    }

    func relabel(_ status: EditableStatus, _ label: String) async {
        let l = label.trimmingCharacters(in: .whitespaces)
        guard !l.isEmpty, l != status.label else { return }
        await write { () throws(CoreFailure) in statuses = try await service.relabel(projectId, statusId: status.id, label: l) }
    }

    func setTerminal(_ status: EditableStatus, _ on: Bool) async {
        await write { () throws(CoreFailure) in statuses = try await service.setTerminal(projectId, statusId: status.id, terminal: on) }
    }

    func move(_ status: EditableStatus, by: Int) async {
        await write { () throws(CoreFailure) in statuses = try await service.move(projectId, current: statuses, statusId: status.id, by: by) }
    }

    func delete(_ status: EditableStatus) async {
        await write { () throws(CoreFailure) in
            if let targets = try await service.delete(projectId, current: statuses, statusId: status.id) {
                inUse = (status, targets)
            } else {
                statuses = try await service.statuses(projectId)
            }
        }
    }

    func moveTasksAndDelete(to target: EditableStatus) async {
        guard let status = inUse?.status else { return }
        await write { () throws(CoreFailure) in
            try await service.moveTasksAndDelete(projectId, statusId: status.id, targetId: target.id)
            inUse = nil
            statuses = try await service.statuses(projectId)
        }
    }
}

struct ProjectStatusesScreen: View {
    let app: AppModel
    let projectId: String
    @State private var model: ProjectStatusesModel?
    @State private var canWrite = false
    @State private var newLabel = ""
    @State private var renaming: EditableStatus?
    @State private var renameText = ""
    @State private var deleting: EditableStatus?

    var body: some View {
        Group {
            if let model { list(model) } else { ProgressView() }
        }
        .navigationTitle("projects.statuses")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: app.current) {
            guard let client = app.client?.projects else { return }
            let made = model ?? ProjectStatusesModel(service: client.settings, projectId: projectId) { [weak app] in app?.isOffline ?? false }
            model = made
            canWrite = await client.abilities().projectsWrite
            await made.load()
        }
    }

    @ViewBuilder
    private func list(_ model: ProjectStatusesModel) -> some View {
        @Bindable var model = model
        List {
            if let error = model.error {
                Section { Text(error).foregroundStyle(.red).accessibilityIdentifier("statuses-error") }
            }
            Section {
                ForEach(Array(model.statuses.enumerated()), id: \.element.id) { index, status in
                    row(model, status, index: index)
                }
            }
            if canWrite {
                Section {
                    HStack {
                        TextField("projects.newStatusLabel", text: $newLabel).accessibilityIdentifier("status-new")
                        Button("projects.addStatus") {
                            Task { if await model.add(newLabel) { newLabel = "" } }
                        }
                        .disabled(newLabel.trimmingCharacters(in: .whitespaces).isEmpty || model.busy)
                        .accessibilityIdentifier("status-add")
                    }
                }
            }
            if let inUse = model.inUse {
                Section {
                    ForEach(inUse.targets, id: \.id) { target in
                        Button(ProjectStatusText.display(target.label)) { Task { await model.moveTasksAndDelete(to: target) } }
                            .disabled(model.busy)
                            .accessibilityIdentifier("status-move-target.\(target.id)")
                    }
                    Button("kernel.common.cancel") { model.inUse = nil }
                } header: {
                    Text(String(localized: "projects.deleteStatus") + ": " + ProjectStatusText.display(inUse.status.label))
                } footer: {
                    Text("projects.moveDelete")
                }
                .accessibilityIdentifier("status-move-targets")
            }
        }
        .listStyle(.insetGrouped)
        .overlay {
            if model.failed { ErrorState(title: "projects.thisProjectCanTBeOpened", id: "statuses-failed") { Task { await model.load() } } }
        }
        .refreshable { await model.load() }
        .confirmationDialog("projects.deleteStatus", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            Button("kernel.common.delete", role: .destructive) {
                if let status = deleting { Task { await model.delete(status) } }
                deleting = nil
            }
            .accessibilityIdentifier("status-delete-confirm")
            Button("kernel.common.cancel", role: .cancel) { deleting = nil }
        } message: {
            Text(verbatim: deleting.map { ProjectStatusText.display($0.label) } ?? "")
        }
    }

    @ViewBuilder
    private func row(_ model: ProjectStatusesModel, _ status: EditableStatus, index: Int) -> some View {
        let label = ProjectStatusText.display(status.label)
        if renaming?.id == status.id {
            HStack {
                TextField("projects.newStatusLabel", text: $renameText)
                    .onSubmit { save(model, status) }
                    .accessibilityIdentifier("status-rename-field")
                Button("projects.save") { save(model, status) }
                    .buttonStyle(.borderless)
                    .disabled(renameText.trimmingCharacters(in: .whitespaces).isEmpty || model.busy)
                    .accessibilityIdentifier("status-rename-save")
                Button("kernel.common.cancel") { renaming = nil }.buttonStyle(.borderless)
            }
        } else if canWrite {
            HStack {
                Toggle(isOn: Binding(get: { status.terminal }, set: { on in Task { await model.setTerminal(status, on) } })) {
                    VStack(alignment: .leading) {
                        Text(verbatim: label)
                        Text("projects.countsAsDone").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .disabled(model.busy)
                .accessibilityIdentifier("status-done.\(status.id)")
                Menu {
                    Button("kernel.common.rename", systemImage: "pencil") {
                        renameText = status.label
                        renaming = status
                    }
                    .accessibilityIdentifier("status-rename.\(status.id)")
                    if index > 0 {
                        Button("projects.fields.moveUp", systemImage: "arrow.up") { Task { await model.move(status, by: -1) } }
                            .accessibilityIdentifier("status-up.\(status.id)")
                    }
                    if index < model.statuses.count - 1 {
                        Button("projects.fields.moveDown", systemImage: "arrow.down") { Task { await model.move(status, by: 1) } }
                            .accessibilityIdentifier("status-down.\(status.id)")
                    }
                    Button("kernel.common.delete", systemImage: "trash", role: .destructive) { deleting = status }
                        .accessibilityIdentifier("status-delete.\(status.id)")
                } label: {
                    Image(systemName: "ellipsis.circle").accessibilityLabel(Text("projects.projectActions"))
                }
                .disabled(model.busy)
                .accessibilityIdentifier("status-menu.\(status.id)")
            }
            .accessibilityIdentifier("status-row.\(status.label)")
        } else {
            LabeledContent(label) {
                if status.terminal { Text("projects.countsAsDone").foregroundStyle(.secondary) }
            }
            .accessibilityIdentifier("status-row.\(status.label)")
        }
    }
}

extension ProjectStatusesScreen {
    fileprivate func save(_ model: ProjectStatusesModel, _ status: EditableStatus) {
        let text = renameText
        renaming = nil
        Task { await model.relabel(status, text) }
    }
}

/// The project's task fields (`GET /api/projects/:id/fields`, read on the phone).
struct ProjectFieldsScreen: View {
    let app: AppModel
    let projectId: String
    @State private var fields: [FieldSummary]?

    var body: some View {
        List {
            Section {
                ForEach(fields ?? [], id: \.key) { field in
                    LabeledContent(field.label) { Text(field.type).foregroundStyle(.secondary) }
                        .accessibilityIdentifier("field-row.\(field.key)")
                }
            } footer: {
                Text("projects.fields.managerHint")
            }
        }
        .listStyle(.insetGrouped)
        .overlay {
            if fields?.isEmpty == true {
                EmptyState(title: "projects.fields.none", systemImage: "list.bullet.rectangle", id: "fields-empty")
            }
        }
        .navigationTitle("projects.fields.managerTitle")
        .task(id: app.current) {
            guard let client = app.client?.projects else { return }
            if let read = try? await client.settings.fields(projectId) {
                fields = read
            } else if let project = await ProjectLoad.project(app, projectId) {
                fields = project.fields.map { FieldSummary(key: $0.key, label: $0.label, type: $0.type, required: $0.required) }
            }
        }
    }
}

enum ProjectLoad {
    @MainActor
    static func project(_ app: AppModel, _ id: String) async -> ProjectDetail? {
        guard let client = app.client?.projects else { return nil }
        return (try? await client.project(id)) ?? client.cachedBoard(id)?.project
    }
}
