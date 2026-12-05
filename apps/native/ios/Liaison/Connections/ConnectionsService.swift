// SPDX-License-Identifier: FSL-1.1-ALv2
import AuthenticationServices
import Foundation
import UIKit
@preconcurrency import LiaisonCore

/// Why a connections read has nothing to show: never drawn as an empty state (checklist 10).
enum ConnProblem: Equatable {
    case offline, noAccess, gone, failed

    static func of(_ error: Error) -> ConnProblem {
        let k = connError(error)
        if k is ApiError.Offline { return .offline }
        if let h = k as? ApiError.Http {
            if h.status == 401 || h.status == 403 { return .noAccess }
            if h.status == 404 { return .gone }
        }
        return .failed
    }
}

/// The Kotlin error behind a Swift error of a core call (the stand-in throws one too).
func connError(_ error: Error) -> KotlinThrowable {
    if let e = error as? ConnCallError { return e.cause }
    return kotlinError(error)
}

/// An error the stand-in server answers with (the server's shape: an [ApiError]).
struct ConnCallError: Error {
    let cause: KotlinThrowable

    static func http(_ status: Int32, code: String? = nil, message: String = "") -> ConnCallError {
        ConnCallError(cause: ApiError.Http(status: status, code: code, serverMessage: message, traceId: nil, workspaceDeletion: nil, details: [:]))
    }

    static let offline = ConnCallError(cause: ApiError.Offline(traceId: nil, cause: nil))
}

/// A read as a screen shows it: the value (fresh or a cached copy), loading, why it failed.
struct ConnLoad<T> {
    var value: T?
    var loading = true
    var stale = false
    var problem: ConnProblem?

    static func loaded(_ v: T) -> ConnLoad<T> { ConnLoad(value: v, loading: false) }

    /// After a failed read: the copy shown stays (stale), else the failure is shown.
    func failed(_ error: Error) -> ConnLoad<T> {
        ConnLoad(value: value, loading: false, stale: value != nil, problem: ConnProblem.of(error))
    }
}

/// A copy kept on the device, and whether it is older than the server's.
struct ConnCached<T> {
    let value: T
    let stale: Bool
}

/// What a provider sign-in signs in to (the core's [OAuthTarget], as a Swift value).
enum ConnTarget: Hashable {
    case connection(app: String, connection: String)
    case mcp(id: String)
}

/// What a handoff link did (the core's [OAuthCompletion] minus Ignored).
enum ConnCompletion: Equatable {
    case connected(ConnTarget)
    case refused(ConnTarget, error: String)
    case failed(ConnTarget, message: String)

    var target: ConnTarget {
        switch self {
        case .connected(let t), .refused(let t, _), .failed(let t, _): t
        }
    }
}

/// A removal: done (404 too), or refused in the server's words.
enum ConnRemoval: Equatable { case removed, refused(String) }

/// An MCP server add: ready (tools found), a sign-in page to open, or nothing kept.
enum ConnMcpAdd: Equatable {
    case ready(id: String, toolCount: Int)
    case signIn(id: String, url: String)
    case failed(String)
}

/// A server test: tools found, or the server's words.
enum ConnTest: Equatable { case ok(Int), failed(String) }

/// A connect: done, a sign-in page to open, or the server's words.
enum ConnConnect: Equatable {
    case connected
    case signIn(url: String)
    case refused(String)
}

/// An AI settings change: done, Auto's guard, or the server's words.
enum ConnAiChange: Equatable { case done, autoConflict, failed(String) }

/// The probe of an MCP server address: what signing in takes, or the server's words.
enum ConnProbe { case found(ProbeMcpServerData), refused(String) }

/// The connections and AI screens' calls: the core's [ConnectionsClient] (typed contract
/// routes, removals done on 404, keyed creates, secrets only into request bodies, PKCE
/// handoffs) and its offline copies ([ConnectionsCache], per server and person, wiped with the
/// session). Every rule is the core's; this only carries the calls to the screens (and lets
/// the debug builds answer from a stand-in).
/// What "Make private" answered: the items re-encrypted, or the server's words (empty: the generic failure).
enum ConnMakePrivate: Equatable {
    case converted(Int64)
    case refused(String)
}

