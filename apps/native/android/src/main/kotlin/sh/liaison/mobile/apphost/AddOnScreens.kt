// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.content.Intent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.clickable
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import kotlinx.serialization.Serializable
import sh.liaison.core.agents.AppNames
import sh.liaison.core.api.ApiError
import sh.liaison.core.apphost.AddOn
import sh.liaison.core.apphost.AddOnDirectory
import sh.liaison.core.apphost.AddOnSlotCard
import sh.liaison.core.apphost.AddOnView
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.core.routing.RouterContext
import sh.liaison.mobile.R
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.appsettings.catalogString
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.designsystem.SectionHeader
import sh.liaison.mobile.platform.BrowserPages
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.ApprovalsRoute
import sh.liaison.mobile.shell.NotOnMobileYetScreen
import sh.liaison.mobile.shell.Routes
import sh.liaison.mobile.shell.TabPage
import sh.liaison.mobile.shell.selectTab
import sh.liaison.mobile.ui.AppIcons
import kotlin.coroutines.cancellation.CancellationException

object AddOnTags {
    const val INDEX = "addons-index"
    const val INDEX_LOADING = "addons-index-loading"
    const val INDEX_FAILED = "addons-index-failed"
    const val INDEX_EMPTY = "addons-index-empty"
    const val STORE_ROW = "addons-index-store"
    const val VIEW_LOADING = "addons-view-loading"
    const val NOT_HERE = "addons-view-elsewhere"
    const val SLOTS = "addons-slots"
    const val SLOTS_DISCLOSURE = "addons-slots-disclosure"
    const val UPDATE_ROW = "addons-update-row"

    fun app(name: String) = "addons-index-app-$name"

    fun view(path: String) = "addons-index-view-$path"

    fun share(path: String) = "addons-index-share-$path"

    fun slot(app: String, id: String) = "addons-slot-$app-$id"
}

/**
 * An add-on view by its web path (a link, the Apps index), or one of an app's tab types by
 * name (a frame's `openTab`: [app], [tabType] and [entityId] set). [title]: the label a frame gave.
 */
@Serializable
data class AddOnViewRoute(
    val path: String,
    val title: String? = null,
    val app: String? = null,
    val tabType: String? = null,
    val entityId: String? = null,
)

/**
 * A slot contribution opened from a kernel screen (D30: a pushed screen). [hostKey] names the
 * extra prop an older host contract passes with the record id (`ticketId`, `mailConversationId`).
 */
@Serializable
data class AddOnSlotRoute(
    val app: String,
    val component: String,
    val label: String,
    val entityId: String,
    val hostKey: String? = null,
    /** The JSON object of the props the host screen gives its slot's panels (an approval card's request). */
    val panelProps: String? = null,
)

/** You > Apps (S32). */
@Serializable data object AppsIndexRoute

/** You > Apps > App store (Android only, D2). */
@Serializable data object AppStoreRoute

/** What a kernel screen needs to list its slot's contributions and open one. */
class AddOnSlotHost(val model: AddOnsModel, val open: (AddOnSlotRoute) -> Unit)

/** Provided by the shell around every screen; absent (previews, screenshot tests): no cards. */
val LocalAddOnSlots = staticCompositionLocalOf<AddOnSlotHost?> { null }

/**
 * The contributions apps make to [slot] of the record [entityId], as cards that each open the
 * contributing app's view in a pushed screen (D30). Nothing at all when there are none.
 */
@Composable
fun AddOnSlotCards(
    slot: String,
    entityId: String,
    hostKey: String? = null,
    forTool: String? = null,
    panelProps: String? = null,
    /** One "3 apps" row that unfolds the cards (a screen whose own content comes first). */
    collapsed: Boolean = false,
) {
    val host = LocalAddOnSlots.current ?: return
    val state by host.model.directory.collectAsStateWithLifecycle()
    var cards by remember(slot, entityId, forTool) { mutableStateOf<List<AddOnSlotCard>>(emptyList()) }
    LaunchedEffect(Unit) { host.model.ensureLoaded() }
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]?.language
    LaunchedEffect(slot, forTool, state.items, locale) {
        cards = host.model.slotCards(slot, forTool) { key -> catalogString(context, key) }
    }
    SlotCardList(cards, collapsed = collapsed) { c -> host.open(AddOnSlotRoute(c.app.name, c.component, c.label, entityId, hostKey, panelProps)) }
}

