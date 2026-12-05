// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import UniformTypeIdentifiers
@preconcurrency import LiaisonCore

/// Why an admin read has nothing to show: never drawn as an empty state (checklist 10).
enum AdminProblem: Equatable {
    case offline, noAccess, gone, failed

    static func of(_ error: Error) -> AdminProblem {
        let k = adminError(error)
        if k is ApiError.Offline { return .offline }
        if let h = k as? ApiError.Http {
            if h.status == 401 || h.status == 403 { return .noAccess }
            if h.status == 404 { return .gone }
        }
        return .failed
    }
}

/// The Kotlin error behind a Swift error of a core call (the stand-in throws one too).
func adminError(_ error: Error) -> KotlinThrowable {
    if let e = error as? AdminCallError { return e.cause }
    return kotlinError(error)
}

/// An error the stand-in server answers with (the server's shape: an [ApiError]).
struct AdminCallError: Error {
    let cause: KotlinThrowable

    static func http(_ status: Int32, code: String? = nil, message: String = "", details: [String: String] = [:]) -> AdminCallError {
        AdminCallError(cause: ApiError.Http(
            status: status, code: code, serverMessage: message, traceId: nil, workspaceDeletion: nil, details: details))
    }

    static let offline = AdminCallError(cause: ApiError.Offline(traceId: nil, cause: nil))
}

/// A read as a screen shows it: the value (fresh or a cached copy), loading, why it failed.
struct AdminLoad<T> {
    var value: T?
    var loading = true
    var stale = false
    var problem: AdminProblem?

    static func loaded(_ v: T) -> AdminLoad<T> { AdminLoad(value: v, loading: false) }

    /// After a failed read: the copy shown stays (stale), else the failure is shown.
    func failed(_ error: Error) -> AdminLoad<T> {
        AdminLoad(value: value, loading: false, stale: value != nil, problem: AdminProblem.of(error))
    }
}

/// A copy kept on the device, and whether it is older than the server's.
struct AdminCached<T> {
    let value: T
    let stale: Bool
}

/// A file the person picked for an import, copied into the app's own folder.
struct AdminPickedFile: Equatable {
    let path: String
    let name: String
    let size: Int64
    let mimeType: String

    /// The picked file copied out of its security scope (the scope does not outlive the pick).
    static func copy(_ url: URL) -> AdminPickedFile? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let dir = folder
        try? FileManager.default.removeItem(at: dir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dest = dir.appendingPathComponent(AttachmentFiles.safeName(url.lastPathComponent, fallback: "import"))
        do { try FileManager.default.copyItem(at: url, to: dest) } catch { return nil }
        let size = (try? FileManager.default.attributesOfItem(atPath: dest.path)[.size] as? NSNumber)?.int64Value ?? 0
        let mime = UTType(filenameExtension: dest.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        return AdminPickedFile(path: dest.path, name: dest.lastPathComponent, size: size, mimeType: mime)
    }

    static var folder: URL { FileManager.default.temporaryDirectory.appendingPathComponent("admin-import", isDirectory: true) }

    /// The copies go (the import started, or sign-out).
    static func wipe() { try? FileManager.default.removeItem(at: folder) }
}

/// Why an upload stopped: interrupted (the same file picked again continues `uploadId`), or failed.
enum AdminUploadError: Error, Equatable {
    case interrupted(uploadId: String)
    case failed
}

/// The admin screens' calls: the core's [AdminClient] (typed contract routes, keyed creates,
/// set-style grants, refusals with the server's words) and its offline copies ([AdminCache],
/// per server and person, wiped with the session). Every rule is the core's; this only carries
/// the calls to the screens (and lets the debug builds answer from a stand-in).
@MainActor
protocol AdminService: AnyObject {
    var selfId: String? { get }
    func scopes() async -> [String]

