// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.connections

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.connections.AiChange
import sh.liaison.core.connections.ComputerRow
import sh.liaison.core.connections.ConnectForm
import sh.liaison.core.connections.ConnectOutcome
import sh.liaison.core.connections.ConnectSnippets
import sh.liaison.core.connections.ConnectionsRights
import sh.liaison.core.connections.ConnectorCard
import sh.liaison.core.connections.ContentProtection
import sh.liaison.core.connections.CredentialProblem
import sh.liaison.core.connections.HeaderDraft
import sh.liaison.core.connections.MediaAnalysis
import sh.liaison.core.connections.MediaKind
import sh.liaison.core.connections.MediaSurface
import sh.liaison.core.connections.McpAddDraft
import sh.liaison.core.connections.McpAddOutcome
import sh.liaison.core.connections.McpTestOutcome
import sh.liaison.core.connections.OAuthCompletion
import sh.liaison.core.connections.OAuthTarget
import sh.liaison.core.connections.RemoveOutcome
import sh.liaison.core.connections.SecretText
import sh.liaison.core.contract.CreateRoutineRequestAgentReasoningLevel
import sh.liaison.core.contract.GetAiModelsData
import sh.liaison.core.contract.GetHistorySettingsData
import sh.liaison.core.contract.GetMcpManagerConnectionUsageData
import sh.liaison.core.contract.GetMediaAnalysisSettingsData
import sh.liaison.core.contract.GetTranscriptionSettingsData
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
import sh.liaison.mobile.R

// ---- computers ------------------------------------------------------------------------------

class ComputersModel(private val deps: ConnectionsDeps, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val _rows = MutableStateFlow(Load<List<ComputerRow>>())
    val rows: StateFlow<Load<List<ComputerRow>>> = _rows.asStateFlow()
    private val busy = MutableStateFlow(false)

    fun start() {
        scope.launch { loadInto(deps, _rows, { deps.cached { it.computers() } }, { v -> deps.store { it.putComputers(v) } }) { deps.client.computers() } }
    }

    /** Removes [row] (one confirm before this); 404 is done. */
    fun remove(row: ComputerRow, then: () -> Unit) = scope.write(deps, notify, busy) {
        when (val r = deps.client.removeComputer(row.id)) {
            RemoveOutcome.Removed -> {
                _rows.update { it.copy(value = it.value?.filterNot { c -> c.id == row.id }) }
                deps.store { c -> _rows.value.value?.let(c::putComputers) }
                notify(Notice.Text(R.string.native_connections_computerRemoved, listOf(row.name)))
                then()
            }
            is RemoveOutcome.Refused -> notify(Notice.Server(r.message))
        }
    }
}

// ---- connected tools ------------------------------------------------------------------------

data class ConnectedToolsState(
    val snippets: Load<ConnectSnippets> = Load(),
    val clients: Load<List<ListMcpClientConnectionsDataItem>> = Load(),
    val servers: Load<List<ListMcpManagerConnectionsDataItem>> = Load(),
    val rights: ConnectionsRights = ConnectionsRights(emptyList()),
)

class ConnectedToolsModel(private val deps: ConnectionsDeps, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val snippets = MutableStateFlow(Load<ConnectSnippets>())
    private val clients = MutableStateFlow(Load<List<ListMcpClientConnectionsDataItem>>())
    private val servers = MutableStateFlow(Load<List<ListMcpManagerConnectionsDataItem>>())
    private val _state = MutableStateFlow(ConnectedToolsState())
    val state: StateFlow<ConnectedToolsState> = _state.asStateFlow()
    private val busy = MutableStateFlow(false)

    fun start() {
        scope.launch {
            val rights = ConnectionsRights(runCatching { deps.scopes() }.getOrDefault(emptyList()))
            _state.update { it.copy(rights = rights) }
            launch { loadInto(deps, snippets, null, null) { deps.client.snippets() }; sync() }
            launch { loadInto(deps, clients, { deps.cached { it.clients() } }, { v -> deps.store { it.putClients(v) } }) { deps.client.clients() }; sync() }
            if (rights.personalMcp) {
                launch {
                    loadInto(deps, servers, { deps.cached { it.servers(PERSONAL) } }, { v -> deps.store { it.putServers(PERSONAL, v) } }) {
                        deps.client.servers(ListMcpManagerConnectionsDataItemOwnershipScope.PERSONAL)
                    }
                    sync()
                }
            }
        }
    }

    private fun sync() = _state.update { it.copy(snippets = snippets.value, clients = clients.value, servers = servers.value) }

    fun revoke(row: ListMcpClientConnectionsDataItem) = scope.write(deps, notify, busy) {
        when (val r = deps.client.revokeClient(row.id)) {
            RemoveOutcome.Removed -> {
                clients.update { it.copy(value = it.value?.filterNot { c -> c.id == row.id }) }
                sync()
            }
            is RemoveOutcome.Refused -> notify(Notice.Text(R.string.kernel_settingsUi_revokeFailed, listOf(row.label)))
        }
    }

    companion object {
        const val PERSONAL = "personal"
        const val ORG = "org"
    }
}

