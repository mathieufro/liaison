// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// Epoch milliseconds now (the screens read "Next run" and relative times against it).
func agentsNowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

extension RequestKeys {
    /// Runs [block] as one keyed write: the key stays while the request may have run.
    @MainActor
    func keyed<T>(_ action: String, payload: String, _ block: (String) async throws -> T) async throws -> T {
        let key = key(action: action, payload: payload)
        do {
            let v = try await block(key)
            answered(action: action)
            return v
        } catch {
            failed(action: action, error: kotlinError(error))
            throw error
        }
    }
}

// ---- directory -----------------------------------------------------------------------------

/// The agent switcher: every agent, and a search across agents, skills, routines and memory.
@MainActor
@Observable
final class AgentsDirectoryModel {
    private let session: AgentsSession
    var agents = AgentLoad<[ListAgentsDataItem]>()
    var query = ""
    var results: SearchAgentsData?
    var searching = false
    var searchFailed = false
    var canCreate = false
    @ObservationIgnored private var searchTask: Task<Void, Never>?

    init(session: AgentsSession) { self.session = session }

    private var service: AgentsService { session.service }

    func start() async {
        if agents.value == nil, let c = service.cachedDirectory() { agents = AgentLoad(value: c.value, loading: true, stale: c.stale) }
        canCreate = AgentAccess.companion.canCreateAgent(scopes: await service.scopes())
        await load()
    }

    func retry() { Task { await load() } }

    private func load() async {
        do {
            let all = try await service.directory()
            agents = AgentLoad(value: all, loading: false)
            service.storeDirectory(all)
        } catch {
            agents = agents.failed(error)
        }
    }

    /// The search runs after a pause in typing; an empty query shows the directory.
    func setQuery(_ q: String) {
        query = q
        searchFailed = false
        searchTask?.cancel()
        if q.trimmingCharacters(in: .whitespaces).isEmpty {
            results = nil
            searching = false
            return
        }
        if session.isOffline { return }
        searchTask = Task {
            try? await Task.sleep(for: .milliseconds(300))
            if Task.isCancelled { return }
            searching = true
            do {
                let r = try await service.search(q)
                if query == q { results = r }
            } catch {
                if !Task.isCancelled { searchFailed = true }
            }
            searching = false
        }
    }
}

// ---- the agent page ------------------------------------------------------------------------

/// One agent's page: the header read, the access rules, and each tab's read on first opening
/// (then kept, refreshed by realtime). Writes refuse offline; creates and Run now are keyed in
/// their own screens; on/off and settings are set-style.
@MainActor
@Observable
final class AgentPageModel {
    let session: AgentsSession
    let handle: String
    private let now: () -> Int64
    var page = AgentLoad<AgentPage>()
    var access: AgentAccess?
    var tab: AgentTab = .overview
    var definition = AgentLoad<GetAgentDefinitionData>.idle
    var showInstructions = false
    var skills = AgentLoad<SkillsSnapshot>()
    var routines = AgentLoad<[ListRoutinesDataItem]>()
    var templates: [ListRoutineTemplatesDataItem] = []
    var memory = AgentLoad<GetAgentMemoryTreeData>()
    var memoryQuery = ""
    var memoryHits = AgentLoad<[SearchAgentMemoryDataHitsItem]>.idle
    var knowledge = AgentLoad<[GetAgentKnowledgeDataItem]>()
    var activity = AgentLoad<ActivityPages>()
    var loadingMore = false
    var moreFailed = false
    var settings = AgentLoad<CreateAgentData>()
    var draft: SettingsForm?
    var models: [ModelOption] = []
    var saving = false
    var busy: Set<String> = []
    var archived = false
    @ObservationIgnored private var loaded: Set<AgentTab> = []
    @ObservationIgnored private var started = false

    init(session: AgentsSession, handle: String, now: @escaping () -> Int64 = agentsNowMs) {
        self.session = session
        self.handle = handle
        self.now = now
        session.listen(self) { [weak self] in self?.onChange($0) }
    }