    // people
    func nextPeople(_ view: UsersView, after: PeoplePage) async throws -> PeoplePage
    func importedCount() async throws -> Int64
    func person(_ id: String) async throws -> GetAdminUserData
    func invite(_ draft: InviteDraft, key: String) async throws -> any LiaisonCore.InviteOutcome
    func rename(_ id: String, name: String) async throws -> GetAdminUserData
    func deactivate(_ id: String, accountsTo: (any AccountsTo)?) async throws -> any DeactivateOutcome
    func reactivate(_ id: String) async throws
    func setRole(userId: String, roleId: String, on: Bool) async throws
    func setUserScope(userId: String, scope: String, on: Bool) async throws
    func setUserDimension(userId: String, key: String, values: [String]) async throws
    func hiddenApps(_ userId: String) async throws -> [String]
    func setHiddenApps(_ userId: String, apps: [String]) async throws -> [String]
    func orgApps() async throws -> [String]
    func merge(placeholderId: String, targetId: String, dryRun: Bool) async throws -> MergeImportedUserData

    // roles
    func roles() async throws -> [ListRolesDataItem]
    func role(_ id: String) async throws -> GetRoleData
    func createRole(name: String, description: String, key: String) async throws -> String
    func deleteRole(_ id: String) async throws -> any RoleDeleteOutcome
    func setRoleScope(roleId: String, scope: String, on: Bool) async throws
    func setRoleDimension(roleId: String, key: String, values: [String]) async throws
    func scopeCatalog() async throws -> [GetScopeCatalogDataItem]
    func dimensionCatalog() async throws -> [GetDimensionCatalogDataItem]

    // organization
    func org() async throws -> GetOrgData
    func saveOrg(before: GetOrgData, draft: OrgDraft) async throws -> GetOrgData
    func setUpdateChecks(_ on: Bool) async throws -> GetOrgData
    func usage() async throws -> GetOrgUsageData
    func exports() async throws -> [ExportRow]
    func startExport(key: String) async throws
    /// A fresh link at each press, the archive saved in this server's file folder.
    func downloadExport(_ id: String) async throws -> URL
    func importRuns() async throws -> [ImportRunRow]
    func undoImport(_ id: String) async throws -> any UndoOutcome
    func transforms() async throws -> [ListImportTransformsDataItem]
    func upload(_ file: AdminPickedFile, key: String, resumeId: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String
    func previewImport(_ transform: ListImportTransformsDataItem, fileIds: [String], label: String, placeholders: Bool) async throws -> PreviewImportData
    func startImport(previewId: String, key: String) async throws -> String

    // usage and system
    func balance() async throws -> GetCreditBalanceData
    func activity(_ range: UsageRange, userId: String?) async throws -> GetCreditUsageData
    func nextTransactions(_ loaded: TransactionPages, filters: UsageFilters) async throws -> TransactionPages
    func versionCheck() async throws -> GetVersionCheckData
    func health() async throws -> GetSystemHealthResponse

    // calls (settings:kernel:calls)
    func callSettings() async throws -> GetCallSettingsData
    func updateCallSettings(enabled: Bool?, transcriptionDefault: Bool?) async throws -> GetCallSettingsData

    // documents
    func templates() async throws -> [ListDocumentTemplatesDataItem]
    func template(_ id: String) async throws -> GetDocumentTemplateData
    func rules(recordType: String?) async throws -> [ListDocumentTemplateRulesDataItem]
    /// The record types that print documents, with their labels.
    func recordTypes() async throws -> [ListDocumentRecordTypesDataItem]
    /// The template rendered with sample values, saved as a PDF in this server's file folder.
    func previewTemplate(_ id: String) async throws -> URL
    func archiveTemplate(_ id: String) async throws
    func createRule(templateId: String, recordType: String, draft: RuleDraft) async throws
    func updateRule(_ id: String, draft: RuleDraft) async throws
    func setRuleEnabled(_ id: String, on: Bool) async throws
    func deleteRule(_ id: String) async throws

    // offline copies
    func cachedPeople(_ view: UsersView) -> AdminCached<PeoplePage>?
    func storePeople(_ view: UsersView, _ v: PeoplePage)
    func cachedPerson(_ id: String) -> AdminCached<GetAdminUserData>?
    func storePerson(_ v: GetAdminUserData)
    func cachedRoles() -> AdminCached<[ListRolesDataItem]>?
    func storeRoles(_ v: [ListRolesDataItem])
    func cachedRole(_ id: String) -> AdminCached<GetRoleData>?
    func storeRole(_ v: GetRoleData)
    func cachedOrg() -> AdminCached<GetOrgData>?
    func storeOrg(_ v: GetOrgData)
    func cachedUsage() -> AdminCached<GetOrgUsageData>?
    func storeUsage(_ v: GetOrgUsageData)
    func cachedBalance() -> AdminCached<GetCreditBalanceData>?
    func storeBalance(_ v: GetCreditBalanceData)
    func cachedVersion() -> AdminCached<GetVersionCheckData>?
    func storeVersion(_ v: GetVersionCheckData)
    func cachedTemplates() -> AdminCached<[ListDocumentTemplatesDataItem]>?
    func storeTemplates(_ v: [ListDocumentTemplatesDataItem])
}

/// Milliseconds since 1970 now (the core's clock arguments).
func adminNowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

/// The admin screens on the server (the core's [AdminClient]).
@MainActor
final class LiveAdminService: AdminService {
    private let connection: ServerConnection
    private let client: AdminClient

