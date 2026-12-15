// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.connections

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
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import sh.liaison.core.connections.AccountState
import sh.liaison.core.connections.Accounts
import sh.liaison.core.connections.ConnectionsSection
import sh.liaison.core.connections.ConnectorCard
import sh.liaison.core.contract.ListConnectionAccountsDataItem
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.shell.TabPage
import sh.liaison.mobile.designsystem.LiaisonOutlinedCard

object ConnectorTags {
    const val LIST = "conn.connectors"
    fun card(app: String) = "conn.connector.$app"
    const val PAGE = "conn.connectorPage"
    fun connection(name: String) = "conn.connection.$name"
    fun account(id: String) = "conn.account.$id"
    fun disconnect(id: String) = "conn.account.$id.disconnect"
    fun connect(name: String) = "conn.connection.$name.connect"
    const val SETTINGS = "conn.connector.settings"
    const val FORM = "conn.form"
    fun field(name: String) = "conn.form.field.$name"
    const val ORG_MODE = "conn.form.org"
    const val DISPLAY_NAME = "conn.form.displayName"
    const val CLIENT_ID = "conn.form.clientId"
    const val CLIENT_SECRET = "conn.form.clientSecret"
    const val SUBMIT = "conn.form.submit"
}

// ---- the connectors list --------------------------------------------------------------------

@Composable
internal fun ConnectorsHost(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val model = remember(workspace) { ConnectorsModel(ConnectionsDeps.of(workspace, offline, context), scope) }
    LaunchedEffect(model) { model.start() }
    val state by model.state.collectAsStateWithLifecycle()
    ConnectorsScreen(
        state, offline(), { nav.popBackStack() }, model::start,
        onOpen = { nav.navigate(ConnectionsRoute(ConnectionsSection.CONNECTORS.id, it)) },
        onOpenServer = { nav.navigate(ConnectionsRoute(ConnectionsSection.CONNECTORS.id, "mcp:$it")) },
        onAddServer = { nav.navigate(McpAddRoute(org = true)) },
    )
}

@Composable
fun ConnectorsScreen(
    state: ConnectorsState,
    offline: Boolean,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onOpen: (String) -> Unit,
    onOpenServer: (String) -> Unit,
    onAddServer: () -> Unit,
) {
    TabPage(stringResource(R.string.kernel_settingsPage_connectors_title), offline, ConnectorTags.LIST, onBack = onBack) {
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "intro") { Hint(stringResource(R.string.kernel_settingsPage_connectors_intro)) }
            val cards = state.cards
            when {
                cards.value == null -> item(key = "cardsLoad") { Loaded(cards, onRetry) {} }
                cards.value.isNullOrEmpty() -> item(key = "none") { Hint(stringResource(R.string.kernel_settingsPage_connectors_none)) }
                else -> items(cards.value.orEmpty(), key = { "k-${it.app}" }) { c -> CardRow(c, onOpen) }
            }
            if (state.orgAdmin) {
                mcpServerItems(
                    state.servers,
                    R.string.kernel_settingsPage_connectors_mcpTitle,
                    R.string.kernel_settingsPage_connectors_mcpDescription,
                    R.string.kernel_mcpUi_emptyBody,
                    R.string.kernel_settingsPage_connectors_mcpAdd,
                    offline, onRetry, onOpenServer, onAddServer,
                )
            }
        }
    }
}

@Composable
private fun CardRow(c: ConnectorCard, onOpen: (String) -> Unit) {
    ListRow(
        c.name,
        supporting = if (c.off) stringResource(R.string.kernel_appManagement_offBadge) else null,
        onClick = { onOpen(c.app) },
        testTag = ConnectorTags.card(c.app),
    )
    HorizontalDivider()
}

// ---- one connector --------------------------------------------------------------------------