    private var service: AgentsService { session.service }
    var agentId: String? { page.value?.id }
    var nowMs: Int64 { now() }

    /// The first opening only: a screen coming back into view keeps its tab (and re-reads it).
    func start(asked: AgentTab?) async {
        if started { return }
        started = true
        if page.value == nil, let c = service.cachedPage(handle) {
            page = AgentLoad(value: c.value, loading: true, stale: c.stale)
            await settle(c.value, asked: asked)
        }
        await loadPage(asked: asked)
    }

    func retry() {
        Task {
            await loadPage(asked: tab)
            loaded.removeAll()
            select(tab)
        }
    }

    private func loadPage(asked: AgentTab?) async {
        do {
            let p = try await service.open(handle)
            page = AgentLoad(value: p, loading: false)
            service.storePage(handle, p)
            await settle(p, asked: asked ?? tab)
        } catch {
            page = page.failed(error)
        }
    }

    private func settle(_ p: AgentPage, asked: AgentTab?) async {
        let a = SwiftAgents.shared.access(kind: p.detail.kind, ownerUserId: p.detail.ownerUserId, viewerId: service.selfId, scopes: await service.scopes())
        access = a
        let landing = a.landingTab(asked: asked)
        select(landing)
    }

    /// Opens [t] (one the person may see) and reads it the first time.
    func select(_ t: AgentTab) {
        guard let access, access.visibleTabs.contains(t) else { return }
        tab = t
        guard !loaded.contains(t), let id = agentId else { return }
        loaded.insert(t)
        Task {
            switch t {
            case .overview: break
            case .skills: await loadSkills(id)
            case .routines: await loadRoutines(id)
            case .memory: await loadMemory(id)
            case .knowledge: await loadKnowledge(id)
            case .activity: await loadActivity(id)
            case .settings: await loadSettings(id)
            }
        }
    }

    /// A realtime frame: a routine row patched in place; a skill change re-reads the list.
    func onChange(_ change: AgentChange) {
        guard let id = agentId else { return }
        switch onEnum(of: change) {
        case .skillUpdated: if loaded.contains(.skills) { Task { await loadSkills(id) } }
        case .resync:
            Task { await loadPage(asked: tab) }
            loaded.removeAll()
            select(tab)
        case .routineChanged: if loaded.contains(.routines) { Task { await loadRoutines(id) } }
        default:
            if let list = routines.value { routines.value = SwiftAgents.shared.apply(routines: list, change: change) }
        }
    }

    // ---- tab reads ---------------------------------------------------------------------------

    func loadSkills(_ id: String) async {
        if skills.value == nil, let c = service.cachedSkills(id) { skills = AgentLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let v = try await service.skills(id)
            skills = AgentLoad(value: v, loading: false)
            service.storeSkills(id, v)
        } catch { skills = skills.failed(error) }
    }

    func loadRoutines(_ id: String) async {
        if routines.value == nil, let c = service.cachedRoutines(id) { routines = AgentLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let v = try await service.routines(id)
            routines = AgentLoad(value: v, loading: false)
            service.storeRoutines(id, v)
        } catch { routines = routines.failed(error) }
        if access?.showsTemplates == true, let t = try? await service.templates() { templates = t }
    }

    func loadMemory(_ id: String) async {
        if memory.value == nil, let c = service.cachedMemoryTree(id) { memory = AgentLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let v = try await service.memoryTree(id)
            memory = AgentLoad(value: v, loading: false)
            service.storeMemoryTree(id, v)
        } catch { memory = memory.failed(error) }
    }

    func loadKnowledge(_ id: String) async {
        if knowledge.value == nil, let c = service.cachedKnowledge(id) { knowledge = AgentLoad(value: c.value, loading: true, stale: c.stale) }
        do {
            let v = try await service.knowledge(id)
            knowledge = AgentLoad(value: v, loading: false)
            service.storeKnowledge(id, v)
        } catch { knowledge = knowledge.failed(error) }
    }