    init(connection: ServerConnection) {
        self.connection = connection
        client = AdminClient(api: connection.api)
    }

    var selfId: String? { connection.sessionScope.value?.userId }

    func scopes() async -> [String] { (try? await connection.api.grantedScopes()) ?? [] }

    private var cache: AdminCache? {
        guard let store = connection.cache, let scope = connection.sessionScope.value else { return nil }
        return AdminCache(cache: store, scope: scope)
    }

    private var folder: URL { AttachmentFiles.folder(server: connection.origin.origin, userId: selfId ?? "user") }

    // ---- people ----------------------------------------------------------------------------

    func nextPeople(_ view: UsersView, after: PeoplePage) async throws -> PeoplePage { try await client.nextPeople(view: view, loaded: after) }
    func importedCount() async throws -> Int64 { try await client.importedCount().int64Value }
    func person(_ id: String) async throws -> GetAdminUserData { try await client.person(id: id) }
    func invite(_ draft: InviteDraft, key: String) async throws -> any LiaisonCore.InviteOutcome { try await client.invite(draft: draft, idempotencyKey: key) }
    func rename(_ id: String, name: String) async throws -> GetAdminUserData { try await client.rename(userId: id, name: name) }
    func deactivate(_ id: String, accountsTo: (any AccountsTo)?) async throws -> any DeactivateOutcome {
        // A Kotlin value handed once to the core's call (never touched again here).
        nonisolated(unsafe) let answer = accountsTo
        return try await client.deactivate(userId: id, accountsTo: answer)
    }
    func reactivate(_ id: String) async throws { try await client.reactivate(userId: id) }
    func setRole(userId: String, roleId: String, on: Bool) async throws { try await client.setRole(userId: userId, roleId: roleId, on: on) }
    func setUserScope(userId: String, scope: String, on: Bool) async throws { try await client.setUserScope(userId: userId, scope: scope, on: on) }
    func setUserDimension(userId: String, key: String, values: [String]) async throws {
        try await client.setUserDimension(userId: userId, dimension: key, values: values)
    }
    func hiddenApps(_ userId: String) async throws -> [String] { try await client.hiddenApps(userId: userId) }
    func setHiddenApps(_ userId: String, apps: [String]) async throws -> [String] { try await client.setHiddenApps(userId: userId, apps: apps) }
    func orgApps() async throws -> [String] { try await client.orgApps() }
    func callSettings() async throws -> GetCallSettingsData { try await connection.api.getCallSettings(traceId: TraceId.shared.next()) }
    func updateCallSettings(enabled: Bool?, transcriptionDefault: Bool?) async throws -> GetCallSettingsData {
        try await connection.api.updateCallSettings(
            body: UpdateCallSettingsRequest(
                enabled: enabled.map { KotlinBoolean(bool: $0) },
                transcriptionDefault: transcriptionDefault.map { KotlinBoolean(bool: $0) }),
            traceId: TraceId.shared.next())
    }
    func merge(placeholderId: String, targetId: String, dryRun: Bool) async throws -> MergeImportedUserData {
        try await client.merge(placeholderId: placeholderId, targetUserId: targetId, dryRun: dryRun)
    }

    // ---- roles -----------------------------------------------------------------------------

