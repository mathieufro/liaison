// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// Why a screen or a tab has nothing to show: never drawn as an empty state.
enum AgentProblem: Equatable {
    case failed, gone, noAccess, rateLimited

    static func of(_ error: Error) -> AgentProblem {
        let k = kotlinError(error)
        if AgentsClient.companion.isRateLimited(e: k) { return .rateLimited }
        if let h = k as? ApiError.Http {
            if h.status == 403 { return .noAccess }
            if h.status == 404 { return .gone }
        }
        return .failed
    }
}

/// A one-line message under the agent screens.
enum AgentNotice: Equatable {
    case offline, saveFailed, saved, deleteFailed, toggleFailed, runQueued, runFailed
    case addedToChannel(String)
    case addFailed, forgotten, forgetFailed, archiveBlocked, archived, archiveFailed
    case picture(PictureRefusal?)
    case colorFailed, templateOn, templateFailed, messageFailed
}

/// A read: what it shows, whether that is a stale copy, and why it may be missing.
struct AgentLoad<T> {
    var value: T?
    var loading = true
    var stale = false
    var problem: AgentProblem?

    static var idle: AgentLoad<T> { AgentLoad(loading: false) }

    func failed(_ error: Error) -> AgentLoad<T> {
        AgentLoad(value: value, loading: false, stale: value != nil, problem: value == nil ? AgentProblem.of(error) : nil)
    }
}

/// The agent screens' calls: the core's [AgentsClient] (typed contract routes, keyed creates)
/// and its offline copies ([AgentsCache], per server and person, wiped with the session).
/// Every rule is the core's; this only carries the calls to the screens (and lets the debug
/// builds answer from a stand-in).
@MainActor
protocol AgentsService: AnyObject {
    var selfId: String? { get }
    func scopes() async -> [String]
    func changes() -> AsyncStream<AgentChange>

    // directory and page
    func directory() async throws -> [ListAgentsDataItem]
    func search(_ q: String) async throws -> SearchAgentsData
    func open(_ handle: String) async throws -> AgentPage
    func definition(_ agentId: String) async throws -> GetAgentDefinitionData
    func message(_ agentId: String) async throws -> String
    func channels(except: Set<String>) async throws -> [ChannelOption]
    func addToChannel(threadId: String, agentId: String) async throws
    func createAgent(_ draft: NewAgentDraft, key: String) async throws -> String

    // skills
    func skills(_ agentId: String) async throws -> SkillsSnapshot
    func appSkill(app: String, name: String) async throws -> GetAppSkillData
    func createSkill(agentId: String, draft: SkillDraft, key: String) async throws -> String
    func updateSkill(_ id: String, draft: SkillDraft) async throws
    func forkSkill(_ id: String) async throws -> String
    func deleteSkill(_ id: String) async throws
    func toggleAppSkill(app: String, name: String) async throws -> Bool

    // routines
    func routines(_ agentId: String) async throws -> [ListRoutinesDataItem]
    func routine(agentId: String?, id: String) async throws -> ListRoutinesDataItem
    func createRoutine(agentId: String, draft: RoutineDraft, key: String) async throws -> String
    func updateRoutine(_ id: String, draft: RoutineDraft) async throws
    func setEnabled(_ id: String, enabled: Bool) async throws
    func deleteRoutine(_ id: String) async throws
    func runNow(_ id: String, key: String) async throws -> Bool
    func runs(_ id: String, before: String?) async throws -> [ListRoutineRunsDataItem]
    func transcript(routineId: String, runId: String) async throws -> GetRoutineRunTranscriptData
    func scopeOptions() async throws -> [GetScopeCatalogDataItem]
    func templates() async throws -> [ListRoutineTemplatesDataItem]
    func enableTemplate(app: String, key: String, time: String?, timezone: String?) async throws
    func events() async throws -> [ListRoutineEventsDataItem]

    // memory
    func memoryTree(_ agentId: String) async throws -> GetAgentMemoryTreeData
    func memoryFile(_ agentId: String, path: String) async throws -> GetAgentMemoryFileData
    func saveMemoryFile(_ agentId: String, path: String, content: String) async throws
    func searchMemory(_ agentId: String, query: String) async throws -> [SearchAgentMemoryDataHitsItem]
    func forget(_ agentId: String, threadHandle: String) async throws -> Int64
    func createMemory(_ draft: MemoryDraft, key: String) async throws
    func deleteMemory(type: String, name: String) async throws

