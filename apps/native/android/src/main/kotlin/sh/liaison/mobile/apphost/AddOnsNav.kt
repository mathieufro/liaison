// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import sh.liaison.core.apphost.AddOnSlotCard
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.ui.AppTags

/** The add-on surfaces (T6.3): views by link, slot contributions, the Apps index, the store. */
fun NavGraphBuilder.addOnsGraph(nav: NavController, workspace: WorkspaceModel, offline: () -> Boolean) {
    composable<AddOnViewRoute> { e ->
        val r = e.toRoute<AddOnViewRoute>()
        AddOnViewHost(workspace, nav, offline(), webPath = r.path, fallbackTag = "${AppTags.ELSEWHERE}.app", pathLink = r.app == null) { dir ->
            if (r.app != null && r.tabType != null) dir.tab(r.app, r.tabType, r.entityId.orEmpty(), r.title) else dir.resolve(r.path)?.let { v -> r.title?.let { v.copy(title = it) } ?: v }
        }
    }
    composable<AddOnSlotRoute> { e ->
        val r = e.toRoute<AddOnSlotRoute>()
        AddOnViewHost(workspace, nav, offline(), webPath = "/${r.app}", fallbackTag = "${AppTags.ELSEWHERE}.slot") { dir ->
            val app = dir.addOn(r.app)?.takeIf { it.drawable } ?: return@AddOnViewHost null
            val card = AddOnSlotCard(app, r.component, r.label, null, r.component)
            dir.slotView(card, r.entityId, r.hostKey?.let { mapOf(it to r.entityId) }.orEmpty(), r.panelProps)
        }
    }
    composable<AppsIndexRoute> { AppsIndexHost(workspace, nav, offline()) }
    composable<AppStoreRoute> { AppStoreHost(workspace.connection.api, offline(), onBack = { nav.popBackStack() }) }
}

/** The add-ons with a settings page, for You > App settings (empty until the list loads). */
@androidx.compose.runtime.Composable
fun rememberAddOnsWithSettings(workspace: WorkspaceModel): List<sh.liaison.core.apphost.AddOn> {
    val state by workspace.addOns.directory.collectAsStateWithLifecycle()
    androidx.compose.runtime.LaunchedEffect(Unit) { workspace.addOns.ensureLoaded() }
    return remember(state.items) { state.items?.firstOrNull()?.withSettings(except = sh.liaison.mobile.appsettings.SETTINGS_APPS).orEmpty() }
}
