// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agents

import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import sh.liaison.core.agents.AgentsClient
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.Envelope
import sh.liaison.core.contract.GetAgentData
import sh.liaison.core.contract.ListRoutinesDataItem
import sh.liaison.core.log.NoopLogger
import sh.liaison.core.platform.ClientInfo
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.core.server.ServerConnection
import sh.liaison.mobile.FakeLiaison
import sh.liaison.mobile.SERVER

/** Server-shaped agent answers (the shapes the agents native contract validates), as the core's AgentFixtures. */
object Ax {
    const val AGENT_ID = "aaaaaaaa-0000-4000-8000-000000000001"
    const val PERSONAL_ID = "aaaaaaaa-0000-4000-8000-000000000002"

    val AGENTS = """{"data":[
        {"id":"$AGENT_ID","handle":"@support","displayName":"Support","kind":"role","purpose":"Answers customers.","state":"active","channelCount":1,"avatarColor":1},
        {"id":"$PERSONAL_ID","handle":"@ann","displayName":"Ann Lee's agent","kind":"personal","ownerUserId":"u1","purpose":"","state":"active","channelCount":0}
    ]}"""

    fun agent(id: String = AGENT_ID, kind: String = "role", owner: String? = null, name: String = "Support", handle: String = "@support") = """{"data":{"id":"$id","handle":"$handle","displayName":"$name","kind":"$kind",
        ${owner?.let { "\"ownerUserId\":\"$it\"," } ?: ""}"purpose":"Answers customers on the help desk.","state":"active","runsOn":"liaison","avatarColor":1,
        "capabilityCategories":["Tickets","Mail","Knowledge"],"channels":[{"id":"t1","handle":"#help","name":"help"}],
        "counts":{"skills":2,"routines":3,"memoryFiles":4,"knowledgePointers":1},"lastActivityAt":"2026-11-30T09:00:00Z"}}"""

    fun routine(id: String, name: String, enabled: Boolean = true, status: String = "active", cron: String? = "0 9 * * 1-5", lastRunStatus: String = "succeeded", lastRunError: String? = null) =
        """{"id":"$id","orgId":"o1","name":"$name","description":"Sends $name","prompt":"Summarize the open tickets.","kind":"recurring",
        ${cron?.let { "\"cron\":\"$it\"," } ?: ""}"timezone":"Europe/Paris",${lastRunError?.let { "\"lastRunError\":\"$it\"," } ?: ""}
        "enabled":$enabled,"status":"$status","approver":"default","canWrite":true,"createdAt":"2026-11-01T09:00:00Z",
        "createdByActorType":"user","followUp":false,"ownerUserId":"u1","ownerAgentId":"$AGENT_ID","runsOn":"cloud",
        "scopes":["tickets:read"],"sourceKind":"user","updatedAt":"2026-11-01T09:00:00Z","visibility":"personal",
        "lastRun":{"id":"run-$id","ranAt":"2026-11-30T08:00:00Z","status":"$lastRunStatus"}}"""

    val ROUTINES = """{"data":[${routine("r1", "daily-digest")},${routine("r2", "weekly-report", enabled = false, status = "paused_no_credits", cron = "0 8 * * 1", lastRunStatus = "skipped_no_credits")}]}"""

    val SKILLS = """{"data":[
        {"id":"s1","name":"draft-reply","description":"Drafts a reply in the house tone","body":"Be brief and kind.","source":"personal","requiredScopes":[],"ownerAgentId":"$AGENT_ID","canWrite":true},
        {"name":"triage","description":"Sorts new tickets","body":"Read, label, route.","source":"app","appName":"tickets","requiredScopes":["tickets:read"],"canWrite":false}
    ]}"""

    val APP_SKILLS = """{"data":[{"appName":"tickets","name":"triage","description":"Sorts new tickets","enabled":true}]}"""

    val MEMORY = """{"data":{"files":[
        {"path":"MEMORY.md","name":"MEMORY","description":"Index","type":"index","modified":"2026-11-30","requiredScopes":[],"sourceKind":"agent"},
        {"path":"project/reply-format.md","name":"reply-format","description":"Prefers short replies","type":"project","modified":"2026-11-29","requiredScopes":[],"sourceKind":"human"},
        {"path":"checkpoints/t-1.md","name":"t-1","description":"Summary","type":"checkpoint","modified":"2026-11-28","requiredScopes":[],"sourceKind":"agent","threadHandle":"t-1"}
    ],"index":{"lines":12,"nearLimit":false,"full":false}}}"""

    val KNOWLEDGE = """{"data":[{"id":"k1","collectionId":"c1","collectionName":"Support playbook","createdAt":"2026-10-01T09:00:00Z","documentCount":12,"lastUpdatedAt":"2026-11-29T09:00:00Z"}]}"""

    val ACTIVITY = """{"data":[
        {"at":"2026-11-30T09:00:00Z","kind":"turn","runLocation":"liaison","summary":"Replied","summaryKey":"message_create","threadId":"t1","threadName":"help"},
        {"at":"2026-11-30T08:00:00Z","kind":"routine_tick","runLocation":"node","summary":"Finished a routine run","summaryKey":"routine_run_completed"}
    ]}"""

    val SETTINGS = """{"data":{"id":"$PERSONAL_ID","handle":"@ann","displayName":"Ann Lee's agent","kind":"personal","ownerUserId":"u1","purpose":"Your own assistant.","state":"active","systemPrompt":"Be helpful.","modelPreference":"gone-model","avatarColor":4}}"""

    val MODELS = """{"data":{"autoReasoningLevel":"high","demoLocked":false,"models":[{"autoEligible":true,"contextWindow":200000,"displayName":"Fast model","key":"fast","modelId":"fast-1","provider":"p","providerLabel":"Provider","reasoning":{"allowedLevels":["low","high"],"defaultLevel":"high"},"tierMinimum":"starter","tools":true}]}}"""

    fun detail(json: String = agent()): GetAgentData = ContractJson.decodeFromString(Envelope.serializer(GetAgentData.serializer()), json).data

    fun routineItem(json: String): ListRoutinesDataItem = ContractJson.decodeFromString(ListRoutinesDataItem.serializer(), json)

    /** Scopes of a member who reads skills, routines and memory. */
    val MEMBER = listOf("kernel:skills:read", "kernel:routines:read", "kernel:agent:memory:read", "kernel:threads:write")
}

/** A fake server, a scope and the agents deps over them. */
class AgentWorld(scopes: List<String> = Ax.MEMBER) {
    val server = FakeLiaison()
    private val thread = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    val scope = CoroutineScope(SupervisorJob() + thread)
    val connection = ServerConnection(SERVER, ClientInfo(ClientPlatform.ANDROID, "2.0.0"), InMemorySecureStore(), NoopLogger, server.engine, cacheDispatcher = Dispatchers.Unconfined)
    @Volatile var scopes: List<String> = scopes
    val deps = AgentsDeps(AgentsClient(connection.api), cacheOf = { null }, selfId = { "u1" }, scopes = { this.scopes })
    @Volatile var offline = false
    val notices = java.util.Collections.synchronizedList(mutableListOf<AgentNotice>())

    init {
        runBlocking { connection.auth.saveSession("A0", "R0") }
    }

    fun close() = scope.cancel()
}
