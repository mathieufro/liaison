// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
@preconcurrency import LiaisonCore

/// Why a knowledge read or write did not go through: the core's [KnowledgeProblem], as a
/// Swift value the screens switch on (the mapping itself is the core's).
enum KProblem: Equatable {
    case noAccess, offline, failed
    case refused(String)
    case rejected(String)

    init(_ p: KnowledgeProblem) {
        switch onEnum(of: p) {
        case .noAccess: self = .noAccess
        case .offline: self = .offline
        case .failed: self = .failed
        case .refused(let r): self = .refused(r.reason)
        case .rejected(let r): self = .rejected(r.message)
        }
    }

    /// The problem an error from a knowledge call stands for (`KnowledgeProblem.of`).
    static func of(_ error: Error) -> KProblem { KProblem(KnowledgeProblemCompanion.shared.of(e: kotlinError(error))) }
}

/// The Kotlin error behind a Swift error of a core call (the stand-in server throws one too).
func kotlinError(_ error: Error) -> KotlinThrowable {
    if let k = error as? KnowledgeCallError { return k.cause }
    if let k = (error as NSError).userInfo["KotlinException"] as? KotlinThrowable { return k }
    return ApiError.Offline(traceId: nil, cause: nil)
}

/// An error the stand-in server answers with (the server's shape: an [ApiError]).
struct KnowledgeCallError: Error {
    let cause: KotlinThrowable

    static func http(_ status: Int32, reason: String? = nil, message: String = "") -> KnowledgeCallError {
        KnowledgeCallError(cause: ApiError.Http(
            status: status, code: nil, serverMessage: message, traceId: nil, workspaceDeletion: nil,
            details: reason.map { ["reason": $0] } ?? [:]))
    }

    static let offline = KnowledgeCallError(cause: ApiError.Offline(traceId: nil, cause: nil))
}

/// A copy kept on the device, and whether it is older than the server's.
struct Cached<T> {
    let value: T
    let stale: Bool
}

/// Notion import calls (the core's [NotionImport]; a stand-in in the debug builds).
@MainActor
protocol NotionImporting: AnyObject {
    func precheck(_ file: ImportFile) async -> NotionRefusal?
    /// Uploads [file]: `done(fileId, refusal, resumable)`; the handle cancels it.
    func upload(_ file: ImportFile, resumeId: String?, onUpload: @escaping (String) -> Void, onProgress: @escaping (Double) -> Void,
                done: @escaping (String?, NotionRefusal?, Bool) -> Void)
    func preview(fileId: String, access: ImportAccess) async throws -> NotionPreview
    func start(previewId: String, key: String) async throws -> String
    func run(_ id: String) async throws -> ImportRunView
    func resumable(userId: String, dismissed: String?) async -> ImportRunView?
    func undo(_ id: String) async throws -> UndoImportData
}

/// Knowledge for one signed-in session: the core's [KnowledgeClient] (typed contract routes,
/// keyed creates), its offline copies ([KnowledgeCache], per server and person, wiped with
/// the session), the page drafts, search and import. Every rule is the core's; this only
/// carries the calls to the screens (and lets the debug builds answer from a stand-in).
@MainActor
protocol KnowledgeService: AnyObject {
    var origin: String { get }
    var userId: String? { get }
    func permissions() async -> KnowledgePermissions
    func changes() -> AsyncStream<KnowledgeChange>

    // reads
    func homeSnapshot() async throws -> KnowledgeHomeSnapshot
    func tree() async throws -> [TreeFolder]
    func trash() async throws -> [ListKnowledgeTrashDataItem]
    func document(_ id: String) async throws -> GetKnowledgeDocumentData
    func backlinks(_ id: String) async throws -> [GetKnowledgeBacklinksDataBacklinksItem]
    func resolvePages(_ ids: [String]) async throws -> [String: String]
    func pickPages(_ q: String) async -> [EditorSuggestion]
    func mentions(_ q: String) async -> [EditorSuggestion]
    func memberNames() async -> [String: String]
    func versions(_ id: String) async throws -> [ListKnowledgeVersionsDataItem]
    func version(_ id: String, _ vid: String) async throws -> GetKnowledgeVersionData
    func folderPage(_ id: String) async throws -> GetKnowledgeFolderPageData
    func sourceLink(_ id: String) async throws -> GetKnowledgeSourceLinkData
    func sourceUpdatedAt(_ source: String) async -> String?
    func syncedSources() async throws -> [ListKnowledgeSyncedSourcesDataItem]
    func sourceKindsCount() async throws -> Int