@Composable
internal fun ConnectorHost(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean, app: String, openAppSettings: (String) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val deps = remember(workspace) { ConnectionsDeps.of(workspace, offline, context) }
        val model = remember(workspace, app) { ConnectorModel(deps, app, scope, notify) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        val completed by model.completed.collectAsStateWithLifecycle()
        LaunchedEffect(completed) { completed?.let(model::onCompleted) }
        val cards = remember { mutableStateOf<List<ConnectorCard>?>(null) }
        LaunchedEffect(deps) { cards.value = deps.cached { it.connectors() }?.value }
        val card = cards.value?.firstOrNull { it.app == app }
        ConnectorScreen(
            card?.name ?: sh.liaison.mobile.appsettings.appName(app), card?.off == true, state, offline(),
            ConnectorActions(
                onBack = { nav.popBackStack() },
                onRetry = model::start,
                onConnect = { conn -> nav.navigate(ConnectAccountRoute(app, conn)) },
                onDisconnect = model::disconnect,
                onSettings = { openAppSettings(app) },
            ),
        )
    }
}

class ConnectorActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onConnect: (String) -> Unit,
    val onDisconnect: (ListConnectionAccountsDataItem) -> Unit,
    val onSettings: () -> Unit,
)

/**
 * A connector (settings:kernel:connectors): each connection with its accounts, Connect
 * (credentials or OAuth in the browser) and Disconnect; its settings sections through the
 * app settings renderer (T4.7). A connector turned Off reads only.
 */
@Composable
fun ConnectorScreen(name: String, off: Boolean, state: Load<List<ConnectionAccounts>>, offline: Boolean, actions: ConnectorActions) {
    var disconnecting by remember { mutableStateOf<ListConnectionAccountsDataItem?>(null) }
    TabPage(name, offline, ConnectorTags.PAGE, onBack = actions.onBack) {
        LazyColumn(Modifier.fillMaxSize()) {
            if (off) item(key = "off") { Hint(stringResource(R.string.native_connections_connectorOff)) }
            val list = state.value
            if (list == null) {
                item(key = "load") { Loaded(state, actions.onRetry) {} }
            } else {
                if (list.isEmpty()) item(key = "noConnections") { Hint(stringResource(R.string.native_connections_noConnections)) }
                items(list, key = { "c-${it.connection.name}" }) { c -> ConnectionCard(c, off, offline, actions) { disconnecting = it } }
            }
            if (!off) item(key = "settings") { ListRow(stringResource(R.string.native_connections_connectorSettings), onClick = actions.onSettings, testTag = ConnectorTags.SETTINGS) }
        }
        disconnecting?.let { a ->
            ConfirmDialog(
                stringResource(R.string.native_connections_disconnectTitle, Accounts.name(a)),
                stringResource(R.string.native_connections_disconnectBody),
                stringResource(R.string.kernel_common_disconnect),
                onConfirm = { actions.onDisconnect(a) },
                onDismiss = { disconnecting = null },
            )
        }
    }
}

@Composable
private fun ConnectionCard(c: ConnectionAccounts, off: Boolean, offline: Boolean, actions: ConnectorActions, onDisconnect: (ListConnectionAccountsDataItem) -> Unit) {
    LiaisonOutlinedCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(ConnectorTags.connection(c.connection.name))) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(c.connection.purpose ?: c.connection.description ?: c.connection.name, style = MaterialTheme.typography.titleSmall)
            val accounts = c.accounts.value
            when {
                accounts == null -> Text(problemText(c.accounts.failed), color = MaterialTheme.colorScheme.onSurfaceVariant)
                accounts.isEmpty() -> Text(stringResource(R.string.kernel_settingsPage_notConnected), color = MaterialTheme.colorScheme.onSurfaceVariant)
                else -> accounts.forEach { a ->
                    Row(Modifier.fillMaxWidth().testTag(ConnectorTags.account(a.id)), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(Accounts.name(a))
                            Text(
                                listOfNotNull(
                                    stringResource(if (Accounts.state(a) == AccountState.CONNECTED) R.string.kernel_settingsPage_connected else R.string.kernel_settingsPage_needsReconnect),
                                    a.connectedByName?.let { stringResource(R.string.kernel_settingsPage_connectedBy, it) },
                                ).joinToString(" · "),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        if (!off) TextButton(onClick = { onDisconnect(a) }, enabled = !offline, modifier = Modifier.testTag(ConnectorTags.disconnect(a.id))) { Text(stringResource(R.string.kernel_common_disconnect)) }
                    }
                }
            }
            if (!off && (accounts.isNullOrEmpty() || c.connection.multiInstance == true || accounts.any { Accounts.state(it) != AccountState.CONNECTED })) {
                SecondaryButton(stringResource(R.string.kernel_common_connect), { actions.onConnect(c.connection.name) }, enabled = !offline, testTag = ConnectorTags.connect(c.connection.name))
            }
        }
    }
}

