// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// Catalog copy of the connections screens by key.
typealias CNT = SharedText

/// The connections screens of one session: the service, the system browser, the message on
/// screen, and the last provider sign-in that came back (the screen waiting on it refreshes).
@MainActor
@Observable
final class ConnectionsSession {
    let service: ConnectionsService
    let browser: ConnBrowser
    private let offline: () -> Bool
    var notice: ToastMessage?
    /// The last handoff redeemed; the screen whose target it is takes it ([take]).
    private(set) var completion: ConnCompletion?
    /// Bumped on each completion, so a screen sees two in a row for the same target.
    private(set) var completions = 0

    init(service: ConnectionsService, browser: ConnBrowser, offline: @escaping () -> Bool) {
        self.service = service
        self.browser = browser
        self.offline = offline
    }

    var isOffline: Bool { offline() }

    /// Whether [link] is a provider sign-in coming back (`liaison://oauth-complete`): it goes to
    /// [complete], never to the Router.
    nonisolated static func isOAuthLink(_ link: String) -> Bool { SwiftConnections.shared.isOAuthLink(link: link) }

    func notify(_ text: String) { notice = ToastMessage(text: text, systemImage: "info.circle") }

    /// A `liaison://oauth-complete` link (from the authentication session or the system):
    /// redeemed by the core when this session started that flow, else dropped. Never routed.
    func complete(_ link: String) async {
        guard let done = await service.completeOAuth(link) else { return }
        completion = done
        completions += 1
    }

    /// The completion for [target], once: the screen that waits for it takes it.
    func take(_ target: ConnTarget) -> ConnCompletion? {
        guard let c = completion, c.target == target else { return nil }
        completion = nil
        return c
    }

    /// Opens the provider's page in the system browser; its return is redeemed here.
    /// False when no browser page could open.
    @discardableResult
    func openSignIn(_ url: String) async -> Bool {
        guard URL(string: url) != nil else { return false }
        if let link = await browser.signIn(url) { await complete(link) }
        return true
    }

    /// Runs a write: refused at once offline (S17), else [block]; a failure is told in the
    /// server's words (403: the missing right). True when it ran to the end.
    @discardableResult
    func write(_ block: () async throws -> Void) async -> Bool {
        if isOffline {
            notify(CNT.text("native.connections.offlineWrite"))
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
        let k = connError(error)
        if let h = k as? ApiError.Http {
            if h.status == 403 { return CNT.text("native.connections.noRight") }
            if h.status < 500, !h.serverMessage.isEmpty { return h.serverMessage }
            return CNT.text("native.connections.writeFailed")
        }
        if k is ApiError.Offline { return CNT.text("native.connections.offlineWrite") }
        return CNT.text("native.connections.writeFailed")
    }
}

/// A request key per create, kept until the server answered it (a retry after a lost answer
/// resends the same key: checklist 1).
struct ConnKeys {
    private var keys: [String: (input: String, key: String)] = [:]

    mutating func key(_ name: String, for input: String) -> String {
        if let k = keys[name], k.input == input { return k.key }
        let k = UUID().uuidString.lowercased()
        keys[name] = (input, k)
        return k
    }

    mutating func answered(_ name: String) { keys[name] = nil }
}

/// A screen model whose reads show the cached copy first; a failure is never an empty state.
@MainActor
protocol ConnLoading: AnyObject {}

extension ConnLoading {
    /// Reads [fresh] into the load at [path], showing [cached] first.
    func read<T>(
        _ path: ReferenceWritableKeyPath<Self, ConnLoad<T>>, cached: ConnCached<T>? = nil,
        store: ((T) -> Void)? = nil, fresh: () async throws -> T
    ) async {
        if self[keyPath: path].value == nil, let cached {
            self[keyPath: path] = ConnLoad(value: cached.value, loading: true, stale: cached.stale)
        } else {
            self[keyPath: path].loading = true
        }
        do {
            let v = try await fresh()
            self[keyPath: path] = .loaded(v)
            store?(v)
        } catch {
            self[keyPath: path] = self[keyPath: path].failed(error)
        }
    }
}

// ---- index ----------------------------------------------------------------------------------

/// You > Connections and AI: the sections the person's scopes open.
@MainActor
@Observable
final class ConnectionsIndexModel {
    let session: ConnectionsSession
    private(set) var sections: [ConnectionsSection]?

