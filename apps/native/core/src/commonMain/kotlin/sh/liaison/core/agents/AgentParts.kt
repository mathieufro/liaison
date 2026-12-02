// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import kotlinx.serialization.Serializable
import sh.liaison.core.contract.CreateMemoryRequest
import sh.liaison.core.contract.CreateSkillRequest
import sh.liaison.core.contract.CreateSkillRequestVisibility
import sh.liaison.core.contract.GetAgentActivityDataItem
import sh.liaison.core.contract.GetAgentActivityDataItemRunLocation
import sh.liaison.core.contract.GetAgentMemoryTreeDataFilesItem
import sh.liaison.core.contract.ListAppSkillsDataItem
import sh.liaison.core.contract.ListMemoriesDataItemType
import sh.liaison.core.contract.ListSkillsDataItem
import sh.liaison.core.contract.UpdateMemoryRequest
import sh.liaison.core.contract.UpdateSkillRequest

// ---- skills ------------------------------------------------------------------------------

/** One skill row: an agent's own (editable when [ListSkillsDataItem.canWrite]) or an app's (on/off). */
data class SkillRowView(val skill: ListSkillsDataItem, val appEnabled: Boolean) {
    val isApp: Boolean get() = skill.source == "app" && skill.appName != null

    /** A stable list key: the id, or `app/<app>/<name>` for an app skill (it has none). */
    val key: String get() = skill.id ?: "app/${skill.appName}/${skill.name}"
}

/** Skills grouped by provenance; headers only when both groups exist (web `SkillsList`). */
data class SkillSections(val own: List<SkillRowView>, val app: List<SkillRowView>) {
    val isEmpty: Boolean get() = own.isEmpty() && app.isEmpty()
    val grouped: Boolean get() = own.isNotEmpty() && app.isNotEmpty()

    companion object {
        /** [appSkills] tells whether each app skill is on for this person (missing: on). */
        fun of(skills: List<ListSkillsDataItem>, appSkills: List<ListAppSkillsDataItem>): SkillSections {
            val enabled = appSkills.associate { "${it.appName}/${it.name}" to it.enabled }
            val rows = skills.map { s -> SkillRowView(s, enabled["${s.appName}/${s.name}"] ?: true) }
            return SkillSections(rows.filter { !it.isApp }, rows.filter { it.isApp })
        }
    }
}

enum class SkillProblem { INCOMPLETE, NAME, DOMAIN, DESCRIPTION_TOO_LONG }

/** The New / Edit skill form: what is sent is what the form shows (the web's create body). */
@Serializable
data class SkillDraft(val name: String = "", val description: String = "", val body: String = "", val domain: String = "") {
    fun problems(): List<SkillProblem> = buildList {
        if (name.isBlank() || description.isBlank() || body.isBlank()) add(SkillProblem.INCOMPLETE)
        if (name.isNotBlank() && !SKILL_NAME.matches(name.trim())) add(SkillProblem.NAME)
        if (domain.isNotBlank() && !DOMAIN.matches(domain.trim())) add(SkillProblem.DOMAIN)
        if (description.trim().length > 100) add(SkillProblem.DESCRIPTION_TOO_LONG)
    }

    /** A skill made on an agent's page is that agent's, personal (web AgentSkillsTab). */
    fun create(ownerAgentId: String): CreateSkillRequest = CreateSkillRequest(
        name = name.trim(),
        description = description.trim(),
        body = body,
        domain = domain.trim().ifEmpty { null },
        ownerAgentId = ownerAgentId,
        requiredScopes = emptyList(),
        visibility = CreateSkillRequestVisibility.PERSONAL,
    )

    fun update(): UpdateSkillRequest = UpdateSkillRequest(name = name.trim(), description = description.trim(), body = body, domain = domain.trim().ifEmpty { null })

    companion object {
        fun of(s: ListSkillsDataItem): SkillDraft = SkillDraft(s.name, s.description, s.body, s.domain.orEmpty())

        private val SKILL_NAME = Regex("^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$")
        private val DOMAIN = Regex("^[a-z0-9][a-z0-9-]{0,39}$")
    }
}

// ---- memory ------------------------------------------------------------------------------

/** The memory tree's four groups, in the normative order (spec-memory.md); every header always shows. */
enum class MemoryGroup { INDEX, TOPICS, EPISODES, CHECKPOINTS }

/** The tree as a person sees it: the files their scopes cover, by group, and how many are hidden. */
data class MemoryTreeView(val groups: Map<MemoryGroup, List<GetAgentMemoryTreeDataFilesItem>>, val hidden: Int)

object AgentMemory {
    const val INDEX_PATH: String = "MEMORY.md"
    const val INDEX_MAX_LINES: Int = 200
    private val TYPES = setOf("user", "feedback", "project", "reference")

    fun groupOf(path: String): MemoryGroup = when {
        path == INDEX_PATH -> MemoryGroup.INDEX
        path.startsWith("episodes/") -> MemoryGroup.EPISODES
        path.startsWith("checkpoints/") -> MemoryGroup.CHECKPOINTS
        else -> MemoryGroup.TOPICS
    }

