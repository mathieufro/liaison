// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import kotlinx.serialization.Serializable
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.AddThreadParticipantRequest
import sh.liaison.core.contract.CreateAgentData
import sh.liaison.core.contract.CreateAgentDmRequest
import sh.liaison.core.contract.CreateAgentRequest
import sh.liaison.core.contract.EnableRoutineTemplateRequest
import sh.liaison.core.contract.ForgetAgentConversationRequest
import sh.liaison.core.contract.ForkSkillRequest
import sh.liaison.core.contract.GetAgentData
import sh.liaison.core.contract.GetAgentDefinitionData
import sh.liaison.core.contract.GetAgentKnowledgeDataItem
import sh.liaison.core.contract.GetAgentMemoryFileData
import sh.liaison.core.contract.GetAgentMemoryTreeData
import sh.liaison.core.contract.GetAppSkillData
import sh.liaison.core.contract.GetRoutineRunTranscriptData
import sh.liaison.core.contract.GetScopeCatalogDataItem
import sh.liaison.core.contract.ListAgentsDataItem
import sh.liaison.core.contract.ListMemoriesDataItem
import sh.liaison.core.contract.ListRoutineEventsDataItem
import sh.liaison.core.contract.ListRoutineRunsDataItem
import sh.liaison.core.contract.ListRoutineTemplatesDataItem
import sh.liaison.core.contract.ListRoutinesDataItem
import sh.liaison.core.contract.RunRoutineNowRequest
import sh.liaison.core.contract.SearchAgentMemoryDataHitsItem
import sh.liaison.core.contract.SearchAgentsData
import sh.liaison.core.contract.ToggleAppSkillRequest
import sh.liaison.core.contract.ToggleAppSkillRequestScope
import sh.liaison.core.contract.UpdateRoutineRequest

/** An agent as a page opens it: the directory row (when listed) and the page read. */
@Serializable
data class AgentPage(val row: ListAgentsDataItem?, val detail: GetAgentData) {
    val id: String get() = detail.id
    val kind: AgentKind? get() = AgentKind.of(detail.kind)
}

/** What an archive answered: done, or refused while the agent still owns skills or routines. */
sealed interface ArchiveOutcome {
    data class Archived(val at: String?) : ArchiveOutcome
    data object Blocked : ArchiveOutcome
}

/** A channel the agent can be added to (one the person is in). */
@Serializable
data class ChannelOption(val id: String, val name: String)

/**
 * The agent screens' REST (`/api/agents*`, `/api/agent/{skills,app-skills,routines,memories}`,
 * `/api/credits/models`), typed LiaisonApi calls only. Creates and Run now carry the screen's
 * request key (RequestKeys): a press repeated after a lost answer runs once, and the answer is
 * the created id only (an idempotent replay carries nothing else), so the screen re-reads.
 * Edits are set-style PUT / PATCH with the whole form; a delete answered 404 is done.
 */
class AgentsClient(private val api: LiaisonApi) {
    // ---- directory -----------------------------------------------------------------------

    suspend fun directory(): List<ListAgentsDataItem> =
        api.listAgents().filter { it.state != sh.liaison.core.contract.ListAgentsDataItemState.ARCHIVED }.sortedBy { it.displayName.lowercase() }

    suspend fun search(query: String): SearchAgentsData = api.searchAgents(query.trim().take(200))

    /**
     * The agent a link names: `self` (the person's own personal agent), an id, or a handle
     * with or without its `@`. A listing that withholds the row (a colleague's personal agent
     * for an admin) still answers by id through the page read.
     */
    suspend fun open(handleOrId: String): AgentPage {
        val rows = runCatching { api.listAgents() }.getOrElse { if (it is ApiError.Http && it.status == 403) emptyList() else throw it }
        val row = resolve(handleOrId, rows)
        val id = row?.id ?: handleOrId.takeIf { UUID.matches(it) } ?: throw ApiError.Http(404, "not_found", "agent not found", null)
        return AgentPage(row, api.getAgent(id))
    }

    suspend fun definition(agentId: String): GetAgentDefinitionData = api.getAgentDefinition(agentId)

    // ---- conversation --------------------------------------------------------------------

    /** The DM with this agent (created once; the server answers the existing one again). */
    suspend fun message(agentId: String): String = api.createAgentDm(CreateAgentDmRequest(agentId = agentId)).id

