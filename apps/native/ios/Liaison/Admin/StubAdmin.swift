// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
@preconcurrency import LiaisonCore

/// Admin answers in the server's shapes (decoded by the contract, never hand-built), for the
/// stand-in server of the debug builds and the tests. Sample data only: not catalog copy.
enum AdminFixtures {
    static let me = "11111111-1111-4111-8111-111111111111"
    static let ada = "u0000000-0000-4000-8000-000000000002"
    static let bob = "u0000000-0000-4000-8000-000000000003"
    static let imported = "u0000000-0000-4000-8000-000000000004"
    static let adminRole = "ro000000-0000-4000-8000-000000000001"
    static let memberRole = "ro000000-0000-4000-8000-000000000002"
    static let salesRole = "ro000000-0000-4000-8000-000000000003"
    static let template = "dt000000-0000-4000-8000-000000000001"
    static let rule = "dr000000-0000-4000-8000-000000000001"
    static let export = "ex000000-0000-4000-8000-000000000001"
    static let run = "im000000-0000-4000-8000-000000000001"
    static let transform = "tf000000-0000-4000-8000-000000000001"

    static func json(_ s: String) -> String { String(data: try! JSONEncoder().encode(s), encoding: .utf8)! }
    static func json(_ a: [String]) -> String { String(data: try! JSONEncoder().encode(a), encoding: .utf8)! }

    static let scopesJSON = #"[{"app":"kernel","scope":"kernel:users:admin","description":"Manage people and roles"},{"app":"kernel","scope":"kernel:org:admin","description":"Manage the organization"},{"app":"tickets","scope":"tickets","description":"Everything in Tickets"},{"app":"tickets","scope":"tickets:read","description":"Read tickets"},{"app":"tickets","scope":"tickets:reply","description":"Reply to tickets"},{"app":"mail","scope":"mail:read","description":"Read mail"}]"#
    static let dimensionsJSON = #"[{"app":"tickets","key":"team","label":"Team","description":"Which teams' tickets","type":"enum","values":["Support","Sales","Ops"]}]"#
    static let orgJSON = #"{"id":"o1","name":"Resonant Audio Labs","slug":"resonant","timezone":"Europe/Paris","defaultLocale":"en","demo":false,"settings":{},"updateChecksEnabled":true,"createdAt":"2026-01-01T09:00:00Z","updatedAt":"2026-11-01T09:00:00Z"}"#
    static let usageJSON = #"{"appBridgeCallsToday":{"used":12},"appCpuMsToday":{"used":40},"appRunsToday":{"used":3},"jobsThisHour":{"used":1},"mailboxes":{"used":2},"seats":{"used":4,"limit":10},"storageGb":{"used":1.2,"limit":50},"storageEstimate":{"usedGb":1.24,"limitGb":50,"overCap":false,"partial":false,"measuredAt":"2026-12-01T09:00:00Z"}}"#
    static let transformsJSON = #"[{"id":"\#(transform)","name":"contacts-csv","sourceType":"upload","kinds":["contact"],"version":1,"createdAt":"2026-11-01T09:00:00Z"}]"#
    static let previewJSON = #"{"previewId":"pv1","transform":"contacts-csv","counts":{"contact":{"created":42,"skipped":3,"failed":0}},"errorRate":0,"errors":[],"next":"start","report":{}}"#
    static let balanceJSON = #"{"tier":"team","mode":"managed","credits":{"total":"8,400","included":"8,000","purchased":"400"},"period":{"usedPercent":42,"usedThisPeriod":"3,360","availableThisPeriod":"8,000","start":"2026-12-01T00:00:00Z","end":"2026-12-31T00:00:00Z"}}"#
    static let creditUsageJSON = #"{"buckets":[{"date":"2026-11-28","total":"120","models":{}},{"date":"2026-11-29","total":"80","models":{}},{"date":"2026-11-30","total":"200","models":{}},{"date":"2026-12-01","total":"150","models":{}}]}"#
    static let versionJSON = #"{"running":"0.42.0","latest":"0.43.0","latestUrl":"https://example.com/releases/0.43.0","channel":"release","enabled":true,"securityUpdate":false,"updateAvailable":true}"#
    static let healthJSON = #"{"status":"ok","version":"0.42.0","migrationHead":"0371","schemaBaseline":"0000","dependencies":{"db":"ok","redis":"ok","meilisearch":"ok","objectStorage":"ok"}}"#
    static let templatesJSON = #"[{"id":"\#(template)","name":"Invoice","kind":"rich_text","recordType":"invoice","enabled":true,"fields":[],"mapping":{},"createdAt":"2026-11-01T09:00:00Z","updatedAt":"2026-11-01T09:00:00Z"}]"#
    static let templateJSON = #"{"id":"\#(template)","name":"Invoice","kind":"rich_text","recordType":"invoice","enabled":true,"fields":[],"mapping":{},"createdAt":"2026-11-01T09:00:00Z","updatedAt":"2026-11-01T09:00:00Z"}"#
    static let mergeJSON = #"{"alreadyMerged":false,"dryRun":true,"placeholder":{"id":"\#(imported)","name":"Old Author","email":"old@import.invalid"},"target":{"id":"\#(ada)","name":"Ada Lovelace","email":"ada@example.com"},"counts":{"attentionActorMoved":0,"attentionDropped":0,"contactsMerged":0,"filesMoved":2,"followsDropped":0,"followsMoved":1,"messagesAuthored":12,"messagesMentioning":3,"participationsDropped":0,"participationsMoved":4,"reactionsDropped":0,"reactionsMoved":5,"references":{},"threadStatesDropped":0,"threadStatesMoved":4,"threadsCreated":4}}"#

