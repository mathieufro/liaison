// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsNodeInteractionsProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.eventually
import sh.liaison.mobile.tokensJson
import sh.liaison.mobile.json
import sh.liaison.mobile.app.AppPhase
import sh.liaison.mobile.onboarding.OnboardingHost
import sh.liaison.mobile.ui.AppTags

/** Words a purchase surface would use (S14): none may show anywhere in the create flow. */
private val PURCHASE_WORDS = Regex("""(?i)\b(price|prices|pricing|plan|plans|subscribe|subscription|upgrade|trial|checkout|prix|tarif\w*|abonn\w*|essai|paiement)\b|[€$]""")

/** Every text, label and field value on screen. */
private fun SemanticsNodeInteractionsProvider.screenText(): List<String> =
    onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes().flatMap { root ->
        fun walk(n: androidx.compose.ui.semantics.SemanticsNode): List<String> =
            (n.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } +
                n.config.getOrNull(SemanticsProperties.EditableText)?.text.let { listOfNotNull(it) } +
                n.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()) + n.children.flatMap(::walk)
        walk(root)
    }

/** Android "Create a workspace" (D10, S13b, S14): each state, the memory, the neutral copy. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36])
class CreateWorkspaceTest {
    @get:Rule
    val compose = createComposeRule()

    private val worlds = mutableListOf<TestWorld>()

    private fun world(signup: FakeSignup, memory: SignupMemory = SignupMemory.InMemory(), cloud: CloudSignIn = UnavailableCloudSignIn) =
        TestWorld(signup = signup, signupMemory = memory, cloud = cloud).also { worlds += it }

    @After
    fun tearDown() = worlds.forEach { it.close() }

    private fun TestWorld.flow() = app.signIn.value!!

    private fun TestWorld.toWaiting() {
        val flow = flow()
        onModel { flow.createWorkspace() }
        onModel { flow.submitSignup("Acme", "Ada", "ada@example.com") }
        eventually { flow.state.value.step is SignInStep.SignupCode }
        onModel { flow.submitSignupCode("123456") }
        eventually { flow.state.value.step is SignInStep.SignupWaiting }
    }

    @Test
    fun theSignupIsRememberedAndComesBackOnTheWaitingScreenAfterARestart() {
        val memory = SignupMemory.InMemory()
        val first = world(FakeSignup(), memory)
        first.toWaiting()
        assertEquals(true, memory.load()?.verified)
        val again = world(FakeSignup(), memory)
        val step = again.flow().state.value.step as SignInStep.SignupWaiting
        assertEquals("ada@example.com", step.signup.email)
        assertTrue("back goes to the form, then the first screen", again.flow().state.value.canGoBack)
    }

    @Test
    fun aSignupWhoseCodeIsPendingComesBackOnTheCodeScreen() {
        val memory = SignupMemory.InMemory()
        val w = world(FakeSignup(), memory)
        w.onModel { w.flow().createWorkspace() }
        w.onModel { w.flow().submitSignup("Acme", "Ada", "ada@example.com") }
        eventually { w.flow().state.value.step is SignInStep.SignupCode }
        val again = world(FakeSignup(), memory)
        assertTrue(again.flow().state.value.step is SignInStep.SignupCode)
    }

    @Test
    fun onResumeTheStatusIsAskedAndAnActivatedWorkspaceOffersTheSignIn() {
        val signup = FakeSignup()
        val memory = SignupMemory.InMemory()
        val cloud = FakeCloud(listOf(CloudWorkspace("acme", "acme.liaison.sh", "Acme")))
        val w = world(signup, memory, cloud)
        w.toWaiting()
        w.onModel { w.app.onForeground() }
        eventually { signup.statusCalls == 1 }
        assertEquals("still waiting: the screen stays", false, (w.flow().state.value.step as SignInStep.SignupWaiting).activated)
        signup.statusAnswer = SignupState.ACTIVATED
        w.onModel { w.app.onForeground() }
        eventually { (w.flow().state.value.step as? SignInStep.SignupWaiting)?.activated == true }
        assertNull("nothing left to resume", memory.load())
        w.onModel { w.flow().signInAfterActivation() }
        eventually { w.flow().state.value.step is SignInStep.CloudCode }
        assertEquals("ada@example.com", (w.flow().state.value.step as SignInStep.CloudCode).email)
    }

    @Test
    fun theActivatedScreensSignInEndsSignedInToTheNewWorkspace() {
        val signup = FakeSignup(statusAnswer = SignupState.ACTIVATED)
        val cloud = FakeCloud(listOf(CloudWorkspace("acme", "acme.liaison.sh", "Acme")))
        val w = world(signup, SignupMemory.InMemory(), cloud)
        w.toWaiting()
        w.onModel { w.app.onForeground() }
        eventually { (w.flow().state.value.step as? SignInStep.SignupWaiting)?.activated == true }
        var verifier: String? = null
        w.server.routes["/api/auth/magic-link/verify"] = { request ->
            verifier = Regex("\"codeVerifier\":\"([^\"]+)\"").find(w.server.bodyOf(request))?.groupValues?.get(1)
            json(tokensJson())
        }
        w.onModel { w.flow().signInAfterActivation() }
        eventually { w.flow().state.value.step is SignInStep.CloudCode }
        assertEquals("the code goes to the signup's email", "ada@example.com", (w.flow().state.value.step as SignInStep.CloudCode).email)
        w.onModel { w.flow().submitCloudCode("123456") }
        val acme = sh.liaison.core.server.ServerOrigin.parse("https://acme.liaison.sh")!!
        eventually(message = "signed in to the new workspace") { w.app.state.value.phase == AppPhase.Signed(acme) }
        assertEquals("PKCE-bound like any Cloud sign-in", cloud.challenges.single(), sh.liaison.core.auth.Pkce.challengeOf(verifier!!))
    }

    /**
     * P2F-6 end to end on the real core client: the activated screen's Sign in goes through
     * Control (Play Integrity proof over the payload), the code, the token, and the
     * workspace's verify with the PKCE verifier, and ends signed in.
     */
    @Test
    fun theActivatedSignInWorksOnTheRealCloudClient() {
        var challenge: String? = null
        var proofHash: String? = null
        val control = io.ktor.client.engine.mock.MockEngine { request ->
            val body = (request.body as? io.ktor.http.content.TextContent)?.text.orEmpty()
            when (request.url.encodedPath) {
                "/api/native/signin/request" -> {
                    val envelope = kotlinx.serialization.json.Json.parseToJsonElement(body) as kotlinx.serialization.json.JsonObject
                    val payload = (envelope["payload"] as kotlinx.serialization.json.JsonPrimitive).content
                    challenge = Regex("\"codeChallenge\":\"([^\"]+)\"").find(payload)?.groupValues?.get(1)
                    assertEquals(proofHash, ControlCloudSignup.sha256Hex(payload))
                    json("""{"ok":true,"requestId":"req-1","resendAfterSeconds":30}""")
                }
                "/api/native/signin/verify" -> json("""{"ok":true,"selectToken":"sel-1","orgs":[{"slug":"acme","host":"acme.liaison.sh","name":"Acme"}]}""")
                "/api/native/signin/select" -> json("""{"ok":true,"host":"acme.liaison.sh","challengeId":"ch-1","token":"tok-1","expiresAt":"2026-12-01T00:00:00Z"}""")
                else -> json("""{"ok":false,"code":"not_found"}""", io.ktor.http.HttpStatusCode.NotFound)
            }
        }
        val attestation = AndroidDeviceAttestation(IntegrityTokens { hash -> proofHash = hash; "pi-token" }, HumanCheck { null })
        val cloud = sh.liaison.core.cloud.ControlCloudSignIn(control, "https://liaison.sh", sh.liaison.core.platform.ClientPlatform.ANDROID, attestation, { "install-12345" })
        val w = world(FakeSignup(statusAnswer = SignupState.ACTIVATED), SignupMemory.InMemory(), cloud)
        w.toWaiting()
        w.onModel { w.app.onForeground() }
        eventually { (w.flow().state.value.step as? SignInStep.SignupWaiting)?.activated == true }
        var verifier: String? = null
        w.server.routes["/api/auth/magic-link/verify"] = { request ->
            verifier = Regex("\"codeVerifier\":\"([^\"]+)\"").find(w.server.bodyOf(request))?.groupValues?.get(1)
            json(tokensJson())
        }
        w.onModel { w.flow().signInAfterActivation() }
        eventually { w.flow().state.value.step is SignInStep.CloudCode }
        w.onModel { w.flow().submitCloudCode("123456") }
        val acme = sh.liaison.core.server.ServerOrigin.parse("https://acme.liaison.sh")!!
        eventually(message = "signed in to the new workspace") { w.app.state.value.phase == AppPhase.Signed(acme) }
        assertEquals(challenge, sh.liaison.core.auth.Pkce.challengeOf(verifier!!))
    }

    @Test
    fun anExpiredSignupFoundOnResumeOffersANeutralRestart() {
        val signup = FakeSignup()
        val memory = SignupMemory.InMemory()
        val w = world(signup, memory)
        w.toWaiting()
        signup.statusAnswer = SignupState.EXPIRED
        w.onModel { w.app.onForeground() }
        eventually { (w.flow().state.value.step as? SignInStep.SignupWaiting)?.expired == true }
        assertNull(memory.load())
        w.onModel { w.flow().startSignupAgain() }
        assertEquals(SignInStep.Signup, w.flow().state.value.step)
    }

    @Test
    fun cancelEndsTheSignupAtControlAndForgetsIt() {
        val signup = FakeSignup()
        val memory = SignupMemory.InMemory()
        val w = world(signup, memory)
        w.toWaiting()
        w.onModel { w.flow().cancelSignup() }
        eventually { w.flow().state.value.step == SignInStep.CloudEmail }
        assertEquals(1, signup.cancels)
        assertNull(memory.load())
    }

    @Test
    fun aCodeThatTurnsOutExpiredSaysSo() {
        val w = world(FakeSignup(verifyAnswer = SignupState.EXPIRED))
        w.toWaiting()
        assertTrue((w.flow().state.value.step as SignInStep.SignupWaiting).expired)
    }

    @Test
    fun aSpamCheckThatDidNotFinishStaysOnTheFormWithItsLine() {
        val signup = object : CloudSignup by FakeSignup() {
            override suspend fun start(company: String, name: String, email: String, locale: String): PendingSignup = throw HumanCheckNotFinishedException()
        }
        val w = TestWorld(signup = signup).also { worlds += it }
        w.onModel { w.flow().createWorkspace() }
        w.onModel { w.flow().submitSignup("Acme", "Ada", "ada@example.com") }
        eventually { w.flow().state.value.error == SignInError.CheckNotFinished }
        assertEquals(SignInStep.Signup, w.flow().state.value.step)
    }

    @Test
    fun noScreenOfTheFlowShowsAPurchaseWord() {
        val signup = FakeSignup()
        val w = world(signup)
        compose.setContent { LiaisonTheme(dynamicColor = false) { OnboardingHost(w.flow()) } }
        val seen = mutableListOf<String>()
        // The model works on its own thread: a wait on its state can see the new value before
        // that thread has queued the UI's collector (MutableStateFlow sets the value, then
        // resumes its collectors) and before its task ends (busy is cleared last). Running on
        // the model thread once more lets that task finish, so the next waitForIdle recomposes
        // the screen the wait saw and its buttons are enabled again.
        fun untilModel(condition: () -> Boolean) {
            compose.waitUntil(5_000, condition)
            w.onModel { }
        }
        fun capture(tag: String) {
            compose.waitForIdle()
            compose.onNodeWithTag(tag).assertIsDisplayed()
            seen += compose.screenText()
        }
        capture(AppTags.CLOUD_EMAIL)
        compose.onNodeWithTag(AppTags.CREATE_WORKSPACE).performScrollTo().performClick()
        capture(AppTags.SIGNUP)
        compose.onNodeWithTag(AppTags.SIGNUP_COMPANY).performTextInput("Acme")
        compose.onNodeWithTag(AppTags.SIGNUP_NAME).performTextInput("Ada")
        compose.onNodeWithTag(AppTags.EMAIL_FIELD).performTextInput("ada@example.com")
        compose.onNodeWithTag(AppTags.SIGNUP_CONTINUE).performClick()
        untilModel { w.flow().state.value.step is SignInStep.SignupCode }
        capture(AppTags.SIGNUP_CODE)
        compose.onNodeWithTag(AppTags.CODE_FIELD).performTextInput("123456")
        compose.onNodeWithTag(AppTags.VERIFY_CODE).performClick()
        untilModel { w.flow().state.value.step is SignInStep.SignupWaiting }
        capture(AppTags.SIGNUP_WAITING)
        compose.onNodeWithTag(AppTags.SIGNUP_CANCEL).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.SIGNUP_RESEND).performClick()
        untilModel { (w.flow().state.value.step as? SignInStep.SignupWaiting)?.resent == true }
        capture(AppTags.SIGNUP_WAITING)
        signup.statusAnswer = SignupState.EXPIRED
        w.onModel { w.flow().onResume() }
        untilModel { (w.flow().state.value.step as? SignInStep.SignupWaiting)?.expired == true }
        capture(AppTags.SIGNUP_AGAIN)
        compose.onNodeWithTag(AppTags.SIGNUP_AGAIN).performClick()
        capture(AppTags.SIGNUP)
        compose.onNodeWithTag(AppTags.SIGNUP_COMPANY).performTextInput("Acme")
        compose.onNodeWithTag(AppTags.SIGNUP_NAME).performTextInput("Ada")
        compose.onNodeWithTag(AppTags.EMAIL_FIELD).performTextInput("ada@example.com")
        compose.onNodeWithTag(AppTags.SIGNUP_CONTINUE).performClick()
        untilModel { w.flow().state.value.step is SignInStep.SignupCode }
        signup.verifyAnswer = SignupState.ACTIVATED
        compose.onNodeWithTag(AppTags.CODE_FIELD).performTextInput("123456")
        compose.onNodeWithTag(AppTags.VERIFY_CODE).performClick()
        untilModel { (w.flow().state.value.step as? SignInStep.SignupWaiting)?.activated == true }
        capture(AppTags.SIGNUP_SIGN_IN)

        assertTrue("the sweep read the screens", seen.any { it.contains("activate", ignoreCase = true) })
        val hits = seen.filter { PURCHASE_WORDS.containsMatchIn(it) }
        assertEquals("purchase words on a create screen", emptyList<String>(), hits)
    }

    @Test
    fun noCopyOfTheFlowInEitherLanguageNamesAPurchase() {
        val keys = Regex("""<string name="(native_signup_[^"]+|native_signIn_createWorkspace)">([^<]*)</string>""")
        // The generated resources (android/build.gradle.kts, `liaison.nativeStringsRes`).
        val res = File(requireNotNull(System.getProperty("liaison.nativeStringsRes")) { "liaison.nativeStringsRes is not set" })
        for (file in listOf("values/strings.xml", "values-fr/strings.xml")) {
            val copy = keys.findAll(File(res, file).readText()).map { it.groupValues[2] }.toList()
            assertTrue(file, copy.size >= 10)
            val hits = copy.filter { PURCHASE_WORDS.containsMatchIn(it.replace(Regex("""%\d+\$[sd]"""), "")) }
            assertEquals(file, emptyList<String>(), hits)
        }
    }
}
