// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
@preconcurrency import LiaisonCore

/// Connections answers in the server's shapes (decoded by the contract, never hand-built where
/// the contract has a type), for the stand-in server of the debug builds and the tests. Sample
/// data only: not catalog copy.
enum ConnFixtures {
    static let mac = "n0000000-0000-4000-8000-000000000001"
    static let laptop = "n0000000-0000-4000-8000-000000000002"
    static let client = "mc000000-0000-4000-8000-000000000001"
    static let linear = "ms000000-0000-4000-8000-000000000001"
    static let orgServer = "ms000000-0000-4000-8000-000000000002"
    static let gitlabAccount = "ca000000-0000-4000-8000-000000000001"

    static func server(_ id: String, _ name: String, scope: String, status: String, disabled: Bool = false, flavor: String = "bearer") -> String {
        #"{"id":"\#(id)","slug":"\#(name.lowercased())","displayName":"\#(name)","transport":"http","ownershipScope":"\#(scope)","managedBy":"ui","agentVisibility":"discoverable","exposeViaGateway":false,"connectionDefaultPolicy":"gate_writes","rateCapPerMinute":null,"disabled":\#(disabled),"status":"\#(status)","toolCount":3,"accessMode":"everyone","authFlavor":"\#(flavor)","createdAt":"2026-11-01T00:00:00Z","createdBy":"u1","customHeaderNames":["X-Team"],"orgId":"o1","secretsUnreadable":false,"updatedAt":"2026-11-01T00:00:00Z","httpUrl":"https://mcp.\#(name.lowercased()).example.com/mcp"}"#
    }

    static let toolsJSON = #"[{"name":"list_issues","description":"List the team's issues","readOnly":true,"effectiveDecision":"auto","source":"default"},{"name":"create_issue","description":"Create an issue","readOnly":false,"effectiveDecision":"gate","source":"default"},{"name":"delete_issue","description":"Delete an issue","readOnly":false,"effectiveDecision":"deny","source":"override"}]"#
    static let usageJSON = #"{"bytesIn":1200,"bytesOut":5400,"calls":42,"errors":1,"p95LatencyMs":380,"topTools":[{"toolName":"list_issues","calls":30},{"toolName":"create_issue","calls":12}],"windowMs":86400000}"#
    static let auditJSON = #"[{"id":"au1","action":"mcp.connection.created","actorType":"user","changes":{},"metadata":{},"orgId":"o1","timestamp":"2026-12-01T09:00:00Z"}]"#
    static let clientsJSON = #"[{"id":"\#(client)","label":"Claude Code","createdAt":"2026-11-20T09:00:00Z","lastUsedAt":"2026-12-01T08:00:00Z"}]"#

    static func probeJSON(_ mode: String) -> String {
        #"{"mode":"\#(mode)","callbackUrl":"https://liaison.example.com/api/mcp-manager/oauth/callback","resource":"https://mcp.example.com/mcp","scopes":[],"requiresClientSecret":false,"issuer":null}"#
    }

