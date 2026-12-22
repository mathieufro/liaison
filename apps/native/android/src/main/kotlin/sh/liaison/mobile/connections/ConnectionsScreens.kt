// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.connections

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import sh.liaison.core.connections.ComputerRow
import sh.liaison.core.connections.ConnectionsSection
import sh.liaison.core.connections.McpSignIn
import sh.liaison.core.connections.McpStatus
import sh.liaison.core.connections.Presence
import sh.liaison.core.contract.ListMcpClientConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionToolsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItem
import sh.liaison.core.contract.ListMcpManagerConnectionsDataItemConnectionDefaultPolicy
import sh.liaison.core.contract.ListMcpManagerToolPoliciesDataItemOverrideDecision
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.shell.TabPage
import sh.liaison.mobile.shell.displayRelativeTime
import sh.liaison.mobile.designsystem.LiaisonOutlinedCard

/** Test tags of the connections and AI screens. */
object ConnectionsTags {
    const val YOU_ROW = "you.connections"
    const val INDEX = "conn.index"
    fun section(id: String) = "conn.section.$id"
    const val COMPUTERS = "conn.computers"
    fun computer(id: String) = "conn.computer.$id"
    const val COMPUTER = "conn.computerPage"
    const val REMOVE = "conn.remove"
    const val CONFIRM = "conn.confirm"
    const val CONFIRM_CANCEL = "conn.confirm.cancel"
    const val TOOLS = "conn.connectedTools"
    fun copy(what: String) = "conn.copy.$what"
    fun client(id: String) = "conn.client.$id"
    fun revoke(id: String) = "conn.client.$id.revoke"
    fun server(id: String) = "conn.server.$id"
    const val ADD_SERVER = "conn.server.add"
    const val SERVER = "conn.serverPage"
    fun tab(t: String) = "conn.server.tab.$t"
    fun tool(name: String) = "conn.tool.$name"
    fun decision(tool: String, d: String) = "conn.tool.$tool.$d"
    const val TEST = "conn.server.test"
    const val SIGN_IN = "conn.server.signIn"
    const val ENABLED = "conn.server.enabled"
    const val DELETE = "conn.server.delete"
    const val ADD = "conn.add"
    const val ADD_URL = "conn.add.url"
    const val ADD_CHECK = "conn.add.check"
    const val ADD_NAME = "conn.add.name"
    const val ADD_TOKEN = "conn.add.token"
    const val ADD_CLIENT_ID = "conn.add.clientId"
    const val ADD_CLIENT_SECRET = "conn.add.clientSecret"
    fun header(i: Int) = "conn.add.header.$i"
    fun headerValue(i: Int) = "conn.add.header.$i.value"
    const val ADD_HEADER = "conn.add.header.add"
    const val ADD_CONNECT = "conn.add.connect"
    const val ADD_SIGNED_IN = "conn.add.signedIn"
    fun policy(p: String) = "conn.add.policy.$p"
    const val ADD_DONE = "conn.add.done"
    const val FAILED = "conn.failed"
    const val LOADING = "conn.loading"
    const val EDIT_ON_WEB = "conn.editOnWeb"
    const val SESSIONS = "conn.sessions"
    fun resetTool(name: String) = "conn.tool.$name.reset"
    fun headerRemove(i: Int) = "conn.add.header.$i.remove"
}

// ---- shared pieces --------------------------------------------------------------------------

/** A load's body: the value, else loading, else its failure (never an empty list), with a retry. */
@Composable
internal fun <T> Loaded(load: Load<T>, onRetry: () -> Unit, content: @Composable (T) -> Unit) {
    val v = load.value
    when {
        v != null -> content(v)
        load.loading -> Box(Modifier.fillMaxWidth().padding(32.dp).testTag(ConnectionsTags.LOADING), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        else -> ErrorState(problemText(load.failed), onRetry = onRetry, testTag = ConnectionsTags.FAILED)
    }
}

@Composable
internal fun problemText(p: Problem?): String = when (p) {
    Problem.OFFLINE -> stringResource(R.string.native_connections_offlineRead)
    Problem.NO_ACCESS -> stringResource(R.string.native_connections_noRight)
    else -> stringResource(R.string.native_connections_loadFailed)
}

@Composable
internal fun Hint(text: String, modifier: Modifier = Modifier) {
    Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = modifier.padding(horizontal = 16.dp, vertical = 6.dp))
}

/**
 * A secret field (checklist 14): masked, a password keyboard, no suggestions or autocorrect. Its
 * text lives in a plain `remember` (never `rememberSaveable`: nothing of it goes into the saved
 * instance state) and goes straight to [onValue], which keeps it as a SecretText.
 */
@Composable
internal fun SecretField(label: String, onValue: (String) -> Unit, testTag: String, modifier: Modifier = Modifier, enabled: Boolean = true) {
    var text by remember { mutableStateOf("") }
    OutlinedTextField(
        value = text,
        onValueChange = {
            text = it
            onValue(it)
        },
        label = { Text(label) },
        singleLine = true,
        enabled = enabled,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
        supportingText = { Text(stringResource(R.string.native_connections_secretHint)) },
        modifier = modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(testTag),
    )
}

