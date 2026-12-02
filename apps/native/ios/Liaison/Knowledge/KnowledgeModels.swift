// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// A screen's read: what it shows, whether that is a stale copy, and why it may be missing
/// (a failure is never an empty state).
struct Load<T> {
    var value: T?
    var loading = true
    var stale = false
    var problem: KProblem?
}

/// A one-line message under the knowledge screens (a toast), sometimes with Undo.
enum KnowledgeNotice {
    case offline, linkCopied, verified, verifyFailed, createFailed, folderFailed
    case refused(String)
    case trashed(String, undo: (() -> Void)?)
    case restored(String), deleted(String)
    case trashFailed, onlyAdmins, merged, keptMine, tookTheirs, notStored, restoredDraft
    case versionRestored, versionRestoreFailed, moved, syncEnqueued, syncFailed, sourceRemoved, removeFailed, sourceCreated

    var undo: (() -> Void)? {
        if case .trashed(_, let undo) = self { return undo }
        return nil
    }

    static func of(_ error: Error, fallback: KnowledgeNotice) -> KnowledgeNotice {
        switch KProblem.of(error) {
        case .offline: .offline
        case .refused(let r): .refused(r)
        default: fallback
        }
    }
}

/// The knowledge screens of one session: the service, the message on screen (kept here so a
/// toast with Undo outlives the screen that raised it), the open pages' models (shared by
/// the page and its history; at most [openPages]) and the realtime changes.
@MainActor
@Observable
final class KnowledgeSession {
    static let openPages = 3

    let service: KnowledgeService
    private let offline: () -> Bool
    var notice: (id: UUID, value: KnowledgeNotice)?
    @ObservationIgnored private var pages: [(String, DocumentModel)] = []
    @ObservationIgnored private var listeners: [(owner: Weak, handle: (KnowledgeChange) -> Void)] = []
    @ObservationIgnored nonisolated(unsafe) private var task: Task<Void, Never>?

    /// A listener's owner, held weakly: a screen model gone takes its listener with it.
    struct Weak {
        weak var value: AnyObject?
    }

    init(service: KnowledgeService, offline: @escaping () -> Bool) {
        self.service = service
        self.offline = offline
        task = Task { [weak self] in
            guard let stream = self?.service.changes() else { return }
            for await change in stream { self?.dispatch(change) }
        }
    }

    deinit { task?.cancel() }

    var isOffline: Bool { offline() }

    func notify(_ n: KnowledgeNotice) { notice = (UUID(), n) }

    func page(_ id: String) -> DocumentModel {
        if let found = pages.first(where: { $0.0 == id }) { return found.1 }
        let made = DocumentModel(session: self, docId: id)
        pages.append((id, made))
        made.start()
        while pages.count > Self.openPages { pages.removeFirst().1.leave() }
        return made
    }

    /// The page's screen left: a last save, then the draft keeps the rest.
    func closePage(_ id: String) {
        guard let i = pages.firstIndex(where: { $0.0 == id }) else { return }
        pages.remove(at: i).1.leave()
    }

    /// Calls [l] on every knowledge change while [owner] lives.
    func listen(_ owner: AnyObject, _ l: @escaping (KnowledgeChange) -> Void) {
        listeners.removeAll { $0.owner.value == nil }
        listeners.append((Weak(value: owner), l))
    }

    func dispatch(_ change: KnowledgeChange) {
        listeners.removeAll { $0.owner.value == nil }
        for l in listeners { l.handle(change) }
        for (_, p) in pages { p.onChange(change) }
    }

    func onlineAgain() { for (_, p) in pages { p.online() } }

    /// Every open page goes (sign-out, server switch): a last save is not attempted.
    func closeAll() {
        for (_, p) in pages { p.leave() }
        pages = []
    }
}

/// Runs a read once, a short moment after the last change event (several events, one read).
@MainActor
final class Refetch {
    nonisolated(unsafe) private var task: Task<Void, Never>?
    private let load: () async -> Void

    init(_ load: @escaping () async -> Void) { self.load = load }

    func schedule() {
        task?.cancel()
        task = Task {
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled { await load() }
        }
    }

    func now() {
        task?.cancel()
        task = Task { await load() }
    }

