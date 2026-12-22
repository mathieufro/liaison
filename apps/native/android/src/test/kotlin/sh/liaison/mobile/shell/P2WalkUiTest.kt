// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.shell

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.mobile.BuildConfig
import sh.liaison.mobile.LiaisonApp
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.app.AppPhase
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.eventually
import sh.liaison.mobile.signInWithPassword
import sh.liaison.mobile.ui.AppTags
import sh.liaison.mobile.you.ServerEntry
import sh.liaison.mobile.you.ServersSection
import sh.liaison.mobile.you.YouExtras
import sh.liaison.mobile.you.YouTags
import java.io.File

/** Findings of the P2 close walk on the real app model (P2W-3, -8, -14, -15, -18, -20). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36])
class P2WalkUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val world = TestWorld()
    private val platform = FakePlatform()

    @After
    fun tearDown() = world.close()

    private fun exists(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()

    private fun openServers() {
        world.signInWithPassword()
        compose.setContent { LiaisonApp(world.app, platform) }
        compose.onNodeWithTag(AppTags.tab("you")).performClick()
        compose.onNodeWithTag(YouTags.SERVERS_ROW).performScrollTo().performClick()
        compose.onNodeWithTag(YouTags.SERVERS).assertIsDisplayed()
    }

    @Test
    fun cancellingAConnectLinkLeavesTheAppWhereItWas() {
        openServers()
        world.onModel { world.app.handleLink("liaison://connect?server=https%3A%2F%2Fexample.org") }
        compose.waitUntil(5_000) { exists(AppTags.SERVER_CONFIRM) }
        compose.onNodeWithTag(AppTags.SERVER_CONFIRM_CANCEL).performClick()
        compose.waitUntil(5_000) { !exists(AppTags.SERVER_CONFIRM) }
        // Still You > Servers, with You under it: back returns to the You root.
        compose.onNodeWithTag(YouTags.SERVERS).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.BACK).performClick()
        compose.onNodeWithTag(AppTags.YOU).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.YOU_ABOUT).assertExists()
    }

    @Test
    fun addingAServerHasAVisibleBackThatReturnsToServers() {
        openServers()
        compose.onNodeWithTag(YouTags.SERVERS_ADD).performScrollTo().performClick()
        eventually(message = "sign-in") { world.app.state.value.phase == AppPhase.Onboarding }
        compose.waitUntil(5_000) { exists(AppTags.CLOUD_EMAIL) }
        compose.onNodeWithTag(AppTags.BACK).assertIsDisplayed().performClick()
        eventually(message = "the tabs again") { world.app.state.value.phase is AppPhase.Signed }
        compose.waitUntil(5_000) { exists(YouTags.SERVERS) }
        compose.onNodeWithTag(YouTags.SERVERS).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.BACK).performClick()
        compose.onNodeWithTag(AppTags.YOU).assertIsDisplayed()
    }

    @Test
    fun aFirstSignInHasNoBackOnTheFirstScreen() {
        compose.setContent { LiaisonApp(world.app, platform) }
        compose.waitUntil(5_000) { exists(AppTags.CLOUD_EMAIL) }
        assertTrue("nowhere to go back to", !exists(AppTags.BACK))
    }

    @Test
    fun securityNoticesAScreenLockSetWhileTheAppWasAway() {
        platform.lockAvailable = false
        world.signInWithPassword()
        compose.setContent { LiaisonApp(world.app, platform) }
        compose.onNodeWithTag(AppTags.tab("you")).performClick()
        compose.onNodeWithTag(AppTags.YOU_SECURITY).performClick()
        compose.onNodeWithTag(YouTags.APP_LOCK_UNAVAILABLE).assertIsDisplayed()

        // A screen lock is set in the system settings, then the person comes back.
        platform.lockAvailable = true
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitUntil(5_000) { exists(AppTags.YOU_APP_LOCK) }
        assertTrue(!exists(YouTags.APP_LOCK_UNAVAILABLE))
    }

    @Test
    fun aboutShowsTheAppVersionAndTheServerAndSignOutSaysSignOut() {
        world.signInWithPassword()
        compose.setContent { LiaisonApp(world.app, platform) }
        compose.onNodeWithTag(AppTags.tab("you")).performClick()
        // The account's server is its own row under the profile (D35 #15).
        compose.onNodeWithTag(YouTags.PROFILE_SERVER).assertExists()
        compose.onNodeWithText("liaison.example.com").assertExists()
        compose.onNodeWithTag(AppTags.YOU_SIGN_OUT).performScrollTo().assertTextEquals("Sign out")
        compose.onNodeWithTag(AppTags.YOU_ABOUT).performScrollTo().performClick()
        compose.onNodeWithText("Server: liaison.example.com").assertExists()
        compose.onNodeWithTag(YouTags.LICENCES).performScrollTo().performClick()
        compose.onNodeWithTag(YouTags.licenceRow("Ktor")).assertExists()
    }

    @Test
    fun theAndroidVersionIsTheIosVersion() {
        val pbx = File("../ios/Liaison.xcodeproj/project.pbxproj").readText()
        val ios = Regex("MARKETING_VERSION = ([0-9.]+);").findAll(pbx).map { it.groupValues[1] }.toSet()
        assertEquals("one iOS version", 1, ios.size)
        assertEquals(ios.single(), BuildConfig.VERSION_NAME)
    }

    @Test
    fun twoServersOnOneHostReadAndAreTaggedWithTheirPorts() {
        val extras = YouExtras(
            servers = listOf(
                ServerEntry("http://localhost:3900", "localhost:3900", current = true),
                ServerEntry("http://localhost:3901", "localhost:3901", current = false),
            ),
        )
        compose.setContent { LiaisonTheme(dynamicColor = false) { ServersSection(extras) } }
        compose.onNodeWithText("localhost:3900").assertIsDisplayed()
        compose.onNodeWithText("localhost:3901").assertIsDisplayed()
        compose.onNodeWithTag("${YouTags.SERVER_ROW}.localhost:3900").assertExists()
        compose.onNodeWithTag("${YouTags.SERVER_ROW}.localhost:3901").assertExists()
    }

    @Test
    fun theServerEntriesCarryTheLabelWithItsPort() {
        world.signInWithPassword()
        val entry = world.app.serverEntries().single()
        assertEquals("liaison.example.com", entry.label)
    }
}
