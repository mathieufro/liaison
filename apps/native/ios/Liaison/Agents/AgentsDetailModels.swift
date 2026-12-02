// SPDX-License-Identifier: FSL-1.1-ALv2
import Foundation
import Observation
@preconcurrency import LiaisonCore

/// A routine's name as people read it: its title when it has one (web `routineLabel`).
func routineLabel(_ r: ListRoutinesDataItem) -> String {
    if let t = r.title, !t.trimmingCharacters(in: .whitespaces).isEmpty { return t }
    return r.name
}

// ---- one routine ---------------------------------------------------------------------------

/// A routine's detail: what it does, its schedule, On / Off, Run now (keyed), its runs, Delete.
@MainActor
@Observable
final class RoutineModel {
    private let session: AgentsSession
    let agentId: String?
    let routineId: String
    var routine = AgentLoad<ListRoutinesDataItem>()
    var runs = AgentLoad<[ListRoutineRunsDataItem]>()
    var hasMore = false
    var loadingOlder = false
    var olderFailed = false
    var running = false
    var busy = false
    var deleted = false
    @ObservationIgnored let keys = RequestKeys()

    init(session: AgentsSession, agentId: String?, routineId: String) {
        self.session = session
        self.agentId = agentId
        self.routineId = routineId
        session.listen(self) { [weak self] in self?.onChange($0) }
    }

    private var service: AgentsService { session.service }

    func start() async {
        if routine.value == nil, let agentId, let r = service.cachedRoutines(agentId)?.value.first(where: { $0.id == routineId }) {
            routine = AgentLoad(value: r, loading: true, stale: true)
        }
        await load()
    }

    func retry() { Task { await load() } }

    func load() async {
        do {
            routine = AgentLoad(value: try await service.routine(agentId: agentId, id: routineId), loading: false)
        } catch {
            routine = routine.failed(error)
            return
        }
        do {
            let r = try await service.runs(routineId, before: nil)
            runs = AgentLoad(value: r, loading: false)
            hasMore = r.count >= Int(Routines.shared.RUN_PAGE)
        } catch { runs = runs.failed(error) }
    }

    func onChange(_ change: AgentChange) {
        guard change.concernsRoutine(id: routineId) else { return }
        switch onEnum(of: change) {
        case .routineRun(let run) where run.status != "running": Task { await load() }
        case .resync, .routineChanged: Task { await load() }
        default:
            if let r = routine.value, let patched = SwiftAgents.shared.apply(routines: [r], change: change).first { routine.value = patched }
        }
    }

    func loadOlder() {
        guard let loaded = runs.value, !loadingOlder, hasMore else { return }
        loadingOlder = true
        olderFailed = false
        Task {
            do {
                let older = try await service.runs(routineId, before: loaded.last?.id)
                runs.value = Routines.shared.appendRuns(loaded: loaded, older: older)
                hasMore = older.count >= Int(Routines.shared.RUN_PAGE)
            } catch { olderFailed = true }
            loadingOlder = false
        }
    }

    /// Run now: one run per press, the key kept until an answer (a lost answer never starts a second run).
    func runNow() {
        guard !running else { return }
        if session.isOffline { return session.notify(.offline) }
        running = true
        Task {
            do {
                _ = try await keys.keyed("run-now", payload: routineId) { key in try await service.runNow(routineId, key: key) }
                session.notify(.runQueued)
            } catch { session.notify(.runFailed) }
            running = false
        }
    }

    func setEnabled(_ enabled: Bool) {
        guard let r = routine.value, !busy else { return }
        if session.isOffline { return session.notify(.offline) }
        busy = true
        routine.value = SwiftAgentsJson.shared.withEnabled(r: r, enabled: enabled)
        Task {
            do { try await service.setEnabled(routineId, enabled: enabled) } catch {
                routine.value = r
                session.notify(.saveFailed)
            }
            busy = false
        }
    }

    func delete(_ onDone: @escaping () -> Void) {
        guard !busy else { return }
        if session.isOffline { return session.notify(.offline) }
        busy = true
        Task {
            do {
                try await service.deleteRoutine(routineId)
                deleted = true
                onDone()
            } catch { session.notify(.deleteFailed) }
            busy = false
        }
    }
}

/// One run's transcript, read on demand (never cached).
@MainActor
@Observable
final class RunModel {
    private let session: AgentsSession
    let routineId: String
    let runId: String
    var transcript = AgentLoad<GetRoutineRunTranscriptData>()

    init(session: AgentsSession, routineId: String, runId: String) {
        self.session = session
        self.routineId = routineId
        self.runId = runId
    }

