// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

struct ProjectDestination: View {
    let app: AppModel
    let projectId: String
    @State private var model: ProjectModel?

    var body: some View {
        ZStack {
            if let model { ProjectScreen(model: model, isOffline: app.isOffline, serverOrigin: app.current?.origin) } else { ProgressView() }
        }
        .task(id: app.current) {
            model?.stop()
            model = app.client.map { ProjectModel(client: $0.projects, projectId: projectId) }
            await model?.start()
        }
        .onChange(of: app.isOffline) { _, offline in if !offline { Task { await model?.reload() } } }
        .onDisappear { model?.stop() }
    }
}

struct ProjectScreen: View {
    @Bindable var model: ProjectModel
    var isOffline = false
    var serverOrigin: String?
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var confirmArchive = false
    @State private var lostReason = ""

    var body: some View {
        content
            .navigationTitle(model.project?.name ?? String(localized: "projects.project"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbar }
            .toast($model.toast)
            .refreshable { await model.reload() }
            .confirmationDialog("projects.archiveProjectConfirmTitle", isPresented: $confirmArchive, titleVisibility: .visible) {
                Button("projects.archiveAction", role: .destructive) { Task { await model.archive() } }
                    .accessibilityIdentifier("project-archive-confirm")
            } message: {
                Text(String(format: String(localized: "projects.archiveProjectConfirmBody"), model.project?.name ?? ""))
            }
            .sheet(item: $model.askLostReason) { ask in
                LostReasonSheet(reason: $lostReason) {
                    let reason = lostReason.trimmingCharacters(in: .whitespacesAndNewlines)
                    model.askLostReason = nil
                    lostReason = ""
                    Task { await model.moveDeal(ask.taskId, to: ask.statusId, lostReason: reason.isEmpty ? nil : reason) }
                } cancel: {
                    model.askLostReason = nil
                    lostReason = ""
                }
            }
            .addOnSlot("project:detail:panel")
            .accessibilityIdentifier("project-screen")
    }

    @ViewBuilder
    private var content: some View {
        if let project = model.project {
            // The header sits above the board, not in a top safe-area inset: an inset that grew
            // after the board was drawn (the add-on chips arrive late on a board opened by its
            // link) left the status picker's scroll view laid out under it, a blank band.
            VStack(spacing: 0) {
                header(project)
                if project.archived { archivedBanner }
                if model.isPipeline {
                    DealBoardView(model: model, wide: sizeClass == .regular)
                } else {
                    if model.layout == .board {
                        BoardView(model: model, wide: sizeClass == .regular)
                    } else {
                        TaskTreeList(model: model)
                    }
                }
            }
        } else if model.loaded, let failure = model.failure {
            ErrorState(
                title: "projects.thisProjectCanTBeOpened",
                message: LocalizedStringKey(ProjectsText.failure(failure, fallback: "projects.itMayHaveBeenDeletedOr")),
                id: "project-error"
            ) { Task { await model.reload() } }
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityIdentifier("project-loading")
        }
    }

    private func header(_ project: ProjectDetail) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            // At the accessibility text sizes the key takes its own line: beside the view picker
            // it broke mid-word ("BACK-LOG").
            let keyAndLayout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 8))
            keyAndLayout {
                Text(project.key).font(.caption.monospaced()).foregroundStyle(.secondary)
                    .accessibilityIdentifier("project-key")
                if !model.isPipeline {
                    Picker("native.projects.layout", selection: $model.layout) {
                        Text("projects.kanbanView").tag(ProjectModel.Layout.board)
                        Text("projects.listView").tag(ProjectModel.Layout.list)
                    }
                    .pickerStyle(.segmented)
                    .fixedSize()
                    .accessibilityIdentifier("project-layout")
                }
                if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
            }
            if let description = project.description, !description.isEmpty {
                Text(description).font(.footnote).foregroundStyle(.secondary).lineLimit(3)
            }
            if model.isPipeline, let deals = model.deals { Text(Self.dealLine(deals)).font(.footnote).foregroundStyle(.secondary) }
            filterChips
            AddOnSlotChips(slot: "project:detail:panel", entityId: project.id)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.bar)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("project-header")
    }

    @ViewBuilder
    private var filterChips: some View {
        if !model.filter.isEmpty {
            HStack(spacing: 8) {
                if let release = model.filter.release {
                    Button {
                        model.filter.release = nil
                    } label: {
                        Label(String(format: String(localized: "projects.release.filter.active"), release), systemImage: "xmark")
                    }
                    .buttonStyle(.bordered).controlSize(.small)
                    .accessibilityLabel(Text("projects.release.filter.clear"))
                    .accessibilityIdentifier("project-release-chip")
                }
                if !model.filter.labels.isEmpty {
                    Button {
                        model.filter.labels = [:]
                    } label: {
                        Label(String(format: String(localized: "projects.labels.filter.active"), "\(model.filter.labels.count)"), systemImage: "xmark")
                    }
                    .buttonStyle(.bordered).controlSize(.small)
                    .accessibilityLabel(Text("projects.labels.filter.clear"))
                    .accessibilityIdentifier("project-label-chip")
                }
            }
        }
    }

    private var archivedBanner: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("projects.thisProjectIsArchivedOpenThe").font(.subheadline).fixedSize(horizontal: false, vertical: true)
            if model.abilities.projectsWrite {
                Button("projects.restoreProject") { Task { await model.restore() } }
                    .buttonStyle(.bordered)
                    .disabled(isOffline || model.busy)
                    .accessibilityIdentifier("project-restore")
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LiaisonColor.cardBackground)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("project-archived")
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        if let project = model.project {
            if model.canEdit {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink(value: AppDestination.newTask(projectId: project.id, statusId: nil, parentTaskId: nil)) {
                        Label(model.isPipeline ? "projects.deals.newDeal" : "projects.newTask", systemImage: "plus")
                    }
                    .disabled(isOffline)
                    .accessibilityIdentifier("project-new-task")
                }
            }
            ToolbarItem(placement: .topBarTrailing) { actionsMenu(project) }
        }
    }

    private func actionsMenu(_ project: ProjectDetail) -> some View {
        Menu {
            Section {
                NavigationLink(value: AppDestination.projectStatuses(projectId: project.id)) {
                    Label("projects.statuses", systemImage: "rectangle.split.3x1")
                }
                NavigationLink(value: AppDestination.projectFields(projectId: project.id)) {
                    Label("projects.fields.manage", systemImage: "list.bullet.rectangle")
                }
                NavigationLink(value: AppDestination.projectAutomations(projectId: project.id)) {
                    Label("projects.automations.title", systemImage: "gearshape.2")
                }
                if project.timeBudgets, model.abilities.datedSheetRead {
                    NavigationLink(value: AppDestination.projectTimesheet(projectId: project.id)) {
                        Label("projects.timesheet.tab", systemImage: "clock")
                    }
                }
            }
            Section {
                if !model.releases.isEmpty {
                    Picker(selection: $model.filter.release) {
                        Text("projects.labels.none").tag(String?.none)
                        ForEach(model.releases) { r in
                            Text(String(format: String(localized: "projects.release.title"), r.value)).tag(Optional(r.value))
                        }
                    } label: {
                        Label("projects.release.filter.menuLabel", systemImage: "shippingbox")
                    }
                    .pickerStyle(.menu)
                }
                if !model.labelGroups.isEmpty {
                    Menu {
                        ForEach(model.labelGroups) { group in
                            Picker(group.name, selection: Binding(
                                get: { model.filter.labels[group.id] },
                                set: { model.filter.labels[group.id] = $0 })
                            ) {
                                Text("projects.labels.none").tag(String?.none)
                                ForEach(group.values) { v in Text(v.name).tag(Optional(v.id)) }
                            }
                            .pickerStyle(.menu)
                        }
                    } label: {
                        Label("projects.labels.filter.menuLabel", systemImage: "tag")
                    }
                }
                NavigationLink(value: AppDestination.projectTrash(projectId: project.id)) {
                    Label("projects.trash", systemImage: "trash")
                }
            }
            Section {
                if let link = ProjectLinks.project(serverOrigin, project.id) {
                    Button {
                        UIPasteboard.general.url = link
                        model.toast = ToastMessage(text: String(localized: "native.projects.linkCopied"))
                    } label: {
                        Label("native.projects.copyLink", systemImage: "link")
                    }
                    .accessibilityIdentifier("project-copy-link")
                }
                if model.abilities.projectsWrite {
                    if project.archived {
                        Button { Task { await model.restore() } } label: {
                            Label("projects.restoreProject", systemImage: "arrow.uturn.backward")
                        }
                        .disabled(isOffline)
                    } else {
                        NavigationLink(value: AppDestination.editProject(projectId: project.id)) {
                            Label("projects.editProject", systemImage: "pencil")
                        }
                        Button(role: .destructive) { confirmArchive = true } label: {
                            Label("projects.archiveProject", systemImage: "archivebox")
                        }
                        .disabled(isOffline)
                        .accessibilityIdentifier("project-archive")
                    }
                }
            }
        } label: {
            Label("projects.projectActions", systemImage: "ellipsis.circle")
        }
        .accessibilityIdentifier("project-actions")
    }

    static func dealLine(_ deals: DealBoard) -> String {
        switch (deals.openCount, deals.openAmount) {
        case (1, let amount?): String(format: String(localized: "projects.deals.sublineOne"), amount)
        case (let n, let amount?): String(format: String(localized: "projects.deals.subline"), "\(n)", amount)
        case (1, nil): String(localized: "projects.deals.sublineNoAmountOne")
        case (let n, nil): String(format: String(localized: "projects.deals.sublineNoAmount"), "\(n)")
        }
    }
}