    /// Mail accounts: a synced personal Gmail, a personal one needing re-authorization, the team's shared inbox.
    static let stoppedMailJSON = #"{"id":"ma000000-0000-4000-8000-000000000004","emailAddress":"ada.private@acme.example","ownerType":"user","provider":"imap","syncStatus":"idle","unreadCount":0,"messagesSynced":12,"allowedImageSenderDomains":[],"encryptionState":"blocked","connectedAccountId":"ca000000-0000-4000-8000-000000000004"},{"id":"ma000000-0000-4000-8000-000000000005","emailAddress":"sales@acme.example","ownerType":"org","provider":"imap","syncStatus":"error","lastSyncError":"auth failed","unreadCount":0,"messagesSynced":0,"allowedImageSenderDomains":[],"encryptionState":"managed","connectedAccountId":"ca000000-0000-4000-8000-000000000005"}"#
    static let mailAccountsJSON = #"[{"id":"ma000000-0000-4000-8000-000000000001","emailAddress":"ada@acme.example","ownerType":"user","provider":"gmail","syncStatus":"idle","unreadCount":3,"messagesSynced":120,"allowedImageSenderDomains":[],"encryptionState":"managed","connectedAccountId":"ca000000-0000-4000-8000-000000000001","lastSyncAt":"2026-12-05T09:00:00Z"},{"id":"ma000000-0000-4000-8000-000000000002","emailAddress":"ada.old@acme.example","ownerType":"user","provider":"gmail","syncStatus":"error","lastSyncError":"invalid_grant","unreadCount":0,"messagesSynced":0,"allowedImageSenderDomains":[],"encryptionState":"managed","connectedAccountId":"ca000000-0000-4000-8000-000000000002","connectionHealth":{"status":"needs_reconnect","reason":"missing_scopes"}},{"id":"ma000000-0000-4000-8000-000000000003","emailAddress":"support@acme.example","ownerType":"org","provider":"imap","syncStatus":"idle","unreadCount":5,"messagesSynced":40,"allowedImageSenderDomains":[],"encryptionState":"managed","connectedAccountId":"ca000000-0000-4000-8000-000000000003","lastSyncAt":"2026-12-05T08:30:00Z"}]"#
    static let gitlabConnectionsJSON = #"[{"name":"api","purpose":"Read projects, issues and merge requests","type":"credentials","optional":false,"adminScope":"gitlab:accounts:admin","accounts":{"active":1,"error":0},"credentialFields":[{"name":"baseUrl","label":"Base URL","type":"text","readable":true,"required":true},{"name":"token","label":"Access token","type":"password","required":true}],"templateVars":[]}]"#
    static let driveConnectionsJSON = #"[{"name":"google","purpose":"Read and import Drive files","type":"oauth2","optional":false,"adminScope":"google-drive:accounts:admin","accounts":{"active":0,"error":0},"credentialFields":[],"templateVars":[]}]"#
    static let gitlabAccountsJSON = #"[{"id":"\#(gitlabAccount)","identifier":"gitlab.example.com","label":"Team GitLab","status":"active","connectedAt":"2026-11-01T00:00:00Z","connectedByName":"Ada Lovelace","hasRefreshToken":false,"isMine":true,"ownerType":"org","updatedAt":"2026-11-01T00:00:00Z"}]"#

    static let aiModelsJSON = #"{"auto":{"modelKey":"anthropic:claude-y","resolvedKey":"anthropic:claude-y"},"blockedHosts":{"defaultHosts":["metadata.google.internal"],"hosts":["metadata.google.internal"],"isDefault":true},"defaultReasoningLevel":null,"demoLocked":false,"providers":[{"provider":"anthropic","label":"Anthropic","keySet":true,"maskedHint":"…abcd","usable":true},{"provider":"openai","label":"OpenAI","keySet":false,"usable":false}],"servers":[{"id":"s1","name":"Lab box","baseURL":"http://10.0.0.2:11434/v1","keySet":false,"addedAt":"2026-11-01T00:00:00Z"}],"models":[{"key":"anthropic:claude-y","displayName":"Claude Y","provider":"anthropic","providerLabel":"Anthropic","enabled":true,"available":true,"native":true,"tools":true,"contextWindow":200000,"inputCostPerM":"3.00","outputCostPerM":"15.00","reasoning":{"allowedLevels":["off","low","high"],"defaultLevel":"high"}},{"key":"anthropic:claude-s","displayName":"Claude S","provider":"anthropic","providerLabel":"Anthropic","enabled":true,"available":true,"native":true,"tools":true,"contextWindow":200000,"inputCostPerM":"0.80","outputCostPerM":"4.00","reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}},{"key":"openai:gpt-x","displayName":"GPT X","provider":"openai","providerLabel":"OpenAI","enabled":true,"available":false,"native":true,"tools":true,"contextWindow":1000000,"reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}},{"key":"custom:s1:llama","displayName":"llama","provider":"custom","providerLabel":"Custom","enabled":false,"available":true,"native":false,"tools":false,"contextWindow":8192,"reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}}]}"#
    static let transcriptionJSON = #"{"available":[{"key":"openai:whisper","label":"Whisper","provider":"openai"},{"key":"local:fast","label":"On-device","provider":"local"}],"current":null,"default":"openai:whisper"}"#
    static func historyJSON(budget: Int64?, warm: Bool) -> String {
        #"{"budgetTokens":\#(budget.map(String.init) ?? "null"),"defaultBudgetTokens":60000,"maxBudgetTokens":200000,"minBudgetTokens":10000,"warmCompaction":\#(warm)}"#
    }
    static func mediaJSON(_ m: (Bool, Bool), _ t: (Bool, Bool)) -> String {
        #"{"mail":{"image":\#(m.0),"video":\#(m.1)},"tickets":{"image":\#(t.0),"video":\#(t.1)}}"#
    }
}

