// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.connections

import androidx.compose.foundation.clickable
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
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
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import sh.liaison.core.connections.AiModelsView
import sh.liaison.core.connections.BlockedHosts
import sh.liaison.core.connections.ContentProtection
import sh.liaison.core.connections.HistoryBudget
import sh.liaison.core.connections.MediaAnalysis
import sh.liaison.core.connections.MediaKind
import sh.liaison.core.connections.MediaSurface
import sh.liaison.core.connections.ModelChip
import sh.liaison.core.connections.ModelRow
import sh.liaison.core.contract.CreateRoutineRequestAgentReasoningLevel
import sh.liaison.core.contract.GetAiModelsData
import sh.liaison.core.contract.GetAiModelsDataProvidersItem
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.SecondaryButton
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.shell.TabPage

object AiTags {
    const val MODELS = "ai.models"
    fun auto(key: String) = "ai.auto.$key"
    const val AUTO_DEFAULT = "ai.auto.default"
    fun reasoning(level: String) = "ai.reasoning.$level"
    fun provider(p: String) = "ai.provider.$p"
    fun addKey(p: String) = "ai.provider.$p.addKey"
    fun keyField(p: String) = "ai.provider.$p.key"
    fun saveKey(p: String) = "ai.provider.$p.save"
    fun recheck(p: String) = "ai.provider.$p.recheck"
    fun removeKey(p: String) = "ai.provider.$p.remove"
    fun model(key: String) = "ai.model.$key"
    fun modelSwitch(key: String) = "ai.model.$key.switch"
    fun modelRemove(key: String) = "ai.model.$key.remove"
    fun server(id: String) = "ai.server.$id"
    fun serverRemove(id: String) = "ai.server.$id.remove"
    fun cancelKey(p: String) = "ai.provider.$p.cancel"
    fun hostRemove(h: String) = "ai.hosts.$h.remove"
    fun voice(key: String) = "ai.voice.$key"
    const val BUDGET = "ai.history.budget"
    const val BUDGET_SAVE = "ai.history.save"
    const val BUDGET_RESET = "ai.history.reset"
    const val WARM = "ai.history.warm"
    const val HOST_INPUT = "ai.hosts.input"
    const val HOST_ADD = "ai.hosts.add"
    fun host(h: String) = "ai.hosts.$h"
    const val HOSTS_RESET = "ai.hosts.reset"
    const val BEHAVIOR = "ai.behavior"
    const val PROTECTION = "ai.behavior.protection"
    fun media(surface: String, kind: String) = "ai.behavior.media.$surface.$kind"
}

// ---- AI models ------------------------------------------------------------------------------

@Composable
internal fun AiModelsHost(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean, openUrl: (String) -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val model = remember(workspace) { AiModelsModel(ConnectionsDeps.of(workspace, offline, context), scope, notify) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        AiModelsScreen(
            state, offline(),
            AiModelsActions(
                onBack = { nav.popBackStack() },
                onRetry = model::start,
                onAuto = model::setAuto,
                onReasoning = model::setReasoning,
                onModel = model::setModel,
                onRemoveModel = model::removeModel,
                onRemoveServer = model::removeServer,
                onOpenKey = model::openKey,
                onTypeKey = model::typeKey,
                onSaveKey = model::saveKey,
                onRecheck = model::recheck,
                onRemoveKey = model::removeKey,
                onVoice = model::setVoice,
                onBudget = model::setBudget,
                onWarm = model::setWarm,
                onHosts = model::setBlockedHosts,
                onEditOnWeb = { openUrl("${workspace.server.origin}/settings/ai-models") },
            ),
        )
    }
}

class AiModelsActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onAuto: (String?) -> Unit,
    val onReasoning: (CreateRoutineRequestAgentReasoningLevel?) -> Unit,
    val onModel: (String, Boolean) -> Unit,
    val onRemoveModel: (String) -> Unit,
    val onRemoveServer: (String) -> Unit,
    val onOpenKey: (String?) -> Unit,
    /** The key typed so far: the model keeps it as a SecretText, never in the screen state. */
    val onTypeKey: (String) -> Unit,
    val onSaveKey: (String, String) -> Unit,
    val onRecheck: (String, String) -> Unit,
    val onRemoveKey: (String, String) -> Unit,
    val onVoice: (String) -> Unit,
    val onBudget: (Long?) -> Unit,
    val onWarm: (Boolean) -> Unit,
    val onHosts: (List<String>) -> Unit,
    val onEditOnWeb: () -> Unit,
)

