// SPDX-License-Identifier: FSL-1.1-ALv2
import SwiftUI

/// Opens the projects home on the current server's client.
struct ProjectsHomeDestination: View {
    let app: AppModel
    @State private var model: ProjectsHomeModel?

    var body: some View {
        ZStack {
            if let model { ProjectsHomeScreen(model: model, isOffline: app.isOffline) } else { ProgressView() }
        }
        .task(id: app.current) {
            model?.stop()
            model = app.client.map { ProjectsHomeModel(client: $0.projects) }
            await model?.start()
        }
        .onChange(of: app.isOffline) { _, offline in if !offline { Task { await model?.reload() } } }
        .onDisappear { model?.stop() }
    }
}

struct ProjectsHomeScreen: View {
    @Bindable var model: ProjectsHomeModel
    var isOffline = false

    var body: some View {
        List {
            header
            if model.filter.isActive {
                filteredSection
            } else {
                projectsSection
            }
            Section {
                NavigationLink(value: AppDestination.projectsArchived) {
                    Label("projects.archivedProjects", systemImage: "archivebox")
                }
                .accessibilityIdentifier("projects-archived")
                if model.abilities.capacityRead {
                    NavigationLink(value: AppDestination.projectsCapacity) {
                        Label("projects.capacity.tab", systemImage: "person.2")
                    }
                    .accessibilityIdentifier("projects-capacity")
                }
            }
        }
        .listStyle(.insetGrouped)
        .overlay { placeholder }
        .refreshable { await model.reload() }
        .navigationTitle("projects.projects")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { filterMenu }
            if model.abilities.projectsWrite {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink(value: AppDestination.newProject) {
                        Label("projects.newProject", systemImage: "plus")
                    }
                    .disabled(isOffline)
                    .accessibilityIdentifier("projects-new")
                }
            }
        }
        .accessibilityIdentifier("projects-home")
    }

    @ViewBuilder
    private var header: some View {
        if model.loaded, !model.projects.isEmpty {
            Section {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 24) { counts }
                    VStack(alignment: .leading, spacing: 8) { counts }
                }
                .padding(.vertical, 4)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("projects-counts")
            }
        }
    }

    @ViewBuilder
    private var counts: some View {
        countView("projects.active", model.activeCount)
        countView("projects.tasks", model.taskCount)
    }

    private func countView(_ label: LocalizedStringKey, _ value: Int) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value, format: .number).font(.title2.weight(.semibold)).monospacedDigit()
            Text(label).font(.caption).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder
    private var projectsSection: some View {
        if !model.projects.isEmpty {
            Section("projects.activeProjects") {
                ForEach(model.projects) { project in
                    NavigationLink(value: AppDestination.project(id: project.id)) {
                        ProjectCardRow(project: project)
                    }
                    .accessibilityIdentifier("project-row.\(project.key)")
                }
            }
        }
    }

    @ViewBuilder
    private var filteredSection: some View {
        Section {
            if let failure = model.filteredFailure {
                VStack(alignment: .leading, spacing: 8) {
                    Text(ProjectsText.failure(failure, fallback: "native.projects.involvedFailed"))
                        .fixedSize(horizontal: false, vertical: true)
                    Button("native.kit.retry") { Task { await model.loadFiltered() } }
                        .accessibilityIdentifier("projects-filtered-retry")
                }
                .accessibilityIdentifier("projects-filtered-error")
            } else if model.filtered.isEmpty, !model.filteredLoading {
                VStack(alignment: .leading, spacing: 8) {
                    Text("projects.noTasksMatchFilters")
                    Button("projects.clearFilters") { model.clearFilters() }
                        .accessibilityIdentifier("projects-clear-filters")
                }
                .accessibilityIdentifier("projects-filtered-empty")
            } else {
                ForEach(model.filtered) { task in
                    NavigationLink(value: AppDestination.task(projectId: task.projectId, taskId: task.id)) {
                        InvolvedTaskRow(task: task)
                    }
                    .accessibilityIdentifier("projects-filtered-row.\(task.key ?? task.title)")
                }
            }
        } header: {
            if model.filter.involved { Text("projects.recentlyInvolved") }
        }
    }

    private var filterMenu: some View {
        Menu {
            Toggle(isOn: $model.filter.involved) {
                Label("projects.recentlyInvolved", systemImage: "person.crop.circle.badge.clock")
            }
            .accessibilityIdentifier("projects-filter-involved")
            if !model.releases.isEmpty {
                Picker(selection: $model.filter.release) {
                    Text("projects.labels.none").tag(String?.none)
                    ForEach(model.releases) { r in
                        Text(String(format: String(localized: "projects.release.title"), r.value)).tag(Optional(r.value))
                    }
                } label: {
                    Text("projects.release.filter.menuLabel")
                }
            }
            if model.filter.isActive {
                Button("projects.clearFilters", role: .destructive) { model.clearFilters() }
            }
        } label: {
            Label("native.projects.filter", systemImage: model.filter.isActive
                ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
        }
        .accessibilityIdentifier("projects-filter")
    }

    @ViewBuilder
    private var placeholder: some View {
        if model.filter.isActive {
            EmptyView()
        } else if !model.loaded {
            ProgressView().accessibilityIdentifier("projects-loading")
        } else if model.projects.isEmpty, let failure = model.failure {
            ErrorState(
                title: "native.shell.loadFailed",
                message: LocalizedStringKey(ProjectsText.failure(failure, fallback: "native.projects.homeFailed")),
                id: "projects-error"
            ) { Task { await model.reload() } }
        } else if model.projects.isEmpty {
            EmptyState(title: "projects.noActiveProjectsYet", systemImage: "square.grid.3x2", id: "projects-empty")
        }
    }
}