/// Stands in for the system browser: the sign-in "comes back" at once with a handoff link.
@MainActor
final class StubConnBrowser: ConnBrowser {
    private(set) var opened: [String] = []
    func signIn(_ url: String) async -> String? {
        opened.append(url)
        return "liaison://oauth-complete?code=stub&state=stub"
    }
}

/// The stand-in connections server: a small workspace whose writes stick for the session.
/// `-LiaisonStubAdminMember` signs in a member (no AI models, no agent behavior).
@MainActor
final class StubConnectionsService: ConnectionsService {
    var member = ProcessInfo.processInfo.arguments.contains("-LiaisonStubAdminMember")
    var offlineReads = false
    var failNext: ConnCallError?
    private(set) var calls: [String] = []
    /// What each write "sent" (the request body as the core would build it): secrets included.
    private(set) var sent: [String] = []

    var computerRows: [ComputerRow] = [
        ComputerRow(
            id: ConnFixtures.mac, name: "Studio Mac", os: "macos", presence: PresenceOnline.shared, running: 2, waiting: 1,
            folders: ["Clients", "Design"], agents: [ComputerAgent(agentId: "a1", name: "Support", level: "standard")], enabled: true, appVersion: "2.0.0"),
        ComputerRow(
            id: ConnFixtures.laptop, name: "Travel laptop", os: "macos", presence: PresenceLastSeen(at: "2026-11-28T09:00:00Z"), running: 0, waiting: 0,
            folders: [], agents: [], enabled: true, appVersion: "2.0.0"),
    ]
    var clientRows: [String] = [String(ConnFixtures.clientsJSON.dropFirst().dropLast())]
    var serverRows: [String] = [
        ConnFixtures.server(ConnFixtures.linear, "Linear", scope: "personal", status: "connected"),
        ConnFixtures.server(ConnFixtures.orgServer, "Jira", scope: "org", status: "needs_reauth", flavor: "oauth_dcr"),
    ]
    var gitlabAccounts = ConnFixtures.gitlabAccountsJSON
    var models = ConnFixtures.aiModelsJSON
    var budget: Int64?
    var warm = true
    var mail = (true, false)
    var tickets = (true, true)
    var protection = "standard"
    var voice: String?
    private var pending: ConnTarget?
    private var created = 0

    var origin: String { "https://acme.liaison.sh" }

    func scopes() async -> [String] {
        let base = ["mcp_manager:personal_connection:write", "gitlab:settings:admin"]
        return member ? base : base + ["kernel:org:admin", "gitlab:accounts:admin", "mail:accounts:admin"]
    }

    private func call(_ name: String) throws {
        calls.append(name)
        if let f = failNext {
            failNext = nil
            throw f
        }
    }

    private func read(_ name: String) throws {
        if offlineReads { throw ConnCallError.offline }
        try call(name)
    }

    // ---- computers -------------------------------------------------------------------------

    func computers() async throws -> [ComputerRow] {
        try read("computers")
        return computerRows
    }

    func removeComputer(_ id: String) async throws -> ConnRemoval {
        try call("removeComputer:\(id)")
        computerRows.removeAll { $0.id == id }
        return .removed
    }

    // ---- MCP clients and servers -----------------------------------------------------------

    func snippets() async throws -> ConnectSnippets {
        try read("snippets")
        return SwiftConnections.shared.snippets(baseUrl: origin)
    }

