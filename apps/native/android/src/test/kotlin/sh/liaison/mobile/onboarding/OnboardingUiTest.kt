// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.onboarding

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.mobile.SERVER
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.app.AppPhase
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.signin.SignInStep
import sh.liaison.mobile.ui.AppTags

/** Onboarding on screen: Cloud first, self-hosted one tap away, the password one more (S12). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36])
class OnboardingUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val world = TestWorld()

    @After
    fun tearDown() = world.close()

    @Test
    fun cloudThenSelfHostedThenThePasswordFormSignsIn() {
        val flow = world.app.signIn.value!!
        compose.setContent { LiaisonTheme(dynamicColor = false) { OnboardingHost(flow) } }

        compose.onNodeWithTag(AppTags.CLOUD_EMAIL).assertIsDisplayed()
        compose.onNodeWithText("Sign in to your Liaison Cloud workspace.").assertIsDisplayed()
        compose.onNodeWithTag(AppTags.CREATE_WORKSPACE).performScrollTo().assertIsDisplayed()

        compose.onNodeWithTag(AppTags.USE_SELF_HOSTED).performScrollTo().performClick()
        compose.onNodeWithTag(AppTags.SELF_HOSTED).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.ADDRESS_FIELD).performTextInput("liaison.example.com")
        compose.onNodeWithTag(AppTags.CONNECT).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag(AppTags.SERVER_EMAIL)).fetchSemanticsNodes().isNotEmpty() }

        compose.onNodeWithText("Signing in to liaison.example.com").assertIsDisplayed()
        compose.onNodeWithTag(AppTags.EMAIL_FIELD).performTextInput("ada@example.com")
        compose.onNodeWithTag(AppTags.USE_PASSWORD).performClick()
        compose.onNodeWithTag(AppTags.PASSWORD).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.PASSWORD_FIELD).assertIsDisplayed()
        assertEquals(SignInStep.ServerPassword(SERVER, "ada@example.com"), flow.state.value.step)

        compose.onNodeWithTag(AppTags.PASSWORD_FIELD).performTextInput("correct horse")
        compose.onNodeWithTag(AppTags.SIGN_IN).performClick()
        compose.waitUntil(5_000) { world.app.state.value.phase == AppPhase.Signed(SERVER) }
    }

    @Test
    fun aBadAddressShowsTheCapacitorWording() {
        val flow = world.app.signIn.value!!
        compose.setContent { LiaisonTheme(dynamicColor = false) { OnboardingHost(flow) } }
        compose.onNodeWithTag(AppTags.USE_SELF_HOSTED).performScrollTo().performClick()
        compose.onNodeWithTag(AppTags.ADDRESS_FIELD).performTextInput("http://plain.example.com")
        compose.onNodeWithTag(AppTags.CONNECT).performClick()
        compose.onNodeWithText("That is not a valid Liaison URL.").assertIsDisplayed()
    }

    @Test
    fun systemBackStepsBackThroughTheFlow() {
        val flow = world.app.signIn.value!!
        compose.setContent { LiaisonTheme(dynamicColor = false) { OnboardingHost(flow) } }
        compose.onNodeWithTag(AppTags.USE_SELF_HOSTED).performScrollTo().performClick()
        compose.onNodeWithTag(AppTags.BACK).performClick()
        compose.onNodeWithTag(AppTags.CLOUD_EMAIL).assertIsDisplayed()
    }
}