    func cancel() { task?.cancel() }

    deinit { task?.cancel() }
}

extension RequestKeys {
    /// `failed` for an error of a knowledge call: the key stays while the write may have run.
    func failed(_ action: String, error: Error) {
        failed(action: action, error: kotlinError(error))
    }
}

// ---- home --------------------------------------------------------------------------------

/// The knowledge home (web `KnowledgeHome`): the lists and tree, search, new page and folder.
@MainActor
@Observable
final class KnowledgeHomeModel {
    private let session: KnowledgeSession
    var home = Load<KnowledgeHomeSnapshot>()
    var permissions = KnowledgePermissions.companion.NONE
    var open: Set<String> = []
    var reviewOnly = false
    var creating = false
    var search = SearchState(query: "", hits: [], loading: false, loadingMore: false, failed: false, canLoadMore: false, trouble: [])
    @ObservationIgnored private let keys = RequestKeys()
    @ObservationIgnored private var seq = 0
    @ObservationIgnored private lazy var refetch = Refetch { [weak self] in await self?.load() }
    @ObservationIgnored let searchHost: KnowledgeSearchHost
    @ObservationIgnored private var listening = false

    init(session: KnowledgeSession) {
        self.session = session
        searchHost = session.service.makeSearch()
        searchHost.watch { [weak self] next in MainActor.assumeIsolated { self?.search = next } }
    }

    deinit { searchHost.close() }

    var service: KnowledgeService { session.service }
    var userId: String? { service.userId }

    func tree() -> KnowledgeTree? { home.value.map { KnowledgeTree(roots: $0.tree, userId: userId) } }

    func start() async {
        if !listening {
            listening = true
            session.listen(self) { [weak self] change in if change.concernsHome { self?.refetch.schedule() } }
        }
        if home.value == nil, let c = service.cachedHome() { home = Load(value: c.value, loading: true, stale: c.stale) }
        permissions = await service.permissions()
        await load()
    }

    func retry() { refetch.now() }

    func load() async {
        seq += 1
        let mine = seq
        do {
            let snapshot = try await service.homeSnapshot()
            guard mine == seq else { return }
            home = Load(value: snapshot, loading: false)
            service.storeHome(snapshot)
        } catch {
            guard mine == seq else { return }
            home.loading = false
            home.stale = home.value != nil
            home.problem = home.value == nil ? KProblem.of(error) : nil
        }
    }

    func toggle(_ id: String) { if open.contains(id) { open.remove(id) } else { open.insert(id) } }

    func query(_ text: String) { searchHost.search.query(text: text) }

    /// New page (personal, top level): opens in edit mode. Keyed: a resend after a lost answer creates one.
    func newPage(title: String, onDone: @escaping (String) -> Void) {
        if session.isOffline { return session.notify(.offline) }
        guard !creating else { return }
        creating = true
        let key = keys.key(action: "page", payload: title)
        Task {
            defer { creating = false }
            do {
                let id = try await service.createPage(title: title, key: key, folderId: nil)
                keys.answered(action: "page")
                onDone(id)
                refetch.schedule()
            } catch {
                keys.failed("page", error: error)
                session.notify(KProblem.of(error) == .offline ? .offline : .createFailed)
            }
        }
    }

    /// New personal or shared top-level folder (keyed).
    func newFolder(name: String, shared: Bool, onDone: @escaping (String) -> Void) {
        if session.isOffline { return session.notify(.offline) }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return session.notify(.refused("name_required")) }
        guard !creating else { return }
        creating = true
        let action = "folder:\(shared)"
        let key = keys.key(action: action, payload: trimmed)
        Task {
            defer { creating = false }
            do {
                let id = try await service.createFolder(name: trimmed, key: key, parentId: nil, ownerUserId: shared ? nil : userId)
                keys.answered(action: action)
                refetch.now()
                onDone(id)
            } catch {
                keys.failed(action, error: error)
                session.notify(.of(error, fallback: .folderFailed))
            }
        }
    }

    /// "Create knowledge from…": the person's own agent conversation (keyed per press).
    func createFrom(onDone: @escaping (String) -> Void) {
        if session.isOffline { return session.notify(.offline) }
        let key = keys.key(action: "createFrom", payload: "")
        Task {
            do {
                if let thread = try await service.discussCreateFrom(key: key) {
                    keys.answered(action: "createFrom")
                    onDone(thread)
                } else {
                    session.notify(.createFailed)
                }
            } catch {
                keys.failed("createFrom", error: error)
                session.notify(KProblem.of(error) == .offline ? .offline : .createFailed)
            }
        }
    }
}

