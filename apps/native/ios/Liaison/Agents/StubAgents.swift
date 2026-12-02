// SPDX-License-Identifier: FSL-1.1-ALv2
#if DEBUG
import Foundation
@preconcurrency import LiaisonCore

/// Agent answers in the server's shapes (decoded by the contract, never hand-built), for the
/// stand-in server of the debug builds and the tests. Sample data only: not catalog copy.
enum AgentFixtures {
    static let me = "11111111-1111-4111-8111-111111111111"
    static let mine = "a0000000-0000-4000-8000-000000000001"
    static let support = "a0000000-0000-4000-8000-000000000002"
    static let daily = "r0000000-0000-4000-8000-000000000001"
    static let paused = "r0000000-0000-4000-8000-000000000002"
    static let off = "r0000000-0000-4000-8000-000000000003"

    static func json(_ s: String) -> String { String(data: try! JSONEncoder().encode(s), encoding: .utf8)! }

    static var agentsJSON: String {
        #"[{"id":"\#(mine)","handle":"@ada","displayName":"Ada's agent","kind":"personal","ownerUserId":"\#(me)","purpose":"Helps Ada with her day.","state":"active","channelCount":1,"avatarColor":0},{"id":"\#(support)","handle":"@support","displayName":"Support","kind":"role","purpose":"Answers customer questions from the help center.","state":"active","channelCount":2,"avatarColor":5}]"#
    }

    static func agentJSON(_ id: String, owner: Bool) -> String {
        let personal = id == mine
        let ownerPart = personal && owner ? #","ownerUserId":"\#(me)""# : ""
        let handle = personal ? "@ada" : "@support"
        let name = personal ? "Ada's agent" : "Support"
        let kind = personal ? "personal" : "role"
        let purpose = personal ? "Helps Ada with her day." : "Answers customer questions from the help center."
        let color = personal ? 0 : 5
        return #"{"id":"\#(id)","handle":"\#(handle)","displayName":"\#(name)","kind":"\#(kind)","purpose":"\#(purpose)","state":"active","runsOn":"liaison","capabilityCategories":["Tickets","Knowledge","Mail"],"channels":[{"id":"t-general","name":"General","handle":"general"}],"counts":{"knowledgePointers":2,"memoryFiles":4,"routines":3,"skills":2},"lastActivityAt":"2026-12-01T09:00:00Z","avatarColor":\#(color)\#(ownerPart)}"#
    }

    static let definitionJSON = #"{"systemPrompt":"You help Ada plan her day and keep her inbox calm.","mcpToolList":[],"scopedMemory":[],"skillIndex":[]}"#

    static var skillsJSON: String {
        #"[{"id":"s-own","name":"weekly-digest","description":"Writes the Monday digest","body":"Gather the week's tickets and summarise them.","canWrite":true,"source":"agent","ownerAgentId":"\#(mine)","requiredScopes":[]},{"name":"order-lookup","appName":"shopify","description":"Finds an order by number","body":"Look the order up by its number.","canWrite":false,"source":"app","requiredScopes":[]}]"#
    }

    static let appSkillsJSON = #"[{"appName":"shopify","name":"order-lookup","description":"Finds an order by number","enabled":true}]"#