    init(session: ConnectionsSession) { self.session = session }

    func start() async {
        let scopes = await session.service.scopes()
        sections = SwiftConnections.shared.sections(scopes: scopes, hasConnectorCards: false)
        var cards = (try? await session.service.connectors())
        if cards == nil { cards = session.service.cachedConnectors()?.value }
        sections = SwiftConnections.shared.sections(scopes: scopes, hasConnectorCards: !(cards ?? []).isEmpty)
    }
}

// ---- computers ------------------------------------------------------------------------------

@MainActor
@Observable
final class ComputersModel: ConnLoading {
    let session: ConnectionsSession
    private(set) var rows = ConnLoad<[ComputerRow]>()
    private(set) var busy = false

    init(session: ConnectionsSession) { self.session = session }
    private var service: ConnectionsService { session.service }

    func start() async {
        await read(\.rows, cached: service.cachedComputers(), store: { [service] in service.storeComputers($0) }, fresh: { try await service.computers() })
    }

    /// Removes [row] (one confirm before this); 404 is done. True when it is gone.
    func remove(_ row: ComputerRow) async -> Bool {
        guard !busy else { return false }
        busy = true
        defer { busy = false }
        var gone = false
        await session.write {
            switch try await service.removeComputer(row.id) {
            case .removed:
                rows.value = rows.value?.filter { $0.id != row.id }
                if let v = rows.value { service.storeComputers(v) }
                session.notify(CNT.format("native.connections.computerRemoved", row.name))
                gone = true
            case .refused(let m):
                session.notify(m)
            }
        }
        return gone
    }
}

// ---- connected tools ------------------------------------------------------------------------

@MainActor
@Observable
final class ConnectedToolsModel: ConnLoading {
    let session: ConnectionsSession
    private(set) var snippets = ConnLoad<ConnectSnippets>()
    private(set) var clients = ConnLoad<[ListMcpClientConnectionsDataItem]>()
    private(set) var servers = ConnLoad<[ListMcpManagerConnectionsDataItem]>()
    private(set) var rights = SwiftConnections.shared.rights(scopes: [])
    private var busy = false

    init(session: ConnectionsSession) { self.session = session }
    private var service: ConnectionsService { session.service }

    func start() async {
        rights = SwiftConnections.shared.rights(scopes: await service.scopes())
        await read(\.snippets, fresh: { try await service.snippets() })
        await read(\.clients, cached: service.cachedClients(), store: { [service] in service.storeClients($0) }, fresh: { try await service.clients() })
        if rights.personalMcp {
            await read(\.servers, cached: service.cachedServers(org: false), store: { [service] in service.storeServers(org: false, $0) }, fresh: { try await service.servers(org: false) })
        }
    }

    func revoke(_ row: ListMcpClientConnectionsDataItem) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await session.write {
            switch try await service.revokeClient(row.id) {
            case .removed:
                clients.value = clients.value?.filter { $0.id != row.id }
                if let v = clients.value { service.storeClients(v) }
            case .refused:
                session.notify(CNT.format("kernel.settingsUi.revokeFailed", row.label))
            }
        }
    }
}

// ---- one MCP server -------------------------------------------------------------------------

enum McpTab: String, CaseIterable, Hashable { case tools, usage, activity }

@MainActor
@Observable
final class McpServerModel: ConnLoading {
    let session: ConnectionsSession
    let id: String
    private(set) var row = ConnLoad<ListMcpManagerConnectionsDataItem?>()
    private(set) var tab: McpTab = .tools
    private(set) var tools = ConnLoad<[ListMcpManagerConnectionToolsDataItem]>()
    private(set) var usage = ConnLoad<GetMcpManagerConnectionUsageData>()
    private(set) var audit = ConnLoad<[ListMcpManagerConnectionAuditDataItem]>()
    private(set) var waitingSignIn = false
    private(set) var canManage = false
    private(set) var busy = false

