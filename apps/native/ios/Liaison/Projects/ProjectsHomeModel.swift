// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// Projects home (charter `app-tab:projects:home`): the active projects (newest edit first,
/// every page), the archived ones on demand, and the cross-project task list the involvement and
/// release filters turn the directory into. A failed load is never the empty state.
@Observable
@MainActor
final class ProjectsHomeModel {
    let client: ProjectsClient
    private(set) var projects: [ProjectSummary] = []
    private(set) var loaded = false
    private(set) var loading = false
    private(set) var fromCache = false
    private(set) var failure: CoreFailure?
    private(set) var abilities = ProjectsAbilities.none
    private(set) var releases: [ReleaseOption] = []
    var filter = ProjectsFilter() {
        didSet { if filter != oldValue { Task { await loadFiltered() } } }
    }
    private(set) var filtered: [InvolvedTask] = []
    private(set) var filteredTotal = 0
    private(set) var filteredLoading = false
    private(set) var filteredFailure: CoreFailure?
    private var eventsTask: Task<Void, Never>?
    private var reloadTask: Task<Void, Never>?
    var reloadDebounce: Duration = .milliseconds(400)

    init(client: ProjectsClient) { self.client = client }

    /// Counts of the header: ACTIVE and TASKS.
    var activeCount: Int { projects.count }
    var taskCount: Int { projects.reduce(0) { $0 + $1.taskCount } }

    func start() async {
        if eventsTask == nil {
            let stream = client.changes()
            eventsTask = Task { [weak self] in
                for await change in stream { self?.handle(change) }
            }
        }
        abilities = await client.abilities()
        if !loaded, let cached = client.cachedProjects(archived: false) {
            projects = Self.ordered(cached)
            fromCache = true
            loaded = true
        }
        await reload()
        if let found = try? await client.releases() { releases = found }
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
        reloadTask?.cancel()
    }

    func reload() async {
        loading = true
        defer { loading = false }
        do {
            projects = Self.ordered(try await client.projects(archived: false))
            fromCache = false
            failure = nil
        } catch {
            failure = error
            // Offline with a cached list: keep it under the offline banner (S17).
            if !(error == .offline && fromCache) { projects = fromCache ? projects : [] }
        }
        loaded = true
        if filter.isActive { await loadFiltered() }
    }

    func clearFilters() { filter = ProjectsFilter() }

    func loadFiltered() async {
        guard filter.isActive else {
            filtered = []
            filteredTotal = 0
            filteredFailure = nil
            return
        }
        let asked = filter
        filteredLoading = true
        defer { filteredLoading = false }
        do {
            let rows = try await client.filteredTasks(asked)
            guard asked == filter else { return }
            filtered = rows
            filteredTotal = rows.count
            filteredFailure = nil
        } catch {
            guard asked == filter else { return }
            // The web hides this failure; native says so (charter finding).
            filtered = []
            filteredFailure = error
        }
    }

    private func handle(_ change: ProjectsChange) {
        switch change {
        case .project, .resync, .labels: scheduleReload()
        case .task: if filter.isActive { scheduleReload() }
        }
    }

    private func scheduleReload() {
        reloadTask?.cancel()
        reloadTask = Task { [weak self] in
            guard let delay = self?.reloadDebounce else { return }
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.reload()
        }
    }

    static func ordered(_ rows: [ProjectSummary]) -> [ProjectSummary] {
        rows.sorted { ($0.updatedAt ?? .distantPast) > ($1.updatedAt ?? .distantPast) }
    }
}

/// The archived projects list (pushed from the home).
@Observable
@MainActor
final class ArchivedProjectsModel {
    let client: ProjectsClient
    private(set) var rows: [ProjectSummary] = []
    private(set) var loaded = false
    private(set) var failure: CoreFailure?

    init(client: ProjectsClient) { self.client = client }

    func load() async {
        if !loaded, let cached = client.cachedProjects(archived: true) { rows = cached }
        do {
            rows = try await client.projects(archived: true)
            failure = nil
        } catch {
            failure = error
        }
        loaded = true
    }
}