    func clients() async throws -> [ListMcpClientConnectionsDataItem] {
        try read("clients")
        return SwiftConnectionsJson.shared.clients(json: "[" + clientRows.joined(separator: ",") + "]")
    }

    func revokeClient(_ id: String) async throws -> ConnRemoval {
        try call("revokeClient:\(id)")
        clientRows.removeAll { $0.contains(id) }
        return .removed
    }

    private var allServers: [ListMcpManagerConnectionsDataItem] { SwiftConnectionsJson.shared.servers(json: "[" + serverRows.joined(separator: ",") + "]") }

    func servers(org: Bool) async throws -> [ListMcpManagerConnectionsDataItem] {
        try read("servers:\(org)")
        let want = org ? SwiftConnections.shared.organization() : SwiftConnections.shared.personal()
        return allServers.filter { $0.ownershipScope == want }
    }

    func server(_ id: String) async throws -> ListMcpManagerConnectionsDataItem? {
        try read("server:\(id)")
        return allServers.first { $0.id == id }
    }

    func probe(_ url: String) async throws -> ConnProbe {
        try call("probe")
        if url.contains("refuse") { return .refused("This address does not answer as an MCP server.") }
        return .found(SwiftConnectionsJson.shared.probe(json: ConnFixtures.probeJSON(url.contains("oauth") ? "dcr" : "bearer")))
    }

    func add(_ draft: McpAddDraft, org: Bool, key: String) async throws -> ConnMcpAdd {
        try call("add:\(key)")
        // What the core puts in the create request (the stand-in keeps it to check what was sent).
        sent.append("mcp:\(draft.url)")
        created += 1
        let id = "ms000000-0000-4000-8000-00000000010\(created)"
        let name = draft.name.isEmpty ? SwiftConnections.shared.suggestedName(url: draft.url) : draft.name
        let oauth = draft.signIn.isOAuth
        serverRows.append(ConnFixtures.server(id, name, scope: org ? "org" : "personal", status: oauth ? "oauth_pending" : "connected", flavor: oauth ? "oauth_dcr" : "bearer"))
        if oauth {
            pending = .mcp(id: id)
            return .signIn(id: id, url: "https://mcp.example.com/authorize")
        }
        return .ready(id: id, toolCount: 3)
    }

    func discard(_ id: String) async {
        calls.append("discard:\(id)")
        serverRows.removeAll { $0.contains(id) }
    }

    func startServerSignIn(_ id: String) async throws -> String {
        try call("signIn:\(id)")
        pending = .mcp(id: id)
        return "https://mcp.example.com/authorize"
    }

    func cancelSignIn() { pending = nil }

    func test(_ id: String) async throws -> ConnTest {
        try call("test:\(id)")
        return .ok(3)
    }

    func tools(_ id: String) async throws -> [ListMcpManagerConnectionToolsDataItem] {
        try read("tools:\(id)")
        return SwiftConnectionsJson.shared.tools(json: ConnFixtures.toolsJSON)
    }

    func setToolDecision(_ id: String, tool: String, decision: ListMcpManagerToolPoliciesDataItemOverrideDecision?) async throws {
        try call("decision:\(tool):\(decision?.wire ?? "default")")
    }

    func setDefaultPolicy(_ id: String, policy: ListMcpManagerConnectionsDataItemConnectionDefaultPolicy) async throws {
        try call("policy:\(id):\(policy.wire)")
    }

    func setEnabled(_ id: String, on: Bool) async throws {
        try call("enabled:\(id):\(on)")
        serverRows = serverRows.map { $0.contains(id) ? $0.replacingOccurrences(of: "\"disabled\":\(!on)", with: "\"disabled\":\(on ? "false" : "true")") : $0 }
    }

    func deleteServer(_ id: String) async throws -> ConnRemoval {
        try call("deleteServer:\(id)")
        serverRows.removeAll { $0.contains(id) }
        return .removed
    }

    func usage(_ id: String) async throws -> GetMcpManagerConnectionUsageData {
        try read("usage:\(id)")
        return SwiftConnectionsJson.shared.usage(json: ConnFixtures.usageJSON)
    }