    func start() async {
        transcript.loading = true
        transcript.problem = nil
        do {
            transcript = AgentLoad(value: try await session.service.transcript(routineId: routineId, runId: runId), loading: false)
        } catch { transcript = transcript.failed(error) }
    }
}

// ---- routine form --------------------------------------------------------------------------

/// The New / Edit routine form as a Swift value (the core's [RoutineDraft]: what is sent is what the form shows).
struct RoutineForm: Equatable {
    var name = ""
    var description = ""
    var prompt = ""
    var trigger: RoutineTrigger = .schedule
    var preset: SchedulePreset = .daily
    var time = "09:00"
    var dayOfWeek = 1
    var customCron = ""
    var runAt = ""
    var event = ""
    var timezone = "UTC"
    var scopes: [String] = []
    var approver = "default"
    var modelId: String?
    var reasoning: String?
    var enabled = true

    init(_ d: RoutineDraft) {
        name = d.name
        description = d.description_
        prompt = d.prompt
        trigger = d.trigger
        preset = d.preset
        time = d.time
        dayOfWeek = Int(d.dayOfWeek)
        customCron = d.customCron
        runAt = d.runAt
        event = d.event
        timezone = d.timezone
        scopes = d.scopes
        approver = d.approver
        modelId = d.modelId
        reasoning = d.reasoning
        enabled = d.enabled
    }

    var core: RoutineDraft {
        RoutineDraft(
            name: name, description: description, prompt: prompt, trigger: trigger, preset: preset, time: time,
            dayOfWeek: Int32(dayOfWeek), customCron: customCron, runAt: runAt, event: event, timezone: timezone, scopes: scopes,
            approver: approver, modelId: modelId, reasoning: reasoning, enabled: enabled)
    }

    func problems(_ nowMs: Int64) -> [RoutineProblem] { core.problems(nowMs: nowMs) }
}

/// New routine (keyed create) and Edit routine (the whole form, set-style).
@MainActor
@Observable
final class RoutineFormModel {
    private let session: AgentsSession
    let agentId: String
    let routineId: String?
    private let now: () -> Int64
    var draft: RoutineForm
    var loading: Bool
    var problem: AgentProblem?
    var shown: [RoutineProblem] = []
    var scopeOptions: [GetScopeCatalogDataItem] = []
    var events: [ListRoutineEventsDataItem] = []
    var models: [ModelOption] = []
    var saving = false
    @ObservationIgnored let keys = RequestKeys()

    init(session: AgentsSession, agentId: String, routineId: String?, now: @escaping () -> Int64 = agentsNowMs) {
        self.session = session
        self.agentId = agentId
        self.routineId = routineId
        self.now = now
        draft = RoutineForm(SwiftAgents.shared.doNewRoutine())
        loading = routineId != nil
    }

    private var service: AgentsService { session.service }

    func start() async {
        if let routineId {
            do {
                draft = RoutineForm(SwiftAgents.shared.editRoutine(r: try await service.routine(agentId: agentId, id: routineId)))
                loading = false
            } catch {
                loading = false
                problem = AgentProblem.of(error)
            }
        }
        if let o = try? await service.scopeOptions() { scopeOptions = o }
        if let m = try? await service.models() { models = m }
        if let e = try? await service.events() { events = e }
    }

    func edit(_ d: RoutineForm) {
        draft = d
        if !shown.isEmpty { shown = d.problems(now()) }
    }

    func save(_ onDone: @escaping (String) -> Void) {
        guard !saving else { return }
        let problems = draft.problems(now())
        if !problems.isEmpty {
            shown = problems
            return
        }
        if session.isOffline { return session.notify(.offline) }
        saving = true
        shown = []
        let core = draft.core
        Task {
            do {
                if let routineId {
                    try await service.updateRoutine(routineId, draft: core)
                    onDone(routineId)
                } else {
                    let id = try await keys.keyed("create", payload: core.description) { key in
                        try await service.createRoutine(agentId: agentId, draft: core, key: key)
                    }
                    onDone(id)
                }
            } catch { session.notify(.saveFailed) }
            saving = false
        }
    }
}

// ---- skills --------------------------------------------------------------------------------

/// A skill's detail: an agent's own (edit, fork, delete when it may) or an app's (read, on/off).
@MainActor
@Observable
final class SkillModel {
    private let session: AgentsSession
    let agentId: String
    let key: String
    var row = AgentLoad<SkillRowView>()
    var appSkill: GetAppSkillData?
    var busy = false

    init(session: AgentsSession, agentId: String, key: String) {
        self.session = session
        self.agentId = agentId
        self.key = key
    }

