// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.appsettings

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.activity.compose.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.key
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import sh.liaison.core.appsettings.AppSettingsClient
import sh.liaison.core.appsettings.AppSettingsSession
import sh.liaison.core.appsettings.AppSettingsState
import sh.liaison.core.appsettings.FieldStatus
import sh.liaison.core.appsettings.NativeCustomBlock
import sh.liaison.core.appsettings.PageFailure
import sh.liaison.core.appsettings.SettingsBlock
import sh.liaison.core.appsettings.SettingsCompat
import sh.liaison.core.appsettings.SettingsField
import sh.liaison.core.appsettings.SettingsScope
import sh.liaison.core.appsettings.SettingsSection
import sh.liaison.core.appsettings.ToolOutcome
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.PrimaryButton
import sh.liaison.mobile.platform.BrowserPages
import sh.liaison.mobile.shell.TabPage
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.designsystem.LiaisonOutlinedCard

/** The in-tree apps with a settings page, in the order You lists them. */
val SETTINGS_APPS: List<String> = listOf("tickets", "mail", "calendar", "projects")

@Composable
fun appName(app: String): String = when (app) {
    "tickets" -> stringResource(R.string.kernel_nav_tickets)
    "mail" -> stringResource(R.string.kernel_nav_mail)
    "calendar" -> stringResource(R.string.kernel_nav_calendar)
    "projects" -> stringResource(R.string.kernel_nav_projects)
    else -> app
}

/** Draws an add-on's custom settings block in its frame (provided by the live page; absent: the web line). */
val LocalSettingsFrame = staticCompositionLocalOf<(@Composable (SettingsBlock.Frame) -> Unit)?> { null }

/**
 * You > App settings: one row per app; each opens its page (the page says when it has nothing
 * for the person). [addOns]: the add-ons with a settings page, as (name, display name).
 */
@Composable
fun AppSettingsIndexScreen(offline: Boolean, onOpen: (String) -> Unit, onBack: () -> Unit, addOns: List<Pair<String, String>> = emptyList()) {
    TabPage(stringResource(R.string.native_appSettings_title), offline, SettingsTags.INDEX, onBack = onBack) {
        // Scrolls: with every add-on that has settings the rows run past the screen (P8 walk).
        Column(Modifier.fillMaxSize().verticalScroll(androidx.compose.foundation.rememberScrollState()).testTag(SettingsTags.INDEX_LIST)) {
            Text(
                stringResource(R.string.native_appSettings_intro),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(16.dp),
            )
            for (app in SETTINGS_APPS) {
                ListItem(
                    headlineContent = { Text(appName(app)) },
                    trailingContent = { Icon(AppIcons.ChevronRight, contentDescription = null) },
                    colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
                    modifier = Modifier.fillMaxWidth().clickable { onOpen(app) }.testTag(SettingsTags.indexRow(app)),
                )
                HorizontalDivider()
            }
            for ((app, name) in addOns) {
                ListItem(
                    headlineContent = { Text(name) },
                    trailingContent = { Icon(AppIcons.ChevronRight, contentDescription = null) },
                    colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
                    modifier = Modifier.fillMaxWidth().clickable { onOpen(app) }.testTag(SettingsTags.indexRow(app)),
                )
                HorizontalDivider()
            }
        }
    }
}

/** What the page's controls do. */
class AppSettingsActions(
    val onBack: () -> Unit,
    val onRetry: () -> Unit,
    val onCommit: (SettingsSection, SettingsField, JsonElement) -> Unit,
    val onRetryField: (SettingsSection, SettingsField) -> Unit,
    val onSaveUnit: (SettingsSection) -> Unit,
    val onDiscardUnit: (SettingsSection) -> Unit,
    /** Opens a page of the server in the system browser ([path] starts with `/`). */
    val onOpenWeb: (String) -> Unit,
    /** Opens the app's accounts natively (connect, disconnect; T5.7); null: the web page. */
    val onOpenAccounts: (() -> Unit)? = null,
    /** Opens the native Calendars screen (the calendars to sync, Retry); null: the web page. */
    val onOpenCalendars: (() -> Unit)? = null,
    /** Opens the native mail accounts page (list, connect, disconnect); null: the web page. */
    val onOpenMailAccounts: (() -> Unit)? = null,
    /** Reads and removes the workspace's Google client (mail's google-client section); null: the web page. */
    val googleClient: sh.liaison.core.appsettings.GoogleClientSectionClient? = null,
)

