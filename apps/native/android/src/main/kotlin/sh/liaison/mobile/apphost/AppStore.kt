// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.ApplyAppStoreUpgradeRequest
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.designsystem.ToastHost
import sh.liaison.mobile.shell.TabPage
import java.util.UUID
import kotlin.coroutines.cancellation.CancellationException

// The App store (`settings:kernel:store`), Android only (D2: iOS has no catalogue and never
// calls these routes). The web's Settings > Apps > App store over the `/api/app-catalog`
// mirrors (T6.0): the catalogue with its installed state, install, update with the grant
// screen (what the new version asks for), and going back to the previous version.

/** One catalogue listing (web apps-store.ts `CatalogEntry`, with the registry's rollback facts). */
data class StoreEntry(
    val name: String,
    val displayName: String,
    val description: String?,
    val version: String,
    val installed: Boolean,
    val installedVersion: String?,
    val scopes: List<String>,
    /** The version a rollback returns to, or null (none, or a security release forbids it). */
    val previousVersion: String?,
    /**
     * The installed version has an update channel (the catalog's `updateUrl`), so Check for an
     * update can answer; the web shows the button only then. A bundled app has none.
     */
    val updatable: Boolean = false,
)

/** What an update asks for (web `UpgradePreviewResponse`); null fields: up to date. */
data class StoreUpgrade(
    val name: String,
    val version: String,
    val newScopes: List<String>,
    val newCapabilities: List<String>,
    val newCrossAppCalls: List<String>,
    val newDomains: List<String>,
    val removedScopes: List<String>,
    val previouslyGranted: List<String>,
) {
    val asksNothingNew: Boolean get() = newScopes.isEmpty() && newCapabilities.isEmpty() && newCrossAppCalls.isEmpty() && newDomains.isEmpty()

    /** The grants the admin consents to by confirming: what was granted plus what is new. */
    fun grants(): ApplyAppStoreUpgradeRequest = ApplyAppStoreUpgradeRequest(
        approveUiFullAccess = false,
        grantedCapabilities = newCapabilities,
        grantedCrossAppCalls = newCrossAppCalls,
        grantedDomains = newDomains,
        grantedScopes = (previouslyGranted + newScopes).distinct(),
    )

    companion object {
        /** The preview answer, or null when the app is up to date. */
        fun of(name: String, answer: Map<String, JsonElement>): StoreUpgrade? {
            if ((answer["upToDate"] as? JsonPrimitive)?.booleanOrNull != false) return null
            return StoreUpgrade(
                name = name,
                version = answer.str("version") ?: return null,
                newScopes = answer.list("newScopes"),
                newCapabilities = answer.list("newCapabilities"),
                newCrossAppCalls = answer.list("newCrossAppCalls"),
                newDomains = answer.list("newDomains"),
                removedScopes = answer.list("removedScopes"),
                previouslyGranted = answer.list("previouslyGranted"),
            )
        }
    }
}

data class StoreState(
    val loading: Boolean = true,
    val failed: Boolean = false,
    val entries: List<StoreEntry> = emptyList(),
    val registryDown: Boolean = false,
    val canManage: Boolean = false,
    /** The listing an action runs on (its buttons wait). */
    val busy: String? = null,
)

/** What the store's last action said, for a toast. */
sealed interface StoreNotice {
    data class Installed(val name: String) : StoreNotice
    data class Updated(val name: String) : StoreNotice
    data class UpToDate(val name: String) : StoreNotice
    data class RolledBack(val name: String, val version: String) : StoreNotice
    data object Failed : StoreNotice
}