// ---- connecting an account ------------------------------------------------------------------

class ConnectFormActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onEdit: (FormEdit) -> Unit,
    val onSecret: (String, String) -> Unit,
    val onSubmit: () -> Unit,
)

/**
 * Connect an account (web ConnectAppDialog), a pushed screen: the credentials fields (secret ones
 * write-only), or the OAuth sign-in in the system browser with its client fields when none is set.
 */
@Composable
fun ConnectFormScreen(state: ConnectFormState, offline: Boolean, actions: ConnectFormActions) {
    TabPage(stringResource(R.string.kernel_common_connect), offline, ConnectorTags.FORM, onBack = actions.onBack) {
        val form = state.form.value
        if (form == null) {
            Loaded(state.form, actions.onRetry) {}
            return@TabPage
        }
        LazyColumn(Modifier.fillMaxSize()) {
            (form.connection.description ?: form.connection.purpose)?.let { d -> item(key = "desc") { Hint(d) } }
            form.connection.setupGuide?.summary?.let { g -> item(key = "guide") { Hint(g) } }
            if (state.canOrg) {
                item(key = "org") {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.native_connections_modeOrg), Modifier.weight(1f))
                        val orgLabel = stringResource(R.string.native_connections_modeOrg)
                        Switch(checked = state.orgMode, onCheckedChange = { actions.onEdit(FormEdit.OrgMode(it)) }, modifier = Modifier.testTag(ConnectorTags.ORG_MODE).semantics { contentDescription = orgLabel })
                    }
                    Hint(stringResource(if (state.orgMode) R.string.native_connections_modeOrgHint else R.string.native_connections_modePersonalHint))
                }
            }
            if (form.isOAuth) {
                items(form.templateVars, key = { "v-$it" }) { v -> PlainField(v, state.vars[v].orEmpty(), { actions.onEdit(FormEdit.Var(v, it)) }, ConnectorTags.field(v)) }
                if (state.clientConfigured == false) {
                    item(key = "clientHint") { Hint(stringResource(R.string.native_connections_clientRequired)) }
                    item(key = "clientId") { PlainField(stringResource(R.string.kernel_mcpUi_clientId), state.clientId, { actions.onEdit(FormEdit.ClientId(it)) }, ConnectorTags.CLIENT_ID) }
                    item(key = "clientSecret") { SecretField(stringResource(R.string.kernel_mcpUi_clientSecret), { actions.onSecret(ConnectFormModel.CLIENT_SECRET, it) }, ConnectorTags.CLIENT_SECRET) }
                }
                item(key = "browser") { Hint(stringResource(if (state.waiting) R.string.native_connections_waitingBrowser else R.string.native_connections_signInBrowser)) }
            } else {
                items(form.fields, key = { "f-${it.name}" }) { f ->
                    if (f.secret) SecretField(f.label, { actions.onSecret(f.name, it) }, ConnectorTags.field(f.name))
                    else PlainField(f.label, state.plain[f.name].orEmpty(), { actions.onEdit(FormEdit.Plain(f.name, it)) }, ConnectorTags.field(f.name))
                }
                item(key = "displayName") { PlainField(stringResource(R.string.native_connections_displayName), state.displayName, { actions.onEdit(FormEdit.DisplayName(it)) }, ConnectorTags.DISPLAY_NAME) }
            }
            state.error?.let { e -> item(key = "error") { Text(e, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(16.dp)) } }
            item(key = "submit") {
                Box(Modifier.padding(16.dp)) {
                    PrimaryButton(
                        stringResource(if (form.isOAuth) R.string.kernel_settingsUi_connectViaOauth else R.string.kernel_common_connect),
                        actions.onSubmit, enabled = !offline && !state.busy, testTag = ConnectorTags.SUBMIT,
                    )
                }
            }
        }
    }
}