// ---- one MCP server -------------------------------------------------------------------------

enum class McpTab { TOOLS, USAGE, ACTIVITY }

data class McpServerState(
    val row: Load<ListMcpManagerConnectionsDataItem?> = Load(),
    val tab: McpTab = McpTab.TOOLS,
    val tools: Load<List<ListMcpManagerConnectionToolsDataItem>> = Load(),
    val usage: Load<GetMcpManagerConnectionUsageData> = Load(),
    val audit: Load<List<ListMcpManagerConnectionAuditDataItem>> = Load(),
    val waitingSignIn: Boolean = false,
    val canManage: Boolean = false,
)

class McpServerModel(private val deps: ConnectionsDeps, private val id: String, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val row = MutableStateFlow(Load<ListMcpManagerConnectionsDataItem?>())
    private val tools = MutableStateFlow(Load<List<ListMcpManagerConnectionToolsDataItem>>())
    private val usage = MutableStateFlow(Load<GetMcpManagerConnectionUsageData>())
    private val audit = MutableStateFlow(Load<List<ListMcpManagerConnectionAuditDataItem>>())
    private val _state = MutableStateFlow(McpServerState())
    val state: StateFlow<McpServerState> = _state.asStateFlow()
    val completed: StateFlow<OAuthCompletion?> = deps.client.completed
    private val busy = MutableStateFlow(false)

    fun start() {
        scope.launch {
            val rights = ConnectionsRights(runCatching { deps.scopes() }.getOrDefault(emptyList()))
            loadInto(deps, row, null, null) { deps.client.server(id) }
            val r = row.value.value
            _state.update {
                it.copy(row = row.value, canManage = r != null && (r.ownershipScope == ListMcpManagerConnectionsDataItemOwnershipScope.PERSONAL || rights.orgAdmin))
            }
            loadTab(_state.value.tab)
        }
    }

    fun setTab(tab: McpTab) {
        _state.update { it.copy(tab = tab) }
        loadTab(tab)
    }

    private fun loadTab(tab: McpTab) {
        scope.launch {
            when (tab) {
                McpTab.TOOLS -> loadInto(deps, tools, null, null) { deps.client.tools(id) }
                McpTab.USAGE -> loadInto(deps, usage, null, null) { deps.client.usage(id) }
                McpTab.ACTIVITY -> loadInto(deps, audit, null, null) { deps.client.audit(id) }
            }
            _state.update { it.copy(tools = tools.value, usage = usage.value, audit = audit.value) }
        }
    }

    fun test(name: String) = scope.write(deps, notify, busy) {
        when (val t = deps.client.test(id)) {
            is McpTestOutcome.Ok -> notify(Notice.Text(R.string.kernel_mcpUi_testOk, listOf(name, t.toolCount)))
            is McpTestOutcome.Failed -> notify(Notice.Text(R.string.kernel_mcpUi_testFailed, listOf(name, t.message)))
        }
        start()
    }

    fun signIn() = scope.write(deps, notify, busy) {
        val (url, _) = deps.client.startServerSignIn(id)
        if (deps.openBrowser(url)) _state.update { it.copy(waitingSignIn = true) } else notify(Notice.Text(R.string.native_connections_noBrowser))
    }

    fun onCompleted(c: OAuthCompletion) {
        val target = when (c) {
            is OAuthCompletion.Connected -> c.target
            is OAuthCompletion.Refused -> c.target
            is OAuthCompletion.Failed -> c.target
            OAuthCompletion.Ignored -> null
        }
        if (target != OAuthTarget.McpServer(id)) return
        deps.client.consumed(c)
        _state.update { it.copy(waitingSignIn = false) }
        when (c) {
            is OAuthCompletion.Refused -> notify(Notice.Text(R.string.kernel_mcpUi_callbackReason, listOf(c.error)))
            is OAuthCompletion.Failed -> notify(Notice.Server(c.message))
            else -> Unit
        }
        start()
    }

    fun setEnabled(on: Boolean) = scope.write(deps, notify, busy) {
        deps.client.setEnabled(id, on)
        start()
    }

    fun setDecision(tool: String, decision: ListMcpManagerToolPoliciesDataItemOverrideDecision?) = scope.write(deps, notify, busy) {
        deps.client.setToolDecision(id, tool, decision)
        loadTab(McpTab.TOOLS)
    }

    fun delete(then: () -> Unit) = scope.write(deps, notify, busy) {
        when (val r = deps.client.deleteServer(id)) {
            RemoveOutcome.Removed -> then()
            is RemoveOutcome.Refused -> notify(Notice.Server(r.message))
        }
    }
}

