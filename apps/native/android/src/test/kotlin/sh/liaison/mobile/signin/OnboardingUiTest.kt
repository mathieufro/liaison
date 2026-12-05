// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.server.ServerOrigin
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.app.AppPhase
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.eventually
import sh.liaison.mobile.onboarding.OnboardingHost
import sh.liaison.mobile.tokensJson
import sh.liaison.mobile.ui.AppTags

/** The onboarding screens as the user drives them (S12): taps and typing, no flow calls. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36])
class OnboardingUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val worlds = mutableListOf<TestWorld>()

    @After
    fun tearDown() = worlds.forEach { it.close() }

    @Test
    fun thePasswordIsOneTapFromTheEmailFirstScreen() {
        val w = TestWorld().also { worlds += it }
        w.server.ok("/api/auth/login", tokensJson())
        val flow = w.app.signIn.value!!
        compose.setContent { LiaisonTheme(dynamicColor = false) { OnboardingHost(flow) } }
        compose.onNodeWithTag(AppTags.CLOUD_EMAIL).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.CLOUD_EMAIL_FIELD).performTextInput("ada@example.com")
        compose.onNodeWithTag(AppTags.CLOUD_USE_PASSWORD).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(AppTags.CLOUD_PASSWORD).assertIsDisplayed()
        // The email carried over; the workspace and the password go in.
        assertTrue(compose.onAllNodes(hasText("ada@example.com")).fetchSemanticsNodes().isNotEmpty())
        compose.onNodeWithTag(AppTags.WORKSPACE_FIELD).performTextInput("acme")
        compose.onNodeWithTag(AppTags.PASSWORD_FIELD).performTextInput("QaPass1!")
        compose.onNodeWithTag(AppTags.SIGN_IN).performClick()
        val acme = ServerOrigin.parse("https://acme.liaison.sh")!!
        eventually { w.app.state.value.phase == AppPhase.Signed(acme) }
        assertEquals(1, w.server.seen.count { it == "/api/auth/login" })
    }

    @Test
    fun noGoogleOrAppleButtonOnTheFirstScreen() {
        val w = TestWorld().also { worlds += it }
        val flow = w.app.signIn.value!!
        compose.setContent { LiaisonTheme(dynamicColor = false) { OnboardingHost(flow) } }
        compose.onNodeWithTag(AppTags.CLOUD_EMAIL).assertIsDisplayed()
        for (word in listOf("Google", "Apple")) {
            assertTrue(word, compose.onAllNodes(hasText(word, substring = true, ignoreCase = true)).fetchSemanticsNodes().isEmpty())
        }
    }
}