@Composable
internal fun PlainField(label: String, value: String, onValue: (String) -> Unit, testTag: String, enabled: Boolean = true, keyboard: KeyboardType = KeyboardType.Text) {
    OutlinedTextField(
        value = value,
        onValueChange = onValue,
        label = { Text(label) },
        singleLine = true,
        enabled = enabled,
        keyboardOptions = KeyboardOptions(keyboardType = keyboard, autoCorrectEnabled = false),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(testTag),
    )
}

/** The one trivial confirm of a destructive action, naming its target (P5 item 15). */
@Composable
internal fun ConfirmDialog(title: String, body: String?, confirm: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    LiaisonAlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = body?.let { { Text(it) } },
        confirmButton = {
            TextButton(onClick = { onDismiss(); onConfirm() }, modifier = Modifier.testTag(ConnectionsTags.CONFIRM)) {
                Text(confirm, color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss, modifier = Modifier.testTag(ConnectionsTags.CONFIRM_CANCEL)) { Text(stringResource(R.string.kernel_common_cancel)) } },
    )
}

@Composable
internal fun EditOnWeb(text: String, onOpen: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = onOpen, modifier = Modifier.testTag(ConnectionsTags.EDIT_ON_WEB)) { Text(stringResource(R.string.native_connections_editOnWeb)) }
    }
}

// ---- index ----------------------------------------------------------------------------------

@Composable
fun ConnectionsIndexScreen(sections: List<ConnectionsSection>, offline: Boolean, onBack: () -> Unit, onOpen: (ConnectionsSection) -> Unit) {
    TabPage(stringResource(R.string.native_connections_title), offline, ConnectionsTags.INDEX, onBack = onBack) {
        LazyColumn(Modifier.fillMaxSize()) {
            items(sections, key = { it.id }) { s ->
                ListRow(sectionTitle(s), onClick = { onOpen(s) }, testTag = ConnectionsTags.section(s.id))
                HorizontalDivider()
            }
        }
    }
}

@Composable
internal fun sectionTitle(s: ConnectionsSection): String = stringResource(
    when (s) {
        ConnectionsSection.COMPUTERS -> R.string.kernel_nav_section_computers
        ConnectionsSection.CONNECTED_TOOLS -> R.string.kernel_nav_section_connectedTools
        ConnectionsSection.CONNECTORS -> R.string.kernel_nav_section_connectors
        ConnectionsSection.AI_MODELS -> R.string.kernel_nav_section_models
        ConnectionsSection.AGENT_BEHAVIOR -> R.string.kernel_nav_section_agentBehavior
    },
)

// ---- computers ------------------------------------------------------------------------------

@Composable
internal fun ComputersHost(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean, itemId: String?, openSessions: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val model = remember(workspace) { ComputersModel(ConnectionsDeps.of(workspace, offline, context), scope, notify) }
        LaunchedEffect(model) { model.start() }
        val rows by model.rows.collectAsStateWithLifecycle()
        if (itemId == null) {
            ComputersScreen(rows, offline(), { nav.popBackStack() }, model::start, { nav.navigate(ConnectionsRoute(ConnectionsSection.COMPUTERS.id, it)) }, openSessions)
        } else {
            ComputerScreen(rows, itemId, offline(), { nav.popBackStack() }, model::start, openSessions) { row -> model.remove(row) { nav.popBackStack() } }
        }
    }
}

@Composable
internal fun presenceText(p: Presence): String = when (p) {
    Presence.Online -> stringResource(R.string.kernel_computers_status_online)
    is Presence.LastSeen -> stringResource(R.string.kernel_computers_status_lastSeen, displayRelativeTime(p.at))
    Presence.Never -> stringResource(R.string.kernel_computers_status_neverSeen)
}

@Composable
internal fun computerLine(c: ComputerRow): String {
    val parts = mutableListOf(presenceText(c.presence))
    parts += if (c.running == 1) stringResource(R.string.kernel_computers_status_runningOne) else stringResource(R.string.kernel_computers_status_running, c.running)
    if (c.waiting > 0) parts += stringResource(R.string.kernel_computers_status_waiting, c.waiting)
    parts += if (c.folders.size == 1) stringResource(R.string.kernel_computers_status_foldersOne) else stringResource(R.string.kernel_computers_status_folders, c.folders.size)
    parts += if (c.agents.size == 1) stringResource(R.string.kernel_computers_status_agentsOne) else stringResource(R.string.kernel_computers_status_agents, c.agents.size)
    return parts.joinToString(" · ")
}

