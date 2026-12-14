// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import sh.liaison.core.CoreInfo
import sh.liaison.core.routing.RouteResult
import sh.liaison.mobile.app.AppModel
import sh.liaison.mobile.app.AppPhase
import sh.liaison.mobile.app.AppUiState
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.LocalAppLocked
import sh.liaison.mobile.designsystem.LiaisonHaptics
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.onboarding.OnboardingHost
import sh.liaison.mobile.push.PushPermissionGate
import sh.liaison.mobile.shell.ClientUpdateScreen
import sh.liaison.mobile.shell.ConfirmServerScreen
import sh.liaison.mobile.shell.LockScreen
import sh.liaison.mobile.shell.MainShell
import sh.liaison.mobile.shell.OrgSuspendedScreen
import sh.liaison.mobile.shell.ServerUpdateScreen
import sh.liaison.mobile.shell.ShellActions
import sh.liaison.mobile.app.GatedAction
import sh.liaison.mobile.shell.StartingScreen
import sh.liaison.mobile.signin.SignInFlow
import sh.liaison.mobile.you.DeletionDoneDialog
import sh.liaison.mobile.you.YouExtras
import sh.liaison.mobile.you.YouState

/** What the app asks of the device: the lock prompt, settings pages, the store page. */
interface AppPlatform {
    val appVersion: String

    /** A biometric or the screen lock can be asked for on this device. */
    fun appLockAvailable(): Boolean

    /** Asks for the biometric or the screen lock. */
    fun authenticate(onResult: (UnlockResult) -> Unit)

    /** Asks for the biometric or the screen lock right before [action] is sent, whatever the app lock setting. */
    fun authenticateAction(action: GatedAction, onResult: (UnlockResult) -> Unit) = authenticate(onResult)

    fun notificationsEnabled(): Boolean

    /** The system notification prompt (Android 13+); [onResult] true when allowed. */
    fun requestNotificationPermission(onResult: (Boolean) -> Unit) = onResult(notificationsEnabled())

    /** The system page for [section] (`notifications`, `language`). */
    fun openSystemSettings(section: String)

    /** This app's store page (the update screen). */
    fun openStore()

    /** A page of a workspace in the browser (an invitation's join page), never back in this app. */
    fun openWebPage(url: String)
}

/** What a lock prompt came to. */
enum class UnlockResult {
    PASSED,

    /** Cancelled, wrong, or the sensor is busy for now: the lock stays. */
    FAILED,

    /** The device has no screen lock (removed since): nothing can ever be asked. */
    NO_SCREEN_LOCK,
}

/**
 * The whole app: confirm, update screens, onboarding, or the tabs, and over all of them
 * the app lock (S19, P2A-11). The lock is drawn ON TOP of the content, which stays
 * composed (the tabs keep their back stacks), is hidden from TalkBack and gets no touch;
 * dialogs hide while it is up ([LocalAppLocked]), and the keyboard closes.
 */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun LiaisonApp(app: AppModel, platform: AppPlatform) {
    // The gated session actions ask this activity's prompt, and only while it shows.
    DisposableEffect(platform) {
        app.deviceAuth.attach(platform)
        onDispose { app.deviceAuth.detach(platform) }
    }
    val ui by app.state.collectAsStateWithLifecycle()
    val workspace by app.workspace.collectAsStateWithLifecycle()
    val signIn by app.signIn.collectAsStateWithLifecycle()
    val navigation by app.navigation.collectAsStateWithLifecycle()
    val pushPrompt by app.pushPermission.state.collectAsStateWithLifecycle()
    val deletionNotice by app.deletionNotice.collectAsStateWithLifecycle()
    LaunchedEffect(pushPrompt) {
        // Due only after a sign-in, with Home calm on screen (PushPermissionGate).
        if (pushPrompt == PushPermissionGate.State.DUE) platform.requestNotificationPermission(app::pushPermissionAnswered)
    }
    LiaisonHaptics.Install()
    LiaisonTheme {
        Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.semantics { testTagsAsResourceId = true }) {
            val focus = LocalFocusManager.current
            val keyboard = LocalSoftwareKeyboardController.current
            LaunchedEffect(ui.locked) {
                if (ui.locked) {
                    focus.clearFocus(force = true)
                    keyboard?.hide()
                }
            }
            CompositionLocalProvider(LocalAppLocked provides ui.locked) {
                Box(Modifier.fillMaxSize()) {
                    Box(Modifier.fillMaxSize().then(if (ui.locked) Modifier.clearAndSetSemantics {} else Modifier)) {
                        AppContent(app, platform, ui, workspace, signIn, navigation)
                        deletionNotice?.let { DeletionDoneDialog(it, app::dismissDeletionNotice) }
                    }
                    if (ui.locked) {
                        var failed by remember { mutableStateOf(false) }
                        val unlock = {
                            app.authenticationStarted()
                            platform.authenticate { result ->
                                app.authenticationEnded()
                                when (result) {
                                    UnlockResult.PASSED -> app.unlocked()
                                    UnlockResult.NO_SCREEN_LOCK -> app.lockUnusable()
                                    UnlockResult.FAILED -> failed = true
                                }
                            }
                        }
                        LaunchedEffect(Unit) { unlock() }
                        LockScreen(failed, unlock)
                    }
                }
            }
        }
    }
}

