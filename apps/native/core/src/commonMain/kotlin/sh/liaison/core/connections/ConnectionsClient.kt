// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.AuthorizeConnectionRequest
import sh.liaison.core.contract.CreateRoutineRequestAgentReasoningLevel
import sh.liaison.core.contract.GetAiModelsData
import sh.liaison.core.contract.GetHistorySettingsData
import sh.liaison.core.contract.GetMcpManagerConnectionUsageData
import sh.liaison.core.contract.GetMediaAnalysisSettingsData
import sh.liaison.core.contract.GetTranscriptionSettingsData
import sh.liaison.core.contract.ListAiKeysDataItem
import sh.liaison.core.contract.ListAppCatalogConnectionsDataValueItem
import sh.liaison.core.contract.ListConnectionAccountsDataItem
import sh.liaison.core.contract.ListMcpClientConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionAuditDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionToolsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItemConnectionDefaultPolicy
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItemOwnershipScope
import sh.liaison.core.contract.ListMcpManagerToolPoliciesDataItemOverrideDecision
import sh.liaison.core.contract.ProbeMcpServerData
import sh.liaison.core.contract.ProbeMcpServerRequest
import sh.liaison.core.contract.RedeemConnectionHandoffRequest
import sh.liaison.core.contract.SaveAiKeyRequest
import sh.liaison.core.contract.SetConnectionOAuthClientRequest
import sh.liaison.core.contract.SetHistorySettingsRequest
import sh.liaison.core.contract.SetMcpManagerToolPolicyRequest
import sh.liaison.core.contract.SetMediaAnalysisSettingsRequest
import sh.liaison.core.contract.SetMediaAnalysisSettingsRequestMail
import sh.liaison.core.contract.SetTranscriptionModelRequest
import sh.liaison.core.contract.StartMcpManagerOAuthRequest
import sh.liaison.core.contract.UpdateAiModelsRequest
import sh.liaison.core.contract.UpdateMcpManagerConnectionRequest
import sh.liaison.core.contract.UpdateOrgRequest
import sh.liaison.core.contract.UpdateOrgRequestSettings
import sh.liaison.core.contract.UpdateOrgRequestSettingsWebContentProtection

/**
 * The connections and AI screens' REST, typed LiaisonApi calls only, the web pages' semantics:
 * - removals (a computer, a client, a server, an account, a key) are done on 404;
 * - secrets ([SecretText]) are revealed only into the request body, never into an outcome,
 *   a log line (the transport logs method and path only) or the cache;
 * - OAuth runs in the system browser: a start answers the provider's URL and the [OAuthFlow]
 *   the `liaison://oauth-complete` link must match ([completeOAuth]);
 * - creates a person may press again carry a request key (AI key, MCP server).
 */
class ConnectionsClient(private val api: LiaisonApi) {
    /** The one OAuth flow this session waits for. */
    val handoffs: OAuthHandoffs = OAuthHandoffs()

    private val _completed = kotlinx.coroutines.flow.MutableStateFlow<OAuthCompletion?>(null)

    /** The last handoff this session redeemed (or refused): the screen waiting on it refreshes. */
    val completed: kotlinx.coroutines.flow.StateFlow<OAuthCompletion?> = _completed

    /** The screen showed [completion]: it is not shown again. */
    fun consumed(completion: OAuthCompletion) {
        _completed.compareAndSet(completion, null)
    }

    val origin: String get() = api.server.origin

    // ---- computers ---------------------------------------------------------------------

