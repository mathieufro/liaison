// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

// ---- organization ---------------------------------------------------------------------------

/// Settings > Organization: name, zone and locale; storage use; the org export (start keyed,
/// statuses re-read while one is built, a fresh link at each Download, the archive to the
/// share sheet); imports with Undo. Each section loads and fails on its own.
@MainActor
@Observable
final class OrgModel {
    let session: AdminSession
    private(set) var org = AdminLoad<GetOrgData>()
    var name = ""
    var timezone = ""
    var locale = ""
    private(set) var usage = AdminLoad<GetOrgUsageData>()
    private(set) var exports = AdminLoad<[ExportRow]>()
    private(set) var imports = AdminLoad<[ImportRunRow]>()
    private(set) var rights = SwiftAdmin.shared.rights(scopes: [])
    private(set) var saving = false
    private(set) var starting = false
    private(set) var downloading: String?
    private(set) var undoing: String?
    private let keys = RequestKeys()
    private var poll: Task<Void, Never>?
    /// The poll's pause while an archive is built (tests shorten it).
    var pollDelay: Duration = .seconds(5)

    init(session: AdminSession) { self.session = session }

    private var service: AdminService { session.service }

    func start() async {
        rights = SwiftAdmin.shared.rights(scopes: await service.scopes())
        if org.value == nil, let c = service.cachedOrg() {
            org = AdminLoad(value: c.value, loading: true, stale: c.stale)
            fill(c.value)
        }
        if usage.value == nil, let c = service.cachedUsage() { usage = AdminLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let v = try await service.org()
            org = .loaded(v)
            fill(v)
            service.storeOrg(v)
        } catch {
            org = org.failed(error)
        }
        do {
            let u = try await service.usage()
            usage = .loaded(u)
            service.storeUsage(u)
        } catch {
            usage = usage.failed(error)
        }
        await loadExports()
        await loadImports()
    }

    func stop() { poll?.cancel() }

    private func fill(_ v: GetOrgData) {
        name = v.name
        timezone = v.timezone
        locale = v.defaultLocale
    }

    func loadExports() async {
        do {
            exports = .loaded(try await service.exports())
        } catch {
            exports = exports.failed(error)
        }
        // While an archive is being built, its row follows (the web polls the same way).
        poll?.cancel()
        if let rows = exports.value, ExportRow.companion.anyRunning(rows: rows), !session.isOffline {
            poll = Task { [weak self, pollDelay] in
                try? await Task.sleep(for: pollDelay)
                guard !Task.isCancelled else { return }
                await self?.loadExports()
            }
        }
    }

    func loadImports() async {
        do { imports = .loaded(try await service.importRuns()) } catch { imports = imports.failed(error) }
    }

    func save() async {
        guard let before = org.value, !saving else { return }
        let draft = OrgDraft(name: name, timezone: timezone, defaultLocale: locale)
        if let key = SwiftAdminCalls.shared.orgProblem(draft: draft, validZone: { KotlinBoolean(bool: TimeZone(identifier: $0) != nil) }) {
            return session.notify(ADT.text(key == "kernel.settingsUi.invalidTimezone" ? key : "native.admin.nameRequired"))
        }
        saving = true
        defer { saving = false }
        await session.write {
            let v = try await service.saveOrg(before: before, draft: draft)
            org = .loaded(v)
            fill(v)
            service.storeOrg(v)
            session.notify(ADT.text("kernel.settingsUi.organizationUpdated"))
        }
    }

    func startExport() async {
        guard !starting else { return }
        starting = true
        defer { starting = false }
        await session.write {
            let key = keys.key(action: "export", payload: "")
            do {
                try await service.startExport(key: key)
            } catch {
                keys.failed(action: "export", error: adminError(error))
                // One already running: it is the export the person asked for.
                if (adminError(error) as? ApiError.Http)?.code != "ORG_EXPORT_RUNNING" { throw error }
            }
            keys.answered(action: "export")
            await loadExports()
        }
    }

    /// A fresh link for [row], the archive saved; its file URL for the share sheet, or nil.
    func download(_ row: ExportRow) async -> URL? {
        guard row.canDownload, downloading == nil else { return nil }
        downloading = row.id
        defer { downloading = nil }
        var url: URL?
        await session.write {
            do {
                url = try await service.downloadExport(row.id)
            } catch is AdminUploadError {
                session.notify(ADT.text("kernel.orgExport.downloadFailed"))
            }
        }
        return url
    }

