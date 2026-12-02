// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import sh.liaison.core.agents.ActivityPages
import sh.liaison.core.agents.AgentAccess
import sh.liaison.core.agents.AgentChange
import sh.liaison.core.agents.AgentKind
import sh.liaison.core.agents.AgentMemory
import sh.liaison.core.agents.AgentPage
import sh.liaison.core.agents.AgentPicture
import sh.liaison.core.agents.AgentTab
import sh.liaison.core.agents.AgentsCache
import sh.liaison.core.agents.AgentsClient
import sh.liaison.core.agents.ArchiveOutcome
import sh.liaison.core.agents.ChannelOption
import sh.liaison.core.agents.ModelOption
import sh.liaison.core.agents.PictureRefusal
import sh.liaison.core.agents.Routines
import sh.liaison.core.agents.SettingsDraft
import sh.liaison.core.agents.SkillRowView
import sh.liaison.core.agents.SkillsSnapshot
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.contract.CreateAgentData
import sh.liaison.core.contract.GetAgentDefinitionData
import sh.liaison.core.contract.GetAgentKnowledgeDataItem
import sh.liaison.core.contract.GetAgentMemoryTreeData
import sh.liaison.core.contract.ListAgentsDataItem
import sh.liaison.core.contract.ListRoutineTemplatesDataItem
import sh.liaison.core.contract.ListRoutinesDataItem
import sh.liaison.core.contract.SearchAgentMemoryDataHitsItem
import sh.liaison.core.contract.SearchAgentsData
import sh.liaison.mobile.app.WorkspaceModel

/** Why a screen or a tab has nothing to show: never drawn as an empty state (checklist item 10). */
enum class AgentProblem { FAILED, GONE, NO_ACCESS, RATE_LIMITED }

/** A one-line message under a screen. */
sealed interface AgentNotice {
    data object Offline : AgentNotice
    data object SaveFailed : AgentNotice
    data object Saved : AgentNotice
    data object DeleteFailed : AgentNotice
    data object ToggleFailed : AgentNotice
    data object RunQueued : AgentNotice
    data object RunFailed : AgentNotice
    data class AddedToChannel(val name: String) : AgentNotice
    data object AddFailed : AgentNotice
    data class Forgotten(val count: Long) : AgentNotice
    data object ForgetFailed : AgentNotice
    data object ArchiveBlocked : AgentNotice
    data object Archived : AgentNotice
    data object ArchiveFailed : AgentNotice
    data class Picture(val refusal: PictureRefusal?) : AgentNotice
    data object ColorFailed : AgentNotice
    data object TemplateOn : AgentNotice
    data object TemplateFailed : AgentNotice
    data object MessageFailed : AgentNotice
}

/** What every agents model shares: the client, the offline copies, the person and their scopes. */
class AgentsDeps(
    val client: AgentsClient,
    private val cacheOf: () -> AgentsCache?,
    val selfId: () -> String?,
    val scopes: suspend () -> List<String>,
    private val onError: (ApiError) -> Unit = {},
) {
    suspend fun <T> cached(read: (AgentsCache) -> T?): T? = withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { read(it) }.getOrNull() } }

    suspend fun store(write: (AgentsCache) -> Unit) {
        withContext(Dispatchers.IO) { cacheOf()?.let { runCatching { write(it) } } }
    }

    fun handle(e: Throwable) {
        (e as? ApiError)?.let(onError)
    }

    companion object {
        fun of(workspace: WorkspaceModel): AgentsDeps = AgentsDeps(
            AgentsClient(workspace.connection.api),
            cacheOf = {
                val cache = workspace.connection.cache
                val scope = workspace.connection.sessionScope.value
                if (cache != null && scope != null) AgentsCache(cache, scope) else null
            },
            selfId = { workspace.connection.sessionScope.value?.userId },
            scopes = { workspace.connection.api.grantedScopes() },
            onError = workspace::handle,
        )
    }
}

internal fun Throwable.agentProblem(): AgentProblem = when {
    AgentsClient.isRateLimited(this) -> AgentProblem.RATE_LIMITED
    this is ApiError.Http && status == 403 -> AgentProblem.NO_ACCESS
    this is ApiError.Http && status == 404 -> AgentProblem.GONE
    else -> AgentProblem.FAILED
}

/** A read: what it shows, whether that is a stale copy, and why it may be missing. */
data class Loaded<T>(val value: T? = null, val loading: Boolean = true, val stale: Boolean = false, val problem: AgentProblem? = null) {
    fun failed(e: Throwable): Loaded<T> = copy(loading = false, stale = value != null, problem = if (value == null) e.agentProblem() else null)