    init(session: ConnectionsSession, id: String) {
        self.session = session
        self.id = id
    }

    private var service: ConnectionsService { session.service }

    func start() async {
        let rights = SwiftConnections.shared.rights(scopes: await service.scopes())
        await read(\.row, fresh: { [service, id] in try await service.server(id) })
        if let r = row.value ?? nil {
            canManage = r.ownershipScope == SwiftConnections.shared.personal() || rights.orgAdmin
        }
        await loadTab(tab)
    }

    func setTab(_ t: McpTab) async {
        tab = t
        await loadTab(t)
    }

    private func loadTab(_ t: McpTab) async {
        switch t {
        case .tools: await read(\.tools, fresh: { [service, id] in try await service.tools(id) })
        case .usage: await read(\.usage, fresh: { [service, id] in try await service.usage(id) })
        case .activity: await read(\.audit, fresh: { [service, id] in try await service.audit(id) })
        }
    }

    private func once(_ block: () async throws -> Void) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        await session.write(block)
    }

    func test(name: String) async {
        await once {
            switch try await service.test(id) {
            case .ok(let n): session.notify(CNT.format("kernel.mcpUi.testOk", name, String(n)))
            case .failed(let m): session.notify(CNT.format("kernel.mcpUi.testFailed", name, m))
            }
        }
        await start()
    }

    func signIn() async {
        var url: String?
        await once { url = try await service.startServerSignIn(id) }
        guard let url else { return }
        waitingSignIn = true
        if !(await session.openSignIn(url)) { session.notify(CNT.text("native.connections.noBrowser")) }
        await onCompleted()
    }

    /// The sign-in came back for this server: refresh and say why when it did not work.
    func onCompleted() async {
        guard let c = session.take(.mcp(id: id)) else { return }
        waitingSignIn = false
        switch c {
        case .refused(_, let error): session.notify(CNT.format("kernel.mcpUi.callbackReason", error))
        case .failed(_, let message): session.notify(message)
        case .connected: break
        }
        await start()
    }

    func setEnabled(_ on: Bool) async {
        await once { try await service.setEnabled(id, on: on) }
        await start()
    }

    func setDecision(_ tool: String, _ decision: ListMcpManagerToolPoliciesDataItemOverrideDecision?) async {
        await once { try await service.setToolDecision(id, tool: tool, decision: decision) }
        await loadTab(.tools)
    }

    /// Deletes the server (one confirm before this). True when it is gone.
    func delete() async -> Bool {
        var gone = false
        await once {
            switch try await service.deleteServer(id) {
            case .removed: gone = true
            case .refused(let m): session.notify(m)
            }
        }
        return gone
    }
}

// ---- adding an MCP server -------------------------------------------------------------------

enum McpAddStep: Int { case address, signIn, tools }

/// The MCP add flow (web McpAddFlow): address, sign-in, tools. Secrets (token, client secret,
/// header values) live only in this model's memory as [SecretText] and leave in the create
/// request; the observable state says only whether one was typed.
@MainActor
@Observable
final class McpAddModel {
    let session: ConnectionsSession
    let org: Bool
    private(set) var step: McpAddStep = .address
    var url = ""
    private(set) var probe: ProbeMcpServerData?
    var name = ""
    var clientId = ""
    var headerNames: [String] = []
    private(set) var tokenTyped = false
    private(set) var busy = false
    private(set) var waiting = false
    private(set) var stillWaiting = false
    private(set) var error: String?
    private(set) var createdId: String?
    private(set) var toolCount = 0
    var policy: ListMcpManagerConnectionsDataItemConnectionDefaultPolicy = .gateWrites

    @ObservationIgnored private var token = SecretText.companion.EMPTY
    @ObservationIgnored private var clientSecret = SecretText.companion.EMPTY
    @ObservationIgnored private var headerValues: [SecretText] = []
    @ObservationIgnored private var keys = ConnKeys()
    @ObservationIgnored private var signedIn = false

