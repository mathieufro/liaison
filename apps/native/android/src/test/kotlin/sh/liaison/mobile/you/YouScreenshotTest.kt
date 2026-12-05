// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.you

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.auth.AccountDeletion
import sh.liaison.mobile.app.ProfileSummary
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.shell.AppTab
import sh.liaison.mobile.shell.ShellFrame
import sh.liaison.mobile.ui.AppTags

/** The T2.9 You screens in light/dark at font scale 1.0 and 2.0. Goldens: src/test/screenshots/you_*. */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class YouScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }

        val YOU = YouState(
            profile = ProfileSummary("u1", "o1", "Ada Lovelace", "ada@example.com", totpEnabled = true),
            host = "acme.liaison.sh",
            appLockAvailable = true,
            appLockEnabled = true,
            notificationsEnabled = true,
            appVersion = "2.0.0",
            coreVersion = "0.1.0",
            extras = YouExtras(
                servers = listOf(
                    ServerEntry("https://acme.liaison.sh", "acme.liaison.sh", current = true),
                    ServerEntry("https://liaison.example.com", "liaison.example.com", current = false),
                    ServerEntry("https://old.example.org", "old.example.org", current = false, signedIn = false),
                ),
            ),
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
                    Box(Modifier.fillMaxSize()) { content() }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/you_${name}_${variant.id}.png")
    }

    @Composable
    private fun section(section: String, state: YouState = YOU) =
        ShellFrame(AppTab.YOU, {}) { YouSectionScreen(section, state, false, onBack = {}, onAppLock = {}, onOpenSystemSettings = {}) }

    private fun withDeletion(model: AccountDeletionModel) = YOU.copy(extras = YouExtras(newDeletion = { _, _ -> model }))

    private fun deletion(prepare: AccountDeletionModel.() -> Unit = {}): AccountDeletionModel {
        val deleter = FakeDeleter().apply {
            demo = "123456"
            accountAnswer = { throw http(409, "SOLE_MEMBER", sh.liaison.core.api.WorkspaceDeletionTiming.Deferred(30)) }
        }
        return AccountDeletionModel(
            host = "acme.liaison.sh", email = "ada@example.com", deleter = deleter,
            scope = CoroutineScope(Dispatchers.Unconfined), isOffline = { false }, onDeleted = {},
        ).apply(prepare)
    }

    @Test
    fun servers() = shot("servers", AppTags.YOU_SECTION) { section(YouSections.SERVERS) }

    @Test
    fun about() = shot("about", AppTags.YOU_SECTION) { section("about") }

    @Test
    fun deleteIntro() {
        val model = deletion()
        shot("deleteIntro", YouTags.DELETE_SCREEN) { section(YouSections.DELETE_ACCOUNT, withDeletion(model)) }
    }

    @Test
    fun deleteWorkspace() {
        val model = deletion {
            sendCode()
            setCode("123456")
            delete()
        }
        shot("deleteWorkspace", YouTags.DELETE_SCREEN) { section(YouSections.DELETE_ACCOUNT, withDeletion(model)) }
    }

    @Test
    fun deleted() {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                DeletionDoneDialog(DeletionNotice("acme.liaison.sh", AccountDeletion.WorkspaceClosed("2026-12-30T10:00:00.000Z")), {})
            }
        }
        compose.onNodeWithTag(YouTags.DELETED_DONE, useUnmergedTree = true).assertExists()
    }
}
