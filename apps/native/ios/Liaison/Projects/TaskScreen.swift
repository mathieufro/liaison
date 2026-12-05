// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
import SwiftUI

struct TaskDestination: View {
    let app: AppModel
    let projectId: String?
    let taskId: String
    @State private var model: TaskModel?

    var body: some View {
        ZStack {
            if let model { TaskScreen(model: model, serverOrigin: app.current?.origin) } else { ProgressView() }
        }
        .task(id: app.current) {
            model?.stop()
            model = app.client.map { TaskModel(client: $0.projects, projectId: projectId, taskId: taskId) }
            model?.isOffline = app.isOffline
            await model?.start()
        }
        .onChange(of: app.isOffline) { _, offline in
            model?.isOffline = offline
            if !offline { Task { await model?.reload() } }
        }
        .onDisappear { model?.stop() }
    }
}

struct TaskScreen: View {
    @Bindable var model: TaskModel
    var serverOrigin: String?
    @State private var confirmDelete = false
    @State private var newItem = ""
    @State private var failNote: FailNoteAsk?
    @State private var removeItem: ChecklistItem?
    @State private var editingDescription = false
    @State private var descriptionDraft = ""
    @State private var releaseDraft = ""
    @State private var editingRelease = false

    var body: some View {
        content
            .navigationTitle(model.task?.row.key ?? String(localized: "projects.task"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            .toast($model.toast)
            .refreshable { await model.reload() }
            .confirmationDialog(
                (model.task?.row.childCount ?? 0) > 0 ? "projects.deleteTaskConfirmSubtree" : "projects.deleteTaskConfirm",
                isPresented: $confirmDelete, titleVisibility: .visible
            ) {
                Button("projects.deleteTask", role: .destructive) { Task { await model.delete() } }
                    .accessibilityIdentifier("task-delete-confirm")
            }
            .confirmationDialog("projects.checklist.detail.removeConfirm", isPresented: Binding(
                get: { removeItem != nil }, set: { if !$0 { removeItem = nil } }), titleVisibility: .visible
            ) {
                Button("projects.checklist.detail.removeConfirmAction", role: .destructive) {
                    if let item = removeItem { Task { await model.removeItem(item.id) } }
                    removeItem = nil
                }
            }
            .sheet(item: $failNote) { ask in
                // The note stays open until the server took it: a refusal keeps what was typed
                // and says why inside the sheet.
                FailNoteSheet(problem: model.toast?.text, busy: model.busy) { note in
                    model.toast = nil
                    Task { if await model.set(ask.itemId, level: ask.level, state: .fail, note: note) { failNote = nil } }
                } cancel: { failNote = nil }
            }
            .sheet(isPresented: $editingDescription) {
                TextEditSheet(title: "projects.description", text: $descriptionDraft, id: "task-description-editor") {
                    editingDescription = false
                    Task { await model.update(TaskPatch(description: descriptionDraft)) }
                } cancel: { editingDescription = false }
            }
            .alert("projects.release.add", isPresented: $editingRelease) {
                TextField("projects.release.placeholder", text: $releaseDraft)
                Button("projects.save") {
                    let value = releaseDraft.trimmingCharacters(in: .whitespaces)
                    Task { await model.update(value.isEmpty ? TaskPatch(clearRelease: true) : TaskPatch(release: value)) }
                }
                Button("native.kit.cancel", role: .cancel) {}
            }
            .accessibilityIdentifier("task-screen")
    }

    @ViewBuilder
    private var content: some View {
        if let task = model.task {
            List {
                headerSection(task)
                if model.deleted {
                    Section { Text("projects.taskDeleted").foregroundStyle(.secondary) }
                }
                metaSection(task)
                if let fields = model.project?.fields, !fields.isEmpty { fieldsSection(fields, task) }
                descriptionSection(task)
                checklistSection
                AddOnSlotCards(slot: "project:task:actions", entityId: task.id)
                historySection(task)
                discussionSection(task)
            }
            .listStyle(.insetGrouped)
            .addOnSlot("project:task:actions")
        } else if model.loaded, model.isNotFound {
            EmptyState(title: "projects.taskNotFound", systemImage: "questionmark.square.dashed", id: "task-not-found")
        } else if model.loaded, let failure = model.failure {
            ErrorState(
                title: "native.shell.loadFailed",
                message: LocalizedStringKey(ProjectsText.failure(failure, fallback: "native.projects.taskFailed")),
                id: "task-error"
            ) { Task { await model.reload() } }
        } else {
            ProgressView().accessibilityIdentifier("task-loading")
        }
    }

    // ---- header ----------------------------------------------------------------------

    private func headerSection(_ task: TaskDetail) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                if let project = model.project {
                    NavigationLink(value: AppDestination.project(id: project.id)) {
                        Text(project.name).font(.footnote).foregroundStyle(.secondary)
                    }
                    .accessibilityIdentifier("task-breadcrumb")
                }
                if let key = task.row.key {
                    Button {
                        UIPasteboard.general.string = key
                        model.toast = ToastMessage(text: String(format: String(localized: "projects.copiedKey"), key))
                    } label: {
                        Label(key, systemImage: "doc.on.doc").font(.caption.monospaced())
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(Text("projects.copyTaskKey"))
                    .accessibilityIdentifier("task-copy-key")
                }
                Text(task.row.title).font(.title3.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("task-title")
                if let line = createdLine(task) {
                    Text(line).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func createdLine(_ task: TaskDetail) -> String? {
        let name = task.createdByAgent.map(DisplayName.of) ?? task.createdByName
        guard let name else { return nil }
        let date = task.createdAt?.formatted(date: .abbreviated, time: .omitted) ?? ""
        return String(format: String(localized: "projects.createdByLine"), name, date)
    }

    // ---- meta ------------------------------------------------------------------------

    private func metaSection(_ task: TaskDetail) -> some View {
        Section {
            // Status
            Menu {
                ForEach(model.moveTargets) { status in
                    Button(ProjectStatusText.display(status.label)) { Task { await model.move(to: status.id) } }
                }
            } label: {
                LabeledContent("native.projects.status") { Text(verbatim: model.statusLabel.map(ProjectStatusText.display) ?? "") }
            }
            .disabled(model.moveTargets.isEmpty || model.busy)
            .accessibilityIdentifier("task-status")

            // Assignee
            Menu {
                if task.row.assignee?.id != model.meId, model.meId != nil {
                    Button("projects.assignToMe") { Task { await model.assignToMe() } }
                }
                if task.row.assignee != nil {
                    Button("native.projects.unassign") { Task { await model.update(TaskPatch(unassign: true)) } }
                }
            } label: {
                LabeledContent("projects.assignee") {
                    Text(task.row.assignee?.name ?? String(localized: "projects.unassigned"))
                }
            }
            .disabled(!model.canEdit || model.busy)
            .accessibilityIdentifier("task-assignee")

            // Due date
            DueDateRow(dueDate: task.row.dueDate, enabled: model.canEdit && !model.busy) { day in
                Task { await model.update(day.map { TaskPatch(dueDate: $0) } ?? TaskPatch(clearDueDate: true)) }
            }

            // Priority
            Picker("projects.priority", selection: Binding(
                get: { task.row.priority },
                set: { p in Task { await model.update(TaskPatch(priority: p)) } })
            ) {
                ForEach(TaskPriority.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .disabled(!model.canEdit || model.busy)
            .accessibilityIdentifier("task-priority")

            // Release
            Button {
                releaseDraft = task.row.release ?? ""
                editingRelease = true
            } label: {
                LabeledContent("projects.release.label") {
                    Text(task.row.release ?? String(localized: "projects.release.add"))
                }
            }
            .disabled(!model.canEdit || model.busy)
            .accessibilityIdentifier("task-release")

            if let minutes = task.timeboxMinutes, model.project?.timeBudgets == true {
                LabeledContent("projects.time.timebox") { Text(ProjectsText.minutes(minutes)) }
            }

            if !task.row.labels.isEmpty {
                LabeledContent("projects.labels.label") { FlowLabels(labels: task.row.labels) }
            }

            Toggle("projects.blocked", isOn: Binding(
                get: { task.row.blocked },
                set: { b in Task { await model.update(TaskPatch(blocked: b)) } })
            )
            .disabled(!model.canEdit || model.busy)
            .accessibilityIdentifier("task-blocked")
        }
    }

    /// The project's fields (web TaskFieldsSection): a checkbox toggles in place, a plain type opens
    /// its editor as a screen of its own; a person, a link or a computed field reads only here.
    private func fieldsSection(_ fields: [ProjectField], _ task: TaskDetail) -> some View {
        Section("projects.fields.title") {
            ForEach(fields) { field in
                let editable = model.canEdit && !model.busy && TaskFields.shared.editable(type: field.type)
                let label = field.label + (field.required ? " *" : "")
                if editable && field.type == "checkbox" {
                    Toggle(isOn: Binding(
                        get: { task.fieldJSON[field.key] == "true" },
                        set: { on in Task { await model.setField(field.key, valueJSON: on ? "true" : "false") } })) {
                        Text(verbatim: label)
                    }
                    .accessibilityIdentifier("task-field.\(field.key)")
                } else if editable {
                    NavigationLink {
                        TaskFieldEditorScreen(field: field, beforeJSON: task.fieldJSON[field.key]) { json in
                            await model.setField(field.key, valueJSON: json)
                        }
                    } label: {
                        fieldRow(label, task.fieldValues[field.key] ?? "")
                    }
                    .accessibilityIdentifier("task-field.\(field.key)")
                } else {
                    fieldRow(label, task.fieldValues[field.key] ?? "")
                        .accessibilityIdentifier("task-field.\(field.key)")
                }
            }
        }
    }

    private func fieldRow(_ label: String, _ value: String) -> some View {
        LabeledContent(label) {
            Text(value.isEmpty ? String(localized: "projects.fields.notSet") : value)
                .foregroundStyle(value.isEmpty ? .secondary : .primary)
                .multilineTextAlignment(.trailing)
        }
    }

    private func descriptionSection(_ task: TaskDetail) -> some View {
        Section {
            if let text = task.description, !text.isEmpty {
                Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("task-description")
            } else {
                Text("projects.addADescriptionMarkdownSupported").foregroundStyle(.secondary)
            }
        } header: {
            HStack {
                Text("projects.description")
                Spacer()
                if model.canEdit {
                    Button("native.kit.edit") {
                        descriptionDraft = task.description ?? ""
                        editingDescription = true
                    }
                    .font(.footnote)
                    .accessibilityIdentifier("task-description-edit")
                }
            }
        }
    }

    // ---- checklist -------------------------------------------------------------------

    @ViewBuilder
    private var checklistSection: some View {
        Section {
            if let checklist = model.checklist {
                ForEach(checklist.items) { item in
                    ChecklistRow(item: item, levels: checklist.levels, enabled: model.canEdit && !model.busy) { level, state in
                        if state == .fail {
                            failNote = FailNoteAsk(itemId: item.id, level: level)
                        } else {
                            Task { await model.set(item.id, level: level, state: state) }
                        }
                    } remove: { removeItem = item }
                }
                if model.canEdit {
                    HStack {
                        TextField("projects.checklist.detail.addItemPlaceholder", text: $newItem)
                            .onSubmit(addItem)
                            .submitLabel(.done)
                            .accessibilityIdentifier("checklist-new-item")
                        Button("projects.checklist.detail.addItem", action: addItem)
                            .disabled(newItem.trimmingCharacters(in: .whitespaces).isEmpty || model.busy)
                            .accessibilityIdentifier("checklist-add")
                    }
                }
            } else if model.checklistFailure != nil {
                HStack {
                    Text("projects.checklist.detail.loadFailed")
                    Spacer()
                    Button("native.kit.retry") { Task { await model.loadChecklist() } }
                }
                .accessibilityIdentifier("checklist-error")
            }
        } header: {
            HStack {
                Text("projects.checklist.detail.title")
                Spacer()
                if let s = model.checklist?.summary, s.total > 0 {
                    Text(String(format: String(localized: "projects.checklist.detail.complete"), "\(s.complete)", "\(s.total)"))
                    if s.failing > 0 {
                        Text(String(format: String(localized: "projects.checklist.detail.failing"), "\(s.failing)"))
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("checklist-summary")
        }
    }

    /// The text clears only once the item was saved: a refusal (offline) keeps it to send again.
    private func addItem() {
        let text = newItem
        Task {
            if await model.addItem(text), newItem == text { newItem = "" }
        }
    }

    // ---- history, discussion -----------------------------------------------------------

    private func historySection(_ task: TaskDetail) -> some View {
        Section("projects.statusHistory.title") {
            if task.transitions.isEmpty {
                Text("projects.statusHistory.empty").foregroundStyle(.secondary)
            }
            ForEach(task.transitions) { t in
                VStack(alignment: .leading, spacing: 2) {
                    Text(Self.transitionLine(t)).fixedSize(horizontal: false, vertical: true)
                    Text([t.actor.display, t.at?.formatted(date: .abbreviated, time: .shortened)].compactMap { $0 }.joined(separator: " · "))
                        .font(.footnote).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .accessibilityIdentifier("task-history")
    }

    static func transitionLine(_ t: TaskTransition) -> String {
        let unknown = String(localized: "projects.statusHistory.unknownStatus")
        guard let from = t.fromLabel else {
            return String(format: String(localized: "projects.statusHistory.created"), t.toLabel ?? unknown)
        }
        return String(format: String(localized: "projects.statusHistory.moved"), from, t.toLabel ?? unknown)
    }

    @ViewBuilder
    private func discussionSection(_ task: TaskDetail) -> some View {
        if let threadId = task.row.threadId {
            Section("projects.discussion") {
                NavigationLink(value: AppDestination.thread(id: threadId, replyRootId: nil, focusMessageId: nil)) {
                    Label("native.projects.openDiscussion", systemImage: "bubble.left.and.bubble.right")
                }
                .accessibilityIdentifier("task-discussion")
            }
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if let task = model.task {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if let link = ProjectLinks.task(serverOrigin, task.id) {
                        Button {
                            UIPasteboard.general.url = link
                            model.toast = ToastMessage(text: String(localized: "native.projects.linkCopied"))
                        } label: { Label("native.projects.copyLink", systemImage: "link") }
                            .accessibilityIdentifier("task-copy-link")
                    }
                    if model.canEdit {
                        Button(role: .destructive) { confirmDelete = true } label: {
                            Label("projects.deleteTask", systemImage: "trash")
                        }
                        .accessibilityIdentifier("task-delete")
                    }
                } label: {
                    Label("native.projects.taskActions", systemImage: "ellipsis.circle")
                }
                .accessibilityIdentifier("task-actions")
            }
        }
    }
}

struct FailNoteAsk: Identifiable, Hashable {
    let itemId: String
    let level: String?
    var id: String { itemId + (level ?? "") }
}

/// One checklist item: plain checkbox without levels; one state menu per level with them.
struct ChecklistRow: View {
    let item: ChecklistItem
    let levels: [ValidationLevel]
    let enabled: Bool
    let set: (String?, ValidationState) -> Void
    let remove: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                if levels.isEmpty {
                    Button {
                        set(nil, item.checked ? .notDone : .success)
                    } label: {
                        Image(systemName: item.checked ? "checkmark.circle.fill" : "circle")
                    }
                    .buttonStyle(.borderless)
                    .disabled(!enabled)
                    .accessibilityLabel(Text(String(format: String(localized: "projects.checklist.detail.checkedLabel"), item.title)))
                    .accessibilityAddTraits(item.checked ? .isSelected : [])
                    .accessibilityIdentifier("checklist-check.\(item.title)")
                }
                Text(item.title).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            ForEach(levels) { level in
                let record = item.validations[level.id]
                let state = record?.state ?? .notDone
                Menu {
                    ForEach(ValidationState.allCases, id: \.self) { s in
                        Button(s.label) { set(level.id, s) }
                    }
                } label: {
                    HStack {
                        Text(level.name).foregroundStyle(.secondary)
                        Spacer()
                        Text(state.label)
                    }
                    .font(.footnote)
                }
                .disabled(!enabled)
                .accessibilityIdentifier("checklist-state.\(item.title).\(level.name)")
                if let record, let line = ChecklistText.attribution(record) {
                    Text(line).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .swipeActions {
            if enabled {
                Button(role: .destructive, action: remove) { Label("projects.checklist.detail.remove", systemImage: "trash") }
            }
        }
        .accessibilityIdentifier("checklist-item.\(item.title)")
    }
}

/// A due date: shown as a medium date, set with a date picker, cleared.
struct DueDateRow: View {
    let dueDate: String?
    let enabled: Bool
    let change: (String?) -> Void
    @State private var picking = false
    @State private var day = Date()

    var body: some View {
        Button {
            day = Self.date(dueDate) ?? Date()
            picking = true
        } label: {
            LabeledContent("projects.dueDate") {
                Text(ProjectDates.day(dueDate) ?? String(localized: "projects.addDueDate"))
            }
        }
        .disabled(!enabled)
        .accessibilityIdentifier("task-due")
        .sheet(isPresented: $picking) {
            NavigationStack {
                DatePicker("projects.dueDate", selection: $day, displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .padding()
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("native.kit.cancel") { picking = false } }
                        ToolbarItem(placement: .confirmationAction) {
                            Button("projects.save") {
                                picking = false
                                change(Self.key(day))
                            }
                            .accessibilityIdentifier("task-due-save")
                        }
                        if dueDate != nil {
                            ToolbarItem(placement: .bottomBar) {
                                Button("projects.dueNone", role: .destructive) {
                                    picking = false
                                    change(nil)
                                }
                            }
                        }
                    }
            }
            .presentationDetents([.large])
        }
    }

    static func date(_ key: String?) -> Date? {
        guard let key, key.count >= 10 else { return nil }
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = "yyyy-MM-dd"
        return f.date(from: String(key.prefix(10)))
    }

    static func key(_ date: Date) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }
}

/// "Fail" needs its note, posted to the task discussion.
struct FailNoteSheet: View {
    /// Why the last send was refused (shown in the sheet, which stays open).
    var problem: String? = nil
    var busy = false
    let submit: (String) -> Void
    let cancel: () -> Void
    @State private var note = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("projects.checklist.detail.failNotePlaceholder", text: $note, axis: .vertical)
                        .lineLimit(3...10)
                        .accessibilityIdentifier("checklist-fail-note")
                } footer: {
                    Text("projects.checklist.detail.failNoteLabel")
                }
                if let problem {
                    Section {
                        Label(problem, systemImage: "exclamationmark.triangle")
                            .accessibilityIdentifier("checklist-fail-problem")
                    }
                }
            }
            .navigationTitle("projects.checklist.detail.state.fail")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("native.kit.cancel", action: cancel) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("projects.checklist.detail.failSubmit") { submit(note) }
                        .disabled(busy || note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("checklist-fail-submit")
                }
            }
        }
        .presentationDetents([.large])
    }
}

/// A long text edited on a full-height sheet (never a popup).
struct TextEditSheet: View {
    let title: LocalizedStringKey
    @Binding var text: String
    var id = "text-editor"
    let save: () -> Void
    let cancel: () -> Void

    var body: some View {
        NavigationStack {
            TextEditor(text: $text)
                .padding(.horizontal, 12)
                .accessibilityIdentifier(id)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("native.kit.cancel", action: cancel) }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("projects.save", action: save).accessibilityIdentifier("\(id).save")
                    }
                }
        }
        .presentationDetents([.large])
    }
}

/// "Edit {field}": one task field's typed editor as a screen of its own (the table cell editor and
/// checks, core TaskFields, with the web's words); Save sends only this field and goes back.
struct TaskFieldEditorScreen: View {
    let field: ProjectField
    let beforeJSON: String?
    let save: (String) async -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        CellEditorSheet(
            column: TaskFields.shared.column(
                key: field.key, label: field.label, type: field.type, required: field.required, choices: field.choices,
                currency: field.currency),
            before: beforeJSON.map { SwiftDashboards.shared.parseJson(text: $0) },
            people: [], linkTargets: { _ in [] },
            onSave: { value in
                let json = SwiftDashboards.shared.jsonText(value: value)
                Task {
                    await save(json)
                    dismiss()
                }
            },
            embedded: true,
            requiredLine: String(localized: "projects.fields.requiredError"),
            numberLine: String(localized: "projects.fields.numberError"))
        .accessibilityIdentifier("task-field-editor")
    }
}