    /**
     * The person's computers with their counts: sessions running and waiting (both groups read
     * to their last page), folders, and the agents pinned to each (named from `/api/agents`).
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun computers(): List<ComputerRow> = coroutineScope {
        val nodes = async { api.listMyNodes().data.nodes }
        val running = async { runCatching { sessionNodes("running") }.getOrNull() }
        val waiting = async { runCatching { sessionNodes("needs_you") }.getOrNull() }
        val names = async { runCatching { api.listAgents().associate { it.id to it.displayName } }.getOrDefault(emptyMap()) }
        val r = running.await()?.let(ComputerRow::countByNode)
        val w = waiting.await()?.let(ComputerRow::countByNode)
        val n = names.await()
        nodes.await().map { ComputerRow.of(it, r, w, n) }
    }

    private suspend fun sessionNodes(group: String): List<String?> {
        val out = mutableListOf<String?>()
        var cursor: String? = null
        var pages = 0
        do {
            val page = api.listNodeSessions(group, cursor).data
            out += page.sessions.map { it.nodeId }
            cursor = page.nextCursor
            pages++
        } while (cursor != null && pages < MAX_PAGES)
        return out
    }

    /** Removes a computer: its credential stops at once (404: already gone). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeComputer(id: String): RemoveOutcome = removal { api.revokeComputer(id) }

    // ---- MCP clients connected to Liaison ----------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun snippets(): ConnectSnippets = ConnectSnippets.of(api.getMcpConnectInfo().baseUrl)

    @Throws(ApiError::class, CancellationException::class)
    suspend fun clients(): List<ListMcpClientConnectionsDataItem> = api.listMcpClientConnections()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun revokeClient(id: String): RemoveOutcome = removal { api.revokeMcpClientConnection(id) }

    // ---- MCP servers (mcp-manager) -----------------------------------------------------

    /** The servers [ownership] holds: the person's own (Connected tools) or the organization's (Connectors). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun servers(ownership: ListMcpManagerConnectionsDataItemOwnershipScope): List<ListMcpManagerConnectionsDataItem> =
        api.listMcpManagerConnections().data.filter { it.ownershipScope == ownership }.sortedBy { it.displayName.lowercase() }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun server(id: String): ListMcpManagerConnectionsDataItem? = api.listMcpManagerConnections().data.firstOrNull { it.id == id }

    /** What signing in to [url] takes (step 1). A refusal comes back as its words. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun probe(url: String): Result<ProbeMcpServerData> = try {
        Result.success(api.probeMcpServer(ProbeMcpServerRequest(url.trim())).data)
    } catch (e: ApiError.Http) {
        if (e.status >= 500 && e.status != 502 && e.status != 503) throw e
        Result.failure(e)
    }

    /**
     * Saves [draft] and connects it (step 2): a token or open server is dialled at once and
     * removed again if the dial fails (a failed add leaves nothing); an OAuth one answers the
     * provider's page to open. A slug already used takes the next free one.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun add(draft: McpAddDraft, ownership: ListMcpManagerConnectionsDataItemOwnershipScope, idempotencyKey: String): McpAddOutcome {
        val id = try {
            save(draft, ownership, idempotencyKey)
        } catch (e: ApiError.Http) {
            if (e.status >= 500) throw e
            return McpAddOutcome.Failed(e.serverMessage)
        }
        if (draft.signIn.isOAuth) {
            return try {
                val (url, flow) = startServerSignIn(id)
                McpAddOutcome.SignIn(id, url, flow)
            } catch (e: ApiError) {
                discard(id)
                McpAddOutcome.Failed((e as? ApiError.Http)?.serverMessage ?: throw e)
            }
        }
        return when (val t = test(id)) {
            is McpTestOutcome.Ok -> McpAddOutcome.Ready(id, t.toolCount)
            is McpTestOutcome.Failed -> {
                discard(id)
                McpAddOutcome.Failed(t.message)
            }
        }
    }

    private suspend fun save(draft: McpAddDraft, ownership: ListMcpManagerConnectionsDataItemOwnershipScope, key: String): String {
        var attempt = 0
        while (true) {
            try {
                return api.createMcpManagerConnection(draft.request(ownership, attempt), "$key:$attempt").id
            } catch (e: ApiError.Http) {
                if (e.code == "slug_conflict" && attempt < 20) attempt++ else throw e
            }
        }
    }

    /** Removes a server that never worked (a failed add, an abandoned sign-in). */
    suspend fun discard(id: String) {
        runCatching { api.deleteMcpManagerConnection(id) }
    }

