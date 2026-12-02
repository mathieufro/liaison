// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.agents.AgentChange
import sh.liaison.core.agents.AgentMemory
import sh.liaison.core.agents.MemoryDraft
import sh.liaison.core.agents.ModelOption
import sh.liaison.core.agents.NewAgentDraft
import sh.liaison.core.agents.RoutineDraft
import sh.liaison.core.agents.RoutineProblem
import sh.liaison.core.agents.Routines
import sh.liaison.core.agents.SkillDraft
import sh.liaison.core.agents.SkillProblem
import sh.liaison.core.agents.SkillRowView
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.calendar.TimeZones
import sh.liaison.core.contract.GetAgentMemoryFileData
import sh.liaison.core.contract.GetAppSkillData
import sh.liaison.core.contract.GetRoutineRunTranscriptData
import sh.liaison.core.contract.GetScopeCatalogDataItem
import sh.liaison.core.contract.ListRoutineEventsDataItem
import sh.liaison.core.contract.ListRoutineRunsDataItem
import sh.liaison.core.contract.ListRoutinesDataItem

/** The body of a catch that reports a failure the way every agents model does. */
private inline fun AgentsDeps.reporting(e: Exception, notify: (AgentNotice) -> Unit, notice: AgentNotice) {
    if (e is CancellationException) throw e
    handle(e)
    notify(notice)
}

// ---- one routine ---------------------------------------------------------------------------

data class RoutineState(
    val routine: Loaded<ListRoutinesDataItem> = Loaded(),
    val runs: Loaded<List<ListRoutineRunsDataItem>> = Loaded(),
    val hasMore: Boolean = false,
    val loadingOlder: Boolean = false,
    val olderFailed: Boolean = false,
    val running: Boolean = false,
    val busy: Boolean = false,
    val deleted: Boolean = false,
)