/// A project card: icon in its colour, name, "{count} tasks · updated {date}", the owner.
struct ProjectCardRow: View {
    let project: ProjectSummary

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            ProjectIcon(icon: project.icon, color: project.color, key: project.key)
            VStack(alignment: .leading, spacing: 3) {
                Text(project.name).font(.body.weight(.medium))
                    .fixedSize(horizontal: false, vertical: true)
                Text(ProjectsText.countLine(project))
                    .font(.footnote).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let owner = project.owner {
                    Label(owner.name, systemImage: "person")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
            if project.attentionCount > 0 { CountBadge(count: project.attentionCount) }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

struct ProjectIcon: View {
    let icon: String?
    let color: String?
    let key: String

    var body: some View {
        let tint = ProjectColors.color(color) ?? LiaisonColor.accent
        Group {
            switch ProjectIcon.glyph(icon) {
            case let .emoji(text): Text(verbatim: text)
            case let .symbol(name): Image(systemName: name)
            case .none: Text(verbatim: String(key.prefix(2)))
            }
        }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(tint)
            .frame(minWidth: 36, minHeight: 36)
            .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .accessibilityHidden(true)
    }
}

extension ProjectIcon {
    enum Glyph: Equatable {
        case emoji(String)
        case symbol(String)
    }

    /// The web's icon picker (lucide names, `project-appearance.ts`) as SF Symbols. A stored name is
    /// matched without case or separators ("ListChecks", "list-checks", "globe").
    private static let symbols: [String: String] = [
        "folderkanban": "folder", "listchecks": "checklist", "messagesquare": "bubble.left", "ticket": "ticket",
        "mail": "envelope", "shieldcheck": "checkmark.shield", "calendardays": "calendar", "flag": "flag",
        "star": "star", "globe": "globe", "inbox": "tray", "archive": "archivebox", "search": "magnifyingglass",
        "hourglass": "hourglass", "belloff": "bell.slash", "send": "paperplane", "pencil": "pencil",
        "trash2": "trash", "check": "checkmark", "x": "xmark", "user": "person", "plus": "plus",
        "chevrondown": "chevron.down",
    ]

    /// What a stored icon shows: an emoji as itself, a picker name as its symbol, any other name as
    /// the default project glyph (as on the web, never the name as text), nothing as the key's initials.
    static func glyph(_ icon: String?) -> Glyph? {
        guard let icon, !icon.isEmpty else { return nil }
        if icon.unicodeScalars.contains(where: { $0.properties.isEmojiPresentation || ($0.properties.isEmoji && $0.value > 0xFF) }) {
            return .emoji(icon)
        }
        let key = icon.lowercased().filter { $0.isLetter || $0.isNumber }
        return .symbol(symbols[key] ?? "folder")
    }
}

struct InvolvedTaskRow: View {
    let task: InvolvedTask

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if let key = task.key { Text(key).font(.caption.monospaced()).foregroundStyle(.secondary) }
                Text(task.title).font(.body).fixedSize(horizontal: false, vertical: true)
            }
            Text(task.involvement).font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { meta }
                VStack(alignment: .leading, spacing: 2) { meta }
            }
            .font(.footnote).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var meta: some View {
        Text(task.projectName)
        if let status = task.statusLabel { StatusPill(label: status) }
        if let planned = task.plannedMinutes {
            Text(String(format: String(localized: "projects.time.rowPlanned"), ProjectsText.minutes(planned)))
        }
        if let due = ProjectDates.day(task.dueDate) { Label(due, systemImage: "calendar") }
    }
}

/// A status as a quiet pill (urgency never paints colour).
struct StatusPill: View {
    let label: String
    var body: some View {
        Text(verbatim: ProjectStatusText.display(label))
            .font(.caption.weight(.medium))
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(LiaisonColor.wellBackground, in: Capsule())
            .foregroundStyle(.primary)
    }
}

/// The archived projects, each with its own screen (Restore lives there).
struct ArchivedProjectsScreen: View {
    let app: AppModel
    @State private var model: ArchivedProjectsModel?

