// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.routing.Destination
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.app.MessageRow
import sh.liaison.mobile.app.ProfileSummary
import sh.liaison.mobile.app.ThreadRow
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.onboarding.CloudEmailScreen
import sh.liaison.mobile.onboarding.CodeScreen
import sh.liaison.mobile.onboarding.ConfirmSignInScreen
import sh.liaison.mobile.onboarding.PasswordScreen
import sh.liaison.mobile.onboarding.SelfHostedScreen
import sh.liaison.mobile.onboarding.SignupScreen
import sh.liaison.mobile.onboarding.SignupWaitingScreen
import sh.liaison.mobile.onboarding.TotpScreen
import sh.liaison.mobile.onboarding.WorkspacesScreen
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.ClientUpdateScreen
import sh.liaison.mobile.shell.ConfirmServerScreen
import sh.liaison.mobile.shell.HomeScreen
import sh.liaison.mobile.shell.LocalToday
import sh.liaison.mobile.shell.LockScreen
import sh.liaison.mobile.shell.ServerUpdateScreen
import sh.liaison.mobile.shell.ShellFrame
import sh.liaison.mobile.shell.ThreadsScreen
import sh.liaison.mobile.shell.YouSectionRoute
import sh.liaison.mobile.signin.CloudWorkspace
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.you.YouScreen
import sh.liaison.mobile.you.YouSectionScreen
import sh.liaison.mobile.you.YouState