    init(session: ConnectionsSession, org: Bool) {
        self.session = session
        self.org = org
    }

    private var service: ConnectionsService { session.service }

    var signInMode: McpSignIn? { probe.map { McpSignIn.companion.of(mode: $0.mode) } }

    func addHeader() {
        headerNames.append("")
        headerValues.append(SecretText.companion.EMPTY)
    }

    func removeHeader(_ i: Int) {
        guard headerNames.indices.contains(i) else { return }
        headerNames.remove(at: i)
        if headerValues.indices.contains(i) { headerValues.remove(at: i) }
    }

    /// A secret field changed: `token`, `clientSecret`, or `header:<index>`.
    func secret(_ field: String, _ value: String) {
        let v = SwiftConnections.shared.secret(text: value)
        if field == "token" {
            token = v
            tokenTyped = !v.isBlank
        } else if field == "clientSecret" {
            clientSecret = v
        } else if field.hasPrefix("header:"), let i = Int(field.dropFirst("header:".count)), headerValues.indices.contains(i) {
            headerValues[i] = v
        }
    }

    func draft() -> McpAddDraft? {
        guard let probe else { return nil }
        return SwiftConnections.shared.mcpDraft(
            url: url.trimmingCharacters(in: .whitespaces), probe: probe, name: name, token: token, clientId: clientId,
            clientSecret: clientSecret, headerNames: headerNames, headerValues: headerValues)
    }

    func check() async {
        let u = url.trimmingCharacters(in: .whitespaces)
        guard SwiftConnections.shared.isUrl(url: u) else {
            error = nil
            session.notify(CNT.text("native.connections.badUrl"))
            return
        }
        busy = true
        error = nil
        await session.write {
            switch try await service.probe(u) {
            case .found(let p):
                probe = p
                if name.trimmingCharacters(in: .whitespaces).isEmpty { name = SwiftConnections.shared.suggestedName(url: u) }
                step = .signIn
            case .refused(let m):
                error = m
            }
        }
        busy = false
    }

    func connect() async {
        guard let d = draft() else { return }
        if SwiftConnections.shared.mcpProblem(draft: d) != nil {
            session.notify(CNT.text("native.connections.fillRequired"))
            return
        }
        busy = true
        error = nil
        var opened: String?
        await session.write {
            let key = keys.key("mcp-add", for: d.url + name)
            switch try await service.add(d, org: org, key: key) {
            case .ready(let id, let n):
                keys.answered("mcp-add")
                createdId = id
                toolCount = n
                step = .tools
            case .signIn(let id, let page):
                keys.answered("mcp-add")
                createdId = id
                waiting = true
                opened = page
            case .failed(let m):
                error = m
            }
        }
        busy = false
        if let opened { await open(opened) }
    }

    private func open(_ page: String) async {
        if !(await session.openSignIn(page)) { session.notify(CNT.text("native.connections.noBrowser")) }
        await onCompleted()
    }

    func reopen() async {
        guard let id = createdId else { return }
        var page: String?
        await session.write { page = try await service.startServerSignIn(id) }
        if let page { await open(page) }
    }

    /// The handoff link came back: on to the first test, then the tools.
    func onCompleted() async {
        guard let id = createdId, let c = session.take(.mcp(id: id)) else { return }
        switch c {
        case .connected: await afterSignIn(id)
        case .refused(_, let e):
            error = nil
            session.notify(CNT.format("kernel.mcpUi.callbackReason", e))
        case .failed(_, let m): error = m
        }
    }

    /// "I've signed in": reads the list; still pending says so.
    func checkSignedIn() async {
        guard let id = createdId else { return }
        var row: ListMcpManagerConnectionsDataItem?
        let ran = await session.write { row = try await service.server(id) }
        guard ran else { return }
        if let row, row.status != "oauth_pending" { await afterSignIn(id) } else { stillWaiting = true }
    }

    private func afterSignIn(_ id: String) async {
        signedIn = true
        busy = true
        stillWaiting = false
        do {
            switch try await service.test(id) {
            case .ok(let n):
                waiting = false
                toolCount = n
                step = .tools
            // Signed in, so kept: the list shows why it is not working.
            case .failed(let m): error = m
            }
        } catch {
            self.error = ConnectionsSession.failureText(error)
        }
        busy = false
    }

