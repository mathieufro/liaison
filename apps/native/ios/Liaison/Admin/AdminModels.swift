// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// Catalog copy of the admin screens by key.
typealias ADT = SharedText

/// The admin screens of one session: the service and the message on screen (kept here so a
/// toast outlives the screen that raised it, an invite sent then the form closed).
@MainActor
@Observable
final class AdminSession {
    let service: AdminService
    private let offline: () -> Bool
    var notice: ToastMessage?

    init(service: AdminService, offline: @escaping () -> Bool) {
        self.service = service
        self.offline = offline
    }

    var isOffline: Bool { offline() }

    func notify(_ text: String) { notice = ToastMessage(text: text, systemImage: "info.circle") }

    /// Runs a write: refused at once offline (S17), else [block]; a failure is told in the
    /// server's words (403: the missing right). True when it ran to the end.
    @discardableResult
    func write(_ block: () async throws -> Void) async -> Bool {
        if isOffline {
            notify(ADT.text("native.admin.offlineWrite"))
            return false
        }
        do {
            try await block()
            return true
        } catch {
            notify(Self.failureText(error))
            return false
        }
    }

    static func failureText(_ error: Error) -> String {
        let k = adminError(error)
        if let h = k as? ApiError.Http {
            if h.status == 403 { return ADT.text("native.admin.noRight") }
            if h.status < 500, !h.serverMessage.isEmpty { return h.serverMessage }
            return ADT.text("native.admin.writeFailed")
        }
        if k is ApiError.Offline { return ADT.text("native.admin.offlineWrite") }
        return ADT.text("native.admin.writeFailed")
    }
}

/// On/off writes that end in the last choice (P5 checklist: quick taps never land out of
/// order): one write per key at a time; a tap while one runs only changes the wish, and the
/// running loop sends it next.
@MainActor
final class AdminToggles {
    private var wanted: [String: Bool] = [:]
    private var running: Set<String> = []
    private let send: (String, Bool) async throws -> Void

    init(send: @escaping (String, Bool) async throws -> Void) { self.send = send }

    /// Asks for [key] to be [on]. Returns true for the call that ran the writes (it then owns
    /// the refresh), false for a tap folded into a running loop. Throws the write's failure.
    func set(_ key: String, _ on: Bool) async throws -> Bool {
        wanted[key] = on
        if running.contains(key) { return false }
        running.insert(key)
        defer {
            running.remove(key)
            wanted[key] = nil
        }
        var sent: Bool?
        while let target = wanted[key], target != sent {
            try await send(key, target)
            sent = target
        }
        return true
    }
}

// ---- people ---------------------------------------------------------------------------------

/// Settings > Users: People / Imported, searchable over what is loaded, paged to the last
/// person with Load more (checklist 4); the cached copy first, read-only offline.
@MainActor
@Observable
final class PeopleModel {
    let session: AdminSession
    private(set) var view: UsersView = .people
    private(set) var page = AdminLoad<PeoplePage>()
    private(set) var importedCount: Int64?
    private(set) var loadingMore = false
    var query = ""
    private var seq = 0

    init(session: AdminSession) { self.session = session }

    private var service: AdminService { session.service }

    var rows: [ListAdminUsersDataItem] { page.value.map { $0.matching(query: query) } ?? [] }

    func start() async { await reload() }

    func reload() async {
        seq += 1
        let mine = seq
        let v = view
        if page.value == nil, let c = service.cachedPeople(v) { page = AdminLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let first = try await service.nextPeople(v, after: SwiftAdmin.shared.emptyPeople())
            guard mine == seq else { return }
            page = .loaded(first)
            service.storePeople(v, first)
        } catch {
            guard mine == seq else { return }
            page = page.failed(error)
        }
        if let n = try? await service.importedCount(), mine == seq { importedCount = n }
    }

    func setView(_ v: UsersView) async {
        guard v != view else { return }
        view = v
        query = ""
        page = AdminLoad()
        await reload()
    }

    /// The next page, until the last person.
    func loadMore() async {
        guard let current = page.value, current.hasMore, !loadingMore, !session.isOffline else { return }
        loadingMore = true
        defer { loadingMore = false }
        let mine = seq
        do {
            let next = try await service.nextPeople(view, after: current)
            guard mine == seq else { return }
            page = .loaded(next)
            service.storePeople(view, next)
        } catch {
            page.problem = AdminProblem.of(error)
        }
    }