// ---- adding an MCP server -------------------------------------------------------------------

enum class AddStep { ADDRESS, SIGN_IN, TOOLS }

data class McpAddState(
    val step: AddStep = AddStep.ADDRESS,
    val url: String = "",
    val probe: ProbeMcpServerData? = null,
    val name: String = "",
    val clientId: String = "",
    val headerNames: List<String> = emptyList(),
    /** Whether a secret field holds something (the value itself is never in the state). */
    val tokenTyped: Boolean = false,
    val busy: Boolean = false,
    val waiting: Boolean = false,
    val stillWaiting: Boolean = false,
    val error: String? = null,
    val createdId: String? = null,
    val toolCount: Int = 0,
    val policy: ListMcpManagerConnectionsDataItemConnectionDefaultPolicy = ListMcpManagerConnectionsDataItemConnectionDefaultPolicy.GATE_WRITES,
)

/** The add flow's edits: text fields by name; secret fields go through [McpAddModel.secret]. */
sealed interface AddEdit {
    data class Url(val v: String) : AddEdit
    data class Name(val v: String) : AddEdit
    data class ClientId(val v: String) : AddEdit
    data class HeaderName(val index: Int, val v: String) : AddEdit
    data object AddHeader : AddEdit
    data class RemoveHeader(val index: Int) : AddEdit
}

/**
 * The MCP add flow (web McpAddFlow): address, sign-in, tools. Secrets (token, client secret,
 * header values) live only in this model's memory as [SecretText] and leave in the create
 * request; the screen state says only whether one was typed.
 */
