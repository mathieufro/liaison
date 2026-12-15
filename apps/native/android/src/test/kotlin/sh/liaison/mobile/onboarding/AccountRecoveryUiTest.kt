// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.onboarding

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import io.ktor.http.HttpStatusCode
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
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
import sh.liaison.mobile.tokensJson
import sh.liaison.mobile.ui.AppTags

/** Join from an invitation and reset a password, on screen (web Register with a token, ResetPassword, ResetPasswordConfirm). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36])
class AccountRecoveryUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val world = TestWorld()
    private val token = "invite-token-for-tests-0000"
    private val resetToken = "reset-token-for-tests-00000"

    @After
    fun tearDown() = world.close()

    private fun waitFor(tag: String) =
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isNotEmpty() }

    @Test
    fun aPastedInvitationOpensTheJoinScreenAndTheNameMakesTheAccount() {
        world.server.ok("/api/auth/invites/$token/validate", """{"data":{"valid":true}}""")
        world.server.ok("/api/auth/register", tokensJson())
        val flow = world.app.signIn.value!!
        compose.setContent { LiaisonTheme(dynamicColor = false) { OnboardingHost(flow) } }
        compose.onNodeWithTag(AppTags.USE_SELF_HOSTED).performScrollTo().performClick()
        compose.onNodeWithTag(AppTags.ADDRESS_FIELD).performTextInput("https://liaison.example.com/register?token=$token")
        compose.onNodeWithTag(AppTags.CONNECT).performClick()
        waitFor(AppTags.JOIN_NAME)
        compose.onNodeWithText("Create your account").assertIsDisplayed()
        assertEquals(SignInStep.Join(SERVER, token, valid = true), flow.state.value.step)
        compose.onNodeWithTag(AppTags.JOIN_NAME).performTextInput("Ada Lovelace")
        compose.onNodeWithTag(AppTags.JOIN_SUBMIT).performClick()
        compose.waitUntil(5_000) { world.app.state.value.phase == AppPhase.Signed(SERVER) }
        assertTrue(world.server.seen.contains("/api/auth/register"))
    }

    @Test
    fun anExpiredInvitationSaysSoAndOffersNoForm() {
        world.server.fail("/api/auth/invites/$token/validate", HttpStatusCode.NotFound, "not_found")
        val flow = world.app.signIn.value!!
        compose.setContent { LiaisonTheme(dynamicColor = false) { OnboardingHost(flow) } }
        world.onModel { flow.startJoin(SERVER, token) }
        waitFor(AppTags.JOIN_INVALID)
        compose.onNodeWithText("This invitation link is invalid or has expired.").assertIsDisplayed()
        assertTrue(compose.onAllNodes(hasTestTag(AppTags.JOIN_NAME)).fetchSemanticsNodes().isEmpty())
        compose.onNodeWithTag(AppTags.BACK).performClick()
        compose.onNodeWithTag(AppTags.SERVER_EMAIL).assertIsDisplayed()
    }

    @Test
    fun forgotPasswordSendsTheLinkThenTheLinkSetsANewPassword() {
        world.server.ok("/api/auth/password-reset/request", """{"data":{"message":"ok"}}""")
        world.server.ok("/api/auth/password-reset/confirm", """{"data":{"message":"ok"}}""")
        val flow = world.app.signIn.value!!
        compose.setContent { LiaisonTheme(dynamicColor = false) { OnboardingHost(flow) } }
        world.onModel { flow.startAt(SERVER) }
        world.onModel { flow.usePassword("ada@example.com") }
        compose.onNodeWithTag(AppTags.FORGOT_PASSWORD).performClick()
        compose.onNodeWithTag(AppTags.RESET_REQUEST).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.RESET_SEND).performClick()
        waitFor(AppTags.RESET_LINK)
        compose.onNodeWithText("If an account exists, a reset link has been sent to your email.").assertIsDisplayed()
        compose.onNodeWithTag(AppTags.RESET_LINK_FIELD).performTextInput("https://liaison.example.com/login")
        compose.onNodeWithTag(AppTags.RESET_LINK_CONTINUE).performClick()
        compose.onNodeWithText("Invalid reset link", substring = true).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.RESET_LINK_FIELD).performTextInput("https://liaison.example.com/reset-password/confirm?token=$resetToken")
        world.onModel { flow.submitResetLink("https://liaison.example.com/reset-password/confirm?token=$resetToken") }
        waitFor(AppTags.RESET_CONFIRM)
        compose.onNodeWithTag(AppTags.RESET_PASSWORD).performTextInput("short")
        compose.onNodeWithTag(AppTags.RESET_PASSWORD_AGAIN).performTextInput("short")
        compose.onNodeWithTag(AppTags.RESET_SAVE).performClick()
        // The check runs in the flow's coroutine (as the server call would): wait for its answer.
        compose.waitUntil(5_000) {
            compose.onAllNodes(hasText("Use at least 8 characters.")).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Use at least 8 characters.").assertIsDisplayed()
        world.onModel { flow.submitNewPassword("correct horse battery", "correct horse battery") }
        waitFor(AppTags.RESET_DONE)
        compose.onNodeWithTag(AppTags.RESET_SIGN_IN).performClick()
        assertEquals(SignInStep.ServerPassword(SERVER, "ada@example.com"), flow.state.value.step)
        flow.back()
        assertEquals("the reset screens left the stack", SignInStep.ServerEmail(SERVER), flow.state.value.step)
    }
}
