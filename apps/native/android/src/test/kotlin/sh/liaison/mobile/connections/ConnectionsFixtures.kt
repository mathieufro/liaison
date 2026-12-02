// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.connections

import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import sh.liaison.core.connections.ComputerAgent
import sh.liaison.core.connections.ComputerRow
import sh.liaison.core.connections.ConnectForm
import sh.liaison.core.connections.ConnectSnippets
import sh.liaison.core.connections.ConnectorCard
import sh.liaison.core.connections.Presence
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.GetAiModelsData
import sh.liaison.core.contract.GetHistorySettingsData
import sh.liaison.core.contract.GetMcpManagerConnectionUsageData
import sh.liaison.core.contract.GetMediaAnalysisSettingsData
import sh.liaison.core.contract.GetTranscriptionSettingsData
import sh.liaison.core.contract.ListAppCatalogConnectionsDataValueItem
import sh.liaison.core.contract.ListConnectionAccountsDataItem
import sh.liaison.core.contract.ListMcpClientConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionToolsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItem
import sh.liaison.core.contract.ProbeMcpServerData

internal fun <T> one(json: String, s: KSerializer<T>): T = ContractJson.decodeFromString(s, json)

internal fun <T> many(json: String, s: KSerializer<T>): List<T> = ContractJson.decodeFromString(ListSerializer(s), json)

/** Server-shaped answers for the connections and AI screens (the shapes the api contract validates). */
internal object Cx {
    val computers = listOf(
        ComputerRow("n1", "Studio Mac", "macos", Presence.Online, 2, 1, listOf("liaison", "website"), listOf(ComputerAgent("a1", "Support", "standard"), ComputerAgent("a2", "Builder", "open")), true, "2.0.0"),
        ComputerRow("n2", "Laptop", "macos", Presence.LastSeen("2026-12-01T09:00:00Z"), 0, 0, listOf("notes"), emptyList(), true, "2.0.0"),
        ComputerRow("n3", "Old desktop", "windows", Presence.Never, 0, 0, emptyList(), emptyList(), false, null),
    )

    val snippets = ConnectSnippets.of("https://acme.liaison.sh")

    val clients = many(
        """[{"id":"c1","label":"Claude Code","createdAt":"2026-11-20T10:00:00Z","lastUsedAt":"2026-12-02T08:00:00Z"},
        {"id":"c2","label":"Claude Desktop","createdAt":"2026-11-01T10:00:00Z","lastUsedAt":null}]""",
        ListMcpClientConnectionsDataItem.serializer(),
    )

    fun server(id: String, name: String, scope: String, status: String, disabled: Boolean = false, auth: String = "bearer") =
        """{"id":"$id","slug":"${name.lowercase()}","displayName":"$name","transport":"http","ownershipScope":"$scope","managedBy":"ui",
        "agentVisibility":"discoverable","exposeViaGateway":false,"connectionDefaultPolicy":"gate_writes","rateCapPerMinute":null,
        "disabled":$disabled,"status":"$status","toolCount":12,"accessMode":"everyone","authFlavor":"$auth","createdAt":"2026-11-01T00:00:00Z",
        "createdBy":"u1","customHeaderNames":["X-Team"],"orgId":"o1","secretsUnreadable":false,"updatedAt":"2026-11-01T00:00:00Z","httpUrl":"https://mcp.$id.example.com/mcp"}"""

    val myServers = many(
        "[${server("m1", "Linear", "personal", "connected")},${server("m2", "Jira", "personal", "needs_reauth", auth = "oauth_dcr")}]",
        ListMcpManagerConnectionsDataItem.serializer(),
    )
    val orgServers = many("[${server("m3", "Sentry", "org", "connected", auth = "oauth_dcr")},${server("m4", "Files", "org", "connected", disabled = true)}]", ListMcpManagerConnectionsDataItem.serializer())

    val tools = many(
        """[{"name":"list_issues","description":"List the issues of a team","readOnly":true,"effectiveDecision":"auto","source":"default"},
        {"name":"create_issue","description":"Create an issue","readOnly":false,"effectiveDecision":"gate","source":"default"},
        {"name":"delete_issue","readOnly":false,"effectiveDecision":"deny","source":"override"},
        {"name":"weird_tool","readOnly":false,"unavailableReason":"its input schema has a recursive type"}]""",
        ListMcpManagerConnectionToolsDataItem.serializer(),
    )

    val usage = one(
        """{"calls":148,"errors":3,"p95LatencyMs":820,"bytesIn":1200,"bytesOut":5600,"windowMs":86400000,"topTools":[{"toolName":"list_issues","calls":120},{"toolName":"create_issue","calls":28}]}""",
        GetMcpManagerConnectionUsageData.serializer(),
    )