    func audit(_ id: String) async throws -> [ListMcpManagerConnectionAuditDataItem] {
        try read("audit:\(id)")
        return SwiftConnectionsJson.shared.audit(json: ConnFixtures.auditJSON)
    }

    // ---- connectors ------------------------------------------------------------------------

    func connectors() async throws -> [ConnectorCard] {
        try read("connectors")
        return [
            ConnectorCard(app: "gitlab", name: "GitLab", off: false),
            ConnectorCard(app: "google-drive", name: "Google Drive", off: false),
            ConnectorCard(app: "database", name: "Database", off: true),
        ]
    }

    func connections(_ app: String) async throws -> [ListAppCatalogConnectionsDataValueItem] {
        try read("connections:\(app)")
        switch app {
        case "gitlab": return SwiftConnectionsJson.shared.connections(json: ConnFixtures.gitlabConnectionsJSON)
        case "google-drive": return SwiftConnectionsJson.shared.connections(json: ConnFixtures.driveConnectionsJSON)
        default: return []
        }
    }

    func accounts(_ app: String, connection: String) async throws -> [ListConnectionAccountsDataItem] {
        try read("accounts:\(app)")
        return app == "gitlab" ? SwiftConnectionsJson.shared.accounts(json: gitlabAccounts) : []
    }

    func connectWithCredentials(_ form: ConnectForm, orgMode: Bool, displayName: String, plain: [String: String], secrets: [String: SecretText]) async throws -> ConnConnect {
        try call("credentials:\(form.app)")
        sent.append("credentials:\(form.app):\(secrets.keys.sorted().joined(separator: ","))")
        return .connected
    }

    func connectWithOAuth(_ form: ConnectForm, orgMode: Bool, vars: [String: String], clientId: String, clientSecret: SecretText) async throws -> ConnConnect {
        try call("oauth:\(form.app)")
        pending = .connection(app: form.app, connection: form.connection.name)
        return .signIn(url: "https://accounts.example.com/authorize")
    }

    func oauthClientConfigured(_ app: String, connection: String) async throws -> Bool? { true }

    func disconnect(_ accountId: String) async throws -> ConnRemoval {
        try call("disconnect:\(accountId)")
        if accountId == ConnFixtures.gitlabAccount { gitlabAccounts = "[]" }
        disconnectedMail.insert(accountId)
        return .removed
    }

    /// `-LiaisonStubMailStopped`: a personal mailbox whose mail stopped (Reset mailbox) and a shared
    /// IMAP one whose sync failed (Edit credentials).
    var mailRows = ProcessInfo.processInfo.arguments.contains("-LiaisonStubMailStopped")
        ? String(ConnFixtures.mailAccountsJSON.dropLast()) + "," + ConnFixtures.stoppedMailJSON + "]"
        : ConnFixtures.mailAccountsJSON
    private var disconnectedMail: Set<String> = []

    func mailAccounts() async throws -> [ListMailAccountsDataItem] {
        try read("mailAccounts")
        return SwiftConnectionsJson.shared.mailAccounts(json: mailRows).filter { !disconnectedMail.contains($0.connectedAccountId ?? "") }
    }

    func syncMailAccount(_ id: String) async throws -> String? {
        try call("syncMail:\(id)")
        return nil
    }

    var security = MailboxSecurity.companion.UNKNOWN

    func mailboxSecurity() async -> MailboxSecurity { security }

    func setUpMailbox() async throws -> String? {
        try call("setUpMailbox")
        return security.hasMailboxPassword ? nil : ""
    }

    func makeMailboxPrivate(_ id: String) async throws -> ConnMakePrivate {
        try call("makePrivate:\(id)")
        return .converted(6)
    }

    /// The stored settings Edit credentials starts from (never a secret).
    var storedSettings: [String: String] = ["imapHost": "imap.acme.example", "imapPort": "993", "username": "support@acme.example"]

    func requestMailResetCode() async -> ConnResetCode {
        (try? call("mailResetCode")) == nil ? .failed : .sent
    }

    /// `123456` resets; any other code is a bad code.
    func resetMailbox(code: String) async -> ConnMailReset {
        guard (try? call("mailReset:\(code)")) != nil else { return .refused(key: MailResetProblem.network.key) }
        return code == "123456" ? .reset : .refused(key: MailResetProblem.badCode.key)
    }

