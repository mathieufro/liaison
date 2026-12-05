// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import android.app.Activity
import android.view.WindowManager
import androidx.biometric.BiometricManager
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.mobile.AppPlatform
import sh.liaison.mobile.FakeAppLock
import sh.liaison.mobile.LiaisonApp
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.UnlockResult
import sh.liaison.mobile.designsystem.KitTags
import sh.liaison.mobile.eventually
import sh.liaison.mobile.platform.applyLockPrivacy
import sh.liaison.mobile.platform.unlockDecision
import sh.liaison.mobile.signInWithPassword
import sh.liaison.mobile.ui.AppTags

/** A device whose lock prompt answers what the test says. */
class FakePlatform : AppPlatform {
    @Volatile var answer = UnlockResult.FAILED
    @Volatile var prompts = 0
    /** Whether the device has a screen lock or biometric (it can change while the app is away). */
    @Volatile var lockAvailable = true
    override val appVersion = "2.0.0"

    override fun appLockAvailable() = lockAvailable

    override fun authenticate(onResult: (UnlockResult) -> Unit) {
        prompts++
        onResult(answer)
    }

    override fun notificationsEnabled() = true

    override fun openSystemSettings(section: String) = Unit

    override fun openStore() = Unit

    val webPages = java.util.concurrent.CopyOnWriteArrayList<String>()

    override fun openWebPage(url: String) {
        webPages += url
    }
}

/** The app lock covers every surface, dialogs included, and keeps what was under it (S19, P2A-11). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36])
class LockUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val lock = FakeAppLock(initial = false)
    private val world = TestWorld(appLock = lock)
    private val platform = FakePlatform()

    @After
    fun tearDown() = world.close()

    /** The sign-out dialog (its own window: Robolectric does not report it as displayed). */
    private fun dialogShown() = compose.onAllNodesWithTag(AppTags.SIGN_OUT_CONFIRM, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()

    @Test
    fun theLockCoversAnOpenDialogAndTheTabsAndUnlockingBringsBothBack() {
        world.onModel { world.app.onForeground() }
        world.signInWithPassword()
        compose.setContent { LiaisonApp(world.app, platform) }
        compose.onNodeWithTag(AppTags.tab("you")).performClick()
        // Below the fold on the test screen: a click at its centre would land outside the list.
        compose.onNodeWithTag(AppTags.YOU_SIGN_OUT).performScrollTo().performClick()
        compose.waitUntil(5_000) { dialogShown() }

        world.onModel { lock.setEnabled(true) }
        world.onModel { world.app.onBackground() }
        compose.waitUntil(5_000) { world.app.state.value.locked }
        compose.waitForIdle()
        compose.onNodeWithTag(AppTags.LOCK).assertIsDisplayed()
        assertFalse("the dialog hides under the lock", dialogShown())
        // Under the lock nothing is reachable, by touch or by TalkBack.
        compose.onNodeWithTag(AppTags.YOU).assertDoesNotExist()
        assertTrue("the lock asked at once", platform.prompts >= 1)

        platform.answer = UnlockResult.PASSED
        compose.onNodeWithTag(KitTags.EMPTY_STATE_ACTION).performClick()
        compose.waitUntil(5_000) { !world.app.state.value.locked }
        compose.onNodeWithTag(AppTags.LOCK).assertDoesNotExist()
        compose.onNodeWithTag(AppTags.YOU).assertIsDisplayed()
        compose.waitUntil(5_000) { dialogShown() }
    }

    @Test
    fun aDeviceThatLostItsScreenLockIsLetInAndTheLockGoesOff() {
        world.onModel { lock.setEnabled(true) }
        world.onModel { world.app.onForeground() }
        world.onModel { world.app.onBackground() }
        platform.answer = UnlockResult.NO_SCREEN_LOCK
        compose.setContent { LiaisonApp(world.app, platform) }
        eventually { !world.app.state.value.locked }
        assertFalse(lock.enabled.value)
    }

    @Test
    fun onlyADeviceThatCanNeverBeAskedPassesWithoutAPrompt() {
        assertEquals(null, unlockDecision(BiometricManager.BIOMETRIC_SUCCESS))
        assertEquals(UnlockResult.NO_SCREEN_LOCK, unlockDecision(BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED))
        assertEquals(UnlockResult.NO_SCREEN_LOCK, unlockDecision(BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE))
        assertEquals(UnlockResult.FAILED, unlockDecision(BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE))
        assertEquals(UnlockResult.FAILED, unlockDecision(BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED))
        assertEquals(UnlockResult.FAILED, unlockDecision(BiometricManager.BIOMETRIC_STATUS_UNKNOWN))
    }

    @Test
    @Config(sdk = [32])
    fun belowAndroid13TheLockedWindowIsSecureSoTheRecentsCardIsBlank() {
        val activity = Robolectric.buildActivity(Activity::class.java).create().get()
        applyLockPrivacy(activity, lockOn = true)
        assertTrue(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
        applyLockPrivacy(activity, lockOn = false)
        assertFalse(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
    }

    @Test
    fun fromAndroid13TheRecentsScreenshotIsOffInsteadOfASecureWindow() {
        val activity = Robolectric.buildActivity(Activity::class.java).create().get()
        applyLockPrivacy(activity, lockOn = true)
        assertFalse(activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE != 0)
    }

    @Test
    fun everyDialogSheetOrPopupGoesThroughTheLockAwareWrapper() {
        val wrapper = "LiaisonDialog.kt"
        val bare = Regex("""\b(AlertDialog|BasicAlertDialog|Dialog|ModalBottomSheet|Popup|DropdownMenu|ExposedDropdownMenuBox)\s*\(""")
        val offenders = File("src/main/kotlin").walkTopDown().filter { it.isFile && it.extension == "kt" && it.name != wrapper }
            .flatMap { f -> f.readLines().mapIndexedNotNull { i, line -> if (bare.containsMatchIn(line) && !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*")) "${f.name}:${i + 1}" else null } }
            .toList()
        assertEquals("a dialog would draw above the app lock", emptyList<String>(), offenders)
    }
}