    func loadActivity(_ id: String) async {
        if activity.value == nil, let c = service.cachedActivity(id) {
            activity = AgentLoad(value: SwiftAgentsJson.shared.pages(first: c.value), loading: true, stale: c.stale)
        }
        do {
            let first = try await service.activity(id, before: nil)
            activity = AgentLoad(value: SwiftAgentsJson.shared.pages(first: first), loading: false)
            service.storeActivity(id, first)
        } catch { activity = activity.failed(error) }
    }

    func loadSettings(_ id: String) async {
        do {
            let v = try await service.settings(id)
            settings = AgentLoad(value: v, loading: false)
            draft = SettingsForm(v)
        } catch { settings = settings.failed(error) }
        if let m = try? await service.models() { models = m }
    }

    /// Load more activity, by the oldest row's time.
    func loadMore() {
        guard let id = agentId, let pages = activity.value, !loadingMore, pages.hasMore else { return }
        loadingMore = true
        moreFailed = false
        Task {
            do {
                let older = try await service.activity(id, before: pages.before)
                activity.value = pages.appended(older: older)
            } catch { moreFailed = true }
            loadingMore = false
        }
    }

    func toggleInstructions() {
        guard let id = agentId else { return }
        showInstructions.toggle()
        guard showInstructions, definition.value == nil else { return }
        definition = AgentLoad()
        Task {
            do { definition = AgentLoad(value: try await service.definition(id), loading: false) } catch { definition = definition.failed(error) }
        }
    }

    // ---- writes ------------------------------------------------------------------------------

    private func write(_ key: String, _ block: @escaping () async -> Void) {
        if session.isOffline { return session.notify(.offline) }
        if busy.contains(key) { return }
        busy.insert(key)
        Task {
            await block()
            busy.remove(key)
        }
    }

    /// Message: the DM with this agent.
    func message(_ onThread: @escaping (String) -> Void) {
        guard let id = agentId else { return }
        write("message") { [self] in
            do { onThread(try await service.message(id)) } catch { session.notify(.messageFailed) }
        }
    }

    /// The channels the person may add this agent to (not those it is in already).
    func channelOptions() async -> [ChannelOption]? {
        if session.isOffline {
            session.notify(.offline)
            return nil
        }
        guard let p = page.value else { return nil }
        return try? await service.channels(except: Set(p.detail.channels.map(\.id)))
    }

    func addToChannel(_ channel: ChannelOption) {
        guard let id = agentId else { return }
        write("channel") { [self] in
            do {
                try await service.addToChannel(threadId: channel.id, agentId: id)
                session.notify(.addedToChannel(channel.name))
                await loadPage(asked: tab)
            } catch { session.notify(.addFailed) }
        }
    }

    /// An app skill on/off: the server flips it, so the list is read again rather than resent blind.
    func toggleAppSkill(_ row: SkillRowView) {
        guard let id = agentId, let app = row.skill.appName else { return }
        write("skill:\(row.key)") { [self] in
            do { _ = try await service.toggleAppSkill(app: app, name: row.skill.name) } catch { session.notify(.toggleFailed) }
            await loadSkills(id)
        }
    }

    /// On / Off sends the target state; the row shows it at once and settles on the answer.
    func setRoutineEnabled(_ routineId: String, _ enabled: Bool) {
        let key = "routine:\(routineId)"
        guard !session.isOffline, !busy.contains(key) else { return write(key) {} }
        let before = routines.value
        routines.value = before?.map { $0.id == routineId ? SwiftAgentsJson.shared.withEnabled(r: $0, enabled: enabled) : $0 }
        write(key) { [self] in
            do { try await service.setEnabled(routineId, enabled: enabled) } catch {
                routines.value = before
                session.notify(.saveFailed)
            }
        }
    }