/// "Reset mailbox": whether the emailed code (purpose `mailbox_reset`) went out.
enum ConnResetCode: Equatable {
    case sent
    case rateLimited
    case failed
}

/// "Reset mailbox" with the code: done, or the catalog key of why not (core MailResetProblem).
enum ConnMailReset: Equatable {
    case reset
    case refused(key: String)
}

@MainActor
protocol ConnectionsService: AnyObject {
    var origin: String { get }
    func scopes() async -> [String]

    // computers
    func computers() async throws -> [ComputerRow]
    func removeComputer(_ id: String) async throws -> ConnRemoval

    // MCP clients connected to Liaison
    func snippets() async throws -> ConnectSnippets
    func clients() async throws -> [ListMcpClientConnectionsDataItem]
    func revokeClient(_ id: String) async throws -> ConnRemoval

    // MCP servers
    func servers(org: Bool) async throws -> [ListMcpManagerConnectionsDataItem]
    func server(_ id: String) async throws -> ListMcpManagerConnectionsDataItem?
    func probe(_ url: String) async throws -> ConnProbe
    func add(_ draft: McpAddDraft, org: Bool, key: String) async throws -> ConnMcpAdd
    func discard(_ id: String) async
    func startServerSignIn(_ id: String) async throws -> String
    func cancelSignIn()
    func test(_ id: String) async throws -> ConnTest
    func tools(_ id: String) async throws -> [ListMcpManagerConnectionToolsDataItem]
    func setToolDecision(_ id: String, tool: String, decision: ListMcpManagerToolPoliciesDataItemOverrideDecision?) async throws
    func setDefaultPolicy(_ id: String, policy: ListMcpManagerConnectionsDataItemConnectionDefaultPolicy) async throws
    func setEnabled(_ id: String, on: Bool) async throws
    func deleteServer(_ id: String) async throws -> ConnRemoval
    func usage(_ id: String) async throws -> GetMcpManagerConnectionUsageData
    func audit(_ id: String) async throws -> [ListMcpManagerConnectionAuditDataItem]

    // connectors
    func connectors() async throws -> [ConnectorCard]
    func connections(_ app: String) async throws -> [ListAppCatalogConnectionsDataValueItem]
    func accounts(_ app: String, connection: String) async throws -> [ListConnectionAccountsDataItem]
    func connectWithCredentials(_ form: ConnectForm, orgMode: Bool, displayName: String, plain: [String: String], secrets: [String: SecretText]) async throws -> ConnConnect
    func connectWithOAuth(_ form: ConnectForm, orgMode: Bool, vars: [String: String], clientId: String, clientSecret: SecretText) async throws -> ConnConnect
    func oauthClientConfigured(_ app: String, connection: String) async throws -> Bool?
    func disconnect(_ accountId: String) async throws -> ConnRemoval

    // mail accounts (app-settings:mail:accounts): disconnect is [disconnect] of the row's connection
    func mailAccounts() async throws -> [ListMailAccountsDataItem]
    /// Sync Now / Retry Sync: nil when it started, else the server's words (may be empty).
    func syncMailAccount(_ id: String) async throws -> String?
    /// Whether private mailboxes are allowed and the person has a mailbox password (unknown: neither).
    func mailboxSecurity() async -> MailboxSecurity
    /// "Turn on this mailbox": nil when armed, else the server's words (empty: the generic failure).
    func setUpMailbox() async throws -> String?
    /// "Make private" / "Finish making private".
    func makeMailboxPrivate(_ id: String) async throws -> ConnMakePrivate
    /// "Manage access" of an organization mailbox: everyone, with their access.
    func mailboxAccess(_ mailboxId: String) async throws -> [MailboxAccessRow]
    /// Grants or revokes the mailbox to one person; their row after it.
    func setMailboxAccess(userId: String, mailboxId: String, on: Bool) async throws -> MailboxAccessRow
    /// "Reset mailbox" of a stopped personal mailbox: the emailed code.
    func requestMailResetCode() async -> ConnResetCode
    /// The reset with the emailed code (core MailAccountsClient.reset).
    func resetMailbox(code: String) async -> ConnMailReset
    /// "Edit credentials": the account's stored non-secret settings, to start the form from (empty on any failure).
    func credentialSettings(_ connectionId: String) async -> [String: String]