@Composable
fun ComputersScreen(rows: Load<List<ComputerRow>>, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit, onOpen: (String) -> Unit, onSessions: () -> Unit) {
    TabPage(stringResource(R.string.kernel_nav_section_computers), offline, ConnectionsTags.COMPUTERS, onBack = onBack) {
        Loaded(rows, onRetry) { list ->
            LazyColumn(Modifier.fillMaxSize()) {
                item(key = "intro") { Hint(stringResource(R.string.kernel_computers_intro)) }
                if (list.isEmpty()) {
                    item(key = "empty") { EmptyState(stringResource(R.string.native_connections_computersEmpty), body = stringResource(R.string.native_connections_computersEmptyBody)) }
                }
                items(list, key = { it.id }) { c ->
                    ListRow(c.name, supporting = computerLine(c), onClick = { onOpen(c.id) }, testTag = ConnectionsTags.computer(c.id))
                    HorizontalDivider()
                }
                if (list.any { it.waiting > 0 }) item(key = "sessions") { TextButton(onClick = onSessions, Modifier.padding(horizontal = 8.dp).testTag(ConnectionsTags.SESSIONS)) { Text(stringResource(R.string.kernel_nodeSessions_app_title)) } }
            }
        }
    }
}

@Composable
fun ComputerScreen(rows: Load<List<ComputerRow>>, id: String, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit, onSessions: () -> Unit, onRemove: (ComputerRow) -> Unit) {
    val c = rows.value?.firstOrNull { it.id == id }
    var confirming by remember { mutableStateOf(false) }
    TabPage(c?.name ?: stringResource(R.string.kernel_nav_section_computers), offline, ConnectionsTags.COMPUTER, onBack = onBack) {
        if (c == null) {
            if (rows.value != null) EmptyState(stringResource(R.string.kernel_computers_page_gone)) else Loaded(rows, onRetry) {}
            return@TabPage
        }
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "status") { Hint(computerLine(c)) }
            if (c.running > 0 || c.waiting > 0) item(key = "sessions") { TextButton(onClick = onSessions, Modifier.padding(horizontal = 8.dp).testTag(ConnectionsTags.SESSIONS)) { Text(stringResource(R.string.kernel_nodeSessions_app_title)) } }
            item(key = "folders") { SectionHeader(stringResource(R.string.kernel_computers_folders_title)) }
            if (c.folders.isEmpty()) item(key = "noFolders") { Hint(stringResource(R.string.native_connections_noFolders)) }
            items(c.folders, key = { "f-$it" }) { f -> ListRow(f) }
            item(key = "agents") { SectionHeader(stringResource(R.string.kernel_computers_agents_title)) }
            if (c.agents.isEmpty()) item(key = "noAgents") { Hint(stringResource(R.string.kernel_computers_agents_empty)) }
            items(c.agents, key = { "a-${it.agentId}" }) { a -> ListRow(a.name, supporting = levelText(a.level)) }
            item(key = "readOnly") { Hint(stringResource(R.string.native_connections_computerReadOnly)) }
            item(key = "remove") {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.kernel_computers_settings_removeTitle), style = MaterialTheme.typography.titleSmall)
                    Text(stringResource(R.string.kernel_computers_settings_removeBody), style = MaterialTheme.typography.bodyMedium)
                    SecondaryButton(stringResource(R.string.kernel_computers_settings_removeButton, c.name), { confirming = true }, enabled = !offline, testTag = ConnectionsTags.REMOVE)
                }
            }
        }
        if (confirming) {
            ConfirmDialog(
                stringResource(R.string.kernel_computers_settings_removeTitle),
                stringResource(R.string.kernel_computers_settings_removeConfirm, c.name),
                stringResource(R.string.kernel_computers_settings_removeConfirmButton),
                onConfirm = { onRemove(c) },
                onDismiss = { confirming = false },
            )
        }
    }
}

@Composable
private fun levelText(level: String): String = when (level) {
    "strict" -> stringResource(R.string.kernel_computers_agents_short_strict)
    "open" -> stringResource(R.string.kernel_computers_agents_short_open)
    else -> stringResource(R.string.kernel_computers_agents_short_standard)
}

// ---- connected tools ------------------------------------------------------------------------

@Composable
internal fun ConnectedToolsHost(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val model = remember(workspace) { ConnectedToolsModel(ConnectionsDeps.of(workspace, offline, context), scope, notify) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        ConnectedToolsScreen(
            state, offline(),
            ConnectedToolsActions(
                onBack = { nav.popBackStack() },
                onRetry = model::start,
                onCopy = { copyText(context, it); notify(Notice.Text(R.string.kernel_settingsUi_copied)) },
                onRevoke = model::revoke,
                onOpenServer = { nav.navigate(ConnectionsRoute(ConnectionsSection.CONNECTED_TOOLS.id, "mcp:$it")) },
                onAdd = { nav.navigate(McpAddRoute(org = false)) },
            ),
        )
    }
}

class ConnectedToolsActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onCopy: (String) -> Unit,
    val onRevoke: (ListMcpClientConnectionsDataItem) -> Unit,
    val onOpenServer: (String) -> Unit,
    val onAdd: () -> Unit,
)