/**
 * Every P2 screen of the app in light/dark at font scale 1.0 and 2.0, with the kit's
 * semantics contract (tags, TalkBack names, no clipped text). Goldens:
 * src/test/screenshots/app_*. Sample data here is test data, not app copy.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class AppScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }

        val TODAY: java.time.LocalDate = java.time.LocalDate.of(2026, 11, 29)

        val HOME_ROWS = ListState(
            listOf(
                AttentionRow("a2", "Approve the refund for order 1042", "invoicing", "2026-11-28T08:00:00Z", Destination.Approval("ap1")),
                AttentionRow("a1", "Claire mentioned you in Returns", "kernel", "2026-11-28T09:41:00Z", Destination.Thread("t1")),
                AttentionRow("a3", "Ticket 381 is waiting for your answer since Monday", "tickets", "2026-11-24T16:20:00Z", Destination.Home),
            ),
            loading = false,
        )
        val THREAD_ROWS = ListState(
            listOf(
                ThreadRow("t1", "Returns", "The box arrived damaged, can we send a replacement before Friday?", 2, "2026-11-28T09:41:00Z"),
                ThreadRow("t2", "Weekly sales review", "Agenda attached", 0, "2026-11-27T10:00:00Z"),
                ThreadRow("t3", null, "Thanks, done.", 0, "2026-11-20T10:00:00Z"),
            ),
            loading = false,
        )
        val YOU = YouState(
            profile = ProfileSummary("u1", "o1", "Ada Lovelace", "ada@example.com", totpEnabled = true),
            host = "liaison.example.com",
            appLockAvailable = true,
            appLockEnabled = true,
            notificationsEnabled = false,
            appVersion = "2.0.0",
            coreVersion = "0.1.0",
        )
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() = variant.apply()

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) { CompositionLocalProvider(LocalToday provides TODAY) { content() } }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/app_${name}_${variant.id}.png")
    }

    @Test
    fun onboardingCloud() = shot("onboardingCloud", AppTags.CLOUD_EMAIL) {
        CloudEmailScreen(null, false, offersCreate = true, cloudUnreachable = false, onContinue = {}, onSelfHosted = {}, onCreate = {})
    }

    @Test
    fun onboardingCloudUnreachable() = shot("onboardingCloudUnreachable", AppTags.CLOUD_EMAIL) {
        CloudEmailScreen(
            "Liaison Cloud is unreachable. You can still use a self-hosted server.",
            false,
            offersCreate = true,
            cloudUnreachable = true,
            onContinue = {},
            onSelfHosted = {},
            onCreate = {},
        )
    }

    @Test
    fun onboardingSelfHosted() = shot("onboardingSelfHosted", AppTags.SELF_HOSTED) {
        SelfHostedScreen(null, false, onBack = {}, onConnect = {}, onUseCloud = {})
    }

    @Test
    fun signInCode() = shot("signInCode", AppTags.CODE) {
        CodeScreen("ada@example.com", null, false, 0, onBack = {}, onVerify = {}, onResend = {}, onDifferentEmail = {}, onPassword = {})
    }

    @Test
    fun signInPassword() = shot("signInPassword", AppTags.PASSWORD) {
        PasswordScreen("liaison.example.com", "ada@example.com", "That didn't work. Try again.", false, onBack = {}, onSignIn = { _, _ -> }, onUseCode = {})
    }

    @Test
    fun signInTotp() = shot("signInTotp", AppTags.TOTP) {
        TotpScreen(false, null, false, onBack = {}, onVerify = {}, onToggle = {})
    }

    @Test
    fun signInWorkspaces() = shot("signInWorkspaces", AppTags.CLOUD_WORKSPACES) {
        WorkspacesScreen(
            "ada@example.com",
            listOf(CloudWorkspace("acme", "acme.liaison.sh", "Acme Audio"), CloudWorkspace("beta", "beta.liaison.sh", "Beta Studio")),
            false,
            null,
            onBack = {},
            onChoose = {},
        )
    }

    @Test
    fun signInConfirm() = shot("signInConfirm", AppTags.CONFIRM) {
        ConfirmSignInScreen("Acme Audio", "ada@example.com", null, false, onBack = {}, onContinue = {})
    }

    @Test
    fun signup() = shot("signup", AppTags.SIGNUP) { SignupScreen(null, false, onBack = {}, onContinue = { _, _, _ -> }) }

    @Test
    fun signupWaiting() = shot("signupWaiting", AppTags.SIGNUP_WAITING) {
        SignupWaitingScreen("ada@example.com", expired = false, activated = false, resent = true, error = null, busy = false, onResend = {}, onCancel = {}, onStartAgain = {}, onSignIn = {})
    }

    @Test
    fun signupExpired() = shot("signupExpired", AppTags.SIGNUP_WAITING) {
        SignupWaitingScreen("ada@example.com", expired = true, activated = false, resent = false, error = null, busy = false, onResend = {}, onCancel = {}, onStartAgain = {}, onSignIn = {})
    }

    @Test
    fun signupActivated() = shot("signupActivated", AppTags.SIGNUP_WAITING) {
        SignupWaitingScreen("ada@example.com", expired = false, activated = true, resent = false, error = null, busy = false, onResend = {}, onCancel = {}, onStartAgain = {}, onSignIn = {})
    }

    @Test
    fun confirmServer() = shot("confirmServer", AppTags.SERVER_CONFIRM) {
        ConfirmServerScreen("liaison.other-company.org", isLiaisonCloud = false, onConnect = {}, onCancel = {})
    }

    @Test
    fun clientUpdate() = shot("clientUpdate", AppTags.CLIENT_UPDATE) { ClientUpdateScreen(onUpdate = {}) }

    @Test
    fun serverUpdate() = shot("serverUpdate", AppTags.SERVER_UPDATE) { ServerUpdateScreen("liaison.example.com", onBack = {}) }

    @Test
    fun lock() = shot("lock", AppTags.LOCK) { LockScreen(failed = false, onUnlock = {}) }

    @Test
    fun home() = shot("home", AppTags.HOME) {
        ShellFrame(AppTab.HOME, {}) { HomeScreen(HOME_ROWS, offline = false, onOpen = {}, onRetry = {}) }
    }

    @Test
    fun homeOffline() = shot("homeOffline", AppTags.HOME) {
        ShellFrame(AppTab.HOME, {}) { HomeScreen(HOME_ROWS, offline = true, onOpen = {}, onRetry = {}) }
    }

    @Test
    fun threads() = shot("threads", AppTags.THREADS) {
        ShellFrame(AppTab.THREADS, {}) { ThreadsScreen(THREAD_ROWS, null, null, false, onOpen = {}, onRetry = {}, onBack = null) }
    }

    @Test
    fun you() = shot("you", AppTags.YOU) {
        ShellFrame(AppTab.YOU, {}) { YouScreen(YOU, offline = false, onSection = {}, onAppLock = {}, onSignOut = {}) }
    }

    @Test
    fun youSecurity() = shot("youSecurity", AppTags.YOU_SECTION) {
        ShellFrame(AppTab.YOU, {}) { YouSectionScreen(YouSectionRoute.SECURITY, YOU, false, onBack = {}, onAppLock = {}, onOpenSystemSettings = {}) }
    }
}

/** A tablet-width window: the rail and the thread list beside the open thread. */
@RunWith(org.robolectric.RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w1000dp-h700dp-xhdpi")
class AppWideScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun threadsListDetail() {
        KitVariant.Light1.apply()
        RuntimeEnvironment.setQualifiers("w1000dp-h700dp-xhdpi")
        val messages = ListState(
            listOf(
                MessageRow("m1", "Claire Martin", "The box arrived damaged, can we send a replacement before Friday?", "2026-11-28T09:30:00Z"),
                MessageRow("m2", "Ada Lovelace", "Yes, I'll ask the warehouse.", "2026-11-28T09:41:00Z"),
            ),
            loading = false,
        )
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    CompositionLocalProvider(LocalToday provides AppScreenshotTest.TODAY) {
                        ShellFrame(AppTab.THREADS, {}) {
                            ThreadsScreen(AppScreenshotTest.THREAD_ROWS, "t1", messages, false, onOpen = {}, onRetry = {}, onBack = {})
                        }
                    }
                }
            }
        }
        compose.onNodeWithTag(AppTags.threadRow("t2")).assertIsDisplayed()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/app_threadsWide_light_1.0.png")
    }
}