    static func routineJSON(id: String, name: String, status: String = "active", enabled: Bool = true, cron: String = "0 9 * * *", kind: String = "recurring",
                            lastRunError: String? = nil, lastStatus: String? = "succeeded") -> String {
        let err = lastRunError.map { #","lastRunError":\#(json($0))"# } ?? ""
        let last = lastStatus.map { #","lastRunStatus":"\#($0)","lastRunAt":"2026-12-01T09:00:00Z""# } ?? ""
        return #"{"id":"\#(id)","name":\#(json(name)),"description":"Every morning","prompt":"Summarise yesterday's tickets.","kind":"\#(kind)","cron":"\#(cron)","timezone":"UTC","enabled":\#(enabled),"status":"\#(status)","approver":"default","canWrite":true,"createdAt":"2026-11-01T09:00:00Z","createdByActorType":"user","followUp":false,"orgId":"o1","ownerUserId":"\#(me)","ownerAgentId":"\#(mine)","runsOn":"liaison","scopes":["tickets:read"],"sourceKind":"user","updatedAt":"2026-11-01T09:00:00Z","visibility":"personal"\#(err)\#(last)}"#
    }

    static var runsJSON: String {
        #"[{"id":"run1","routineId":"\#(daily)","orgId":"o1","attempt":1,"hasTranscript":true,"messageCount":2,"ranAt":"2026-12-01T09:00:00Z","status":"succeeded","summary":"Summarised 12 tickets.","triggerLabel":"Schedule"},{"id":"run2","routineId":"\#(daily)","orgId":"o1","attempt":1,"hasTranscript":false,"messageCount":0,"ranAt":"2026-11-30T09:00:00Z","status":"skipped_no_credits","triggerLabel":"Schedule"}]"#
    }

    static var transcriptJSON: String {
        #"{"run":{"id":"run1","routineId":"\#(daily)","orgId":"o1","attempt":1,"ranAt":"2026-12-01T09:00:00Z","status":"succeeded"},"messages":[{"id":"m1","threadId":"t-run","authorId":"\#(mine)","authorType":"agent","authorName":"Ada's agent","content":"12 tickets came in yesterday; 3 are still open.","createdAt":"2026-12-01T09:00:05Z","alsoInChannel":false,"attachments":[],"reactions":[],"replyAuthors":[],"replyCount":0}]}"#
    }

    static let templatesJSON = #"[{"appName":"tickets","templateKey":"daily-triage","description":"Sorts new tickets every morning","enabled":false,"kind":"recurring"}]"#
    static let scopesJSON = #"[{"app":"tickets","scope":"tickets:read"},{"app":"tickets","scope":"tickets:reply"},{"app":"mail","scope":"mail:read"}]"#
    static let eventsJSON = #"[{"app":"tickets","entity":"ticket","action":"created","event":"tickets:ticket:created"},{"app":"mail","entity":"message","action":"received","event":"mail:message:received"}]"#

    static let memoryTreeJSON = #"{"index":{"full":false,"lines":12,"nearLimit":false},"files":[{"path":"MEMORY.md","name":"MEMORY","description":"The index","modified":"2026-12-01T09:00:00Z","requiredScopes":[],"sourceKind":"index","type":"index"},{"path":"project/launch-plan.md","name":"launch-plan","description":"The spring launch","modified":"2026-11-30T09:00:00Z","requiredScopes":[],"sourceKind":"fact","type":"project"},{"path":"episodes/t-general/2026-11-30.md","name":"2026-11-30","description":"Talked about the launch","modified":"2026-11-30T09:00:00Z","requiredScopes":[],"sourceKind":"episode","threadHandle":"t-general","type":"episode"},{"path":"checkpoints/t-general.md","name":"t-general","description":"Where the conversation stands","modified":"2026-11-30T09:00:00Z","requiredScopes":[],"sourceKind":"checkpoint","threadHandle":"t-general","type":"checkpoint"}]}"#

    static let knowledgeJSON = #"[{"id":"k1","collectionId":"c1","collectionName":"Help center","createdAt":"2026-11-01T09:00:00Z","documentCount":42,"lastUpdatedAt":"2026-11-30T09:00:00Z"}]"#
    static let activityJSON = #"[{"at":"2026-12-01T09:00:00Z","kind":"routine_tick","runLocation":"liaison","summary":"Ran a routine","summaryKey":"routine_run_completed","threadId":"t-run","threadName":"Morning summary"},{"at":"2026-11-30T15:00:00Z","kind":"memory_write","runLocation":"liaison","summary":"Wrote a memory","summaryKey":"memory_fact_written"}]"#

    static func settingsJSON(name: String, color: Int) -> String {
        #"{"id":"\#(mine)","handle":"@ada","displayName":\#(json(name)),"kind":"personal","ownerUserId":"\#(me)","purpose":"Helps Ada with her day.","state":"active","systemPrompt":"You help Ada plan her day and keep her inbox calm.","avatarColor":\#(color)}"#
    }

    static let searchJSON = #"{"agents":[{"agentId":"a0000000-0000-4000-8000-000000000002","displayName":"Support","handle":"@support"}],"skills":[],"routines":[{"id":"r0000000-0000-4000-8000-000000000001","agentId":"a0000000-0000-4000-8000-000000000001","agentHandle":"@ada","agentName":"Ada's agent","name":"morning-summary","description":"Every morning"}],"memories":[]}"#
}

/// The stand-in agents of the debug builds and the tests. `-LiaisonStubAgentsMember` signs in a
/// member without the agents admin scope who does not own the personal agent;
/// `-LiaisonStubAgentsFails` fails every page read.
@MainActor
final class StubAgentsService: AgentsService {
    var member = ProcessInfo.processInfo.arguments.contains("-LiaisonStubAgentsMember")
    var fails = ProcessInfo.processInfo.arguments.contains("-LiaisonStubAgentsFails")
    var offline = false
    /// The next create or Run now runs on the server but its answer is lost (a dropped connection).
    var loseNextAnswer = false
    /// Every create and Run now key the stand-in saw, in order (a resend repeats a key).
    private(set) var createKeys: [String] = []
    private(set) var runKeys: [String] = []
    private var createdByKey: [String: String] = [:]
    private var continuations: [UUID: AsyncStream<AgentChange>.Continuation] = [:]
    private var routineRows: [String: String] = [
        AgentFixtures.daily: AgentFixtures.routineJSON(id: AgentFixtures.daily, name: "morning-summary"),
        AgentFixtures.paused: AgentFixtures.routineJSON(id: AgentFixtures.paused, name: "invoice-chaser", status: "paused_no_credits", lastStatus: "skipped_no_credits"),
        AgentFixtures.off: AgentFixtures.routineJSON(id: AgentFixtures.off, name: "new-ticket-watch", enabled: false, cron: "", kind: "event", lastStatus: nil),
    ]
    private var order = [AgentFixtures.daily, AgentFixtures.paused, AgentFixtures.off]
    private var displayName = "Ada's agent"
    private var color = 0
    private var appSkillOn = true

    nonisolated init() {}

    var selfId: String? { AgentFixtures.me }

    func scopes() async -> [String] {
        let base = ["kernel:skills:read", "kernel:skills:write", "kernel:routines:read", "kernel:routines:write",
                    "kernel:agent:memory:read", "kernel:agent:memory:write", "kernel:threads:write"]
        return member ? base : base + ["kernel:agents:admin"]
    }

    func changes() -> AsyncStream<AgentChange> {
        let id = UUID()
        let (stream, c) = AsyncStream<AgentChange>.makeStream()
        continuations[id] = c
        return stream
    }

    private func lose() throws {
        if loseNextAnswer {
            loseNextAnswer = false
            throw KnowledgeCallError.offline
        }
    }

    /// The routines the stand-in holds now.
    var routineCount: Int { order.count }

    func send(_ change: AgentChange) { for c in continuations.values { c.yield(change) } }

    private func online() throws { if offline { throw KnowledgeCallError.offline } }

    func directory() async throws -> [ListAgentsDataItem] { try online(); return SwiftAgentsJson.shared.agents(json: AgentFixtures.agentsJSON) }
    func search(_ q: String) async throws -> SearchAgentsData { try online(); return SwiftAgentsJson.shared.search(json: AgentFixtures.searchJSON) }

    func open(_ handle: String) async throws -> AgentPage {
        try online()
        if fails { throw KnowledgeCallError.http(500) }
        let rows = SwiftAgentsJson.shared.agents(json: AgentFixtures.agentsJSON)
        guard let row = AgentsClient.companion.resolve(handleOrId: handle, rows: rows) else { throw KnowledgeCallError.http(404) }
        var detail = AgentFixtures.agentJSON(row.id, owner: !member)
        if row.id == AgentFixtures.mine { detail = detail.replacingOccurrences(of: "\"Ada's agent\"", with: AgentFixtures.json(displayName)) }
        return AgentPage(row: row, detail: SwiftAgentsJson.shared.agent(json: detail))
    }

    func definition(_ agentId: String) async throws -> GetAgentDefinitionData { SwiftAgentsJson.shared.definition(json: AgentFixtures.definitionJSON) }
    func message(_ agentId: String) async throws -> String { try online(); return "t-dm-\(agentId)" }
    func channels(except: Set<String>) async throws -> [ChannelOption] {
        [ChannelOption(id: "t-sales", name: "Sales"), ChannelOption(id: "t-general", name: "General")].filter { !except.contains($0.id) }
    }
    func addToChannel(threadId: String, agentId: String) async throws { try online() }
    func createAgent(_ draft: NewAgentDraft, key: String) async throws -> String { try online(); return created(key) }

    private func created(_ key: String) -> String {
        createKeys.append(key)
        if let id = createdByKey[key] { return id }
        let id = UUID().uuidString.lowercased()
        createdByKey[key] = id
        return id
    }

    func skills(_ agentId: String) async throws -> SkillsSnapshot {
        try online()
        let apps = AgentFixtures.appSkillsJSON.replacingOccurrences(of: "\"enabled\":true", with: "\"enabled\":\(appSkillOn)")
        return SkillsSnapshot(skills: SwiftAgentsJson.shared.skills(json: AgentFixtures.skillsJSON), appSkills: SwiftAgentsJson.shared.appSkills(json: apps))
    }
    func appSkill(app: String, name: String) async throws -> GetAppSkillData {
        SwiftAgentsJson.shared.appSkill(json: #"{"appName":"shopify","name":"order-lookup","description":"Finds an order by number","body":"Look the order up by its number.","enabled":\#(appSkillOn),"requiredScopes":[]}"#)
    }
    func createSkill(agentId: String, draft: SkillDraft, key: String) async throws -> String { try online(); return created(key) }
    func updateSkill(_ id: String, draft: SkillDraft) async throws { try online() }
    func forkSkill(_ id: String) async throws -> String { try online(); return "s-fork" }
    func deleteSkill(_ id: String) async throws { try online() }
    func toggleAppSkill(app: String, name: String) async throws -> Bool {
        try online()
        appSkillOn.toggle()
        return appSkillOn
    }

    func routines(_ agentId: String) async throws -> [ListRoutinesDataItem] {
        try online()
        if agentId != AgentFixtures.mine { return [] }
        return SwiftAgentsJson.shared.routines(json: "[" + order.compactMap { routineRows[$0] }.joined(separator: ",") + "]")
    }

    func routine(agentId: String?, id: String) async throws -> ListRoutinesDataItem {
        try online()
        guard let row = routineRows[id] else { throw KnowledgeCallError.http(404) }
        return SwiftAgentsJson.shared.routines(json: "[\(row)]")[0]
    }

    func createRoutine(agentId: String, draft: RoutineDraft, key: String) async throws -> String {
        try online()
        let fresh = createdByKey[key] == nil
        let id = created(key)
        if fresh {
            routineRows[id] = AgentFixtures.routineJSON(id: id, name: draft.name, cron: draft.cron ?? "0 9 * * *", lastStatus: nil)
            order.append(id)
        }
        try lose()
        return id
    }

    func updateRoutine(_ id: String, draft: RoutineDraft) async throws {
        try online()
        routineRows[id] = AgentFixtures.routineJSON(id: id, name: draft.name, cron: draft.cron ?? "0 9 * * *")
    }

    func setEnabled(_ id: String, enabled: Bool) async throws {
        try online()
        routineRows[id] = routineRows[id]?.replacingOccurrences(of: "\"enabled\":\(!enabled)", with: "\"enabled\":\(enabled)")
    }

    func deleteRoutine(_ id: String) async throws {
        try online()
        routineRows[id] = nil
        order.removeAll { $0 == id }
    }

    func runNow(_ id: String, key: String) async throws -> Bool {
        try online()
        runKeys.append(key)
        try lose()
        return true
    }

    func runs(_ id: String, before: String?) async throws -> [ListRoutineRunsDataItem] {
        try online()
        return id == AgentFixtures.daily && before == nil ? SwiftAgentsJson.shared.runs(json: AgentFixtures.runsJSON) : []
    }
    func transcript(routineId: String, runId: String) async throws -> GetRoutineRunTranscriptData {
        try online()
        return SwiftAgentsJson.shared.transcript(json: AgentFixtures.transcriptJSON)
    }
    func scopeOptions() async throws -> [GetScopeCatalogDataItem] { SwiftAgentsJson.shared.scopeOptions(json: AgentFixtures.scopesJSON) }
    func templates() async throws -> [ListRoutineTemplatesDataItem] { SwiftAgentsJson.shared.templates(json: AgentFixtures.templatesJSON) }
    func enableTemplate(app: String, key: String, time: String?, timezone: String?) async throws { try online() }
    func events() async throws -> [ListRoutineEventsDataItem] { SwiftAgentsJson.shared.events(json: AgentFixtures.eventsJSON) }

    func memoryTree(_ agentId: String) async throws -> GetAgentMemoryTreeData { try online(); return SwiftAgentsJson.shared.memoryTree(json: AgentFixtures.memoryTreeJSON) }
    func memoryFile(_ agentId: String, path: String) async throws -> GetAgentMemoryFileData {
        try online()
        return GetAgentMemoryFileData(content: "# \(path)\n\nThe spring launch is on March 3.", path: path)
    }
    func saveMemoryFile(_ agentId: String, path: String, content: String) async throws { try online() }
    func searchMemory(_ agentId: String, query: String) async throws -> [SearchAgentMemoryDataHitsItem] {
        try online()
        return SwiftAgentsJson.shared.memoryHits(json: #"[{"key":"h1","kind":"file","path":"project/launch-plan.md","snippet":"The spring launch is on March 3.","fusedScore":1.0,"requiredScopes":[]}]"#)
    }
    func forget(_ agentId: String, threadHandle: String) async throws -> Int64 { try online(); return 2 }
    func createMemory(_ draft: MemoryDraft, key: String) async throws { try online(); _ = created(key) }
    func deleteMemory(type: String, name: String) async throws { try online() }

    func knowledge(_ agentId: String) async throws -> [GetAgentKnowledgeDataItem] { try online(); return SwiftAgentsJson.shared.knowledge(json: AgentFixtures.knowledgeJSON) }
    func activity(_ agentId: String, before: String?) async throws -> [GetAgentActivityDataItem] {
        try online()
        return before == nil ? SwiftAgentsJson.shared.activity(json: AgentFixtures.activityJSON) : []
    }
    func settings(_ agentId: String) async throws -> CreateAgentData {
        try online()
        return SwiftAgentsJson.shared.settings(json: AgentFixtures.settingsJSON(name: displayName, color: color))
    }
    func saveSettings(_ agentId: String, draft: SettingsDraft) async throws -> CreateAgentData {
        try online()
        displayName = draft.displayName
        if let c = draft.color { color = Int(c.int32Value) }
        return try await settings(agentId)
    }
    func setColor(_ agentId: String, slot: Int32) async throws -> CreateAgentData {
        try online()
        color = Int(slot)
        return try await settings(agentId)
    }
    func setPicture(_ agentId: String, data: Data, contentType: String) async throws { try online() }
    func removePicture(_ agentId: String) async throws { try online() }
    func archive(_ agentId: String) async throws -> Bool { try online(); return false }
    func models() async throws -> [ModelOption] {
        [ModelOption(id: "fast", name: "Fast model", provider: "", levels: []), ModelOption(id: "deep", name: "Deep model", provider: "", levels: ["low", "medium", "high"])]
    }

    func cachedDirectory() -> Cached<[ListAgentsDataItem]>? { nil }
    func storeDirectory(_ v: [ListAgentsDataItem]) {}
    func cachedPage(_ key: String) -> Cached<AgentPage>? { nil }
    func storePage(_ key: String, _ v: AgentPage) {}
    func cachedSkills(_ agentId: String) -> Cached<SkillsSnapshot>? { nil }
    func storeSkills(_ agentId: String, _ v: SkillsSnapshot) {}
    func cachedRoutines(_ agentId: String) -> Cached<[ListRoutinesDataItem]>? { nil }
    func storeRoutines(_ agentId: String, _ v: [ListRoutinesDataItem]) {}
    func cachedKnowledge(_ agentId: String) -> Cached<[GetAgentKnowledgeDataItem]>? { nil }
    func storeKnowledge(_ agentId: String, _ v: [GetAgentKnowledgeDataItem]) {}
    func cachedMemoryTree(_ agentId: String) -> Cached<GetAgentMemoryTreeData>? { nil }
    func storeMemoryTree(_ agentId: String, _ v: GetAgentMemoryTreeData) {}
    func cachedActivity(_ agentId: String) -> Cached<[GetAgentActivityDataItem]>? { nil }
    func storeActivity(_ agentId: String, _ v: [GetAgentActivityDataItem]) {}
}
#endif