    static func transactionsJSON(page: Int) -> String {
        let rows = (0..<3).map { i -> String in
            let n = page * 3 + i
            return #"{"id":"tx\#(n)","type":"\#(n % 3 == 2 ? "top_up" : "usage")","amount":"-\#(10 + n)","model":"auto","userName":"Ada Lovelace","createdAt":"2026-12-01T09:\#(String(format: "%02d", n)):00Z"}"#
        }
        return "[" + rows.joined(separator: ",") + "]"
    }
}

/// The stand-in admin server: a small workspace whose writes stick for the session.
/// `-LiaisonStubAdminMember`: a member without admin scopes (the You row is hidden).
@MainActor
final class StubAdminService: AdminService {
    struct Person {
        var id: String
        var name: String
        var email: String
        var status: String
        var roles: [String]
        var scopes: [String]
        var dims: [String: [String]] = [:]
    }

    struct Role {
        var id: String
        var name: String
        var description: String
        var scopes: [String]
        var dims: [String: [String]] = [:]
    }

    var member = ProcessInfo.processInfo.arguments.contains("-LiaisonStubAdminMember")
    /// Extra active people (paging past the first 100).
    var extraPeople = 0
    var offlineReads = false
    var failNext: AdminCallError?
    /// Role and capability writes take a moment (tests of taps landing while one is sent).
    var slowWrites = false
    private(set) var calls: [String] = []
    private(set) var invites: [String: String] = [:]
    var people: [Person] = [
        Person(id: AdminFixtures.me, name: "Mathilde Admin", email: "mathilde@example.com", status: "active", roles: [AdminFixtures.adminRole], scopes: []),
        Person(id: AdminFixtures.ada, name: "Ada Lovelace", email: "ada@example.com", status: "active", roles: [AdminFixtures.memberRole], scopes: ["mail:read"]),
        Person(id: AdminFixtures.bob, name: "Bob Martin", email: "bob@example.com", status: "deactivated", roles: [AdminFixtures.memberRole], scopes: []),
        Person(id: AdminFixtures.imported, name: "Old Author", email: "old@import.invalid", status: "active", roles: [], scopes: []),
    ]
    var roleList: [Role] = [
        Role(id: AdminFixtures.adminRole, name: "Admin", description: "Everything", scopes: ["kernel:users:admin", "kernel:org:admin"]),
        Role(id: AdminFixtures.memberRole, name: "Member", description: "Day-to-day work", scopes: ["tickets:read"], dims: ["team": ["Support"]]),
        Role(id: AdminFixtures.salesRole, name: "Sales", description: "Deals and contacts", scopes: []),
    ]
    var hidden: [String: [String]] = [:]
    var exportRows: [String] = [
        #"{"id":"\#(AdminFixtures.export)","status":"completed","requestedVia":"settings","requestedByName":"Mathilde Admin","bytes":52428800,"createdAt":"2026-11-30T09:00:00Z","expiresAt":"2099-12-31T09:00:00Z"}"#,
    ]
    var runs: [String] = [
        #"{"id":"\#(AdminFixtures.run)","orgId":"o1","sourceLabel":"contacts.csv","status":"done","counts":{"contact":{"created":42,"skipped":3,"failed":0}},"cancelRequested":false,"dryRun":false,"errors":[],"kindSet":["contact"],"mode":"api","placeholders":false,"report":{},"source":{},"createdAt":"2026-11-30T09:00:00Z"}"#,
    ]
    var rules: [(id: String, name: String, enabled: Bool, sku: [String], countries: [String])] = [
        (AdminFixtures.rule, "EU orders", true, [], ["FR", "DE"]),
    ]
    var templateArchived = false
    var updateChecks = true
    /// Workspace > Calls as the stand-in server answers it.
    var callsEnabled = true
    var callsTranscriptionDefault = true
    var callsAvailable = true
    var callsRinging = (apns: true, fcm: true)