/** What a destructive AI action confirms (one trivial confirm naming the target). */
private sealed interface AiConfirm {
    data class Key(val provider: GetAiModelsDataProvidersItem) : AiConfirm
    data class Model(val key: String, val name: String) : AiConfirm
    data class Server(val id: String, val name: String) : AiConfirm
}

/**
 * settings:kernel:ai-models, the web's order: Auto, default reasoning level, providers (masked
 * keys, write-only key form), models switched on (rows with chips), your servers, voice
 * dictation, conversation history, blocked hosts. A managed server shows no keys or prices.
 */
@Composable
fun AiModelsScreen(state: AiModelsState, offline: Boolean, actions: AiModelsActions) {
    var confirm by remember { mutableStateOf<AiConfirm?>(null) }
    val ownServer = stringResource(R.string.kernel_aiModels_ownServer)
    TabPage(stringResource(R.string.kernel_aiModels_title), offline, AiTags.MODELS, onBack = actions.onBack) {
        Loaded(state.models, actions.onRetry) { data ->
            val view = remember(data) { AiModelsView(data, ownServer) }
            // A managed server serves each model's cost against Auto instead of prices, and takes no keys.
            val managed = data.models.any { it.multiplier != null }
            val locked = data.demoLocked
            val writable = !offline && !locked && !state.busy
            LazyColumn(Modifier.fillMaxSize()) {
                item(key = "lede") { Hint(stringResource(R.string.kernel_aiModels_lede)) }
                if (locked) {
                    item(key = "demo") {
                        Column(Modifier.padding(16.dp)) {
                            Text(stringResource(R.string.kernel_aiModels_demoLockedTitle), style = MaterialTheme.typography.titleSmall)
                            Text(stringResource(R.string.kernel_aiModels_demoLockedBody), style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
                autoItems(data, view, writable, actions)
                reasoningItems(data, writable, actions)
                if (!managed && !locked) providerItems(state, view, offline, actions) { confirm = it }
                modelItems(view, managed, writable, actions) { confirm = it }
                serverItems(data, writable) { confirm = it }
                item(key = "addMore") { EditOnWeb(stringResource(R.string.native_connections_addModelsOnWeb), actions.onEditOnWeb) }
                voiceItems(state, writable, actions)
                historyItems(state, writable, actions)
                hostItems(data, writable, actions)
            }
        }
        confirm?.let { c ->
            when (c) {
                is AiConfirm.Key -> ConfirmDialog(
                    stringResource(R.string.native_connections_removeKeyTitle, c.provider.label), stringResource(R.string.native_connections_removeKeyBody),
                    stringResource(R.string.kernel_usage_remove), { actions.onRemoveKey(c.provider.provider, c.provider.label) }, { confirm = null },
                )
                is AiConfirm.Model -> ConfirmDialog(
                    stringResource(R.string.native_connections_removeModelTitle, c.name), null,
                    stringResource(R.string.kernel_usage_remove), { actions.onRemoveModel(c.key) }, { confirm = null },
                )
                is AiConfirm.Server -> ConfirmDialog(
                    stringResource(R.string.native_connections_removeServerTitle, c.name), stringResource(R.string.kernel_aiModels_removeServerConfirm),
                    stringResource(R.string.kernel_aiModels_removeServer), { actions.onRemoveServer(c.id) }, { confirm = null },
                )
            }
        }
    }
}

@Composable
private fun Choice(selected: Boolean, label: String, enabled: Boolean, testTag: String, supporting: String? = null, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled, onClick = onClick).padding(horizontal = 8.dp).testTag(testTag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null, enabled = enabled)
        Column(Modifier.weight(1f)) {
            Text(label)
            supporting?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
}

private fun LazyListScope.autoItems(data: GetAiModelsData, view: AiModelsView, writable: Boolean, actions: AiModelsActions) {
    item(key = "autoTitle") { SectionHeader(stringResource(R.string.kernel_aiModels_autoTitle)) }
    item(key = "autoDesc") { Hint(stringResource(R.string.kernel_aiModels_autoDesc)) }
    if (view.autoFellBack) {
        item(key = "autoFell") { Hint(stringResource(R.string.kernel_aiModels_autoFallback, view.resolvedName, view.nameOf(data.auto.modelKey))) }
    }
    item(key = "autoDefault") {
        Choice(data.auto.modelKey == null, stringResource(R.string.kernel_aiModels_autoDefaultOption), writable, AiTags.AUTO_DEFAULT) { actions.onAuto(null) }
    }
    items(view.autoChoices, key = { "auto-${it.key}" }) { m ->
        Choice(data.auto.modelKey == m.key, m.displayName, writable, AiTags.auto(m.key)) { actions.onAuto(m.key) }
    }
}

private fun LazyListScope.reasoningItems(data: GetAiModelsData, writable: Boolean, actions: AiModelsActions) {
    item(key = "reasonTitle") { SectionHeader(stringResource(R.string.kernel_aiModels_reasoningTitle)) }
    item(key = "reasonDesc") { Hint(stringResource(R.string.kernel_aiModels_reasoningDesc)) }
    item(key = "reasonDefault") {
        Choice(data.defaultReasoningLevel == null, stringResource(R.string.kernel_aiModels_reasoningDefaultOption), writable, AiTags.reasoning("default")) { actions.onReasoning(null) }
    }
    val levels = listOf(
        CreateRoutineRequestAgentReasoningLevel.OFF to R.string.kernel_reasoningOff,
        CreateRoutineRequestAgentReasoningLevel.LOW to R.string.kernel_reasoningLow,
        CreateRoutineRequestAgentReasoningLevel.MEDIUM to R.string.kernel_reasoningMedium,
        CreateRoutineRequestAgentReasoningLevel.HIGH to R.string.kernel_reasoningHigh,
    )
    items(levels, key = { "reason-${it.first.wire}" }) { (level, label) ->
        Choice(data.defaultReasoningLevel == level, stringResource(label), writable, AiTags.reasoning(level.wire)) { actions.onReasoning(level) }
    }
}

private fun LazyListScope.providerItems(
    state: AiModelsState,
    view: AiModelsView,
    offline: Boolean,
    actions: AiModelsActions,
    confirm: (AiConfirm) -> Unit,
) {
    item(key = "provTitle") { SectionHeader(stringResource(R.string.kernel_aiModels_providersTitle)) }
    items(view.usableProviders, key = { "p-${it.provider}" }) { p ->
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag(AiTags.provider(p.provider)), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(p.label)
                Text(
                    if (p.keySet) stringResource(R.string.kernel_usage_connectedHint, p.maskedHint.orEmpty()) else stringResource(R.string.kernel_aiModels_deploymentKey),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (p.keySet) {
                TextButton(onClick = { actions.onRecheck(p.provider, p.label) }, enabled = !offline, modifier = Modifier.testTag(AiTags.recheck(p.provider))) { Text(stringResource(R.string.kernel_usage_revalidate)) }
                TextButton(onClick = { confirm(AiConfirm.Key(p)) }, enabled = !offline, modifier = Modifier.testTag(AiTags.removeKey(p.provider))) { Text(stringResource(R.string.kernel_usage_remove)) }
            }
        }
    }
    items(view.lockedProviders(managed = false), key = { "lp-${it.provider.provider}" }) { lp ->
        val p = lp.provider
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag(AiTags.provider(p.provider))) {
            Text(
                when (lp.waiting) {
                    0 -> stringResource(R.string.kernel_aiModels_providerLocked, p.label)
                    1 -> stringResource(R.string.kernel_aiModels_providerLockedOne, p.label)
                    else -> stringResource(R.string.kernel_aiModels_providerLockedMany, p.label, lp.waiting)
                },
            )
            if (state.keyFor == p.provider) {
                SecretField(stringResource(R.string.kernel_usage_apiKeyPlaceholder), actions.onTypeKey, AiTags.keyField(p.provider), Modifier.padding(horizontal = 0.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PrimaryButton(stringResource(R.string.kernel_usage_save), { actions.onSaveKey(p.provider, p.label) }, enabled = !offline, testTag = AiTags.saveKey(p.provider))
                    TextButton(onClick = { actions.onOpenKey(null) }, modifier = Modifier.testTag(AiTags.cancelKey(p.provider))) { Text(stringResource(R.string.kernel_usage_cancel)) }
                }
            } else {
                TextButton(onClick = { actions.onOpenKey(p.provider) }, enabled = !offline, modifier = Modifier.testTag(AiTags.addKey(p.provider))) { Text(stringResource(R.string.native_connections_addKey)) }
            }
        }
    }
    item(key = "orPolicy") { Hint(stringResource(R.string.kernel_aiModels_openRouterPolicy)) }
}

private fun LazyListScope.modelItems(view: AiModelsView, managed: Boolean, writable: Boolean, actions: AiModelsActions, confirm: (AiConfirm) -> Unit) {
    item(key = "modelsTitle") { SectionHeader(stringResource(R.string.kernel_aiModels_modelsTitle)) }
    item(key = "modelsNote") { Hint(stringResource(R.string.kernel_aiModels_switchedOffNote)) }
    items(view.models, key = { "m-${it.model.key}" }) { row -> ModelRowView(row, managed, writable, actions, confirm) }
}

@Composable
private fun ModelRowView(row: ModelRow, managed: Boolean, writable: Boolean, actions: AiModelsActions, confirm: (AiConfirm) -> Unit) {
    val m = row.model
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag(AiTags.model(m.key))) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(m.displayName)
                val price = if (managed) m.multiplier?.let { "≈ ${formatMultiplier(it)}×" }.orEmpty()
                else if (m.inputCostPerM == null || m.outputCostPerM == null) stringResource(R.string.kernel_aiModels_tokensOnly) else "${money(m.inputCostPerM)} / ${money(m.outputCostPerM)}"
                Text(
                    listOf(row.providerLabel, price, AiModelsView.contextLabel(m.contextWindow)).filter { it.isNotEmpty() }.joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            val switchLabel = stringResource(R.string.kernel_aiModels_switchLabel, m.displayName)
            Switch(
                checked = m.enabled,
                onCheckedChange = { actions.onModel(m.key, it) },
                // Auto runs it: locked on ("Auto runs this model…").
                enabled = writable && !row.autoLocked,
                modifier = Modifier.testTag(AiTags.modelSwitch(m.key)).semantics { contentDescription = switchLabel },
            )
        }
        // Capability chips as quiet text (not controls: nothing to press).
        Text(row.chips.map { chipText(it) }.joinToString(" · "), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
        if (row.autoLocked) Text(stringResource(R.string.kernel_aiModels_autoLocked), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (row.removable && !row.autoLocked) {
            TextButton(onClick = { confirm(AiConfirm.Model(m.key, m.displayName)) }, enabled = writable, modifier = Modifier.testTag(AiTags.modelRemove(m.key))) {
                Text(stringResource(R.string.kernel_usage_remove))
            }
        }
    }
    HorizontalDivider()
}

/** A price per million tokens in euros, in the device's locale (web `money`). */
private fun money(value: String?): String {
    val n = value?.toBigDecimalOrNull() ?: return ""
    val f = java.text.NumberFormat.getCurrencyInstance(java.util.Locale.getDefault())
    f.currency = java.util.Currency.getInstance("EUR")
    f.minimumFractionDigits = 2
    f.maximumFractionDigits = 2
    return f.format(n)
}

private fun formatMultiplier(v: Double): String = if (v >= 10 || v == Math.floor(v)) v.toLong().toString() else String.format(java.util.Locale.ROOT, "%.1f", v)

@Composable
private fun chipText(c: ModelChip): String = stringResource(
    when (c) {
        ModelChip.AUTO -> R.string.kernel_aiModels_chipAuto
        ModelChip.TOOLS -> R.string.kernel_aiModels_chipTools
        ModelChip.NO_TOOLS -> R.string.kernel_aiModels_chipNoTools
        ModelChip.REASONING -> R.string.kernel_aiModels_chipReasoning
        ModelChip.GONE -> R.string.kernel_aiModels_chipGone
        ModelChip.KEY_REMOVED -> R.string.kernel_aiModels_keyRemoved
    },
)

private fun LazyListScope.serverItems(data: GetAiModelsData, writable: Boolean, confirm: (AiConfirm) -> Unit) {
    item(key = "serversTitle") { SectionHeader(stringResource(R.string.kernel_aiModels_serversTitle)) }
    if (data.servers.isEmpty()) item(key = "serversNone") { Hint(stringResource(R.string.kernel_aiModels_ownServerNone)) }
    items(data.servers, key = { "s-${it.id}" }) { s ->
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).testTag(AiTags.server(s.id)), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(s.name)
                Text(s.baseURL, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            TextButton(onClick = { confirm(AiConfirm.Server(s.id, s.name)) }, enabled = writable, modifier = Modifier.testTag(AiTags.serverRemove(s.id))) { Text(stringResource(R.string.kernel_aiModels_removeServer)) }
        }
    }
}

private fun LazyListScope.voiceItems(state: AiModelsState, writable: Boolean, actions: AiModelsActions) {
    item(key = "voiceTitle") { SectionHeader(stringResource(R.string.kernel_aiModels_voiceTitle)) }
    item(key = "voiceDesc") { Hint(stringResource(R.string.kernel_aiModels_voiceDescription)) }
    val t = state.transcription.value
    when {
        t == null && state.transcription.failed != null -> item(key = "voiceFailed") { Hint(stringResource(R.string.kernel_aiModels_voiceLoadFailed)) }
        t == null -> Unit
        t.available.isEmpty() -> item(key = "voiceEmpty") { Hint(stringResource(R.string.kernel_aiModels_voiceEmpty)) }
        else -> items(t.available, key = { "v-${it.key}" }) { v ->
            val label = if (v.key == t.default) "${v.label} · ${stringResource(R.string.kernel_aiModels_voiceDefaultBadge)}" else v.label
            Choice((t.current ?: t.default) == v.key, label, writable, AiTags.voice(v.key)) { actions.onVoice(v.key) }
        }
    }
}

private fun LazyListScope.historyItems(state: AiModelsState, writable: Boolean, actions: AiModelsActions) {
    val h = state.history.value ?: return
    item(key = "historyTitle") { SectionHeader(stringResource(R.string.kernel_aiModels_historyTitle)) }
    item(key = "history") { HistoryForm(HistoryBudget(h), writable, actions) }
}

@Composable
private fun HistoryForm(b: HistoryBudget, writable: Boolean, actions: AiModelsActions) {
    var typed by remember(b) { mutableStateOf(b.currentK.toString()) }
    val tokens = b.tokensOf(typed)
    Column {
        PlainField(
            "${stringResource(R.string.kernel_aiModels_historyBudgetLabel)} (${stringResource(R.string.kernel_aiModels_historyBudgetUnit)})",
            typed, { typed = it }, AiTags.BUDGET, enabled = writable, keyboard = KeyboardType.Number,
        )
        if (tokens == null) Hint(stringResource(R.string.kernel_aiModels_historyBudgetRange, b.minK, b.maxK))
        Hint(stringResource(R.string.kernel_aiModels_historyBudgetHelp))
        Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PrimaryButton(stringResource(R.string.kernel_aiModels_historySave), { actions.onBudget(tokens) }, enabled = writable && tokens != null, testTag = AiTags.BUDGET_SAVE)
            if (b.settings.budgetTokens != null) {
                TextButton(onClick = { actions.onBudget(null) }, enabled = writable, modifier = Modifier.testTag(AiTags.BUDGET_RESET)) {
                    Text(stringResource(R.string.kernel_aiModels_historyReset, b.defaultK))
                }
            }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.kernel_aiModels_historyWarmLabel))
                Text(stringResource(R.string.kernel_aiModels_historyWarmHelp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            val warmLabel = stringResource(R.string.kernel_aiModels_historyWarmLabel)
            Switch(checked = b.settings.warmCompaction, onCheckedChange = actions.onWarm, enabled = writable, modifier = Modifier.testTag(AiTags.WARM).semantics { contentDescription = warmLabel })
        }
    }
}

private fun LazyListScope.hostItems(data: GetAiModelsData, writable: Boolean, actions: AiModelsActions) {
    val hosts = data.blockedHosts
    item(key = "hostsTitle") { SectionHeader(stringResource(R.string.kernel_aiModels_blockedHostsTitle)) }
    item(key = "hostsDesc") { Hint(stringResource(R.string.kernel_aiModels_blockedHostsDesc) + if (hosts.isDefault) " " + stringResource(R.string.kernel_aiModels_blockedHostsDefaultNote) else "") }
    if (hosts.hosts.isEmpty()) item(key = "hostsNone") { Hint(stringResource(R.string.kernel_aiModels_blockedHostsNone)) }
    items(hosts.hosts, key = { "h-$it" }) { h ->
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp).testTag(AiTags.host(h)), verticalAlignment = Alignment.CenterVertically) {
            Text(h, Modifier.weight(1f))
            TextButton(onClick = { actions.onHosts(BlockedHosts.remove(hosts.hosts, h)) }, enabled = writable, modifier = Modifier.testTag(AiTags.hostRemove(h))) { Text(stringResource(R.string.kernel_aiModels_blockedHostsRemove, h)) }
        }
    }
    item(key = "hostAdd") {
        var typed by remember { mutableStateOf("") }
        Column {
            if (hosts.hosts.size >= BlockedHosts.MAX) {
                Hint(stringResource(R.string.kernel_aiModels_blockedHostsMax, BlockedHosts.MAX))
            } else {
                PlainField(stringResource(R.string.kernel_aiModels_blockedHostsInputLabel), typed, { typed = it }, AiTags.HOST_INPUT, enabled = writable)
                Box(Modifier.padding(horizontal = 16.dp)) {
                    SecondaryButton(
                        stringResource(R.string.kernel_aiModels_blockedHostsAdd),
                        { BlockedHosts.add(hosts.hosts, typed)?.let { actions.onHosts(it); typed = "" } },
                        enabled = writable && BlockedHosts.add(hosts.hosts, typed) != null,
                        testTag = AiTags.HOST_ADD,
                    )
                }
            }
            if (!hosts.isDefault) {
                TextButton(onClick = { actions.onHosts(hosts.defaultHosts) }, enabled = writable, modifier = Modifier.padding(horizontal = 8.dp).testTag(AiTags.HOSTS_RESET)) {
                    Text(stringResource(R.string.kernel_aiModels_blockedHostsReset))
                }
            }
        }
    }
}