// ---- trash -------------------------------------------------------------------------------

/// Trash (web `KnowledgeTrashView`): restore, and delete for good (administrators only).
@MainActor
@Observable
final class TrashModel {
    private let session: KnowledgeSession
    var rows = Load<[ListKnowledgeTrashDataItem]>()
    var admin = false
    var busy: Set<String> = []

    init(session: KnowledgeSession) { self.session = session }

    func load() async {
        admin = await session.service.permissions().admin
        rows.loading = true
        rows.problem = nil
        do {
            rows = Load(value: try await session.service.trash(), loading: false)
        } catch {
            rows = Load(value: nil, loading: false, problem: KProblem.of(error))
        }
    }

    func restore(_ row: ListKnowledgeTrashDataItem) {
        act(row) {
            try await self.session.service.restorePage(row.id)
            self.session.notify(.restored(row.title))
        }
    }

    func deleteForGood(_ row: ListKnowledgeTrashDataItem) {
        guard admin else { return session.notify(.onlyAdmins) }
        act(row) {
            try await self.session.service.deleteForGood(row.id)
            self.session.notify(.deleted(row.title))
        }
    }

    private func act(_ row: ListKnowledgeTrashDataItem, _ block: @escaping () async throws -> Void) {
        if session.isOffline { return session.notify(.offline) }
        guard !busy.contains(row.id) else { return }
        busy.insert(row.id)
        Task {
            defer { busy.remove(row.id) }
            do {
                try await block()
                rows.value = rows.value?.filter { $0.id != row.id }
            } catch {
                session.notify(KProblem.of(error) == .offline ? .offline : .trashFailed)
            }
        }
    }
}

// ---- folder ------------------------------------------------------------------------------

/// One folder (web `KnowledgeFolderView`): its page, what is inside, new page and folder, rename, move, delete.
@MainActor
@Observable
final class FolderModel {
    private let session: KnowledgeSession
    let folderId: String
    var folder = Load<GetKnowledgeFolderPageData>()
    var permissions = KnowledgePermissions.companion.NONE
    var tree: KnowledgeTree?
    var busy = false
    var deleted = false
    var startFailed = false
    @ObservationIgnored private let keys = RequestKeys()
    @ObservationIgnored private lazy var refetch = Refetch { [weak self] in await self?.load() }
    @ObservationIgnored private var listening = false

    init(session: KnowledgeSession, folderId: String) {
        self.session = session
        self.folderId = folderId
    }

    var service: KnowledgeService { session.service }

    func start() async {
        if !listening {
            listening = true
            let id = folderId
            session.listen(self) { [weak self] change in if change.concernsFolder(folderId: id) { self?.refetch.schedule() } }
        }
        if folder.value == nil, let c = service.cachedFolder(folderId) { folder = Load(value: c.value, loading: true, stale: c.stale) }
        permissions = await service.permissions()
        await load()
        await loadTree()
    }

    func retry() { refetch.now() }

    func load() async {
        do {
            let page = try await service.folderPage(folderId)
            folder = Load(value: page, loading: false)
            service.storeFolder(page)
        } catch {
            let p = KProblem.of(error)
            if p == .noAccess {
                service.forgetFolder(folderId)
                folder = Load(value: nil, loading: false, problem: p)
            } else {
                folder.loading = false
                folder.stale = folder.value != nil
                folder.problem = folder.value == nil ? p : nil
            }
        }
    }

    /// The tree, for Move and the path.
    func loadTree() async {
        if let t = try? await service.tree() { tree = KnowledgeTree(roots: t, userId: service.userId) }
    }