    /// Redeems a `liaison://oauth-complete` link when this session waits for it (nil: ignored).
    func completeOAuth(_ link: String) async -> ConnCompletion?

    // AI models
    func aiModels() async throws -> GetAiModelsData
    func setAuto(_ key: String?) async throws -> ConnAiChange
    func setDefaultReasoning(_ level: CreateRoutineRequestAgentReasoningLevel?) async throws -> ConnAiChange
    func setModel(_ key: String, on: Bool) async throws -> ConnAiChange
    func removeModel(_ key: String) async throws -> ConnAiChange
    func setBlockedHosts(_ hosts: [String]) async throws -> ConnAiChange
    func saveKey(_ provider: String, key: SecretText, idempotencyKey: String) async throws -> ConnAiChange
    func recheckKey(_ provider: String) async throws -> ConnAiChange
    func removeKey(_ provider: String) async throws -> ConnAiChange
    func removeServer(_ id: String) async throws -> ConnAiChange
    func transcription() async throws -> GetTranscriptionSettingsData
    func setTranscription(_ key: String) async throws -> GetTranscriptionSettingsData
    func history() async throws -> GetHistorySettingsData
    func setHistoryBudget(_ tokens: Int64?) async throws -> GetHistorySettingsData
    func setWarmCompaction(_ on: Bool) async throws -> GetHistorySettingsData

    // agent behavior
    func contentProtection() async throws -> String
    func setContentProtection(_ value: String) async throws
    func mediaAnalysis() async throws -> GetMediaAnalysisSettingsData
    func setMediaAnalysis(_ s: GetMediaAnalysisSettingsData) async throws -> GetMediaAnalysisSettingsData

    // offline copies (what the server answered; it never answers a secret)
    func cachedComputers() -> ConnCached<[ComputerRow]>?
    func storeComputers(_ v: [ComputerRow])
    func cachedClients() -> ConnCached<[ListMcpClientConnectionsDataItem]>?
    func storeClients(_ v: [ListMcpClientConnectionsDataItem])
    func cachedServers(org: Bool) -> ConnCached<[ListMcpManagerConnectionsDataItem]>?
    func storeServers(org: Bool, _ v: [ListMcpManagerConnectionsDataItem])
    func cachedConnectors() -> ConnCached<[ConnectorCard]>?
    func storeConnectors(_ v: [ConnectorCard])
    func cachedAiModels() -> ConnCached<GetAiModelsData>?
    func storeAiModels(_ v: GetAiModelsData)
    func cachedTranscription() -> ConnCached<GetTranscriptionSettingsData>?
    func storeTranscription(_ v: GetTranscriptionSettingsData)
    func cachedHistory() -> ConnCached<GetHistorySettingsData>?
    func storeHistory(_ v: GetHistorySettingsData)
    func cachedMedia() -> ConnCached<GetMediaAnalysisSettingsData>?
    func storeMedia(_ v: GetMediaAnalysisSettingsData)
    func cachedProtection() -> ConnCached<String>?
    func storeProtection(_ v: String)
}

/// The connections screens on the server (the core's session-wide [ConnectionsClient]).
@MainActor
final class LiveConnectionsService: ConnectionsService {
    private let connection: ServerConnection
    private let client: ConnectionsClient