    var body: some View {
        List {
            if let model {
                ForEach(model.rows) { project in
                    NavigationLink(value: AppDestination.project(id: project.id)) { ProjectCardRow(project: project) }
                        .accessibilityIdentifier("archived-row.\(project.key)")
                }
            }
        }
        .listStyle(.insetGrouped)
        .overlay {
            if let model, model.loaded, model.rows.isEmpty {
                if model.failure != nil {
                    ErrorState(title: "projects.archivedProjectsLoadFailed", id: "archived-error") { Task { await model.load() } }
                } else {
                    EmptyState(title: "projects.noArchivedProjects", systemImage: "archivebox", id: "archived-empty")
                }
            } else if model?.loaded != true {
                ProgressView()
            }
        }
        .navigationTitle("projects.archivedProjects")
        .task(id: app.current) {
            model = app.client.map { ArchivedProjectsModel(client: $0.projects) }
            await model?.load()
        }
        .accessibilityIdentifier("projects-archived-list")
    }
}

/// Copy the projects screens format themselves.
enum ProjectsText {
    static func countLine(_ project: ProjectSummary) -> String {
        let tasks = String.localizedStringWithFormat(NSLocalizedString("native.projects.tasksCount", comment: ""), project.taskCount)
        guard let updated = project.updatedAt else { return tasks }
        let when = updated.formatted(date: .abbreviated, time: .omitted)
        return String(format: String(localized: "native.projects.projectLine"), tasks, when)
    }

    static func minutes(_ total: Int) -> String {
        if total >= 60 * 8, total % (60 * 8) == 0 {
            return String(format: String(localized: "projects.taskTime.days"), "\(total / (60 * 8))")
        }
        if total >= 60 {
            let h = Double(total) / 60
            let text = h.rounded() == h ? "\(Int(h))" : String(format: "%.1f", h)
            return String(format: String(localized: "projects.taskTime.hours"), text)
        }
        return String(format: String(localized: "projects.taskTime.minutes"), "\(total)")
    }

    /// The server's words when it refused, else the screen's own line; offline says so.
    static func failure(_ error: CoreFailure, fallback: String.LocalizationValue) -> String {
        switch error {
        case .offline: String(localized: "native.projects.offlineRead")
        default: String(localized: fallback)
        }
    }
}

/// The web's project colours (named or hex).
enum ProjectColors {
    static func color(_ value: String?) -> Color? {
        guard let value, !value.isEmpty else { return nil }
        if value.hasPrefix("#"), value.count == 7, let rgb = UInt32(value.dropFirst(), radix: 16) {
            return Color(uiColor: UIColor(rgb: rgb))
        }
        switch value {
        case "red": return .red
        case "orange": return .orange
        case "yellow": return .yellow
        case "green": return .green
        case "teal": return .teal
        case "blue": return .blue
        case "indigo": return .indigo
        case "purple": return .purple
        case "pink": return .pink
        case "gray", "grey": return .gray
        default: return nil
        }
    }
}
