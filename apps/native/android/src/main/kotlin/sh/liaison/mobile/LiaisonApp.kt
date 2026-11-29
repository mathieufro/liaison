// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import sh.liaison.core.CoreInfo
import sh.liaison.mobile.app.AppModel
import sh.liaison.mobile.app.AppPhase
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.onboarding.OnboardingHost
import sh.liaison.mobile.push.PushPermissionGate
import sh.liaison.mobile.shell.ClientUpdateScreen
import sh.liaison.mobile.shell.ConfirmServerScreen
import sh.liaison.mobile.shell.LockScreen
import sh.liaison.mobile.shell.MainShell
import sh.liaison.mobile.shell.ServerUpdateScreen
import sh.liaison.mobile.shell.ShellActions
import sh.liaison.mobile.shell.StartingScreen
import sh.liaison.mobile.you.YouState

/** What the app asks of the device: the lock prompt, settings pages, the store page. */
interface AppPlatform {
    val appVersion: String

    /** A biometric or the screen lock can be asked for on this device. */
    fun appLockAvailable(): Boolean

    /** Asks for the biometric or the screen lock; [onResult] true when it passed. */
    fun authenticate(onResult: (Boolean) -> Unit)

    fun notificationsEnabled(): Boolean

    /** The system notification prompt (Android 13+); [onResult] true when allowed. */
    fun requestNotificationPermission(onResult: (Boolean) -> Unit) = onResult(notificationsEnabled())

    /** The system page for [section] (`notifications`, `language`). */
    fun openSystemSettings(section: String)

    /** This app's store page (the update screen). */
    fun openStore()
}

/** The whole app: lock, confirm, update screens, onboarding, or the tabs. */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
fun LiaisonApp(app: AppModel, platform: AppPlatform) {
    val ui by app.state.collectAsStateWithLifecycle()
    val workspace by app.workspace.collectAsStateWithLifecycle()
    val signIn by app.signIn.collectAsStateWithLifecycle()
    val navigation by app.navigation.collectAsStateWithLifecycle()
    val pushPrompt by app.pushPermission.state.collectAsStateWithLifecycle()
    LaunchedEffect(pushPrompt) {
        // Due only after a sign-in, with Home calm on screen (PushPermissionGate).
        if (pushPrompt == PushPermissionGate.State.DUE) platform.requestNotificationPermission(app::pushPermissionAnswered)
    }
    LiaisonTheme {
        Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.semantics { testTagsAsResourceId = true }) {
            val confirm = ui.confirm
            when {
                ui.locked -> {
                    var failed by remember { mutableStateOf(false) }
                    val unlock = {
                        platform.authenticate { ok -> if (ok) app.unlocked() else failed = true }
                    }
                    LaunchedEffect(Unit) { unlock() }
                    LockScreen(failed, unlock)
                }
                confirm != null -> ConfirmServerScreen(confirm.target.host, confirm.isLiaisonCloud, app::confirmSwitch, app::cancelSwitch)
                else -> when (val phase = ui.phase) {
                    AppPhase.Starting -> StartingScreen()
                    AppPhase.Onboarding -> signIn?.let { OnboardingHost(it) } ?: StartingScreen()
                    is AppPhase.ClientUpdateRequired -> ClientUpdateScreen(platform::openStore)
                    is AppPhase.ServerUpdateRequired -> ServerUpdateScreen(phase.host, onBack = app::backToSignIn)
                    is AppPhase.Signed -> {
                        val ws = workspace ?: return@Surface StartingScreen()
                        val profile by ws.profile.collectAsStateWithLifecycle()
                        MainShell(
                            workspace = ws,
                            offline = ui.offline,
                            navigation = navigation,
                            onNavigationHandled = app::consumeNavigation,
                            onScreenShows = app::screenShows,
                            you = YouState(
                                profile = profile,
                                host = ws.server.host,
                                appLockAvailable = platform.appLockAvailable(),
                                appLockEnabled = ui.appLockEnabled,
                                notificationsEnabled = platform.notificationsEnabled(),
                                appVersion = platform.appVersion,
                                coreVersion = CoreInfo.version(),
                            ),
                            actions = ShellActions(
                                onAppLock = { on ->
                                    // On only after a passed prompt (charter: never on without an unlock).
                                    if (on) platform.authenticate { ok -> if (ok) app.setAppLock(true) } else app.setAppLock(false)
                                },
                                onSignOut = app::signOut,
                                onOpenSystemSettings = platform::openSystemSettings,
                            ),
                        )
                    }
                }
            }
        }
    }
}