    var selfId: String? { AdminFixtures.me }

    func scopes() async -> [String] {
        let base = ["tickets:read", "mail:read"]
        return member ? base : base + ["kernel:users:admin", "kernel:org:admin", "kernel:billing:read", "kernel:imports:undo", "kernel:imports:run"]
    }

    private func call(_ name: String) throws {
        calls.append(name)
        if let f = failNext {
            failNext = nil
            throw f
        }
    }

    private func read(_ name: String) throws {
        if offlineReads { throw AdminCallError.offline }
        try call(name)
    }

    // ---- shapes ----------------------------------------------------------------------------

    private var allPeople: [Person] {
        people + (0..<extraPeople).map { i in
            Person(id: String(format: "p0000000-0000-4000-8000-%012d", i), name: String(format: "Person %04d", i), email: "p\(i)@example.com",
                   status: "active", roles: [AdminFixtures.memberRole], scopes: [])
        }
    }

    private func roleName(_ id: String) -> String { roleList.first { $0.id == id }?.name ?? "" }

    private func rowJSON(_ p: Person) -> String {
        let roles = p.roles.map { #"{"id":"\#($0)","name":\#(AdminFixtures.json(roleName($0)))}"# }.joined(separator: ",")
        return #"{"id":"\#(p.id)","name":\#(AdminFixtures.json(p.name)),"email":"\#(p.email)","status":"\#(p.status)","createdAt":"2026-01-01T09:00:00Z","roles":[\#(roles)]}"#
    }

    private func userJSON(_ p: Person) -> String {
        let roles = p.roles.map { id in #"{"id":"\#(id)","name":\#(AdminFixtures.json(roleName(id)))}"# }.joined(separator: ",")
        var scopes: [String: (direct: Bool, from: [String])] = [:]
        for s in p.scopes { scopes[s, default: (false, [])].direct = true }
        for rid in p.roles { for s in roleList.first(where: { $0.id == rid })?.scopes ?? [] { scopes[s, default: (false, [])].from.append(roleName(rid)) } }
        let eff = scopes.keys.sorted().map { s in
            #"{"scope":"\#(s)","direct":\#(scopes[s]!.direct),"fromRoles":\#(AdminFixtures.json(scopes[s]!.from)),"everyMember":false,"mcpAccess":false}"#
        }.joined(separator: ",")
        var dims: [String] = []
        let inherited = p.roles.compactMap { rid -> String? in
            guard let r = roleList.first(where: { $0.id == rid }), let v = r.dims["team"] else { return nil }
            return #"{"roleId":"\#(rid)","roleName":\#(AdminFixtures.json(r.name)),"values":\#(AdminFixtures.json(v))}"#
        }
        if !(p.dims["team"] ?? []).isEmpty || !inherited.isEmpty {
            dims.append(#""team":{"direct":\#(AdminFixtures.json(p.dims["team"] ?? [])),"inherited":[\#(inherited.joined(separator: ","))]}"#)
        }
        return #"{"id":"\#(p.id)","name":\#(AdminFixtures.json(p.name)),"email":"\#(p.email)","status":"\#(p.status)","createdAt":"2026-01-01T09:00:00Z","updatedAt":"2026-11-01T09:00:00Z","deniedApps":[],"roles":[\#(roles)],"effectiveScopes":[\#(eff)],"dimensions":{\#(dims.joined(separator: ","))}}"#
    }

    private func members(_ roleId: String) -> [Person] { people.filter { $0.roles.contains(roleId) } }

    private func roleRowJSON(_ r: Role) -> String {
        #"{"id":"\#(r.id)","name":\#(AdminFixtures.json(r.name)),"description":\#(AdminFixtures.json(r.description)),"memberCount":\#(members(r.id).count),"scopeCount":\#(r.scopes.count)}"#
    }

    private func roleJSON(_ r: Role) -> String {
        let scopes = r.scopes.map { #"{"scope":"\#($0)","grantedAt":"2026-11-01T09:00:00Z"}"# }.joined(separator: ",")
        let grants = r.dims.map { #"{"dimensionKey":"\#($0.key)","values":\#(AdminFixtures.json($0.value))}"# }.joined(separator: ",")
        let ms = members(r.id).map { #"{"id":"\#($0.id)","name":\#(AdminFixtures.json($0.name)),"email":"\#($0.email)","status":"\#($0.status)"}"# }.joined(separator: ",")
        return #"{"id":"\#(r.id)","name":\#(AdminFixtures.json(r.name)),"description":\#(AdminFixtures.json(r.description)),"createdAt":"2026-11-01T09:00:00Z","updatedAt":"2026-11-01T09:00:00Z","scopes":[\#(scopes)],"dimensionGrants":[\#(grants)],"members":[\#(ms)]}"#
    }

    private func ruleJSON(_ r: (id: String, name: String, enabled: Bool, sku: [String], countries: [String])) -> String {
        var when: [String] = []
        if !r.sku.isEmpty { when.append(#""sku":\#(AdminFixtures.json(r.sku))"#) }
        if !r.countries.isEmpty { when.append(#""countryIso2":\#(AdminFixtures.json(r.countries))"#) }
        return #"{"id":"\#(r.id)","name":\#(AdminFixtures.json(r.name)),"enabled":\#(r.enabled),"recordType":"invoice","templateIds":["\#(AdminFixtures.template)"],"when":{\#(when.joined(separator: ","))},"createdAt":"2026-11-01T09:00:00Z","updatedAt":"2026-11-01T09:00:00Z"}"#
    }

    private func person(at id: String) throws -> Int {
        guard let i = people.firstIndex(where: { $0.id == id }) else { throw AdminCallError.http(404, message: "User not found") }
        return i
    }

    // ---- people ----------------------------------------------------------------------------

    func nextPeople(_ view: UsersView, after: PeoplePage) async throws -> PeoplePage {
        try read("people")
        let all = allPeople.filter { view == .imported ? $0.email.hasSuffix("@import.invalid") : !$0.email.hasSuffix("@import.invalid") }
        let page = Int(after.page) + 1
        let slice = Array(all.dropFirst((page - 1) * 100).prefix(100))
        let rows = SwiftAdminJson.shared.users(json: "[" + slice.map(rowJSON).joined(separator: ",") + "]")
        return after.plus(next: rows, total: Int64(all.count), page: Int32(page))
    }

    func importedCount() async throws -> Int64 {
        try read("importedCount")
        return Int64(people.filter { $0.email.hasSuffix("@import.invalid") }.count)
    }

    func person(_ id: String) async throws -> GetAdminUserData {
        try read("person")
        return SwiftAdminJson.shared.user(json: userJSON(people[try person(at: id)]))
    }

    func invite(_ draft: InviteDraft, key: String) async throws -> any LiaisonCore.InviteOutcome {
        try call("invite:\(key)")
        let email = draft.email.trimmingCharacters(in: .whitespaces)
        if let existing = people.first(where: { $0.email == email }) {
            return InviteOutcomeExists(message: "A user with this email already exists", existingUserId: existing.id)
        }
        if draft.roleId == AdminFixtures.adminRole && member { return InviteOutcomeOutranked.shared }
        invites[key] = email
        return InviteOutcomeSent(email: email)
    }

    func rename(_ id: String, name: String) async throws -> GetAdminUserData {
        try call("rename")
        let i = try person(at: id)
        people[i].name = name.trimmingCharacters(in: .whitespaces)
        return SwiftAdminJson.shared.user(json: userJSON(people[i]))
    }

    func deactivate(_ id: String, accountsTo: (any AccountsTo)?) async throws -> any DeactivateOutcome {
        try call("deactivate")
        let i = try person(at: id)
        if people[i].roles.contains(AdminFixtures.adminRole) && people.filter({ $0.roles.contains(AdminFixtures.adminRole) && $0.status == "active" }).count == 1 {
            return DeactivateOutcomeRefused(code: "last_admin", message: "You cannot deactivate the last admin.")
        }
        if id == AdminFixtures.ada && accountsTo == nil { return DeactivateOutcomeAskAccountsTo(companies: 2, deals: 1) }
        people[i].status = "deactivated"
        return DeactivateOutcomeDone.shared
    }

    func reactivate(_ id: String) async throws {
        try call("reactivate")
        let i = try person(at: id)
        if people[i].email.hasSuffix("@import.invalid") { throw AdminCallError.http(409, code: "IMPORT_PLACEHOLDER", message: "Imported") }
        people[i].status = "active"
    }

    func setRole(userId: String, roleId: String, on: Bool) async throws {
        try call("setRole:\(roleId):\(on)")
        if slowWrites { try? await Task.sleep(for: .milliseconds(150)) }
        let i = try person(at: userId)
        people[i].roles.removeAll { $0 == roleId }
        if on { people[i].roles.append(roleId) }
    }

    func setUserScope(userId: String, scope: String, on: Bool) async throws {
        try call("setUserScope:\(scope):\(on)")
        let i = try person(at: userId)
        people[i].scopes.removeAll { $0 == scope }
        if on { people[i].scopes.append(scope) }
    }

    func setUserDimension(userId: String, key: String, values: [String]) async throws {
        try call("setUserDimension:\(key)")
        people[try person(at: userId)].dims[key] = values
    }

    func hiddenApps(_ userId: String) async throws -> [String] {
        try read("hiddenApps")
        return hidden[userId] ?? []
    }

    func setHiddenApps(_ userId: String, apps: [String]) async throws -> [String] {
        try call("setHiddenApps")
        hidden[userId] = apps.sorted()
        return hidden[userId] ?? []
    }

    func orgApps() async throws -> [String] {
        try read("orgApps")
        return ["calendar", "mail", "tickets"]
    }

    func merge(placeholderId: String, targetId: String, dryRun: Bool) async throws -> MergeImportedUserData {
        try call(dryRun ? "mergePreview" : "merge")
        if !dryRun { people.removeAll { $0.id == placeholderId } }
        return SwiftAdminJson.shared.merge(json: AdminFixtures.mergeJSON)
    }

    // ---- roles -----------------------------------------------------------------------------

    func roles() async throws -> [ListRolesDataItem] {
        try read("roles")
        return SwiftAdminJson.shared.roles(json: "[" + roleList.map(roleRowJSON).joined(separator: ",") + "]")
    }

    func role(_ id: String) async throws -> GetRoleData {
        try read("role")
        guard let r = roleList.first(where: { $0.id == id }) else { throw AdminCallError.http(404, message: "Role not found") }
        return SwiftAdminJson.shared.role(json: roleJSON(r))
    }

    func createRole(name: String, description: String, key: String) async throws -> String {
        try call("createRole:\(key)")
        let id = String(format: "ro000000-0000-4000-8000-%012d", roleList.count + 1)
        roleList.append(Role(id: id, name: name.trimmingCharacters(in: .whitespaces), description: description, scopes: []))
        return id
    }

    func deleteRole(_ id: String) async throws -> any RoleDeleteOutcome {
        try call("deleteRole")
        if !members(id).isEmpty {
            return RoleDeleteOutcomeRefused(code: "ROLE_HAS_MEMBERS", message: "Cannot delete a role with active members. Remove them first.")
        }
        roleList.removeAll { $0.id == id }
        return RoleDeleteOutcomeDeleted.shared
    }

    func setRoleScope(roleId: String, scope: String, on: Bool) async throws {
        try call("setRoleScope:\(scope):\(on)")
        if slowWrites { try? await Task.sleep(for: .milliseconds(150)) }
        guard let i = roleList.firstIndex(where: { $0.id == roleId }) else { throw AdminCallError.http(404) }
        roleList[i].scopes.removeAll { $0 == scope }
        if on { roleList[i].scopes.append(scope) }
    }

    func setRoleDimension(roleId: String, key: String, values: [String]) async throws {
        try call("setRoleDimension:\(key)")
        guard let i = roleList.firstIndex(where: { $0.id == roleId }) else { throw AdminCallError.http(404) }
        roleList[i].dims[key] = values.isEmpty ? nil : values
    }

    func scopeCatalog() async throws -> [GetScopeCatalogDataItem] { SwiftAdminJson.shared.scopeCatalog(json: AdminFixtures.scopesJSON) }
    func dimensionCatalog() async throws -> [GetDimensionCatalogDataItem] { SwiftAdminJson.shared.dimensionCatalog(json: AdminFixtures.dimensionsJSON) }

    // ---- organization ----------------------------------------------------------------------

    private var orgName = "Resonant Audio Labs"

    private var currentOrg: GetOrgData {
        SwiftAdminJson.shared.org(json: AdminFixtures.orgJSON
            .replacingOccurrences(of: #""name":"Resonant Audio Labs""#, with: #""name":\#(AdminFixtures.json(orgName))"#)
            .replacingOccurrences(of: #""updateChecksEnabled":true"#, with: #""updateChecksEnabled":\#(updateChecks)"#))
    }

    func org() async throws -> GetOrgData {
        try read("org")
        return currentOrg
    }

    func saveOrg(before: GetOrgData, draft: OrgDraft) async throws -> GetOrgData {
        try call("saveOrg")
        orgName = draft.name.trimmingCharacters(in: .whitespaces)
        return currentOrg
    }

    func setUpdateChecks(_ on: Bool) async throws -> GetOrgData {
        try call("setUpdateChecks")
        updateChecks = on
        return currentOrg
    }

    func usage() async throws -> GetOrgUsageData {
        try read("usage")
        return SwiftAdminJson.shared.usage(json: AdminFixtures.usageJSON)
    }

    func exports() async throws -> [ExportRow] {
        try read("exports")
        return SwiftAdminJson.shared.exports(json: "[" + exportRows.joined(separator: ",") + "]").map { SwiftAdmin.shared.exportRow(e: $0, nowMs: adminNowMs()) }
    }

    private(set) var exportKeys: Set<String> = []

    func startExport(key: String) async throws {
        try call("startExport")
        guard !exportKeys.contains(key) else { return }
        exportKeys.insert(key)
        exportRows.insert(#"{"id":"ex-new-\#(exportKeys.count)","status":"completed","requestedVia":"settings","requestedByName":"Mathilde Admin","bytes":1024,"createdAt":"2026-12-02T09:00:00Z","expiresAt":"2099-12-31T09:00:00Z"}"#, at: 0)
    }

    func downloadExport(_ id: String) async throws -> URL {
        try call("downloadExport")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("export-\(id).zip")
        try Data("PK".utf8).write(to: url)
        return url
    }

    func importRuns() async throws -> [ImportRunRow] {
        try read("importRuns")
        return SwiftAdminJson.shared.imports(json: "[" + runs.joined(separator: ",") + "]").map { SwiftAdmin.shared.importRow(run: $0) }
    }

    func undoImport(_ id: String) async throws -> any UndoOutcome {
        try call("undoImport")
        runs = runs.map { $0.contains(id) ? $0.replacingOccurrences(of: #""status":"done""#, with: #""status":"undone""#) : $0 }
        return UndoOutcomeDone(deleted: 42, kept: 0)
    }

    func transforms() async throws -> [ListImportTransformsDataItem] {
        try read("transforms")
        return SwiftAdminJson.shared.transforms(json: AdminFixtures.transformsJSON)
    }

    func upload(_ file: AdminPickedFile, key: String, resumeId: String?, progress: @escaping @Sendable (Double) -> Void) async throws -> String {
        try call("upload")
        progress(1)
        return "file-1"
    }

    func previewImport(_ transform: ListImportTransformsDataItem, fileIds: [String], label: String, placeholders: Bool) async throws -> PreviewImportData {
        try call("previewImport")
        return SwiftAdminJson.shared.preview(json: AdminFixtures.previewJSON)
    }

    func startImport(previewId: String, key: String) async throws -> String {
        try call("startImport:\(key)")
        return "run-new"
    }

    // ---- usage and system ------------------------------------------------------------------

    func balance() async throws -> GetCreditBalanceData {
        try read("balance")
        return SwiftAdminJson.shared.balance(json: AdminFixtures.balanceJSON)
    }

    func activity(_ range: UsageRange, userId: String?) async throws -> GetCreditUsageData {
        try read("activity")
        return SwiftAdminJson.shared.creditUsage(json: AdminFixtures.creditUsageJSON)
    }

    func nextTransactions(_ loaded: TransactionPages, filters: UsageFilters) async throws -> TransactionPages {
        try read("transactions")
        let page = loaded.rows.count / 3
        let items = SwiftAdminJson.shared.transactions(json: AdminFixtures.transactionsJSON(page: page))
        return loaded.plus(items: items, cursor: "c\(page + 1)", hasMore: page < 1)
    }

    func callSettings() async throws -> GetCallSettingsData {
        try read("callSettings")
        return callSettingsData
    }

    func updateCallSettings(enabled: Bool?, transcriptionDefault: Bool?) async throws -> GetCallSettingsData {
        try call("updateCallSettings")
        if let enabled { callsEnabled = enabled }
        if let transcriptionDefault { callsTranscriptionDefault = transcriptionDefault }
        return callSettingsData
    }

    private var callSettingsData: GetCallSettingsData {
        GetCallSettingsData(
            available: callsAvailable && callsEnabled, healthReason: nil,
            reason: callsAvailable ? (callsEnabled ? nil : .disabledByAdmin) : .notConfigured,
            ringing: GetCallSettingsDataRinging(apns: callsRinging.apns, fcm: callsRinging.fcm),
            settings: GetCallSettingsDataSettings(enabled: callsEnabled, transcriptionDefault: callsTranscriptionDefault),
            transcription: GetCallSettingsDataTranscription(
                available: callsTranscriptionDefault, reasons: callsTranscriptionDefault ? [] : [.offByDefault]))
    }

    func versionCheck() async throws -> GetVersionCheckData {
        try read("version")
        return SwiftAdminJson.shared.version(json: AdminFixtures.versionJSON.replacingOccurrences(of: #""enabled":true"#, with: #""enabled":\#(updateChecks)"#))
    }

    func health() async throws -> GetSystemHealthResponse {
        try read("health")
        return SwiftAdminJson.shared.health(json: AdminFixtures.healthJSON)
    }

    // ---- documents -------------------------------------------------------------------------

    func templates() async throws -> [ListDocumentTemplatesDataItem] {
        try read("templates")
        return SwiftAdmin.shared.templates(all: SwiftAdminJson.shared.templates(json: templateArchived ? "[]" : AdminFixtures.templatesJSON))
    }

    func template(_ id: String) async throws -> GetDocumentTemplateData {
        try read("template")
        return SwiftAdminJson.shared.template(json: AdminFixtures.templateJSON)
    }

    func recordTypes() async throws -> [ListDocumentRecordTypesDataItem] { [] }

    func rules(recordType: String?) async throws -> [ListDocumentTemplateRulesDataItem] {
        try read("rules")
        return SwiftAdminJson.shared.rules(json: "[" + rules.map(ruleJSON).joined(separator: ",") + "]")
    }

    func previewTemplate(_ id: String) async throws -> URL {
        try call("previewTemplate")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("Invoice-sample.pdf")
        try Data("%PDF-1.4\n%%EOF\n".utf8).write(to: url)
        return url
    }

    func archiveTemplate(_ id: String) async throws {
        try call("archiveTemplate")
        templateArchived = true
    }

    func createRule(templateId: String, recordType: String, draft: RuleDraft) async throws {
        try call("createRule")
        rules.append((String(format: "dr000000-0000-4000-8000-%012d", rules.count + 1), draft.name, true, [], []))
    }

    func updateRule(_ id: String, draft: RuleDraft) async throws {
        try call("updateRule")
        if let i = rules.firstIndex(where: { $0.id == id }) { rules[i].name = draft.name }
    }

    func setRuleEnabled(_ id: String, on: Bool) async throws {
        try call("setRuleEnabled")
        if let i = rules.firstIndex(where: { $0.id == id }) { rules[i].enabled = on }
    }

    func deleteRule(_ id: String) async throws {
        try call("deleteRule")
        rules.removeAll { $0.id == id }
    }

    // ---- offline copies (none in the stand-in) ------------------------------------------------

    func cachedPeople(_ view: UsersView) -> AdminCached<PeoplePage>? { nil }
    func storePeople(_ view: UsersView, _ v: PeoplePage) {}
    func cachedPerson(_ id: String) -> AdminCached<GetAdminUserData>? { nil }
    func storePerson(_ v: GetAdminUserData) {}
    func cachedRoles() -> AdminCached<[ListRolesDataItem]>? { nil }
    func storeRoles(_ v: [ListRolesDataItem]) {}
    func cachedRole(_ id: String) -> AdminCached<GetRoleData>? { nil }
    func storeRole(_ v: GetRoleData) {}
    func cachedOrg() -> AdminCached<GetOrgData>? { nil }
    func storeOrg(_ v: GetOrgData) {}
    func cachedUsage() -> AdminCached<GetOrgUsageData>? { nil }
    func storeUsage(_ v: GetOrgUsageData) {}
    func cachedBalance() -> AdminCached<GetCreditBalanceData>? { nil }
    func storeBalance(_ v: GetCreditBalanceData) {}
    func cachedVersion() -> AdminCached<GetVersionCheckData>? { nil }
    func storeVersion(_ v: GetVersionCheckData) {}
    func cachedTemplates() -> AdminCached<[ListDocumentTemplatesDataItem]>? { nil }
    func storeTemplates(_ v: [ListDocumentTemplatesDataItem]) {}
}
#endif