    func enableTemplate(_ t: ListRoutineTemplatesDataItem, time: String?) {
        guard let id = agentId else { return }
        write("template:\(t.appName)/\(t.templateKey)") { [self] in
            do {
                try await service.enableTemplate(app: t.appName, key: t.templateKey, time: time, timezone: TimeZones.shared.device())
                session.notify(.templateOn)
                await loadRoutines(id)
            } catch { session.notify(.templateFailed) }
        }
    }

    func reloadSkills() { if let id = agentId { Task { await loadSkills(id) } } }
    func reloadRoutines() { if let id = agentId { Task { await loadRoutines(id) } } }
    func reloadMemory() { if let id = agentId { Task { await loadMemory(id) } } }

    // ---- memory ------------------------------------------------------------------------------

    func setMemoryQuery(_ q: String) {
        memoryQuery = q
        if q.trimmingCharacters(in: .whitespaces).isEmpty { memoryHits = .idle }
    }

    func searchMemory() {
        guard let id = agentId else { return }
        let q = memoryQuery.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        if session.isOffline { return session.notify(.offline) }
        memoryHits = AgentLoad()
        Task {
            do { memoryHits = AgentLoad(value: try await service.searchMemory(id, query: q), loading: false) } catch { memoryHits = memoryHits.failed(error) }
        }
    }

    // ---- settings ----------------------------------------------------------------------------

    /// One PATCH with every field shown (set-style: a resend is harmless).
    func saveSettings() {
        guard let id = agentId, let d = draft, d.canSave, !saving else { return }
        if session.isOffline { return session.notify(.offline) }
        saving = true
        Task {
            do {
                let saved = try await service.saveSettings(id, draft: d.core)
                settings = AgentLoad(value: saved, loading: false)
                draft = SettingsForm(saved)
                session.notify(.saved)
                await loadPage(asked: tab)
            } catch { session.notify(.saveFailed) }
            saving = false
        }
    }

    func setColor(_ slot: Int32) {
        guard let id = agentId else { return }
        write("color") { [self] in
            do {
                let saved = try await service.setColor(id, slot: slot)
                settings = AgentLoad(value: saved, loading: false)
                draft?.color = Int(slot)
                await loadPage(asked: tab)
            } catch { session.notify(.colorFailed) }
        }
    }

    /// A picture from the photo picker: refused before sending when too large or not an image the server takes.
    func setPicture(_ data: Data, contentType: String?) {
        guard let id = agentId else { return }
        if let r = SwiftAgents.shared.pictureRefusal(contentType: contentType, sizeBytes: Int64(data.count)) { return session.notify(.picture(r)) }
        write("picture") { [self] in
            do {
                try await service.setPicture(id, data: data, contentType: contentType ?? "")
                await loadPage(asked: tab)
            } catch { session.notify(.picture(nil)) }
        }
    }

    func removePicture() {
        guard let id = agentId else { return }
        write("picture") { [self] in
            do {
                try await service.removePicture(id)
                await loadPage(asked: tab)
            } catch { session.notify(.picture(nil)) }
        }
    }

    func archive(_ onDone: @escaping () -> Void) {
        guard let id = agentId else { return }
        write("archive") { [self] in
            do {
                if try await service.archive(id) {
                    archived = true
                    session.notify(.archived)
                    onDone()
                } else {
                    session.notify(.archiveBlocked)
                }
            } catch { session.notify(.archiveFailed) }
        }
    }
}

// ---- forms as Swift values (the core's drafts have no default arguments in Swift) -----------

/// The Settings form (the core's [SettingsDraft]).
struct SettingsForm: Equatable {
    var displayName = ""
    var purpose = ""
    var instructions = ""
    var modelId: String?
    var color: Int?

    init(_ s: CreateAgentData) {
        displayName = s.displayName
        purpose = s.purpose
        instructions = s.systemPrompt
        modelId = s.modelPreference
        color = s.avatarColor.map { Int($0.int64Value) }
    }

    var canSave: Bool { core.canSave }

    var core: SettingsDraft {
        SettingsDraft(displayName: displayName, purpose: purpose, instructions: instructions, modelId: modelId, color: color.map { KotlinInt(int: Int32($0)) })
    }
}
