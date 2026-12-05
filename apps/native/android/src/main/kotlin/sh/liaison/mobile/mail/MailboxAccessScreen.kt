// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import android.content.Context
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import sh.liaison.core.mail.MailboxAccessClient
import sh.liaison.core.mail.MailboxAccessRow
import sh.liaison.mobile.R
import sh.liaison.mobile.admin.ToggleRow
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.connections.ConnectionsDeps
import sh.liaison.mobile.connections.Load
import sh.liaison.mobile.connections.Loaded
import sh.liaison.mobile.connections.Notice
import sh.liaison.mobile.connections.Noticed
import sh.liaison.mobile.connections.loadInto
import sh.liaison.mobile.connections.write
import sh.liaison.mobile.shell.TabPage

/** "Manage access" of an organization-owned mailbox ([address] titles the page). */
@Serializable data class MailboxAccessRoute(val mailboxId: String, val address: String)

object MailboxAccessTags {
    const val SCREEN = "mailbox-access"
    const val LIST = "mailbox-access.list"
    const val EMPTY = "mailbox-access.empty"

    fun person(userId: String) = "mailbox-access.person.$userId"
}

/** Reads who reads the mailbox and switches one person's direct grant. */
class MailboxAccessModel(
    private val deps: ConnectionsDeps,
    private val client: MailboxAccessClient,
    private val mailboxId: String,
    private val scope: CoroutineScope,
    private val notify: (Notice) -> Unit,
) {
    private val _people = MutableStateFlow(Load<List<MailboxAccessRow>>())
    val people: StateFlow<Load<List<MailboxAccessRow>>> = _people.asStateFlow()
    private val busy = MutableStateFlow(false)

    fun start() {
        scope.launch { loadInto(deps, _people, null, null) { client.people(mailboxId) } }
    }

    fun set(row: MailboxAccessRow, on: Boolean) = scope.write(deps, notify, busy) {
        val next = client.set(row.userId, mailboxId, on)
        _people.update { l -> l.copy(value = l.value?.map { if (it.userId == next.userId) next else it }) }
    }
}

@Composable
fun MailboxAccessHost(workspace: WorkspaceModel, route: MailboxAccessRoute, nav: NavController, offline: () -> Boolean) {
    val context: Context = LocalContext.current
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val model = remember(workspace, route.mailboxId) {
            MailboxAccessModel(
                ConnectionsDeps.of(workspace, offline, context),
                MailboxAccessClient(workspace.connection.api),
                route.mailboxId,
                scope,
                notify,
            )
        }
        LaunchedEffect(model) { model.start() }
        val people by model.people.collectAsStateWithLifecycle()
        MailboxAccessScreen(route.address, people, offline(), onBack = { nav.popBackStack() }, onRetry = model::start, onSet = model::set)
    }
}

/**
 * Who reads an organization mailbox (web: the dimension grant page on `mail:inbox` = the mailbox):
 * one switch per person for the direct grant, the roles that grant it named under the person.
 */
@Composable
fun MailboxAccessScreen(
    address: String,
    people: Load<List<MailboxAccessRow>>,
    offline: Boolean,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onSet: (MailboxAccessRow, Boolean) -> Unit,
) {
    TabPage(stringResource(R.string.mail_manageAccess), offline, MailboxAccessTags.SCREEN, onBack = onBack) {
        Loaded(people, onRetry) { rows ->
            LazyColumn(Modifier.fillMaxSize().testTag(MailboxAccessTags.LIST)) {
                item(key = "address") {
                    Text(address, style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(16.dp))
                }
                if (rows.isEmpty()) {
                    item(key = "empty") {
                        Text(stringResource(R.string.kernel_noTeammatesYet), modifier = Modifier.padding(16.dp).testTag(MailboxAccessTags.EMPTY))
                    }
                }
                items(rows, key = { it.userId }) { r -> PersonRow(r, offline, onSet) }
            }
        }
    }
}

@Composable
private fun PersonRow(r: MailboxAccessRow, offline: Boolean, onSet: (MailboxAccessRow, Boolean) -> Unit) {
    val lines = buildList {
        add(r.email)
        if (r.viaRoles.isNotEmpty()) add(stringResource(R.string.kernel_settingsUi_fromRole) + " " + r.viaRoles.joinToString(", "))
        if (r.inactive) add(stringResource(R.string.kernel_settingsUi_thisTeammateIsDeactivatedExistingGrants))
    }
    ToggleRow(
        title = r.name,
        checked = r.direct,
        testTag = MailboxAccessTags.person(r.userId),
        supporting = lines.joinToString("\n"),
        enabled = !offline,
    ) { on -> onSet(r, on) }
}