    companion object {
        fun <T> idle(): Loaded<T> = Loaded(loading = false)
    }
}

/** Runs [block] as one keyed write: the key stays while the request may have run (TKT-1). */
internal suspend fun <T> RequestKeys.keyed(action: String, payload: String, block: suspend (String) -> T): T {
    val key = key(action, payload)
    return try {
        block(key).also { answered(action) }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        failed(action, e)
        throw e
    }
}

// ---- directory -----------------------------------------------------------------------------

data class DirectoryState(
    val agents: Loaded<List<ListAgentsDataItem>> = Loaded(),
    val query: String = "",
    val results: SearchAgentsData? = null,
    val searching: Boolean = false,
    val searchFailed: Boolean = false,
    val canCreate: Boolean = false,
)

/** The agent switcher: every agent, and a search across agents, skills, routines and memory. */
class DirectoryModel(private val deps: AgentsDeps, private val scope: CoroutineScope, private val offline: () -> Boolean) {
    private val _state = MutableStateFlow(DirectoryState())
    val state: StateFlow<DirectoryState> = _state.asStateFlow()
    private var searchJob: Job? = null

    fun start() {
        scope.launch {
            deps.cached { it.directory() }?.let { c -> _state.update { s -> if (s.agents.value == null) s.copy(agents = Loaded(c.value, true, c.stale)) else s } }
            _state.update { it.copy(canCreate = AgentAccess.canCreateAgent(deps.scopes())) }
            load()
        }
    }

    fun retry() {
        scope.launch { load() }
    }