    /// Done: the default policy and the review saved. The created id, or nil.
    func finish() async -> String? {
        guard let id = createdId else { return nil }
        let ok = await session.write { try await service.setDefaultPolicy(id, policy: policy) }
        return ok ? id : nil
    }

    /// Leaving mid sign-in: a server never signed in to is removed (a failed add leaves nothing).
    func abandon() {
        guard let id = createdId, step == .signIn, !signedIn else { return }
        service.cancelSignIn()
        Task { [service] in await service.discard(id) }
    }
}

// ---- connectors -----------------------------------------------------------------------------

@MainActor
@Observable
final class ConnectorsModel: ConnLoading {
    let session: ConnectionsSession
    private(set) var cards = ConnLoad<[ConnectorCard]>()
    private(set) var servers = ConnLoad<[ListMcpManagerConnectionsDataItem]>()
    private(set) var orgAdmin = false

    init(session: ConnectionsSession) { self.session = session }
    private var service: ConnectionsService { session.service }

    func start() async {
        orgAdmin = SwiftConnections.shared.rights(scopes: await service.scopes()).orgAdmin
        await read(\.cards, cached: service.cachedConnectors(), store: { [service] in service.storeConnectors($0) }, fresh: { try await service.connectors() })
        if orgAdmin {
            await read(\.servers, cached: service.cachedServers(org: true), store: { [service] in service.storeServers(org: true, $0) }, fresh: { try await service.servers(org: true) })
        }
    }
}

/// One connection of a connector and its accounts.
struct ConnectionAccounts: Identifiable {
    let connection: ListAppCatalogConnectionsDataValueItem
    let accounts: ConnLoad<[ListConnectionAccountsDataItem]>
    var id: String { connection.name }
}

@MainActor
@Observable
final class ConnectorModel: ConnLoading {
    let session: ConnectionsSession
    let app: String
    private(set) var connections = ConnLoad<[ConnectionAccounts]>()
    private(set) var card: ConnectorCard?
    private var busy = false

    init(session: ConnectionsSession, app: String) {
        self.session = session
        self.app = app
    }

    private var service: ConnectionsService { session.service }

    func start() async {
        card = service.cachedConnectors()?.value.first { $0.app == app }
        await read(\.connections, fresh: { [service, app] in
            var out: [ConnectionAccounts] = []
            for c in try await service.connections(app) {
                let accounts: ConnLoad<[ListConnectionAccountsDataItem]>
                do { accounts = .loaded(try await service.accounts(app, connection: c.name)) } catch { accounts = ConnLoad().failed(error) }
                out.append(ConnectionAccounts(connection: c, accounts: accounts))
            }
            return out
        })
    }

    /// A sign-in for this app came back: the accounts again.
    func onCompleted() async {
        guard let c = session.completion, case .connection(let a, _) = c.target, a == app, case .connected = c else { return }
        _ = session.take(c.target)
        await start()
    }

    func disconnect(_ account: ListConnectionAccountsDataItem) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        var refresh = false
        await session.write {
            switch try await service.disconnect(account.id) {
            case .removed: refresh = true
            case .refused(let m): session.notify(m)
            }
        }
        if refresh { await start() }
    }
}

/// One connection's connect form (web ConnectAppDialog). Secret fields stay in memory as
/// [SecretText]; the observable state never holds them.
@MainActor
@Observable
final class ConnectFormModel: ConnLoading {
    static let clientSecretField = "\u{0}clientSecret"

    let session: ConnectionsSession
    let app: String
    let connection: String
    private(set) var form = ConnLoad<ConnectForm>()
    var plain: [String: String] = [:]
    var vars: [String: String] = [:]
    var displayName = ""
    var clientId = ""
    private(set) var clientConfigured: Bool? = true
    var orgMode = false
    private(set) var canOrg = false
    private(set) var busy = false
    private(set) var waiting = false
    private(set) var error: String?