/** Mail > Your email accounts: the mailboxes live on the native mail accounts page. */
@Composable
private fun MailAccountsRow(onOpen: () -> Unit) {
    OutlinedButton(onClick = onOpen, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag(SettingsTags.MAIL_ACCOUNTS)) {
        Text(stringResource(R.string.native_connections_manageAccounts))
    }
}

/** Calendar > Calendar accounts: the calendars to sync live on the native Calendars screen. */
@Composable
private fun CalendarChoicesRow(onOpen: () -> Unit) {
    OutlinedButton(onClick = onOpen, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp).testTag(SettingsTags.CALENDAR_CHOICES)) {
        Text(stringResource(R.string.calendar_calendarsToSync))
    }
}

/**
 * One app's settings page (charters `app-settings:<app>:<section>`): the sections the person
 * sees, user sections first, each with its badge ("Just you" / "Organization"), its
 * description and its blocks. Offline, the page stays readable and every control is off
 * with a line saying why (S17). A load that failed is never an empty page.
 */
@Composable
fun AppSettingsScreen(
    app: String,
    state: AppSettingsState,
    offline: Boolean,
    backend: SettingsBackend?,
    focusSection: String?,
    actions: AppSettingsActions,
    /** The page's title when the app is not one of [SETTINGS_APPS] (an add-on's display name). */
    title: String? = null,
    /** The page needs a newer app to draw everything (S30): one calm row on top. */
    updateRow: Boolean = false,
) {
    // Staged edits of the page's blocks (lists, trees) and unit sections: leaving asks first.
    val staged = remember { StagedEdits() }
    val dirty = staged.any || state.page?.sections.orEmpty().any { state.unitChanges(it).isNotEmpty() }
    var confirmLeave by remember { mutableStateOf(false) }
    val leave: () -> Unit = {
        if (dirty) {
            confirmLeave = true
        } else {
            actions.onBack()
        }
    }
    BackHandler(enabled = dirty) { confirmLeave = true }
    if (confirmLeave) {
        ConfirmDialog(
            title = stringResource(R.string.kernel_settingsPage_discardTitle),
            body = stringResource(R.string.kernel_settingsPage_discardBody),
            action = stringResource(R.string.kernel_settingsPage_discard),
            testTag = "settings-leave-confirm",
            onConfirm = {
                confirmLeave = false
                actions.onBack()
            },
            onDismiss = { confirmLeave = false },
        )
    }
    CompositionLocalProvider(LocalStagedEdits provides staged) {
    TabPage(title ?: appName(app), offline, SettingsTags.SCREEN, onBack = leave) {
        val page = state.page
        when {
            page == null && state.loading -> Box(Modifier.fillMaxSize().testTag(SettingsTags.LOADING), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
            page == null -> ErrorState(
                title = failureText(state.failure),
                onRetry = if (state.failure == PageFailure.APP_OFF || state.failure == PageFailure.UNAVAILABLE) null else actions.onRetry,
                testTag = SettingsTags.FAILED,
            )
            page.sections.isEmpty() -> EmptyState(stringResource(R.string.kernel_settingsPage_noSettings), testTag = SettingsTags.EMPTY)
            else -> {
                // A plain scrolling column: a settings page is a few dozen rows, and a focused field
                // brings itself into view without a lazy list re-measuring under it.
                val scroll = rememberScrollState()
                val tops = remember(page) { mutableStateMapOf<String, Int>() }
                // The linked section stays at the top while what is above it settles (an add-on
                // frame drawing its block grows after the first scroll and pushed the section
                // below the fold): its top is followed until the person scrolls the page.
                var released by rememberSaveable(focusSection) { mutableStateOf(false) }
                val dragged by scroll.interactionSource.collectIsDraggedAsState()
                LaunchedEffect(dragged) { if (dragged) released = true }
                val target = focusSection?.let { tops[it] }
                LaunchedEffect(target, released) {
                    if (!released && target != null && scroll.value != target) scroll.scrollTo(target)
                }
                Column(Modifier.fillMaxSize().verticalScroll(scroll)) {
                    if (updateRow) sh.liaison.mobile.apphost.AddOnUpdateRow(stringResource(R.string.native_addons_updateSettings))
                    if (offline) {
                        Text(
                            stringResource(R.string.native_appSettings_offlineNoSave),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(16.dp),
                        )
                    }
                    for (section in page.sections) {
                        key(section.id) {
                            Column(Modifier.fillMaxWidth().padding(bottom = 16.dp).onGloballyPositioned { c ->
                                val y = c.positionInParent().y.toInt()
                                if (tops[section.id] != y) tops[section.id] = y
                            }) {
                                SectionHeaderView(section)
                                section.blocks.forEachIndexed { index, block -> BlockView(app, section, index, block, state, !offline, backend, actions) }
                                if (section.unitSetTool != null) UnitBar(section, state, !offline, actions)
                            }
                        }
                    }
                }
            }
        }
    }
    }
}

/** Which blocks of the page hold staged edits, by block id: the page asks before leaving them. */
class StagedEdits {
    private val dirty = mutableStateMapOf<String, Boolean>()

    val any: Boolean get() = dirty.values.any { it }

    fun set(id: String, staged: Boolean) {
        if (staged) dirty[id] = true else dirty.remove(id)
    }

    companion object {
        /** Reports [staged] for the block [id] to its page while the block is shown. */
        @Composable
        fun Report(id: String, staged: Boolean) {
            val edits = LocalStagedEdits.current ?: return
            LaunchedEffect(id, staged) { edits.set(id, staged) }
            DisposableEffect(id) { onDispose { edits.set(id, false) } }
        }
    }
}

val LocalStagedEdits = staticCompositionLocalOf<StagedEdits?> { null }

@Composable
private fun failureText(f: PageFailure?): String = when (f) {
    PageFailure.OFFLINE -> stringResource(R.string.native_appSettings_loadOffline)
    PageFailure.APP_OFF -> stringResource(R.string.kernel_settingsPage_appUnavailable)
    PageFailure.UNAVAILABLE -> stringResource(R.string.kernel_settingsPage_noSettings)
    PageFailure.RATE_LIMITED -> stringResource(R.string.kernel_settingsPage_loadRateLimited)
    PageFailure.FAILED, null -> stringResource(R.string.kernel_settingsPage_loadFailed)
}

@Composable
private fun SectionHeaderView(section: SettingsSection) {
    Column(Modifier.fillMaxWidth().testTag(SettingsTags.section(section.id))) {
        HorizontalDivider()
        Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(settingsText(section.title), style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
            val (badge, hint) = if (section.scope == SettingsScope.USER) {
                stringResource(R.string.kernel_settingsPage_justYou) to stringResource(R.string.kernel_settingsPage_justYouHint)
            } else {
                stringResource(R.string.kernel_settingsPage_organization) to stringResource(R.string.kernel_settingsPage_organizationHint)
            }
            Text(
                badge,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
                modifier = Modifier
                    .background(MaterialTheme.colorScheme.secondaryContainer, RoundedCornerShape(8.dp))
                    .padding(horizontal = 8.dp, vertical = 2.dp)
                    .testTag(SettingsTags.badge(section.id))
                    .semantics { contentDescription = hint },
            )
            section.description?.let { Text(settingsText(it), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
}

@Composable
private fun BlockView(
    app: String,
    section: SettingsSection,
    index: Int,
    block: SettingsBlock,
    state: AppSettingsState,
    enabled: Boolean,
    backend: SettingsBackend?,
    actions: AppSettingsActions,
) {
    val needs = { tool: String -> backend != null && backend.hasTool(tool) }
    when (block) {
        is SettingsBlock.Field -> FieldBlockView(
            field = block.field,
            value = state.value(section, block.field),
            state = state.field(section, block.field),
            readError = state.readError(section, block.field),
            enabled = enabled,
            backend = backend,
            onCommit = { actions.onCommit(section, block.field, it) },
            onRetry = { actions.onRetryField(section, block.field) },
        )
        is SettingsBlock.ListBlock ->
            if (backend != null && needs(block.ops.list)) ListBlockView(section.id, block, backend, enabled) else WebOnlyBlock(app, section, index, block, actions)
        is SettingsBlock.Tree ->
            if (backend != null && listOf(block.ops.list, block.ops.reorder).all(needs)) TreeBlockView(section.id, block, backend, enabled) else WebOnlyBlock(app, section, index, block, actions)
        is SettingsBlock.Custom -> when {
            backend == null -> WebOnlyBlock(app, section, index, block, actions)
            block.kind == NativeCustomBlock.TICKETS_ID_SEGMENTS -> IdSegmentsView(backend, enabled)
            block.kind == NativeCustomBlock.TICKETS_INBOX_ROUTING -> InboxRoutingView(backend, enabled, actions.onOpenWeb, section.id)
            block.kind == NativeCustomBlock.CALENDAR_CHOICES && actions.onOpenCalendars != null -> CalendarChoicesRow(actions.onOpenCalendars)
            block.kind == NativeCustomBlock.MAIL_ACCOUNTS && actions.onOpenMailAccounts != null -> MailAccountsRow(actions.onOpenMailAccounts)
            block.kind == NativeCustomBlock.GOOGLE_CLIENT && actions.googleClient != null ->
                GoogleClientView(actions.googleClient, enabled) { actions.onOpenWeb(settingsWebPath(app, section.id)) }
            else -> WebOnlyBlock(app, section, index, block, actions)
        }
        is SettingsBlock.Connections -> ConnectionsView(app, section, block, backend, actions)
        is SettingsBlock.Frame -> {
            val draw = LocalSettingsFrame.current
            if (draw != null) draw(block) else WebOnlyBlock(app, section, index, block, actions)
        }
        is SettingsBlock.AppSecrets, is SettingsBlock.Unsupported -> WebOnlyBlock(app, section, index, block, actions)
    }
}

/**
 * The accounts of the app's connections. Connecting signs in at the provider, which happens
 * in the system browser, never in an embedded view (D15): the block says so and opens this
 * section of the settings on the web. A declared status tool's answer is its status line.
 */
@Composable
private fun ConnectionsView(app: String, section: SettingsSection, block: SettingsBlock.Connections, backend: SettingsBackend?, actions: AppSettingsActions) {
    var status by remember { mutableStateOf<ToolOutcome?>(null) }
    val tool = block.statusTool
    if (tool != null && backend != null && backend.hasTool(tool)) {
        LaunchedEffect(tool) { status = backend.run(tool, block.statusParams ?: kotlinx.serialization.json.JsonObject(emptyMap())) }
    }
    LiaisonOutlinedCard(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(SettingsTags.CONNECTIONS)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (tool != null) {
                val s = status
                Text(
                    when {
                        s == null -> stringResource(R.string.kernel_settingsPage_statusChecking)
                        s is ToolOutcome.Ok -> stringResource(R.string.kernel_settingsPage_connected)
                        s is ToolOutcome.Failed && (s.code == "not_connected" || s.code.endsWith("_not_connected")) -> stringResource(R.string.kernel_settingsPage_notConnected)
                        else -> stringResource(R.string.kernel_settingsPage_statusUnavailable)
                    },
                    style = MaterialTheme.typography.titleSmall,
                )
            }
            val accounts = actions.onOpenAccounts
            if (accounts != null) {
                OutlinedButton(onClick = accounts, modifier = Modifier.testTag("${SettingsTags.CONNECTIONS}-accounts")) {
                    Text(stringResource(R.string.native_connections_manageAccounts))
                }
            } else {
                Text(stringResource(R.string.native_appSettings_accountsOnWeb), style = MaterialTheme.typography.bodyMedium)
                OutlinedButton(onClick = { actions.onOpenWeb(settingsWebPath(app, section.id)) }, modifier = Modifier.testTag("${SettingsTags.CONNECTIONS}-open")) {
                    Text(stringResource(R.string.native_appSettings_accountsOpen))
                }
            }
        }
    }
}

/**
 * A block this build does not draw (S30 shape): its own fallback line and link, or a known
 * web block's "opens in your browser", or the calm "Update Liaison" line. Never a guessed control.
 */
@Composable
private fun WebOnlyBlock(app: String, section: SettingsSection, index: Int, block: SettingsBlock, actions: AppSettingsActions) {
    val fallback = block.fallback
    val webKnown = (block as? SettingsBlock.Unsupported)?.what?.startsWith("custom:") == true || block is SettingsBlock.AppSecrets ||
        block is SettingsBlock.ListBlock || block is SettingsBlock.Tree || block is SettingsBlock.Custom || block is SettingsBlock.Frame
    val text = fallback?.text ?: if (webKnown) stringResource(R.string.native_appSettings_otherBlock) else stringResource(R.string.kernel_settingsPage_unsupported)
    val href = fallback?.href?.let { if (it.startsWith("#")) settingsWebPath(app, section.id) else it }
        ?: if (webKnown) settingsWebPath(app, section.id) else null
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(SettingsTags.unsupported(section.id, index))) {
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (href != null) {
            TextButton(onClick = { actions.onOpenWeb(href) }, modifier = Modifier.testTag(SettingsTags.openWeb(section.id, index))) {
                Text(stringResource(R.string.kernel_settingsPage_fallbackOpen))
            }
        }
    }
}

/** A unit section's staged edits: the count, Discard and one Save (one write, one approval). */
@Composable
private fun UnitBar(section: SettingsSection, state: AppSettingsState, enabled: Boolean, actions: AppSettingsActions) {
    val draft = state.units[section.id] ?: return
    // What Save would send: the edits that change a value (an edit put back is not one).
    val count = state.unitChanges(section).size
    if (count == 0 && draft.state.status == FieldStatus.IDLE) return
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                if (count == 1) stringResource(R.string.kernel_settingsPage_unsavedOne) else stringResource(R.string.kernel_settingsPage_unsaved, count),
                modifier = Modifier.weight(1f),
            )
            TextButton(onClick = { actions.onDiscardUnit(section) }, modifier = Modifier.testTag(SettingsTags.unitDiscard(section.id))) {
                Text(stringResource(R.string.kernel_settingsPage_discard))
            }
            PrimaryButton(
                text = stringResource(if (draft.state.status == FieldStatus.SAVING) R.string.kernel_settingsPage_saving else R.string.kernel_settingsPage_save),
                onClick = { actions.onSaveUnit(section) },
                enabled = enabled && draft.state.status != FieldStatus.SAVING,
                testTag = SettingsTags.unitSave(section.id),
            )
        }
        FieldStatusLine("unit-${section.id}", draft.state, null) { actions.onSaveUnit(section) }
    }
}

