// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore
import Observation

/// The tickets inbox (charter `app-tab:tickets:inbox`): smart-view chips with their counts,
/// the view navigator (inboxes, categories), a debounced search across every ticket, cursor
/// paging to the end, cached rows offline, realtime folded in place (rows keyed by id, the
/// list keeps its scroll position), swipe and bulk actions offered by scope only.
@Observable
@MainActor
final class TicketsInboxModel {
    let client: TicketsClient
    private(set) var rows: [TicketRow] = []
    private(set) var nextCursor: String?
    private(set) var loaded = false
    private(set) var loading = false
    private(set) var loadingMore = false
    private(set) var fromCache = false
    private(set) var failure: CoreFailure?
    /// A search failed while the views still work (the search index is down).
    private(set) var searchUnavailable = false
    /// Counted views only: no number before a view is counted.
    private(set) var counts: [TicketView: Int] = [:]
    private(set) var inboxes: [TicketInboxRef] = []
    private(set) var categories: [TicketCategoryRef] = []
    private(set) var members: [TicketMember] = []
    private(set) var abilities: TicketsAbilities = .none
    private(set) var query = TicketQuery()
    var searchText = "" {
        didSet { if searchText != oldValue { scheduleSearch() } }
    }
    var selecting = false
    var selection = Set<String>()
    var toast: ToastMessage?
    /// One write at a time (a second tap waits for the first answer).
    private(set) var busy = false
    private var generation = 0
    private var eventsTask: Task<Void, Never>?
    private var searchTask: Task<Void, Never>?
    private var refreshTask: Task<Void, Never>?
    var searchDebounce: Duration = .milliseconds(350)
    var refreshDebounce: Duration = .milliseconds(400)

    init(client: TicketsClient) { self.client = client }

    var hasMore: Bool { nextCursor != nil }

    /// The title of what the list shows (a view, an inbox, a category).
    var scopeTitle: String? {
        if let id = query.inboxId { return inboxes.first { $0.id == id }?.name }
        if let id = query.categoryId { return categories.first { $0.id == id }?.name }
        return nil
    }

    /// Cached rows at once (S17), then the fresh page; counts, lists and events.
    func start() async {
        if eventsTask == nil {
            let stream = client.events()
            eventsTask = Task { [weak self] in
                for await event in stream { self?.handle(event) }
            }
        }
        abilities = await client.abilities()
        if !loaded, let cached = client.cachedPage(query) {
            rows = cached.rows
            nextCursor = nil
            fromCache = true
            loaded = true
        }
        await reload()
        await refreshCounts()
        await loadLists()
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
        searchTask?.cancel()
        refreshTask?.cancel()
    }

    func loadLists() async {
        if let found = try? await client.fetchInboxes() { inboxes = found }
        if let found = try? await client.fetchCategories() { categories = found }
        if abilities.canWrite, members.isEmpty, let found = try? await client.fetchMembers() { members = found }
    }

    /// The first page of the current view or search.
    func reload() async {
        generation += 1
        let mine = generation
        loading = true
        defer { if mine == generation { loading = false } }
        let asked = query
        do {
            let page = try await client.fetchPage(asked, cursor: nil)
            guard mine == generation else { return }
            rows = page.rows
            nextCursor = page.nextCursor
            fromCache = false
            failure = nil
            searchUnavailable = false
            loaded = true
        } catch {
            guard mine == generation else { return }
            loaded = true
            if asked.isSearch, Self.isSearchUnavailable(error) {
                // Search is down; the views still work (charter).
                searchUnavailable = true
                rows = []
                nextCursor = nil
                failure = nil
                return
            }
            failure = error
            // A failed load is never shown as the empty view; cached rows stay offline.
            if error != .offline || !fromCache { rows = fromCache ? rows : [] }
            nextCursor = nil
        }
    }

    /// The next page, followed to the end (the server's cursor is the only stop).
    func loadMore() async {
        guard let cursor = nextCursor, !loadingMore else { return }
        loadingMore = true
        defer { loadingMore = false }
        let mine = generation
        do {
            let page = try await client.fetchPage(query, cursor: cursor)
            guard mine == generation else { return }
            let known = Set(rows.map(\.id))
            rows += page.rows.filter { !known.contains($0.id) }
            // A repeated cursor or an empty page ends paging (never loop).
            nextCursor = page.rows.isEmpty || page.nextCursor == cursor ? nil : page.nextCursor
        } catch {
            toast = ToastMessage(text: Self.message(error, fallback: "native.tickets.loadMoreFailed"), systemImage: "exclamationmark.triangle")
        }
    }