    private var service: AgentsService { session.service }

    private func find(_ s: SkillsSnapshot) -> SkillRowView? { (s.sections.own + s.sections.app).first { $0.key == key } }

    func start() async {
        if row.value == nil, let c = service.cachedSkills(agentId), let r = find(c.value) { row = AgentLoad(value: r, loading: true, stale: true) }
        await load()
    }

    func retry() { Task { await load() } }

    private func load() async {
        do {
            guard let r = find(try await service.skills(agentId)) else { throw KnowledgeCallError.http(404) }
            row = AgentLoad(value: r, loading: false)
            if r.isApp, let app = r.skill.appName, let a = try? await service.appSkill(app: app, name: r.skill.name) { appSkill = a }
        } catch { row = row.failed(error) }
    }

    private func act(_ block: @escaping () async -> Void) {
        if session.isOffline { return session.notify(.offline) }
        guard !busy else { return }
        busy = true
        Task {
            await block()
            busy = false
        }
    }

    func toggle() {
        guard let r = row.value, let app = r.skill.appName else { return }
        act { [self] in
            do { _ = try await service.toggleAppSkill(app: app, name: r.skill.name) } catch { session.notify(.toggleFailed) }
            await load()
        }
    }

    func fork(_ onDone: @escaping (String) -> Void) {
        guard let id = row.value?.skill.id else { return }
        act { [self] in
            do { onDone(try await service.forkSkill(id)) } catch { session.notify(.saveFailed) }
        }
    }

    func delete(_ onDone: @escaping () -> Void) {
        guard let id = row.value?.skill.id else { return }
        act { [self] in
            do {
                try await service.deleteSkill(id)
                onDone()
            } catch { session.notify(.deleteFailed) }
        }
    }
}

/// The New / Edit skill form as a Swift value (the core's [SkillDraft]).
struct SkillForm: Equatable {
    var name = ""
    var description = ""
    var body = ""
    var domain = ""

    var core: SkillDraft { SkillDraft(name: name, description: description, body: body, domain: domain) }
    func problems() -> [SkillProblem] { core.problems() }
}

/// New skill (keyed create, the agent's own) and Edit skill (set-style PUT).
@MainActor
@Observable
final class SkillFormModel {
    private let session: AgentsSession
    let agentId: String
    let skillId: String?
    var draft = SkillForm()
    var loading: Bool
    var problem: AgentProblem?
    var shown: [SkillProblem] = []
    var saving = false
    @ObservationIgnored let keys = RequestKeys()

    init(session: AgentsSession, agentId: String, skillId: String?) {
        self.session = session
        self.agentId = agentId
        self.skillId = skillId
        loading = skillId != nil
    }

    private var service: AgentsService { session.service }

    func start() async {
        guard let skillId else { return }
        do {
            guard let s = try await service.skills(agentId).skills.first(where: { $0.id == skillId }) else { throw KnowledgeCallError.http(404) }
            draft = SkillForm(name: s.name, description: s.description_, body: s.body, domain: s.domain ?? "")
            loading = false
        } catch {
            loading = false
            problem = AgentProblem.of(error)
        }
    }

    func edit(_ d: SkillForm) {
        draft = d
        if !shown.isEmpty { shown = d.problems() }
    }

    func save(_ onDone: @escaping (String) -> Void) {
        guard !saving else { return }
        let problems = draft.problems()
        if !problems.isEmpty {
            shown = problems
            return
        }
        if session.isOffline { return session.notify(.offline) }
        saving = true
        shown = []
        let core = draft.core
        Task {
            do {
                if let skillId {
                    try await service.updateSkill(skillId, draft: core)
                    onDone(skillId)
                } else {
                    let id = try await keys.keyed("create", payload: core.description) { key in
                        try await service.createSkill(agentId: agentId, draft: core, key: key)
                    }
                    onDone(id)
                }
            } catch { session.notify(.saveFailed) }
            saving = false
        }
    }
}

// ---- memory --------------------------------------------------------------------------------

/// A memory file: read, edit (any but a conversation summary), forget its conversation, delete a typed entry.
@MainActor
@Observable
final class MemoryFileModel {
    private let session: AgentsSession
    let agentId: String
    let path: String
    var file = AgentLoad<GetAgentMemoryFileData>()
    var text = ""
    var editing = false
    var saving = false
    var busy = false

    init(session: AgentsSession, agentId: String, path: String) {
        self.session = session
        self.agentId = agentId
        self.path = path
    }

