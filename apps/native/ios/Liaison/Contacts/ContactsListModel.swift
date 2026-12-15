// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation

/// The people list (charter `app-tab:contacts:contact-list`): search, People/All filter, a
/// group filter, paging to the end, cached rows offline, realtime contact events folded in
/// without losing the scroll position (rows keyed by id, updated in place).
@Observable
@MainActor
final class ContactsListModel {
    let client: ContactsClient
    private(set) var rows: [ContactRow] = []
    private(set) var total = 0
    private(set) var loaded = false
    private(set) var loading = false
    private(set) var loadingMore = false
    private(set) var fromCache = false
    private(set) var failure: CoreFailure?
    private(set) var groups: [ContactGroup] = []
    var query = ""
    var mode: ContactsMode = .people
    var group: ContactGroup?
    /// Select mode: the chosen contact ids.
    var selecting = false
    var selection = Set<String>()
    var toast: ToastMessage?
    private var page = 1
    private var generation = 0
    private var eventsTask: Task<Void, Never>?
    private var reloadTask: Task<Void, Never>?
    var reloadDebounce: Duration = .milliseconds(400)

    init(client: ContactsClient) { self.client = client }

    var hasMore: Bool { rows.count < total }
    var searching: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty }
    /// A search, a group or All senders narrows the list: only then does "N of M" mean something.
    var narrowed: Bool { searching || group != nil || mode == .all }

    /// Cached first page at once (S17), then the fresh one; starts listening to events.
    func start() async {
        if eventsTask == nil {
            let stream = client.events()
            eventsTask = Task { [weak self] in
                for await event in stream { self?.handle(event) }
            }
        }
        if !loaded, !searching, let cached = client.cachedContacts(mode: mode, groupId: group?.id) {
            rows = cached.rows
            total = cached.total
            fromCache = true
            loaded = true
        }
        await reload()
        if groups.isEmpty { groups = (try? await client.fetchGroups()) ?? [] }
    }

    func stop() {
        eventsTask?.cancel()
        eventsTask = nil
        reloadTask?.cancel()
    }

    /// The first page for the current search, filter and group.
    func reload() async {
        generation += 1
        let mine = generation
        loading = true
        defer { if mine == generation { loading = false } }
        let q = searching ? query.trimmingCharacters(in: .whitespaces) : nil
        do {
            let first = try await client.fetchContacts(page: 1, query: q, mode: mode, groupId: group?.id)
            guard mine == generation else { return }
            rows = first.rows
            total = first.total
            page = 1
            fromCache = false
            failure = nil
            loaded = true
        } catch {
            guard mine == generation else { return }
            failure = error
            loaded = true
            // A search or filter that failed shows no stale rows of another query.
            if q != nil || !fromCache { if error != .offline || q != nil { rows = [] } }
        }
    }

    /// The next page, until the total is reached (charter: paging to the end).
    func loadMore() async {
        guard hasMore, !loadingMore, failure == nil else { return }
        loadingMore = true
        defer { loadingMore = false }
        let mine = generation
        let q = searching ? query.trimmingCharacters(in: .whitespaces) : nil
        do {
            let next = try await client.fetchContacts(page: page + 1, query: q, mode: mode, groupId: group?.id)
            guard mine == generation else { return }
            let known = Set(rows.map(\.id))
            rows += next.rows.filter { !known.contains($0.id) }
            total = next.total
            page += 1
            // A short page before the total: the server has no more (never loop).
            if next.rows.isEmpty { total = rows.count }
        } catch {
            failure = error
        }
    }

    func setMode(_ mode: ContactsMode) async {
        guard self.mode != mode else { return }
        self.mode = mode
        loaded = false
        rows = []
        await start()
    }

    func setGroup(_ group: ContactGroup?) async {
        self.group = group
        loaded = false
        rows = []
        await start()
    }

    // ---- select mode -----------------------------------------------------------------

    func toggle(_ id: String) {
        if selection.contains(id) { selection.remove(id) } else { selection.insert(id) }
    }

    func clearSelection() {
        selection = []
        selecting = false
    }

    func addSelection(to group: ContactGroup) async {
        let ids = Array(selection)
        guard !ids.isEmpty else { return }
        do {
            try await client.addToGroup(groupId: group.id, contactIds: ids)
            toast = ToastMessage(text: String(format: String(localized: "contacts.groups.addedTo"), group.name))
            clearSelection()
            groups = (try? await client.fetchGroups()) ?? groups
        } catch {
            toast = ToastMessage(text: String(localized: error == .offline ? "native.contacts.offlineWrite" : "contacts.groups.addFailed"), systemImage: "exclamationmark.triangle")
        }
    }

    func createGroupAndAdd(name: String) async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        do {
            let made = try await client.createGroup(name: trimmed)
            groups.append(made)
            await addSelection(to: made)
        } catch {
            toast = ToastMessage(text: String(localized: error == .offline ? "native.contacts.offlineWrite" : "contacts.groups.createFailed"), systemImage: "exclamationmark.triangle")
        }
    }

    // ---- realtime --------------------------------------------------------------------

    func handle(_ event: ContactsEvent) {
        switch event {
        case .contactChanged(let id, let deleted):
            if deleted {
                if rows.contains(where: { $0.id == id }) {
                    rows.removeAll { $0.id == id }
                    total = max(0, total - 1)
                }
                selection.remove(id)
            } else {
                scheduleReload()
            }
        case .resync:
            scheduleReload()
        case .companyChanged:
            return
        }
    }

    /// A burst of events reloads once; rows keep their ids, so the list keeps its place.
    private func scheduleReload() {
        reloadTask?.cancel()
        let delay = reloadDebounce
        reloadTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, let self else { return }
            await self.refreshLoaded()
        }
    }

    /// Re-reads every page already shown (an update lands where the row is).
    func refreshLoaded() async {
        let q = searching ? query.trimmingCharacters(in: .whitespaces) : nil
        var fresh: [ContactRow] = []
        var newTotal = total
        do {
            for p in 1...max(1, page) {
                let answer = try await client.fetchContacts(page: p, query: q, mode: mode, groupId: group?.id)
                fresh += answer.rows
                newTotal = answer.total
                if answer.rows.isEmpty { break }
            }
        } catch {
            return
        }
        var seen = Set<String>()
        rows = fresh.filter { seen.insert($0.id).inserted }
        total = newTotal
        fromCache = false
    }
}

