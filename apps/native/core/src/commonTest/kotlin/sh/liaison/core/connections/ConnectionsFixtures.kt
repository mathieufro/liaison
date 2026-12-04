// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetAiModelsData
import sh.liaison.core.contract.ListAppCatalogConnectionsDataValueItem
import sh.liaison.core.contract.ProbeMcpServerData

/** Server-shaped answers (the shapes the api's native contracts validate for these routes). */
object ConnectionsFixtures {
    fun node(id: String, name: String, online: Boolean, lastSeen: String?, running: Int = 0, folders: List<String> = emptyList(), pins: List<String> = emptyList()) =
        """{"id":"$id","name":"$name","deviceId":"d-$id","enabled":true,"online":$online,"lastSeenAt":${lastSeen?.let { "\"$it\"" } ?: "null"},
        "createdAt":"2026-11-01T00:00:00Z","os":"macos","appVersion":"2.0.0","maxLiveSessions":4,"maxLiveBackground":2,"simulated":false,
        "queue":{"queued":0,"running":$running},"sharedFolderNames":[${folders.joinToString(",") { "\"$it\"" }}],
        "levelPins":[${pins.joinToString(",") { """{"agentId":"$it","level":"standard"}""" }}]}"""

    fun nodes(vararg n: String) = """{"data":{"nodes":[${n.joinToString(",")}],"queuedJobs":0}}"""

    fun session(id: String, nodeId: String?) =
        """{"id":"$id","agentId":"a1","autonomy":"auto","configKind":"default","createdAt":"2026-12-01T10:00:00Z","following":false,"lastSeq":1,
        "level":"standard","model":"m","muted":false,"nodeId":${nodeId?.let { "\"$it\"" } ?: "null"},"ownerUserId":"u1","pendingCount":0,"prompt":"p",
        "pushed":false,"source":"web","state":"running","status":"running","title":"T","tokensCacheRead":0,"tokensCacheWrite1h":0,
        "tokensCacheWrite5m":0,"tokensIn":0,"tokensOut":0,"updatedAt":"2026-12-01T10:00:00Z"}"""

    fun sessions(rows: List<String>, next: String?) = """{"data":{"sessions":[${rows.joinToString(",")}],"nextCursor":${next?.let { "\"$it\"" } ?: "null"}}}"""

    const val AGENTS = """{"data":[{"id":"a1","displayName":"Support","handle":"support","kind":"named","purpose":"","channelCount":0,"state":"active"},
        {"id":"a2","displayName":"Finance","handle":"finance","kind":"named","purpose":"","channelCount":0,"state":"active"}]}"""

    fun server(id: String, name: String, scope: String, status: String, disabled: Boolean = false) =
        """{"id":"$id","slug":"${name.lowercase()}","displayName":"$name","transport":"http","ownershipScope":"$scope","managedBy":"ui",
        "agentVisibility":"discoverable","exposeViaGateway":false,"connectionDefaultPolicy":"gate_writes","rateCapPerMinute":null,
        "disabled":$disabled,"status":"$status","toolCount":3,"accessMode":"everyone","authFlavor":"bearer","createdAt":"2026-11-01T00:00:00Z",
        "createdBy":"u1","customHeaderNames":["X-Team"],"orgId":"o1","secretsUnreadable":false,"updatedAt":"2026-11-01T00:00:00Z","httpUrl":"https://mcp.example.com/mcp"}"""

    fun probe(mode: String, secret: Boolean = false): ProbeMcpServerData = ContractJson.decodeFromString(
        ProbeMcpServerData.serializer(),
        """{"mode":"$mode","callbackUrl":"https://liaison.example.com/api/mcp-manager/oauth/callback","resource":"https://mcp.example.com/mcp","scopes":[],"requiresClientSecret":$secret,"issuer":null}""",
    )

    fun connection(type: String, fields: String = "[]", vars: String = "[]"): ListAppCatalogConnectionsDataValueItem = ContractJson.decodeFromString(
        ListAppCatalogConnectionsDataValueItem.serializer(),
        """{"name":"api","type":"$type","optional":false,"adminScope":"gitlab:accounts:admin","accounts":{"active":0,"error":0},
        "credentialFields":$fields,"templateVars":$vars}""",
    )

    const val TOKEN_FIELDS = """[{"name":"baseUrl","label":"Base URL","type":"text","readable":true,"required":true},
        {"name":"token","label":"Access token","type":"password","required":true,"refusePattern":{"code":"pat","message":"Use a project token","pattern":"^glpat-old"}}]"""

    const val AI_MODELS = """{"auto":{"modelKey":"openai:gpt-x","resolvedKey":"anthropic:claude-y"},"blockedHosts":{"defaultHosts":["A"],"hosts":["A"],"isDefault":true},
        "defaultReasoningLevel":null,"demoLocked":false,
        "providers":[{"provider":"anthropic","label":"Anthropic","keySet":true,"maskedHint":"…abcd","usable":true},
                     {"provider":"openai","label":"OpenAI","keySet":false,"usable":false},
                     {"provider":"google","label":"Google","keySet":false,"usable":false}],
        "servers":[{"id":"s1","name":"Lab box","baseURL":"http://10.0.0.2:11434/v1","keySet":false,"addedAt":"2026-11-01T00:00:00Z"}],
        "models":[
          {"key":"anthropic:claude-y","displayName":"Claude Y","provider":"anthropic","providerLabel":"Anthropic","enabled":true,"available":true,"native":true,"tools":true,"contextWindow":200000,"reasoning":{"allowedLevels":["off","low","high"],"defaultLevel":"high"}},
          {"key":"openai:gpt-x","displayName":"GPT X","provider":"openai","providerLabel":"OpenAI","enabled":true,"available":false,"native":true,"tools":true,"contextWindow":1000000,"reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}},
          {"key":"openai:gpt-z","displayName":"GPT Z","provider":"openai","providerLabel":"OpenAI","enabled":true,"available":false,"native":true,"tools":true,"reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}},
          {"key":"google:g1","displayName":"G1","provider":"google","providerLabel":"Google","enabled":true,"available":false,"native":true,"tools":true,"reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}},
          {"key":"custom:s1:llama","displayName":"llama","provider":"custom","providerLabel":"Custom","enabled":false,"available":true,"native":false,"tools":false,"contextWindow":8192,"reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}}
        ]}"""

    fun aiModels(): GetAiModelsData = ContractJson.decodeFromString(GetAiModelsData.serializer(), AI_MODELS)
}