    // writes
    func createPage(title: String, key: String, folderId: String?) async throws -> String
    func verify(_ id: String, revision: Int64) async throws
    func movePage(_ id: String, from: String?, to: String?) async throws
    func restoreVersion(_ id: String, _ vid: String, revision: Int64) async throws -> SavedPage
    func trashPage(_ id: String) async throws
    func restorePage(_ id: String) async throws
    func deleteForGood(_ id: String) async throws
    func discardUntouched(_ id: String) async
    func createFolder(name: String, key: String, parentId: String?, ownerUserId: String?) async throws -> String
    func renameFolder(_ id: String, name: String) async throws
    func moveFolder(_ id: String, parentId: String?, personalOwner: String?) async throws
    func deleteFolder(_ id: String) async throws
    func startFolderPage(_ id: String) async throws -> String
    func removeSourceLink(_ id: String) async throws
    func addSyncedSource(_ form: SyncedSourceForm, key: String) async throws
    func syncNow(_ id: String, key: String) async throws
    func removeSyncedSource(_ id: String) async throws
    /// "Create knowledge from…": the person's own agent conversation (nil: no personal agent).
    func discussCreateFrom(key: String) async throws -> String?

    // the autosave, search, sharing, import
    var saveApi: PageSaveApi { get }
    var drafts: PageDrafts? { get }
    func makeSearch() -> KnowledgeSearchHost
    var sharing: SharingService { get }
    var importer: NotionImporting { get }

    // offline copies
    func cachedHome() -> Cached<KnowledgeHomeSnapshot>?
    func storeHome(_ value: KnowledgeHomeSnapshot)
    func cachedDocument(_ id: String) -> Cached<GetKnowledgeDocumentData>?
    func storeDocument(_ value: GetKnowledgeDocumentData)
    func forgetDocument(_ id: String)
    func cachedFolder(_ id: String) -> Cached<GetKnowledgeFolderPageData>?
    func storeFolder(_ value: GetKnowledgeFolderPageData)
    func forgetFolder(_ id: String)
    func cachedSyncedSources() -> Cached<[ListKnowledgeSyncedSourcesDataItem]>?
    func storeSyncedSources(_ value: [ListKnowledgeSyncedSourcesDataItem])
}

/// The core's Notion import over the server and URLSession (presigned parts: no bearer to storage).
@MainActor
final class CoreNotionImporter: NotionImporting {
    private let notion: NotionImport
    private var cancelUpload: (() -> Void)?

    init(api: LiaisonApi) { notion = NotionImport(api: api, transport: URLSessionFileTransport.make()) }

    func precheck(_ file: ImportFile) async -> NotionRefusal? {
        do { return try await notion.precheck(file: file) } catch { return .other }
    }

    func upload(_ file: ImportFile, resumeId: String?, onUpload: @escaping (String) -> Void, onProgress: @escaping (Double) -> Void,
                done: @escaping (String?, NotionRefusal?, Bool) -> Void) {
        cancelUpload?()
        cancelUpload = SwiftNotionImport.shared.upload(
            notion: notion, file: file, resumeId: resumeId, onUpload: onUpload, onProgress: { onProgress($0.doubleValue) },
            done: { id, refusal, resumable, _ in done(id, refusal, resumable.boolValue) })
    }

    func preview(fileId: String, access: ImportAccess) async throws -> NotionPreview { try await notion.preview(fileId: fileId, access: access) }
    func start(previewId: String, key: String) async throws -> String { try await notion.start(previewId: previewId, key: key) }
    func run(_ id: String) async throws -> ImportRunView { try await notion.run(id: id) }
    func resumable(userId: String, dismissed: String?) async -> ImportRunView? { try? await notion.resumable(userId: userId, dismissed: dismissed) }
    func undo(_ id: String) async throws -> UndoImportData { try await notion.undo(id: id) }
}

/// Knowledge on the server (the core's [KnowledgeClient]).
@MainActor
final class LiveKnowledgeService: KnowledgeService {
    private let connection: ServerConnection
    private let chat: ChatClient
    private let client: KnowledgeClient
    private var subscribers: [UUID: AsyncStream<KnowledgeChange>.Continuation] = [:]
    private var eventsTask: Task<Void, Never>?
    private var names: [String: String]?
    let sharing: SharingService
    private(set) lazy var importer: NotionImporting = CoreNotionImporter(api: connection.api)