@Composable
fun ConnectedToolsScreen(state: ConnectedToolsState, offline: Boolean, actions: ConnectedToolsActions) {
    var revoking by remember { mutableStateOf<ListMcpClientConnectionsDataItem?>(null) }
    TabPage(stringResource(R.string.kernel_nav_section_connectedTools), offline, ConnectionsTags.TOOLS, onBack = actions.onBack) {
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "intro") { Hint(stringResource(R.string.kernel_settingsUi_connectionsIntro)) }
            item(key = "clientsTitle") { SectionHeader(stringResource(R.string.kernel_settingsUi_connectionsClients)) }
            item(key = "clientsHint") { Hint(stringResource(R.string.kernel_settingsUi_connectClaudeCodeOrClaudeDesktop)) }
            state.snippets.value?.let { s ->
                item(key = "url") { Snippet(stringResource(R.string.kernel_mcpUi_serverAddress), s.serverUrl, "url", actions.onCopy) }
                item(key = "cli") { Snippet(stringResource(R.string.kernel_settingsUi_claudeCode), s.claudeCode, "cli", actions.onCopy) }
                item(key = "desktop") { Snippet(stringResource(R.string.kernel_settingsUi_claudeDesktopConfig), s.claudeDesktop, "desktop", actions.onCopy) }
            }
            item(key = "connections") { SectionHeader(stringResource(R.string.kernel_connections)) }
            val clients = state.clients
            when {
                clients.value == null && clients.failed != null -> item(key = "clientsFailed") {
                    ErrorState(stringResource(R.string.kernel_settingsUi_couldnTLoadConnectionsTheConnect), onRetry = actions.onRetry, testTag = ConnectionsTags.FAILED)
                }
                clients.value?.isEmpty() == true -> item(key = "clientsEmpty") { Hint(stringResource(R.string.kernel_settingsUi_noConnectionsYet)) }
                else -> items(clients.value.orEmpty(), key = { "c-${it.id}" }) { c ->
                    Row(Modifier.fillMaxWidth().testTag(ConnectionsTags.client(c.id)), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) {
                            ListRow(
                                c.label,
                                supporting = stringResource(
                                    R.string.native_connections_clientMeta,
                                    displayRelativeTime(c.createdAt),
                                    c.lastUsedAt?.let { displayRelativeTime(it) } ?: stringResource(R.string.kernel_common_never),
                                ),
                            )
                        }
                        TextButton(onClick = { revoking = c }, enabled = !offline, modifier = Modifier.testTag(ConnectionsTags.revoke(c.id))) { Text(stringResource(R.string.kernel_common_revoke)) }
                    }
                    HorizontalDivider()
                }
            }
            if (state.rights.personalMcp) mcpServerItems(state.servers, R.string.kernel_mcpUi_myTitle, R.string.kernel_mcpUi_myIntro, R.string.kernel_mcpUi_myEmpty, R.string.kernel_mcpUi_addConnection, offline, actions.onRetry, actions.onOpenServer, actions.onAdd)
        }
        revoking?.let { c ->
            ConfirmDialog(
                stringResource(R.string.kernel_revokeConnection),
                stringResource(R.string.native_connections_revokeBody, c.label),
                stringResource(R.string.kernel_common_revoke),
                onConfirm = { actions.onRevoke(c) },
                onDismiss = { revoking = null },
            )
        }
    }
}

