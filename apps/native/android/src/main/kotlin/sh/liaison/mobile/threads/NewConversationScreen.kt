// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.threads

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import sh.liaison.core.contract.ListThreadsDataItem
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.Avatar
import sh.liaison.mobile.designsystem.AvatarKind
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

/**
 * New message / New channel, as a pushed screen (never a dialog): one "To" field listing
 * existing conversations first, then agents and people as chips (several people make a
 * group DM). Starting a DM with exactly the same people opens the existing one.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
fun NewConversationScreen(
    channel: Boolean,
    threads: List<ListThreadsDataItem>,
    me: String,
    search: suspend (String) -> List<MentionCandidate>,
    onOpenExisting: (String) -> Unit,
    onStart: suspend (List<MentionCandidate>, String?) -> String?,
    onOpened: (String) -> Unit,
    onBack: () -> Unit,
) {
    var query by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf("") }
    val picked = remember { mutableStateListOf<MentionCandidate>() }
    var failed by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val localize = nameLocalizer()
    val results by produceState<List<MentionCandidate>?>(null, query) {
        val q = query.trim()
        if (q.isEmpty()) {
            value = null
            return@produceState
        }
        delay(SEARCH_DEBOUNCE_MS)
        value = runCatching { search(q) }.getOrNull().orEmpty()
    }
    val conversations = remember(query, threads) {
        val q = query.trim().lowercase()
        if (channel || q.isEmpty()) emptyList() else threads.filter { localize(ChatLogic.name(it, me)).lowercase().contains(q) }.take(MAX_CONVERSATIONS)
    }
    val existing = remember(picked.toList(), threads) {
        if (channel || picked.isEmpty() || picked.any { it.kind == "agent" }) null else ChatLogic.findExistingPeopleDm(threads, me, picked.map { it.id })
    }
    val title = stringResource(if (channel) R.string.kernel_newConversation_newChannelTitle else R.string.kernel_newConversation_newMessageTitle)
    Scaffold(
        modifier = Modifier.testTag(ThreadTags.NEW_CONVERSATION),
        topBar = {
            TopAppBar(
                title = { Text(title) },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                        Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                    }
                },
            )
        },
        contentWindowInsets = WindowInsets(0.dp),
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets).imePadding().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (channel) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text(stringResource(R.string.kernel_newConversation_channelName)) },
                    placeholder = { Text(stringResource(R.string.kernel_newConversation_channelNamePlaceholder)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().testTag(ThreadTags.NEW_NAME_FIELD),
                )
            }
            if (picked.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (c in picked.toList()) {
                        val label = if (c.kind == "agent") agentDisplayName(c.label) else c.label
                        InputChip(
                            selected = true,
                            onClick = { picked.remove(c) },
                            label = { Text(label) },
                            trailingIcon = { Icon(LiaisonIcons.Close, contentDescription = stringResource(R.string.kernel_newConversation_removePerson, label)) },
                            modifier = Modifier.testTag(ThreadTags.newChip(c.id)),
                        )
                    }
                }
            }
            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                label = { Text(stringResource(R.string.kernel_to)) },
                placeholder = { Text(stringResource(R.string.kernel_newConversation_toPlaceholder)) },
                supportingText = { Text(stringResource(R.string.kernel_newConversation_toHelp)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag(ThreadTags.NEW_TO_FIELD),
            )
            if (failed) {
                Text(
                    stringResource(if (channel) R.string.kernel_newConversation_createChannelFailed else R.string.kernel_newConversation_startFailed),
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }
            val canSubmit = !busy && (if (channel) name.isNotBlank() else picked.isNotEmpty())
            Button(
                onClick = {
                    if (existing != null) {
                        onOpenExisting(existing.id)
                        return@Button
                    }
                    busy = true
                    failed = false
                    scope.launch {
                        val id = onStart(picked.toList(), if (channel) name else null)
                        busy = false
                        if (id != null) onOpened(id) else failed = true
                    }
                },
                enabled = canSubmit,
                modifier = Modifier.fillMaxWidth().testTag(ThreadTags.NEW_SUBMIT),
            ) {
                Text(
                    stringResource(
                        when {
                            channel -> R.string.kernel_newConversation_createChannel
                            existing != null -> R.string.kernel_newConversation_openConversation
                            else -> R.string.kernel_newConversation_startConversation
                        },
                    ),
                )
            }
            LazyColumn(Modifier.fillMaxWidth().weight(1f)) {
                if (conversations.isNotEmpty()) {
                    item(key = "h:conv") { Header(R.string.kernel_newConversation_conversations) }
                    items(conversations, key = { "c:${it.id}" }) { t ->
                        val n = localize(ChatLogic.name(t, me))
                        ListItem(
                            headlineContent = { Text(n) },
                            leadingContent = { Avatar(n, kind = if (ChatLogic.soleAgent(t, me) != null) AvatarKind.Agent else AvatarKind.Person, size = 36.dp, seed = ChatLogic.avatarSeed(t, me), testTag = "${ThreadTags.newConversation(t.id)}.avatar") },
                            modifier = Modifier.fillMaxWidth().combinedClickable(onClick = { onOpenExisting(t.id) }).testTag(ThreadTags.newConversation(t.id)),
                        )
                    }
                }
                val found = results.orEmpty().filter { r -> picked.none { it.id == r.id } }
                val agents = found.filter { it.kind == "agent" }
                val people = found.filter { it.kind != "agent" }
                if (agents.isNotEmpty() && !channel) {
                    item(key = "h:agents") { Header(R.string.kernel_newConversation_agents) }
                    items(agents, key = { "a:${it.id}" }) { c -> Suggestion(c) { picked.add(c); query = "" } }
                }
                if (people.isNotEmpty()) {
                    item(key = "h:people") { Header(R.string.kernel_newConversation_people) }
                    items(people, key = { "p:${it.id}" }) { c -> Suggestion(c) { picked.add(c); query = "" } }
                }
                if (results != null && found.isEmpty() && conversations.isEmpty()) {
                    item(key = "none") { Text(stringResource(R.string.kernel_newConversation_noMatch), modifier = Modifier.padding(vertical = 12.dp)) }
                }
            }
        }
    }
}

private const val SEARCH_DEBOUNCE_MS = 200L
private const val MAX_CONVERSATIONS = 5

@Composable
private fun Header(text: Int) {
    Text(
        stringResource(text),
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(top = 12.dp, bottom = 4.dp).semantics { heading() },
    )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Suggestion(c: MentionCandidate, onPick: () -> Unit) {
    val label = if (c.kind == "agent") agentDisplayName(c.label) else c.label
    ListItem(
        headlineContent = { Text(label) },
        supportingContent = c.secondary?.let { s -> { Text(s) } },
        leadingContent = { Avatar(label, kind = if (c.kind == "agent") AvatarKind.Agent else AvatarKind.Person, size = 36.dp, seed = c.id, testTag = "${ThreadTags.newSuggestion(c.id)}.avatar") },
        modifier = Modifier.fillMaxWidth().combinedClickable(onClick = onPick).testTag(ThreadTags.newSuggestion(c.id)),
    )
}