class AppStoreModel(
    private val api: LiaisonApi,
    private val scope: CoroutineScope,
    /** An app's name as the web's `appLabel` reads it, from its id and the catalog's `displayName`. */
    private val label: (name: String, displayName: String) -> String = { _, displayName -> displayName },
) {
    private val _state = MutableStateFlow(StoreState())
    val state: StateFlow<StoreState> = _state.asStateFlow()
    private val _notice = MutableStateFlow<StoreNotice?>(null)
    val notice: StateFlow<StoreNotice?> = _notice.asStateFlow()

    fun consumeNotice() {
        _notice.value = null
    }

    fun load() {
        scope.launch {
            _state.update { it.copy(loading = true) }
            try {
                val catalog = api.listAppStoreCatalog()
                val canManage = api.getAppStoreInstallPermission().canManageInstalls
                val registry = runCatching { api.listAppCatalog().data }.getOrNull().orEmpty().associateBy { it.name }
                val entries = catalog.apps.mapNotNull { a ->
                    val name = a.str("name") ?: return@mapNotNull null
                    val reg = registry[name]
                    StoreEntry(
                        name = name,
                        displayName = label(name, a.str("displayName") ?: name),
                        description = a.str("description"),
                        version = a.str("version").orEmpty(),
                        installed = (a["installed"] as? JsonPrimitive)?.booleanOrNull == true,
                        installedVersion = a.str("installedVersion"),
                        scopes = a.list("scopes"),
                        previousVersion = reg?.previousVersion?.takeIf { reg.noRollback != true },
                        updatable = !reg?.updateUrl.isNullOrBlank(),
                    )
                }
                _state.value = StoreState(false, false, entries, catalog.notice == "registry_unreachable", canManage)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(loading = false, failed = true) }
            }
        }
    }

    fun install(entry: StoreEntry) = act(entry.name) {
        api.installAppStoreApp(entry.name, idempotencyKey = UUID.randomUUID().toString())
        StoreNotice.Installed(entry.displayName)
    }

    /** Reads what an update asks for; null when up to date (said in a toast). */
    suspend fun preview(entry: StoreEntry): StoreUpgrade? = try {
        StoreUpgrade.of(entry.name, api.previewAppStoreUpgrade(entry.name)).also {
            if (it == null) _notice.value = StoreNotice.UpToDate(entry.displayName)
        }
    } catch (e: CancellationException) {
        throw e
    } catch (_: ApiError) {
        _notice.value = StoreNotice.Failed
        null
    }

    fun upgrade(entry: StoreEntry, upgrade: StoreUpgrade) = act(entry.name) {
        api.applyAppStoreUpgrade(entry.name, upgrade.grants(), idempotencyKey = UUID.randomUUID().toString())
        StoreNotice.Updated(entry.displayName)
    }

    fun rollback(entry: StoreEntry) = act(entry.name) {
        val answer = api.rollbackAppStoreApp(entry.name, idempotencyKey = UUID.randomUUID().toString())
        StoreNotice.RolledBack(entry.displayName, answer.str("version") ?: entry.previousVersion.orEmpty())
    }

    private fun act(name: String, run: suspend () -> StoreNotice) {
        if (_state.value.busy != null) return
        _state.update { it.copy(busy = name) }
        scope.launch {
            _notice.value = try {
                run()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                StoreNotice.Failed
            }
            _state.update { it.copy(busy = null) }
            load()
        }
    }
}

private fun Map<String, JsonElement>.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

private fun Map<String, JsonElement>.list(key: String): List<String> =
    (this[key] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }.orEmpty()

object StoreTags {
    const val SCREEN = "store-screen"
    const val LOADING = "store-loading"
    const val FAILED = "store-failed"
    const val EMPTY = "store-empty"
    const val NO_PERMISSION = "store-no-permission"
    const val REGISTRY_DOWN = "store-registry-down"
    const val GRANT = "store-grant"
    const val GRANT_CONFIRM = "store-grant-confirm"
    const val GRANT_CANCEL = "store-grant-cancel"
    const val ROLLBACK_CONFIRM = "store-rollback-confirm"

    fun row(name: String) = "store-row-$name"

    fun install(name: String) = "store-install-$name"

    fun update(name: String) = "store-update-$name"

    fun rollback(name: String) = "store-rollback-$name"
}

/** What the person is being asked before an action runs. */
sealed interface StoreAsk {
    data class Install(val entry: StoreEntry) : StoreAsk
    data class Upgrade(val entry: StoreEntry, val upgrade: StoreUpgrade) : StoreAsk
    data class Rollback(val entry: StoreEntry) : StoreAsk
}

