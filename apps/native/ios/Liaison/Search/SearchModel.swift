// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// What the results area shows.
enum SearchResults: Equatable {
    /// No query yet: the hint and the recent searches.
    case idle
    case searching
    case page(hits: [SearchHit], total: Int, loadingMore: Bool)
    /// The index is not up yet (503): said so, never "No results".
    case unavailable
    case failed
}

/// The chips of a result set: one per app and one per record type, never two that read the same.
struct SearchChips: Equatable {
    var apps: [String] = []
    var types: [String] = []
}

/// The Search tab (web SearchTab): the query debounced, one page of the server's own
/// (RLS-scoped) search at a time, scope chips from the result set, recent searches kept on
/// this device per server and user. A slower answer to an older query never replaces a
/// newer one: every answer carries the generation it was asked for.
@Observable
@MainActor
final class SearchModel {
    private let workspace: WorkspaceClient
    private let onFailure: (CoreFailure) -> Void
    /// The chip's label (app name or record type), to leave out two chips that read the same.
    private let chipLabel: (String) -> String
    var debounce: Duration = .milliseconds(250)
    static let pageSize = 20

    var query = ""
    private(set) var results: SearchResults = .idle
    private(set) var recent: [String] = []
    private(set) var app: String?
    private(set) var type: String?
    private(set) var chips = SearchChips()
    /// The hits the chips were built from (the unfiltered first page of `chipQuery`).
    private var chipHits: [SearchHit] = []
    private var chipQuery: String?
    private var task: Task<Void, Never>?
    private(set) var generation = 0

    init(workspace: WorkspaceClient, onFailure: @escaping (CoreFailure) -> Void = { _ in },
         chipLabel: @escaping (String) -> String = { $0 }) {
        self.workspace = workspace
        self.onFailure = onFailure
        self.chipLabel = chipLabel
        recent = workspace.recentSearches
    }

    /// The tab showed: the recent searches of the user signed in now.
    func appeared() { recent = workspace.recentSearches }

    /// Typing: debounced.
    func type(_ text: String) {
        guard text != query else { return }
        query = text
        if chipQuery != nil, chipQuery != text {
            // A new query: its own chips, none of the previous query's filters.
            app = nil
            type = nil
        }
        schedule(after: debounce)
    }

    /// The search key or a recent search: at once, kept in the recent list.
    func submit(_ text: String? = nil) {
        if let text, text != query {
            query = text
            app = nil
            type = nil
        }
        remember(query)
        schedule(after: .zero)
    }

    func clear() {
        task?.cancel()
        generation += 1
        query = ""
        results = .idle
        app = nil
        type = nil
        chips = SearchChips()
        chipHits = []
        chipQuery = nil
    }

    func toggleApp(_ value: String) {
        app = app == value ? nil : value
        schedule(after: .zero)
    }

    func toggleType(_ value: String) {
        type = type == value ? nil : value
        schedule(after: .zero)
    }

    func removeRecent(_ value: String) {
        workspace.recentSearches = workspace.recentSearches.filter { $0 != value }
        recent = workspace.recentSearches
    }

    /// A hit was opened: its query joins the recent searches.
    func opened(_ hit: SearchHit) { remember(query) }

    private func remember(_ value: String) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        workspace.recentSearches = RecentSearches.adding(trimmed, to: workspace.recentSearches)
        recent = workspace.recentSearches
    }

    func loadMore() {
        guard case .page(let hits, let total, let loadingMore) = results, hits.count < total, !loadingMore else { return }
        let gen = generation
        let (q, a, t) = (query, app, type)
        results = .page(hits: hits, total: total, loadingMore: true)
        task = Task { [weak self] in
            guard let self else { return }
            do throws(WorkspaceError) {
                let page = try await workspace.search(q, offset: hits.count, limit: Self.pageSize, app: a, entityType: t)
                guard gen == generation, case .page(let held, _, _) = results else { return }
                let known = Set(held.map(\.id))
                results = .page(hits: held + page.hits.filter { !known.contains($0.id) }, total: page.total, loadingMore: false)
            } catch {
                guard gen == generation, case .page(let held, let total, _) = results else { return }
                results = .page(hits: held, total: total, loadingMore: false)
                onFailure(error.failure)
            }
        }
    }

    private func schedule(after delay: Duration) {
        task?.cancel()
        generation += 1
        let gen = generation
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else {
            results = .idle
            chips = SearchChips()
            return
        }
        let (a, t) = (app, type)
        results = .searching
        task = Task { [weak self] in
            if delay > .zero {
                try? await Task.sleep(for: delay)
                guard !Task.isCancelled else { return }
            }
            guard let self else { return }
            do throws(WorkspaceError) {
                let page = try await workspace.search(q, offset: 0, limit: Self.pageSize, app: a, entityType: t)
                // Chips come from the unfiltered set of THIS query, so turning a chip on keeps
                // the others, and a new query never shows the previous one's apps and types.
                let source: [SearchHit]
                if a == nil && t == nil {
                    source = page.hits
                } else if chipQuery == q {
                    source = chipHits
                } else {
                    source = try await workspace.search(q, offset: 0, limit: Self.pageSize, app: nil, entityType: nil).hits
                }
                guard gen == generation else { return }
                results = .page(hits: page.hits, total: page.total, loadingMore: false)
                chipHits = source
                chipQuery = q
                chips = Self.chips(source, selectedApp: a, selectedType: t, label: chipLabel)
            } catch {
                guard gen == generation else { return }
                if error.status == 503 {
                    results = .unavailable
                } else {
                    results = .failed
                    onFailure(error.failure)
                }
            }
        }
    }

    /// web search-chips.ts: an app chip that reads like a type chip is left out, unless it is on;
    /// a selected chip always shows, so it can be turned off.
    static func chips(_ hits: [SearchHit], selectedApp: String?, selectedType: String?, label: (String) -> String = { $0 }) -> SearchChips {
        var types = Array(Set(hits.map(\.entityType) + [selectedType].compactMap { $0 })).sorted()
        types = types.filter { !$0.isEmpty }
        let typeLabels = Set(types.map { label($0).lowercased() })
        let apps = Array(Set(hits.map(\.app) + [selectedApp].compactMap { $0 })).sorted()
            .filter { $0 == selectedApp || !typeLabels.contains(label($0).lowercased()) }
        return SearchChips(apps: apps, types: types)
    }

    /// "1-20 of 57".
    static func range(count: Int, total: Int) -> String {
        String(format: String(localized: "kernel.searchUi.range"), "\(count == 0 ? 0 : 1)", "\(count)", "\(total)")
    }
}