/** The cards themselves (screenshot tests draw this). */
@Composable
fun SlotCardList(cards: List<AddOnSlotCard>, collapsed: Boolean = false, onOpen: (AddOnSlotCard) -> Unit) {
    if (cards.isEmpty()) return
    var expanded by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().testTag(AddOnTags.SLOTS)) {
        if (collapsed) {
            val turn by androidx.compose.animation.core.animateFloatAsState(if (expanded) 90f else 0f, label = "slotsChevron")
            ListItem(
                headlineContent = { Text(androidx.compose.ui.res.pluralStringResource(R.plurals.native_addons_slotsCount, cards.size, cards.size)) },
                leadingContent = { Icon(AppIcons.Apps, contentDescription = null) },
                trailingContent = { Icon(AppIcons.ChevronRight, contentDescription = null, modifier = Modifier.graphicsLayer { rotationZ = turn }) },
                colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
                modifier = Modifier.fillMaxWidth().clickable { expanded = !expanded }.testTag(AddOnTags.SLOTS_DISCLOSURE),
            )
        } else {
            SectionHeader(stringResource(R.string.native_addons_slotsHeader))
        }
        if (!collapsed || expanded) for (c in cards) {
            val description = stringResource(R.string.native_addons_slotOpen, c.label, addOnName(c.app))
            ListItem(
                headlineContent = { Text(c.label) },
                supportingContent = { Text(addOnName(c.app)) },
                leadingContent = { Icon(AppIcons.Apps, contentDescription = null) },
                trailingContent = { Icon(AppIcons.ChevronRight, contentDescription = description) },
                colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
                modifier = Modifier.fillMaxWidth().clickable { onOpen(c) }.testTag(AddOnTags.slot(c.app.name, c.id)),
            )
        }
    }
}

/** The calm row an app that needs a newer Liaison gets (S30): never a compatibility mode. */
@Composable
fun AddOnUpdateRow(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(AddOnTags.UPDATE_ROW),
    )
}

/** Where a frame's navigation calls go: the app's own router and screens. */
class AddOnNavigation(
    private val nav: NavController,
    private val workspace: WorkspaceModel,
    private val app: String,
) : AppHostNavigation {
    override fun navigate(path: String) {
        val open = Router.route(workspace.server.origin + path, RouterContext(workspace.server)) as? RouteResult.Open
        if (open != null) return nav.navigate(Routes.routeOf(open.destination))
        // An app's own page with a query (its filter, `/boxtal/shipments?status=in-transit`): links from
        // outside never carry one (the router refuses them), but the app moving its own page does.
        if ('?' in path && workspace.addOns.current?.resolve(path) != null) nav.navigate(AddOnViewRoute(path))
    }

    override fun openTab(type: String, entityId: String, label: String): Boolean {
        val view = workspace.addOns.current?.frameTab(app, type, entityId, label) ?: return false
        nav.navigate(AddOnViewRoute(view.path, view.title, app, type.removePrefix("$app:"), entityId))
        return true
    }

    override fun openRecord(app: String, entity: String, id: String) {
        nav.navigate(Routes.routeOf(Destination.Detail(app, entity, id)))
    }

    override fun openApprovals() {
        nav.navigate(ApprovalsRoute)
    }

    override suspend fun openSlot(anchor: sh.liaison.core.apphost.SlotAnchor) {
        val dir = workspace.addOns.current ?: return
        val card = anchor.panelSlots.firstNotNullOfOrNull { s -> dir.slotAnchorCard(anchor, workspace.addOns.slotCards(s)) } ?: return
        nav.navigate(AddOnSlotRoute(card.app.name, card.component, card.label, anchor.entityId))
    }

    override fun close() {
        nav.popBackStack()
    }
}