    // knowledge, activity, settings
    func knowledge(_ agentId: String) async throws -> [GetAgentKnowledgeDataItem]
    func activity(_ agentId: String, before: String?) async throws -> [GetAgentActivityDataItem]
    func settings(_ agentId: String) async throws -> CreateAgentData
    func saveSettings(_ agentId: String, draft: SettingsDraft) async throws -> CreateAgentData
    func setColor(_ agentId: String, slot: Int32) async throws -> CreateAgentData
    func setPicture(_ agentId: String, data: Data, contentType: String) async throws
    func removePicture(_ agentId: String) async throws
    func archive(_ agentId: String) async throws -> Bool
    func models() async throws -> [ModelOption]

    // offline copies
    func cachedDirectory() -> Cached<[ListAgentsDataItem]>?
    func storeDirectory(_ v: [ListAgentsDataItem])
    func cachedPage(_ key: String) -> Cached<AgentPage>?
    func storePage(_ key: String, _ v: AgentPage)
    func cachedSkills(_ agentId: String) -> Cached<SkillsSnapshot>?
    func storeSkills(_ agentId: String, _ v: SkillsSnapshot)
    func cachedRoutines(_ agentId: String) -> Cached<[ListRoutinesDataItem]>?
    func storeRoutines(_ agentId: String, _ v: [ListRoutinesDataItem])
    func cachedKnowledge(_ agentId: String) -> Cached<[GetAgentKnowledgeDataItem]>?
    func storeKnowledge(_ agentId: String, _ v: [GetAgentKnowledgeDataItem])
    func cachedMemoryTree(_ agentId: String) -> Cached<GetAgentMemoryTreeData>?
    func storeMemoryTree(_ agentId: String, _ v: GetAgentMemoryTreeData)
    func cachedActivity(_ agentId: String) -> Cached<[GetAgentActivityDataItem]>?
    func storeActivity(_ agentId: String, _ v: [GetAgentActivityDataItem])
}

/// Agents on the server (the core's [AgentsClient]).
@MainActor
final class LiveAgentsService: AgentsService {
    private let connection: ServerConnection
    private let client: AgentsClient
    private var subscribers: [UUID: AsyncStream<AgentChange>.Continuation] = [:]
    private var eventsTask: Task<Void, Never>?

    init(connection: ServerConnection) {
        self.connection = connection
        client = AgentsClient(api: connection.api)
    }

    deinit { eventsTask?.cancel() }

    var selfId: String? { connection.sessionScope.value?.userId }

    func scopes() async -> [String] { (try? await connection.api.grantedScopes()) ?? [] }

    private var cache: AgentsCache? {
        guard let store = connection.cache, let scope = connection.sessionScope.value else { return nil }
        return AgentsCache(cache: store, scope: scope)
    }

    // ---- realtime ------------------------------------------------------------------------

    func attach(_ opened: RealtimeSession?) {
        eventsTask?.cancel()
        guard let opened else { return }
        eventsTask = Task { [weak self] in
            for await event in opened.events {
                guard let change = SwiftAgents.shared.change(event: event) else { continue }
                self?.publish(change)
            }
        }
    }

    func detach() {
        eventsTask?.cancel()
        eventsTask = nil
    }

    private func publish(_ change: AgentChange) { for c in subscribers.values { c.yield(change) } }

    func changes() -> AsyncStream<AgentChange> {
        let id = UUID()
        let (stream, continuation) = AsyncStream<AgentChange>.makeStream(bufferingPolicy: .bufferingNewest(16))
        subscribers[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { @MainActor in self?.subscribers[id] = nil } }
        return stream
    }

    // ---- calls ---------------------------------------------------------------------------

    func directory() async throws -> [ListAgentsDataItem] { try await client.directory() }
    func search(_ q: String) async throws -> SearchAgentsData { try await client.search(query: q) }
    func open(_ handle: String) async throws -> AgentPage { try await client.open(handleOrId: handle) }
    func definition(_ agentId: String) async throws -> GetAgentDefinitionData { try await client.definition(agentId: agentId) }
    func message(_ agentId: String) async throws -> String { try await client.message(agentId: agentId) }
    func channels(except: Set<String>) async throws -> [ChannelOption] { try await client.channels(except: except) }
    func addToChannel(threadId: String, agentId: String) async throws { try await client.addToChannel(threadId: threadId, agentId: agentId) }
    func createAgent(_ draft: NewAgentDraft, key: String) async throws -> String { try await client.createAgent(draft: draft, key: key) }

