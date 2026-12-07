// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
@preconcurrency import LiaisonCore

/// Knowledge answers in the server's shapes (decoded by the contract, never hand-built), for
/// the stand-in server of the debug builds and the tests. Sample data only: not catalog copy.
enum KnowledgeFixtures {
    static let me = "11111111-1111-4111-8111-111111111111"
    static let doc = "22222222-2222-4222-8222-222222222222"
    static let folder = "33333333-3333-4333-8333-333333333333"
    static let linked = "44444444-4444-4444-8444-444444444444"
    static let synced = "55555555-5555-4555-8555-555555555555"
    static let body = "Customers can return an item within **30 days**.\n\n- Keep the receipt\n- [ ] Check the packaging\n\nSee [](knowledge:document:\(linked)) for claims."

    static func row(_ id: String, _ title: String, review: String = "unverified", updated: String = "2026-11-30T10:00:00Z") -> String {
        #"{"id":"\#(id)","title":"\#(title)","displayTitle":"\#(title)","body":"","revision":3,"createdAt":"2026-11-01T09:00:00Z","createdBy":"\#(me)","documentScope":"organization","orgAccess":"viewer","orgId":"o1","reviewStatus":"\#(review)","team":[],"updatedAt":"\#(updated)","updatedBy":"\#(me)"}"#
    }

    static var homeJSON: String {
        #"{"recent":[\#(row(doc, "Return policy", review: "verified")),\#(row(linked, "Carrier claims", review: "needs_review", updated: "2026-11-29T15:00:00Z"))],"needsReview":[\#(row(linked, "Carrier claims", review: "needs_review"))],"personal":[],"sourceHealth":[],"unfiledCount":1}"#
    }

    static let emptyHomeJSON = #"{"recent":[],"needsReview":[],"personal":[],"sourceHealth":[],"unfiledCount":0}"#