@Composable
private fun AppContent(
    app: AppModel,
    platform: AppPlatform,
    ui: AppUiState,
    workspace: WorkspaceModel?,
    signIn: SignInFlow?,
    navigation: RouteResult.Open?,
) {
    val confirm = ui.confirm
    // Each server's tabs keep their screens (back stacks included) while a confirm screen or
    // a sign-in opened from You is up, so Cancel or back returns where the person was.
    val shells = androidx.compose.runtime.saveable.rememberSaveableStateHolder()
    // Read again each time the app comes back to the front: a screen lock or the notification
    // permission set in the system settings shows at once, not after a restart (P2W-15).
    var lockAvailable by remember { mutableStateOf(platform.appLockAvailable()) }
    var notificationsOn by remember { mutableStateOf(platform.notificationsEnabled()) }
    androidx.lifecycle.compose.LifecycleResumeEffect(platform) {
        lockAvailable = platform.appLockAvailable()
        notificationsOn = platform.notificationsEnabled()
        onPauseOrDispose {}
    }
    when {
        confirm != null -> ConfirmServerScreen(confirm.target.label, confirm.isLiaisonCloud, app::confirmSwitch, app::cancelSwitch)
        else -> when (val phase = ui.phase) {
            AppPhase.Starting -> StartingScreen()
            AppPhase.Onboarding -> {
                // A sign-in opened from You > Servers: back returns to the tabs.
                val canReturn = app.serverEntries().any { it.signedIn }
                BackHandler(enabled = canReturn) { app.returnFromSignIn() }
                signIn?.let { OnboardingHost(it, onExit = if (canReturn) ({ app.returnFromSignIn() }) else null) } ?: StartingScreen()
            }
            is AppPhase.ClientUpdateRequired -> ClientUpdateScreen(platform::openStore)
            is AppPhase.ServerUpdateRequired -> ServerUpdateScreen(phase.host, onBack = app::backToSignIn)
            is AppPhase.SecondFactorRequired -> sh.liaison.mobile.you.SecondFactorGateScreen(
                api = app.secondFactorApi(phase.server),
                onDone = { app.secondFactorDone(phase.server) },
                onSignOut = { app.leaveSecondFactorGate(phase.server) },
            )
            is AppPhase.OrgSuspended -> {
                val uri = androidx.compose.ui.platform.LocalUriHandler.current
                OrgSuspendedScreen(
                contact = phase.contact,
                adminUntil = phase.adminUntil?.let { sh.liaison.mobile.shell.longDate(it) },
                onContact = { runCatching { uri.openUri("mailto:$it") } },
                onRetry = app::retrySuspended,
                onSignOut = app::signOut,
                )
            }
            is AppPhase.Signed -> {
                val ws = workspace ?: return StartingScreen()
                val profile by ws.profile.collectAsStateWithLifecycle()
                val desk by app.desk.collectAsStateWithLifecycle()
                androidx.compose.runtime.LaunchedEffect(ws) { ws.callsHere.load() }
                val callsAdmin by ws.callsHere.admin.collectAsStateWithLifecycle()
                var adminSections by androidx.compose.runtime.remember(ws) { androidx.compose.runtime.mutableStateOf(false) }
                androidx.compose.runtime.LaunchedEffect(ws) {
                    adminSections = sh.liaison.core.admin.AdminSection.visible(runCatching { ws.connection.api.grantedScopes() }.getOrDefault(emptyList())).isNotEmpty()
                }
                androidx.compose.runtime.CompositionLocalProvider(
                    sh.liaison.mobile.agent.LocalAgentDesk provides desk,
                    sh.liaison.mobile.designsystem.LocalUnreachableWorkspace provides ui.unreachableHost?.let {
                        sh.liaison.mobile.designsystem.UnreachableWorkspace(it, app::retryServer)
                    },
                ) {
                shells.SaveableStateProvider("${phase.server.origin}#${ui.shellSession}") {
                MainShell(
                    workspace = ws,
                    offline = ui.offline,
                    navigation = navigation,
                    onNavigationHandled = app::consumeNavigation,
                    onScreenShows = app::screenShows,
                    you = YouState(
                        profile = profile,
                        host = ws.server.label,
                        appLockAvailable = lockAvailable,
                        appLockEnabled = ui.appLockEnabled,
                        notificationsEnabled = notificationsOn,
                        appVersion = platform.appVersion,
                        coreVersion = CoreInfo.version(),
                        extras = YouExtras(
                            servers = app.serverEntries(),
                            onSwitchServer = app::switchServer,
                            onAddServer = app::addServer,
                            newDeletion = app::newDeletion,
                            onOpenUrl = platform::openWebPage,
                            callsSettings = callsAdmin && ws.calls != null,
                            adminSections = adminSections,
                            api = ws.connection.api,
                            origin = ws.server.origin,
                        ),
                    ),
                    actions = ShellActions(
                        onAppLock = { on ->
                            // On only after a passed prompt (charter: never on without an unlock).
                            if (on) {
                                app.authenticationStarted()
                                platform.authenticate { result ->
                                    app.authenticationEnded()
                                    if (result == UnlockResult.PASSED) app.setAppLock(true)
                                }
                            } else {
                                app.setAppLock(false)
                            }
                        },
                        onSignOut = app::signOut,
                        onOpenSystemSettings = platform::openSystemSettings,
                        onOpenWebPage = platform::openWebPage,
                    ),
                )
                }
                }
            }
        }
    }
}