@Composable
private fun Snippet(label: String, value: String, what: String, onCopy: (String) -> Unit) {
    LiaisonOutlinedCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(label, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                TextButton(onClick = { onCopy(value) }, modifier = Modifier.testTag(ConnectionsTags.copy(what))) { Text(stringResource(R.string.kernel_common_copy)) }
            }
            Text(value, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/** The MCP server rows (yours under Connected tools, the organization's under Connectors), with Add. */
internal fun LazyListScope.mcpServerItems(
    servers: Load<List<ListMcpManagerConnectionsDataItem>>,
    title: Int,
    intro: Int,
    empty: Int,
    addLabel: Int,
    offline: Boolean,
    onRetry: () -> Unit,
    onOpen: (String) -> Unit,
    onAdd: () -> Unit,
) {
    item(key = "mcpTitle") { SectionHeader(stringResource(title)) }
    item(key = "mcpIntro") { Hint(stringResource(intro)) }
    val list = servers.value
    when {
        list == null && servers.failed != null -> item(key = "mcpFailed") { ErrorState(stringResource(R.string.kernel_mcpUi_couldNotLoad), onRetry = onRetry, testTag = ConnectionsTags.FAILED) }
        list == null -> item(key = "mcpLoading") { Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() } }
        list.isEmpty() -> item(key = "mcpEmpty") { Hint(stringResource(empty)) }
        else -> items(list, key = { "m-${it.id}" }) { s ->
            ListRow(s.displayName, supporting = "${statusText(McpStatus.of(s), s)} · ${stringResource(R.string.kernel_mcpUi_toolCount, s.toolCount)}", onClick = { onOpen(s.id) }, testTag = ConnectionsTags.server(s.id))
            HorizontalDivider()
        }
    }
    item(key = "mcpAdd") { Box(Modifier.padding(16.dp)) { SecondaryButton(stringResource(addLabel), onAdd, enabled = !offline, testTag = ConnectionsTags.ADD_SERVER) } }
}

@Composable
internal fun statusText(s: McpStatus, row: ListMcpManagerConnectionsDataItem): String = when {
    row.secretsUnreadable -> stringResource(R.string.kernel_mcpUi_chipSecretsUnreadable)
    else -> stringResource(
        when (s) {
            McpStatus.CONNECTED -> R.string.kernel_mcpUi_chipConnected
            McpStatus.CONNECTING -> R.string.kernel_mcpUi_chipConnecting
            McpStatus.OAUTH_PENDING -> R.string.kernel_mcpUi_chipNotSignedIn
            McpStatus.NEEDS_REAUTH -> R.string.kernel_mcpUi_chipSignInAgain
            McpStatus.FAILED -> R.string.kernel_mcpUi_chipFailed
            McpStatus.DISABLED -> R.string.kernel_mcpUi_chipDisabled
            McpStatus.IDLE -> R.string.kernel_mcpUi_chipNotChecked
        },
    )
}

// ---- one MCP server -------------------------------------------------------------------------

@Composable
internal fun McpServerHost(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean, id: String, openUrl: (String) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val model = remember(workspace, id) { McpServerModel(ConnectionsDeps.of(workspace, offline, context), id, scope, notify) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        val completed by model.completed.collectAsStateWithLifecycle()
        LaunchedEffect(completed) { completed?.let(model::onCompleted) }
        McpServerScreen(
            state, offline(),
            McpServerActions(
                onBack = { nav.popBackStack() },
                onRetry = model::start,
                onTab = model::setTab,
                onTest = model::test,
                onSignIn = model::signIn,
                onEnabled = model::setEnabled,
                onDecision = model::setDecision,
                onDelete = { model.delete { nav.popBackStack() } },
                onEditOnWeb = { openUrl("${workspace.server.origin}/settings/connectors/mcp/$id") },
            ),
        )
    }
}

class McpServerActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onTab: (McpTab) -> Unit,
    val onTest: (String) -> Unit,
    val onSignIn: () -> Unit,
    val onEnabled: (Boolean) -> Unit,
    val onDecision: (String, ListMcpManagerToolPoliciesDataItemOverrideDecision?) -> Unit,
    val onDelete: () -> Unit,
    val onEditOnWeb: () -> Unit,
)