    func undo(_ row: ImportRunRow) async {
        guard undoing == nil else { return }
        undoing = row.id
        defer { undoing = nil }
        await session.write {
            let r = try await service.undoImport(row.id)
            switch onEnum(of: r) {
            case .done(let d): session.notify(ADT.format("kernel.imports.card.undone", String(d.deleted), String(d.kept)))
            case .refused(let refusal): session.notify(ADT.text(refusal.key))
            }
            await loadImports()
        }
    }
}

// ---- new import -----------------------------------------------------------------------------

/// New import (web NewImport): a file from the document picker uploaded in presigned parts
/// (picking the same file again continues a stopped upload), a transform, a source label, a
/// preview with counts, then a keyed start.
@MainActor
@Observable
final class NewImportModel {
    let session: AdminSession
    private(set) var transforms = AdminLoad<[ListImportTransformsDataItem]>()
    var transformId: String? { didSet { preview = nil; problem = nil } }
    private(set) var fileName: String?
    private(set) var fileId: String?
    /// Upload progress 0...1 while sending; nil when idle.
    private(set) var progress: Double?
    var label = "" { didSet { if label != oldValue { preview = nil } } }
    var placeholders = false { didSet { if placeholders != oldValue { preview = nil } } }
    private(set) var preview: PreviewImportData?
    private(set) var busy = false
    private(set) var problem: String?
    private let keys = RequestKeys()
    /// A stopped upload per file (name and size): the same file picked again continues it.
    private var interrupted: [String: String] = [:]

    init(session: AdminSession) { self.session = session }

    private var service: AdminService { session.service }

    var transform: ListImportTransformsDataItem? { transforms.value?.first { $0.id == transformId } }
    var needsFile: Bool { transform?.sourceType == "upload" }
    var canPreview: Bool { transform != nil && (!needsFile || fileId != nil) && !busy && progress == nil }
    /// More than 5% refused: the import cannot start (web NewImport).
    var tooManyRefused: Bool { (preview?.errorRate ?? 0) > 0.05 }

    func start() async {
        do { transforms = .loaded(try await service.transforms()) } catch { transforms = transforms.failed(error) }
    }

    func upload(_ file: AdminPickedFile) async {
        guard progress == nil else { return }
        let fileKey = "\(file.name)|\(file.size)"
        fileName = file.name
        fileId = nil
        preview = nil
        problem = nil
        if session.isOffline { return session.notify(ADT.text("native.admin.offlineWrite")) }
        progress = 0
        defer { progress = nil }
        do {
            let id = try await service.upload(file, key: keys.key(action: "upload", payload: fileKey), resumeId: interrupted[fileKey]) { [weak self] p in
                Task { @MainActor in if self?.progress != nil { self?.progress = p } }
            }
            keys.answered(action: "upload")
            interrupted[fileKey] = nil
            fileId = id
        } catch AdminUploadError.interrupted(let uploadId) {
            interrupted[fileKey] = uploadId
            problem = ADT.text("kernel.imports.errors.upload_interrupted")
        } catch {
            problem = ADT.text("native.admin.uploadFailed")
        }
    }

    func makePreview() async {
        guard let t = transform, canPreview else { return }
        busy = true
        problem = nil
        defer { busy = false }
        await session.write {
            do {
                preview = try await service.previewImport(t, fileIds: fileId.map { [$0] } ?? [], label: label, placeholders: placeholders)
            } catch {
                guard adminError(error) is ApiError.Http else { throw error }
                problem = ADT.text("kernel.imports.new.failed")
            }
        }
    }

    /// Starts the previewed import; true when it started (the screen closes).
    func startImport() async -> Bool {
        guard let p = preview, !busy, !tooManyRefused else { return false }
        busy = true
        defer { busy = false }
        var started = false
        await session.write {
            let key = keys.key(action: "start", payload: p.previewId)
            do {
                _ = try await service.startImport(previewId: p.previewId, key: key)
            } catch {
                keys.failed(action: "start", error: adminError(error))
                guard adminError(error) is ApiError.Http else { throw error }
                problem = ADT.text("kernel.imports.new.failed")
                return
            }
            keys.answered(action: "start")
            AdminPickedFile.wipe()
            started = true
        }
        return started
    }
}