@Composable
fun AppStoreScreen(
    state: StoreState,
    offline: Boolean,
    ask: StoreAsk?,
    onInstall: (StoreEntry) -> Unit,
    onCheckUpdate: (StoreEntry) -> Unit,
    onRollback: (StoreEntry) -> Unit,
    onConfirm: (StoreAsk) -> Unit,
    onDismiss: () -> Unit,
    onRetry: () -> Unit,
    onBack: () -> Unit,
    toasts: SnackbarHostState? = null,
) {
    TabPage(stringResource(R.string.native_addons_store_title), offline, StoreTags.SCREEN, onBack = onBack) {
        Box(Modifier.fillMaxSize()) {
            when {
                state.loading && state.entries.isEmpty() -> Box(Modifier.fillMaxSize().testTag(StoreTags.LOADING), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                state.failed && state.entries.isEmpty() -> ErrorState(stringResource(R.string.native_addons_store_loadFailed), onRetry = onRetry, testTag = StoreTags.FAILED)
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    item(key = "intro") { Quiet(stringResource(R.string.native_addons_store_intro)) }
                    if (!state.canManage) item(key = "perm") { Quiet(stringResource(R.string.native_addons_store_noPermission), StoreTags.NO_PERMISSION) }
                    if (state.registryDown) item(key = "registry") { Quiet(stringResource(R.string.native_addons_store_registryDown), StoreTags.REGISTRY_DOWN) }
                    if (state.entries.isEmpty()) {
                        item(key = "empty") { EmptyState(stringResource(R.string.native_addons_store_emptyTitle), testTag = StoreTags.EMPTY) }
                    }
                    items(state.entries, key = { it.name }) { e ->
                        StoreRow(e, enabled = state.canManage && !offline && state.busy == null, onInstall, onCheckUpdate, onRollback)
                        HorizontalDivider()
                    }
                }
            }
            if (toasts != null) ToastHost(toasts, Modifier.align(Alignment.BottomCenter))
        }
    }
    if (ask != null) AskDialog(ask, onConfirm, onDismiss)
}

@Composable
private fun Quiet(text: String, testTag: String? = null) {
    Text(
        text,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).then(if (testTag != null) Modifier.testTag(testTag) else Modifier),
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StoreRow(
    e: StoreEntry,
    enabled: Boolean,
    onInstall: (StoreEntry) -> Unit,
    onCheckUpdate: (StoreEntry) -> Unit,
    onRollback: (StoreEntry) -> Unit,
) {
    Column(Modifier.fillMaxWidth().padding(16.dp).testTag(StoreTags.row(e.name)), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(e.displayName, style = MaterialTheme.typography.titleMedium)
        Text(
            if (e.installed) stringResource(R.string.native_addons_store_installedVersion, e.installedVersion ?: e.version) else stringResource(R.string.native_addons_store_availableVersion, e.version),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        e.description?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(top = 4.dp)) {
            if (!e.installed) {
                PrimaryButton(stringResource(R.string.native_addons_store_install), { onInstall(e) }, enabled = enabled, testTag = StoreTags.install(e.name))
            } else {
                if (e.updatable) {
                    OutlinedButton(onClick = { onCheckUpdate(e) }, enabled = enabled, modifier = Modifier.testTag(StoreTags.update(e.name))) {
                        Text(stringResource(R.string.native_addons_store_checkUpdate))
                    }
                }
                e.previousVersion?.let { v ->
                    TextButton(onClick = { onRollback(e) }, enabled = enabled, modifier = Modifier.testTag(StoreTags.rollback(e.name))) {
                        Text(stringResource(R.string.native_addons_store_rollback, v))
                    }
                }
            }
        }
    }
}

/** The grant screen: what an install or an update asks for, confirmed by the admin; or a rollback's confirm. */
@Composable
private fun AskDialog(ask: StoreAsk, onConfirm: (StoreAsk) -> Unit, onDismiss: () -> Unit) {
    val title: String
    val confirm: String
    val body: @Composable () -> Unit
    when (ask) {
        is StoreAsk.Install -> {
            title = stringResource(R.string.native_addons_store_installTitle, ask.entry.displayName)
            confirm = stringResource(R.string.native_addons_store_grantInstall)
            body = {
                if (ask.entry.scopes.isEmpty()) {
                    Text(stringResource(R.string.native_addons_store_installNothing))
                } else {
                    Text(stringResource(R.string.native_addons_store_installIntro))
                    Group(stringResource(R.string.native_addons_store_grantScopes), ask.entry.scopes)
                }
            }
        }
        is StoreAsk.Upgrade -> {
            val u = ask.upgrade
            title = stringResource(R.string.native_addons_store_updateTitle, ask.entry.displayName, u.version)
            confirm = stringResource(R.string.native_addons_store_grantUpdate)
            body = {
                if (u.asksNothingNew) {
                    Text(stringResource(R.string.native_addons_store_grantNothingNew))
                } else {
                    Text(stringResource(R.string.native_addons_store_updateIntro))
                    Group(stringResource(R.string.native_addons_store_grantScopes), u.newScopes)
                    Group(stringResource(R.string.native_addons_store_grantDomains), u.newDomains)
                    Group(stringResource(R.string.native_addons_store_grantCapabilities), u.newCapabilities)
                    Group(stringResource(R.string.native_addons_store_grantCrossApp), u.newCrossAppCalls)
                }
                Group(stringResource(R.string.native_addons_store_grantRemoved), u.removedScopes)
            }
        }
        is StoreAsk.Rollback -> {
            title = stringResource(R.string.native_addons_store_rollbackTitle, ask.entry.previousVersion.orEmpty())
            confirm = stringResource(R.string.native_addons_store_rollbackConfirm)
            body = { Text(stringResource(R.string.native_addons_store_rollbackBody, ask.entry.displayName)) }
        }
    }
    LiaisonAlertDialog(
        onDismissRequest = onDismiss,
        modifier = Modifier.testTag(StoreTags.GRANT),
        title = { Text(title) },
        text = { Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) { body() } },
        confirmButton = {
            TextButton(onClick = { onConfirm(ask) }, modifier = Modifier.testTag(if (ask is StoreAsk.Rollback) StoreTags.ROLLBACK_CONFIRM else StoreTags.GRANT_CONFIRM)) { Text(confirm) }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, modifier = Modifier.testTag(StoreTags.GRANT_CANCEL)) { Text(stringResource(R.string.native_appHost_cancel)) }
        },
    )
}