@Composable
fun McpServerScreen(state: McpServerState, offline: Boolean, actions: McpServerActions) {
    val row = state.row.value
    var deleting by remember { mutableStateOf(false) }
    TabPage(row?.displayName ?: stringResource(R.string.kernel_settingsUi_mcpServers), offline, ConnectionsTags.SERVER, onBack = actions.onBack) {
        if (row == null) {
            if (!state.row.loading && state.row.failed == null) EmptyState(stringResource(R.string.native_connections_serverGone)) else Loaded(state.row, actions.onRetry) {}
            return@TabPage
        }
        val status = McpStatus.of(row)
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "status") { Hint(listOfNotNull(statusText(status, row), row.httpUrl).joinToString(" · ")) }
            item(key = "detail") {
                val line = when {
                    row.secretsUnreadable -> stringResource(R.string.kernel_mcpUi_detailSecretsUnreadable)
                    status == McpStatus.DISABLED -> stringResource(R.string.kernel_mcpUi_detailDisabled)
                    status == McpStatus.NEEDS_REAUTH -> stringResource(R.string.kernel_mcpUi_detailNeedsReauth, row.toolCount)
                    status == McpStatus.OAUTH_PENDING -> stringResource(R.string.kernel_mcpUi_detailNotSignedIn)
                    row.lastError != null && status == McpStatus.FAILED -> row.lastError
                    else -> null
                }
                line?.let { Hint(it) }
            }
            if (state.waitingSignIn) item(key = "waiting") { Hint(stringResource(R.string.native_connections_waitingSignIn, row.displayName)) }
            if (state.canManage) {
                item(key = "actions") {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SecondaryButton(stringResource(R.string.kernel_mcpUi_test), { actions.onTest(row.displayName) }, enabled = !offline && !row.disabled, testTag = ConnectionsTags.TEST)
                        if (status.signIn || row.authFlavor.startsWith("oauth")) {
                            SecondaryButton(
                                stringResource(if (status == McpStatus.OAUTH_PENDING) R.string.kernel_mcpUi_signIn else R.string.kernel_mcpUi_signInAgain),
                                actions.onSignIn, enabled = !offline, testTag = ConnectionsTags.SIGN_IN,
                            )
                        }
                    }
                }
                item(key = "enabled") {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.kernel_mcpUi_enable), Modifier.weight(1f))
                        val enableLabel = stringResource(R.string.kernel_mcpUi_enable)
                        Switch(checked = !row.disabled, onCheckedChange = actions.onEnabled, enabled = !offline, modifier = Modifier.testTag(ConnectionsTags.ENABLED).semantics { contentDescription = enableLabel })
                    }
                }
            }
            item(key = "tabs") {
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(16.dp)) {
                    McpTab.entries.forEachIndexed { i, t ->
                        SegmentedButton(
                            selected = state.tab == t,
                            onClick = { actions.onTab(t) },
                            shape = SegmentedButtonDefaults.itemShape(i, McpTab.entries.size),
                            modifier = Modifier.testTag(ConnectionsTags.tab(t.name.lowercase())),
                        ) {
                            Text(
                                stringResource(
                                    when (t) {
                                        McpTab.TOOLS -> R.string.kernel_mcpUi_sectionTools
                                        McpTab.USAGE -> R.string.kernel_mcpUi_sectionUsage
                                        McpTab.ACTIVITY -> R.string.kernel_mcpUi_sectionActivity
                                    },
                                ),
                            )
                        }
                    }
                }
            }
            when (state.tab) {
                McpTab.TOOLS -> toolItems(state, offline, actions)
                McpTab.USAGE -> item(key = "usage") {
                    Loaded(state.usage, actions.onRetry) { u ->
                        Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("${stringResource(R.string.kernel_mcpUi_calls24h)}: ${u.calls}")
                            Text("${stringResource(R.string.kernel_mcpUi_errors24h)}: ${u.errors}")
                            Text("${stringResource(R.string.kernel_mcpUi_p95)}: ${stringResource(R.string.kernel_mcpUi_latencyMs, u.p95LatencyMs.toLong())}")
                            if (u.topTools.isNotEmpty()) Text(stringResource(R.string.kernel_mcpUi_topTools), style = MaterialTheme.typography.titleSmall)
                            u.topTools.forEach { Text("${it.toolName} · ${it.calls}") }
                        }
                    }
                }
                McpTab.ACTIVITY -> {
                    val audit = state.audit.value
                    if (audit == null) item(key = "auditLoad") { Loaded(state.audit, actions.onRetry) {} }
                    else if (audit.isEmpty()) item(key = "auditEmpty") { Hint(stringResource(R.string.kernel_mcpUi_noAuditEvents)) }
                    else items(audit, key = { "a-${it.id}" }) { a -> ListRow(a.action, supporting = displayRelativeTime(a.timestamp)) }
                }
            }
            if (state.canManage) {
                item(key = "web") { EditOnWeb(stringResource(R.string.native_connections_serverOnWeb), actions.onEditOnWeb) }
                item(key = "delete") { Box(Modifier.padding(16.dp)) { SecondaryButton(stringResource(R.string.kernel_mcpUi_remove), { deleting = true }, enabled = !offline, testTag = ConnectionsTags.DELETE) } }
            }
        }
        if (deleting) {
            ConfirmDialog(
                stringResource(R.string.native_connections_deleteServerTitle, row.displayName),
                stringResource(R.string.native_connections_deleteServerBody),
                stringResource(R.string.kernel_mcpUi_confirmDelete),
                onConfirm = actions.onDelete,
                onDismiss = { deleting = false },
            )
        }
    }
}

private fun LazyListScope.toolItems(state: McpServerState, offline: Boolean, actions: McpServerActions) {
    val tools = state.tools.value
    if (tools == null) {
        item(key = "toolsLoad") { Loaded(state.tools, actions.onRetry) {} }
        return
    }
    if (tools.isEmpty()) item(key = "toolsEmpty") { Hint(stringResource(R.string.kernel_mcpUi_noToolsYet)) }
    items(tools, key = { "t-${it.name}" }) { t -> ToolRow(t, state.canManage && !offline, actions) }
}

@Composable
private fun ToolRow(t: ListMcpManagerConnectionToolsDataItem, editable: Boolean, actions: McpServerActions) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ConnectionsTags.tool(t.name))) {
        Text(t.name, style = MaterialTheme.typography.titleSmall)
        t.description?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        val reason = t.unavailableReason
        if (reason != null) {
            Text(stringResource(R.string.kernel_mcpUi_toolUnavailableReason, reason), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            return@Column
        }
        val current = t.effectiveDecision
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(top = 6.dp)) {
            val options = listOf(
                ListMcpManagerToolPoliciesDataItemOverrideDecision.AUTO to R.string.kernel_mcpUi_decisionAuto,
                ListMcpManagerToolPoliciesDataItemOverrideDecision.GATE to R.string.kernel_mcpUi_decisionGate,
                ListMcpManagerToolPoliciesDataItemOverrideDecision.DENY to R.string.kernel_mcpUi_decisionDeny,
            )
            options.forEachIndexed { i, (d, label) ->
                SegmentedButton(
                    selected = current == d,
                    onClick = { actions.onDecision(t.name, d) },
                    enabled = editable,
                    shape = SegmentedButtonDefaults.itemShape(i, options.size),
                    modifier = Modifier.testTag(ConnectionsTags.decision(t.name, d.wire)),
                ) { Text(stringResource(label)) }
            }
        }
        if (t.source?.wire == "override" && editable) {
            TextButton(onClick = { actions.onDecision(t.name, null) }, modifier = Modifier.testTag(ConnectionsTags.resetTool(t.name))) { Text(stringResource(R.string.kernel_mcpUi_resetTool)) }
        }
    }
    HorizontalDivider()
}