/** The page over the live workspace: the core session, the app's tools, the browser for web pages. */
@Composable
fun AppSettingsHost(workspace: WorkspaceModel, app: String, section: String?, offline: Boolean, onBack: () -> Unit, nav: androidx.navigation.NavController? = null, onOpenAccounts: (() -> Unit)? = null, onOpenCalendars: (() -> Unit)? = null, onOpenMailAccounts: (() -> Unit)? = null) {
    val api = workspace.connection.api
    // The session's one client: a save or create whose answer was lost keeps its request key
    // when the person leaves the page and comes back.
    val client = remember(workspace) { AppSettingsClient.forSession(api) }
    // Any app but the in-tree pages is an add-on's (D28): its tools run through the ops route
    // and its own custom blocks draw in its frame.
    val addOnPage = app !in SETTINGS_APPS
    val session = remember(workspace, app) { AppSettingsSession(client, app, addOn = addOnPage) }
    val addOns by workspace.addOns.directory.collectAsStateWithLifecycle()
    LaunchedEffect(addOnPage) { if (addOnPage) workspace.addOns.ensureLoaded() }
    val addOn = if (addOnPage) addOns.items?.firstOrNull()?.addOn(app) else null
    val profile by workspace.profile.collectAsStateWithLifecycle()
    val backend = remember(workspace, app, profile?.orgId) { ClientSettingsBackend(client, app, workspace.server.origin, profile?.orgId) }
    val state by session.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val load: () -> Unit = { scope.launch { session.load() } }
    LaunchedEffect(session) { load() }
    LaunchedEffect(offline) { if (!offline && state.page == null && !state.loading) load() }
    val page = state.page
    val updateRow = page != null && SettingsCompat.needsUpdate(page, addOn?.settingsSchema)
    val drawn = addOn?.takeIf { it.drawable }
    val frame: (@Composable (SettingsBlock.Frame) -> Unit)? = if (drawn == null) {
        null
    } else {
        { block: SettingsBlock.Frame ->
            val view = remember(drawn, block.component) {
                sh.liaison.core.apphost.AddOnView(drawn, block.component, emptyMap(), "/settings/apps/${drawn.name}", drawn.displayName)
            }
            sh.liaison.mobile.apphost.AddOnInlineFrame(workspace, view, nav)
        }
    }
    CompositionLocalProvider(LocalSettingsFrame provides frame) {
    AppSettingsScreen(
        app = app,
        state = state,
        offline = offline,
        backend = backend,
        focusSection = section,
        title = addOn?.displayName,
        updateRow = updateRow,
        actions = AppSettingsActions(
            onBack = onBack,
            onRetry = load,
            onCommit = { s, f, v -> scope.launch { session.commit(s, f, v) } },
            onRetryField = { s, f -> scope.launch { session.retry(s, f) } },
            onSaveUnit = { s -> scope.launch { session.saveUnit(s) } },
            onDiscardUnit = session::discardUnit,
            onOpenWeb = { path -> BrowserPages.open(context, backend.webUrl(path)) },
            onOpenAccounts = onOpenAccounts,
            onOpenCalendars = onOpenCalendars,
            onOpenMailAccounts = onOpenMailAccounts,
            googleClient = remember(workspace) { sh.liaison.core.appsettings.GoogleClientSectionClient(workspace.connection.api) },
        ),
    )
    }
}
