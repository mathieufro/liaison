// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import android.view.ViewGroup
import android.webkit.WebView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay
import sh.liaison.core.apphost.ApprovalConfirmGate
import sh.liaison.core.apphost.ApprovalPrompt
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.ToastHost
import sh.liaison.mobile.ui.AppIcons
import sh.liaison.mobile.ui.AppTags

object AppHostTags {
    const val SCREEN = "apphost-screen"
    const val DISCUSSION = "apphost-discussion"
    const val FRAME = "apphost-frame"
    const val LOADING = "apphost-loading"
    const val FAILED = "apphost-failed"
    const val MISSING = "apphost-missing-export"
    const val EMPTY = "apphost-empty"
    const val WEBVIEW = "apphost-webview-outdated"
    const val DECISION = "apphost-decision"
    const val DECISION_CONFIRM = "apphost-decision-confirm"
    const val DECISION_CANCEL = "apphost-decision-cancel"
    const val CONFIRM = "apphost-confirm"
    const val CONFIRM_OK = "apphost-confirm-ok"
    const val CONFIRM_CANCEL = "apphost-confirm-cancel"
}

/**
 * The chrome around one add-on view: the native title (the tab label), back, the frame, and the
 * host's own states: loading, the error view with Retry (no `ready` within 10 s), the
 * missing-view notice, "Update Android System WebView", and the host-drawn approval dialog.
 * [frame] draws the web view; null in previews and screenshot tests.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppHostScreen(
    title: String,
    phase: AppHostPhase,
    decision: ApprovalPrompt?,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
    /** The person tapped Confirm (true) or Cancel on the dialog drawn for a fingerprint. */
    onDecide: (fingerprint: String, confirm: Boolean) -> Unit = { _, _ -> },
    /** How long the confirm button stays inert after the dialog appears (ms). */
    armDelayMs: Long = ApprovalConfirmGate.ARM_DELAY_MS,
    snackbar: SnackbarHostState = remember { SnackbarHostState() },
    /** A calm line above the frame (the app needs a newer Liaison, S30), or null. */
    notice: (@Composable () -> Unit)? = null,
    /** The frame's own `confirm` dialog, or null; [onConfirm] gets the person's answer. */
    confirmation: HostConfirmPrompt? = null,
    onConfirm: (Boolean) -> Unit = {},
    /** The view drew nothing once it settled (a slot panel with nothing for this record). */
    empty: Boolean = false,
    frame: (@Composable () -> Unit)? = null,
    /** The record's discussion the frame shows (a discussion anchor): the bar's Discussion action. */
    onDiscussion: (() -> Unit)? = null,
) {
    Scaffold(
        modifier = modifier.testTag(AppHostTags.SCREEN),
        topBar = {
            TopAppBar(
                title = { Text(title, maxLines = 1) },
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.testTag(AppTags.BACK)) {
                        Icon(AppIcons.ArrowBack, contentDescription = stringResource(R.string.kernel_back))
                    }
                },
                actions = {
                    if (onDiscussion != null) {
                        androidx.compose.material3.TextButton(onClick = onDiscussion, modifier = Modifier.testTag(AppHostTags.DISCUSSION)) {
                            Text(stringResource(R.string.native_discussion_open))
                        }
                    }
                },
            )
        },
        snackbarHost = { ToastHost(snackbar) },
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets)) {
        notice?.invoke()
        Box(Modifier.fillMaxSize()) {
            // The frame stays composed while loading so its web view can start; it shows once ready.
            if (frame != null && (phase == AppHostPhase.LOADING || phase == AppHostPhase.SHOWN)) {
                Box(Modifier.fillMaxSize().testTag(AppHostTags.FRAME)) { frame() }
            }
            when (phase) {
                AppHostPhase.LOADING -> Box(Modifier.fillMaxSize().testTag(AppHostTags.LOADING), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
                // The view drew nothing: say so, calmly, over the blank page.
                AppHostPhase.SHOWN -> if (empty) {
                    EmptyState(
                        title = stringResource(R.string.native_appHost_emptyTitle),
                        body = stringResource(R.string.native_appHost_emptyBody),
                        icon = LiaisonIcons.Inbox,
                        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background),
                        testTag = AppHostTags.EMPTY,
                    )
                }
                AppHostPhase.FAILED -> ErrorState(
                    title = stringResource(R.string.native_appHost_loadFailedTitle),
                    body = stringResource(R.string.native_appHost_loadFailedBody),
                    onRetry = onRetry,
                    modifier = Modifier.fillMaxSize(),
                    testTag = AppHostTags.FAILED,
                )
                AppHostPhase.MISSING_EXPORT -> EmptyState(
                    title = stringResource(R.string.native_appHost_missingExportTitle),
                    body = stringResource(R.string.native_appHost_missingExportBody),
                    icon = LiaisonIcons.Inbox,
                    modifier = Modifier.fillMaxSize(),
                    testTag = AppHostTags.MISSING,
                )
                AppHostPhase.WEBVIEW_OUTDATED -> EmptyState(
                    title = stringResource(R.string.native_appHost_webViewTitle),
                    body = stringResource(R.string.native_appHost_webViewBody),
                    icon = LiaisonIcons.Inbox,
                    modifier = Modifier.fillMaxSize(),
                    testTag = AppHostTags.WEBVIEW,
                )
            }
        }
        }
    }
    if (confirmation != null) ConfirmDialog(confirmation, onConfirm)
    if (decision != null) {
        // Keyed by what it shows: other content is another dialog, never this one redrawn.
        key(decision.fingerprint) { DecisionDialog(decision, onDecide, armDelayMs) }
    }
}