// ---- adding an MCP server -------------------------------------------------------------------

class McpAddActions(
    val onBack: () -> Unit,
    val onEdit: (AddEdit) -> Unit,
    val onCheck: () -> Unit,
    val onConnect: () -> Unit,
    val onCheckSignedIn: () -> Unit,
    val onReopen: () -> Unit,
    val onCopy: (String) -> Unit,
    val onPolicy: (ListMcpManagerConnectionsDataItemConnectionDefaultPolicy) -> Unit,
    val onDone: () -> Unit,
    /** A secret field changed: `token`, `clientSecret`, `header:<i>` (kept by the model as a SecretText). */
    val onSecret: (String, String) -> Unit = { _, _ -> },
)

@Composable
fun McpAddScreen(state: McpAddState, offline: Boolean, actions: McpAddActions, onSecret: ((String, String) -> Unit)? = null) {
    val secret = onSecret ?: actions.onSecret
    TabPage(stringResource(R.string.kernel_mcpUi_addConnection), offline, ConnectionsTags.ADD, onBack = actions.onBack) {
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "steps") {
                Hint(
                    listOf(R.string.kernel_mcpUi_stepAddress, R.string.kernel_mcpUi_stepSignIn, R.string.kernel_mcpUi_stepTools)
                        .mapIndexed { i, r -> (if (i == state.step.ordinal) "● " else "○ ") + stringResource(r) }.joinToString("   "),
                )
            }
            when (state.step) {
                AddStep.ADDRESS -> {
                    item(key = "url") {
                        PlainField(stringResource(R.string.kernel_mcpUi_serverAddress), state.url, { actions.onEdit(AddEdit.Url(it)) }, ConnectionsTags.ADD_URL, keyboard = KeyboardType.Uri)
                        Hint(stringResource(R.string.kernel_mcpUi_serverAddressHint))
                    }
                    item(key = "check") {
                        Box(Modifier.padding(16.dp)) {
                            PrimaryButton(
                                stringResource(if (state.busy) R.string.kernel_mcpUi_checking else R.string.kernel_mcpUi_continue),
                                actions.onCheck, enabled = !offline && !state.busy && state.url.isNotBlank(), testTag = ConnectionsTags.ADD_CHECK,
                            )
                        }
                    }
                }
                AddStep.SIGN_IN -> signInItems(state, offline, actions, secret)
                AddStep.TOOLS -> toolsReviewItems(state, offline, actions)
            }
            state.error?.let { e -> item(key = "error") { Text(e, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(16.dp)) } }
        }
    }
}