/// What the Contacts screen lists: people, or companies (a segmented scope, as Apple's
/// scope bars).
enum ContactsScope: Hashable {
    case people
    case companies
}

/// One A-Z section of a list (Apple Contacts): its letter and its rows.
struct ContactsSection<Row: Identifiable>: Identifiable {
    let key: String
    var rows: [Row]
    var id: String { key }
}

/// A-Z sections: rows sorted by name, one section per first letter, "#" last for names that
/// start with no letter. Accents fold onto their letter ("Émile" is under E).
enum ContactsIndex {
    static let other = "#"

    static func key(_ name: String) -> String {
        guard let first = name.trimmingCharacters(in: .whitespacesAndNewlines).first, first.isLetter else { return other }
        return String(first).folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current).uppercased()
    }

    static func sections<Row: Identifiable>(_ rows: [Row], name: (Row) -> String) -> [ContactsSection<Row>] {
        let sorted = rows.sorted { name($0).localizedStandardCompare(name($1)) == .orderedAscending }
        var out: [ContactsSection<Row>] = []
        var at: [String: Int] = [:]
        var rest: [Row] = []
        for row in sorted {
            let key = key(name(row))
            if key == other {
                rest.append(row)
            } else if let index = at[key] {
                out[index].rows.append(row)
            } else {
                at[key] = out.count
                out.append(ContactsSection(key: key, rows: [row]))
            }
        }
        if !rest.isEmpty { out.append(ContactsSection(key: other, rows: rest)) }
        return out
    }
}

extension ContactRow {
    /// The row's one secondary line: the company, unless the contact is that company.
    var companyLine: String? {
        guard let company = company?.trimmingCharacters(in: .whitespacesAndNewlines), !company.isEmpty else { return nil }
        let title = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        return company.compare(title, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame ? nil : company
    }
}