    init(connection: ServerConnection) {
        self.connection = connection
        // The session's one client: a sign-in started on a screen survives leaving it.
        client = ConnectionsClient.companion.forSession(api: connection.api)
    }

    var origin: String { client.origin }

    func scopes() async -> [String] { (try? await connection.api.grantedScopes()) ?? [] }

    private var cache: ConnectionsCache? {
        guard let store = connection.cache, let scope = connection.sessionScope.value else { return nil }
        return ConnectionsCache(cache: store, scope: scope)
    }

    private static func removal(_ r: any RemoveOutcome) -> ConnRemoval {
        switch onEnum(of: r) {
        case .removed: .removed
        case .refused(let x): .refused(x.message)
        }
    }

    private static func ai(_ r: any AiChange) -> ConnAiChange {
        switch onEnum(of: r) {
        case .done: .done
        case .autoConflict: .autoConflict
        case .failed(let f): .failed(f.message)
        }
    }

    private static func connect(_ r: any ConnectOutcome) -> ConnConnect {
        switch onEnum(of: r) {
        case .connected: .connected
        case .signIn(let s): .signIn(url: s.url)
        case .refused(let x): .refused(x.message)
        }
    }

    private static func target(_ t: any OAuthTarget) -> ConnTarget {
        switch onEnum(of: t) {
        case .connection(let c): .connection(app: c.app, connection: c.connection)
        case .mcpServer(let m): .mcp(id: m.id)
        }
    }

    // ---- computers -------------------------------------------------------------------------

    func computers() async throws -> [ComputerRow] { try await client.computers() }
    func removeComputer(_ id: String) async throws -> ConnRemoval { Self.removal(try await client.removeComputer(id: id)) }

    // ---- MCP clients -----------------------------------------------------------------------

    func snippets() async throws -> ConnectSnippets { try await client.snippets() }
    func clients() async throws -> [ListMcpClientConnectionsDataItem] { try await client.clients() }
    func revokeClient(_ id: String) async throws -> ConnRemoval { Self.removal(try await client.revokeClient(id: id)) }

    // ---- MCP servers -----------------------------------------------------------------------

    private func ownership(_ org: Bool) -> ListMcpManagerConnectionsDataItemOwnershipScope {
        org ? SwiftConnections.shared.organization() : SwiftConnections.shared.personal()
    }

    func servers(org: Bool) async throws -> [ListMcpManagerConnectionsDataItem] { try await client.servers(ownership: ownership(org)) }
    func server(_ id: String) async throws -> ListMcpManagerConnectionsDataItem? { try await client.server(id: id) }

    func probe(_ url: String) async throws -> ConnProbe {
        let a = try await SwiftConnectionsCalls.shared.probe(client: client, url: url)
        if let d = a.data { return .found(d) }
        return .refused(a.message ?? "")
    }

    func add(_ draft: McpAddDraft, org: Bool, key: String) async throws -> ConnMcpAdd {
        // A Kotlin value handed once to the core's call (never touched again here).
        nonisolated(unsafe) let d = draft
        let r = try await client.add(draft: d, ownership: ownership(org), idempotencyKey: key)
        switch onEnum(of: r) {
        case .ready(let x): return .ready(id: x.id, toolCount: Int(x.toolCount))
        case .signIn(let x): return .signIn(id: x.id, url: x.authorizationUrl)
        case .failed(let x): return .failed(x.message)
        }
    }

    func discard(_ id: String) async { try? await client.discard(id: id) }
    func startServerSignIn(_ id: String) async throws -> String {
        let started = try await client.startServerSignIn(id: id)
        return (started.first as? String) ?? ""
    }
    func cancelSignIn() { client.handoffs.cancel() }

    func test(_ id: String) async throws -> ConnTest {
        switch onEnum(of: try await client.test(id: id)) {
        case .ok(let o): .ok(Int(o.toolCount))
        case .failed(let f): .failed(f.message)
        }
    }