/** A routine's detail: what it does, its schedule, On / Off, Run now (keyed), its runs, Delete. */
class RoutineModel(
    private val deps: AgentsDeps,
    private val agentId: String?,
    private val routineId: String,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (AgentNotice) -> Unit,
) {
    private val _state = MutableStateFlow(RoutineState())
    val state: StateFlow<RoutineState> = _state.asStateFlow()
    private val keys = RequestKeys()

    fun start() {
        scope.launch {
            deps.cached { c -> agentId?.let { c.routines(it) } }?.value?.firstOrNull { it.id == routineId }?.let { r ->
                _state.update { if (it.routine.value == null) it.copy(routine = Loaded(r, true, true)) else it }
            }
            load()
        }
    }

    fun retry() {
        scope.launch { load() }
    }

    private suspend fun load() {
        try {
            val r = deps.client.routine(agentId, routineId)
            _state.update { it.copy(routine = Loaded(r, loading = false)) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            _state.update { it.copy(routine = it.routine.failed(e)) }
            return
        }
        try {
            val runs = deps.client.runs(routineId)
            _state.update { it.copy(runs = Loaded(runs, loading = false), hasMore = runs.size >= Routines.RUN_PAGE) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            _state.update { it.copy(runs = it.runs.failed(e)) }
        }
    }

    fun onChange(change: AgentChange) {
        if (!change.concernsRoutine(routineId)) return
        if (change is AgentChange.RoutineRun && change.status != "running") scope.launch { load() }
        else if (change == AgentChange.Resync || change is AgentChange.RoutineChanged) scope.launch { load() }
        else _state.update { s -> s.routine.value?.let { r -> s.copy(routine = s.routine.copy(value = Routines.apply(listOf(r), change).single())) } ?: s }
    }

    fun loadOlder() {
        val s = _state.value
        val loaded = s.runs.value ?: return
        if (s.loadingOlder || !s.hasMore) return
        _state.update { it.copy(loadingOlder = true, olderFailed = false) }
        scope.launch {
            try {
                val older = deps.client.runs(routineId, loaded.lastOrNull()?.id)
                _state.update { it.copy(runs = it.runs.copy(value = Routines.appendRuns(loaded, older)), hasMore = older.size >= Routines.RUN_PAGE, loadingOlder = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                _state.update { it.copy(loadingOlder = false, olderFailed = true) }
            }
        }
    }

    /** Run now: one run per press, the key kept until an answer (a lost answer never starts a second run). */
    fun runNow() {
        if (_state.value.running) return
        if (offline()) return notify(AgentNotice.Offline)
        _state.update { it.copy(running = true) }
        scope.launch {
            try {
                keys.keyed("run-now", routineId) { key -> deps.client.runNow(routineId, key) }
                notify(AgentNotice.RunQueued)
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.RunFailed)
            } finally {
                _state.update { it.copy(running = false) }
            }
        }
    }

    fun setEnabled(enabled: Boolean) {
        val r = _state.value.routine.value ?: return
        if (offline()) return notify(AgentNotice.Offline)
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, routine = it.routine.copy(value = r.copy(enabled = enabled))) }
        scope.launch {
            try {
                deps.client.setEnabled(routineId, enabled)
            } catch (e: Exception) {
                _state.update { it.copy(routine = it.routine.copy(value = r)) }
                deps.reporting(e, notify, AgentNotice.SaveFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun delete(onDone: () -> Unit) {
        if (offline()) return notify(AgentNotice.Offline)
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                deps.client.deleteRoutine(routineId)
                _state.update { it.copy(deleted = true) }
                onDone()
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.DeleteFailed)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }
}

/** One run's transcript, read on demand (never cached). */
class RunModel(private val deps: AgentsDeps, private val routineId: String, private val runId: String, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(Loaded<GetRoutineRunTranscriptData>())
    val state: StateFlow<Loaded<GetRoutineRunTranscriptData>> = _state.asStateFlow()

    fun start() {
        scope.launch {
            _state.update { it.copy(loading = true, problem = null) }
            try {
                _state.value = Loaded(deps.client.transcript(routineId, runId), loading = false)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                _state.update { it.failed(e) }
            }
        }
    }
}

// ---- routine form --------------------------------------------------------------------------

data class RoutineFormState(
    val draft: RoutineDraft = RoutineDraft(),
    val loading: Boolean = false,
    val problem: AgentProblem? = null,
    val shown: List<RoutineProblem> = emptyList(),
    val scopeOptions: List<GetScopeCatalogDataItem> = emptyList(),
    val events: List<ListRoutineEventsDataItem> = emptyList(),
    val models: List<ModelOption> = emptyList(),
    val saving: Boolean = false,
)

/** New routine (keyed create) and Edit routine (the whole form, set-style). */
class RoutineFormModel(
    private val deps: AgentsDeps,
    private val agentId: String,
    private val routineId: String?,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (AgentNotice) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val _state = MutableStateFlow(RoutineFormState(RoutineDraft.blank(TimeZones.device()), loading = routineId != null))
    val state: StateFlow<RoutineFormState> = _state.asStateFlow()
    private val keys = RequestKeys()

    fun start() {
        scope.launch {
            if (routineId != null) {
                try {
                    val r = deps.client.routine(agentId, routineId)
                    _state.update { it.copy(draft = RoutineDraft.of(r, TimeZones.device()), loading = false) }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    deps.handle(e)
                    _state.update { it.copy(loading = false, problem = e.agentProblem()) }
                }
            }
            runCatching { deps.client.scopeOptions() }.onSuccess { o -> _state.update { it.copy(scopeOptions = o) } }
            runCatching { deps.client.models() }.onSuccess { m -> _state.update { it.copy(models = m) } }
            runCatching { deps.client.events() }.onSuccess { e -> _state.update { it.copy(events = e) } }
        }
    }

    fun edit(draft: RoutineDraft) = _state.update { it.copy(draft = draft, shown = if (it.shown.isEmpty()) it.shown else draft.problems(now())) }

    fun save(onDone: (String) -> Unit) {
        val s = _state.value
        if (s.saving) return
        val problems = s.draft.problems(now())
        if (problems.isNotEmpty()) return _state.update { it.copy(shown = problems) }
        if (offline()) return notify(AgentNotice.Offline)
        _state.update { it.copy(saving = true, shown = emptyList()) }
        scope.launch {
            try {
                val id = if (routineId == null) {
                    keys.keyed("create", s.draft.toString()) { key -> deps.client.createRoutine(agentId, s.draft, key) }
                } else {
                    deps.client.updateRoutine(routineId, s.draft)
                    routineId
                }
                onDone(id)
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.SaveFailed)
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }
}

// ---- skills --------------------------------------------------------------------------------

data class SkillState(
    val row: Loaded<SkillRowView> = Loaded(),
    val appSkill: GetAppSkillData? = null,
    val busy: Boolean = false,
)

/** A skill's detail: an agent's own (edit, fork, delete when it may) or an app's (read, on/off). */
class SkillModel(
    private val deps: AgentsDeps,
    private val agentId: String,
    private val key: String,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (AgentNotice) -> Unit,
) {
    private val _state = MutableStateFlow(SkillState())
    val state: StateFlow<SkillState> = _state.asStateFlow()

    fun start() {
        scope.launch {
            deps.cached { it.skills(agentId) }?.value?.sections?.let { s -> (s.own + s.app).firstOrNull { it.key == key } }?.let { r ->
                _state.update { if (it.row.value == null) it.copy(row = Loaded(r, true, true)) else it }
            }
            load()
        }
    }

    fun retry() {
        scope.launch { load() }
    }

    private suspend fun load() {
        try {
            val s = deps.client.skills(agentId).sections
            val row = (s.own + s.app).firstOrNull { it.key == key } ?: throw ApiError.Http(404, "not_found", "skill not found", null)
            _state.update { it.copy(row = Loaded(row, loading = false)) }
            if (row.isApp) runCatching { deps.client.appSkill(row.skill.appName!!, row.skill.name) }.onSuccess { a -> _state.update { it.copy(appSkill = a) } }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            _state.update { it.copy(row = it.row.failed(e)) }
        }
    }

    private fun act(block: suspend () -> Unit) {
        if (offline()) return notify(AgentNotice.Offline)
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                block()
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun toggle() {
        val row = _state.value.row.value ?: return
        act {
            try {
                deps.client.toggleAppSkill(row.skill.appName ?: return@act, row.skill.name)
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.ToggleFailed)
            }
            load()
        }
    }

    fun fork(onDone: (String) -> Unit) {
        val id = _state.value.row.value?.skill?.id ?: return
        act {
            try {
                onDone(deps.client.forkSkill(id, null))
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.SaveFailed)
            }
        }
    }

    fun delete(onDone: () -> Unit) {
        val id = _state.value.row.value?.skill?.id ?: return
        act {
            try {
                deps.client.deleteSkill(id)
                onDone()
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.DeleteFailed)
            }
        }
    }
}

data class SkillFormState(val draft: SkillDraft = SkillDraft(), val loading: Boolean = false, val problem: AgentProblem? = null, val shown: List<SkillProblem> = emptyList(), val saving: Boolean = false)

/** New skill (keyed create, the agent's own) and Edit skill (set-style PUT). */
class SkillFormModel(
    private val deps: AgentsDeps,
    private val agentId: String,
    private val skillId: String?,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (AgentNotice) -> Unit,
) {
    private val _state = MutableStateFlow(SkillFormState(loading = skillId != null))
    val state: StateFlow<SkillFormState> = _state.asStateFlow()
    private val keys = RequestKeys()

    fun start() {
        if (skillId == null) return
        scope.launch {
            try {
                val s = deps.client.skills(agentId).skills.firstOrNull { it.id == skillId } ?: throw ApiError.Http(404, "not_found", "skill not found", null)
                _state.update { it.copy(draft = SkillDraft.of(s), loading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                _state.update { it.copy(loading = false, problem = e.agentProblem()) }
            }
        }
    }

    fun edit(draft: SkillDraft) = _state.update { it.copy(draft = draft, shown = if (it.shown.isEmpty()) it.shown else draft.problems()) }

    fun save(onDone: (String) -> Unit) {
        val s = _state.value
        if (s.saving) return
        val problems = s.draft.problems()
        if (problems.isNotEmpty()) return _state.update { it.copy(shown = problems) }
        if (offline()) return notify(AgentNotice.Offline)
        _state.update { it.copy(saving = true, shown = emptyList()) }
        scope.launch {
            try {
                val id = if (skillId == null) {
                    keys.keyed("create", s.draft.toString()) { key -> deps.client.createSkill(agentId, s.draft, key) }
                } else {
                    deps.client.updateSkill(skillId, s.draft)
                    skillId
                }
                onDone(id)
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.SaveFailed)
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }
}

// ---- memory --------------------------------------------------------------------------------

data class MemoryFileState(
    val file: Loaded<GetAgentMemoryFileData> = Loaded(),
    val text: String = "",
    val editing: Boolean = false,
    val saving: Boolean = false,
    val busy: Boolean = false,
)

/** A memory file: read, edit (any but a conversation summary), forget its conversation, delete a typed entry. */
class MemoryFileModel(
    private val deps: AgentsDeps,
    private val agentId: String,
    val path: String,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (AgentNotice) -> Unit,
) {
    private val _state = MutableStateFlow(MemoryFileState())
    val state: StateFlow<MemoryFileState> = _state.asStateFlow()

    val editable: Boolean get() = AgentMemory.editable(path)
    val threadHandle: String? get() = AgentMemory.threadHandleOf(path)
    val typedEntry: Pair<String, String>? get() = AgentMemory.typedEntry(path)

    fun start() {
        scope.launch {
            try {
                val f = deps.client.memoryFile(agentId, path)
                _state.update { it.copy(file = Loaded(f, loading = false), text = if (it.editing) it.text else f.content) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                _state.update { it.copy(file = it.file.failed(e)) }
            }
        }
    }

    fun startEditing() = _state.update { it.copy(editing = true, text = it.file.value?.content ?: it.text) }

    fun cancelEditing() = _state.update { it.copy(editing = false, text = it.file.value?.content.orEmpty()) }

    fun setText(t: String) = _state.update { it.copy(text = t) }

    /** Saves the whole content (set-style); only the text the person typed is sent. */
    fun save() {
        val s = _state.value
        if (!s.editing || s.saving) return
        if (offline()) return notify(AgentNotice.Offline)
        _state.update { it.copy(saving = true) }
        scope.launch {
            try {
                deps.client.saveMemoryFile(agentId, path, s.text)
                _state.update { it.copy(file = Loaded(GetAgentMemoryFileData(s.text, path), loading = false), editing = false) }
                notify(AgentNotice.Saved)
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.SaveFailed)
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    private fun act(block: suspend () -> Unit) {
        if (offline()) return notify(AgentNotice.Offline)
        if (_state.value.busy) return
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                block()
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    fun forget(onDone: () -> Unit) {
        val handle = threadHandle ?: return
        act {
            try {
                notify(AgentNotice.Forgotten(deps.client.forget(agentId, handle)))
                onDone()
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.ForgetFailed)
            }
        }
    }

    fun delete(onDone: () -> Unit) {
        val (type, name) = typedEntry ?: return
        act {
            try {
                deps.client.deleteMemory(type, name)
                onDone()
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.DeleteFailed)
            }
        }
    }
}

data class MemoryFormState(val draft: MemoryDraft = MemoryDraft(), val shown: Boolean = false, val saving: Boolean = false)

/** New memory (`POST /api/agent/memories`, keyed): the tree reads it back as `<type>/<name>.md`. */
class MemoryFormModel(private val deps: AgentsDeps, private val scope: CoroutineScope, private val offline: () -> Boolean, private val notify: (AgentNotice) -> Unit) {
    private val _state = MutableStateFlow(MemoryFormState())
    val state: StateFlow<MemoryFormState> = _state.asStateFlow()
    private val keys = RequestKeys()

    fun edit(d: MemoryDraft) = _state.update { it.copy(draft = d) }

    fun save(onDone: () -> Unit) {
        val s = _state.value
        if (s.saving) return
        if (s.draft.problems().isNotEmpty()) return _state.update { it.copy(shown = true) }
        if (offline()) return notify(AgentNotice.Offline)
        _state.update { it.copy(saving = true) }
        scope.launch {
            try {
                keys.keyed("create", s.draft.toString()) { key -> deps.client.createMemory(s.draft, key) }
                onDone()
            } catch (e: Exception) {
                deps.reporting(e, notify, AgentNotice.SaveFailed)
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }
}

// ---- new agent -----------------------------------------------------------------------------

data class NewAgentState(val draft: NewAgentDraft = NewAgentDraft(), val shown: Boolean = false, val saving: Boolean = false, val handleTaken: Boolean = false)

/** New agent (admins): keyed create; the handle is fixed after creation. */
class NewAgentModel(private val deps: AgentsDeps, private val scope: CoroutineScope, private val offline: () -> Boolean, private val notify: (AgentNotice) -> Unit) {
    private val _state = MutableStateFlow(NewAgentState())
    val state: StateFlow<NewAgentState> = _state.asStateFlow()
    private val keys = RequestKeys()

    fun edit(d: NewAgentDraft) = _state.update { it.copy(draft = d, handleTaken = false) }

    fun create(onDone: (handle: String) -> Unit) {
        val s = _state.value
        if (s.saving) return
        if (!s.draft.canCreate) return _state.update { it.copy(shown = true) }
        if (offline()) return notify(AgentNotice.Offline)
        _state.update { it.copy(saving = true) }
        scope.launch {
            try {
                keys.keyed("create", s.draft.toString()) { key -> deps.client.createAgent(s.draft, key) }
                onDone(s.draft.wireHandle.removePrefix("@"))
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                deps.handle(e)
                if (e is ApiError.Http && e.status == 409) _state.update { it.copy(handleTaken = true) } else notify(AgentNotice.SaveFailed)
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }
}
