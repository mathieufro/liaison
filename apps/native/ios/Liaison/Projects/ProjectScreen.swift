// SPDX-License-Identifier: FSL-1.1-ALv2
@preconcurrency import LiaisonCore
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
    @State private var showAbout = false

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
            .sheet(isPresented: $showAbout) {
                if let project = model.project { ProjectAboutSheet(project: project) }
            }
            .onChange(of: model.layout) { _, _ in Haptics.play(.selection) }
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

    /// The compact header under the bar (Linear's project header): the icon and name live in the
    /// bar; here the key, "About" when there is a description, the deal totals, the filters and
    /// the add-on chips. At the accessibility text sizes the key takes its own line: beside
    /// another control it broke mid-word ("BACK-LOG").
    private func header(_ project: ProjectDetail) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            let keyLine = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6)) : AnyLayout(HStackLayout(spacing: 8))
            keyLine {
                Text(verbatim: project.key).font(.caption.monospaced()).foregroundStyle(.tertiary)
                    .accessibilityIdentifier("project-key")
                if model.isPipeline, let deals = model.deals, !typeSize.isAccessibilitySize {
                    Text(Self.dealLine(deals)).font(.footnote).foregroundStyle(.secondary)
                }
                if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                if let description = project.description, !description.isEmpty {
                    Button {
                        showAbout = true
                    } label: {
                        Label("native.projects.about", systemImage: "info.circle").font(.subheadline)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("project-about")
                }
            }
            if model.isPipeline, let deals = model.deals, typeSize.isAccessibilitySize {
                Text(Self.dealLine(deals)).font(.footnote).foregroundStyle(.secondary)
            }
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
            ToolbarItem(placement: .principal) {
                // The project's colour and icon beside its name, as Linear's project header.
                HStack(spacing: 8) {
                    ProjectIcon(icon: project.icon, color: project.color, key: project.key, side: 24)
                    Text(verbatim: project.name).font(.headline).lineLimit(1)
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("project-title")
            }
            if !model.isPipeline {
                ToolbarItem(placement: .topBarTrailing) { layoutMenu }
            }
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

    /// Board or list, as a menu in the bar (Linear's display menu), not a segmented capsule.
    private var layoutMenu: some View {
        Menu {
            Picker("native.projects.layout", selection: $model.layout) {
                Label("projects.kanbanView", systemImage: "rectangle.split.3x1").tag(ProjectModel.Layout.board)
                Label("projects.listView", systemImage: "list.bullet").tag(ProjectModel.Layout.list)
            }
        } label: {
            Label("native.projects.layout", systemImage: model.layout == .board ? "rectangle.split.3x1" : "list.bullet")
        }
        .accessibilityValue(Text(model.layout == .board ? "projects.kanbanView" : "projects.listView"))
        .accessibilityIdentifier("project-layout")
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

/// "About": the project's description, owner and key on a sheet, so the board keeps the screen.
struct ProjectAboutSheet: View {
    let project: ProjectDetail
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 12) {
                        ProjectIcon(icon: project.icon, color: project.color, key: project.key)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: project.name).font(.title3.weight(.semibold))
                                .fixedSize(horizontal: false, vertical: true)
                            Text(verbatim: project.key).font(.caption.monospaced()).foregroundStyle(.tertiary)
                        }
                    }
                    if let description = project.description, !description.isEmpty {
                        Text((try? AttributedString(markdown: description, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(description))
                            .font(.body)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("project-about-description")
                    }
                    if let owner = project.owner {
                        HStack(spacing: 8) {
                            Avatar(name: owner.name, seed: owner.id, baseSize: 24)
                            Text(verbatim: owner.name).font(.subheadline).foregroundStyle(.secondary)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .navigationTitle("native.projects.about")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("native.kit.done") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
        .accessibilityIdentifier("project-about-sheet")
    }
}

/// A status's mark (Linear's status icons): a done status as a filled check, any other as a dot,
/// in the status's own colour. Hidden from VoiceOver: the status's name is always beside it.
struct StatusGlyph: View {
    let status: ProjectStatus

    var body: some View {
        let tint = ProjectColors.color(status.color) ?? Color.secondary
        Group {
            if status.terminal {
                Image(systemName: "checkmark.circle.fill").font(.footnote.weight(.semibold))
            } else {
                Image(systemName: "circle.fill").font(.system(size: 8))
            }
        }
        .foregroundStyle(tint)
        .accessibilityHidden(true)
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
                            HStack(spacing: 6) {
                                StatusGlyph(status: lane.status)
                                Text(String(format: String(localized: "native.projects.laneCount"), ProjectStatusText.display(lane.status.label), "\(lane.tasks.count)"))
                                    .font(.subheadline.weight(selected ? .semibold : .regular))
                            }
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
                            TaskCard(task: task, showChecklist: model.project?.checklistOnCards ?? false, done: lane.status.terminal)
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
                    // The column's header (Linear): status mark, name, count.
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        StatusGlyph(status: lane.status)
                        Text(verbatim: ProjectStatusText.display(lane.status.label)).font(.subheadline.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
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

/// A board card (Linear's issue card): the key small and quiet, the title, release and labels as
/// pills, then a footer with the priority glyph, the checklist counter, the due date (red only
/// once it is past and the task is not done) and the assignee's avatar trailing.
struct TaskCard: View {
    let task: TaskRow
    var showChecklist = false
    /// The task sits in a done status: its due date never reads as overdue.
    var done = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if task.blocked {
                    Image(systemName: "nosign").font(.caption.weight(.semibold)).foregroundStyle(LiaisonColor.danger)
                        .accessibilityLabel(Text("projects.blocked"))
                }
                if let key = task.key { Text(verbatim: key).font(.caption.monospaced()).foregroundStyle(.tertiary) }
            }
            Text(task.title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            if task.release != nil || !task.labels.isEmpty {
                FlowLabels(labels: task.labels, release: task.release)
            }
            if hasFooter {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        footerItems
                        Spacer(minLength: 0)
                        avatar
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        footerItems
                        avatar
                    }
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LiaisonColor.cardBackground, in: RoundedRectangle(cornerRadius: LiaisonRadius.well, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private var checklist: ChecklistSummary? {
        guard showChecklist, let c = task.checklist, c.total > 0 else { return nil }
        return c
    }

    private var hasFooter: Bool {
        task.priority != .normal || checklist != nil || task.dueDate != nil || task.assignee != nil
    }

    @ViewBuilder
    private var footerItems: some View {
        if task.priority != .normal { PriorityGlyph(priority: task.priority) }
        if let c = checklist {
            Label(String(format: String(localized: "projects.checklist.detail.complete"), "\(c.complete)", "\(c.total)"), systemImage: "checklist")
                .font(.caption).foregroundStyle(.secondary)
        }
        if let due = ProjectDates.day(task.dueDate) {
            DueChip(text: due, overdue: ProjectDates.isOverdue(task.dueDate, done: done))
        }
    }

    @ViewBuilder
    private var avatar: some View {
        if let assignee = task.assignee { Avatar(name: assignee.name, seed: assignee.id, baseSize: 20) }
    }
}

/// A priority as the web's glyph (high orange, urgent red, low and normal neutral); VoiceOver
/// reads "Priority: High".
struct PriorityGlyph: View {
    let priority: TaskPriority

    var body: some View {
        Text(verbatim: BrandColours.shared.TICKET_PRIORITY_GLYPH[priority.rawValue] ?? "-")
            .font(.caption.weight(.bold))
            .foregroundStyle(LiaisonColor.ticketPriority(priority.rawValue) ?? Color.secondary)
            .accessibilityLabel(Text(String(format: String(localized: "native.projects.priorityValue"), priority.label)))
    }
}

/// A due date as a pill: neutral, red only once it is past (D33); VoiceOver says "Overdue".
struct DueChip: View {
    let text: String
    let overdue: Bool

    var body: some View {
        Pill(text: text, tone: overdue ? LiaisonColor.danger : nil)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(overdue ? String(format: String(localized: "native.projects.dueOverdue"), text) : text))
    }
}

/// A task's release and label values as pills that wrap onto the next line.
struct FlowLabels: View {
    let labels: [TaskLabel]
    var release: String? = nil

    var body: some View {
        WrapLayout(spacing: 4, lineSpacing: 4) {
            if let release {
                Pill(text: String(format: String(localized: "projects.release.title"), release))
            }
            ForEach(labels) { label in
                Pill(text: String(format: String(localized: "projects.labels.chip"), label.groupName, label.valueName))
            }
        }
    }
}

// ---- list ----------------------------------------------------------------------------

/// The list view: a tree with subtasks, each row as Linear's: status mark, key, title, then the
/// due date and the assignee; blocked shows its mark.
struct TaskTreeList: View {
    let model: ProjectModel

    var body: some View {
        List {
            ForEach(model.treeRows) { task in
                NavigationLink(value: AppDestination.task(projectId: task.projectId, taskId: task.id)) {
                    TaskListRow(task: task, status: model.project?.statuses.first { $0.id == task.statusId })
                        .padding(.leading, CGFloat(min(task.depth, 4)) * 16)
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

struct TaskListRow: View {
    let task: TaskRow
    let status: ProjectStatus?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            if let status { StatusGlyph(status: status) }
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if task.blocked {
                        Image(systemName: "nosign").font(.caption.weight(.semibold)).foregroundStyle(LiaisonColor.danger)
                            .accessibilityLabel(Text("projects.blocked"))
                    }
                    if let key = task.key { Text(verbatim: key).font(.caption.monospaced()).foregroundStyle(.tertiary) }
                    if let status { Text(verbatim: ProjectStatusText.display(status.label)).font(.caption).foregroundStyle(.secondary) }
                }
                Text(task.title).font(.body).fixedSize(horizontal: false, vertical: true)
                if task.priority != .normal || task.dueDate != nil || task.assignee != nil {
                    HStack(spacing: 8) {
                        if task.priority != .normal { PriorityGlyph(priority: task.priority) }
                        if let due = ProjectDates.day(task.dueDate) {
                            DueChip(text: due, overdue: ProjectDates.isOverdue(task.dueDate, done: status?.terminal ?? false))
                        }
                        if let assignee = task.assignee { Avatar(name: assignee.name, seed: assignee.id, baseSize: 20) }
                    }
                }
            }
        }
        .accessibilityElement(children: .combine)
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