    /** The channels the person is in (a titled conversation that is not an agent chat or a routine's), less [except]. */
    suspend fun channels(except: Set<String>): List<ChannelOption> =
        api.listThreads(limit = 200).data
            .filter { it.type != "agent_chat" && it.type != "routine" && !it.title.isNullOrBlank() && it.id !in except }
            .map { ChannelOption(it.id, it.title.orEmpty()) }
            .sortedBy { it.name.lowercase() }

    /** Adds the agent to a channel (set-style: adding it again changes nothing). */
    suspend fun addToChannel(threadId: String, agentId: String) {
        api.addThreadParticipant(threadId, AddThreadParticipantRequest(agentId = agentId))
    }

    // ---- skills --------------------------------------------------------------------------

    /** The agent's skills, with each app skill's on/off for this person. */
    suspend fun skills(agentId: String): SkillsSnapshot {
        val skills = api.listSkills(ownerAgentId = agentId)
        val app = if (skills.any { it.source == "app" }) api.listAppSkills() else emptyList()
        return SkillsSnapshot(skills, app)
    }

    suspend fun appSkill(app: String, name: String): GetAppSkillData = api.getAppSkill(app, name)

    suspend fun createSkill(agentId: String, draft: SkillDraft, key: String): String = api.createSkill(draft.create(agentId), key)

    suspend fun updateSkill(id: String, draft: SkillDraft) {
        api.updateSkill(id, draft.update())
    }

    suspend fun forkSkill(id: String, name: String?): String = api.forkSkill(id, ForkSkillRequest(name?.trim()?.ifEmpty { null })).id

    suspend fun deleteSkill(id: String) = ignoringGone { api.deleteSkill(id) }

    /** Turns an app skill on or off for this person (the server flips it: never resent blind). */
    suspend fun toggleAppSkill(app: String, name: String): Boolean =
        api.toggleAppSkill(app, name, ToggleAppSkillRequest(ToggleAppSkillRequestScope.USER)).enabled

    // ---- routines ------------------------------------------------------------------------

    suspend fun routines(agentId: String): List<ListRoutinesDataItem> = api.listRoutines(ownerAgentId = agentId, includeLastRun = "true")

    /** One routine (the list's row: the server has no single-routine read). */
    suspend fun routine(agentId: String?, id: String): ListRoutinesDataItem {
        val rows = if (agentId != null) api.listRoutines(ownerAgentId = agentId, includeLastRun = "true") else api.listRoutines(includeLastRun = "true")
        return rows.firstOrNull { it.id == id } ?: throw ApiError.Http(404, "not_found", "routine not found", null)
    }

    suspend fun createRoutine(agentId: String, draft: RoutineDraft, key: String): String = api.createRoutine(draft.create(agentId), key)

    suspend fun updateRoutine(id: String, draft: RoutineDraft) {
        api.updateRoutine(id, draft.update())
    }

    /** On / Off: the target state (set-style, a resend keeps the choice). */
    suspend fun setEnabled(id: String, enabled: Boolean) {
        api.updateRoutine(id, UpdateRoutineRequest(enabled = enabled))
    }

    suspend fun deleteRoutine(id: String) = ignoringGone { api.deleteRoutine(id) }

    /** Runs the routine now, once per key: a press repeated after a lost answer starts one run. */
    suspend fun runNow(id: String, key: String): Boolean = api.runRoutineNow(id, RunRoutineNowRequest(), key).data.queued

    suspend fun runs(id: String, before: String? = null): List<ListRoutineRunsDataItem> =
        api.listRoutineRuns(id, before = before, limit = if (before != null) Routines.RUN_PAGE.toString() else null).data

    suspend fun transcript(routineId: String, runId: String): GetRoutineRunTranscriptData = api.getRoutineRunTranscript(routineId, runId).data

    suspend fun scopeOptions(): List<GetScopeCatalogDataItem> = api.listRoutineScopeOptions().sortedWith(compareBy({ it.app }, { it.scope }))

    suspend fun templates(): List<ListRoutineTemplatesDataItem> = api.listRoutineTemplates()

    suspend fun enableTemplate(app: String, key: String, time: String?, timezone: String?) {
        api.enableRoutineTemplate(app, key, EnableRoutineTemplateRequest(time = time, timezone = timezone))
    }

    suspend fun events(): List<ListRoutineEventsDataItem> = api.listRoutineEvents()

    // ---- memory --------------------------------------------------------------------------

    suspend fun memoryTree(agentId: String): GetAgentMemoryTreeData = api.getAgentMemoryTree(agentId)

