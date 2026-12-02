// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.CreateAgentData
import sh.liaison.core.contract.GetAgentActivityDataItem
import sh.liaison.core.contract.GetAgentData
import sh.liaison.core.contract.GetAgentDefinitionData
import sh.liaison.core.contract.GetAgentKnowledgeDataItem
import sh.liaison.core.contract.GetAgentMemoryTreeData
import sh.liaison.core.contract.GetAppSkillData
import sh.liaison.core.contract.GetRoutineRunTranscriptData
import sh.liaison.core.contract.GetScopeCatalogDataItem
import sh.liaison.core.contract.ListAgentsDataItem
import sh.liaison.core.contract.ListAppSkillsDataItem
import sh.liaison.core.contract.ListRoutineEventsDataItem
import sh.liaison.core.contract.ListRoutineRunsDataItem
import sh.liaison.core.contract.ListRoutineTemplatesDataItem
import sh.liaison.core.contract.ListRoutinesDataItem
import sh.liaison.core.contract.ListSkillsDataItem
import sh.liaison.core.contract.SearchAgentMemoryDataHitsItem
import sh.liaison.core.contract.SearchAgentsData

/**
 * For Swift: agent answers decoded from the server's JSON (the stand-in server of the debug
 * builds and the tests reads the contract's own shapes, never hand-built objects), and the
 * few core values Swift cannot build without default arguments.
 */
object SwiftAgentsJson {
    private fun <T> one(s: KSerializer<T>, json: String): T = ContractJson.decodeFromString(s, json)

    private fun <T> many(s: KSerializer<T>, json: String): List<T> = ContractJson.decodeFromString(ListSerializer(s), json)

    fun agents(json: String): List<ListAgentsDataItem> = many(ListAgentsDataItem.serializer(), json)

    fun agent(json: String): GetAgentData = one(GetAgentData.serializer(), json)

    fun definition(json: String): GetAgentDefinitionData = one(GetAgentDefinitionData.serializer(), json)

    fun search(json: String): SearchAgentsData = one(SearchAgentsData.serializer(), json)

    fun skills(json: String): List<ListSkillsDataItem> = many(ListSkillsDataItem.serializer(), json)

    fun appSkills(json: String): List<ListAppSkillsDataItem> = many(ListAppSkillsDataItem.serializer(), json)

    fun appSkill(json: String): GetAppSkillData = one(GetAppSkillData.serializer(), json)

    fun routines(json: String): List<ListRoutinesDataItem> = many(ListRoutinesDataItem.serializer(), json)

    fun runs(json: String): List<ListRoutineRunsDataItem> = many(ListRoutineRunsDataItem.serializer(), json)

    fun transcript(json: String): GetRoutineRunTranscriptData = one(GetRoutineRunTranscriptData.serializer(), json)

    fun templates(json: String): List<ListRoutineTemplatesDataItem> = many(ListRoutineTemplatesDataItem.serializer(), json)

    fun scopeOptions(json: String): List<GetScopeCatalogDataItem> = many(GetScopeCatalogDataItem.serializer(), json)

    fun events(json: String): List<ListRoutineEventsDataItem> = many(ListRoutineEventsDataItem.serializer(), json)

    fun memoryTree(json: String): GetAgentMemoryTreeData = one(GetAgentMemoryTreeData.serializer(), json)

    fun memoryHits(json: String): List<SearchAgentMemoryDataHitsItem> = many(SearchAgentMemoryDataHitsItem.serializer(), json)

    fun knowledge(json: String): List<GetAgentKnowledgeDataItem> = many(GetAgentKnowledgeDataItem.serializer(), json)

    fun activity(json: String): List<GetAgentActivityDataItem> = many(GetAgentActivityDataItem.serializer(), json)

    fun settings(json: String): CreateAgentData = one(CreateAgentData.serializer(), json)

    /** [r] switched on or off (the row a list shows at once, before the server answers). */
    fun withEnabled(r: ListRoutinesDataItem, enabled: Boolean): ListRoutinesDataItem = r.copy(enabled = enabled)

    /** An activity page appended to the first: the core's paging (each row once). */
    fun pages(first: List<GetAgentActivityDataItem>): ActivityPages = ActivityPages().loaded(first)
}