    func credentialSettings(_ connectionId: String) async -> [String: String] {
        (try? read("credentialSettings:\(connectionId)")) == nil ? [:] : storedSettings
    }

    var accessRows: [MailboxAccessRow] = [
        MailboxAccessRow(userId: "u2", name: "Amy", email: "amy@acme.example", direct: false, viaRoles: ["Support"], inactive: false),
        MailboxAccessRow(userId: "u1", name: "Zed", email: "zed@acme.example", direct: false, viaRoles: [], inactive: false),
    ]

    func mailboxAccess(_ mailboxId: String) async throws -> [MailboxAccessRow] {
        try read("mailboxAccess:\(mailboxId)")
        return accessRows
    }

    func setMailboxAccess(userId: String, mailboxId: String, on: Bool) async throws -> MailboxAccessRow {
        try call("setMailboxAccess:\(userId):\(mailboxId):\(on)")
        accessRows = accessRows.map { $0.userId == userId ? $0.doCopy(userId: $0.userId, name: $0.name, email: $0.email, direct: on, viaRoles: $0.viaRoles, inactive: $0.inactive) : $0 }
        return accessRows.first { $0.userId == userId }!
    }

    func completeOAuth(_ link: String) async -> ConnCompletion? {
        guard link.hasPrefix("liaison://oauth-complete?"), let target = pending else { return nil }
        pending = nil
        calls.append("completeOAuth")
        if case .mcp(let id) = target {
            serverRows = serverRows.map { $0.contains(id) ? $0.replacingOccurrences(of: "\"status\":\"oauth_pending\"", with: "\"status\":\"connected\"") : $0 }
        }
        return .connected(target)
    }

    // ---- AI models -------------------------------------------------------------------------

    func aiModels() async throws -> GetAiModelsData {
        try read("aiModels")
        return SwiftConnectionsJson.shared.aiModels(json: models)
    }

    private func edit(_ from: String, _ to: String) { models = models.replacingOccurrences(of: from, with: to) }

    func setAuto(_ key: String?) async throws -> ConnAiChange {
        try call("auto:\(key ?? "default")")
        return .done
    }

    func setDefaultReasoning(_ level: CreateRoutineRequestAgentReasoningLevel?) async throws -> ConnAiChange {
        try call("reasoning:\(level?.wire ?? "default")")
        return .done
    }