    func tools(_ id: String) async throws -> [ListMcpManagerConnectionToolsDataItem] { try await client.tools(id: id) }
    func setToolDecision(_ id: String, tool: String, decision: ListMcpManagerToolPoliciesDataItemOverrideDecision?) async throws {
        try await client.setToolDecision(id: id, tool: tool, decision: decision)
    }
    func setDefaultPolicy(_ id: String, policy: ListMcpManagerConnectionsDataItemConnectionDefaultPolicy) async throws {
        try await client.setDefaultPolicy(id: id, policy: policy, reviewed: true)
    }
    func setEnabled(_ id: String, on: Bool) async throws { try await client.setEnabled(id: id, enabled: on) }
    func deleteServer(_ id: String) async throws -> ConnRemoval { Self.removal(try await client.deleteServer(id: id)) }
    func usage(_ id: String) async throws -> GetMcpManagerConnectionUsageData { try await client.usage(id: id) }
    func audit(_ id: String) async throws -> [ListMcpManagerConnectionAuditDataItem] { try await client.audit(id: id) }

    // ---- connectors ------------------------------------------------------------------------

    func connectors() async throws -> [ConnectorCard] { try await client.connectors() }
    func connections(_ app: String) async throws -> [ListAppCatalogConnectionsDataValueItem] { try await client.connections(app: app) }
    func accounts(_ app: String, connection: String) async throws -> [ListConnectionAccountsDataItem] {
        try await client.accounts(app: app, connection: connection)
    }

    func connectWithCredentials(_ form: ConnectForm, orgMode: Bool, displayName: String, plain: [String: String], secrets: [String: SecretText]) async throws -> ConnConnect {
        nonisolated(unsafe) let f = form
        nonisolated(unsafe) let s = secrets
        return Self.connect(try await client.connectWithCredentials(form: f, orgMode: orgMode, displayName: displayName, plain: plain, secrets: s))
    }

    func connectWithOAuth(_ form: ConnectForm, orgMode: Bool, vars: [String: String], clientId: String, clientSecret: SecretText) async throws -> ConnConnect {
        nonisolated(unsafe) let f = form
        nonisolated(unsafe) let cs = clientSecret
        return Self.connect(try await client.connectWithOAuth(form: f, orgMode: orgMode, vars: vars, clientId: clientId, clientSecret: cs))
    }

    func oauthClientConfigured(_ app: String, connection: String) async throws -> Bool? {
        try await client.oauthClientConfigured(app: app, connection: connection)?.boolValue
    }

    func disconnect(_ accountId: String) async throws -> ConnRemoval { Self.removal(try await client.disconnect(accountId: accountId)) }

    func mailAccounts() async throws -> [ListMailAccountsDataItem] { try await MailAccountsClient(api: connection.api).accounts() }

    func syncMailAccount(_ id: String) async throws -> String? {
        switch onEnum(of: try await MailAccountsClient(api: connection.api).sync(id: id)) {
        case .started: nil
        case .refused(let r): r.message
        }
    }

    func mailboxSecurity() async -> MailboxSecurity {
        (try? await MailAccountsClient(api: connection.api).security()) ?? MailboxSecurity.companion.UNKNOWN
    }

    func setUpMailbox() async throws -> String? {
        switch onEnum(of: try await MailAccountsClient(api: connection.api).setUp()) {
        case .turnedOn: nil
        case .needsMailboxPassword: ""
        case .refused(let r): r.message
        }
    }

    func makeMailboxPrivate(_ id: String) async throws -> ConnMakePrivate {
        switch onEnum(of: try await MailAccountsClient(api: connection.api).makePrivate(id: id)) {
        case .converted(let c): .converted(c.items)
        case .needsMailboxPassword: .refused("")
        case .refused(let r): .refused(r.message)
        }
    }

    func requestMailResetCode() async -> ConnResetCode {
        guard let sent = try? await MailAccountsClient(api: connection.api).requestResetCode() else { return .failed }
        return switch onEnum(of: sent) {
        case .sent: .sent
        case .rateLimited: .rateLimited
        }
    }