    func skills(_ agentId: String) async throws -> SkillsSnapshot { try await client.skills(agentId: agentId) }
    func appSkill(app: String, name: String) async throws -> GetAppSkillData { try await client.appSkill(app: app, name: name) }
    func createSkill(agentId: String, draft: SkillDraft, key: String) async throws -> String {
        try await client.createSkill(agentId: agentId, draft: draft, key: key)
    }
    func updateSkill(_ id: String, draft: SkillDraft) async throws { try await client.updateSkill(id: id, draft: draft) }
    func forkSkill(_ id: String) async throws -> String { try await client.forkSkill(id: id, name: nil) }
    func deleteSkill(_ id: String) async throws { try await client.deleteSkill(id: id) }
    func toggleAppSkill(app: String, name: String) async throws -> Bool { try await client.toggleAppSkill(app: app, name: name).boolValue }

    func routines(_ agentId: String) async throws -> [ListRoutinesDataItem] { try await client.routines(agentId: agentId) }
    func routine(agentId: String?, id: String) async throws -> ListRoutinesDataItem { try await client.routine(agentId: agentId, id: id) }
    func createRoutine(agentId: String, draft: RoutineDraft, key: String) async throws -> String {
        try await client.createRoutine(agentId: agentId, draft: draft, key: key)
    }
    func updateRoutine(_ id: String, draft: RoutineDraft) async throws { try await client.updateRoutine(id: id, draft: draft) }
    func setEnabled(_ id: String, enabled: Bool) async throws { try await client.setEnabled(id: id, enabled: enabled) }
    func deleteRoutine(_ id: String) async throws { try await client.deleteRoutine(id: id) }
    func runNow(_ id: String, key: String) async throws -> Bool { try await client.runNow(id: id, key: key).boolValue }
    func runs(_ id: String, before: String?) async throws -> [ListRoutineRunsDataItem] { try await client.runs(id: id, before: before) }
    func transcript(routineId: String, runId: String) async throws -> GetRoutineRunTranscriptData {
        try await client.transcript(routineId: routineId, runId: runId)
    }
    func scopeOptions() async throws -> [GetScopeCatalogDataItem] { try await client.scopeOptions() }
    func templates() async throws -> [ListRoutineTemplatesDataItem] { try await client.templates() }
    func enableTemplate(app: String, key: String, time: String?, timezone: String?) async throws {
        try await client.enableTemplate(app: app, key: key, time: time, timezone: timezone)
    }
    func events() async throws -> [ListRoutineEventsDataItem] { try await client.events() }

    func memoryTree(_ agentId: String) async throws -> GetAgentMemoryTreeData { try await client.memoryTree(agentId: agentId) }
    func memoryFile(_ agentId: String, path: String) async throws -> GetAgentMemoryFileData { try await client.memoryFile(agentId: agentId, path: path) }
    func saveMemoryFile(_ agentId: String, path: String, content: String) async throws {
        try await client.saveMemoryFile(agentId: agentId, path: path, content: content)
    }
    func searchMemory(_ agentId: String, query: String) async throws -> [SearchAgentMemoryDataHitsItem] {
        try await client.searchMemory(agentId: agentId, query: query)
    }
    func forget(_ agentId: String, threadHandle: String) async throws -> Int64 {
        try await client.forget(agentId: agentId, threadHandle: threadHandle).int64Value
    }
    func createMemory(_ draft: MemoryDraft, key: String) async throws { try await client.createMemory(draft: draft, key: key) }
    func deleteMemory(type: String, name: String) async throws { try await client.deleteMemory(type: type, name: name) }

    func knowledge(_ agentId: String) async throws -> [GetAgentKnowledgeDataItem] { try await client.knowledge(agentId: agentId) }
    func activity(_ agentId: String, before: String?) async throws -> [GetAgentActivityDataItem] {
        try await client.activity(agentId: agentId, before: before)
    }
    func settings(_ agentId: String) async throws -> CreateAgentData { try await client.settings(agentId: agentId) }
    func saveSettings(_ agentId: String, draft: SettingsDraft) async throws -> CreateAgentData {
        try await client.saveSettings(agentId: agentId, draft: draft)
    }
    func setColor(_ agentId: String, slot: Int32) async throws -> CreateAgentData { try await client.setColor(agentId: agentId, slot: slot) }
    func setPicture(_ agentId: String, data: Data, contentType: String) async throws {
        _ = try await client.setPicture(agentId: agentId, bytes: LiveWorkspaceClient.bytes(data), contentType: contentType)
    }
    func removePicture(_ agentId: String) async throws { _ = try await client.removePicture(agentId: agentId) }

