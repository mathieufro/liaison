// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI
@preconcurrency import LiaisonCore

/// A project's Automations (app-tab:projects:automations, web ProjectAutomations.tsx): the
/// routines whose event filter names this project (on/off, last run, open on the owner's
/// page), and "New automation" from the projects app's flow templates. The rules are the
/// core's (`ProjectAutomations`), the same as Android.
@MainActor @Observable
final class AutomationsModel {
    let client: ProjectsClient
    let projectId: String
    private(set) var project: ProjectDetail?
    private(set) var rows: [ListRoutinesDataItem]?
    private(set) var failed = false
    /// A switch the server refused: it shows the server's state again with this line.
    private(set) var refused = false
    private(set) var toggling: Set<String> = []
    private(set) var templates: [ListRoutineTemplatesDataItem]?
    var draft: AutomationDraft?
    private(set) var saving = false
    private(set) var saveFailed: String?

    init(client: ProjectsClient, projectId: String) {
        self.client = client
        self.projectId = projectId
    }

    func load() async {
        failed = false
        if project == nil { project = (try? await client.project(projectId)) ?? client.cachedBoard(projectId)?.project }
        do {
            rows = try await client.automations(projectId: projectId)
        } catch {
            failed = rows == nil
        }
    }

    func setEnabled(_ row: ListRoutinesDataItem, _ on: Bool) async {
        guard !toggling.contains(row.id) else { return }
        toggling.insert(row.id)
        refused = false
        do {
            _ = try await client.setAutomationEnabled(id: row.id, on: on)
        } catch {
            refused = true
        }
        toggling.remove(row.id)
        await load()
    }

    func loadTemplates() async {
        templates = (try? await client.automationTemplates()) ?? []
    }

    func start(_ template: ListRoutineTemplatesDataItem) {
        guard let project else { return }
        let statuses = project.statuses.map { AutomationStatus(id: $0.id, label: $0.label) }
        draft = ProjectAutomations.shared.draft(
            template: template, projectId: project.id, projectName: project.name, statuses: statuses,
            templateTitle: Self.templateTitle(template.templateKey), nowMs: Int64(Date().timeIntervalSince1970 * 1000))
        saveFailed = nil
    }

    func choose(label: String, statusId: String) {
        guard let draft else { return }
        self.draft = ProjectAutomations.shared.choose(d: draft, label: label, statusId: statusId)
    }

    /// Creates it; true once the server took it (a gated create shows as pending in Approvals).
    func save() async -> Bool {
        guard let draft, ProjectAutomations.shared.problem(d: draft) == nil, !saving else { return false }
        saving = true
        saveFailed = nil
        defer { saving = false }
        do {
            try await client.createAutomation(draft)
            self.draft = nil
            await load()
            return true
        } catch {
            saveFailed = String(localized: "projects.automations.saveFailed")
            return false
        }
    }

    static func templateTitle(_ key: String) -> String {
        NSLocalizedString(ProjectAutomations.shared.templateTitleKey(templateKey: key), comment: "")
    }

    static func lastRun(_ row: ListRoutinesDataItem) -> String {
        guard let run = ProjectAutomations.shared.lastRun(row: row) else { return String(localized: "projects.automations.neverRan") }
        let when = Self.isoDate(run.at)?.formatted(.relative(presentation: .named)) ?? run.at
        return String(format: String(localized: "projects.automations.lastRun"), when, run.status)
    }

    static func isoDate(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: s) ?? ISO8601DateFormatter().date(from: s)
    }
}

struct ProjectAutomationsScreen: View {
    let app: AppModel
    let projectId: String
    @State private var model: AutomationsModel?

    var body: some View {
        Group {
            if let model { AutomationsList(app: app, model: model) } else { ProgressView() }
        }
        .navigationTitle("projects.automations.title")
        .accessibilityIdentifier("automations-screen")
        .task(id: app.current) {
            guard let client = app.client?.projects else { return }
            let made = AutomationsModel(client: client, projectId: projectId)
            model = made
            await made.load()
        }
    }
}

private struct AutomationsList: View {
    let app: AppModel
    @Bindable var model: AutomationsModel