    fun probe(mode: String) = one(
        """{"mode":"$mode","callbackUrl":"https://acme.liaison.sh/api/mcp-manager/oauth/callback","resource":"https://mcp.example.com/mcp","scopes":[],"requiresClientSecret":true,"issuer":null}""",
        ProbeMcpServerData.serializer(),
    )

    val cards = listOf(ConnectorCard("database", "Database", false), ConnectorCard("gitlab", "GitLab", false), ConnectorCard("pennylane", "Pennylane", true))

    private const val TOKEN_FIELDS = """[{"name":"baseUrl","label":"GitLab address","type":"text","readable":true,"required":true},
        {"name":"token","label":"Access token","type":"password","required":true}]"""

    val credentials = one(
        """{"name":"api","type":"credentials","optional":false,"adminScope":"gitlab:accounts:admin","purpose":"Read projects, issues and merge requests",
        "accounts":{"active":1,"error":1},"credentialFields":$TOKEN_FIELDS}""",
        ListAppCatalogConnectionsDataValueItem.serializer(),
    )
    val oauth = one(
        """{"name":"oauth","type":"oauth2","optional":true,"adminScope":"gitlab:accounts:admin","purpose":"Sign in with GitLab","accounts":{"active":0,"error":0}}""",
        ListAppCatalogConnectionsDataValueItem.serializer(),
    )

    fun account(id: String, name: String, status: String) = """{"id":"$id","identifier":"$name","label":"$name","status":"$status","connectedAt":"2026-11-20T00:00:00Z",
        "connectedByName":"Ada","hasRefreshToken":false,"isMine":true,"ownerType":"org","updatedAt":"2026-11-20T00:00:00Z"}"""

    val accounts = many("[${account("acc1", "gitlab.example.com", "active")},${account("acc2", "old-instance", "error")}]", ListConnectionAccountsDataItem.serializer())

    val form = ConnectForm("gitlab", credentials)
    val oauthForm = ConnectForm("gitlab", oauth)

    val models = one(
        """{"auto":{"modelKey":"openai:gpt-x","resolvedKey":"anthropic:claude-y"},"blockedHosts":{"defaultHosts":["OpenInference"],"hosts":["OpenInference","Acme Cloud"],"isDefault":false},
        "defaultReasoningLevel":"medium","demoLocked":false,
        "providers":[{"provider":"anthropic","label":"Anthropic","keySet":true,"maskedHint":"…a1b2","usable":true},
                     {"provider":"openrouter","label":"OpenRouter","keySet":false,"usable":true},
                     {"provider":"openai","label":"OpenAI","keySet":false,"usable":false}],
        "servers":[{"id":"s1","name":"Lab box","baseURL":"http://10.0.0.2:11434/v1","keySet":false,"addedAt":"2026-11-01T00:00:00Z"}],
        "models":[
          {"key":"anthropic:claude-y","displayName":"Claude Y","provider":"anthropic","providerLabel":"Anthropic","enabled":true,"available":true,"native":true,"tools":true,"contextWindow":200000,"inputCostPerM":"3.00","outputCostPerM":"15.00","reasoning":{"allowedLevels":["off","low","high"],"defaultLevel":"high"}},
          {"key":"openrouter:deep","displayName":"Deep V4","provider":"openrouter","providerLabel":"OpenRouter","enabled":false,"available":true,"native":false,"tools":true,"contextWindow":1200000,"inputCostPerM":"0.20","outputCostPerM":"0.80","reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}},
          {"key":"openai:gpt-x","displayName":"GPT X","provider":"openai","providerLabel":"OpenAI","enabled":true,"available":false,"native":true,"tools":true,"reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}},
          {"key":"openai:gpt-z","displayName":"GPT Z","provider":"openai","providerLabel":"OpenAI","enabled":true,"available":false,"native":true,"tools":true,"reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}},
          {"key":"custom:s1:llama","displayName":"llama","provider":"custom","providerLabel":"Custom","enabled":true,"available":true,"native":false,"tools":false,"contextWindow":8192,"reasoning":{"allowedLevels":["off"],"defaultLevel":"off"}}
        ]}""",
        GetAiModelsData.serializer(),
    )

    val transcription = one(
        """{"available":[{"key":"google:stt","label":"Google speech","provider":"google","pricePerMinuteUsd":0.016},{"key":"openrouter:whisper","label":"Whisper","provider":"openrouter"}],"current":null,"default":"google:stt"}""",
        GetTranscriptionSettingsData.serializer(),
    )

    val history = GetHistorySettingsData(budgetTokens = 200_000, defaultBudgetTokens = 120_000, maxBudgetTokens = 400_000, minBudgetTokens = 40_000, warmCompaction = true)

    val media = one("""{"tickets":{"image":true,"video":false},"mail":{"image":true,"video":true}}""", GetMediaAnalysisSettingsData.serializer())
}