/// The web addresses the app copies (the server's own origin only).
enum ProjectLinks {
    static func project(_ origin: String?, _ id: String) -> URL? {
        origin.flatMap { URL(string: "\($0)/projects/\(id)") }
    }

    static func task(_ origin: String?, _ taskId: String) -> URL? {
        origin.flatMap { URL(string: "\($0)/projects/tasks/\(taskId)") }
    }
}

// ---- board ---------------------------------------------------------------------------

/// The board. Phone: one full-width lane per status, swiped sideways (paging). iPad: the
/// columns side by side, with drag between them as well as the status menu.
struct BoardView: View {
    let model: ProjectModel
    let wide: Bool
    /// The phone's lane on screen (the status picker and the swipe share it).
    @State private var shown: String?
    /// The chip the picker keeps in view (follows `shown`; its own, so scrolling the chips never moves the lane).
    @State private var chip: String?

    var body: some View {
        let lanes = model.lanes
        VStack(spacing: 0) {
            if !wide && lanes.count > 1 { statusPicker(lanes) }
            if wide {
                // Each lane is as tall as the board below the header. Measured here rather than with
                // `containerRelativeFrame(.vertical)`: beside a list (iPad) that container is the
                // whole split column, and the lanes were drawn a header's height lower than their
                // frames, under a band of empty board.
                GeometryReader { board in lanesScroll(lanes) { $0.frame(height: board.size.height) } }
            } else {
                // The phone: one full-screen lane at a time, sized by its scroll view. A GeometryReader
                // here (the iPad's measure) left the status picker above it laid out but not drawn.
                lanesScroll(lanes) { $0.containerRelativeFrame(.vertical) }
            }
        }
        .background(LiaisonColor.screenBackground)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("project-board")
        .onAppear { shown = BoardView.openingLane(lanes, wide: wide, shown: shown) }
        .onChange(of: lanes.map(\.tasks.count)) { _, _ in shown = BoardView.openingLane(model.lanes, wide: wide, shown: shown) }
    }