    /** Starts a server's provider sign-in: the URL to open and the flow its link completes. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun startServerSignIn(id: String): Pair<String, OAuthFlow> {
        val flow = handoffs.begin(OAuthTarget.McpServer(id))
        val url = api.startMcpManagerOAuth(id, StartMcpManagerOAuthRequest(MOBILE, flow.challenge, S256, flow.state)).authorizationUrl
        return url to flow
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun test(id: String): McpTestOutcome = try {
        val r = api.testMcpManagerConnection(id)
        if (r.ok) McpTestOutcome.Ok((r.toolCount ?: r.tools?.size?.toLong() ?: 0L).toInt())
        else McpTestOutcome.Failed(r.error?.message.orEmpty())
    } catch (e: ApiError.Http) {
        McpTestOutcome.Failed(e.serverMessage)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun tools(id: String): List<ListMcpManagerConnectionToolsDataItem> = api.listMcpManagerConnectionTools(id).data

    /** One tool's decision (null: the connection default). Set-style. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setToolDecision(id: String, tool: String, decision: ListMcpManagerToolPoliciesDataItemOverrideDecision?) {
        api.setMcpManagerToolPolicy(id, SetMcpManagerToolPolicyRequest(toolName = tool, overrideDecision = decision))
    }

    /** The connection default policy, and that the tools were reviewed (the review's Done). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setDefaultPolicy(id: String, policy: ListMcpManagerConnectionsDataItemConnectionDefaultPolicy, reviewed: Boolean) {
        api.updateMcpManagerConnection(id, UpdateMcpManagerConnectionRequest(connectionDefaultPolicy = policy, toolsReviewed = if (reviewed) true else null))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setEnabled(id: String, enabled: Boolean) {
        if (enabled) api.enableMcpManagerConnection(id) else api.disableMcpManagerConnection(id)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun deleteServer(id: String): RemoveOutcome = removal { api.deleteMcpManagerConnection(id) }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun usage(id: String): GetMcpManagerConnectionUsageData = api.getMcpManagerConnectionUsage(id, "24h").data

    @Throws(ApiError::class, CancellationException::class)
    suspend fun audit(id: String): List<ListMcpManagerConnectionAuditDataItem> = api.listMcpManagerConnectionAudit(id, limit = "50").data

    // ---- connectors ----------------------------------------------------------------------

    /**
     * The connector cards: `kind: "connector"` apps whose settings page has a section for the
     * viewer (`/api/app-settings/<app>/sections`, which filters by the viewer), and for an admin
     * the connectors turned Off (read only). Sorted by name.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun connectors(): List<ConnectorCard> = coroutineScope {
        val manifests = api.listAddonManifests().data.filter { it.manifest.kind == "connector" }
        val visible = manifests.map { m ->
            async {
                val sections = runCatching { api.getAppSettingsSections(m.name).sections.size }.getOrDefault(0)
                if (sections > 0) ConnectorCard(m.name, m.manifest.displayName ?: m.name, off = false) else null
            }
        }.awaitAll().filterNotNull()
        val off = runCatching {
            api.listOrgApps().data.filter { it.kind == "connector" && it.status == "disabled" && visible.none { v -> v.app == it.name } }
                .map { ConnectorCard(it.name, it.displayName ?: it.name, off = true) }
        }.getOrDefault(emptyList())
        (visible + off).sortedBy { it.name.lowercase() }
    }

    /** An app's connections (their definitions, never a value). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun connections(app: String): List<ListAppCatalogConnectionsDataValueItem> = api.listAppConnectionViews(app).data

    @Throws(ApiError::class, CancellationException::class)
    suspend fun accounts(app: String, connection: String): List<ListConnectionAccountsDataItem> = api.listConnectionAccounts(app, connection)

    /** Saves a credentials connection. The typed values go in this request only. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun connectWithCredentials(
        form: ConnectForm,
        orgMode: Boolean,
        displayName: String,
        plain: Map<String, String>,
        secrets: Map<String, SecretText>,
    ): ConnectOutcome = refusal {
        api.saveConnectionCredentials(form.app, form.connection.name, form.credentialsBody(orgMode, displayName, plain, secrets))
        ConnectOutcome.Connected
    }

    /**
     * Starts an OAuth connection: sets the OAuth client first when [clientId] and [clientSecret]
     * are given, then answers the provider's page to open and the flow its link completes.
     */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun connectWithOAuth(
        form: ConnectForm,
        orgMode: Boolean,
        vars: Map<String, String>,
        clientId: String = "",
        clientSecret: SecretText = SecretText.EMPTY,
    ): ConnectOutcome = refusal {
        if (clientId.isNotBlank() && !clientSecret.isBlank) {
            api.setConnectionOAuthClient(form.app, form.connection.name, SetConnectionOAuthClientRequest(clientId.trim(), clientSecret.reveal()))
        }
        val flow = handoffs.begin(OAuthTarget.Connection(form.app, form.connection.name))
        val mode = sh.liaison.core.contract.CreateSkillRequestVisibility.entries.firstOrNull { it.wire == (if (orgMode) "org" else "personal") }
        val answer = api.authorizeConnection(
            form.app,
            form.connection.name,
            AuthorizeConnectionRequest(
                client = MOBILE,
                code_challenge = flow.challenge,
                code_challenge_method = S256,
                state = flow.state,
                mode = mode,
                shop = vars["shop"]?.trim(),
            ),
        ).data
        ConnectOutcome.SignIn(answer.redirectUrl, flow)
    }