    /// Every page to the end (the deactivation's question and the link list offer everyone).
    func loadAll() async {
        while page.value?.hasMore == true, !session.isOffline {
            let before = page.value?.rows.count
            await loadMore()
            if page.value?.rows.count == before { return }
        }
    }
}

// ---- invite ---------------------------------------------------------------------------------

/// Invite user (web AdminUsers): email and role, keyed send; the server's refusals in its words.
@MainActor
@Observable
final class InviteModel {
    enum Problem: Equatable {
        case key(String)
        case server(String)
        case exists(message: String, userId: String?)
    }

    let session: AdminSession
    var email = "" { didSet { problem = nil } }
    var roleId: String? { didSet { problem = nil } }
    private(set) var roles = AdminLoad<[ListRolesDataItem]>()
    private(set) var sending = false
    private(set) var problem: Problem?
    private let keys = RequestKeys()

    init(session: AdminSession) { self.session = session }

    func start() async {
        if roles.value == nil, let c = session.service.cachedRoles() { roles = AdminLoad(value: c.value, loading: true, stale: c.stale) }
        do { roles = .loaded(try await session.service.roles()) } catch { roles = roles.failed(error) }
    }

    /// Sends; true when the invitation went (the form closes).
    func send() async -> Bool {
        let draft = SwiftAdmin.shared.invite(email: email, roleId: roleId)
        if let p = SwiftAdmin.shared.inviteProblem(draft: draft) {
            problem = .key(p.key)
            return false
        }
        guard !sending else { return false }
        sending = true
        defer { sending = false }
        var sent = false
        await session.write {
            let key = keys.key(action: "invite", payload: draft.payload)
            let outcome: any LiaisonCore.InviteOutcome
            do {
                outcome = try await session.service.invite(draft, key: key)
            } catch {
                keys.failed(action: "invite", error: adminError(error))
                throw error
            }
            keys.answered(action: "invite")
            switch onEnum(of: outcome) {
            case .sent(let s):
                session.notify(ADT.format("kernel.settingsUi.inviteSent", s.email))
                sent = true
            case .outranked: problem = .key("kernel.settingsUi.youCanTAssignARole")
            case .exists(let e): problem = .exists(message: e.message, userId: e.existingUserId)
            case .refused(let r): problem = .server(r.message)
            }
        }
        return sent
    }
}

// ---- one person -----------------------------------------------------------------------------

/// A person (charter settings:kernel:users): identity, roles, direct and inherited scopes,
/// dimension grants, hidden apps, Deactivate (the server may ask who takes over their
/// companies) or Reactivate, and Link to a person for an import placeholder.
@MainActor
@Observable
final class PersonModel {
    struct Merge: Equatable {
        var targetId: String?
        var targetName: String?
        var preview: MergeImportedUserData?
        var previewing = false
    }

    let session: AdminSession
    let userId: String
    private(set) var person = AdminLoad<GetAdminUserData>()
    private(set) var roles: [ListRolesDataItem] = []
    private(set) var dimensions: [GetDimensionCatalogDataItem] = []
    private(set) var hiddenApps: [String]?
    private(set) var apps: [String] = []
    /// Role and scope toggles as last chosen (shown over the server's state until it answers).
    private(set) var wishes: [String: Bool] = [:]
    /// Asked by the server on deactivate: who takes over the companies and deals.
    var accountsQuestion: DeactivateOutcomeAskAccountsTo?
    var merge: Merge?
    private(set) var busy = false
    private var toggles: AdminToggles!

    init(session: AdminSession, userId: String) {
        self.session = session
        self.userId = userId
        toggles = AdminToggles { [service = session.service, userId] key, on in
            let parts = key.split(separator: "|", maxSplits: 1).map(String.init)
            if parts[0] == "role" {
                try await service.setRole(userId: userId, roleId: parts[1], on: on)
            } else {
                try await service.setUserScope(userId: userId, scope: parts[1], on: on)
            }
        }
    }

    private var service: AdminService { session.service }
    var selfId: String? { service.selfId }

    func start() async {
        if person.value == nil, let c = service.cachedPerson(userId) { person = AdminLoad(value: c.value, loading: true, stale: c.stale) }
        async let r: Void = loadSides()
        do {
            let v = try await service.person(userId)
            person = .loaded(v)
            service.storePerson(v)
        } catch {
            person = person.failed(error)
        }
        await r
    }