// ---- agent behavior -------------------------------------------------------------------------

@Composable
internal fun AgentBehaviorHost(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Noticed { notify ->
        val model = remember(workspace) { AgentBehaviorModel(ConnectionsDeps.of(workspace, offline, context), scope, notify) }
        LaunchedEffect(model) { model.start() }
        val state by model.state.collectAsStateWithLifecycle()
        AgentBehaviorScreen(state, offline(), { nav.popBackStack() }, model::start, model::setProtection, model::flipMedia)
    }
}

/** settings:kernel:agent-behavior: untrusted content protection and the media analysis switches. */
@Composable
fun AgentBehaviorScreen(
    state: AgentBehaviorState,
    offline: Boolean,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onProtection: (Boolean) -> Unit,
    onMedia: (MediaSurface, MediaKind) -> Unit,
) {
    TabPage(stringResource(R.string.kernel_nav_section_agentBehavior), offline, AiTags.BEHAVIOR, onBack = onBack) {
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "intro") { Hint(stringResource(R.string.kernel_settingsRegroup_agentBehaviorIntro)) }
            item(key = "outsideTitle") { SectionHeader(stringResource(R.string.kernel_settingsRegroup_outsideContent)) }
            item(key = "outsideHelp") { Hint(stringResource(R.string.kernel_settingsRegroup_outsideContentHelp)) }
            item(key = "protection") {
                Loaded(state.protection, onRetry) { value ->
                    val p = ContentProtection(value)
                    Column {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(stringResource(R.string.kernel_agentSafety_untrustedLabel))
                                Text(stringResource(R.string.kernel_agentSafety_untrustedHelp), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            val protectionLabel = stringResource(R.string.kernel_agentSafety_untrustedLabel)
                            Switch(checked = p.on, onCheckedChange = onProtection, enabled = !offline && !state.saving, modifier = Modifier.testTag(AiTags.PROTECTION).semantics { contentDescription = protectionLabel })
                        }
                        if (!p.on) Text(stringResource(R.string.kernel_agentSafety_offNote), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 16.dp))
                    }
                }
            }
            item(key = "mediaTitle") { SectionHeader(stringResource(R.string.kernel_settingsRegroup_mediaAnalysis)) }
            item(key = "mediaHelp") { Hint(stringResource(R.string.kernel_settingsRegroup_mediaAnalysisHelp)) }
            item(key = "media") {
                Loaded(state.media, onRetry) { m ->
                    Column {
                        for ((surface, surfaceLabel) in listOf(MediaSurface.TICKETS to R.string.kernel_mediaAnalysisTickets, MediaSurface.MAIL to R.string.kernel_mediaAnalysisEmail)) {
                            Text(stringResource(surfaceLabel), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
                            for ((kind, kindLabel) in listOf(MediaKind.IMAGE to R.string.kernel_mediaAnalysisImages, MediaKind.VIDEO to R.string.kernel_mediaAnalysisVideos)) {
                                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                                    val kindText = stringResource(kindLabel)
                                    val name = "${stringResource(surfaceLabel)}: $kindText"
                                    Text(kindText, Modifier.weight(1f))
                                    Switch(
                                        checked = MediaAnalysis.value(m, surface, kind),
                                        onCheckedChange = { onMedia(surface, kind) },
                                        enabled = !offline && !state.saving,
                                        modifier = Modifier.testTag(AiTags.media(surface.name.lowercase(), kind.name.lowercase())).semantics { contentDescription = name },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
