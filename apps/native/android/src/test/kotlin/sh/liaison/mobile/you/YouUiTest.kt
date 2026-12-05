// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.you

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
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
import sh.liaison.core.auth.AccountDeletion
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import sh.liaison.mobile.LiaisonApp
import sh.liaison.mobile.SERVER
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.PROFILE_JSON
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.json
import sh.liaison.mobile.app.AppPhase
import sh.liaison.mobile.eventually
import sh.liaison.mobile.shell.FakePlatform
import sh.liaison.mobile.signInWithPassword
import sh.liaison.mobile.ui.AppTags

/** You on the real app model: deletion within three taps (Play policy), servers, About's links. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36])
class YouUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val world = TestWorld()
    private val platform = FakePlatform()

    @After
    fun tearDown() = world.close()

    private fun dialog(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()

    private fun click(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).performClick()

    /** Tap 1: the You tab. Tap 2: Security. Tap 3: Delete my account. */
    private fun openDeletion() {
        world.signInWithPassword()
        compose.setContent { LiaisonApp(world.app, platform) }
        compose.onNodeWithTag(AppTags.tab("you")).performClick()
        compose.onNodeWithTag(AppTags.YOU_SECURITY).performClick()
        compose.onNodeWithTag(YouTags.DELETE_ROW).performScrollTo().performClick()
        compose.onNodeWithTag(YouTags.DELETE_SCREEN).assertIsDisplayed()
    }

    private fun codeAndConfirm() {
        compose.onNodeWithTag(YouTags.DELETE_SEND).performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(YouTags.DELETE_CODE).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(YouTags.DELETE_DEMO).assertExists()
        compose.onNodeWithTag(YouTags.DELETE_CODE).performScrollTo().performTextInput("123456")
        compose.onNodeWithTag(YouTags.DELETE_CONFIRM).performScrollTo().performClick()
        compose.waitUntil(5_000) { dialog(YouTags.DELETE_FINAL) }
        click(YouTags.DELETE_FINAL)
    }

    @Test
    fun deleteMyAccountIsThreeTapsAwayAndEndsSignedOutWithANotice() {
        world.server.ok("/api/auth/totp/step-up", """{"data":{"sent":true,"demoCode":"123456"}}""")
        world.server.ok("/api/auth/account/delete", """{"data":{"deleted":true,"approvalsCancelled":0}}""")
        openDeletion()
        codeAndConfirm()
        eventually(message = "signed out") { world.app.state.value.phase == AppPhase.Onboarding }
        assertEquals(AccountDeletion.AccountDeleted, world.app.deletionNotice.value?.outcome)
        compose.waitUntil(5_000) { dialog(YouTags.DELETED_DONE) }
        click(YouTags.DELETED_DONE)
        eventually { world.app.deletionNotice.value == null }
        assertTrue(world.server.seen.contains("/api/auth/account/delete"))
    }

    @Test
    fun aPasswordAccountDeletesWithItsPasswordAndNoCodeIsSent() {
        world.server.ok("/api/users/me", PROFILE_JSON.replace("\"totpEnabled\":false", "\"totpEnabled\":false,\"passwordConfirmsDeletion\":true"))
        var sentBody = ""
        world.server.routes["/api/auth/account/delete"] = { request ->
            sentBody = world.server.bodyOf(request)
            json("""{"data":{"deleted":true,"approvalsCancelled":0}}""")
        }
        openDeletion()
        compose.onNodeWithTag(YouTags.DELETE_USE_PASSWORD).performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(YouTags.DELETE_PASSWORD).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(YouTags.DELETE_PASSWORD).performScrollTo().performTextInput("correct horse")
        compose.onNodeWithTag(YouTags.DELETE_CONFIRM).performScrollTo().performClick()
        compose.waitUntil(5_000) { dialog(YouTags.DELETE_FINAL) }
        click(YouTags.DELETE_FINAL)
        eventually(message = "signed out") { world.app.state.value.phase == AppPhase.Onboarding }
        assertTrue(sentBody, sentBody.contains("\"currentPassword\":\"correct horse\""))
        assertFalse("no code was asked for", world.server.seen.contains("/api/auth/totp/step-up"))
    }

    @Test
    fun noPasswordIsOfferedToAnAccountWithoutTheFlag() {
        openDeletion()
        compose.onNodeWithTag(YouTags.DELETE_SEND).assertExists()
        compose.onNodeWithTag(YouTags.DELETE_USE_PASSWORD).assertDoesNotExist()
    }

    @Test
    fun theSoleMemberDeletesTheWorkspaceWithTheSameCodeAndSeesTheDate() {
        world.server.ok("/api/auth/totp/step-up", """{"data":{"sent":true,"demoCode":"123456"}}""")
        world.server.fail("/api/auth/account/delete", HttpStatusCode.Conflict, "SOLE_MEMBER")
        world.server.ok("/api/auth/account/delete-workspace", """{"data":{"deleted":true,"workspace":"closed","deleteAfter":"2026-12-30T10:00:00.000Z"}}""")
        openDeletion()
        codeAndConfirm()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(YouTags.DELETE_WORKSPACE_TIMING).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(YouTags.DELETE_CONFIRM).performScrollTo().performClick()
        compose.waitUntil(5_000) { dialog(YouTags.DELETE_FINAL) }
        click(YouTags.DELETE_FINAL)
        eventually(message = "signed out") { world.app.state.value.phase == AppPhase.Onboarding }
        assertEquals(AccountDeletion.WorkspaceClosed("2026-12-30T10:00:00.000Z"), world.app.deletionNotice.value?.outcome)
    }

    @Test
    fun theLastAdminSeesTheWayOutAndStaysSignedIn() {
        world.server.ok("/api/auth/totp/step-up", """{"data":{"sent":true}}""")
        world.server.fail("/api/auth/account/delete", HttpStatusCode.Conflict, "LAST_ADMIN")
        openDeletion()
        compose.onNodeWithTag(YouTags.DELETE_SEND).performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(YouTags.DELETE_CODE).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(YouTags.DELETE_CODE).performScrollTo().performTextInput("123456")
        compose.onNodeWithTag(YouTags.DELETE_CONFIRM).performScrollTo().performClick()
        compose.waitUntil(5_000) { dialog(YouTags.DELETE_FINAL) }
        click(YouTags.DELETE_FINAL)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(YouTags.DELETE_LAST_ADMIN).fetchSemanticsNodes().isNotEmpty() }
        assertTrue(world.app.state.value.phase is AppPhase.Signed)
    }

    @Test
    fun serversListAndAboutLinks() {
        world.signInWithPassword()
        compose.setContent { LiaisonApp(world.app, platform) }
        compose.onNodeWithTag(AppTags.tab("you")).performClick()
        compose.onNodeWithTag(YouTags.SERVERS_ROW).performScrollTo().performClick()
        compose.onNodeWithTag("${YouTags.SERVER_ROW}.liaison.example.com").assertIsDisplayed()
        compose.onNodeWithTag(YouTags.SERVERS_ADD).performScrollTo().performClick()
        eventually(message = "sign-in") { world.app.state.value.phase == AppPhase.Onboarding }
        world.onModel { world.app.returnFromSignIn() }
        eventually(message = "back to the tabs") { world.app.state.value.phase is AppPhase.Signed }
        // Back where the person left: You > Servers, the current server still marked.
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(YouTags.SERVERS).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(AppTags.BACK).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(AppTags.YOU_ABOUT).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(AppTags.YOU_ABOUT).performScrollTo().performClick()
        compose.onNodeWithTag(YouTags.PRIVACY).performScrollTo().performClick()
        assertTrue(platform.webPages.contains("https://liaison.sh/privacy"))
        compose.onNodeWithTag(YouTags.TERMS).performScrollTo().performClick()
        assertTrue("the terms page, not the legal notice", platform.webPages.contains("https://liaison.sh/terms"))
        compose.onNodeWithTag(YouTags.LICENCES).performScrollTo().performClick()
        compose.onNodeWithText("Ktor").assertExists()
    }

    /** P2Y-1: the copy is the server's timing; this server says "immediate", so no 30-day promise. */
    @Test
    fun theWorkspaceTimingCopyIsTheOneTheServerStates() {
        world.server.ok("/api/auth/totp/step-up", """{"data":{"sent":true,"demoCode":"123456"}}""")
        world.server.fail("/api/auth/account/delete", HttpStatusCode.Conflict, "SOLE_MEMBER", ""","workspaceDeletion":{"timing":"immediate"}""")
        openDeletion()
        codeAndConfirm()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(YouTags.DELETE_WORKSPACE_TIMING).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("This server deletes the workspace and all its data at once. This cannot be undone.").assertExists()
    }

    @Test
    fun aDeferredTimingStatesTheServersDays() {
        world.server.ok("/api/auth/totp/step-up", """{"data":{"sent":true,"demoCode":"123456"}}""")
        world.server.fail("/api/auth/account/delete", HttpStatusCode.Conflict, "SOLE_MEMBER", ""","workspaceDeletion":{"timing":"deferred","afterDays":14}""")
        openDeletion()
        codeAndConfirm()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(YouTags.DELETE_WORKSPACE_TIMING).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("It is deleted with all its data 14 days later.", substring = true).assertExists()
    }

    /** P2Y-11: after a deletion nothing of that server stays on the device but its address, listed signed out. */
    @Test
    fun aDeletionWipesTheServersLocalDataAndListsItSignedOut() {
        world.server.ok("/api/auth/totp/step-up", """{"data":{"sent":true,"demoCode":"123456"}}""")
        world.server.ok("/api/auth/account/delete", """{"data":{"deleted":true,"approvalsCancelled":0}}""")
        openDeletion()
        assertTrue(world.app.holdsSession(SERVER.origin))
        codeAndConfirm()
        eventually(message = "signed out") { world.app.state.value.phase == AppPhase.Onboarding }
        assertFalse("a push for it is dropped", world.app.holdsSession(SERVER.origin))
        assertFalse(world.registry.contains(SERVER))
        assertTrue("its notifications are cleared", world.clearedNotices.contains(SERVER))
        assertNull("no profile of it stays", world.store.get(WorkspaceModel.profileKey(SERVER.origin)))
        assertNull(world.app.workspace.value)
        val entry = world.app.serverEntries().single()
        assertEquals(SERVER.label, entry.label)
        assertFalse("listed signed out (charter ui:servers)", entry.signedIn)
    }

    /** P2Y-9: the delete's answer is lost; the session check then finds the session gone: the deletion notice shows. */
    @Test
    fun aLostDeleteAnswerReadsAsDeletedOnceTheSessionIsFoundGone() {
        world.server.ok("/api/auth/totp/step-up", """{"data":{"sent":true,"demoCode":"123456"}}""")
        openDeletion()
        compose.onNodeWithTag(YouTags.DELETE_SEND).performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag(YouTags.DELETE_CODE).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(YouTags.DELETE_CODE).performScrollTo().performTextInput("123456")
        compose.onNodeWithTag(YouTags.DELETE_CONFIRM).performScrollTo().performClick()
        compose.waitUntil(5_000) { dialog(YouTags.DELETE_FINAL) }
        // The delete reaches the server, then the line drops; the account is gone server side.
        world.server.unreachableFor("/api/auth/account/delete")
        world.server.fail("/api/attention-items", HttpStatusCode.Unauthorized, "UNAUTHORIZED")
        world.server.fail("/api/auth/refresh", HttpStatusCode.Unauthorized, "UNAUTHORIZED")
        click(YouTags.DELETE_FINAL)
        eventually(message = "signed out") { world.app.state.value.phase == AppPhase.Onboarding }
        assertEquals(AccountDeletion.AccountDeleted, world.app.deletionNotice.value?.outcome)
    }

    @Test
    fun aSignedOutServerOpensItsSignInFromServers() {
        world.signInWithPassword()
        world.onModel { world.app.signOut() }
        eventually(message = "signed out") { world.app.state.value.phase == AppPhase.Onboarding }
        val entry = world.app.serverEntries().single()
        assertFalse(entry.signedIn)
        world.onModel { world.app.switchServer(entry.origin) }
        eventually(message = "its sign-in") { world.app.signIn.value?.state?.value?.step == sh.liaison.mobile.signin.SignInStep.ServerEmail(SERVER) }
        assertEquals(AppPhase.Onboarding, world.app.state.value.phase)
    }
}