    private func write(_ fallback: KnowledgeNotice, _ block: @escaping () async throws -> Void) {
        if session.isOffline { return session.notify(.offline) }
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await block() } catch { session.notify(.of(error, fallback: fallback)) }
        }
    }

    func newPage(title: String, onDone: @escaping (String) -> Void) {
        let key = keys.key(action: "page", payload: title)
        write(.createFailed) {
            do {
                // A page filed in a folder is an organization page (a personal page belongs to no folder).
                let id = try await self.service.createPage(title: title, key: key, folderId: self.folderId)
                self.keys.answered(action: "page")
                onDone(id)
            } catch {
                self.keys.failed("page", error: error)
                throw error
            }
        }
    }

    func newFolder(name: String, onDone: @escaping (String) -> Void) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return session.notify(.refused("name_required")) }
        let key = keys.key(action: "folder", payload: trimmed)
        write(.folderFailed) {
            do {
                let id = try await self.service.createFolder(name: trimmed, key: key, parentId: self.folderId, ownerUserId: nil)
                self.keys.answered(action: "folder")
                await self.load()
                onDone(id)
            } catch {
                self.keys.failed("folder", error: error)
                throw error
            }
        }
    }

    func rename(_ name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return session.notify(.refused("name_required")) }
        write(.folderFailed) {
            try await self.service.renameFolder(self.folderId, name: trimmed)
            await self.load()
        }
    }

    /// Move into [parentId], or to the top of Personal ([personal]) or Shared.
    func move(parentId: String?, personal: Bool) {
        write(.folderFailed) {
            try await self.service.moveFolder(self.folderId, parentId: parentId, personalOwner: parentId == nil && personal ? self.service.userId : nil)
            self.session.notify(.moved)
            await self.load()
            await self.loadTree()
        }
    }

    func delete() {
        write(.folderFailed) {
            try await self.service.deleteFolder(self.folderId)
            self.deleted = true
        }
    }

    /// "Write about this folder": its page is made, then opens like any page.
    func startPage(onDone: @escaping (String) -> Void) {
        startFailed = false
        write(.createFailed) {
            do {
                onDone(try await self.service.startFolderPage(self.folderId))
            } catch {
                self.startFailed = true
                throw error
            }
        }
    }
}

// ---- source link -------------------------------------------------------------------------

/// A remote document linked in (web `KnowledgeLinkedSourceView`): read, open the original, remove the link.
@MainActor
@Observable
final class SourceLinkModel {
    private let session: KnowledgeSession
    let linkId: String
    var link = Load<GetKnowledgeSourceLinkData>()
    var updatedAt: String?
    var canWrite = false
    var removed = false
    var busy = false

    init(session: KnowledgeSession, linkId: String) {
        self.session = session
        self.linkId = linkId
    }

    func load() async {
        link.loading = true
        link.problem = nil
        canWrite = await session.service.permissions().write
        do {
            let l = try await session.service.sourceLink(linkId)
            link = Load(value: l, loading: false)
            updatedAt = await session.service.sourceUpdatedAt(l.source)
        } catch {
            link = Load(value: nil, loading: false, problem: KProblem.of(error))
        }
    }

    func remove() {
        if session.isOffline { return session.notify(.offline) }
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await session.service.removeSourceLink(linkId)
                removed = true
            } catch {
                session.notify(.of(error, fallback: .removeFailed))
            }
        }
    }
}

// ---- synced sources ----------------------------------------------------------------------

/// The synced sources settings section (D25: the knowledge REST): status, Sync now, Remove.
@MainActor
@Observable
final class SyncedSourcesModel {
    private let session: KnowledgeSession
    var rows = Load<[ListKnowledgeSyncedSourcesDataItem]>()
    var permissions = KnowledgePermissions.companion.NONE
    var busy: Set<String> = []
    @ObservationIgnored private let keys = RequestKeys()
    @ObservationIgnored private lazy var refetch = Refetch { [weak self] in await self?.load() }
    @ObservationIgnored private var listening = false

    init(session: KnowledgeSession) { self.session = session }

    var userId: String? { session.service.userId }

    func start() async {
        if !listening {
            listening = true
            session.listen(self) { [weak self] change in
                if change is KnowledgeChangeSyncedSource || change is KnowledgeChangeResync { self?.refetch.schedule() }
            }
        }
        if rows.value == nil, let c = session.service.cachedSyncedSources() { rows = Load(value: c.value, loading: true, stale: c.stale) }
        permissions = await session.service.permissions()
        await load()
    }