    @ObservationIgnored private var secrets: [String: SecretText] = [:]
    @ObservationIgnored private var clientSecret = SecretText.companion.EMPTY

    /// The ownership the opening page chose; nil: an organization account when allowed.
    private let orgPreset: Bool?
    /// A connected account whose stored settings (never a secret) start the form (Edit credentials).
    private let prefillFrom: String?
    /// The mailbox's address, the email Edit credentials opens with when nothing stored names one.
    private let prefillEmail: String?

    init(session: ConnectionsSession, app: String, connection: String, org: Bool? = nil, prefillFrom: String? = nil, prefillEmail: String? = nil) {
        self.session = session
        self.app = app
        self.connection = connection
        orgPreset = org
        self.prefillFrom = prefillFrom
        self.prefillEmail = prefillEmail
    }

    private var service: ConnectionsService { session.service }

    func start() async {
        canOrg = SwiftConnections.shared.rights(scopes: await service.scopes()).orgAccounts(app: app)
        orgMode = canOrg && (orgPreset ?? true)
        await read(\.form, fresh: { [service, app, connection] in
            guard let c = try await service.connections(app).first(where: { $0.name == connection }) else { throw ConnCallError.http(404) }
            return SwiftConnections.shared.connectForm(app: app, connection: c)
        })
        if let f = form.value, f.isOAuth {
            clientConfigured = (try? await service.oauthClientConfigured(app, connection: connection)) ?? true
        }
        if prefillFrom != nil || prefillEmail != nil, form.value != nil {
            // What the account stores (and its address) fills the form; what the person already typed wins.
            var stored: [String: String] = [:]
            if let id = prefillFrom { stored = await service.credentialSettings(id) }
            let start = MailAccountsSettings.shared.credentialsPrefill(stored: stored, address: prefillEmail)
            plain = start.merging(plain) { _, typed in typed }
        }
    }

    func setOrgMode(_ on: Bool) { orgMode = on && canOrg }

    /// A secret field changed ([clientSecretField] or a credential field name).
    func secret(_ field: String, _ value: String) {
        let v = SwiftConnections.shared.secret(text: value)
        if field == Self.clientSecretField { clientSecret = v } else { secrets[field] = v }
    }

    /// Connects. True when the account is connected (the screen closes).
    func submit() async -> Bool {
        guard let f = form.value else { return false }
        if !f.isOAuth {
            if let p = SwiftConnections.shared.credentialProblem(form: f, plain: plain, secrets: secrets) {
                switch onEnum(of: p) {
                case .missing(let m): session.notify(CNT.format("native.connections.fieldRequired", m.label))
                case .refused(let r): session.notify(r.message ?? r.label)
                }
                return false
            }
        } else {
            if let v = f.missingVar(vars: vars) {
                session.notify(CNT.format("native.connections.fieldRequired", v))
                return false
            }
            if clientConfigured == false, clientId.trimmingCharacters(in: .whitespaces).isEmpty || clientSecret.isBlank {
                session.notify(CNT.text("native.connections.clientRequired"))
                return false
            }
        }
        busy = true
        error = nil
        var connected = false
        var page: String?
        await session.write {
            let r = f.isOAuth
                ? try await service.connectWithOAuth(f, orgMode: orgMode, vars: vars, clientId: clientId, clientSecret: clientSecret)
                : try await service.connectWithCredentials(f, orgMode: orgMode, displayName: displayName, plain: plain, secrets: secrets)
            switch r {
            case .connected: connected = true
            case .signIn(let url):
                waiting = true
                page = url
            case .refused(let m): error = m
            }
        }
        busy = false
        if let page {
            if !(await session.openSignIn(page)) { session.notify(CNT.text("native.connections.noBrowser")) }
            return onCompleted()
        }
        return connected
    }

    /// The sign-in came back for this connection. True when connected (the screen closes).
    @discardableResult
    func onCompleted() -> Bool {
        guard let c = session.take(.connection(app: app, connection: connection)) else { return false }
        waiting = false
        switch c {
        case .connected: return true
        case .refused(_, let e): session.notify(CNT.format("kernel.mcpUi.callbackReason", e))
        case .failed(_, let m): error = m
        }
        return false
    }
}