    func roles() async throws -> [ListRolesDataItem] { try await client.roles() }
    func role(_ id: String) async throws -> GetRoleData { try await client.role(id: id) }
    func createRole(name: String, description: String, key: String) async throws -> String {
        try await client.createRole(name: name, description: description, idempotencyKey: key)
    }
    func deleteRole(_ id: String) async throws -> any RoleDeleteOutcome { try await client.deleteRole(id: id) }
    func setRoleScope(roleId: String, scope: String, on: Bool) async throws { try await client.setRoleScope(roleId: roleId, scope: scope, on: on) }
    func setRoleDimension(roleId: String, key: String, values: [String]) async throws {
        try await client.setRoleDimension(roleId: roleId, dimension: key, values: values)
    }
    func scopeCatalog() async throws -> [GetScopeCatalogDataItem] { try await client.scopeCatalog() }
    func dimensionCatalog() async throws -> [GetDimensionCatalogDataItem] { try await client.dimensionCatalog() }

    // ---- organization ----------------------------------------------------------------------

    func org() async throws -> GetOrgData { try await client.org() }
    func saveOrg(before: GetOrgData, draft: OrgDraft) async throws -> GetOrgData { try await client.saveOrg(before: before, draft: draft) }
    func setUpdateChecks(_ on: Bool) async throws -> GetOrgData { try await client.setUpdateChecks(on: on) }
    func usage() async throws -> GetOrgUsageData { try await client.usage() }
    func exports() async throws -> [ExportRow] { try await client.exports(nowMs: adminNowMs()) }
    func startExport(key: String) async throws { _ = try await client.startExport(idempotencyKey: key) }

