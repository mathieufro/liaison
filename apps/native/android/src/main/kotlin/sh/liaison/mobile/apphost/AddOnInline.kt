// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.navigation.NavController
import sh.liaison.core.apphost.AddOnView
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel

object AddOnInlineTags {
    fun frame(export: String) = "addons-inline-frame-$export"

    fun failed(export: String) = "addons-inline-failed-$export"
}

/** A frame's navigation when the host has no router at hand: nothing moves. */
private object StayPut : AppHostNavigation {
    override fun navigate(path: String) = Unit
    override fun openTab(type: String, entityId: String, label: String): Boolean = false
    override fun openRecord(app: String, entity: String, id: String) = Unit
    override fun openApprovals() = Unit
    override fun close() = Unit
}

/**
 * An add-on view drawn inline in a native screen (a settings page's custom block, S30): as tall
 * as the frame reports (its `height`), the host's approval dialog over it, its own failure line.
 */
@Composable
fun AddOnInlineFrame(workspace: WorkspaceModel, view: AddOnView, nav: NavController?) {
    val context = LocalContext.current
    val appearance = frameAppearance()
    val locale = LocalConfiguration.current.locales[0]?.language ?: "en"
    val model = workspace.addOns
    val controller = remember(view) {
        model.controller(context, view, appearance, locale, nav?.let { AddOnNavigation(it, workspace, view.app.name) } ?: StayPut)
    }
    FollowAppearance(controller, appearance)
    DisposableEffect(controller) { onDispose { controller.close() } }
    val phase by controller.phase.collectAsState()
    val height by controller.height.collectAsState()
    val decision by controller.decision.collectAsState()
    val pool = model.pool(context)
    when (phase) {
        AppHostPhase.FAILED, AppHostPhase.MISSING_EXPORT, AppHostPhase.WEBVIEW_OUTDATED -> Text(
            stringResource(if (phase == AppHostPhase.WEBVIEW_OUTDATED) R.string.native_appHost_webViewTitle else R.string.native_appHost_loadFailedTitle),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag(AddOnInlineTags.failed(view.exportName)),
        )
        else -> key(controller) {
            InlineFrameBox(pool, height, phase == AppHostPhase.LOADING, AddOnInlineTags.frame(view.exportName), controller::start)
        }
    }
    decision?.let { d -> key(d.fingerprint) { DecisionDialog(d, controller::decide, controller.msUntilArmed()) } }
}

/**
 * The inline frame's box: as tall as the frame reports (48 dp until it does), inset like the
 * section text around it, its web view filling it through [FrameWebView]. A web view left at the
 * interop's wrap-content size lays the host page out 0 tall, so the `height: 100%` frame inside
 * never painted: every settings block drawn by an add-on stayed blank (walk finding P8-F50, the
 * inline twin of P8-F8).
 */
@Composable
internal fun InlineFrameBox(pool: WebViewPool, height: Double, loading: Boolean, tag: String, start: (android.webkit.WebView) -> Unit) {
    Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp).height(height.coerceIn(48.0, 4000.0).dp).testTag(tag)) {
        FrameWebView(pool, start)
        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
    }
}