    private var service: AgentsService { session.service }
    var editable: Bool { AgentMemory.shared.editable(path: path) }
    var threadHandle: String? { AgentMemory.shared.threadHandleOf(path: path) }
    var typedEntry: (type: String, name: String)? {
        guard let p = AgentMemory.shared.typedEntry(path: path), let t = p.first as? String, let n = p.second as? String else { return nil }
        return (t, n)
    }

    func start() async {
        do {
            let f = try await service.memoryFile(agentId, path: path)
            file = AgentLoad(value: f, loading: false)
            if !editing { text = f.content }
        } catch { file = file.failed(error) }
    }

    func startEditing() {
        editing = true
        text = file.value?.content ?? text
    }

    func cancelEditing() {
        editing = false
        text = file.value?.content ?? ""
    }

    /// Saves the whole content (set-style); only the text the person typed is sent.
    func save() {
        guard editing, !saving else { return }
        if session.isOffline { return session.notify(.offline) }
        saving = true
        let content = text
        Task {
            do {
                try await service.saveMemoryFile(agentId, path: path, content: content)
                file = AgentLoad(value: GetAgentMemoryFileData(content: content, path: path), loading: false)
                editing = false
                session.notify(.saved)
            } catch { session.notify(.saveFailed) }
            saving = false
        }
    }

    private func act(_ block: @escaping () async -> Void) {
        if session.isOffline { return session.notify(.offline) }
        guard !busy else { return }
        busy = true
        Task {
            await block()
            busy = false
        }
    }

    func forget(_ onDone: @escaping () -> Void) {
        guard let handle = threadHandle else { return }
        act { [self] in
            do {
                _ = try await service.forget(agentId, threadHandle: handle)
                session.notify(.forgotten)
                onDone()
            } catch { session.notify(.forgetFailed) }
        }
    }

    func delete(_ onDone: @escaping () -> Void) {
        guard let entry = typedEntry else { return }
        act { [self] in
            do {
                try await service.deleteMemory(type: entry.type, name: entry.name)
                onDone()
            } catch { session.notify(.deleteFailed) }
        }
    }
}

/// A memory entry form as a Swift value (the core's [MemoryDraft]).
struct MemoryForm: Equatable {
    var type: ListMemoriesDataItemType = .project
    var name = ""
    var description = ""
    var content = ""

    var core: MemoryDraft { MemoryDraft(type: type, name: name, description: description, content: content) }
}

/// New memory (`POST /api/agent/memories`, keyed): the tree reads it back as `<type>/<name>.md`.
@MainActor
@Observable
final class MemoryFormModel {
    private let session: AgentsSession
    var draft = MemoryForm()
    var shown = false
    var saving = false
    @ObservationIgnored let keys = RequestKeys()

    init(session: AgentsSession) { self.session = session }

    func save(_ onDone: @escaping () -> Void) {
        guard !saving else { return }
        let core = draft.core
        if !core.problems().isEmpty {
            shown = true
            return
        }
        if session.isOffline { return session.notify(.offline) }
        saving = true
        Task {
            do {
                try await keys.keyed("create", payload: core.description) { key in try await session.service.createMemory(core, key: key) }
                onDone()
            } catch { session.notify(.saveFailed) }
            saving = false
        }
    }
}

// ---- new agent -----------------------------------------------------------------------------

/// The New agent form as a Swift value (the core's [NewAgentDraft]).
struct NewAgentForm: Equatable {
    var displayName = ""
    var handle = ""
    var purpose = ""
    var instructions = ""

    var core: NewAgentDraft { NewAgentDraft(displayName: displayName, handle: handle, purpose: purpose, instructions: instructions) }
}

/// New agent (admins): keyed create; the handle is fixed after creation.
@MainActor
@Observable
final class NewAgentModel {
    private let session: AgentsSession
    var draft = NewAgentForm() {
        didSet { handleTaken = false }
    }
    var shown = false
    var saving = false
    var handleTaken = false
    @ObservationIgnored let keys = RequestKeys()

    init(session: AgentsSession) { self.session = session }

    func create(_ onDone: @escaping (String) -> Void) {
        guard !saving else { return }
        let core = draft.core
        guard core.canCreate else {
            shown = true
            return
        }
        if session.isOffline { return session.notify(.offline) }
        saving = true
        Task {
            do {
                _ = try await keys.keyed("create", payload: core.description) { key in try await session.service.createAgent(core, key: key) }
                onDone(String(core.wireHandle.dropFirst()))
            } catch {
                if let h = kotlinError(error) as? ApiError.Http, h.status == 409 { handleTaken = true } else { session.notify(.saveFailed) }
            }
            saving = false
        }
    }
}
