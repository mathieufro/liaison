// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavGraphBuilder
import androidx.navigation.NavHostController
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionQueue
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListApprovalsDataItemStatus
import sh.liaison.mobile.R
import sh.liaison.mobile.shell.ApprovalRoute
import sh.liaison.mobile.shell.ApprovalsRoute
import sh.liaison.mobile.shell.EditApprovalRoute
import sh.liaison.mobile.shell.TabPage

/** Approvals, one approval, and the Edit screen, in the shell's nav graph (Home's tab). */
fun NavGraphBuilder.agentGraph(navController: NavHostController, desk: AgentDesk, workspaceName: String, offline: () -> Boolean) {
    composable<ApprovalsRoute> {
        TabPage("", offline(), AgentTags.APPROVALS + ".page", onBack = { navController.popBackStack() }) {
            ApprovalsBody(desk, workspaceName, onEdit = { navController.navigate(EditApprovalRoute(it)) })
        }
    }
    composable<ApprovalRoute> { e ->
        val id = e.toRoute<ApprovalRoute>().approvalId
        TabPage(stringResource(R.string.kernel_approvalsTitle), offline(), AgentTags.approval(id) + ".page", onBack = { navController.popBackStack() }) {
            ApprovalDetail(desk, id, onEdit = { navController.navigate(EditApprovalRoute(id)) }, onDecided = { navController.popBackStack() })
        }
    }
    composable<EditApprovalRoute> { e ->
        val id = e.toRoute<EditApprovalRoute>().approvalId
        var item by remember(id) { mutableStateOf<ListApprovalsDataItem?>(null) }
        LaunchedEffect(id) { item = desk.approvals.load(id) }
        val loaded = item ?: return@composable
        EditPayloadScreen(
            loaded,
            onSave = { fields -> desk.approvals.saveEdit(loaded, fields) },
            onReload = { desk.approvals.reread(id)?.also { item = it } != null },
            onClose = { navController.popBackStack() },
        )
    }
}

/** One approval as a pushed screen; a decision queued here returns to the list. */
@Composable
fun ApprovalDetail(desk: AgentDesk, id: String, onEdit: () -> Unit, onDecided: () -> Unit) {
    var item by remember(id) { mutableStateOf<ListApprovalsDataItem?>(null) }
    var loaded by remember(id) { mutableStateOf(false) }
    val state by desk.approvals.state.collectAsStateWithLifecycle()
    val inFlight by desk.queue.inFlight.collectAsStateWithLifecycle()
    val key = DecisionQueue.keyOf(DecisionKind.APPROVAL, id)
    LaunchedEffect(id) {
        item = desk.approvals.load(id)
        loaded = true
        desk.changes.collect { c -> if (c.entity == "approval_request") item = desk.approvals.load(id) }
    }
    LaunchedEffect(key in inFlight) { if (key in inFlight) onDecided() }
    val listed = state.approvals?.firstOrNull { it.id == id }
    val current = listed ?: item
    var viewerScopes by remember { mutableStateOf(emptyList<String>()) }
    LaunchedEffect(Unit) { viewerScopes = runCatching { desk.api.grantedScopes() }.getOrDefault(emptyList()) }
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp)) {
        when {
            current == null -> if (loaded) Text(stringResource(R.string.kernel_approvalsUi_approvalRequestNoLongerExists), style = MaterialTheme.typography.bodyLarge)
            current.status != ListApprovalsDataItemStatus.PENDING && current.status != ListApprovalsDataItemStatus.APPROVING -> Text(stringResource(R.string.kernel_approvalsUi_err_notPending), style = MaterialTheme.typography.bodyLarge)
            else -> {
                Column {
                    ApprovalDecideCard(desk, state, current, onEdit = onEdit, decidable = listed != null)
                    sh.liaison.mobile.apphost.AddOnSlotCards(
                        "approval:detail:panel", current.id, forTool = current.toolName,
                        panelProps = sh.liaison.core.apphost.ApprovalPanelProps.json(current, canDecide = listed != null, viewerScopes = viewerScopes),
                    )
                }
            }
        }
    }
}