    /** The rows [scopes] cover (a row needs all of its `requiredScopes`), grouped, each group by path. */
    fun view(files: List<GetAgentMemoryTreeDataFilesItem>, scopes: List<String>): MemoryTreeView {
        val visible = files.filter { f -> f.requiredScopes.all { sh.liaison.core.auth.TokenScopes.granted(it, scopes) } }
        val groups = MemoryGroup.entries.associateWith { g -> visible.filter { groupOf(it.path) == g }.sortedBy { it.path } }
        return MemoryTreeView(groups, files.size - visible.size)
    }

    /** A person may edit any file but a conversation summary (kept as it was written). */
    fun editable(path: String): Boolean = !path.startsWith("checkpoints/")

    /** The conversation a tree path belongs to (`episodes/<handle>/…`, `checkpoints/<handle>.md`), or null. */
    fun threadHandleOf(path: String): String? {
        val parts = path.split('/')
        return when {
            parts.size >= 3 && parts[0] == "episodes" -> parts[1].ifEmpty { null }
            parts.size == 2 && parts[0] == "checkpoints" -> parts[1].removeSuffix(".md").ifEmpty { null }
            else -> null
        }
    }

    /** A typed memory's `<type>/<name>.md` as (type, name): the entries the memory routes delete. */
    fun typedEntry(path: String): Pair<String, String>? {
        val parts = path.split('/')
        if (parts.size != 2 || parts[0] !in TYPES || !parts[1].endsWith(".md")) return null
        return parts[0] to parts[1].removeSuffix(".md")
    }

    private val MEMORY_NAME = Regex("^[a-z0-9][a-z0-9_-]{0,63}$")

    fun validName(name: String): Boolean = MEMORY_NAME.matches(name.trim())
}

enum class MemoryProblem { INCOMPLETE, NAME, TOO_LONG }

/** A memory entry form (`/api/agent/memories`): type, slug name (fixed after creation), description, content. */
@Serializable
data class MemoryDraft(
    val type: ListMemoriesDataItemType = ListMemoriesDataItemType.PROJECT,
    val name: String = "",
    val description: String = "",
    val content: String = "",
) {
    fun problems(): List<MemoryProblem> = buildList {
        if (name.isBlank() || description.isBlank() || content.isBlank()) add(MemoryProblem.INCOMPLETE)
        if (name.isNotBlank() && !AgentMemory.validName(name)) add(MemoryProblem.NAME)
        if (description.trim().length > 160 || content.length > 8192) add(MemoryProblem.TOO_LONG)
    }

    fun create(): CreateMemoryRequest = CreateMemoryRequest(content = content, description = description.trim(), name = name.trim(), type = type)

    fun update(): UpdateMemoryRequest = UpdateMemoryRequest(content = content, description = description.trim())
}

// ---- activity ----------------------------------------------------------------------------

/** One activity row: its words' key, where it ran, the conversation it opens. Agents' acts, never the viewer's. */
data class ActivityRow(val item: GetAgentActivityDataItem) {
    /** `kernel.agentUi.activity.<summaryKey>` when the catalog names it; else the server's own summary. */
    val labelKey: String? get() = item.summaryKey.takeIf { it in ACTIVITY_KEYS }?.let { "kernel.agentUi.activity.$it" }

    val local: Boolean get() = item.runLocation == GetAgentActivityDataItemRunLocation.LOCAL
    val onComputer: Boolean get() = item.runLocation == GetAgentActivityDataItemRunLocation.NODE

    /** A stable list key (the feed has no ids): its time, kind and conversation. */
    val key: String get() = "${item.at}|${item.kind.wire}|${item.threadId.orEmpty()}|${item.summaryKey}"

    companion object {
        val ACTIVITY_KEYS: Set<String> = setOf(
            "message_create", "agent_local_session_reply", "agent_local_session_turn", "routine_status", "routine_run_completed",
            "sub_run_create", "sub_run_update", "memory_file_edited", "memory_fact_written", "memory_episode_written",
            "memory_episode_rebuilt", "memory_index_rebuilt", "memory_thread_forgotten", "approval_request_create",
            "approval_request_update", "ask",
        )
    }
}

/** The activity feed, paged by the oldest row's time (`before`), each row once. */
data class ActivityPages(val rows: List<ActivityRow> = emptyList(), val hasMore: Boolean = false) {
    /** The cursor for Load more. */
    val before: String? get() = rows.lastOrNull()?.item?.at

    fun loaded(first: List<GetAgentActivityDataItem>): ActivityPages = ActivityPages(first.map(::ActivityRow), first.size >= PAGE)

    fun appended(older: List<GetAgentActivityDataItem>): ActivityPages {
        val seen = rows.mapTo(HashSet()) { it.key }
        return ActivityPages(rows + older.map(::ActivityRow).filter { it.key !in seen }, older.size >= PAGE)
    }

    companion object {
        const val PAGE: Int = 30
    }
}