    suspend fun memoryFile(agentId: String, path: String): GetAgentMemoryFileData = api.getAgentMemoryFile(agentId, path).data

    /** Saves a memory file (set-style: the whole content). */
    suspend fun saveMemoryFile(agentId: String, path: String, content: String) {
        api.updateAgentMemoryFile(agentId, GetAgentMemoryFileData(content = content, path = path))
    }

    suspend fun searchMemory(agentId: String, query: String): List<SearchAgentMemoryDataHitsItem> =
        api.searchAgentMemory(agentId, query.trim().take(200), "20").data.hits

    /** Forgets one conversation's episodes and checkpoint; the counts deleted. */
    suspend fun forget(agentId: String, threadHandle: String): Long {
        val d = api.forgetAgentConversation(agentId, ForgetAgentConversationRequest(threadHandle)).data
        return d.episodesDeleted + d.checkpointsDeleted
    }

    suspend fun memories(): List<ListMemoriesDataItem> = api.listMemories().sortedWith(compareBy({ it.type.wire }, { it.name }))

    suspend fun createMemory(draft: MemoryDraft, key: String) = api.createMemory(draft.create(), key)

    suspend fun updateMemory(type: String, name: String, draft: MemoryDraft) {
        api.updateMemory(type, name, draft.update())
    }

    suspend fun deleteMemory(type: String, name: String) = ignoringGone { api.deleteMemory(type, name) }

    // ---- knowledge and activity ----------------------------------------------------------

    suspend fun knowledge(agentId: String): List<GetAgentKnowledgeDataItem> = api.getAgentKnowledge(agentId)

    suspend fun activity(agentId: String, before: String? = null) =
        api.getAgentActivity(agentId, before = before, limit = ActivityPages.PAGE.toString())

    // ---- settings ------------------------------------------------------------------------

    suspend fun settings(agentId: String): CreateAgentData = api.getAgentSettings(agentId)

    suspend fun saveSettings(agentId: String, draft: SettingsDraft): CreateAgentData = api.updateAgent(agentId, draft.update())

    suspend fun setColor(agentId: String, slot: Int): CreateAgentData = api.updateAgent(agentId, CreateAgentRequest(avatarColor = slot.toLong()))

    suspend fun setPicture(agentId: String, bytes: ByteArray, contentType: String): CreateAgentData = api.setAgentAvatar(agentId, bytes, contentType).data

    suspend fun removePicture(agentId: String): CreateAgentData = api.removeAgentAvatar(agentId).data

    /** Archives the agent; a 409 `blocked` is the agent still owning skills or routines. */
    suspend fun archive(agentId: String): ArchiveOutcome = try {
        val d = api.archiveAgent(agentId)
        if (d.blocked) ArchiveOutcome.Blocked else ArchiveOutcome.Archived(d.archivedAt)
    } catch (e: ApiError.Http) {
        if (e.status == 409) ArchiveOutcome.Blocked else throw e
    }

    /** The models this workspace serves (Auto first is the screen's). */
    suspend fun models(): List<ModelOption> =
        api.listAvailableModels().models.map { m ->
            ModelOption(m.key, m.displayName, m.providerLabel, m.reasoning.allowedLevels.map { it.wire }.filter { it.isNotEmpty() })
        }

    suspend fun createAgent(draft: NewAgentDraft, key: String): String = api.createAgent(draft.create(), key)

    private suspend fun ignoringGone(call: suspend () -> Unit) {
        try {
            call()
        } catch (e: ApiError.Http) {
            if (e.status != 404) throw e
        }
    }

    companion object {
        private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

        /** The listed agent a link names (`self`, an id, a handle with or without `@`). */
        fun resolve(handleOrId: String, rows: List<ListAgentsDataItem>): ListAgentsDataItem? {
            if (handleOrId == SELF) return rows.firstOrNull { it.kind == AgentKind.PERSONAL.wire }
            rows.firstOrNull { it.id == handleOrId }?.let { return it }
            val handle = if (handleOrId.startsWith("@")) handleOrId else "@$handleOrId"
            return rows.firstOrNull { it.handle == handle }
        }

        /** The person's own agent, as links name it. */
        const val SELF: String = "self"

        /** A refusal that means the thing is not there (or not this person's to see). */
        fun isGone(e: Throwable): Boolean = e is ApiError.Http && (e.status == 404 || e.status == 403)

        fun isRateLimited(e: Throwable): Boolean = e is ApiError.RateLimited || (e is ApiError.Http && e.status == 429)
    }
}