    init(connection: ServerConnection, chat: ChatClient) {
        self.connection = connection
        self.chat = chat
        client = KnowledgeClient(api: connection.api)
        sharing = CoreSharingService(api: connection.api)
    }

    deinit { eventsTask?.cancel() }

    var origin: String { connection.origin.origin }
    var userId: String? { connection.sessionScope.value?.userId }

    private var cache: KnowledgeCache? {
        guard let store = connection.cache else { return nil }
        let connection = connection
        return KnowledgeCache(cache: store, scope: { connection.sessionScope.value })
    }

    func permissions() async -> KnowledgePermissions {
        (try? await client.permissions()) ?? KnowledgePermissions.companion.NONE
    }

    // ---- realtime ------------------------------------------------------------------------

    func attach(_ opened: RealtimeSession?) {
        eventsTask?.cancel()
        guard let opened else { return }
        eventsTask = Task { [weak self] in
            for await event in opened.events {
                guard let change = KnowledgeChangeCompanion.shared.of(event: event) else { continue }
                self?.publish(change)
            }
        }
    }

    func detach() {
        eventsTask?.cancel()
        eventsTask = nil
        names = nil
    }

    private func publish(_ change: KnowledgeChange) {
        for c in subscribers.values { c.yield(change) }
    }

    func changes() -> AsyncStream<KnowledgeChange> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<KnowledgeChange>.makeStream(bufferingPolicy: .bufferingNewest(16))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { @MainActor in self?.subscribers[id] = nil } }
        return stream
    }

    // ---- reads ---------------------------------------------------------------------------

    func homeSnapshot() async throws -> KnowledgeHomeSnapshot { try await client.homeSnapshot() }
    func tree() async throws -> [TreeFolder] { try await client.tree() }
    func trash() async throws -> [ListKnowledgeTrashDataItem] { try await client.trash() }
    func document(_ id: String) async throws -> GetKnowledgeDocumentData { try await client.document(id: id) }
    func backlinks(_ id: String) async throws -> [GetKnowledgeBacklinksDataBacklinksItem] { try await client.backlinks(id: id) }

    func resolvePages(_ ids: [String]) async throws -> [String: String] {
        let pages = try await client.resolvePages(ids: ids)
        return Dictionary(pages.map { ($0.id, $0.title) }, uniquingKeysWith: { a, _ in a })
    }

    func pickPages(_ q: String) async -> [EditorSuggestion] {
        let pages = (try? await client.pickPages(q: q)) ?? []
        return pages.prefix(8).map { EditorSuggestion(kind: .page, id: $0.id, label: $0.title) }
    }

    func mentions(_ q: String) async -> [EditorSuggestion] {
        let found = (try? await chat.searchMentions(q)) ?? []
        return found.filter { $0.kind == .user || $0.kind == .agent }.prefix(8)
            .map { EditorSuggestion(kind: .person, id: "\($0.kind.rawValue):\($0.id)", label: $0.label, detail: $0.secondaryLabel) }
    }

    func memberNames() async -> [String: String] {
        if let names { return names }
        guard let members = try? await connection.api.listKnowledgeShareMembers(traceId: TraceId.shared.next()) else { return [:] }
        let made = Dictionary(members.map { ($0.userId, $0.name) }, uniquingKeysWith: { a, _ in a })
        names = made
        return made
    }

    func versions(_ id: String) async throws -> [ListKnowledgeVersionsDataItem] { try await client.versions(id: id) }
    func version(_ id: String, _ vid: String) async throws -> GetKnowledgeVersionData { try await client.version(id: id, vid: vid) }
    func folderPage(_ id: String) async throws -> GetKnowledgeFolderPageData { try await client.folderPage(id: id) }
    func sourceLink(_ id: String) async throws -> GetKnowledgeSourceLinkData { try await client.sourceLink(id: id) }
    func sourceUpdatedAt(_ source: String) async -> String? { (try? await client.sourcePolicy(source: source))?.updatedAt }
    func syncedSources() async throws -> [ListKnowledgeSyncedSourcesDataItem] { try await client.syncedSources() }
    func sourceKindsCount() async throws -> Int { try await client.sourceKinds().count }

    // ---- writes --------------------------------------------------------------------------

    func createPage(title: String, key: String, folderId: String?) async throws -> String {
        try await client.createPage(title: title, key: key, collectionId: folderId, personal: folderId == nil).id
    }

    func verify(_ id: String, revision: Int64) async throws { try await client.verify(id: id, revision: revision) }
    func movePage(_ id: String, from: String?, to: String?) async throws { try await client.movePage(id: id, from: from, to: to) }

    func restoreVersion(_ id: String, _ vid: String, revision: Int64) async throws -> SavedPage {
        let row = try await client.restoreVersion(id: id, vid: vid, revision: revision)
        return SavedPage(id: row.id, title: row.title, body: row.body, revision: row.revision, updatedAt: row.updatedAt, updatedBy: row.updatedBy)
    }

    func trashPage(_ id: String) async throws { try await client.trashPage(id: id) }
    func restorePage(_ id: String) async throws { try await client.restorePage(id: id) }
    func deleteForGood(_ id: String) async throws { try await client.deleteForGood(id: id) }
    func discardUntouched(_ id: String) async { _ = try? await client.discardUntouched(id: id) }

    func createFolder(name: String, key: String, parentId: String?, ownerUserId: String?) async throws -> String {
        try await client.createFolder(name: name, key: key, parentId: parentId, ownerUserId: ownerUserId).id
    }

    func renameFolder(_ id: String, name: String) async throws { _ = try await client.renameFolder(id: id, name: name) }
    func moveFolder(_ id: String, parentId: String?, personalOwner: String?) async throws {
        _ = try await client.moveFolder(id: id, parentId: parentId, personalOwner: personalOwner)
    }
    func deleteFolder(_ id: String) async throws { try await client.deleteFolder(id: id) }
    func startFolderPage(_ id: String) async throws -> String { try await client.startFolderPage(id: id, body: nil).id }
    func removeSourceLink(_ id: String) async throws { try await client.removeSourceLink(id: id) }
    func addSyncedSource(_ form: SyncedSourceForm, key: String) async throws { _ = try await client.addSyncedSource(form: form, key: key) }
    func syncNow(_ id: String, key: String) async throws { try await client.syncNow(id: id, key: key) }
    func removeSyncedSource(_ id: String) async throws { try await client.removeSyncedSource(id: id) }

    func discussCreateFrom(key: String) async throws -> String? {
        guard let me = userId else { return nil }
        return try await client.discussCreateFrom(userId: me, correlationId: key)
    }

    // ---- autosave, search ----------------------------------------------------------------

    var saveApi: PageSaveApi { client.saveApi }
    var drafts: PageDrafts? { cache?.drafts }
    func makeSearch() -> KnowledgeSearchHost { KnowledgeSearchHost.companion.forClient(client: client) }

    // ---- offline copies ------------------------------------------------------------------

    func cachedHome() -> Cached<KnowledgeHomeSnapshot>? { cache?.home().map { Cached(value: $0.value!, stale: $0.stale) } }
    func storeHome(_ value: KnowledgeHomeSnapshot) { cache?.putHome(value: value) }
    func cachedDocument(_ id: String) -> Cached<GetKnowledgeDocumentData>? { cache?.document(id: id).map { Cached(value: $0.value!, stale: $0.stale) } }
    func storeDocument(_ value: GetKnowledgeDocumentData) { cache?.putDocument(value: value) }
    func forgetDocument(_ id: String) { cache?.forgetDocument(id: id) }
    func cachedFolder(_ id: String) -> Cached<GetKnowledgeFolderPageData>? { cache?.folder(id: id).map { Cached(value: $0.value!, stale: $0.stale) } }
    func storeFolder(_ value: GetKnowledgeFolderPageData) { cache?.putFolder(value: value) }
    func forgetFolder(_ id: String) { cache?.forgetFolder(id: id) }
    func cachedSyncedSources() -> Cached<[ListKnowledgeSyncedSourcesDataItem]>? {
        guard let c = cache?.syncedSources(), let rows = c.value as? [ListKnowledgeSyncedSourcesDataItem] else { return nil }
        return Cached(value: rows, stale: c.stale)
    }
    func storeSyncedSources(_ value: [ListKnowledgeSyncedSourcesDataItem]) { cache?.putSyncedSources(value: value) }
}