/**
 * The host's own approve / deny confirm: the frame's button only asks, the person decides here.
 * Which app asks comes first (its text is capped by the core, so it is always on screen), and
 * Confirm stays inert for the first half second (the core's gate refuses an earlier tap too).
 */
@Composable
internal fun DecisionDialog(decision: ApprovalPrompt, onDecide: (String, Boolean) -> Unit, armDelayMs: Long) {
    var armed by remember { mutableStateOf(armDelayMs <= 0) }
    LaunchedEffect(Unit) {
        if (!armed) {
            delay(armDelayMs)
            armed = true
        }
    }
    LiaisonAlertDialog(
        onDismissRequest = { onDecide(decision.fingerprint, false) },
        modifier = Modifier.testTag(AppHostTags.DECISION),
        title = { Text(stringResource(if (decision.approve) R.string.native_appHost_approveTitle else R.string.native_appHost_denyTitle)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(stringResource(R.string.native_appHost_decisionAskedBy, decision.app))
                Spacer(Modifier.height(8.dp))
                Text(decision.title)
                for (line in decision.lines) Text(line)
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onDecide(decision.fingerprint, true) },
                enabled = armed,
                modifier = Modifier.testTag(AppHostTags.DECISION_CONFIRM),
            ) {
                Text(stringResource(if (decision.approve) R.string.native_appHost_approve else R.string.native_appHost_deny))
            }
        },
        dismissButton = {
            TextButton(onClick = { onDecide(decision.fingerprint, false) }, modifier = Modifier.testTag(AppHostTags.DECISION_CANCEL)) {
                Text(stringResource(R.string.native_appHost_cancel))
            }
        },
    )
}

/** The frame's `confirm`: the host draws it and names the app (web modules/shell/app-confirm.tsx). */
@Composable
internal fun ConfirmDialog(prompt: HostConfirmPrompt, onConfirm: (Boolean) -> Unit) {
    LiaisonAlertDialog(
        onDismissRequest = { onConfirm(false) },
        modifier = Modifier.testTag(AppHostTags.CONFIRM),
        title = { Text(stringResource(R.string.app_frame_confirm_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(prompt.message)
                Spacer(Modifier.height(8.dp))
                Text(stringResource(R.string.app_frame_confirm_askedBy, prompt.app), style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(true) },
                modifier = Modifier.testTag(AppHostTags.CONFIRM_OK),
                colors = if (prompt.destructive) ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error) else ButtonDefaults.textButtonColors(),
            ) {
                Text(prompt.confirmLabel ?: stringResource(R.string.app_frame_confirm_ok))
            }
        },
        dismissButton = {
            TextButton(onClick = { onConfirm(false) }, modifier = Modifier.testTag(AppHostTags.CONFIRM_CANCEL)) {
                Text(stringResource(R.string.app_frame_confirm_cancel))
            }
        },
    )
}

/**
 * The live container: takes a fresh view from [pool] for each attempt, runs [controller] in it,
 * and gives the view back (destroyed) when the attempt or the screen ends.
 */
@Composable
fun AppHostRoute(
    title: String,
    controller: AppHostController,
    pool: WebViewPool,
    onBack: () -> Unit,
    notice: (@Composable () -> Unit)? = null,
    /** A slot panel: the frame keeps the side margins the web's host card gives it. */
    panel: Boolean = false,
) {
    val phase by controller.phase.collectAsState()
    val decision by controller.decision.collectAsState()
    val confirmation by controller.confirmation.collectAsState()
    val frameTitle by controller.title.collectAsState()
    val discussion by controller.discussion.collectAsState()
    val empty by controller.empty.collectAsState()
    val snackbar = remember { SnackbarHostState() }
    val fileFailed = stringResource(R.string.native_appHost_fileFailed)
    var attempt by remember(controller) { mutableIntStateOf(0) }
    LaunchedEffect(controller) {
        controller.toasts.collect { (message, _) ->
            snackbar.showSnackbar(if (message == AppHostController.FILE_FAILED) fileFailed else message)
        }
    }
    DisposableEffect(controller) { onDispose { controller.close() } }
    AppHostScreen(
        title = frameTitle ?: title,
        phase = phase,
        decision = decision,
        onBack = onBack,
        onRetry = {
            controller.prepareRetry()
            attempt++
        },
        onDecide = controller::decide,
        armDelayMs = controller.msUntilArmed(),
        snackbar = snackbar,
        notice = notice,
        confirmation = confirmation,
        onConfirm = controller::answerConfirm,
        empty = empty,
        frame = {
            key(attempt) {
                Box(if (panel) Modifier.fillMaxSize().padding(horizontal = 16.dp) else Modifier.fillMaxSize()) { FrameWebView(pool, controller::start) }
            }
        },
        onDiscussion = if (discussion != null) controller::openDiscussion else null,
    )
}

/**
 * The frame's web view, filling the page. Left to the view interop's default (wrap content), the
 * web view lays its page out 0 tall: the host page's `height: 100%` frame was 0px, and a
 * full-height add-on view (a page header over a scrolling list) never painted (walk finding
 * P8-F8, Ads > Campaigns). Match-parent layout params and an exact size give the page the
 * view's height.
 */
@Composable
internal fun FrameWebView(pool: WebViewPool, start: (WebView) -> Unit) {
    AndroidView(
        factory = { screen ->
            pool.acquire(screen).also { view ->
                view.layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                start(view)
            }
        },
        modifier = Modifier.fillMaxSize(),
        onRelease = pool::release,
    )
}