    static var treeJSON: String {
        #"""
        [{"id":"\#(folder)","kind":"folder","name":"Policies","parentId":null,"ownerUserId":null,"children":[
          {"id":"f2","kind":"folder","name":"Shipping","parentId":"\#(folder)","ownerUserId":null,"children":[],"documents":[{"id":"\#(linked)","title":"Carrier claims","canEdit":true}]}
        ],"documents":[{"id":"\#(doc)","title":"Return policy","canEdit":true}]},
        {"id":"f9","kind":"folder","name":"Drive manuals","parentId":null,"ownerUserId":null,"syncedSourceId":"s1","children":[],"documents":[]},
        {"id":"p1","kind":"folder","name":"My drafts","parentId":null,"ownerUserId":"\#(me)","children":[],"documents":[]},
        {"id":"__personal_notes__","kind":"personal_notes","name":"Personal notes","parentId":null,"ownerUserId":"\#(me)","virtual":true,"children":[],"documents":[{"id":"n1","title":"Call notes","canEdit":true}]},
        {"id":"__unfiled__","kind":"unfiled","name":"Unfiled","parentId":null,"ownerUserId":null,"virtual":true,"children":[],"documents":[{"id":"u1","title":"Loose page","canEdit":true}]}]
        """#
    }

    static func documentJSON(id: String, title: String, body: String, revision: Int64, canEdit: Bool, synced: Bool, updatedBy: String = "u2") -> String {
        let bodyJSON = String(data: try! JSONEncoder().encode(body), encoding: .utf8)!
        let titleJSON = String(data: try! JSONEncoder().encode(title), encoding: .utf8)!
        let syncedPart = synced ? #","syncedSourceId":"s1","syncedSourceApp":"google-drive","externalPath":"https://drive.google.com/file/d/abc""# : ""
        return #"{"id":"\#(id)","title":\#(titleJSON),"body":\#(bodyJSON),"revision":\#(revision),"canEdit":\#(canEdit),"createdAt":"2026-11-01T09:00:00Z","createdBy":"\#(me)","documentScope":"organization","orgAccess":"viewer","orgId":"o1","reviewStatus":"verified","team":[],"updatedAt":"2026-11-30T10:00:00Z","updatedBy":"\#(updatedBy)"\#(syncedPart)}"#
    }

    static var folderJSON: String {
        #"{"canStartPage":true,"folder":{"id":"\#(folder)","name":"Policies","parentId":null,"ownerUserId":null,"synced":false},"folders":[{"id":"f2","name":"Shipping"}],"more":false,"pages":[{"id":"\#(doc)","title":"Return policy"},{"id":"d3","title":"Warranty"}]}"#
    }

    static let trashJSON = #"[{"archivedAt":"2026-11-28T10:00:00Z","daysLeft":28,"id":"t1","title":"Old pricing","trashedAt":"2026-11-28T10:00:00Z","trashedByName":"Ada Lovelace"},{"archivedAt":"2026-10-01T10:00:00Z","id":"t2","title":"Archived memo"}]"#

    static var sourcesJSON: String {
        #"[{"id":"s1","appName":"google-drive","createdAt":"x","createdBy":"\#(me)","displayName":"Product manuals","folderRef":"0AB-xyz_12345","lastSyncAt":"2026-11-30T09:00:00Z","lastSyncStatus":"ok","orgId":"o1","ownerUserId":"\#(me)","rootCollectionId":"c1","syncIntervalSeconds":3600,"updatedAt":"x"},{"id":"s2","appName":"gitlab","createdAt":"x","createdBy":"u2","displayName":"Engineering handbook","folderRef":"group/handbook","lastSyncStatus":"error","lastError":"401","orgId":"o1","rootCollectionId":"c2","syncIntervalSeconds":3600,"updatedAt":"x"}]"#
    }

    static let versionsJSON = #"[{"authorName":"Lucas Pereira","authorType":"user","createdAt":"2026-11-30T10:00:00Z","id":"v2","kind":"edit","startedAt":"2026-11-30T09:00:00Z","title":"Return policy","updatedAt":"2026-11-30T10:00:00Z"},{"authorName":"Amina Cherif","authorType":"user","createdAt":"2026-11-20T10:00:00Z","id":"v1","kind":"baseline","startedAt":"2026-11-20T09:00:00Z","title":"Return policy","updatedAt":"2026-11-20T10:00:00Z"}]"#

    static let versionJSON = #"{"authorName":"Amina Cherif","authorType":"user","body":"Customers can return an item within **14 days**.","createdAt":"2026-11-20T10:00:00Z","id":"v1","kind":"baseline","startedAt":"2026-11-20T09:00:00Z","title":"Return policy","updatedAt":"2026-11-20T10:00:00Z"}"#

    static var backlinksJSON: String { #"[{"app":"knowledge","entityId":"\#(linked)","entityType":"document","kind":"page","title":"Carrier claims"}]"# }

    static let sourceLinkJSON = #"{"id":"l1","reviewStatus":"unverified","source":"google-drive","title":"Supplier contract","url":"https://drive.google.com/file/d/xyz","visibilityStatus":"visible"}"#

    static var searchJSON: String {
        #"{"hits":[{"source":"knowledge","sourceEntityId":"\#(doc)","title":"Return policy","snippet":"Customers can return an item within 30 days.","type":"document"},{"source":"google-drive","sourceEntityId":"g1","title":"Returns form","snippet":"The form customers fill in.","type":"file","url":"https://drive.google.com/file/d/g1"}],"sourceStatuses":[],"cursors":{},"duplicates":[],"final":true}"#
    }

    static let previewJSON = #"{"previewId":"pv1","counts":{"knowledge.document":{"created":42,"skipped":3,"failed":0},"knowledge.collection":{"created":6,"skipped":0,"failed":0}},"errorRate":0.0,"errors":[],"next":"x","report":{},"transform":"t","named":{"filesToCopy":12,"lossesNotListed":0,"attachmentsMissing":0,"missingFiles":[],"losses":[{"what":"embed (youtube)","where":"Onboarding / Welcome"}],"entries":{"markdown":48,"csv":1,"html":0,"other":2}}}"#
}

/// Page drafts kept across an app kill in the stand-in (a file of the app's own, written at once).
final class StubPageDrafts: NSObject, PageDrafts {
    private let url = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("stub-knowledge-drafts.json")

    private var stored: [String: [String: String]] {
        get { (try? JSONDecoder().decode([String: [String: String]].self, from: Data(contentsOf: url))) ?? [:] }
        set { try? JSONEncoder().encode(newValue).write(to: url, options: .atomic) }
    }

    func get(docId: String) -> PageDraft? {
        guard let d = stored[docId], let title = d["title"], let body = d["body"],
              let base = d["base"].flatMap(Int64.init), let at = d["at"].flatMap(Int64.init) else { return nil }
        return PageDraft(docId: docId, title: title, body: body, baseRevision: base, atMillis: at)
    }

    func put(draft: PageDraft) {
        var all = stored
        all[draft.docId] = ["title": draft.title, "body": draft.body, "base": String(draft.baseRevision), "at": String(draft.atMillis)]
        stored = all
    }

    func remove(docId: String) {
        var all = stored
        all[docId] = nil
        stored = all
    }

    func all() -> [PageDraft] { stored.keys.compactMap { get(docId: $0) } }

    func clear() { try? FileManager.default.removeItem(at: url) }
}

/// A stand-in Notion import: a zip named `*.pdf` is refused, anything else uploads and previews.
@MainActor
final class StubNotionImporter: NotionImporting {
    var starts = 0

    func precheck(_ file: ImportFile) async -> NotionRefusal? { file.name.lowercased().hasSuffix(".pdf") ? .pdf : nil }

    func upload(_ file: ImportFile, resumeId: String?, onUpload: @escaping (String) -> Void, onProgress: @escaping (Double) -> Void,
                done: @escaping (String?, NotionRefusal?, Bool) -> Void) {
        onUpload("up1")
        onProgress(0.5)
        Task { @MainActor in done("file1", nil, false) }
    }

    func preview(fileId: String, access: ImportAccess) async throws -> NotionPreview { SwiftKnowledge.shared.preview(json: KnowledgeFixtures.previewJSON) }

    func start(previewId: String, key: String) async throws -> String {
        starts += 1
        return "run1"
    }

    func run(_ id: String) async throws -> ImportRunView {
        ImportRunView(id: id, status: "done", done: 48, created: ["knowledge.document": KotlinLong(value: 42), "knowledge.collection": KotlinLong(value: 6)],
                      losses: LossSummary(groups: [], listed: 0, notListed: 0))
    }

    func resumable(userId: String, dismissed: String?) async -> ImportRunView? { nil }

    func undo(_ id: String) async throws -> UndoImportData { UndoImportData(deleted: 48, records: 12, refused: []) }
}

/// Knowledge from a stand-in server (`-LiaisonStub`): the fixtures, with flags
/// `-LiaisonStubKnowledgeReader` (read only), `-LiaisonStubKnowledgeEmpty`, `-LiaisonStubKnowledgeHomeFails`,
/// `-LiaisonStubKnowledgeNoAccess` (pages answer 403), `-LiaisonStubKnowledgeSynced` (the page is synced),
/// `-LiaisonStubKnowledgeConflict` (someone else saved the page: the next save is a 409),
/// `-LiaisonStubKnowledgeSavesOffline` (saves get no answer), `-LiaisonStubKnowledgeFreshDrafts` (no draft kept).
@MainActor
final class StubKnowledgeService: KnowledgeService {
    private let args = ProcessInfo.processInfo.arguments
    var reader: Bool
    var empty: Bool
    var homeFails: Bool
    var noAccess: Bool
    var syncedPage: Bool
    var conflict: Bool { get { store.conflict } set { store.conflict = newValue } }
    var offline = false { didSet { store.offline = offline || savesOffline } }
    /// Saves get no answer (the device lost the network while the page is open).
    var savesOffline: Bool { didSet { store.offline = offline || savesOffline } }
    private(set) var created: [String] = []
    private(set) var trashed: [String] = []
    private var pages: [String: (title: String, body: String, revision: Int64)] {
        get { store.pages }
        set { store.pages = newValue }
    }
    private var trashRows = SwiftKnowledge.shared.trash(json: KnowledgeFixtures.trashJSON)
    private var sources = SwiftKnowledge.shared.syncedSources(json: KnowledgeFixtures.sourcesJSON)
    let stubDrafts = StubPageDrafts()
    let stubImporter = StubNotionImporter()
    let sharing: SharingService = StubSharingService(canManage: true)
    private var continuations: [UUID: AsyncStream<KnowledgeChange>.Continuation] = [:]

    init() {
        reader = args.contains("-LiaisonStubKnowledgeReader")
        empty = args.contains("-LiaisonStubKnowledgeEmpty")
        homeFails = args.contains("-LiaisonStubKnowledgeHomeFails")
        noAccess = args.contains("-LiaisonStubKnowledgeNoAccess")
        syncedPage = args.contains("-LiaisonStubKnowledgeSynced")
        savesOffline = args.contains("-LiaisonStubKnowledgeSavesOffline")
        store.offline = savesOffline
        store.conflict = args.contains("-LiaisonStubKnowledgeConflict")
        if args.contains("-LiaisonStubKnowledgeFreshDrafts") { stubDrafts.clear() }
        pages[KnowledgeFixtures.doc] = ("Return policy", KnowledgeFixtures.body, 4)
    }

    let origin = "https://\(StubServerStore.stubHost)"
    var userId: String? { KnowledgeFixtures.me }

    func permissions() async -> KnowledgePermissions {
        reader
            ? KnowledgePermissions(read: true, write: false, admin: false, sourcesManage: false, importRun: false, importUndo: false)
            : KnowledgePermissions(read: true, write: true, admin: true, sourcesManage: true, importRun: true, importUndo: true)
    }

    func changes() -> AsyncStream<KnowledgeChange> {
        let id = UUID()
        let (stream, c) = AsyncStream<KnowledgeChange>.makeStream()
        continuations[id] = c
        c.onTermination = { [weak self] _ in Task { @MainActor in self?.continuations[id] = nil } }
        return stream
    }

    func send(_ change: KnowledgeChange) { for c in continuations.values { c.yield(change) } }

    private func guardOnline() throws { if offline { throw KnowledgeCallError.offline } }

    func homeSnapshot() async throws -> KnowledgeHomeSnapshot {
        try guardOnline()
        if homeFails { throw KnowledgeCallError.http(500) }
        if empty { return KnowledgeHomeSnapshot(home: SwiftKnowledge.shared.home(json: KnowledgeFixtures.emptyHomeJSON), tree: []) }
        return KnowledgeHomeSnapshot(home: SwiftKnowledge.shared.home(json: KnowledgeFixtures.homeJSON), tree: try await tree())
    }

    func tree() async throws -> [TreeFolder] { empty ? [] : SwiftKnowledge.shared.tree(json: KnowledgeFixtures.treeJSON) }
    func trash() async throws -> [ListKnowledgeTrashDataItem] { try guardOnline(); return trashRows }

    func document(_ id: String) async throws -> GetKnowledgeDocumentData {
        try guardOnline()
        if noAccess { throw KnowledgeCallError.http(403) }
        let p = pages[id] ?? (id == KnowledgeFixtures.linked ? ("Carrier claims", "File a claim within 7 days.", 2) : ("", "", 1))
        return SwiftKnowledge.shared.document(json: KnowledgeFixtures.documentJSON(
            id: id, title: p.title, body: p.body, revision: p.revision, canEdit: !reader, synced: syncedPage))
    }

    func backlinks(_ id: String) async throws -> [GetKnowledgeBacklinksDataBacklinksItem] {
        id == KnowledgeFixtures.doc ? SwiftKnowledge.shared.backlinks(json: KnowledgeFixtures.backlinksJSON) : []
    }

    func resolvePages(_ ids: [String]) async throws -> [String: String] {
        Dictionary(uniqueKeysWithValues: ids.filter { $0 == KnowledgeFixtures.linked }.map { ($0, "Carrier claims") })
    }

    func pickPages(_ q: String) async -> [EditorSuggestion] { [EditorSuggestion(kind: .page, id: KnowledgeFixtures.linked, label: "Carrier claims")] }
    func mentions(_ q: String) async -> [EditorSuggestion] { [EditorSuggestion(kind: .person, id: "user:u2", label: "Lucas Pereira")] }
    func memberNames() async -> [String: String] { ["u2": "Lucas Pereira", KnowledgeFixtures.me: "Elodie Vasseur"] }
    func versions(_ id: String) async throws -> [ListKnowledgeVersionsDataItem] { SwiftKnowledge.shared.versions(json: KnowledgeFixtures.versionsJSON) }
    func version(_ id: String, _ vid: String) async throws -> GetKnowledgeVersionData { SwiftKnowledge.shared.version(json: KnowledgeFixtures.versionJSON) }

    func folderPage(_ id: String) async throws -> GetKnowledgeFolderPageData {
        try guardOnline()
        if noAccess { throw KnowledgeCallError.http(404) }
        return SwiftKnowledge.shared.folder(json: KnowledgeFixtures.folderJSON)
    }

    func sourceLink(_ id: String) async throws -> GetKnowledgeSourceLinkData { SwiftKnowledge.shared.sourceLink(json: KnowledgeFixtures.sourceLinkJSON) }
    func sourceUpdatedAt(_ source: String) async -> String? { "2026-11-30T09:00:00Z" }
    func syncedSources() async throws -> [ListKnowledgeSyncedSourcesDataItem] { try guardOnline(); return sources }
    func sourceKindsCount() async throws -> Int { 1 }

    func createPage(title: String, key: String, folderId: String?) async throws -> String {
        try guardOnline()
        let id = "new-\(created.count + 1)"
        created.append(key)
        pages[id] = (title, "", 1)
        return id
    }

    func verify(_ id: String, revision: Int64) async throws { try guardOnline() }
    func movePage(_ id: String, from: String?, to: String?) async throws { try guardOnline() }

    func restoreVersion(_ id: String, _ vid: String, revision: Int64) async throws -> SavedPage {
        try guardOnline()
        let v = SwiftKnowledge.shared.version(json: KnowledgeFixtures.versionJSON)
        let next = (pages[id]?.revision ?? revision) + 1
        pages[id] = (v.title, v.body, next)
        return SavedPage(id: id, title: v.title, body: v.body, revision: next, updatedAt: nil, updatedBy: KnowledgeFixtures.me)
    }

    func trashPage(_ id: String) async throws {
        try guardOnline()
        trashed.append(id)
    }

    func restorePage(_ id: String) async throws {
        try guardOnline()
        trashed.removeAll { $0 == id }
        trashRows = trashRows.filter { $0.id != id }
    }

    func deleteForGood(_ id: String) async throws {
        try guardOnline()
        trashRows = trashRows.filter { $0.id != id }
    }

    func discardUntouched(_ id: String) async { pages[id] = nil }

    func createFolder(name: String, key: String, parentId: String?, ownerUserId: String?) async throws -> String {
        try guardOnline()
        created.append(key)
        return KnowledgeFixtures.folder
    }

    func renameFolder(_ id: String, name: String) async throws { try guardOnline() }
    func moveFolder(_ id: String, parentId: String?, personalOwner: String?) async throws { try guardOnline() }
    func deleteFolder(_ id: String) async throws { try guardOnline() }
    func startFolderPage(_ id: String) async throws -> String { try guardOnline(); return KnowledgeFixtures.doc }
    func removeSourceLink(_ id: String) async throws { try guardOnline() }

    func addSyncedSource(_ form: SyncedSourceForm, key: String) async throws {
        try guardOnline()
        created.append(key)
    }

    func syncNow(_ id: String, key: String) async throws { try guardOnline() }

    func removeSyncedSource(_ id: String) async throws {
        try guardOnline()
        sources = sources.filter { $0.id != id }
    }

    func discussCreateFrom(key: String) async throws -> String? { try guardOnline(); return "t-agent" }

    // ---- autosave ---------------------------------------------------------------------------

    /// The pages and what the autosave sent, kept apart from the main actor: the core calls the
    /// save routes from its own callbacks (one thread in practice: the main one).
    final class PageStore: @unchecked Sendable {
        var pages: [String: (title: String, body: String, revision: Int64)] = [:]
        var saves: [(text: PageText, revision: Int64, fresh: Bool)] = []
        var keptAside: [PageText] = []
        var conflict = false
        var offline = false
    }

    let store = PageStore()
    var saves: [(text: PageText, revision: Int64, fresh: Bool)] { store.saves }
    var keptAside: [PageText] { store.keptAside }

    private(set) lazy var saveApi: PageSaveApi = { [store] in
        CallbackPageSaveApi(
            saveText: { docId, text, revision, _, fresh, done in
                store.saves.append((text, revision.int64Value, fresh.boolValue))
                var stored = store.pages[docId] ?? ("", "", 1)
                if store.offline { _ = done(nil, ApiError.Offline(traceId: nil, cause: nil)); return }
                if store.conflict && !fresh.boolValue {
                    // Someone else rewrote the same lines: a 409, and the stored page is theirs.
                    stored = ("Return policy (US)", "Customers can return an item within **45 days**.", stored.revision + 1)
                    store.pages[docId] = stored
                    store.conflict = false
                    _ = done(nil, ApiError.Http(status: 409, code: "revision_conflict", serverMessage: "", traceId: nil, workspaceDeletion: nil, details: [:]))
                    return
                }
                if revision.int64Value != stored.revision && !fresh.boolValue {
                    _ = done(nil, ApiError.Http(status: 409, code: "revision_conflict", serverMessage: "", traceId: nil, workspaceDeletion: nil, details: [:]))
                    return
                }
                let next = max(stored.revision, revision.int64Value) + 1
                store.pages[docId] = (text.title, text.body, next)
                _ = done(SavedPage(id: docId, title: text.title, body: text.body, revision: next, updatedAt: "2026-12-01T10:00:00Z", updatedBy: KnowledgeFixtures.me), nil)
            },
            readPage: { docId, done in
                let p = store.pages[docId] ?? ("", "", 1)
                _ = done(SavedPage(id: docId, title: p.title, body: p.body, revision: p.revision, updatedAt: "2026-12-01T09:59:00Z", updatedBy: "u2"), nil)
            },
            keepText: { _, text, _, _, done in
                store.keptAside.append(text)
                _ = done(nil)
            })
    }()

    var drafts: PageDrafts? { stubDrafts }

    func makeSearch() -> KnowledgeSearchHost {
        KnowledgeSearchHost.companion.withCallback { _, done in
            _ = done(SwiftKnowledge.shared.search(json: KnowledgeFixtures.searchJSON), nil)
        }
    }

    var importer: NotionImporting { stubImporter }

    // ---- offline copies (none in the stand-in) -----------------------------------------------

    func cachedHome() -> Cached<KnowledgeHomeSnapshot>? { nil }
    func storeHome(_ value: KnowledgeHomeSnapshot) {}
    func cachedDocument(_ id: String) -> Cached<GetKnowledgeDocumentData>? { nil }
    func storeDocument(_ value: GetKnowledgeDocumentData) {}
    func forgetDocument(_ id: String) {}
    func cachedFolder(_ id: String) -> Cached<GetKnowledgeFolderPageData>? { nil }
    func storeFolder(_ value: GetKnowledgeFolderPageData) {}
    func forgetFolder(_ id: String) {}
    func cachedSyncedSources() -> Cached<[ListKnowledgeSyncedSourcesDataItem]>? { nil }
    func storeSyncedSources(_ value: [ListKnowledgeSyncedSourcesDataItem]) {}
}
#endif