    /** Whether the app's OAuth client is set (null: not the viewer's to see; connecting still works). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun oauthClientConfigured(app: String, connection: String): Boolean? = try {
        api.getConnectionOAuthClient(app, connection).data.configured
    } catch (e: ApiError.Http) {
        if (e.status == 403) null else throw e
    }

    /** Disconnects one account (404: already gone). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun disconnect(accountId: String): RemoveOutcome = removal { api.disconnectConnectionAccount(accountId) }

    // ---- OAuth handoff -------------------------------------------------------------------

    /**
     * Redeems a `liaison://oauth-complete` link when it completes the flow this session waits
     * for; any other link is [OAuthCompletion.Ignored] (never redeemed, never logged).
     */
    @Throws(CancellationException::class)
    suspend fun completeOAuth(link: String): OAuthCompletion = redeem(link).also { if (it != OAuthCompletion.Ignored) _completed.value = it }

    private suspend fun redeem(link: String): OAuthCompletion {
        val parsed = OAuthLink.parse(link) ?: return OAuthCompletion.Ignored
        val flow = handoffs.take(parsed) ?: return OAuthCompletion.Ignored
        parsed.error?.let { return OAuthCompletion.Refused(flow.target, it) }
        val body = RedeemConnectionHandoffRequest(code = requireNotNull(parsed.code), code_verifier = flow.verifier)
        return try {
            when (flow.target) {
                is OAuthTarget.Connection -> api.redeemConnectionHandoff(body)
                is OAuthTarget.McpServer -> api.redeemMcpManagerOAuthHandoff(body)
            }
            OAuthCompletion.Connected(flow.target)
        } catch (e: ApiError) {
            OAuthCompletion.Failed(flow.target, (e as? ApiError.Http)?.serverMessage ?: e.message.orEmpty())
        }
    }

    // ---- AI models ---------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun aiModels(): GetAiModelsData = api.getAiModels()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun aiKeys(): List<ListAiKeysDataItem> = api.listAiKeys()