// ---- AI models ------------------------------------------------------------------------------

@MainActor
@Observable
final class AiModelsModel: ConnLoading {
    let session: ConnectionsSession
    private(set) var models = ConnLoad<GetAiModelsData>()
    private(set) var transcription = ConnLoad<GetTranscriptionSettingsData>()
    private(set) var history = ConnLoad<GetHistorySettingsData>()
    /// The provider whose key form is open.
    private(set) var keyFor: String?
    private(set) var busy = false
    /// Whether the key field holds something (never the key itself).
    private(set) var keyTyped = false

    @ObservationIgnored private var typedKey = SecretText.companion.EMPTY
    @ObservationIgnored private var keys = ConnKeys()

    init(session: ConnectionsSession) { self.session = session }
    private var service: ConnectionsService { session.service }

    func start() async {
        await read(\.models, cached: service.cachedAiModels(), store: { [service] in service.storeAiModels($0) }, fresh: { try await service.aiModels() })
        await read(\.transcription, cached: service.cachedTranscription(), store: { [service] in service.storeTranscription($0) }, fresh: { try await service.transcription() })
        await read(\.history, cached: service.cachedHistory(), store: { [service] in service.storeHistory($0) }, fresh: { try await service.history() })
    }

    private func refresh() async {
        await read(\.models, store: { [service] in service.storeAiModels($0) }, fresh: { try await service.aiModels() })
    }

    private func change(fail: String, conflict: String, _ block: () async throws -> ConnAiChange) async {
        guard !busy else { return }
        busy = true
        await session.write {
            switch try await block() {
            case .done: break
            case .autoConflict: session.notify(CNT.text(conflict))
            case .failed(let m): session.notify(m.isEmpty ? CNT.text(fail) : m)
            }
        }
        busy = false
        await refresh()
    }

    func setAuto(_ key: String?) async {
        await change(fail: "kernel.aiModels.autoSaveFailed", conflict: "kernel.aiModels.autoNothingToRun") { try await service.setAuto(key) }
    }

    func setReasoning(_ level: CreateRoutineRequestAgentReasoningLevel?) async {
        await change(fail: "kernel.aiModels.reasoningSaveFailed", conflict: "kernel.aiModels.reasoningSaveFailed") { try await service.setDefaultReasoning(level) }
    }

    func setModel(_ key: String, on: Bool) async {
        await change(fail: "kernel.aiModels.toggleFailed", conflict: "kernel.aiModels.autoLocked") { try await service.setModel(key, on: on) }
    }

    func removeModel(_ key: String) async {
        await change(fail: "kernel.aiModels.removeFailed", conflict: "kernel.aiModels.autoLocked") { try await service.removeModel(key) }
    }

    func removeServer(_ id: String) async {
        await change(fail: "kernel.aiModels.removeFailed", conflict: "kernel.aiModels.autoLocked") { try await service.removeServer(id) }
    }

    func setBlockedHosts(_ hosts: [String]) async {
        await change(fail: "kernel.aiModels.blockedHostsSaveFailed", conflict: "kernel.aiModels.blockedHostsSaveFailed") { try await service.setBlockedHosts(hosts) }
    }

    func openKey(_ provider: String?) {
        typedKey = SecretText.companion.EMPTY
        keyTyped = false
        keyFor = provider
    }

    /// The key typed so far: kept as a SecretText, never in the observable state.
    func typeKey(_ value: String) {
        typedKey = SwiftConnections.shared.secret(text: value)
        keyTyped = !typedKey.isBlank
    }

    func saveKey(_ provider: String, label: String) async {
        guard !typedKey.isBlank, !busy else { return }
        busy = true
        await session.write {
            let key = keys.key("ai-key", for: provider)
            switch try await service.saveKey(provider, key: typedKey, idempotencyKey: key) {
            case .done:
                keys.answered("ai-key")
                typedKey = SecretText.companion.EMPTY
                keyTyped = false
                keyFor = nil
                session.notify(CNT.format("kernel.usage.keySaved", label))
            case .autoConflict: session.notify(CNT.text("kernel.usage.failedSaveKey"))
            case .failed(let m): session.notify(m.isEmpty ? CNT.text("kernel.usage.failedSaveKey") : m)
            }
        }
        busy = false
        await refresh()
    }