// ---- usage ----------------------------------------------------------------------------------

/// Settings > Usage: read only (S14: no plan, upgrade, top-up or billing control anywhere).
@MainActor
@Observable
final class UsageModel {
    let session: AdminSession
    private(set) var balance = AdminLoad<GetCreditBalanceData>()
    private(set) var range: UsageRange = .month
    private(set) var activity = AdminLoad<GetCreditUsageData>()
    private(set) var filters = SwiftAdmin.shared.filters(userId: nil, model: nil, type: nil)
    private(set) var transactions = AdminLoad<TransactionPages>()
    private(set) var loadingMore = false
    private var seq = 0

    init(session: AdminSession) { self.session = session }

    private var service: AdminService { session.service }

    func start() async {
        if balance.value == nil, let c = service.cachedBalance() { balance = AdminLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let b = try await service.balance()
            balance = .loaded(b)
            service.storeBalance(b)
        } catch {
            balance = balance.failed(error)
        }
        await loadActivity()
        await loadTransactions()
    }

    func setRange(_ r: UsageRange) async {
        range = r
        await loadActivity()
    }

    func setType(_ type: String?) async {
        filters = SwiftAdmin.shared.filters(userId: filters.userId, model: filters.model, type: type)
        await loadTransactions()
    }

    private func loadActivity() async {
        do { activity = .loaded(try await service.activity(range, userId: filters.userId)) } catch { activity = activity.failed(error) }
    }

    private func loadTransactions() async {
        seq += 1
        let mine = seq
        transactions = AdminLoad()
        do {
            let first = try await service.nextTransactions(SwiftAdmin.shared.emptyTransactions(), filters: filters)
            if mine == seq { transactions = .loaded(first) }
        } catch {
            if mine == seq { transactions = transactions.failed(error) }
        }
    }

    func loadMore() async {
        guard let current = transactions.value, current.hasMore, !loadingMore, !session.isOffline else { return }
        loadingMore = true
        defer { loadingMore = false }
        let mine = seq
        do {
            let next = try await service.nextTransactions(current, filters: filters)
            if mine == seq { transactions = .loaded(next) }
        } catch {
            transactions.problem = AdminProblem.of(error)
        }
    }
}

// ---- system ---------------------------------------------------------------------------------

@MainActor
@Observable
final class SystemModel {
    let session: AdminSession
    private(set) var version = AdminLoad<GetVersionCheckData>()
    private(set) var health = AdminLoad<GetSystemHealthResponse>()
    private(set) var updateChecks: Bool?
    private(set) var saving = false

    init(session: AdminSession) { self.session = session }

    private var service: AdminService { session.service }

    func start() async {
        if version.value == nil, let c = service.cachedVersion() { version = AdminLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let v = try await service.versionCheck()
            version = .loaded(v)
            updateChecks = v.enabled
            service.storeVersion(v)
        } catch {
            version = version.failed(error)
            if updateChecks == nil { updateChecks = version.value?.enabled }
        }
        do { health = .loaded(try await service.health()) } catch { health = health.failed(error) }
    }

    func setUpdateChecks(_ on: Bool) async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        await session.write {
            let org = try await service.setUpdateChecks(on)
            updateChecks = org.updateChecksEnabled
            session.notify(ADT.text(org.updateChecksEnabled ? "kernel.settingsUi.updateChecksEnabled" : "kernel.settingsUi.updateChecksDisabled"))
        }
        await start()
    }
}

// ---- documents ------------------------------------------------------------------------------

@MainActor
@Observable
final class TemplatesModel {
    let session: AdminSession
    private(set) var templates = AdminLoad<[ListDocumentTemplatesDataItem]>()
    /// The labelled record types; empty until read (a row then shows the key).
    private(set) var recordTypes: [ListDocumentRecordTypesDataItem] = []

    init(session: AdminSession) { self.session = session }

    func recordTypeText(_ key: String?) -> String? { TemplateList.shared.recordTypeLabel(recordType: key, types: recordTypes) }

    func start() async {
        if recordTypes.isEmpty { recordTypes = (try? await session.service.recordTypes()) ?? [] }
        if templates.value == nil, let c = session.service.cachedTemplates() { templates = AdminLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let v = try await session.service.templates()
            templates = .loaded(v)
            session.service.storeTemplates(v)
        } catch {
            templates = templates.failed(error)
        }
    }
}

