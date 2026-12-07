// SPDX-License-Identifier: FSL-1.1-ALv2
import Observation
import QuickLook
import SwiftUI

// ---- capacity ------------------------------------------------------------------------

/// Capacity (charter `app-tab:projects:capacity`, phone variant): read and move only. This week /
/// next week, one row per person expanding to the tasks, "Who can take this?", an immediate move
/// with who was told and Undo. Never drag, percentages or colour by load.
@Observable
@MainActor
final class CapacityModel {
    let client: ProjectsClient
    var nextWeek = false {
        didSet { if nextWeek != oldValue { Task { await load() } } }
    }
    private(set) var week: CapacityWeek?
    private(set) var loaded = false
    private(set) var failure: CoreFailure?
    /// No project of the workspace uses time and budgets (409 `feature_off`): nothing to add up, not a failure.
    private(set) var off = false
    private(set) var busy = false
    /// "Move to {name}" only for people whose scopes allow it.
    var canMove = false
    var isOffline = false
    var toast: ToastMessage?
    /// The task whose candidates are shown.
    var asking: CapacityTask?
    private(set) var candidates: [CapacityCandidate] = []
    private(set) var candidatesFailure: CoreFailure?
    /// The last move, for Undo (back to whoever had it; nil: unassigned again).
    private(set) var lastMove: (taskId: String, fromPersonId: String?)?

    init(client: ProjectsClient) { self.client = client }

    func load() async {
        canMove = await client.abilities().capacityMove
        do {
            week = try await client.capacity(nextWeek: nextWeek)
            failure = nil
            off = false
        } catch {
            off = Self.isTimeBudgetsOff(error)
            failure = off ? nil : error
            week = nil
        }
        loaded = true
    }

    func ask(_ task: CapacityTask) async {
        asking = task
        candidates = []
        do {
            candidates = try await client.candidates(taskId: task.id, nextWeek: nextWeek)
            candidatesFailure = nil
        } catch {
            candidatesFailure = error
        }
    }

    func move(_ task: CapacityTask, to person: CapacityCandidate) async {
        if isOffline {
            toast = ToastMessage(text: String(localized: "native.projects.offlineWrite"), systemImage: "icloud.slash")
            return
        }
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let result = try await client.capacityMove(taskId: task.id, toPerson: person.id)
            asking = nil
            toast = ToastMessage(text: Self.movedLine(result, fallbackName: person.name))
            lastMove = (task.id, result.fromPersonId)
            await load()
        } catch {
            toast = ToastMessage(
                text: String(format: String(localized: "projects.capacity.moveFailed"), task.title), systemImage: "exclamationmark.triangle")
        }
    }

    func undo() async {
        guard let last = lastMove, !busy else { return }
        lastMove = nil
        busy = true
        defer { busy = false }
        do {
            _ = try await client.capacityMove(taskId: last.taskId, toPerson: last.fromPersonId)
            await load()
        } catch {
            toast = ProjectModel.failureToast(error, "native.projects.undoFailed")
        }
    }

    /// "{task} is now with {name}." and who was told.
    /// The projects app's time and budgets are off: no project uses them (`feature_off`, or a project's `planning_off`).
    static func isTimeBudgetsOff(_ failure: CoreFailure) -> Bool {
        if case .rejected(409, let code) = failure { return code == "feature_off" || code == "planning_off" }
        return false
    }

    static func movedLine(_ r: CapacityMoveResult, fallbackName: String) -> String {
        var text = String(format: String(localized: "projects.capacity.moved"), r.taskTitle, r.toName ?? fallbackName)
        switch r.told.count {
        case 0: break
        case 1: text += " " + String(format: String(localized: "projects.capacity.toldOne"), r.told[0])
        default: text += " " + String(format: String(localized: "projects.capacity.toldBoth"), r.told[0], r.told[1])
        }
        return text
    }
}

struct CapacityScreen: View {
    let app: AppModel
    @State private var model: CapacityModel?

    var body: some View {
        ZStack {
            if let model { CapacityList(model: model) } else { ProgressView() }
        }
        .navigationTitle("projects.capacity.tab")
        .task(id: app.current) {
            model = app.client.map { CapacityModel(client: $0.projects) }
            model?.isOffline = app.isOffline
            await model?.load()
        }
        .onChange(of: app.isOffline) { _, offline in model?.isOffline = offline }
    }
}

struct CapacityList: View {
    @Bindable var model: CapacityModel