/** One add-on view in the container, with the update row when the app needs a newer host API. */
@Composable
fun AddOnContainer(workspace: WorkspaceModel, view: AddOnView, nav: NavController) {
    val context = LocalContext.current
    val model = workspace.addOns
    val appearance = frameAppearance()
    val locale = LocalConfiguration.current.locales[0]?.language ?: "en"
    val controller = remember(view) { model.controller(context, view, appearance, locale, AddOnNavigation(nav, workspace, view.app.name)) }
    FollowAppearance(controller, appearance)
    val text = stringResource(R.string.native_addons_updateView)
    val notice: (@Composable () -> Unit)? = if (view.app.needsNewerHost) {
        { AddOnUpdateRow(text) }
    } else {
        null
    }
    AppHostRoute(
        title = view.title,
        controller = controller,
        pool = model.pool(context),
        onBack = { nav.popBackStack() },
        notice = notice,
        panel = view.panel,
    )
}

/**
 * Opens the add-on view [resolve] finds in the person's directory; while the list loads, a
 * spinner; when no add-on here draws it, the item on the web ([webPath]), as before P6.
 */
@Composable
fun AddOnViewHost(
    workspace: WorkspaceModel,
    nav: NavController,
    offline: Boolean,
    webPath: String,
    fallbackTag: String,
    /** A web path (not an app's tab or slot): one no page answers says so (gate:route-not-found). */
    pathLink: Boolean = false,
    resolve: (AddOnDirectory) -> AddOnView?,
) {
    val model = workspace.addOns
    LaunchedEffect(Unit) { model.ensureLoaded() }
    val state by model.directory.collectAsStateWithLifecycle()
    val dir = state.items?.firstOrNull()
    val view = remember(dir) { dir?.let(resolve) }
    val context = LocalContext.current
    when {
        view != null -> AddOnContainer(workspace, view, nav)
        dir == null && state.loading -> TabPage("", offline, AddOnTags.VIEW_LOADING, onBack = { nav.popBackStack() }) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        }
        pathLink && sh.liaison.core.routing.RouteNotFound.isUnknownHere(webPath, dir) -> sh.liaison.mobile.help.RouteNotFoundScreen(
            offline = offline,
            onHome = { nav.selectTab(AppTab.HOME) },
            onBack = { nav.popBackStack() },
        )
        else -> NotOnMobileYetScreen(
            title = stringResource(R.string.native_shell_destinationTitle),
            offline = offline,
            testTag = fallbackTag,
            icon = AppIcons.Apps,
            onBack = { nav.popBackStack() },
            onOpenInBrowser = { BrowserPages.open(context, workspace.server.origin + webPath) },
        )
    }
}

