// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.sessions

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.OfflineBanner
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

object NewSessionTags {
    const val SCREEN = "newSession.screen"
    const val LOADING = "newSession.loading"
    const val FAILED = "newSession.failed"
    const val NO_NODE = "newSession.noNode"
    const val PROMPT = "newSession.prompt"
    const val NODE = "newSession.node"
    const val MODEL = "newSession.model"
    const val FOLDER = "newSession.folder"
    const val START = "newSession.start"
    const val REFUSAL = "newSession.refusal"
    const val CHECK = "newSession.check"
    const val CHECK_AGAIN = "newSession.checkAgain"
    const val NO_SCREEN_LOCK = "newSession.noScreenLock"
    fun option(picker: String, i: Int) = "$picker.option.$i"
}

class NewSessionActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onPrompt: (String) -> Unit,
    val onNode: (String) -> Unit,
    val onModel: (String) -> Unit,
    val onFolder: (String?) -> Unit,
    val onStart: () -> Unit,
    /** Reads the sessions again after a lost start whose first check failed (SES-3). */
    val onCheckAgain: () -> Unit = {},
)

/** A refusal in the app's words when it knows the code, else the server's (web refusal strings). */
@Composable
fun refusalText(r: StartRefusal): String =
    when (r.code) {
        "auth_required" -> stringResource(R.string.kernel_nodeSessions_refusal_auth_required)
        "confirmation_required" -> stringResource(R.string.kernel_nodeSessions_refusal_confirmation_required)
        "folder_missing" -> stringResource(R.string.kernel_nodeSessions_refusal_folder_missing)
        "folder_unresolved" -> stringResource(R.string.kernel_nodeSessions_refusal_folder_unresolved)
        "model_unavailable" -> stringResource(R.string.kernel_nodeSessions_refusal_model_unavailable)
        "no_node" -> stringResource(R.string.kernel_nodeSessions_refusal_no_node)
        "node_not_found" -> stringResource(R.string.native_sessions_nodeNotFound)
        "node_outdated" -> stringResource(R.string.kernel_nodeSessions_refusal_node_outdated)
        "server_outdated" -> stringResource(R.string.kernel_nodeSessions_refusal_server_outdated)
        "settings_refused" -> stringResource(R.string.kernel_nodeSessions_refusal_settings_refused)
        "timeout" -> stringResource(R.string.kernel_nodeSessions_refusal_timeout)
        "worktree_failed" -> stringResource(R.string.kernel_nodeSessions_refusal_worktree_failed)
        else -> r.message.ifBlank { stringResource(R.string.kernel_nodeSessions_confirm_unreachable) }
    }