    private func lanesScroll<Sized: View>(_ lanes: [BoardLane], height: @escaping (AnyView) -> Sized) -> some View {
        ScrollView(.horizontal) {
            LazyHStack(alignment: .top, spacing: wide ? 12 : 0) {
                ForEach(lanes) { lane in
                    height(AnyView(LaneView(model: model, lane: lane, wide: wide)
                        .containerRelativeFrame(.horizontal) { length, _ in wide ? min(320, length) : length }))
                        .id(lane.id)
                }
            }
            .scrollTargetLayout()
            .padding(.horizontal, wide ? 12 : 0)
        }
        .scrollPosition(id: $shown)
        .scrollTargetBehavior(.viewAligned)
        .scrollIndicators(.hidden)
    }

    /// The phone opens on the first lane that holds work: a board whose first status is empty
    /// (no backlog yet) read as an empty project. A lane the person picked is kept.
    static func openingLane(_ lanes: [BoardLane], wide: Bool, shown: String?) -> String? {
        guard !wide, shown == nil, lanes.first?.tasks.isEmpty == true else { return shown }
        return lanes.first(where: { !$0.tasks.isEmpty })?.id ?? shown
    }

    /// The phone's status picker: one chip per lane with its count; swiping moves it too.
    /// It follows the lane on screen through its own horizontal scroll position: a
    /// `ScrollViewReader.scrollTo(_:anchor: .center)` also centred the chips vertically in a scroll
    /// view that reaches up under the header, and hid them there (a blank band, now and then).
    private func statusPicker(_ lanes: [BoardLane]) -> some View {
        ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(lanes) { lane in
                        let selected = (shown ?? lanes.first?.id) == lane.id
                        Button {
                            withAnimation(.snappy) { shown = lane.id }
                        } label: {
                            Text(String(format: String(localized: "native.projects.laneCount"), ProjectStatusText.display(lane.status.label), "\(lane.tasks.count)"))
                                .font(.subheadline.weight(selected ? .semibold : .regular))
                        }
                        .buttonStyle(.bordered)
                        .tint(selected ? LiaisonColor.accent : .secondary)
                        .id(lane.id)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("lane-pick.\(lane.status.label)")
                    }
                }
                .scrollTargetLayout()
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
        }
        .scrollIndicators(.hidden)
        .scrollPosition(id: $chip, anchor: .center)
        .fixedSize(horizontal: false, vertical: true)
        .onChange(of: shown) { _, id in withAnimation { chip = id } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("project-status-picker")
    }
}