/** You > Apps: the person's add-ons with their views (S32), and the App store for admins (Android). */
@Composable
fun AppsIndexScreen(
    state: ListState<AddOnDirectory>,
    offline: Boolean,
    storeRow: Boolean,
    onOpen: (AddOnView) -> Unit,
    onShare: (AddOnView) -> Unit,
    onStore: () -> Unit,
    onRetry: () -> Unit,
    onBack: () -> Unit,
) {
    TabPage(stringResource(R.string.native_addons_appsTitle), offline, AddOnTags.INDEX, onBack = onBack) {
        val dir = state.items?.firstOrNull()
        val entries = remember(dir) { dir?.index().orEmpty() }
        when {
            dir == null && state.loading -> Box(Modifier.fillMaxSize().testTag(AddOnTags.INDEX_LOADING), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            dir == null -> ErrorState(stringResource(R.string.native_addons_appsFailed), onRetry = onRetry, testTag = AddOnTags.INDEX_FAILED)
            else -> LazyColumn(Modifier.fillMaxSize()) {
                item(key = "intro") {
                    Text(
                        stringResource(R.string.native_addons_appsIntro),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(16.dp),
                    )
                }
                if (entries.isEmpty()) {
                    item(key = "empty") {
                        EmptyState(
                            stringResource(R.string.native_addons_appsEmptyTitle),
                            body = stringResource(R.string.native_addons_appsEmptyBody),
                            testTag = AddOnTags.INDEX_EMPTY,
                        )
                    }
                }
                for (entry in entries) {
                    item(key = "app-${entry.app.name}") { AppHeader(entry.app) }
                    items(entry.views, key = { "view-${entry.app.name}-${it.path}" }) { v -> ViewRow(v, onOpen, onShare) }
                }
                if (storeRow) {
                    item(key = "store") {
                        HorizontalDivider()
                        ListRow(
                            stringResource(R.string.native_addons_store_row),
                            leading = { Icon(AppIcons.Apps, contentDescription = null) },
                            onClick = onStore,
                            testTag = AddOnTags.STORE_ROW,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun AppHeader(app: AddOn) {
    Column(Modifier.fillMaxWidth().testTag(AddOnTags.app(app.name))) {
        // The app's identity square (web appSquareColor) beside its name.
        androidx.compose.foundation.layout.Row(
            Modifier.padding(start = 16.dp),
            verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
        ) {
            // The header's text sits 12dp lower than centre (20dp above it, 8dp below).
            sh.liaison.mobile.designsystem.AppGlyph(app.name, AppIcons.Apps, Modifier.padding(top = 12.dp))
            SectionHeader(addOnName(app))
        }
        Text(
            publisherLine(app),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 16.dp).padding(bottom = 4.dp),
        )
    }
}

/** The add-on's name as the web's `appLabel` reads it (the catalog's for a French reader, else the manifest's). */
@Composable
fun addOnName(app: AddOn): String {
    val context = LocalContext.current
    val english = (LocalConfiguration.current.locales[0]?.language ?: "en") == "en"
    return remember(app.name, app.displayName, english) {
        AppNames.addOn(app.name, app.displayName, english) { key -> catalogString(context, key) }
    }
}

/** Who made the app: Liaison, its author, or the workspace itself. */
@Composable
fun publisherLine(app: AddOn): String = when {
    app.byLiaison -> stringResource(R.string.native_addons_byLiaison)
    !app.author.isNullOrBlank() -> stringResource(R.string.native_addons_byAuthor, app.author!!)
    else -> stringResource(R.string.native_addons_byWorkspace)
}

@Composable
private fun ViewRow(view: AddOnView, onOpen: (AddOnView) -> Unit, onShare: (AddOnView) -> Unit) {
    val open = stringResource(R.string.native_addons_openView, view.title)
    ListItem(
        headlineContent = { Text(view.title) },
        supportingContent = { Text(view.path, style = MaterialTheme.typography.bodySmall) },
        trailingContent = {
            IconButton(onClick = { onShare(view) }, modifier = Modifier.testTag(AddOnTags.share(view.path))) {
                Icon(AppIcons.Share, contentDescription = stringResource(R.string.native_addons_shareView, view.title))
            }
        },
        colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surface),
        modifier = Modifier.fillMaxWidth().clickable(onClickLabel = open) { onOpen(view) }.testTag(AddOnTags.view(view.path)),
    )
}

/** The live Apps index over the workspace: opening a view, sharing its App Link, the store row. */
@Composable
fun AppsIndexHost(workspace: WorkspaceModel, nav: NavController, offline: Boolean) {
    val model = workspace.addOns
    val state by model.directory.collectAsStateWithLifecycle()
    var storeRow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        model.load()
        // The store is for the workspace's admins: the permission read answers only them.
        storeRow = try {
            workspace.connection.api.getAppStoreInstallPermission()
            true
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            false
        }
    }
    val context = LocalContext.current
    AppsIndexScreen(
        state = state,
        offline = offline,
        storeRow = storeRow,
        onOpen = { v -> nav.navigate(AddOnViewRoute(v.path, v.title)) },
        onShare = { v ->
            val link = workspace.server.origin + v.path
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link)
            context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        },
        onStore = { nav.navigate(AppStoreRoute) },
        onRetry = model::load,
        onBack = { nav.popBackStack() },
    )
}