class McpAddModel(private val deps: ConnectionsDeps, org: Boolean, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val ownership = if (org) ListMcpManagerConnectionsDataItemOwnershipScope.ORG else ListMcpManagerConnectionsDataItemOwnershipScope.PERSONAL
    private val _state = MutableStateFlow(McpAddState())
    val state: StateFlow<McpAddState> = _state.asStateFlow()
    val completed: StateFlow<OAuthCompletion?> = deps.client.completed
    private val keys = RequestKeys()
    private var token = SecretText.EMPTY
    private var clientSecret = SecretText.EMPTY
    private val headerValues = mutableListOf<SecretText>()
    private var lastUrl: String? = null
    private var signedIn = false

    fun edit(e: AddEdit) = _state.update { s ->
        when (e) {
            is AddEdit.Url -> s.copy(url = e.v, error = null)
            is AddEdit.Name -> s.copy(name = e.v)
            is AddEdit.ClientId -> s.copy(clientId = e.v)
            is AddEdit.HeaderName -> s.copy(headerNames = s.headerNames.mapIndexed { i, n -> if (i == e.index) e.v else n })
            AddEdit.AddHeader -> s.copy(headerNames = s.headerNames + "").also { headerValues += SecretText.EMPTY }
            is AddEdit.RemoveHeader -> s.copy(headerNames = s.headerNames.filterIndexed { i, _ -> i != e.index }).also { headerValues.removeAt(e.index) }
        }
    }

    /** A secret field changed: `token`, `clientSecret`, or `header:<index>`. */
    fun secret(field: String, value: String) {
        val v = SecretText(value)
        when {
            field == "token" -> token = v.also { _state.update { s -> s.copy(tokenTyped = !v.isBlank) } }
            field == "clientSecret" -> clientSecret = v
            field.startsWith("header:") -> field.removePrefix("header:").toIntOrNull()?.let { if (it in headerValues.indices) headerValues[it] = v }
        }
    }

    private fun draft(): McpAddDraft? {
        val s = _state.value
        val probe = s.probe ?: return null
        return McpAddDraft(s.url.trim(), probe, s.name, token, s.clientId, clientSecret, s.headerNames.zip(headerValues) { n, v -> HeaderDraft(n, v) })
    }

    fun check() {
        val url = _state.value.url.trim()
        if (!sh.liaison.core.connections.McpNames.isUrl(url)) {
            _state.update { it.copy(error = null) }
            notify(Notice.Text(R.string.native_connections_badUrl))
            return
        }
        scope.write(deps, notify) {
            _state.update { it.copy(busy = true, error = null) }
            deps.client.probe(url).fold(
                onSuccess = { p ->
                    _state.update { it.copy(step = AddStep.SIGN_IN, probe = p, name = it.name.ifBlank { sh.liaison.core.connections.McpNames.suggested(url) }, busy = false) }
                },
                onFailure = { e -> _state.update { it.copy(busy = false, error = (e as? sh.liaison.core.api.ApiError.Http)?.serverMessage) } },
            )
        }
    }

    fun connect() {
        val d = draft() ?: return
        d.problem()?.let {
            notify(Notice.Text(R.string.native_connections_fillRequired))
            return
        }
        scope.write(deps, notify) {
            _state.update { it.copy(busy = true, error = null) }
            when (val r = deps.client.add(d, ownership, keys.key("mcp-add", d.url + d.name))) {
                is McpAddOutcome.Ready -> {
                    keys.answered("mcp-add")
                    _state.update { it.copy(busy = false, step = AddStep.TOOLS, createdId = r.id, toolCount = r.toolCount) }
                }
                is McpAddOutcome.SignIn -> {
                    keys.answered("mcp-add")
                    lastUrl = r.authorizationUrl
                    _state.update { it.copy(busy = false, waiting = true, createdId = r.id) }
                    if (!deps.openBrowser(r.authorizationUrl)) notify(Notice.Text(R.string.native_connections_noBrowser))
                }
                is McpAddOutcome.Failed -> _state.update { it.copy(busy = false, error = r.message) }
            }
        }
    }

    fun reopen() {
        val id = _state.value.createdId ?: return
        scope.write(deps, notify) {
            val (url, _) = deps.client.startServerSignIn(id)
            lastUrl = url
            deps.openBrowser(url)
        }
    }

    /** The handoff link came back: on to the first test, then the tools. */
    fun onCompleted(c: OAuthCompletion) {
        val id = _state.value.createdId ?: return
        val target = (c as? OAuthCompletion.Connected)?.target ?: (c as? OAuthCompletion.Refused)?.target ?: (c as? OAuthCompletion.Failed)?.target
        if (target != OAuthTarget.McpServer(id)) return
        deps.client.consumed(c)
        when (c) {
            is OAuthCompletion.Connected -> afterSignIn(id)
            is OAuthCompletion.Refused -> _state.update { it.copy(error = null) }.also { notify(Notice.Text(R.string.kernel_mcpUi_callbackReason, listOf(c.error))) }
            is OAuthCompletion.Failed -> _state.update { it.copy(error = c.message) }
            OAuthCompletion.Ignored -> Unit
        }
    }

    /** "I've signed in": reads the list; still pending says so. */
    fun checkSignedIn() {
        val id = _state.value.createdId ?: return
        scope.write(deps, notify) {
            val row = deps.client.server(id)
            if (row != null && row.status != "oauth_pending") afterSignIn(id) else _state.update { it.copy(stillWaiting = true) }
        }
    }

    private fun afterSignIn(id: String) {
        signedIn = true
        scope.launch {
            _state.update { it.copy(busy = true, stillWaiting = false) }
            when (val t = deps.client.test(id)) {
                is McpTestOutcome.Ok -> _state.update { it.copy(busy = false, waiting = false, step = AddStep.TOOLS, toolCount = t.toolCount) }
                // Signed in, so kept: the list shows why it is not working.
                is McpTestOutcome.Failed -> _state.update { it.copy(busy = false, error = t.message) }
            }
        }
    }

    fun setPolicy(p: ListMcpManagerConnectionsDataItemConnectionDefaultPolicy) = _state.update { it.copy(policy = p) }

    fun finish(then: (String) -> Unit) {
        val id = _state.value.createdId ?: return
        scope.write(deps, notify) {
            deps.client.setDefaultPolicy(id, _state.value.policy, reviewed = true)
            then(id)
        }
    }

    /** Leaving mid sign-in: a server never signed in into is removed (a failed add leaves nothing). */
    fun abandon() {
        val s = _state.value
        val id = s.createdId ?: return
        if (s.step == AddStep.SIGN_IN && !signedIn) {
            deps.client.handoffs.cancel()
            scope.launch { deps.client.discard(id) }
        }
    }
}

// ---- connectors -----------------------------------------------------------------------------