    func downloadExport(_ id: String) async throws -> URL {
        let link = try await client.exportDownload(id: id, nowMs: adminNowMs())
        let headers = try await client.headersFor(download: link)
        guard let url = URL(string: link.url) else { throw AdminUploadError.failed }
        var request = URLRequest(url: url)
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        // Streamed to a file (an archive may be large); a redirect off the origin drops the bearer.
        let (temp, response) = try await BearerGuard.session.download(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { throw AdminUploadError.failed }
        let local = AttachmentFiles.localURL(in: folder, fileId: "export-\(id)", thumbnail: false, filename: "export-\(id).zip")
        try? FileManager.default.removeItem(at: local)
        try FileManager.default.moveItem(at: temp, to: local)
        return local
    }

    func importRuns() async throws -> [ImportRunRow] { try await client.importRuns() }
    func undoImport(_ id: String) async throws -> any UndoOutcome { try await client.undoImport(id: id) }
    func transforms() async throws -> [ListImportTransformsDataItem] { try await client.transforms() }

    func upload(_ file: AdminPickedFile, key: String, resumeId: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String {
        let uploader = SwiftAdminCalls.shared.uploader(api: connection.api, transport: URLSessionFileTransport.make())
        let source = PathImportSource(path: file.path, name: file.name, size: file.size, mimeType: file.mimeType)
        do {
            // The core calls it from its own thread; `progress` is @Sendable.
            nonisolated(unsafe) let onProgress: (KotlinDouble) -> Void = { progress($0.doubleValue) }
            return try await uploader.upload(source: source, idempotencyKey: key, resumeId: resumeId, onProgress: onProgress)
        } catch {
            if let id = SwiftAdminCalls.shared.interruptedUploadId(e: adminError(error)) { throw AdminUploadError.interrupted(uploadId: id) }
            throw error
        }
    }

    func previewImport(_ transform: ListImportTransformsDataItem, fileIds: [String], label: String, placeholders: Bool) async throws -> PreviewImportData {
        try await client.previewImport(transform: transform, fileIds: fileIds, sourceLabel: label, placeholders: placeholders)
    }

    func startImport(previewId: String, key: String) async throws -> String { try await client.startImport(previewId: previewId, idempotencyKey: key) }

    // ---- usage and system ------------------------------------------------------------------

    func balance() async throws -> GetCreditBalanceData { try await client.balance() }
    func activity(_ range: UsageRange, userId: String?) async throws -> GetCreditUsageData {
        try await client.activity(range: range, nowMs: adminNowMs(), userId: userId)
    }
    func nextTransactions(_ loaded: TransactionPages, filters: UsageFilters) async throws -> TransactionPages {
        try await client.nextTransactions(loaded: loaded, filters: filters)
    }
    func versionCheck() async throws -> GetVersionCheckData { try await client.versionCheck() }
    func health() async throws -> GetSystemHealthResponse { try await client.health() }

    // ---- documents -------------------------------------------------------------------------

    func templates() async throws -> [ListDocumentTemplatesDataItem] { try await client.templates() }
    func template(_ id: String) async throws -> GetDocumentTemplateData { try await client.template(id: id) }
    func rules(recordType: String?) async throws -> [ListDocumentTemplateRulesDataItem] { try await client.rules(recordType: recordType) }
    func recordTypes() async throws -> [ListDocumentRecordTypesDataItem] { try await client.recordTypes() }

    func previewTemplate(_ id: String) async throws -> URL {
        // The PDF comes in the answer (never a storage URL): written to this server's file folder.
        let p = try await client.preview(templateId: id, recordId: nil)
        guard let data = Data(base64Encoded: p.pdfBase64) else { throw AdminUploadError.failed }
        let local = AttachmentFiles.localURL(in: folder, fileId: "preview-\(id)", thumbnail: false, filename: p.filename)
        try data.write(to: local, options: .atomic)
        return local
    }

    func archiveTemplate(_ id: String) async throws { try await client.archiveTemplate(id: id) }
    func createRule(templateId: String, recordType: String, draft: RuleDraft) async throws {
        _ = try await client.createRule(templateId: templateId, recordType: recordType, draft: draft)
    }
    func updateRule(_ id: String, draft: RuleDraft) async throws { _ = try await client.updateRule(id: id, draft: draft) }
    func setRuleEnabled(_ id: String, on: Bool) async throws { _ = try await client.setRuleEnabled(id: id, on: on) }
    func deleteRule(_ id: String) async throws { try await client.deleteRule(id: id) }

    // ---- offline copies --------------------------------------------------------------------

    private func copy<T, U: AnyObject>(_ c: CachedAdmin<U>?) -> AdminCached<T>? {
        guard let c, let v = c.value as? T else { return nil }
        return AdminCached(value: v, stale: c.stale)
    }

    func cachedPeople(_ view: UsersView) -> AdminCached<PeoplePage>? { copy(cache?.people(view: view)) }
    func storePeople(_ view: UsersView, _ v: PeoplePage) { cache?.putPeople(view: view, v: v) }
    func cachedPerson(_ id: String) -> AdminCached<GetAdminUserData>? { copy(cache?.person(id: id)) }
    func storePerson(_ v: GetAdminUserData) { cache?.putPerson(v: v) }
    func cachedRoles() -> AdminCached<[ListRolesDataItem]>? { copy(cache?.roles()) }
    func storeRoles(_ v: [ListRolesDataItem]) { cache?.putRoles(v: v) }
    func cachedRole(_ id: String) -> AdminCached<GetRoleData>? { copy(cache?.role(id: id)) }
    func storeRole(_ v: GetRoleData) { cache?.putRole(v: v) }
    func cachedOrg() -> AdminCached<GetOrgData>? { copy(cache?.org()) }
    func storeOrg(_ v: GetOrgData) { cache?.putOrg(v: v) }
    func cachedUsage() -> AdminCached<GetOrgUsageData>? { copy(cache?.usage()) }
    func storeUsage(_ v: GetOrgUsageData) { cache?.putUsage(v: v) }
    func cachedBalance() -> AdminCached<GetCreditBalanceData>? { copy(cache?.balance()) }
    func storeBalance(_ v: GetCreditBalanceData) { cache?.putBalance(v: v) }
    func cachedVersion() -> AdminCached<GetVersionCheckData>? { copy(cache?.version()) }
    func storeVersion(_ v: GetVersionCheckData) { cache?.putVersion(v: v) }
    func cachedTemplates() -> AdminCached<[ListDocumentTemplatesDataItem]>? { copy(cache?.templates()) }
    func storeTemplates(_ v: [ListDocumentTemplatesDataItem]) { cache?.putTemplates(v: v) }
}