    func refreshCounts() async {
        for view in TicketView.allCases {
            if let n = try? await client.count(view) { counts[view] = n }
        }
    }

    func select(view: TicketView) async {
        guard query.view != view || query.inboxId != nil || query.categoryId != nil else { return }
        await show(TicketQuery(view: view, inboxId: nil, categoryId: nil, text: query.text))
    }

    func select(inbox: TicketInboxRef?) async {
        await show(TicketQuery(view: query.view, inboxId: inbox?.id, categoryId: nil, text: query.text))
    }

    func select(category: TicketCategoryRef?) async {
        await show(TicketQuery(view: query.view, inboxId: nil, categoryId: category?.id, text: query.text))
    }

    private func show(_ next: TicketQuery) async {
        query = next
        loaded = false
        fromCache = false
        rows = []
        nextCursor = nil
        clearSelection()
        if !next.isSearch, let cached = client.cachedPage(next) {
            rows = cached.rows
            fromCache = true
            loaded = true
        }
        await reload()
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        let delay = searchDebounce
        searchTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            var next = self.query
            next.text = self.searchText
            await self.show(next)
        }
    }

    /// Search now (the keyboard's Search key).
    func submitSearch() async {
        searchTask?.cancel()
        var next = query
        next.text = searchText
        await show(next)
    }

    // ---- realtime ----------------------------------------------------------------------

    func handle(_ event: TicketsEvent) {
        switch event {
        case .ticketChanged, .conversation, .resync:
            scheduleRefresh()
        case .lists:
            Task { await loadLists() }
        }
    }

    /// A burst of events re-reads the loaded pages once; rows keep their ids, so the list
    /// keeps its place and a row that left the view slides out.
    private func scheduleRefresh() {
        refreshTask?.cancel()
        let delay = refreshDebounce
        refreshTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            await self.refreshLoaded()
            await self.refreshCounts()
        }
    }

    func refreshLoaded() async {
        let asked = query
        let shown = max(rows.count, 1)
        var fresh: [TicketRow] = []
        var cursor: String?
        do {
            repeat {
                let page = try await client.fetchPage(asked, cursor: cursor)
                fresh += page.rows
                cursor = page.rows.isEmpty || page.nextCursor == cursor ? nil : page.nextCursor
            } while cursor != nil && fresh.count < shown
        } catch {
            return
        }
        guard asked == query else { return }
        var seen = Set<String>()
        rows = fresh.filter { seen.insert($0.id).inserted }
        nextCursor = cursor
        fromCache = false
        failure = nil
    }

    // ---- actions -----------------------------------------------------------------------

    func toggle(_ id: String) {
        if selection.contains(id) { selection.remove(id) } else { selection.insert(id) }
    }

    func clearSelection() {
        selection = []
        selecting = false
    }

    func assign(_ ids: [String], to userId: String?) async {
        await perform(ids) { [client] id async throws(CoreFailure) -> TicketWriteOutcome in try await client.assign(ticketId: id, to: userId) }
    }

    func close(_ ids: [String], reason: String, finalReply: String?) async {
        let reply = (finalReply?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
        await perform(ids, keyed: "close|\(reason)|\(reply ?? "")") { [client] (id: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome in
            try await client.close(ticketId: id, reason: reason, finalReply: reply, key: key)
        }
    }

    /// The bulk "Set B2B / B2C…": "b2b", "b2c", or nil to clear.
    func setAudience(_ ids: [String], _ audience: String?) async {
        await perform(ids, keyed: "audience|\(audience ?? "")") { [client] (id: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome in
            try await client.setAudience(ticketId: id, audience: audience, key: key)
        }
    }

    func setPriority(_ ids: [String], _ priority: String) async {
        await perform(ids) { [client] id async throws(CoreFailure) -> TicketWriteOutcome in try await client.setPriority(ticketId: id, priority: priority) }
    }

    func move(_ ids: [String], to inbox: TicketInboxRef) async {
        guard !busy, !ids.isEmpty else { return }
        busy = true
        defer { busy = false }
        do {
            let outcome = try await client.move(ticketIds: ids, toInbox: inbox.id)
            report(outcome, done: "native.tickets.moved")
            clearSelection()
            await refreshLoaded()
        } catch {
            toast = ToastMessage(text: Self.message(error, fallback: "native.tickets.actionFailed"), systemImage: "exclamationmark.triangle")
        }
    }

    /// Merges the selected tickets into `target`, the one the person chose to keep open (asked
    /// first, as on Android and the web's merge dialog).
    func merge(_ ids: [String], into target: String) async {
        let sources = ids.filter { $0 != target }
        guard ids.contains(target), !sources.isEmpty else { return }
        await perform(sources, keyed: "merge|\(target)", done: "native.tickets.merged") { [client] (id: String, key: String) async throws(CoreFailure) -> TicketWriteOutcome in
            try await client.merge(ticketId: id, into: target, key: key)
        }
    }

    /// The bulk writes' keys, one per (action, ticket), kept until each has an answer: the
    /// same bulk action pressed again after a lost answer never sends twice.
    private let keys = RequestKeys()

    private func perform(
        _ ids: [String], keyed name: String, done: String.LocalizationValue = "native.tickets.saved",
        _ run: @escaping (String, String) async throws(CoreFailure) -> TicketWriteOutcome
    ) async {
        await perform(ids, done: done) { [keys] id async throws(CoreFailure) -> TicketWriteOutcome in
            let action = "\(name):\(id)"
            do throws(CoreFailure) {
                let outcome = try await run(id, keys.key(action: action, payload: ""))
                keys.answered(action: action)
                return outcome
            } catch {
                keys.failed(action, error)
                throw error
            }
        }
    }

    /// Runs `run` for every ticket, one action at a time (`busy`). Every ticket is tried; when
    /// some fail, the toast says how many could not be changed (the others were).
    private func perform(
        _ ids: [String], done: String.LocalizationValue = "native.tickets.saved",
        _ run: (String) async throws(CoreFailure) -> TicketWriteOutcome
    ) async {
        guard !busy, !ids.isEmpty else { return }
        busy = true
        defer { busy = false }
        var pending = false
        var failed: [CoreFailure] = []
        for id in ids {
            do throws(CoreFailure) {
                if case .pending = try await run(id) { pending = true }
            } catch {
                failed.append(error)
            }
        }
        if failed.isEmpty {
            report(pending ? .pending(approvalId: nil) : .done, done: done)
        } else if failed.count == ids.count {
            toast = ToastMessage(text: Self.message(failed[0], fallback: "native.tickets.actionFailed"), systemImage: "exclamationmark.triangle")
        } else {
            toast = ToastMessage(text: String.localizedStringWithFormat(NSLocalizedString("native.tickets.partialFailed", comment: ""), failed.count), systemImage: "exclamationmark.triangle")
        }
        clearSelection()
        await refreshLoaded()
        await refreshCounts()
    }

    /// The search index is down (`SEARCH_UNAVAILABLE` or a 503, the core's
    /// `isSearchUnavailable`): any other failure of a search is an error with Retry.
    static func isSearchUnavailable(_ error: CoreFailure) -> Bool {
        if case .rejected(_, let code) = error, code == "SEARCH_UNAVAILABLE" { return true }
        if case .rejected(503, _) = error { return true }
        return false
    }

    private func report(_ outcome: TicketWriteOutcome, done: String.LocalizationValue) {
        switch outcome {
        case .done: toast = ToastMessage(text: String(localized: done))
        case .pending: toast = ToastMessage(text: String(localized: "native.tickets.submittedForApproval"), systemImage: "checkmark.seal")
        }
    }

    /// A failure as a sentence: offline writes are refused (S17), never queued.
    static func message(_ error: CoreFailure, fallback: String.LocalizationValue) -> String {
        switch error {
        case .offline: String(localized: "native.tickets.offlineWrite")
        case .rejected(403, _): String(localized: "native.tickets.forbidden")
        default: String(localized: fallback)
        }
    }
}