    func recheck(_ provider: String, label: String) async {
        guard !busy else { return }
        busy = true
        await session.write {
            switch try await service.recheckKey(provider) {
            case .done: session.notify(CNT.format("kernel.usage.keyRevalidated", label))
            case .failed(let m) where !m.isEmpty: session.notify(m)
            default: session.notify(CNT.text("kernel.aiModels.recheckFailed"))
            }
        }
        busy = false
        await refresh()
    }

    func removeKey(_ provider: String, label: String) async {
        guard !busy else { return }
        busy = true
        await session.write {
            switch try await service.removeKey(provider) {
            case .done: session.notify(CNT.format("kernel.usage.keyRemoved", label))
            case .autoConflict: session.notify(CNT.text("kernel.aiModels.keyRunsAuto"))
            case .failed: session.notify(CNT.text("kernel.usage.failedRemoveKey"))
            }
        }
        busy = false
        await refresh()
    }

    func setVoice(_ key: String) async {
        await session.write {
            let v = try await service.setTranscription(key)
            transcription = .loaded(v)
            service.storeTranscription(v)
            session.notify(CNT.text("kernel.aiModels.voiceSaved"))
        }
    }

    func setBudget(_ tokens: Int64?) async {
        await session.write {
            let v = try await service.setHistoryBudget(tokens)
            history = .loaded(v)
            service.storeHistory(v)
            session.notify(CNT.text("kernel.aiModels.historySaved"))
        }
    }

    func setWarm(_ on: Bool) async {
        await session.write {
            let v = try await service.setWarmCompaction(on)
            history = .loaded(v)
            service.storeHistory(v)
        }
    }
}

// ---- agent behavior -------------------------------------------------------------------------

@MainActor
@Observable
final class AgentBehaviorModel: ConnLoading {
    let session: ConnectionsSession
    private(set) var protection = ConnLoad<String>()
    private(set) var media = ConnLoad<GetMediaAnalysisSettingsData>()
    private(set) var saving = false
    @ObservationIgnored private var lastOn = ContentProtection.companion.STANDARD

    init(session: ConnectionsSession) { self.session = session }
    private var service: ConnectionsService { session.service }

    func start() async {
        await read(\.protection, cached: service.cachedProtection(), store: { [service] in service.storeProtection($0) }, fresh: { try await service.contentProtection() })
        if let v = protection.value, v != ContentProtection.companion.OFF { lastOn = v }
        await read(\.media, cached: service.cachedMedia(), store: { [service] in service.storeMedia($0) }, fresh: { try await service.mediaAnalysis() })
    }

    /// A refused save puts the switch back to the saved value (the charter's mustNever).
    func setProtection(_ on: Bool) async {
        guard let before = protection.value, !saving else { return }
        let next = ContentProtection(value: before).next(on: on, lastOn: lastOn)
        protection.value = next
        saving = true
        let ok = await session.write {
            try await service.setContentProtection(next)
            service.storeProtection(next)
        }
        saving = false
        if !ok {
            protection.value = before
            if !session.isOffline { session.notify(CNT.text("kernel.agentSafety.saveFailed")) }
        }
    }

    func flipMedia(_ surface: MediaSurface, _ kind: MediaKind) async {
        guard let before = media.value, !saving else { return }
        let next = SwiftConnections.shared.mediaFlipped(s: before, surface: surface, kind: kind)
        media.value = next
        saving = true
        let ok = await session.write {
            let saved = try await service.setMediaAnalysis(next)
            media = .loaded(saved)
            service.storeMedia(saved)
        }
        saving = false
        if !ok {
            media.value = before
            if !session.isOffline { session.notify(CNT.text("kernel.mediaAnalysisSaveFailed")) }
        }
    }
}