    var body: some View {
        List {
            Section {
                if let project = model.project { Text(verbatim: project.name).font(.headline) }
                Text("projects.automations.explainer").fixedSize(horizontal: false, vertical: true)
            }
            if model.refused {
                Text("projects.automations.saveFailed").foregroundStyle(.secondary)
                    .accessibilityIdentifier("automations-refused")
            }
            if let rows = model.rows {
                Section {
                    if rows.isEmpty {
                        Text("projects.automations.empty").foregroundStyle(.secondary)
                            .accessibilityIdentifier("automations-empty")
                    }
                    ForEach(rows, id: \.id) { row in
                        VStack(alignment: .leading, spacing: 4) {
                            Toggle(isOn: Binding(get: { row.enabled }, set: { on in Task { await model.setEnabled(row, on) } })) {
                                Button {
                                    app.push(.agentRoutine(agentId: row.ownerAgentId ?? "self", routineId: row.id))
                                } label: {
                                    Text(verbatim: ProjectAutomations.shared.label(row: row)).foregroundStyle(.primary)
                                }
                                .buttonStyle(.plain)
                            }
                            .disabled(model.toggling.contains(row.id) || !row.canWrite)
                            .accessibilityIdentifier("automations-row-\(row.id)")
                            Text(verbatim: AutomationsModel.lastRun(row)).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
            } else if model.failed {
                ErrorState(title: "projects.automations.loadFailed", id: "automations-failed") { Task { await model.load() } }
            }
        }
        .listStyle(.insetGrouped)
        .overlay { if model.rows == nil && !model.failed { ProgressView() } }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                NavigationLink {
                    NewAutomationScreen(model: model)
                } label: {
                    Label("projects.automations.new", systemImage: "plus")
                }
                .disabled(model.project == nil)
                .accessibilityIdentifier("automations-new")
            }
        }
        .refreshable { await model.load() }
    }
}

/// "New automation": pick a template, then Name, Description, the statuses the project lacks,
/// and "Create the automation". A pushed screen, never a popup.
struct NewAutomationScreen: View {
    @Bindable var model: AutomationsModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            if let draft = model.draft {
                Section {
                    TextField("projects.automations.name", text: Binding(
                        get: { draft.title }, set: { t in model.draft = model.draft.map { ProjectAutomations.shared.withTitle(d: $0, title: t) } }))
                        .accessibilityIdentifier("automation-new-name")
                    TextField("projects.automations.description", text: Binding(
                        get: { draft.description_ }, set: { t in model.draft = model.draft.map { ProjectAutomations.shared.withDescription(d: $0, description: t) } }), axis: .vertical)
                        .accessibilityIdentifier("automation-new-description")
                }
                let missing = ProjectAutomations.shared.missingStatuses(d: draft)
                if !missing.isEmpty {
                    Section {
                        Text(verbatim: String(format: String(localized: "projects.automations.missingStatuses"), missing.joined(separator: ", ")))
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("automation-new-missing")
                        ForEach(missing, id: \.self) { label in
                            Picker(selection: Binding<String?>(get: { nil }, set: { id in if let id { model.choose(label: label, statusId: id) } })) {
                                Text(verbatim: "—").tag(String?.none)
                                ForEach(model.project?.statuses ?? []) { Text(verbatim: $0.label).tag(Optional($0.id)) }
                            } label: {
                                Text(verbatim: label)
                            }
                            .accessibilityIdentifier("automation-new-status-\(label)")
                        }
                    }
                }
                if let error = model.saveFailed {
                    Text(verbatim: error).foregroundStyle(.secondary).accessibilityIdentifier("automation-new-failed")
                }
                Section {
                    Button("projects.automations.save") {
                        Task { if await model.save() { dismiss() } }
                    }
                    .disabled(ProjectAutomations.shared.problem(d: draft) != nil || model.saving)
                    .accessibilityIdentifier("automation-new-save")
                }
            } else {
                Section {
                    Text("projects.automations.pickTemplate").foregroundStyle(.secondary)
                    if let templates = model.templates {
                        if templates.isEmpty {
                            Text("projects.automations.noTemplates").foregroundStyle(.secondary)
                        }
                        ForEach(templates, id: \.templateKey) { t in
                            Button {
                                model.start(t)
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: AutomationsModel.templateTitle(t.templateKey)).foregroundStyle(.primary)
                                    Text(verbatim: t.description_).font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                            .accessibilityIdentifier("automation-template-\(t.templateKey)")
                        }
                    } else {
                        ProgressView()
                    }
                }
            }
        }
        .navigationTitle("projects.automations.new")
        .accessibilityIdentifier("automation-new")
        .task { if model.templates == nil { await model.loadTemplates() } }
        .onDisappear { model.draft = nil }
    }
}