data class ConnectorsState(
    val cards: Load<List<ConnectorCard>> = Load(),
    val servers: Load<List<ListMcpManagerConnectionsDataItem>> = Load(),
    val orgAdmin: Boolean = false,
)

class ConnectorsModel(private val deps: ConnectionsDeps, private val scope: CoroutineScope) {
    private val cards = MutableStateFlow(Load<List<ConnectorCard>>())
    private val servers = MutableStateFlow(Load<List<ListMcpManagerConnectionsDataItem>>())
    private val _state = MutableStateFlow(ConnectorsState())
    val state: StateFlow<ConnectorsState> = _state.asStateFlow()

    fun start() {
        scope.launch {
            val admin = ConnectionsRights(runCatching { deps.scopes() }.getOrDefault(emptyList())).orgAdmin
            _state.update { it.copy(orgAdmin = admin) }
            launch {
                loadInto(deps, cards, { deps.cached { it.connectors() } }, { v -> deps.store { it.putConnectors(v) } }) { deps.client.connectors() }
                _state.update { it.copy(cards = cards.value) }
            }
            if (admin) {
                launch {
                    loadInto(deps, servers, { deps.cached { it.servers(ConnectedToolsModel.ORG) } }, { v -> deps.store { it.putServers(ConnectedToolsModel.ORG, v) } }) {
                        deps.client.servers(ListMcpManagerConnectionsDataItemOwnershipScope.ORG)
                    }
                    _state.update { it.copy(servers = servers.value) }
                }
            }
        }
    }
}

/** One connection of a connector and its accounts. */
data class ConnectionAccounts(val connection: ListAppCatalogConnectionsDataValueItem, val accounts: Load<List<ListConnectionAccountsDataItem>>)

class ConnectorModel(private val deps: ConnectionsDeps, private val app: String, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val connections = MutableStateFlow(Load<List<ConnectionAccounts>>())
    val state: StateFlow<Load<List<ConnectionAccounts>>> = connections.asStateFlow()
    val completed: StateFlow<OAuthCompletion?> = deps.client.completed
    private val busy = MutableStateFlow(false)

    fun start() {
        scope.launch {
            loadInto(deps, connections, null, null) {
                deps.client.connections(app).map { c ->
                    ConnectionAccounts(c, accountsOf(c.name))
                }
            }
        }
    }

    private suspend fun accountsOf(connection: String): Load<List<ListConnectionAccountsDataItem>> =
        try {
            Load(deps.client.accounts(app, connection), loading = false)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Throwable) {
            Load(null, loading = false, failed = problemOf(e))
        }

    fun onCompleted(c: OAuthCompletion) {
        if ((c as? OAuthCompletion.Connected)?.target.let { it is OAuthTarget.Connection && it.app == app }) {
            deps.client.consumed(c)
            start()
        }
    }

    fun disconnect(account: ListConnectionAccountsDataItem) = scope.write(deps, notify, busy) {
        when (val r = deps.client.disconnect(account.id)) {
            RemoveOutcome.Removed -> start()
            is RemoveOutcome.Refused -> notify(Notice.Server(r.message))
        }
    }
}

data class ConnectFormState(
    val form: Load<ConnectForm> = Load(),
    val plain: Map<String, String> = emptyMap(),
    val vars: Map<String, String> = emptyMap(),
    val displayName: String = "",
    val clientId: String = "",
    /** The OAuth client is set (null: not the viewer's to see). */
    val clientConfigured: Boolean? = true,
    val orgMode: Boolean = false,
    val canOrg: Boolean = false,
    val busy: Boolean = false,
    val waiting: Boolean = false,
    val error: String? = null,
)

sealed interface FormEdit {
    data class Plain(val name: String, val v: String) : FormEdit
    data class Var(val name: String, val v: String) : FormEdit
    data class DisplayName(val v: String) : FormEdit
    data class ClientId(val v: String) : FormEdit
    data class OrgMode(val on: Boolean) : FormEdit
}

