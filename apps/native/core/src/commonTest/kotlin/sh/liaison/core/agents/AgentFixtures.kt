// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.agents

import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.ListRoutinesDataItem

/** Server-shaped agent answers (the shapes `apps/api/src/modules/agent/directory/native-contract.ts` validates). */
object AgentFixtures {
    const val AGENT_ID = "aaaaaaaa-0000-4000-8000-000000000001"
    const val PERSONAL_ID = "aaaaaaaa-0000-4000-8000-000000000002"

    val AGENTS = """{"data":[
        {"id":"$AGENT_ID","handle":"@support","displayName":"Support","kind":"role","purpose":"Answers customers.","state":"active","channelCount":2,"avatarColor":1},
        {"id":"$PERSONAL_ID","handle":"@ada","displayName":"Ada's agent","kind":"personal","ownerUserId":"u1","purpose":"","state":"active","channelCount":0},
        {"id":"aaaaaaaa-0000-4000-8000-000000000003","handle":"@old","displayName":"Old","kind":"role","purpose":"","state":"archived","channelCount":0}
    ]}"""

    fun agent(id: String = AGENT_ID, kind: String = "role", owner: String? = null) = """{"data":{"id":"$id","handle":"@support","displayName":"Support","kind":"$kind",
        ${owner?.let { "\"ownerUserId\":\"$it\"," } ?: ""}"purpose":"Answers customers.","state":"active","runsOn":"liaison",
        "capabilityCategories":["Tickets","Mail"],"channels":[{"id":"t1","handle":"#help","name":"help"}],
        "counts":{"skills":2,"routines":3,"memoryFiles":4,"knowledgePointers":1},"lastActivityAt":"2026-12-01T09:00:00Z"}}"""

    fun routine(
        id: String,
        name: String,
        enabled: Boolean = true,
        status: String = "active",
        kind: String = "recurring",
        cron: String? = "0 9 * * 1-5",
        timezone: String? = "Europe/Paris",
        event: String? = null,
        lastRunError: String? = null,
    ) = """{"id":"$id","orgId":"o1","name":"$name","description":"Does $name","prompt":"Do it","kind":"$kind",
        ${cron?.let { "\"cron\":\"$it\"," } ?: ""}${timezone?.let { "\"timezone\":\"$it\"," } ?: ""}${event?.let { "\"event\":\"$it\"," } ?: ""}
        ${lastRunError?.let { "\"lastRunError\":\"$it\"," } ?: ""}
        "enabled":$enabled,"status":"$status","approver":"default","canWrite":true,"createdAt":"2026-11-01T09:00:00Z",
        "createdByActorType":"user","followUp":false,"ownerUserId":"u1","ownerAgentId":"$AGENT_ID","runsOn":"cloud",
        "scopes":["tickets:read"],"sourceKind":"user","updatedAt":"2026-11-01T09:00:00Z","visibility":"personal",
        "lastRun":{"id":"run-$id","ranAt":"2026-12-01T08:00:00Z","status":"succeeded"}}"""

    fun routineItem(json: String): ListRoutinesDataItem = ContractJson.decodeFromString(ListRoutinesDataItem.serializer(), json)

    val SKILLS = """{"data":[
        {"id":"s1","name":"draft-reply","description":"Drafts replies","body":"Be kind.","source":"personal","requiredScopes":[],"ownerAgentId":"$AGENT_ID","canWrite":true},
        {"name":"triage","description":"Triage tickets","body":"…","source":"app","appName":"tickets","requiredScopes":["tickets:read"],"canWrite":false}
    ]}"""

    val APP_SKILLS = """{"data":[{"appName":"tickets","name":"triage","description":"Triage tickets","enabled":false}]}"""
}