    var body: some View {
        List {
            Section {
                Picker("projects.capacity.tab", selection: $model.nextWeek) {
                    Text("projects.capacity.thisWeek").tag(false)
                    Text("projects.capacity.nextWeek").tag(true)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("capacity-week")
                if let week = model.week, !week.isEmpty {
                    Text(String(
                        format: String(localized: "projects.capacity.summary"),
                        ProjectsText.minutes(week.plannedMinutes), ProjectsText.minutes(week.availableMinutes)))
                        .accessibilityIdentifier("capacity-summary")
                }
            }
            if let week = model.week, !week.isEmpty {
                Section { ForEach(week.people) { person in personRow(person) } }
                if !week.left.isEmpty {
                    Section("projects.capacity.left") { ForEach(week.left) { task in taskRow(task) } }
                }
                Section {
                    Text(week.covers.isEmpty ? String(localized: "projects.capacity.footnote") : week.covers)
                        .font(.footnote).foregroundStyle(.secondary)
                    Text("projects.capacity.footnoteDays").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .listStyle(.insetGrouped)
        .overlay { placeholder }
        .refreshable { await model.load() }
        .toast($model.toast)
        .safeAreaInset(edge: .bottom) {
            if model.lastMove != nil {
                Button("projects.capacity.undo") { Task { await model.undo() } }
                    .buttonStyle(.glass)
                    .padding(.bottom, 8)
                    .accessibilityIdentifier("capacity-undo")
            }
        }
        .sheet(item: $model.asking) { task in candidatesSheet(task) }
        .accessibilityIdentifier("capacity-screen")
    }

    private func personRow(_ person: CapacityPerson) -> some View {
        DisclosureGroup {
            if let note = person.note { Text(note).font(.footnote).foregroundStyle(.secondary) }
            ForEach(person.tasks) { task in taskRow(task) }
        } label: {
            LabeledContent(person.name) {
                Text(String(
                    format: String(localized: "projects.capacity.of"),
                    ProjectsText.minutes(person.plannedMinutes), ProjectsText.minutes(person.availableMinutes)))
            }
        }
        .accessibilityIdentifier("capacity-person.\(person.name)")
    }

    private func taskRow(_ task: CapacityTask) -> some View {
        HStack {
            VStack(alignment: .leading) {
                Text([task.key, task.title].compactMap { $0 }.joined(separator: " ")).fixedSize(horizontal: false, vertical: true)
                Text(ProjectsText.minutes(task.minutes)).font(.footnote).foregroundStyle(.secondary)
            }
            Spacer()
            if model.canMove {
                Button("projects.capacity.whoCanTake") { Task { await model.ask(task) } }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("capacity-who.\(task.key ?? task.id)")
            }
        }
    }

    private func candidatesSheet(_ task: CapacityTask) -> some View {
        NavigationStack {
            List {
                if model.candidatesFailure != nil {
                    Text("projects.capacity.candidatesError")
                } else if model.candidates.isEmpty {
                    Text("projects.capacity.noneFits").foregroundStyle(.secondary)
                }
                ForEach(model.candidates) { person in
                    Button {
                        Task { await model.move(task, to: person) }
                    } label: {
                        LabeledContent(String(format: String(localized: "projects.capacity.moveTo"), person.name)) {
                            Text(ProjectsText.minutes(person.freeMinutes))
                        }
                    }
                    .disabled(model.busy)
                    .accessibilityIdentifier("capacity-move.\(person.name)")
                }
            }
            .navigationTitle(String(format: String(localized: "projects.capacity.whoMessage"), task.title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("native.kit.cancel") { model.asking = nil } }
            }
        }
        .presentationDetents([.large])
    }

    @ViewBuilder
    private var placeholder: some View {
        if !model.loaded {
            ProgressView()
        } else if model.off {
            EmptyState(title: "projects.capacity.offTitle", systemImage: "clock", message: "projects.capacity.offBody", id: "capacity-off")
        } else if model.failure != nil {
            ErrorState(title: "projects.capacity.error", id: "capacity-error") { Task { await model.load() } }
        } else if model.week?.isEmpty ?? true {
            EmptyState(title: "projects.capacity.emptyTitle", systemImage: "person.2", message: "projects.capacity.emptyBody", id: "capacity-empty")
        }
    }
}

// ---- timesheet -----------------------------------------------------------------------

/// Dated hours (charter `app-tab:projects:timesheet`): one project and month, read only; export
/// PDF / CSV through the files route, then preview and share (never a browser tab).
@Observable
@MainActor
final class TimesheetModel {
    let client: ProjectsClient
    let projectId: String
    private(set) var month: Date
    private(set) var sheet: Timesheet?
    private(set) var loaded = false
    private(set) var failure: CoreFailure?
    private(set) var exporting = false
    var exported: URL?
    var askPartial: TimesheetFormat?
    var toast: ToastMessage?
    var isOffline = false
    private let calendar: Calendar

    init(client: ProjectsClient, projectId: String, now: Date = Date(), calendar: Calendar = .autoupdatingCurrent) {
        self.client = client
        self.projectId = projectId
        self.calendar = calendar
        month = calendar.date(from: calendar.dateComponents([.year, .month], from: now)) ?? now
    }

    /// The month as the server reads it: Gregorian whatever the device's calendar is.
    var monthKey: String {
        var gregorian = ProjectDates.gregorian
        gregorian.timeZone = calendar.timeZone
        let c = gregorian.dateComponents([.year, .month], from: month)
        return String(format: "%04d-%02d", c.year ?? 1970, c.month ?? 1)
    }

    var monthTitle: String { month.formatted(.dateTime.month(.wide).year()) }

    func step(_ months: Int) async {
        month = calendar.date(byAdding: .month, value: months, to: month) ?? month
        await load()
    }

    /// Why there is no sheet, in words that say what to do (web `noSheetKey`): a project with dated
    /// hours off, one not using time and budgets (or a workspace where none does, `feature_off`),
    /// or a viewer who is not its lead or finance. Nil for a plain failure (Retry).
    static func noSheetKey(_ failure: CoreFailure?) -> String? {
        guard case .rejected(_, let code?) = failure else { return nil }
        switch code {
        case "dated_hours_off": return "projects.timesheet.datedOff"
        case "planning_off", "feature_off": return "projects.timesheet.planningOff"
        case "not_allowed": return "projects.timesheet.noAccess"
        default: return nil
        }
    }

    func load() async {
        do {
            sheet = try await client.timesheet(projectId: projectId, month: monthKey)
            failure = nil
        } catch {
            failure = error
            sheet = nil
        }
        loaded = true
    }

    /// A partial month asks first ("Export as it is").
    func export(_ format: TimesheetFormat, confirmed: Bool = false) async {
        if isOffline {
            toast = ToastMessage(text: String(localized: "native.projects.offlineWrite"), systemImage: "icloud.slash")
            return
        }
        guard !exporting else { return }
        exporting = true
        defer { exporting = false }
        do {
            switch try await client.exportTimesheet(projectId: projectId, month: monthKey, format: format, acceptPartial: confirmed) {
            case .needsConfirm: askPartial = format
            case .file(let url): exported = url
            }
        } catch {
            toast = ProjectModel.failureToast(error, "native.projects.exportFailed")
        }
    }
}

struct TimesheetScreen: View {
    let app: AppModel
    let projectId: String
    @State private var model: TimesheetModel?

    var body: some View {
        ZStack {
            if let model { TimesheetList(model: model) } else { ProgressView() }
        }
        .navigationTitle("projects.timesheet.tab")
        .task(id: app.current) {
            model = app.client.map { TimesheetModel(client: $0.projects, projectId: projectId) }
            model?.isOffline = app.isOffline
            await model?.load()
        }
        .onChange(of: app.isOffline) { _, offline in model?.isOffline = offline }
    }
}

struct TimesheetList: View {
    @Bindable var model: TimesheetModel

    var body: some View {
        List {
            Section {
                HStack {
                    Button { Task { await model.step(-1) } } label: { Image(systemName: "chevron.left") }
                        .accessibilityLabel(Text("projects.timesheet.previous"))
                        .accessibilityIdentifier("timesheet-previous")
                    Spacer()
                    Text(model.monthTitle).font(.headline).accessibilityIdentifier("timesheet-month")
                    Spacer()
                    Button { Task { await model.step(1) } } label: { Image(systemName: "chevron.right") }
                        .accessibilityLabel(Text("projects.timesheet.next"))
                        .accessibilityIdentifier("timesheet-next")
                }
                .buttonStyle(.borderless)
            }
            if let sheet = model.sheet {
                if sheet.lines.isEmpty, !sheet.message.isEmpty {
                    Section { Text(sheet.message).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("timesheet-unavailable") }
                } else if sheet.lines.isEmpty {
                    Section { Text("projects.timesheet.empty").foregroundStyle(.secondary).accessibilityIdentifier("timesheet-empty") }
                } else {
                    Section {
                        ForEach(sheet.lines) { line in
                            VStack(alignment: .leading, spacing: 2) {
                                HStack {
                                    Text(line.date).font(.subheadline.weight(.medium))
                                    Spacer()
                                    Text(line.hours).monospacedDigit()
                                }
                                Text(line.person).font(.footnote)
                                Text(line.task).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                            }
                            .accessibilityElement(children: .combine)
                        }
                        LabeledContent("projects.timesheet.total") { Text(sheet.total).monospacedDigit().bold() }
                    } footer: {
                        if !sheet.coverage.isEmpty { Text(sheet.coverage) }
                    }
                    Section {
                        Button("projects.timesheet.exportPdf") { Task { await model.export(.pdf) } }
                            .accessibilityIdentifier("timesheet-export-pdf")
                        Button("projects.timesheet.exportCsv") { Task { await model.export(.csv) } }
                            .accessibilityIdentifier("timesheet-export-csv")
                        if model.exporting { Text("native.projects.exporting").foregroundStyle(.secondary) }
                    } footer: {
                        Text("native.projects.attachOnWeb")
                    }
                    .disabled(model.exporting)
                }
            }
            Section {
                Text("projects.timesheet.whoSees").font(.footnote).foregroundStyle(.secondary)
                Text("projects.timesheet.not").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .listStyle(.insetGrouped)
        .overlay {
            if !model.loaded {
                ProgressView()
            } else if model.sheet == nil, let key = TimesheetModel.noSheetKey(model.failure) {
                Text(LocalizedStringKey(key))
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
                    .padding()
                    .accessibilityIdentifier("timesheet-refused")
            } else if model.sheet == nil, model.failure != nil {
                ErrorState(title: "native.projects.timesheetFailed", id: "timesheet-error") { Task { await model.load() } }
            }
        }
        .toast($model.toast)
        .confirmationDialog("projects.timesheet.partialAsk", isPresented: Binding(
            get: { model.askPartial != nil }, set: { if !$0 { model.askPartial = nil } }), titleVisibility: .visible
        ) {
            Button("projects.timesheet.exportAnyway") {
                if let format = model.askPartial { Task { await model.export(format, confirmed: true) } }
                model.askPartial = nil
            }
            .accessibilityIdentifier("timesheet-export-anyway")
        }
        .quickLookPreview($model.exported)
        .accessibilityIdentifier("timesheet-screen")
    }
}

// ---- reconcile -----------------------------------------------------------------------

/// Planned vs done (charter `app-tab:projects:reconcile`): the card as the server words it
/// (`reconcile_get`); a network failure says so with Retry, a missing card says it cannot open.
struct ReconcileScreen: View {
    let app: AppModel
    let reconciliationId: String
    @State private var card: ReconcileCard?
    @State private var loaded = false
    @State private var failure: CoreFailure?

    var body: some View {
        List {
            if let card {
                Section {
                    Text(card.title).font(.headline).fixedSize(horizontal: false, vertical: true)
                    if let sub = card.sub { Text(sub).fixedSize(horizontal: false, vertical: true) }
                    if let cover = card.cover { Text(cover).font(.footnote).foregroundStyle(.secondary) }
                }
                if card.noticeTitle != nil || card.noticeText != nil {
                    Section {
                        if let t = card.noticeTitle { Text(t).font(.subheadline.weight(.semibold)) }
                        if let t = card.noticeText { Text(t).fixedSize(horizontal: false, vertical: true) }
                    }
                }
                ForEach(card.groups) { group in
                    Section(group.label) {
                        ForEach(group.rows) { row in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(row.name).fixedSize(horizontal: false, vertical: true)
                                if let why = row.why { Text(why).font(.footnote).foregroundStyle(.secondary) }
                                figures(row).font(.footnote).foregroundStyle(.secondary)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
                if !card.notes.isEmpty || card.foot != nil {
                    Section {
                        ForEach(card.notes, id: \.self) { Text($0).font(.footnote) }
                        if let foot = card.foot { Text(foot).font(.footnote).foregroundStyle(.secondary) }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .overlay {
            if !loaded {
                ProgressView()
            } else if card == nil, let failure {
                if CapacityModel.isTimeBudgetsOff(failure) {
                    // No project of the workspace uses time and budgets: as Capacity says it (P8-F85).
                    EmptyState(
                        title: "projects.capacity.offTitle", systemImage: "chart.bar.doc.horizontal",
                        message: "projects.capacity.offBody", id: "reconcile-off")
                } else if case .rejected = failure {
                    EmptyState(title: "projects.reconcileCard.none", systemImage: "chart.bar.doc.horizontal", id: "reconcile-none")
                } else {
                    ErrorState(title: "native.projects.reconcileFailed", id: "reconcile-error") { Task { await load() } }
                }
            }
        }
        .navigationTitle("projects.reconcileCard.tab")
        .task(id: app.current) { await load() }
        .accessibilityIdentifier("reconcile-screen")
    }

    @ViewBuilder
    private func figures(_ row: ReconcileCard.Row) -> some View {
        if let v = row.planned { LabeledContent("native.projects.col.planned", value: v) }
        if let v = row.real { LabeledContent("native.projects.col.spent", value: v) }
        if let v = row.bill { LabeledContent("native.projects.col.billed", value: v) }
    }

    private func load() async {
        guard let client = app.client?.projects else { return }
        do {
            card = try await client.reconcile(id: reconciliationId)
            failure = nil
        } catch {
            failure = error
        }
        loaded = true
    }
}

// ---- automations ---------------------------------------------------------------------
// (ProjectAutomations.swift)