/**
 * New session (D17): what it should do, on which of the user's computers, with which model
 * it offers, in which shared folder. Started, the session opens in its place.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewSessionScreen(state: NewSessionState, offline: Boolean, actions: NewSessionActions) {
    val node = state.node
    Scaffold(
        modifier = Modifier.testTag(NewSessionTags.SCREEN),
        topBar = {
            TopAppBar(
                title = { Text(node?.let { stringResource(R.string.kernel_nodeSessions_newDialog_title, it.name) } ?: stringResource(R.string.kernel_nodeSessions_app_newSession)) },
                navigationIcon = {
                    IconButton(onClick = actions.onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                        Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                    }
                },
            )
        },
        contentWindowInsets = WindowInsets(0.dp),
    ) { insets ->
        Column(
            Modifier.fillMaxSize().padding(insets).windowInsetsPadding(WindowInsets.ime).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (offline) OfflineBanner(Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            when {
                state.loadFailed && state.nodes == null -> ErrorState(stringResource(R.string.kernel_nodeSessions_list_error), onRetry = actions.onRetry, testTag = NewSessionTags.FAILED)
                state.nodes == null -> Text(stringResource(R.string.kernel_nodeSessions_list_loading), modifier = Modifier.padding(16.dp).testTag(NewSessionTags.LOADING))
                state.usable.isEmpty() -> Text(
                    stringResource(R.string.kernel_nodeSessions_newDialog_noNode),
                    modifier = Modifier.padding(16.dp).testTag(NewSessionTags.NO_NODE),
                )
                else -> Form(state, actions)
            }
        }
    }
}

@Composable
private fun Form(state: NewSessionState, actions: NewSessionActions) {
    val node = state.node
    OutlinedTextField(
        value = state.prompt,
        onValueChange = actions.onPrompt,
        label = { Text(stringResource(R.string.kernel_nodeSessions_newDialog_prompt)) },
        minLines = 4,
        maxLines = 12,
        enabled = !state.locked,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag(NewSessionTags.PROMPT),
    )
    val online = stringResource(R.string.kernel_homeSidebar_online)
    val offline = stringResource(R.string.kernel_homeSidebar_offline)
    if (state.usable.size > 1) {
        Picker(
            label = stringResource(R.string.native_sessions_computer),
            value = node?.name.orEmpty(),
            options = state.usable.map { "${it.name} · ${if (it.online) online else offline}" },
            tag = NewSessionTags.NODE,
            enabled = !state.locked,
        ) { i -> actions.onNode(state.usable[i].id) }
    }
    if (node != null) {
        Picker(
            label = stringResource(R.string.kernel_nodeSessions_newDialog_model),
            value = node.models.firstOrNull { it.first == state.model }?.second ?: state.model.orEmpty(),
            options = node.models.map { it.second },
            tag = NewSessionTags.MODEL,
            enabled = !state.locked,
        ) { i -> actions.onModel(node.models[i].first) }
        val noFolder = stringResource(R.string.kernel_nodeSessions_newDialog_noFolder)
        Picker(
            label = stringResource(R.string.kernel_nodeSessions_newDialog_folder),
            value = state.folder ?: noFolder,
            options = listOf(noFolder) + node.folders,
            tag = NewSessionTags.FOLDER,
            enabled = !state.locked,
        ) { i -> actions.onFolder(if (i == 0) null else node.folders[i - 1]) }
    }
    Text(
        stringResource(R.string.kernel_nodeSessions_newDialog_hint),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 16.dp),
    )
    state.check?.let { check ->
        Text(
            stringResource(
                when (check) {
                    StartCheck.CHECKING -> R.string.native_sessions_startCheck_checking
                    StartCheck.FAILED -> R.string.native_sessions_startCheck_failed
                    StartCheck.NOT_STARTED -> R.string.native_sessions_startCheck_notStarted
                },
            ),
            color = if (check == StartCheck.FAILED) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 16.dp).testTag(NewSessionTags.CHECK).semantics { liveRegion = LiveRegionMode.Polite },
        )
        if (check == StartCheck.FAILED) {
            SecondaryButton(
                stringResource(R.string.native_sessions_startCheck_again),
                actions.onCheckAgain,
                modifier = Modifier.padding(horizontal = 16.dp),
                testTag = NewSessionTags.CHECK_AGAIN,
            )
        }
    }
    if (state.noScreenLock) {
        Text(
            stringResource(R.string.native_sessions_auth_noScreenLock),
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(horizontal = 16.dp).testTag(NewSessionTags.NO_SCREEN_LOCK).semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
    state.refusal?.let { r ->
        Text(
            refusalText(r),
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(horizontal = 16.dp).testTag(NewSessionTags.REFUSAL).semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
    PrimaryButton(
        stringResource(R.string.kernel_nodeSessions_newDialog_start),
        actions.onStart,
        enabled = state.canStart,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).fillMaxWidth(),
        testTag = NewSessionTags.START,
    )
}

/** A labelled choice: the row shows the current value, a tap lists the options. */
@Composable
private fun Picker(label: String, value: String, options: List<String>, tag: String, enabled: Boolean = true, onPick: (Int) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        ListRow(title = value, overline = label, onClick = if (enabled) ({ open = true }) else null, testTag = tag)
        LiaisonDropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEachIndexed { i, o ->
                DropdownMenuItem(
                    text = { Text(o) },
                    onClick = {
                        open = false
                        onPick(i)
                    },
                    modifier = Modifier.testTag(NewSessionTags.option(tag, i)),
                )
            }
        }
    }
}