    /// True when archived; false when the server refused (the agent still owns skills or routines).
    func archive(_ agentId: String) async throws -> Bool {
        let outcome = try await client.archive(agentId: agentId)
        if case .archived = onEnum(of: outcome) { return true }
        return false
    }

    func models() async throws -> [ModelOption] { try await client.models() }

    // ---- offline copies ------------------------------------------------------------------

    private func copy<T, U: AnyObject>(_ c: CachedAgents<U>?) -> Cached<T>? {
        guard let c, let v = c.value as? T else { return nil }
        return Cached(value: v, stale: c.stale)
    }

    func cachedDirectory() -> Cached<[ListAgentsDataItem]>? { copy(cache?.directory()) }
    func storeDirectory(_ v: [ListAgentsDataItem]) { cache?.putDirectory(v: v) }
    func cachedPage(_ key: String) -> Cached<AgentPage>? { copy(cache?.page(key: key)) }
    func storePage(_ key: String, _ v: AgentPage) { cache?.putPage(key: key, v: v) }
    func cachedSkills(_ agentId: String) -> Cached<SkillsSnapshot>? { copy(cache?.skills(agentId: agentId)) }
    func storeSkills(_ agentId: String, _ v: SkillsSnapshot) { cache?.putSkills(agentId: agentId, v: v) }
    func cachedRoutines(_ agentId: String) -> Cached<[ListRoutinesDataItem]>? { copy(cache?.routines(agentId: agentId)) }
    func storeRoutines(_ agentId: String, _ v: [ListRoutinesDataItem]) { cache?.putRoutines(agentId: agentId, v: v) }
    func cachedKnowledge(_ agentId: String) -> Cached<[GetAgentKnowledgeDataItem]>? { copy(cache?.knowledge(agentId: agentId)) }
    func storeKnowledge(_ agentId: String, _ v: [GetAgentKnowledgeDataItem]) { cache?.putKnowledge(agentId: agentId, v: v) }
    func cachedMemoryTree(_ agentId: String) -> Cached<GetAgentMemoryTreeData>? { copy(cache?.memoryTree(agentId: agentId)) }
    func storeMemoryTree(_ agentId: String, _ v: GetAgentMemoryTreeData) { cache?.putMemoryTree(agentId: agentId, v: v) }
    func cachedActivity(_ agentId: String) -> Cached<[GetAgentActivityDataItem]>? { copy(cache?.activity(agentId: agentId)) }
    func storeActivity(_ agentId: String, _ v: [GetAgentActivityDataItem]) { cache?.putActivity(agentId: agentId, v: v) }
}

/// The agent screens of one session: the service, the message on screen (kept here so a
/// toast outlives the screen that raised it) and the realtime changes for the open screens.
@MainActor
@Observable
final class AgentsSession {
    let service: AgentsService
    private let offline: () -> Bool
    var notice: (id: UUID, value: AgentNotice)?
    @ObservationIgnored private var listeners: [(owner: KnowledgeSession.Weak, handle: (AgentChange) -> Void)] = []
    @ObservationIgnored nonisolated(unsafe) private var task: Task<Void, Never>?

    init(service: AgentsService, offline: @escaping () -> Bool) {
        self.service = service
        self.offline = offline
        task = Task { [weak self] in
            guard let stream = self?.service.changes() else { return }
            for await change in stream { self?.dispatch(change) }
        }
    }

    deinit { task?.cancel() }

    var isOffline: Bool { offline() }

    func notify(_ n: AgentNotice) { notice = (UUID(), n) }

    /// Calls [l] on every agent change while [owner] lives.
    func listen(_ owner: AnyObject, _ l: @escaping (AgentChange) -> Void) {
        listeners.removeAll { $0.owner.value == nil }
        listeners.append((KnowledgeSession.Weak(value: owner), l))
    }

    func dispatch(_ change: AgentChange) {
        listeners.removeAll { $0.owner.value == nil }
        for l in listeners { l.handle(change) }
    }
}