private fun LazyListScope.signInItems(state: McpAddState, offline: Boolean, actions: McpAddActions, secret: (String, String) -> Unit) {
    val probe = state.probe ?: return
    val mode = McpSignIn.of(probe.mode)
    item(key = "discovery") {
        Hint(
            stringResource(
                when (mode) {
                    McpSignIn.AUTOMATIC -> R.string.kernel_mcpUi_discoveryAutomatic
                    McpSignIn.CLIENT -> R.string.kernel_mcpUi_discoveryClient
                    McpSignIn.TOKEN -> R.string.kernel_mcpUi_discoveryToken
                    McpSignIn.OPEN -> R.string.kernel_mcpUi_discoveryOpen
                },
            ),
        )
    }
    item(key = "name") { PlainField(stringResource(R.string.kernel_mcpUi_displayName), state.name, { actions.onEdit(AddEdit.Name(it)) }, ConnectionsTags.ADD_NAME, enabled = !state.waiting) }
    if (mode == McpSignIn.CLIENT) {
        item(key = "redirect") {
            Column(Modifier.padding(horizontal = 16.dp)) {
                Text(stringResource(R.string.kernel_mcpUi_redirectUrlLabel), style = MaterialTheme.typography.titleSmall)
                Text(probe.callbackUrl, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = { actions.onCopy(probe.callbackUrl) }, modifier = Modifier.testTag(ConnectionsTags.copy("redirect"))) { Text(stringResource(R.string.kernel_mcpUi_copy)) }
            }
        }
        item(key = "clientId") { PlainField(stringResource(R.string.kernel_mcpUi_clientId), state.clientId, { actions.onEdit(AddEdit.ClientId(it)) }, ConnectionsTags.ADD_CLIENT_ID) }
        item(key = "clientSecret") {
            SecretField(stringResource(if (probe.requiresClientSecret) R.string.kernel_mcpUi_clientSecret else R.string.kernel_mcpUi_clientSecretOptional), { secret("clientSecret", it) }, ConnectionsTags.ADD_CLIENT_SECRET)
        }
    }
    if (mode == McpSignIn.TOKEN) item(key = "token") { SecretField(stringResource(R.string.kernel_mcpUi_accessToken), { secret("token", it) }, ConnectionsTags.ADD_TOKEN) }
    if (!mode.isOAuth) {
        item(key = "headersTitle") {
            Text(stringResource(R.string.kernel_mcpUi_headersLabel), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
            Hint(stringResource(R.string.kernel_mcpUi_headersHint))
        }
        state.headerNames.forEachIndexed { i, name ->
            item(key = "header-$i") {
                Column {
                    PlainField(stringResource(R.string.kernel_mcpUi_headerName), name, { actions.onEdit(AddEdit.HeaderName(i, it)) }, ConnectionsTags.header(i))
                    SecretField(stringResource(R.string.kernel_mcpUi_headerValue), { secret("header:$i", it) }, ConnectionsTags.headerValue(i))
                    TextButton(onClick = { actions.onEdit(AddEdit.RemoveHeader(i)) }, Modifier.padding(horizontal = 8.dp).testTag(ConnectionsTags.headerRemove(i))) { Text(stringResource(R.string.kernel_mcpUi_headerRemove)) }
                }
            }
        }
        item(key = "headerAdd") { TextButton(onClick = { actions.onEdit(AddEdit.AddHeader) }, Modifier.padding(horizontal = 8.dp).testTag(ConnectionsTags.ADD_HEADER)) { Text(stringResource(R.string.kernel_mcpUi_headerAdd)) } }
    }
    if (state.waiting) {
        item(key = "waiting") {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.native_connections_waitingSignIn, state.name))
                if (state.stillWaiting) Text(stringResource(R.string.native_connections_notSignedInYet), color = MaterialTheme.colorScheme.onSurfaceVariant)
                PrimaryButton(stringResource(R.string.kernel_mcpUi_iSignedIn), actions.onCheckSignedIn, enabled = !offline && !state.busy, testTag = ConnectionsTags.ADD_SIGNED_IN)
                SecondaryButton(stringResource(R.string.kernel_mcpUi_openSignInAgain), actions.onReopen, enabled = !offline)
            }
        }
    } else {
        item(key = "connect") {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (mode.isOAuth) Text(stringResource(R.string.native_connections_signInBrowser), color = MaterialTheme.colorScheme.onSurfaceVariant)
                PrimaryButton(
                    stringResource(if (mode.isOAuth) R.string.kernel_mcpUi_signIn else R.string.kernel_mcpUi_connect),
                    actions.onConnect, enabled = !offline && !state.busy, testTag = ConnectionsTags.ADD_CONNECT,
                )
            }
        }
    }
}

private fun LazyListScope.toolsReviewItems(state: McpAddState, offline: Boolean, actions: McpAddActions) {
    item(key = "found") { Hint(stringResource(R.string.kernel_mcpUi_reviewToolCount, state.toolCount)) }
    item(key = "policyTitle") { SectionHeader(stringResource(R.string.kernel_mcpUi_connectionDefaultPolicy)) }
    val options = listOf(
        Triple(ListMcpManagerConnectionsDataItemConnectionDefaultPolicy.GATE_WRITES, R.string.kernel_mcpUi_reviewPolicyGateWrites, R.string.kernel_mcpUi_reviewPolicyGateWritesHint),
        Triple(ListMcpManagerConnectionsDataItemConnectionDefaultPolicy.GATE_ALL, R.string.kernel_mcpUi_policyGateAll, R.string.kernel_mcpUi_reviewPolicyGateAllHint),
        Triple(ListMcpManagerConnectionsDataItemConnectionDefaultPolicy.AUTO, R.string.kernel_mcpUi_reviewPolicyAuto, R.string.kernel_mcpUi_reviewPolicyAutoWarn),
    )
    items(options, key = { "p-${it.first.wire}" }) { (p, label, hint) ->
        Row(Modifier.fillMaxWidth().clickable { actions.onPolicy(p) }.padding(horizontal = 8.dp).testTag(ConnectionsTags.policy(p.wire)), verticalAlignment = Alignment.Top) {
            RadioButton(selected = state.policy == p, onClick = null)
            Column(Modifier.weight(1f).padding(top = 12.dp)) {
                Text(stringResource(label) + if (p == ListMcpManagerConnectionsDataItemConnectionDefaultPolicy.GATE_WRITES) " · " + stringResource(R.string.kernel_mcpUi_reviewRecommended) else "")
                Text(stringResource(hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    item(key = "done") { Box(Modifier.padding(16.dp)) { PrimaryButton(stringResource(R.string.kernel_mcpUi_done), actions.onDone, enabled = !offline, testTag = ConnectionsTags.ADD_DONE) } }
}