/** One connection's connect form (web ConnectAppDialog). Secret fields stay in memory as [SecretText]. */
class ConnectFormModel(
    private val deps: ConnectionsDeps,
    private val app: String,
    private val connection: String,
    private val scope: CoroutineScope,
    private val notify: (Notice) -> Unit,
    /** The ownership the opening page chose (Connect Gmail vs Connect shared Gmail); null: org when allowed. */
    private val orgPreset: Boolean? = null,
    /** The stored non-secret settings to start from (Edit credentials); a field the form has no plain input for is ignored. */
    private val prefill: (suspend () -> Map<String, String>)? = null,
) {
    private val _state = MutableStateFlow(ConnectFormState())
    val state: StateFlow<ConnectFormState> = _state.asStateFlow()
    val completed: StateFlow<OAuthCompletion?> = deps.client.completed
    private val secrets = mutableMapOf<String, SecretText>()
    private var clientSecret = SecretText.EMPTY

    fun start() {
        scope.launch {
            val canOrg = ConnectionsRights(runCatching { deps.scopes() }.getOrDefault(emptyList())).orgAccounts(app)
            _state.update { it.copy(canOrg = canOrg, orgMode = canOrg && (orgPreset ?: true)) }
            val into = MutableStateFlow(Load<ConnectForm>())
            loadInto(deps, into, null, null) {
                val c = deps.client.connections(app).firstOrNull { it.name == connection } ?: throw sh.liaison.core.api.ApiError.Http(404, null, "", null)
                ConnectForm(app, c)
            }
            val form = into.value.value
            val configured = if (form?.isOAuth == true) runCatching { deps.client.oauthClientConfigured(app, connection) }.getOrDefault(true) else true
            _state.update { it.copy(form = into.value, clientConfigured = configured) }
            prefill?.let { read ->
                val stored = runCatching { read() }.getOrDefault(emptyMap())
                if (stored.isNotEmpty()) _state.update { s -> s.copy(plain = stored + s.plain) }
            }
        }
    }

    fun edit(e: FormEdit) = _state.update { s ->
        when (e) {
            is FormEdit.Plain -> s.copy(plain = s.plain + (e.name to e.v), error = null)
            is FormEdit.Var -> s.copy(vars = s.vars + (e.name to e.v), error = null)
            is FormEdit.DisplayName -> s.copy(displayName = e.v)
            is FormEdit.ClientId -> s.copy(clientId = e.v)
            is FormEdit.OrgMode -> s.copy(orgMode = e.on && s.canOrg)
        }
    }

    /** A secret field changed (`clientSecret` or a credential field name). */
    fun secret(field: String, value: String) {
        if (field == CLIENT_SECRET) clientSecret = SecretText(value) else secrets[field] = SecretText(value)
    }

    fun submit(then: () -> Unit) {
        val s = _state.value
        val form = s.form.value ?: return
        if (!form.isOAuth) {
            when (val p = form.problem(s.plain, secrets)) {
                is CredentialProblem.Missing -> return _state.update { it.copy(error = null) }.also { notify(Notice.Text(R.string.native_connections_fieldRequired, listOf(p.label))) }
                is CredentialProblem.Refused -> return notify(Notice.Server(p.message ?: p.label))
                null -> Unit
            }
        } else {
            form.missingVar(s.vars)?.let { return notify(Notice.Text(R.string.native_connections_fieldRequired, listOf(it))) }
            if (s.clientConfigured == false && (s.clientId.isBlank() || clientSecret.isBlank)) return notify(Notice.Text(R.string.native_connections_clientRequired))
        }
        scope.write(deps, notify) {
            _state.update { it.copy(busy = true, error = null) }
            val r = if (form.isOAuth) deps.client.connectWithOAuth(form, s.orgMode, s.vars, s.clientId, clientSecret)
            else deps.client.connectWithCredentials(form, s.orgMode, s.displayName, s.plain, secrets.toMap())
            when (r) {
                ConnectOutcome.Connected -> {
                    _state.update { it.copy(busy = false) }
                    then()
                }
                is ConnectOutcome.SignIn -> {
                    _state.update { it.copy(busy = false, waiting = true) }
                    if (!deps.openBrowser(r.url)) notify(Notice.Text(R.string.native_connections_noBrowser))
                }
                is ConnectOutcome.Refused -> _state.update { it.copy(busy = false, error = r.message) }
            }
        }
    }

    fun onCompleted(c: OAuthCompletion, then: () -> Unit) {
        val t = (c as? OAuthCompletion.Connected)?.target ?: (c as? OAuthCompletion.Refused)?.target ?: (c as? OAuthCompletion.Failed)?.target
        if (t != OAuthTarget.Connection(app, connection)) return
        deps.client.consumed(c)
        _state.update { it.copy(waiting = false) }
        when (c) {
            is OAuthCompletion.Connected -> then()
            is OAuthCompletion.Refused -> notify(Notice.Text(R.string.kernel_mcpUi_callbackReason, listOf(c.error)))
            is OAuthCompletion.Failed -> _state.update { it.copy(error = c.message) }
            OAuthCompletion.Ignored -> Unit
        }
    }

    companion object {
        const val CLIENT_SECRET = "\u0000clientSecret"
    }
}