    private func loadSides() async {
        if let r = try? await service.roles() { roles = r }
        if let d = try? await service.dimensionCatalog() { dimensions = d }
        if let h = try? await service.hiddenApps(userId) { hiddenApps = h }
        if let a = try? await service.orgApps() { apps = a }
    }

    func held(role: ListRolesDataItem) -> Bool {
        wishes["role|\(role.id)"] ?? (person.value?.roles.contains { $0.id == role.id } ?? false)
    }

    func shown(scope: EffectiveScope) -> Bool { wishes["scope|\(scope.scope)"] ?? scope.direct }

    private func toggle(_ key: String, _ on: Bool) async {
        if session.isOffline { return session.notify(ADT.text("native.admin.offlineWrite")) }
        wishes[key] = on
        do {
            guard try await toggles.set(key, on) else { return }
        } catch {
            let status = (adminError(error) as? ApiError.Http)?.status
            session.notify(ADT.text(status == 403 ? "kernel.settingsUi.youCanTAssignARole" : "native.admin.writeFailed"))
        }
        wishes[key] = nil
        await refresh()
    }

    func setRole(_ roleId: String, _ on: Bool) async { await toggle("role|\(roleId)", on) }
    func setScope(_ scope: String, _ on: Bool) async { await toggle("scope|\(scope)", on) }

    func setDimension(_ key: String, _ values: [String]) async {
        await session.write { try await service.setUserDimension(userId: userId, key: key, values: values) }
        await refresh()
    }

    func setHidden(_ app: String, hidden: Bool) async {
        guard let current = hiddenApps else { return }
        let next = hidden ? Array(Set(current + [app])).sorted() : current.filter { $0 != app }
        hiddenApps = next
        let ok = await session.write { hiddenApps = try await service.setHiddenApps(userId, apps: next) }
        if !ok { hiddenApps = current }
    }

    func rename(_ name: String) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await session.write {
            let v = try await service.rename(userId, name: name)
            person = .loaded(v)
            service.storePerson(v)
            session.notify(ADT.text("kernel.settingsUi.identityUpdated"))
        }
    }

    /// Deactivates; the first press may come back with the server's question ([accountsQuestion]).
    func deactivate(_ answer: (any AccountsTo)?) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await session.write {
            let r = try await service.deactivate(userId, accountsTo: answer)
            switch onEnum(of: r) {
            case .done:
                accountsQuestion = nil
                session.notify(ADT.text("kernel.settingsUi.userDeactivated"))
                await refresh()
            case .askAccountsTo(let q): accountsQuestion = q
            case .refused(let refusal):
                accountsQuestion = nil
                session.notify(refusal.message)
            }
        }
    }

    func reactivate() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await session.write {
            do {
                try await service.reactivate(userId)
                session.notify(ADT.text("kernel.settingsUi.userReactivated"))
                await refresh()
            } catch {
                if (adminError(error) as? ApiError.Http)?.code == "IMPORT_PLACEHOLDER" {
                    session.notify(ADT.text("kernel.settingsUi.importedUserCannotBeReactivated"))
                } else {
                    throw error
                }
            }
        }
    }

    // ---- link an imported author ---------------------------------------------------------------

    func startMerge() { merge = Merge() }
    func cancelMerge() { merge = nil }

    func pickMergeTarget(id: String, name: String) async {
        merge = Merge(targetId: id, targetName: name, previewing: true)
        let ok = await session.write {
            let preview = try await service.merge(placeholderId: userId, targetId: id, dryRun: true)
            if merge?.targetId == id {
                merge?.preview = preview
                merge?.previewing = false
            }
        }
        if !ok { merge?.previewing = false }
    }

    /// Links and merges; true when done (the placeholder is gone: the screen closes).
    func confirmMerge() async -> Bool {
        guard let target = merge?.targetId, !busy else { return false }
        busy = true
        defer { busy = false }
        let name = person.value?.name ?? ""
        let targetName = merge?.targetName ?? ""
        return await session.write {
            _ = try await service.merge(placeholderId: userId, targetId: target, dryRun: false)
            merge = nil
            session.notify(ADT.format("kernel.settingsUi.mergeImportedDone", name, targetName))
        }
    }

    private func refresh() async {
        if let v = try? await service.person(userId) {
            person = .loaded(v)
            service.storePerson(v)
        }
    }
}

// ---- roles ----------------------------------------------------------------------------------