    func setModel(_ key: String, on: Bool) async throws -> ConnAiChange {
        try call("model:\(key):\(on)")
        if key == "anthropic:claude-y" && !on { return .autoConflict }
        // The model's own "enabled" (the first one after its key).
        if let start = models.range(of: #""key":"\#(key)""#),
           let flag = models.range(of: #""enabled":\#(!on)"#, range: start.upperBound..<models.endIndex),
           models[start.upperBound..<flag.lowerBound].range(of: #""key":"#) == nil {
            models.replaceSubrange(flag, with: #""enabled":\#(on)"#)
        }
        return .done
    }

    func removeModel(_ key: String) async throws -> ConnAiChange {
        try call("removeModel:\(key)")
        return .done
    }

    func setBlockedHosts(_ hosts: [String]) async throws -> ConnAiChange {
        try call("hosts:\(hosts.joined(separator: ","))")
        return .done
    }

    func saveKey(_ provider: String, key: SecretText, idempotencyKey: String) async throws -> ConnAiChange {
        try call("saveKey:\(provider):\(idempotencyKey)")
        // The stand-in records that a key went out (the live path reveals it only into the body).
        sent.append("key:\(provider):\(key.isBlank ? "blank" : "typed")")
        edit(#"{"provider":"openai","label":"OpenAI","keySet":false,"usable":false}"#, #"{"provider":"openai","label":"OpenAI","keySet":true,"maskedHint":"…wxyz","usable":true}"#)
        return .done
    }

    func recheckKey(_ provider: String) async throws -> ConnAiChange {
        try call("recheck:\(provider)")
        return .done
    }

    func removeKey(_ provider: String) async throws -> ConnAiChange {
        try call("removeKey:\(provider)")
        return provider == "anthropic" ? .autoConflict : .done
    }

    func removeServer(_ id: String) async throws -> ConnAiChange {
        try call("removeServer:\(id)")
        return .done
    }

    func transcription() async throws -> GetTranscriptionSettingsData {
        try read("transcription")
        var json = ConnFixtures.transcriptionJSON
        if let voice { json = json.replacingOccurrences(of: #""current":null"#, with: #""current":"\#(voice)""#) }
        return SwiftConnectionsJson.shared.transcription(json: json)
    }

    func setTranscription(_ key: String) async throws -> GetTranscriptionSettingsData {
        try call("voice:\(key)")
        voice = key
        return try await transcription()
    }

    func history() async throws -> GetHistorySettingsData {
        try read("history")
        return SwiftConnectionsJson.shared.history(json: ConnFixtures.historyJSON(budget: budget, warm: warm))
    }

    func setHistoryBudget(_ tokens: Int64?) async throws -> GetHistorySettingsData {
        try call("budget:\(tokens.map(String.init) ?? "default")")
        budget = tokens
        return try await history()
    }

    func setWarmCompaction(_ on: Bool) async throws -> GetHistorySettingsData {
        try call("warm:\(on)")
        warm = on
        return try await history()
    }

    // ---- agent behavior --------------------------------------------------------------------

    func contentProtection() async throws -> String {
        try read("protection")
        return protection
    }

    func setContentProtection(_ value: String) async throws {
        try call("protection:\(value)")
        protection = value
    }

    func mediaAnalysis() async throws -> GetMediaAnalysisSettingsData {
        try read("media")
        return SwiftConnectionsJson.shared.media(json: ConnFixtures.mediaJSON(mail, tickets))
    }

    func setMediaAnalysis(_ s: GetMediaAnalysisSettingsData) async throws -> GetMediaAnalysisSettingsData {
        try call("media")
        mail = (s.mail.image, s.mail.video)
        tickets = (s.tickets.image, s.tickets.video)
        return try await mediaAnalysis()
    }

    // ---- offline copies (kept in memory for the session) ------------------------------------

    private var store: [String: Any] = [:]
    private func cached<T>(_ k: String) -> ConnCached<T>? { (store[k] as? T).map { ConnCached(value: $0, stale: offlineReads) } }

    func cachedComputers() -> ConnCached<[ComputerRow]>? { cached("computers") }
    func storeComputers(_ v: [ComputerRow]) { store["computers"] = v }
    func cachedClients() -> ConnCached<[ListMcpClientConnectionsDataItem]>? { cached("clients") }
    func storeClients(_ v: [ListMcpClientConnectionsDataItem]) { store["clients"] = v }
    func cachedServers(org: Bool) -> ConnCached<[ListMcpManagerConnectionsDataItem]>? { cached("servers:\(org)") }
    func storeServers(org: Bool, _ v: [ListMcpManagerConnectionsDataItem]) { store["servers:\(org)"] = v }
    func cachedConnectors() -> ConnCached<[ConnectorCard]>? { cached("connectors") }
    func storeConnectors(_ v: [ConnectorCard]) { store["connectors"] = v }
    func cachedAiModels() -> ConnCached<GetAiModelsData>? { cached("aiModels") }
    func storeAiModels(_ v: GetAiModelsData) { store["aiModels"] = v }
    func cachedTranscription() -> ConnCached<GetTranscriptionSettingsData>? { cached("transcription") }
    func storeTranscription(_ v: GetTranscriptionSettingsData) { store["transcription"] = v }
    func cachedHistory() -> ConnCached<GetHistorySettingsData>? { cached("history") }
    func storeHistory(_ v: GetHistorySettingsData) { store["history"] = v }
    func cachedMedia() -> ConnCached<GetMediaAnalysisSettingsData>? { cached("media") }
    func storeMedia(_ v: GetMediaAnalysisSettingsData) { store["media"] = v }
    func cachedProtection() -> ConnCached<String>? { cached("protection") }
    func storeProtection(_ v: String) { store["protection"] = v }
}
#endif