struct LaneView: View {
    let model: ProjectModel
    let lane: BoardLane
    let wide: Bool
    @State private var targeted = false

    var body: some View {
        ScrollView(.vertical) {
            LazyVStack(alignment: .leading, spacing: 8, pinnedViews: [.sectionHeaders]) {
                Section {
                    ForEach(lane.tasks) { task in
                        NavigationLink(value: AppDestination.task(projectId: task.projectId, taskId: task.id)) {
                            TaskCard(task: task, showChecklist: model.project?.checklistOnCards ?? false)
                        }
                        .buttonStyle(.plain)
                        .contextMenu { MoveMenuItems(model: model, task: task) }
                        .modifier(DraggableTask(enabled: wide && model.canEdit, id: task.id))
                        .accessibilityIdentifier("task-card.\(task.key ?? task.id)")
                    }
                    if lane.tasks.isEmpty {
                        Text("projects.noTasks").font(.footnote).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 8)
                    }
                } header: {
                    HStack {
                        Text(verbatim: ProjectStatusText.display(lane.status.label)).font(.headline)
                        Text(lane.tasks.count, format: .number).font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 8)
                    .background(LiaisonColor.screenBackground)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("lane-header.\(lane.status.label)")
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(targeted ? LiaisonColor.accentWash : .clear, in: RoundedRectangle(cornerRadius: LiaisonRadius.well))
        .dropDestination(for: String.self) { ids, _ in
            guard wide, model.canEdit, let id = ids.first else { return false }
            Task { await model.move(id, to: lane.status.id) }
            return true
        } isTargeted: { targeted = wide && $0 }
        .accessibilityIdentifier("lane.\(lane.status.label)")
    }
}

private struct DraggableTask: ViewModifier {
    let enabled: Bool
    let id: String
    func body(content: Content) -> some View {
        if enabled { content.draggable(id) } else { content }
    }
}

/// "Move to…" a status: the phone's way to move (never drag only).
struct MoveMenuItems: View {
    let model: ProjectModel
    let task: TaskRow

    var body: some View {
        let targets = model.moveTargets(task)
        if !targets.isEmpty {
            Menu("native.projects.moveTo") {
                ForEach(targets) { status in
                    Button(ProjectStatusText.display(status.label)) { Task { await model.move(task.id, to: status.id) } }
                }
            }
        }
    }
}

/// A board card: key, title, "Release {release}", labels, checklist counter, due date.
struct TaskCard: View {
    let task: TaskRow
    var showChecklist = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if task.blocked {
                    Circle().fill(.secondary).frame(width: 6, height: 6)
                        .accessibilityLabel(Text("projects.blocked"))
                }
                if let key = task.key { Text(key).font(.caption.monospaced()).foregroundStyle(.secondary) }
                Spacer(minLength: 0)
                if let assignee = task.assignee { Avatar(name: assignee.name, seed: assignee.id, baseSize: 22) }
            }
            Text(task.title).font(.subheadline.weight(.medium)).foregroundStyle(.primary)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            if let release = task.release {
                Text(String(format: String(localized: "projects.release.title"), release))
                    .font(.caption).foregroundStyle(.secondary)
            }
            if !task.labels.isEmpty {
                FlowLabels(labels: task.labels)
            }
            HStack(spacing: 10) {
                if showChecklist, let c = task.checklist, c.total > 0 {
                    Label(String(format: String(localized: "projects.checklist.detail.complete"), "\(c.complete)", "\(c.total)"), systemImage: "checklist")
                }
                if let due = ProjectDates.day(task.dueDate) { Label(due, systemImage: "calendar") }
            }
            .font(.caption).foregroundStyle(.secondary)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

struct FlowLabels: View {
    let labels: [TaskLabel]
    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) { chips }
            VStack(alignment: .leading, spacing: 4) { chips }
        }
    }

    @ViewBuilder
    private var chips: some View {
        ForEach(labels) { label in
            Text(String(format: String(localized: "projects.labels.chip"), label.groupName, label.valueName))
                .font(.caption2)
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(LiaisonColor.wellBackground, in: Capsule())
        }
    }
}

