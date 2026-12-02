// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.contract.GetAgentActivityDataItem
import sh.liaison.core.contract.GetAgentKnowledgeDataItem
import sh.liaison.core.contract.GetAgentMemoryTreeData
import sh.liaison.core.contract.ListAgentsDataItem
import sh.liaison.core.contract.ListAppSkillsDataItem
import sh.liaison.core.contract.ListRoutinesDataItem
import sh.liaison.core.contract.ListSkillsDataItem
import sh.liaison.core.server.SessionScope

/** A cached part and whether it is stale (offline, or older than the cache's max age). */
data class CachedAgents<T>(val value: T, val stale: Boolean)

/** An agent's skills as last read (both lists, so the app skills keep their on/off). */
@Serializable
data class SkillsSnapshot(val skills: List<ListSkillsDataItem>, val appSkills: List<ListAppSkillsDataItem>) {
    val sections: SkillSections get() = SkillSections.of(skills, appSkills)
}

private val AgentsJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = true
}

/**
 * The agent screens' offline copies (S17): the directory, and per agent its page, skills,
 * routines, knowledge, memory tree and the first activity page. Read-only while offline:
 * every write refuses. One snapshot per part in the core cache, per server, org and person,
 * wiped with every other row at sign-out or a server switch. Memory file contents, run
 * transcripts and memory search are never kept.
 */
class AgentsCache(private val cache: LiaisonCache, private val scope: SessionScope) {
    fun directory() = read("agents:directory", ListSerializer(ListAgentsDataItem.serializer()))

    fun putDirectory(v: List<ListAgentsDataItem>) = write("agents:directory", v, ListSerializer(ListAgentsDataItem.serializer()))

    /** [key]: the handle or id the page was opened with. */
    fun page(key: String) = read("agents:page:$key", AgentPage.serializer())

    fun putPage(key: String, v: AgentPage) = write("agents:page:$key", v, AgentPage.serializer())

    fun skills(agentId: String) = read("agents:skills:$agentId", SkillsSnapshot.serializer())

    fun putSkills(agentId: String, v: SkillsSnapshot) = write("agents:skills:$agentId", v, SkillsSnapshot.serializer())

    fun routines(agentId: String) = read("agents:routines:$agentId", ListSerializer(ListRoutinesDataItem.serializer()))

    fun putRoutines(agentId: String, v: List<ListRoutinesDataItem>) = write("agents:routines:$agentId", v, ListSerializer(ListRoutinesDataItem.serializer()))

    fun knowledge(agentId: String) = read("agents:knowledge:$agentId", ListSerializer(GetAgentKnowledgeDataItem.serializer()))

    fun putKnowledge(agentId: String, v: List<GetAgentKnowledgeDataItem>) = write("agents:knowledge:$agentId", v, ListSerializer(GetAgentKnowledgeDataItem.serializer()))

    fun memoryTree(agentId: String) = read("agents:memory:$agentId", GetAgentMemoryTreeData.serializer())

    fun putMemoryTree(agentId: String, v: GetAgentMemoryTreeData) = write("agents:memory:$agentId", v, GetAgentMemoryTreeData.serializer())

    fun activity(agentId: String) = read("agents:activity:$agentId", ListSerializer(GetAgentActivityDataItem.serializer()))

    fun putActivity(agentId: String, v: List<GetAgentActivityDataItem>) = write("agents:activity:$agentId", v, ListSerializer(GetAgentActivityDataItem.serializer()))

    private fun <T> read(key: String, serializer: KSerializer<T>): CachedAgents<T>? {
        val row = cache.snapshot(scope, key) ?: return null
        val value = runCatching { AgentsJson.decodeFromString(serializer, row.value) }.getOrNull() ?: return null
        return CachedAgents(value, row.stale)
    }

    private fun <T> write(key: String, value: T, serializer: KSerializer<T>) {
        cache.putSnapshot(scope, key, AgentsJson.encodeToString(serializer, value))
    }
}