    func resetMailbox(code: String) async -> ConnMailReset {
        guard let r = try? await MailAccountsClient(api: connection.api).reset(code: code) else {
            return .refused(key: MailResetProblem.network.key)
        }
        return switch onEnum(of: r) {
        case .reset: .reset
        case .refused(let x): .refused(key: x.problem.key)
        }
    }

    func credentialSettings(_ connectionId: String) async -> [String: String] {
        (try? await MailAccountsClient(api: connection.api).credentialSettings(connectionId: connectionId)) ?? [:]
    }

    private lazy var access = MailboxAccessClient(api: connection.api)

    func mailboxAccess(_ mailboxId: String) async throws -> [MailboxAccessRow] { try await access.people(mailboxId: mailboxId) }

    func setMailboxAccess(userId: String, mailboxId: String, on: Bool) async throws -> MailboxAccessRow {
        try await access.set(userId: userId, mailboxId: mailboxId, on: on)
    }

    func completeOAuth(_ link: String) async -> ConnCompletion? {
        guard let c = try? await client.completeOAuth(link: link) else { return nil }
        let done: ConnCompletion?
        switch onEnum(of: c) {
        case .connected(let x): done = .connected(Self.target(x.target))
        case .refused(let x): done = .refused(Self.target(x.target), error: x.error)
        case .failed(let x): done = .failed(Self.target(x.target), message: x.message)
        case .ignored: done = nil
        }
        // The session shows it once: the core's `completed` does not hand it out again.
        client.consumed(completion: c)
        return done
    }

    // ---- AI models -------------------------------------------------------------------------

    func aiModels() async throws -> GetAiModelsData { try await client.aiModels() }
    func setAuto(_ key: String?) async throws -> ConnAiChange { Self.ai(try await client.setAuto(key: key)) }
    func setDefaultReasoning(_ level: CreateRoutineRequestAgentReasoningLevel?) async throws -> ConnAiChange {
        Self.ai(try await client.setDefaultReasoning(level: level))
    }
    func setModel(_ key: String, on: Bool) async throws -> ConnAiChange { Self.ai(try await client.setModel(key: key, on: on)) }
    func removeModel(_ key: String) async throws -> ConnAiChange { Self.ai(try await client.removeModel(key: key)) }
    func setBlockedHosts(_ hosts: [String]) async throws -> ConnAiChange { Self.ai(try await client.setBlockedHosts(hosts: hosts)) }
    func saveKey(_ provider: String, key: SecretText, idempotencyKey: String) async throws -> ConnAiChange {
        nonisolated(unsafe) let k = key
        return Self.ai(try await client.saveKey(provider: provider, key: k, idempotencyKey: idempotencyKey))
    }
    func recheckKey(_ provider: String) async throws -> ConnAiChange { Self.ai(try await client.recheckKey(provider: provider)) }
    func removeKey(_ provider: String) async throws -> ConnAiChange { Self.ai(try await client.removeKey(provider: provider)) }
    func removeServer(_ id: String) async throws -> ConnAiChange { Self.ai(try await client.removeServer(id: id)) }
    func transcription() async throws -> GetTranscriptionSettingsData { try await client.transcription() }
    func setTranscription(_ key: String) async throws -> GetTranscriptionSettingsData { try await client.setTranscription(key: key) }
    func history() async throws -> GetHistorySettingsData { try await client.history() }
    func setHistoryBudget(_ tokens: Int64?) async throws -> GetHistorySettingsData {
        try await client.setHistoryBudget(tokens: tokens.map { KotlinLong(value: $0) })
    }
    func setWarmCompaction(_ on: Bool) async throws -> GetHistorySettingsData { try await client.setWarmCompaction(on: on) }

    // ---- agent behavior --------------------------------------------------------------------