    func retry() { refetch.now() }

    func load() async {
        do {
            let list = try await session.service.syncedSources()
            rows = Load(value: list, loading: false)
            session.service.storeSyncedSources(list)
        } catch {
            rows.loading = false
            rows.stale = rows.value != nil
            rows.problem = rows.value == nil ? KProblem.of(error) : nil
        }
    }

    /// Who may run or remove [row]: its owner, or for an organization source the org-sources scope.
    func canAct(_ row: ListKnowledgeSyncedSourcesDataItem) -> Bool {
        if let owner = row.ownerUserId { return owner == userId }
        return permissions.orgSources
    }

    func syncNow(_ row: ListKnowledgeSyncedSourcesDataItem) {
        if session.isOffline { return session.notify(.offline) }
        guard !busy.contains(row.id) else { return }
        let action = "sync:\(row.id)"
        let key = keys.key(action: action, payload: "")
        busy.insert(row.id)
        Task {
            defer { busy.remove(row.id) }
            do {
                try await session.service.syncNow(row.id, key: key)
                keys.answered(action: action)
                session.notify(.syncEnqueued)
                refetch.schedule()
            } catch {
                keys.failed(action, error: error)
                session.notify(KProblem.of(error) == .offline ? .offline : .syncFailed)
            }
        }
    }

    func remove(_ row: ListKnowledgeSyncedSourcesDataItem) {
        if session.isOffline { return session.notify(.offline) }
        guard !busy.contains(row.id) else { return }
        busy.insert(row.id)
        Task {
            defer { busy.remove(row.id) }
            do {
                try await session.service.removeSyncedSource(row.id)
                rows.value = rows.value?.filter { $0.id != row.id }
                session.notify(.sourceRemoved)
            } catch {
                session.notify(KProblem.of(error) == .offline ? .offline : .removeFailed)
            }
        }
    }
}

/// "Add synced source" (web `SyncedSourceAddTab`): the Drive folder id form, one keyed submit at a time.
@MainActor
@Observable
final class AddSourceModel {
    private let session: KnowledgeSession
    var form = SyncedSourceForm(
        folderId: "", displayName: "", intervalMinutes: 60, shared: false, sensitivity: .internal, appName: "google-drive")
    var noKinds = false
    var permissions = KnowledgePermissions.companion.NONE
    var submitting = false
    /// The server's refusal, shown under the form ("" = the generic failure).
    var error: String?
    var showProblem = false
    var created = false
    @ObservationIgnored private let keys = RequestKeys()

    init(session: KnowledgeSession) { self.session = session }

    func start() async {
        permissions = await session.service.permissions()
        // The kinds only gate the empty note: a failure keeps the form usable.
        if let n = try? await session.service.sourceKindsCount() { noKinds = n == 0 }
    }

    func edit(_ change: (SyncedSourceForm) -> SyncedSourceForm) {
        form = change(form)
        error = nil
    }

    func submit() {
        guard !submitting else { return }
        if form.problem != nil { showProblem = true; return }
        if session.isOffline { error = SharedText.text("native.share.offline"); return }
        let sent = SwiftKnowledge.shared.form(
            form: form, folderId: nil, displayName: nil, intervalMinutes: nil,
            shared: KotlinBoolean(bool: form.shared && permissions.orgSources), sensitivity: nil)
        let key = keys.key(action: "add", payload: sent.description)
        submitting = true
        error = nil
        Task {
            defer { submitting = false }
            do {
                try await session.service.addSyncedSource(sent, key: key)
                keys.answered(action: "add")
                session.notify(.sourceCreated)
                created = true
            } catch {
                keys.failed("add", error: error)
                let k = kotlinError(error)
                if let http = k as? ApiError.Http, !http.serverMessage.trimmingCharacters(in: .whitespaces).isEmpty {
                    self.error = http.serverMessage
                } else {
                    self.error = k is ApiError.Offline ? SharedText.text("native.share.offline") : ""
                }
            }
        }
    }
}