    /** Auto runs [key] (null: the cheapest model). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setAuto(key: String?): AiChange = aiChange {
        if (key == null) api.clearAiModelsSetting("autoModelKey") else api.updateAiModels(UpdateAiModelsRequest(autoModelKey = key))
    }

    /** The default reasoning level (null: the built-in default). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setDefaultReasoning(level: CreateRoutineRequestAgentReasoningLevel?): AiChange = aiChange {
        if (level == null) api.clearAiModelsSetting("defaultReasoningLevel") else api.updateAiModels(UpdateAiModelsRequest(defaultReasoningLevel = level))
    }

    /** Switches a model on or off; the server refuses switching off the model Auto runs. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setModel(key: String, on: Boolean): AiChange = aiChange {
        api.updateAiModels(if (on) UpdateAiModelsRequest(enable = listOf(key)) else UpdateAiModelsRequest(disable = listOf(key)))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeModel(key: String): AiChange = aiChange { api.removeAiModel(key) }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setBlockedHosts(hosts: List<String>): AiChange = aiChange { api.updateAiModels(UpdateAiModelsRequest(blockedHosts = hosts)) }

    /** Saves a provider key (write-only: the answer is its masked hint). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun saveKey(provider: String, key: SecretText, idempotencyKey: String): AiChange = aiChange {
        api.saveAiKey(SaveAiKeyRequest(apiKey = key.reveal(), provider = provider), idempotencyKey)
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun recheckKey(provider: String): AiChange = aiChange { api.revalidateAiKey(provider) }

    /** Removes a provider key; the server refuses while Auto runs a model on it. 404: done. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeKey(provider: String): AiChange = aiChange(goneIsDone = true) { api.deleteAiKey(provider) }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun removeServer(id: String): AiChange = aiChange(goneIsDone = true) { api.removeAiServer(id) }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun transcription(): GetTranscriptionSettingsData = api.getTranscriptionSettings()

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setTranscription(key: String): GetTranscriptionSettingsData = api.setTranscriptionModel(SetTranscriptionModelRequest(modelKey = key))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun history(): GetHistorySettingsData = api.getHistorySettings()

    /** The history budget in tokens (null: the default again). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setHistoryBudget(tokens: Long?): GetHistorySettingsData =
        if (tokens == null) api.resetHistoryBudget() else api.setHistorySettings(SetHistorySettingsRequest(budgetTokens = tokens))

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setWarmCompaction(on: Boolean): GetHistorySettingsData = api.setHistorySettings(SetHistorySettingsRequest(warmCompaction = on))

    // ---- agent behavior ------------------------------------------------------------------

    @Throws(ApiError::class, CancellationException::class)
    suspend fun contentProtection(): ContentProtection = ContentProtection.of(api.getOrg())

    @Throws(ApiError::class, CancellationException::class)
    suspend fun setContentProtection(value: String) {
        val wire = UpdateOrgRequestSettingsWebContentProtection.entries.first { it.wire == value }
        api.updateOrg(UpdateOrgRequest(settings = UpdateOrgRequestSettings(webContentProtection = wire)))
    }

    @Throws(ApiError::class, CancellationException::class)
    suspend fun mediaAnalysis(): GetMediaAnalysisSettingsData = api.getMediaAnalysisSettings()

    /** PUT the whole 2x2 (set-style). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun setMediaAnalysis(s: GetMediaAnalysisSettingsData): GetMediaAnalysisSettingsData =
        api.setMediaAnalysisSettings(
            SetMediaAnalysisSettingsRequest(
                mail = SetMediaAnalysisSettingsRequestMail(s.mail.image, s.mail.video),
                tickets = SetMediaAnalysisSettingsRequestMail(s.tickets.image, s.tickets.video),
            ),
        )

    // ---- helpers -------------------------------------------------------------------------

    private suspend fun removal(block: suspend () -> Unit): RemoveOutcome = try {
        block()
        RemoveOutcome.Removed
    } catch (e: ApiError.Http) {
        when {
            e.status == 404 -> RemoveOutcome.Removed
            e.status >= 500 -> throw e
            else -> RemoveOutcome.Refused(e.serverMessage)
        }
    }

    private suspend fun refusal(block: suspend () -> ConnectOutcome): ConnectOutcome = try {
        block()
    } catch (e: ApiError.Http) {
        if (e.status >= 500) throw e
        ConnectOutcome.Refused(e.code, e.serverMessage)
    }

    private suspend fun aiChange(goneIsDone: Boolean = false, block: suspend () -> Unit): AiChange = try {
        block()
        AiChange.Done
    } catch (e: ApiError.Http) {
        when {
            e.code == "auto_model" -> AiChange.AutoConflict
            goneIsDone && e.status == 404 -> AiChange.Done
            e.status >= 500 -> throw e
            else -> AiChange.Failed(e.serverMessage)
        }
    }

    /** Stops waiting for a sign-in (sign-out, server switch). */
    fun clear() = handoffs.cancel()

    fun isFor(api: LiaisonApi): Boolean = this.api === api

    companion object {
        private const val MOBILE = "mobile"
        private const val S256 = "S256"

        /** Pages of sessions read per group at most (100 a page): a bound, never a silent cut below it. */
        private const val MAX_PAGES = 50

        private var current: ConnectionsClient? = null

        /** The session's one client, so a sign-in started on a screen survives leaving it. */
        fun forSession(api: LiaisonApi): ConnectionsClient =
            current?.takeIf { it.isFor(api) } ?: ConnectionsClient(api).also {
                current?.clear()
                current = it
            }
    }
}