// ---- AI models ------------------------------------------------------------------------------

data class AiModelsState(
    val models: Load<GetAiModelsData> = Load(),
    val transcription: Load<GetTranscriptionSettingsData> = Load(),
    val history: Load<GetHistorySettingsData> = Load(),
    /** The provider whose key form is open. */
    val keyFor: String? = null,
    val busy: Boolean = false,
)

class AiModelsModel(private val deps: ConnectionsDeps, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val models = MutableStateFlow(Load<GetAiModelsData>())
    private val transcription = MutableStateFlow(Load<GetTranscriptionSettingsData>())
    private val history = MutableStateFlow(Load<GetHistorySettingsData>())
    private val _state = MutableStateFlow(AiModelsState())
    val state: StateFlow<AiModelsState> = _state.asStateFlow()
    private val busy = MutableStateFlow(false)
    private val keys = RequestKeys()
    private var typedKey = SecretText.EMPTY

    fun start() {
        scope.launch {
            launch { loadInto(deps, models, { deps.cached { it.aiModels() } }, { v -> deps.store { it.putAiModels(v) } }) { deps.client.aiModels() }; sync() }
            launch { loadInto(deps, transcription, { deps.cached { it.transcription() } }, { v -> deps.store { it.putTranscription(v) } }) { deps.client.transcription() }; sync() }
            launch { loadInto(deps, history, { deps.cached { it.history() } }, { v -> deps.store { it.putHistory(v) } }) { deps.client.history() }; sync() }
        }
    }

    private fun sync() = _state.update { it.copy(models = models.value, transcription = transcription.value, history = history.value) }

    private fun refresh() {
        scope.launch {
            loadInto(deps, models, null, { v -> deps.store { it.putAiModels(v) } }) { deps.client.aiModels() }
            sync()
        }
    }

    private suspend fun change(failRes: Int, conflictRes: Int, block: suspend () -> AiChange) {
        when (val r = block()) {
            AiChange.Done -> Unit
            AiChange.AutoConflict -> notify(Notice.Text(conflictRes))
            is AiChange.Failed -> notify(if (r.message.isBlank()) Notice.Text(failRes) else Notice.Server(r.message))
        }
        refresh()
    }

    fun setAuto(key: String?) = scope.write(deps, notify, busy) {
        change(R.string.kernel_aiModels_autoSaveFailed, R.string.kernel_aiModels_autoNothingToRun) { deps.client.setAuto(key) }
    }

    fun setReasoning(level: CreateRoutineRequestAgentReasoningLevel?) = scope.write(deps, notify, busy) {
        change(R.string.kernel_aiModels_reasoningSaveFailed, R.string.kernel_aiModels_reasoningSaveFailed) { deps.client.setDefaultReasoning(level) }
    }

    fun setModel(key: String, on: Boolean) = scope.write(deps, notify, busy) {
        models.update { l -> l.copy(value = l.value?.let { d -> d.copy(models = d.models.map { if (it.key == key) it.copy(enabled = on) else it }) }) }
        sync()
        change(R.string.kernel_aiModels_toggleFailed, R.string.kernel_aiModels_autoLocked) { deps.client.setModel(key, on) }
    }

    fun removeModel(key: String) = scope.write(deps, notify, busy) {
        change(R.string.kernel_aiModels_removeFailed, R.string.kernel_aiModels_autoLocked) { deps.client.removeModel(key) }
    }

    fun removeServer(id: String) = scope.write(deps, notify, busy) {
        change(R.string.kernel_aiModels_removeFailed, R.string.kernel_aiModels_autoLocked) { deps.client.removeServer(id) }
    }

    fun openKey(provider: String?) {
        typedKey = SecretText.EMPTY
        _state.update { it.copy(keyFor = provider) }
    }

    fun typeKey(value: String) {
        typedKey = SecretText(value)
    }

    fun saveKey(provider: String, label: String) {
        if (typedKey.isBlank) return
        scope.write(deps, notify, busy) {
            when (val r = deps.client.saveKey(provider, typedKey, keys.key("ai-key", provider))) {
                AiChange.Done -> {
                    keys.answered("ai-key")
                    typedKey = SecretText.EMPTY
                    _state.update { it.copy(keyFor = null) }
                    notify(Notice.Text(R.string.kernel_usage_keySaved, listOf(label)))
                }
                AiChange.AutoConflict -> notify(Notice.Text(R.string.kernel_usage_failedSaveKey))
                is AiChange.Failed -> notify(if (r.message.isBlank()) Notice.Text(R.string.kernel_usage_failedSaveKey) else Notice.Server(r.message))
            }
            refresh()
        }
    }

    fun recheck(provider: String, label: String) = scope.write(deps, notify, busy) {
        when (val r = deps.client.recheckKey(provider)) {
            AiChange.Done -> notify(Notice.Text(R.string.kernel_usage_keyRevalidated, listOf(label)))
            else -> notify((r as? AiChange.Failed)?.message?.takeIf { it.isNotBlank() }?.let(Notice::Server) ?: Notice.Text(R.string.kernel_aiModels_recheckFailed))
        }
        refresh()
    }

    fun removeKey(provider: String, label: String) = scope.write(deps, notify, busy) {
        when (deps.client.removeKey(provider)) {
            AiChange.Done -> notify(Notice.Text(R.string.kernel_usage_keyRemoved, listOf(label)))
            AiChange.AutoConflict -> notify(Notice.Text(R.string.kernel_aiModels_keyRunsAuto))
            is AiChange.Failed -> notify(Notice.Text(R.string.kernel_usage_failedRemoveKey))
        }
        refresh()
    }

    fun setBlockedHosts(hosts: List<String>) = scope.write(deps, notify, busy) {
        change(R.string.kernel_aiModels_blockedHostsSaveFailed, R.string.kernel_aiModels_blockedHostsSaveFailed) { deps.client.setBlockedHosts(hosts) }
    }

    fun setVoice(key: String) = scope.write(deps, notify, busy) {
        transcription.value = Load(deps.client.setTranscription(key), loading = false)
        sync()
        notify(Notice.Text(R.string.kernel_aiModels_voiceSaved))
    }

    fun setBudget(tokens: Long?) = scope.write(deps, notify, busy) {
        history.value = Load(deps.client.setHistoryBudget(tokens), loading = false)
        sync()
        notify(Notice.Text(R.string.kernel_aiModels_historySaved))
    }

    fun setWarm(on: Boolean) = scope.write(deps, notify, busy) {
        history.value = Load(deps.client.setWarmCompaction(on), loading = false)
        sync()
    }
}