    private suspend fun load() {
        try {
            val all = deps.client.directory()
            _state.update { it.copy(agents = Loaded(all, loading = false)) }
            deps.store { it.putDirectory(all) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            _state.update { it.copy(agents = it.agents.failed(e)) }
        }
    }

    /** The search runs after a pause in typing; an empty query shows the directory. */
    fun setQuery(q: String) {
        _state.update { it.copy(query = q, searchFailed = false) }
        searchJob?.cancel()
        if (q.isBlank()) {
            _state.update { it.copy(results = null, searching = false) }
            return
        }
        if (offline()) return
        searchJob = scope.launch {
            delay(300)
            _state.update { it.copy(searching = true) }
            try {
                val r = deps.client.search(q)
                _state.update { if (it.query == q) it.copy(results = r, searching = false) else it }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                _state.update { it.copy(searching = false, searchFailed = true) }
            }
        }
    }
}

// ---- the agent page ------------------------------------------------------------------------

data class AgentPageState(
    val page: Loaded<AgentPage> = Loaded(),
    val access: AgentAccess? = null,
    val tab: AgentTab = AgentTab.OVERVIEW,
    val definition: Loaded<GetAgentDefinitionData> = Loaded.idle(),
    val showInstructions: Boolean = false,
    val skills: Loaded<SkillsSnapshot> = Loaded(),
    val routines: Loaded<List<ListRoutinesDataItem>> = Loaded(),
    val templates: List<ListRoutineTemplatesDataItem> = emptyList(),
    val memory: Loaded<GetAgentMemoryTreeData> = Loaded(),
    val memoryQuery: String = "",
    val memoryHits: Loaded<List<SearchAgentMemoryDataHitsItem>> = Loaded.idle(),
    val knowledge: Loaded<List<GetAgentKnowledgeDataItem>> = Loaded(),
    val activity: Loaded<ActivityPages> = Loaded(),
    val loadingMore: Boolean = false,
    val moreFailed: Boolean = false,
    val settings: Loaded<CreateAgentData> = Loaded(),
    val draft: SettingsDraft? = null,
    val models: List<ModelOption> = emptyList(),
    val saving: Boolean = false,
    val busy: Set<String> = emptySet(),
    val archived: Boolean = false,
) {
    val agentId: String? get() = page.value?.id
}

/**
 * One agent's page: the header read, the access rules, and each tab's read on first opening
 * (then kept, refreshed by realtime). Writes refuse offline; creates and Run now are keyed in
 * their own screens; on/off and settings are set-style.
 */
class AgentPageModel(
    private val deps: AgentsDeps,
    private val handle: String,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val notify: (AgentNotice) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val _state = MutableStateFlow(AgentPageState())
    val state: StateFlow<AgentPageState> = _state.asStateFlow()
    private val loaded = HashSet<AgentTab>()

    fun start(asked: AgentTab?) {
        scope.launch {
            deps.cached { it.page(handle) }?.let { c -> _state.update { s -> if (s.page.value == null) s.copy(page = Loaded(c.value, true, c.stale)) else s } }
            _state.value.page.value?.let { settle(it, asked) }
            loadPage(asked)
        }
    }

    fun retry() {
        scope.launch {
            loadPage(_state.value.tab)
            loaded.clear()
            selectTab(_state.value.tab)
        }
    }

    private suspend fun loadPage(asked: AgentTab?) {
        try {
            val page = deps.client.open(handle)
            _state.update { it.copy(page = Loaded(page, loading = false)) }
            deps.store { it.putPage(handle, page) }
            settle(page, asked ?: _state.value.tab)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            _state.update { it.copy(page = it.page.failed(e)) }
        }
    }

    private suspend fun settle(page: AgentPage, asked: AgentTab?) {
        val access = AgentAccess(page.kind, page.detail.ownerUserId, deps.selfId(), deps.scopes())
        val tab = access.landingTab(asked)
        _state.update { it.copy(access = access, tab = tab) }
        selectTab(tab)
    }

    /** Opens [tab] (one the person may see) and reads it the first time. */
    fun selectTab(tab: AgentTab) {
        val access = _state.value.access ?: return
        if (tab !in access.visibleTabs) return
        _state.update { it.copy(tab = tab) }
        if (!loaded.add(tab)) return
        val id = _state.value.agentId ?: return run { loaded.remove(tab) }
        scope.launch {
            when (tab) {
                AgentTab.OVERVIEW -> Unit
                AgentTab.SKILLS -> loadSkills(id)
                AgentTab.ROUTINES -> loadRoutines(id)
                AgentTab.MEMORY -> loadMemory(id)
                AgentTab.KNOWLEDGE -> loadKnowledge(id)
                AgentTab.ACTIVITY -> loadActivity(id)
                AgentTab.SETTINGS -> loadSettings(id)
            }
        }
    }

    /** A realtime frame: a routine row patched in place; a skill change re-reads the list. */
    fun onChange(change: AgentChange) {
        val id = _state.value.agentId ?: return
        when (change) {
            is AgentChange.SkillUpdated -> if (AgentTab.SKILLS in loaded) scope.launch { loadSkills(id) }
            AgentChange.Resync -> {
                scope.launch { loadPage(_state.value.tab) }
                val again = loaded.toList()
                loaded.clear()
                again.forEach { if (it == _state.value.tab) selectTab(it) }
            }
            is AgentChange.RoutineChanged -> if (AgentTab.ROUTINES in loaded) scope.launch { loadRoutines(id) }
            else -> _state.update { s -> s.routines.value?.let { s.copy(routines = s.routines.copy(value = Routines.apply(it, change))) } ?: s }
        }
    }

    private suspend fun <T> read(
        get: suspend () -> T,
        put: (AgentPageState, Loaded<T>) -> AgentPageState,
        current: (AgentPageState) -> Loaded<T>,
        cached: (suspend () -> sh.liaison.core.agents.CachedAgents<T>?)? = null,
        save: (suspend (T) -> Unit)? = null,
    ) {
        if (cached != null && current(_state.value).value == null) {
            cached()?.let { c -> _state.update { put(it, Loaded(c.value, true, c.stale)) } }
        }
        try {
            val v = get()
            _state.update { put(it, Loaded(v, loading = false)) }
            save?.invoke(v)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            _state.update { put(it, current(it).failed(e)) }
        }
    }

    private suspend fun loadSkills(id: String) = read(
        { deps.client.skills(id) }, { s, v -> s.copy(skills = v) }, { it.skills },
        { deps.cached { it.skills(id) } }, { v -> deps.store { it.putSkills(id, v) } },
    )

    private suspend fun loadRoutines(id: String) {
        read(
            { deps.client.routines(id) }, { s, v -> s.copy(routines = v) }, { it.routines },
            { deps.cached { it.routines(id) } }, { v -> deps.store { it.putRoutines(id, v) } },
        )
        if (_state.value.access?.showsTemplates == true) {
            runCatching { deps.client.templates() }.onSuccess { t -> _state.update { it.copy(templates = t) } }
        }
    }

    private suspend fun loadMemory(id: String) = read(
        { deps.client.memoryTree(id) }, { s, v -> s.copy(memory = v) }, { it.memory },
        { deps.cached { it.memoryTree(id) } }, { v -> deps.store { it.putMemoryTree(id, v) } },
    )

    private suspend fun loadKnowledge(id: String) = read(
        { deps.client.knowledge(id) }, { s, v -> s.copy(knowledge = v) }, { it.knowledge },
        { deps.cached { it.knowledge(id) } }, { v -> deps.store { it.putKnowledge(id, v) } },
    )

    private suspend fun loadActivity(id: String) {
        if (_state.value.activity.value == null) {
            deps.cached { it.activity(id) }?.let { c -> _state.update { it.copy(activity = Loaded(ActivityPages().loaded(c.value), true, c.stale)) } }
        }
        try {
            val first = deps.client.activity(id)
            _state.update { it.copy(activity = Loaded(ActivityPages().loaded(first), loading = false)) }
            deps.store { it.putActivity(id, first) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            deps.handle(e)
            _state.update { it.copy(activity = it.activity.failed(e)) }
        }
    }

    private suspend fun loadSettings(id: String) {
        read({ deps.client.settings(id) }, { s, v -> s.copy(settings = v, draft = v.value?.let(SettingsDraft::of) ?: s.draft) }, { it.settings })
        runCatching { deps.client.models() }.onSuccess { m -> _state.update { it.copy(models = m) } }
    }

    /** Load more activity, by the oldest row's time. */
    fun loadMore() {
        val s = _state.value
        val id = s.agentId ?: return
        val pages = s.activity.value ?: return
        if (s.loadingMore || !pages.hasMore) return
        _state.update { it.copy(loadingMore = true, moreFailed = false) }
        scope.launch {
            try {
                val older = deps.client.activity(id, pages.before)
                _state.update { it.copy(activity = it.activity.copy(value = pages.appended(older)), loadingMore = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                _state.update { it.copy(loadingMore = false, moreFailed = true) }
            }
        }
    }

    fun toggleInstructions() {
        val id = _state.value.agentId ?: return
        val open = !_state.value.showInstructions
        _state.update { it.copy(showInstructions = open) }
        if (!open || _state.value.definition.value != null) return
        _state.update { it.copy(definition = Loaded()) }
        scope.launch { read({ deps.client.definition(id) }, { s, v -> s.copy(definition = v) }, { it.definition }) }
    }

    private fun busy(key: String, on: Boolean) = _state.update { it.copy(busy = if (on) it.busy + key else it.busy - key) }

    private fun write(key: String, block: suspend () -> Unit) {
        if (offline()) return notify(AgentNotice.Offline)
        if (key in _state.value.busy) return
        busy(key, true)
        scope.launch {
            try {
                block()
            } finally {
                busy(key, false)
            }
        }
    }

    /** Message: the DM with this agent. */
    fun message(onThread: (String) -> Unit) {
        val id = _state.value.agentId ?: return
        write("message") {
            try {
                onThread(deps.client.message(id))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(AgentNotice.MessageFailed)
            }
        }
    }

    /** The channels the person may add this agent to (not those it is in already). */
    suspend fun channelOptions(): List<ChannelOption>? {
        val page = _state.value.page.value ?: return null
        return runCatching { deps.client.channels(page.detail.channels.mapTo(HashSet()) { it.id }) }.getOrNull()
    }

    fun addToChannel(channel: ChannelOption) {
        val id = _state.value.agentId ?: return
        write("channel") {
            try {
                deps.client.addToChannel(channel.id, id)
                notify(AgentNotice.AddedToChannel(channel.name))
                loadPage(_state.value.tab)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(AgentNotice.AddFailed)
            }
        }
    }

    /** An app skill on/off: the server flips it, so the list is read again rather than resent blind. */
    fun toggleAppSkill(row: SkillRowView) {
        val id = _state.value.agentId ?: return
        val app = row.skill.appName ?: return
        write("skill:${row.key}") {
            try {
                deps.client.toggleAppSkill(app, row.skill.name)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(AgentNotice.ToggleFailed)
            }
            loadSkills(id)
        }
    }

    /** On / Off sends the target state; the row shows it at once and settles on the answer. */
    fun setRoutineEnabled(routineId: String, enabled: Boolean) {
        write("routine:$routineId") {
            val before = _state.value.routines.value
            _state.update { s -> s.copy(routines = s.routines.copy(value = s.routines.value?.map { if (it.id == routineId) it.copy(enabled = enabled) else it })) }
            try {
                deps.client.setEnabled(routineId, enabled)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                _state.update { it.copy(routines = it.routines.copy(value = before)) }
                notify(AgentNotice.SaveFailed)
            }
        }
    }

    fun enableTemplate(t: ListRoutineTemplatesDataItem, time: String?) {
        val id = _state.value.agentId ?: return
        write("template:${t.appName}/${t.templateKey}") {
            try {
                deps.client.enableTemplate(t.appName, t.templateKey, time, sh.liaison.core.calendar.TimeZones.device())
                notify(AgentNotice.TemplateOn)
                loadRoutines(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(AgentNotice.TemplateFailed)
            }
        }
    }

    // ---- memory ------------------------------------------------------------------------------

    fun setMemoryQuery(q: String) {
        _state.update { it.copy(memoryQuery = q) }
        if (q.isBlank()) _state.update { it.copy(memoryHits = Loaded.idle()) }
    }

    fun searchMemory() {
        val id = _state.value.agentId ?: return
        val q = _state.value.memoryQuery.trim()
        if (q.isEmpty()) return
        if (offline()) return notify(AgentNotice.Offline)
        _state.update { it.copy(memoryHits = Loaded()) }
        scope.launch { read({ deps.client.searchMemory(id, q) }, { s, v -> s.copy(memoryHits = v) }, { it.memoryHits }) }
    }

    fun forget(threadHandle: String) {
        val id = _state.value.agentId ?: return
        write("forget:$threadHandle") {
            try {
                notify(AgentNotice.Forgotten(deps.client.forget(id, threadHandle)))
                loadMemory(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(AgentNotice.ForgetFailed)
            }
        }
    }

    fun reloadMemory() {
        val id = _state.value.agentId ?: return
        scope.launch { loadMemory(id) }
    }

    fun reloadSkills() {
        val id = _state.value.agentId ?: return
        scope.launch { loadSkills(id) }
    }

    fun reloadRoutines() {
        val id = _state.value.agentId ?: return
        scope.launch { loadRoutines(id) }
    }

    // ---- settings ----------------------------------------------------------------------------

    fun editSettings(draft: SettingsDraft) = _state.update { it.copy(draft = draft) }

    /** One PATCH with every field shown (set-style: a resend is harmless). */
    fun saveSettings() {
        val id = _state.value.agentId ?: return
        val draft = _state.value.draft ?: return
        if (!draft.canSave || _state.value.saving) return
        if (offline()) return notify(AgentNotice.Offline)
        _state.update { it.copy(saving = true) }
        scope.launch {
            try {
                val saved = deps.client.saveSettings(id, draft)
                _state.update { it.copy(settings = Loaded(saved, loading = false), draft = SettingsDraft.of(saved)) }
                notify(AgentNotice.Saved)
                loadPage(_state.value.tab)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(AgentNotice.SaveFailed)
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }

    fun setColor(slot: Int) {
        val id = _state.value.agentId ?: return
        write("color") {
            try {
                val saved = deps.client.setColor(id, slot)
                _state.update { s -> s.copy(settings = Loaded(saved, loading = false), draft = s.draft?.copy(color = slot)) }
                loadPage(_state.value.tab)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(AgentNotice.ColorFailed)
            }
        }
    }

    /** A picture from the photo picker: refused before sending when too large or not an image the server takes. */
    fun setPicture(bytes: ByteArray, contentType: String?) {
        val id = _state.value.agentId ?: return
        AgentPicture.refusal(contentType, bytes.size.toLong())?.let { return notify(AgentNotice.Picture(it)) }
        write("picture") {
            try {
                deps.client.setPicture(id, bytes, contentType!!)
                loadPage(_state.value.tab)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(AgentNotice.Picture(null))
            }
        }
    }

    fun removePicture() {
        val id = _state.value.agentId ?: return
        write("picture") {
            try {
                deps.client.removePicture(id)
                loadPage(_state.value.tab)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(AgentNotice.Picture(null))
            }
        }
    }

    fun archive(onDone: () -> Unit) {
        val id = _state.value.agentId ?: return
        write("archive") {
            try {
                when (deps.client.archive(id)) {
                    is ArchiveOutcome.Archived -> {
                        _state.update { it.copy(archived = true) }
                        notify(AgentNotice.Archived)
                        onDone()
                    }
                    ArchiveOutcome.Blocked -> notify(AgentNotice.ArchiveBlocked)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                deps.handle(e)
                notify(AgentNotice.ArchiveFailed)
            }
        }
    }

    /** The kind's personal-agent owner check for the header (null while unknown). */
    val isPersonal: Boolean get() = _state.value.page.value?.kind == AgentKind.PERSONAL

    internal fun memoryEditable(path: String): Boolean = AgentMemory.editable(path) && _state.value.access?.canWriteMemory == true

    internal fun nowMs(): Long = now()
}