    func contentProtection() async throws -> String { try await client.contentProtection().value }
    func setContentProtection(_ value: String) async throws { try await client.setContentProtection(value: value) }
    func mediaAnalysis() async throws -> GetMediaAnalysisSettingsData { try await client.mediaAnalysis() }
    func setMediaAnalysis(_ s: GetMediaAnalysisSettingsData) async throws -> GetMediaAnalysisSettingsData {
        try await client.setMediaAnalysis(s: s)
    }

    // ---- offline copies --------------------------------------------------------------------

    private func copy<T, U: AnyObject>(_ c: CachedRead<U>?) -> ConnCached<T>? {
        guard let c, let v = c.value as? T else { return nil }
        return ConnCached(value: v, stale: c.stale)
    }

    private func own(_ org: Bool) -> String { org ? "org" : "personal" }

    func cachedComputers() -> ConnCached<[ComputerRow]>? { copy(cache?.computers()) }
    func storeComputers(_ v: [ComputerRow]) { cache?.putComputers(v: v) }
    func cachedClients() -> ConnCached<[ListMcpClientConnectionsDataItem]>? { copy(cache?.clients()) }
    func storeClients(_ v: [ListMcpClientConnectionsDataItem]) { cache?.putClients(v: v) }
    func cachedServers(org: Bool) -> ConnCached<[ListMcpManagerConnectionsDataItem]>? { copy(cache?.servers(ownership: own(org))) }
    func storeServers(org: Bool, _ v: [ListMcpManagerConnectionsDataItem]) { cache?.putServers(ownership: own(org), v: v) }
    func cachedConnectors() -> ConnCached<[ConnectorCard]>? { copy(cache?.connectors()) }
    func storeConnectors(_ v: [ConnectorCard]) { cache?.putConnectors(v: v) }
    func cachedAiModels() -> ConnCached<GetAiModelsData>? { copy(cache?.aiModels()) }
    func storeAiModels(_ v: GetAiModelsData) { cache?.putAiModels(v: v) }
    func cachedTranscription() -> ConnCached<GetTranscriptionSettingsData>? { copy(cache?.transcription()) }
    func storeTranscription(_ v: GetTranscriptionSettingsData) { cache?.putTranscription(v: v) }
    func cachedHistory() -> ConnCached<GetHistorySettingsData>? { copy(cache?.history()) }
    func storeHistory(_ v: GetHistorySettingsData) { cache?.putHistory(v: v) }
    func cachedMedia() -> ConnCached<GetMediaAnalysisSettingsData>? { copy(cache?.media()) }
    func storeMedia(_ v: GetMediaAnalysisSettingsData) { cache?.putMedia(v: v) }
    func cachedProtection() -> ConnCached<String>? { copy(cache?.protection()) }
    func storeProtection(_ v: String) { cache?.putProtection(v: v) }
}

/// The provider's sign-in page, in the system's authentication session (D15: never an
/// embedded web view). Its `liaison://oauth-complete` return is the session's answer.
@MainActor
protocol ConnBrowser: AnyObject {
    /// Opens [url]; the handoff link it ended on, or nil (closed, or it could not open).
    func signIn(_ url: String) async -> String?
}

@MainActor
final class SystemConnBrowser: NSObject, ConnBrowser, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?

    func signIn(_ url: String) async -> String? {
        guard let page = URL(string: url), page.scheme == "https" || page.scheme == "http" else { return nil }
        let link: String? = await withCheckedContinuation { continuation in
            let once = ResumeOnce(continuation)
            let s = ASWebAuthenticationSession(url: page, callback: .customScheme("liaison")) { callback, _ in
                once.resume(callback?.absoluteString)
            }
            s.presentationContextProvider = self
            session = s
            if !s.start() { once.resume(nil) }
        }
        session = nil
        return link
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        if let key = scenes.flatMap(\.windows).first(where: \.isKeyWindow) { return key }
        if let scene = scenes.first { return ASPresentationAnchor(windowScene: scene) }
        return ASPresentationAnchor()
    }
}