// ---- agent behavior -------------------------------------------------------------------------

data class AgentBehaviorState(
    val protection: Load<String> = Load(),
    val media: Load<GetMediaAnalysisSettingsData> = Load(),
    val saving: Boolean = false,
)

class AgentBehaviorModel(private val deps: ConnectionsDeps, private val scope: CoroutineScope, private val notify: (Notice) -> Unit) {
    private val protection = MutableStateFlow(Load<String>())
    private val media = MutableStateFlow(Load<GetMediaAnalysisSettingsData>())
    private val _state = MutableStateFlow(AgentBehaviorState())
    val state: StateFlow<AgentBehaviorState> = _state.asStateFlow()
    private val busy = MutableStateFlow(false)
    private var lastOn = ContentProtection.STANDARD

    fun start() {
        scope.launch {
            launch {
                loadInto(deps, protection, { deps.cached { it.protection() } }, { v -> deps.store { it.putProtection(v) } }) { deps.client.contentProtection().value }
                protection.value.value?.takeIf { it != ContentProtection.OFF }?.let { lastOn = it }
                sync()
            }
            launch { loadInto(deps, media, { deps.cached { it.media() } }, { v -> deps.store { it.putMedia(v) } }) { deps.client.mediaAnalysis() }; sync() }
        }
    }

    private fun sync() = _state.update { it.copy(protection = protection.value, media = media.value, saving = busy.value) }

    /** A refused save puts the switch back to the saved value (the charter's mustNever). */
    fun setProtection(on: Boolean) {
        val before = protection.value.value ?: return
        val next = ContentProtection(before).next(on, lastOn)
        protection.update { it.copy(value = next) }
        sync()
        scope.write(deps, { protection.update { it.copy(value = before) }; sync(); notify(Notice.Text(R.string.kernel_agentSafety_saveFailed)) }, busy) {
            deps.client.setContentProtection(next)
            deps.store { it.putProtection(next) }
        }
    }

    fun flipMedia(surface: MediaSurface, kind: MediaKind) {
        val before = media.value.value ?: return
        val next = MediaAnalysis.flipped(before, surface, kind)
        media.update { it.copy(value = next) }
        sync()
        scope.write(deps, { media.update { it.copy(value = before) }; sync(); notify(Notice.Text(R.string.kernel_mediaAnalysisSaveFailed)) }, busy) {
            val saved = deps.client.setMediaAnalysis(next)
            media.value = Load(saved, loading = false)
            deps.store { it.putMedia(saved) }
            sync()
        }
    }
}