// ---- list ----------------------------------------------------------------------------

/// The list view: a tree with subtasks, blocked dot, key, title, due date and the status pill.
struct TaskTreeList: View {
    let model: ProjectModel

    var body: some View {
        List {
            ForEach(model.treeRows) { task in
                NavigationLink(value: AppDestination.task(projectId: task.projectId, taskId: task.id)) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if task.blocked { Circle().fill(.secondary).frame(width: 6, height: 6) }
                        if let key = task.key { Text(key).font(.caption.monospaced()).foregroundStyle(.secondary) }
                        Text(task.title).fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 4)
                        if let label = model.statusLabel(task.statusId) { Pill(text: ProjectStatusText.display(label)) }
                    }
                    .padding(.leading, CGFloat(min(task.depth, 4)) * 16)
                    .accessibilityElement(children: .combine)
                }
                .contextMenu { MoveMenuItems(model: model, task: task) }
                .accessibilityIdentifier("task-row.\(task.key ?? task.id)")
            }
        }
        .listStyle(.plain)
        .overlay {
            if model.treeRows.isEmpty {
                EmptyState(title: "projects.noTasks", systemImage: "checklist", id: "project-tasks-empty")
            }
        }
        .accessibilityIdentifier("project-list")
    }
}

// ---- deals ---------------------------------------------------------------------------

/// The pipeline's deal board: amount (or "Needs deal access" / "No amount"), owner, next step,
/// quiet time (order says it, never colour), won / lost dates; moves through a menu with Undo.
struct DealBoardView: View {
    let model: ProjectModel
    let wide: Bool