@Composable
private fun Group(title: String, items: List<String>) {
    if (items.isEmpty()) return
    Text(title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 4.dp))
    for (i in items) Text(i, style = MaterialTheme.typography.bodyMedium)
}

/** The live store over the workspace's admin routes. */
@Composable
fun AppStoreHost(api: LiaisonApi, offline: Boolean, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = androidx.compose.ui.platform.LocalContext.current
    val english = (androidx.compose.ui.platform.LocalConfiguration.current.locales[0]?.language ?: "en") == "en"
    val model = remember(api, english) {
        // P8 walk: the store listed "agreements", "stripe", "shopify" where the web reads the app's name.
        AppStoreModel(api, scope) { name, displayName ->
            sh.liaison.core.agents.AppNames.addOn(name, displayName, english) { key -> sh.liaison.mobile.appsettings.catalogString(context, key) }
        }
    }
    val state by model.state.collectAsStateWithLifecycle()
    val notice by model.notice.collectAsStateWithLifecycle()
    var ask by remember { mutableStateOf<StoreAsk?>(null) }
    val toasts = remember { SnackbarHostState() }
    LaunchedEffect(model) { model.load() }
    val text = notice?.let { noticeText(it) }
    // Shown, then consumed: consuming first changed this effect's key, which cancelled the
    // snackbar before it drew (P8 walk: no store action ever said anything).
    LaunchedEffect(notice) {
        if (text != null) {
            toasts.showSnackbar(text)
            model.consumeNotice()
        }
    }
    AppStoreScreen(
        state = state,
        offline = offline,
        ask = ask,
        onInstall = { ask = StoreAsk.Install(it) },
        onCheckUpdate = { e -> scope.launch { model.preview(e)?.let { ask = StoreAsk.Upgrade(e, it) } } },
        onRollback = { ask = StoreAsk.Rollback(it) },
        onConfirm = { a ->
            ask = null
            when (a) {
                is StoreAsk.Install -> model.install(a.entry)
                is StoreAsk.Upgrade -> model.upgrade(a.entry, a.upgrade)
                is StoreAsk.Rollback -> model.rollback(a.entry)
            }
        },
        onDismiss = { ask = null },
        onRetry = model::load,
        onBack = onBack,
        toasts = toasts,
    )
}

@Composable
private fun noticeText(n: StoreNotice): String = when (n) {
    is StoreNotice.Installed -> stringResource(R.string.native_addons_store_installedToast, n.name)
    is StoreNotice.Updated -> stringResource(R.string.native_addons_store_updatedToast, n.name)
    is StoreNotice.UpToDate -> stringResource(R.string.native_addons_store_upToDate, n.name)
    is StoreNotice.RolledBack -> stringResource(R.string.native_addons_store_rolledBackToast, n.name, n.version)
    StoreNotice.Failed -> stringResource(R.string.native_addons_store_failed)
}
