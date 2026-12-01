// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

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

/// The project's statuses (read on the phone, in board order; "Counts as done" shown).
struct ProjectStatusesScreen: View {
    let app: AppModel
    let projectId: String
    @State private var project: ProjectDetail?

    var body: some View {
        List {
            ForEach(project?.statuses ?? []) { status in
                LabeledContent(status.label) {
                    if status.terminal { Text("projects.countsAsDone").foregroundStyle(.secondary) }
                }
                .accessibilityIdentifier("status-row.\(status.label)")
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("projects.statuses")
        .task(id: app.current) { project = await ProjectLoad.project(app, projectId) }
    }
}

/// The project's task fields (read on the phone).
struct ProjectFieldsScreen: View {
    let app: AppModel
    let projectId: String
    @State private var project: ProjectDetail?

    var body: some View {
        List {
            Section {
                ForEach(project?.fields ?? []) { field in
                    LabeledContent(field.label) { Text(field.type).foregroundStyle(.secondary) }
                }
            } footer: {
                Text("projects.fields.managerHint")
            }
        }
        .listStyle(.insetGrouped)
        .overlay {
            if project != nil, project?.fields.isEmpty == true {
                EmptyState(title: "projects.fields.none", systemImage: "list.bullet.rectangle", id: "fields-empty")
            }
        }
        .navigationTitle("projects.fields.managerTitle")
        .task(id: app.current) { project = await ProjectLoad.project(app, projectId) }
    }
}

enum ProjectLoad {
    @MainActor
    static func project(_ app: AppModel, _ id: String) async -> ProjectDetail? {
        guard let client = app.client?.projects else { return nil }
        return (try? await client.project(id)) ?? client.cachedBoard(id)?.project
    }
}