/// A template: what it is, Preview (sample values, Quick Look), Archive, Edit on desktop or
/// web (D22), and its rules (create one at a time: the server does not key it; after a lost
/// answer the rules are re-read before Create is offered again).
@MainActor
@Observable
final class TemplateModel {
    struct Editing: Equatable {
        /// The rule being edited; "" a new one.
        let id: String
        var name: String
        var sku: String
        var countries: String
        var carriers: String
        var note: String

        var draft: RuleDraft { SwiftAdmin.shared.ruleDraft(name: name, sku: sku, countryIso2: countries, carrier: carriers, note: note) }

        init(id: String, draft: RuleDraft) {
            self.id = id
            name = draft.name
            sku = draft.sku
            countries = draft.countryIso2
            carriers = draft.carrier
            note = draft.note
        }
    }

    let session: AdminSession
    let templateId: String
    private(set) var template = AdminLoad<GetDocumentTemplateData>()
    private(set) var rules = AdminLoad<[ListDocumentTemplateRulesDataItem]>()
    /// The labelled record types; empty until read (the key shows then).
    private(set) var recordTypes: [ListDocumentRecordTypesDataItem] = []
    var editing: Editing?
    private(set) var previewing = false
    private(set) var saving = false
    private(set) var rereading = false

    init(session: AdminSession, templateId: String) {
        self.session = session
        self.templateId = templateId
    }

    private var service: AdminService { session.service }

    func recordTypeText(_ key: String?) -> String? { TemplateList.shared.recordTypeLabel(recordType: key, types: recordTypes) }

    func start() async {
        do { template = .loaded(try await service.template(templateId)) } catch { template = template.failed(error) }
        if recordTypes.isEmpty { recordTypes = (try? await service.recordTypes()) ?? [] }
        await loadRules()
    }

    private func loadRules() async {
        guard let t = template.value, let recordType = t.recordType else { return }
        do {
            let all = try await service.rules(recordType: recordType)
            rules = .loaded(all.filter { $0.recordType == recordType && $0.templateIds.contains(templateId) })
        } catch {
            rules = rules.failed(error)
        }
        rereading = false
    }

    func edit(_ rule: ListDocumentTemplateRulesDataItem?) {
        editing = Editing(id: rule?.id ?? "", draft: SwiftAdmin.shared.ruleDraft(rule: rule))
    }

    func saveRule() async {
        guard let e = editing, let recordType = template.value?.recordType, !saving else { return }
        if e.draft.problem() != nil { return session.notify(ADT.text("native.admin.nameRequired")) }
        saving = true
        defer { saving = false }
        await session.write {
            if e.id.isEmpty {
                do {
                    try await service.createRule(templateId: templateId, recordType: recordType, draft: e.draft)
                } catch {
                    // Not keyed on the server: after a lost answer, read the rules before offering Create again.
                    let k = adminError(error)
                    if !(k is ApiError.Http) || ((k as? ApiError.Http)?.status ?? 0) >= 500 {
                        rereading = true
                        editing = nil
                        await loadRules()
                    }
                    throw error
                }
            } else {
                try await service.updateRule(e.id, draft: e.draft)
            }
            editing = nil
            await loadRules()
        }
    }

    func setRuleEnabled(_ rule: ListDocumentTemplateRulesDataItem, _ on: Bool) async {
        await session.write {
            try await service.setRuleEnabled(rule.id, on: on)
            await loadRules()
        }
    }

    func deleteRule(_ rule: ListDocumentTemplateRulesDataItem) async {
        await session.write {
            try await service.deleteRule(rule.id)
            await loadRules()
        }
    }

    /// Archives; true when done (the screen closes).
    func archive() async -> Bool {
        await session.write { try await service.archiveTemplate(templateId) }
    }

    /// The PDF rendered with sample values, for Quick Look; nil when it failed (told).
    func preview() async -> URL? {
        guard !previewing else { return nil }
        previewing = true
        defer { previewing = false }
        var url: URL?
        await session.write {
            do {
                url = try await service.previewTemplate(templateId)
            } catch is AdminUploadError {
                session.notify(ADT.text("kernel.documentsUi.previewFailed"))
            }
        }
        return url
    }
}