    var body: some View {
        if let board = model.deals {
            // Columns as tall as the board, measured (see BoardView: not the split column's height).
            GeometryReader { area in
                ScrollView(.horizontal) {
                    LazyHStack(alignment: .top, spacing: wide ? 12 : 0) {
                        ForEach(board.columns) { column in
                            dealColumn(column, board: board)
                                .containerRelativeFrame(.horizontal) { length, _ in wide ? min(320, length) : length }
                                .frame(height: area.size.height)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollTargetBehavior(.viewAligned)
                .scrollIndicators(.hidden)
            }
            .background(LiaisonColor.screenBackground)
            .safeAreaInset(edge: .bottom) { undoBar }
            .accessibilityElement(children: .contain)
        .accessibilityIdentifier("deal-board")
        } else if model.dealsFailure != nil {
            ErrorState(title: "projects.deals.boardFailed", id: "deal-board-error") { Task { await model.loadDeals() } }
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func dealColumn(_ column: DealColumn, board: DealBoard) -> some View {
        ScrollView(.vertical) {
            LazyVStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(column.label).font(.headline)
                    Text(column.count, format: .number).foregroundStyle(.secondary).monospacedDigit()
                }
                .padding(.vertical, 8)
                ForEach(column.deals) { deal in
                    NavigationLink(value: AppDestination.task(projectId: model.projectId, taskId: deal.taskId)) {
                        DealCardView(deal: deal)
                    }
                    .buttonStyle(.plain)
                    .contextMenu {
                        if model.canEdit {
                            Menu("native.projects.moveTo") {
                                ForEach(board.columns.filter { $0.statusId != column.statusId }) { target in
                                    Button(target.label) { model.requestDealMove(deal.taskId, to: target.statusId) }
                                }
                            }
                        }
                    }
                    .accessibilityIdentifier("deal-card.\(deal.key)")
                }
            }
            .padding(.horizontal, 16)
        }
        .accessibilityIdentifier("deal-column.\(column.label)")
    }

    @ViewBuilder
    private var undoBar: some View {
        if model.lastDealMove != nil {
            Button("projects.deals.undo") { Task { await model.undoDealMove() } }
                .buttonStyle(.glass)
                .padding(.bottom, 8)
                .accessibilityIdentifier("deal-undo")
        }
    }
}

struct DealCardView: View {
    let deal: DealCard

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(deal.key).font(.caption.monospaced()).foregroundStyle(.secondary)
            Text(deal.title).font(.subheadline.weight(.medium)).fixedSize(horizontal: false, vertical: true)
            Text(amountLine).font(.footnote)
            if let owner = deal.owner { Label(owner, systemImage: "person").font(.caption).foregroundStyle(.secondary) }
            if let next = deal.nextStep {
                Text(String(format: String(localized: "projects.deals.next"), next)).font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let quiet = quietLine { Text(quiet).font(.caption).foregroundStyle(.secondary) }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var amountLine: String {
        if deal.amountHidden { return String(localized: "projects.deals.needsDealAccess") }
        return deal.amount ?? String(localized: "projects.deals.noAmount")
    }

    private var quietLine: String? {
        guard deal.closedAt == nil, let days = deal.quietDays else { return nil }
        switch days {
        case 0: return String(localized: "projects.deals.activeToday")
        case 1: return String(localized: "projects.deals.quietOne")
        default: return String(format: String(localized: "projects.deals.quietMany"), "\(days)")
        }
    }
}

/// "Why was it lost? (optional)" before a deal moves to a lost stage (a full-height sheet).
struct LostReasonSheet: View {
    @Binding var reason: String
    let submit: () -> Void
    let cancel: () -> Void

    var body: some View {
        NavigationStack {
            Form {
                TextField("projects.deals.lostReasonPlaceholder", text: $reason, axis: .vertical)
                    .lineLimit(3...8)
                    .accessibilityIdentifier("deal-lost-reason")
            }
            .navigationTitle("projects.deals.lostReason")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("native.kit.cancel", action: cancel) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("projects.deals.markLost", action: submit).accessibilityIdentifier("deal-lost-submit")
                }
            }
        }
        .presentationDetents([.large])
    }
}

// ---- trash ---------------------------------------------------------------------------

struct ProjectTrashScreen: View {
    let app: AppModel
    let projectId: String
    @State private var model: ProjectTrashModel?

    var body: some View {
        List {
            Section {
                ForEach(model?.rows ?? []) { task in
                    HStack {
                        VStack(alignment: .leading) {
                            if let key = task.key { Text(key).font(.caption.monospaced()).foregroundStyle(.secondary) }
                            Text(task.title).fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer()
                        Button("projects.restoreTask") { Task { await model?.putBack(task.id) } }
                            .buttonStyle(.bordered)
                            .disabled(app.isOffline || model?.busy == true)
                            .accessibilityIdentifier("trash-put-back.\(task.key ?? task.id)")
                    }
                }
            } footer: {
                Text("projects.trashHint")
            }
        }
        .listStyle(.insetGrouped)
        .overlay {
            if let model, model.loaded, model.rows.isEmpty {
                if model.failure != nil {
                    ErrorState(title: "projects.trashLoadFailed", id: "trash-error") { Task { await model.load() } }
                } else {
                    EmptyState(title: "projects.trashEmpty", systemImage: "trash", id: "trash-empty")
                }
            }
        }
        .toast(Binding(get: { model?.toast }, set: { model?.toast = $0 }))
        .navigationTitle("projects.trash")
        .task(id: app.current) {
            model = app.client.map { ProjectTrashModel(client: $0.projects, projectId: projectId) }
            await model?.load()
        }
        .accessibilityIdentifier("project-trash")
    }
}