@MainActor
@Observable
final class RolesModel {
    let session: AdminSession
    private(set) var roles = AdminLoad<[ListRolesDataItem]>()

    init(session: AdminSession) { self.session = session }

    func start() async {
        if roles.value == nil, let c = session.service.cachedRoles() { roles = AdminLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let v = try await session.service.roles()
            roles = .loaded(v)
            session.service.storeRoles(v)
        } catch {
            roles = roles.failed(error)
        }
    }
}

/// New role: a name and a description, created once per press (keyed).
@MainActor
@Observable
final class NewRoleModel {
    let session: AdminSession
    var name = "" { didSet { missingName = false } }
    var description = ""
    private(set) var sending = false
    private(set) var missingName = false
    private let keys = RequestKeys()

    init(session: AdminSession) { self.session = session }

    /// The created role's id, or nil.
    func create() async -> String? {
        if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            missingName = true
            return nil
        }
        guard !sending else { return nil }
        sending = true
        defer { sending = false }
        var id: String?
        let payload = "\(name.trimmingCharacters(in: .whitespaces))|\(description.trimmingCharacters(in: .whitespaces))"
        await session.write {
            let key = keys.key(action: "role", payload: payload)
            do {
                id = try await session.service.createRole(name: name, description: description, key: key)
            } catch {
                keys.failed(action: "role", error: adminError(error))
                throw error
            }
            keys.answered(action: "role")
        }
        return id
    }
}

/// A role: capabilities grouped by app as on the web (quick toggles end in the last choice),
/// dimension grants, members, Delete (the server refuses a role with members, in its words).
@MainActor
@Observable
final class RoleModel {
    let session: AdminSession
    let roleId: String
    private(set) var role = AdminLoad<GetRoleData>()
    private(set) var catalog: [GetScopeCatalogDataItem] = []
    private(set) var dimensions: [GetDimensionCatalogDataItem] = []
    private(set) var wishes: [String: Bool] = [:]
    private(set) var busy = false
    var query = ""
    private var toggles: AdminToggles!

    init(session: AdminSession, roleId: String) {
        self.session = session
        self.roleId = roleId
        toggles = AdminToggles { [service = session.service, roleId] scope, on in
            try await service.setRoleScope(roleId: roleId, scope: scope, on: on)
        }
    }

    private var service: AdminService { session.service }

    var granted: [String] { role.value?.scopes.map(\.scope) ?? [] }

    var groups: [CapabilityGroup] { SwiftAdmin.shared.capabilityGroups(catalog: catalog, query: query) }

    func shown(_ scope: String) -> Bool { wishes[scope] ?? granted.contains(scope) }

    func start() async {
        if role.value == nil, let c = service.cachedRole(roleId) { role = AdminLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let v = try await service.role(roleId)
            role = .loaded(v)
            service.storeRole(v)
        } catch {
            role = role.failed(error)
        }
        if let c = try? await service.scopeCatalog() { catalog = c }
        if let d = try? await service.dimensionCatalog() { dimensions = d }
    }

    func setScope(_ scope: String, _ on: Bool) async {
        if session.isOffline { return session.notify(ADT.text("native.admin.offlineWrite")) }
        wishes[scope] = on
        do {
            guard try await toggles.set(scope, on) else { return }
        } catch {
            session.notify(ADT.text(on ? "kernel.settingsUi.failedToGrantPermission" : "kernel.settingsUi.failedToRevokePermission"))
        }
        wishes[scope] = nil
        await refresh()
    }

    func setDimension(_ key: String, _ values: [String]) async {
        await session.write { try await service.setRoleDimension(roleId: roleId, key: key, values: values) }
        await refresh()
    }

    func removeMember(_ userId: String) async {
        await session.write { try await service.setRole(userId: userId, roleId: roleId, on: false) }
        await refresh()
    }

    /// Deletes; true when gone (the screen closes). A refusal shows the server's words.
    func delete() async -> Bool {
        guard !busy else { return false }
        busy = true
        defer { busy = false }
        var deleted = false
        await session.write {
            let r = try await service.deleteRole(roleId)
            switch onEnum(of: r) {
            case .deleted:
                session.notify(ADT.text("kernel.settingsUi.roleDeleted"))
                deleted = true
            case .refused(let refusal): session.notify(refusal.message)
            }
        }
        return deleted
    }

    private func refresh() async {
        if let v = try? await service.role(roleId) {
            role = .loaded(v)
            service.storeRole(v)
        }
    }
}
