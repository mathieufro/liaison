// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import io.ktor.http.HttpStatusCode
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.auth.Pkce
import sh.liaison.core.server.ServerOrigin
import sh.liaison.mobile.SERVER
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.app.AppPhase
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json
import sh.liaison.mobile.tokensJson

/** A Control stand-in: one code, the workspaces after it, a token for the chosen one. */
class FakeCloud(private val workspaces: List<CloudWorkspace>) : CloudSignIn {
    val challenges = mutableListOf<String>()

    override suspend fun requestCode(email: String, codeChallenge: String, locale: String): CloudCodeSent {
        challenges += codeChallenge
        return CloudCodeSent("req1", 30)
    }

    override suspend fun verifyCode(requestId: String, email: String, code: String): CloudVerified =
        if (code == "123456") CloudVerified(workspaces, "sel1") else throw CloudRefusedException()

    override suspend fun select(requestId: String, selectToken: String, slug: String): CloudSignInToken =
        CloudSignInToken(workspaces.first { it.slug == slug }.host, "ch-$slug", "tok-$slug", "2026-11-29T12:05:00Z")
}

class FakeSignup(
    var verifyAnswer: SignupState = SignupState.WAITING_ACTIVATION,
    var statusAnswer: SignupState = SignupState.WAITING_ACTIVATION,
    var resendAnswer: SignupState = SignupState.WAITING_ACTIVATION,
) : CloudSignup {
    @Volatile var resends = 0
    @Volatile var cancels = 0
    @Volatile var statusCalls = 0
    var started: Triple<String, String, String>? = null

    override suspend fun start(company: String, name: String, email: String, locale: String): PendingSignup {
        started = Triple(company, name, email)
        return PendingSignup("s1", "secret", email, 30)
    }

    override suspend fun verify(signup: PendingSignup, code: String): SignupState = verifyAnswer

    override suspend fun resend(signup: PendingSignup, locale: String): SignupState {
        resends++
        return resendAnswer
    }

    override suspend fun status(signup: PendingSignup): SignupState {
        statusCalls++
        return statusAnswer
    }

    override suspend fun cancel(signup: PendingSignup) {
        cancels++
    }
}

class SignInFlowTest {
    private val worlds = mutableListOf<TestWorld>()

    private fun world(build: () -> TestWorld = { TestWorld() }) = build().also { worlds += it }

    @After
    fun tearDown() = worlds.forEach { it.close() }

    private val acme = CloudWorkspace("acme", "acme.liaison.sh", "Acme")
    private val beta = CloudWorkspace("beta", "beta.liaison.sh", "Beta")

    @Test
    fun theFirstScreenIsCloudEmailAndThePasswordIsOneTapFromTheServerEmail() {
        val w = world()
        val flow = w.app.signIn.value!!
        assertEquals(SignInStep.CloudEmail, flow.state.value.step)
        w.onModel { flow.useSelfHosted() }
        w.onModel { flow.submitAddress("https://liaison.example.com/some/path") }
        eventually { flow.state.value.step == SignInStep.ServerEmail(SERVER) }
        w.onModel { flow.usePassword("ada@example.com") }
        assertEquals(SignInStep.ServerPassword(SERVER, "ada@example.com"), flow.state.value.step)
        w.onModel { flow.useCodeInstead() }
        assertEquals(SignInStep.ServerEmail(SERVER), flow.state.value.step)
    }

    @Test
    fun anAddressThatIsNotOneIsRefusedWithoutAsking() {
        val w = world()
        val flow = w.app.signIn.value!!
        w.onModel { flow.useSelfHosted() }
        w.onModel { flow.submitAddress("http://liaison.example.com") }
        assertEquals(SignInError.InvalidAddress, flow.state.value.error)
        w.onModel { flow.submitAddress("not a url") }
        assertEquals(SignInError.InvalidAddress, flow.state.value.error)
        assertTrue("nothing was asked", w.server.seen.isEmpty())
    }

    @Test
    fun aServerThatDoesNotAnswerIsUnreachableAndNotSaved() {
        val w = world()
        w.server.unreachable = true
        val flow = w.app.signIn.value!!
        w.onModel { flow.useSelfHosted() }
        w.onModel { flow.submitAddress("liaison.example.com") }
        eventually { flow.state.value.error == SignInError.Unreachable }
        assertEquals(SignInStep.SelfHosted, flow.state.value.step)
        assertFalse(w.registry.contains(SERVER))
    }

    @Test
    fun aHostThatIsNotALiaisonIsAnInvalidAddress() {
        val w = world()
        w.server.routes["/api/client-policy"] = { json("<html></html>", HttpStatusCode.NotFound) }
        val flow = w.app.signIn.value!!
        w.onModel { flow.useSelfHosted() }
        w.onModel { flow.submitAddress("liaison.example.com") }
        eventually { flow.state.value.error == SignInError.InvalidAddress }
    }

    @Test
    fun theEmailCodeSignsIn() {
        val w = world()
        w.server.ok("/api/auth/magic-link/request", """{"data":{"challengeId":"c1","message":"sent"}}""")
        w.server.ok("/api/auth/magic-link/verify", tokensJson())
        val flow = w.app.signIn.value!!
        w.onModel { flow.startAt(SERVER) }
        w.onModel { flow.submitServerEmail("ada@example.com") }
        eventually { flow.state.value.step == SignInStep.ServerCode(SERVER, "ada@example.com", "c1") }
        w.onModel { flow.submitServerCode(" 123456 ") }
        eventually { w.app.state.value.phase == AppPhase.Signed(SERVER) }
    }

    @Test
    fun aTotpAccountAsksForTheCodeThenSignsIn() {
        val w = world()
        w.server.ok("/api/auth/login", """{"data":{"totpRequired":true,"challengeToken":"tt1"}}""")
        w.server.ok("/api/auth/totp/verify", tokensJson())
        val flow = w.app.signIn.value!!
        w.onModel { flow.startAt(SERVER) }
        w.onModel { flow.usePassword("ada@example.com") }
        w.onModel { flow.submitPassword("ada@example.com", "pw") }
        eventually { flow.state.value.step == SignInStep.Totp(SERVER, "tt1") }
        w.onModel { flow.toggleRecovery() }
        assertEquals(SignInStep.Totp(SERVER, "tt1", recovery = true), flow.state.value.step)
        w.onModel { flow.toggleRecovery() }
        w.onModel { flow.submitTotp("654321") }
        eventually { w.app.state.value.phase == AppPhase.Signed(SERVER) }
    }

    @Test
    fun aWrongPasswordStaysOnTheStepWithTheWebsError() {
        val w = world()
        w.server.fail("/api/auth/login", HttpStatusCode.Unauthorized, "invalid_credentials")
        val flow = w.app.signIn.value!!
        w.onModel { flow.startAt(SERVER) }
        w.onModel { flow.usePassword("ada@example.com") }
        w.onModel { flow.submitPassword("ada@example.com", "nope") }
        eventually { flow.state.value.error == SignInError.DidNotWork }
        assertEquals(SignInStep.ServerPassword(SERVER, "ada@example.com"), flow.state.value.step)
    }

    @Test
    fun withoutACloudClientTheCloudScreenSaysUnreachableAndSelfHostedStillWorks() {
        val w = world()
        val flow = w.app.signIn.value!!
        w.onModel { flow.submitCloudEmail("ada@example.com") }
        eventually { flow.state.value.error == SignInError.CloudUnreachable }
        w.onModel { flow.useSelfHosted() }
        assertEquals(SignInStep.SelfHosted, flow.state.value.step)
    }

    @Test
    fun oneCloudWorkspaceSignsInStraightAfterTheCodeWithAPkceChallenge() {
        val cloud = FakeCloud(listOf(acme))
        val w = world { TestWorld(cloud = cloud) }
        val acmeOrigin = ServerOrigin.parse("https://acme.liaison.sh")!!
        w.server.ok("/api/auth/magic-link/verify", tokensJson())
        val flow = w.app.signIn.value!!
        w.onModel { flow.submitCloudEmail("Ada@Example.com") }
        eventually { flow.state.value.step is SignInStep.CloudCode }
        assertEquals(43, cloud.challenges.single().length)
        var verifier: String? = null
        w.server.routes["/api/auth/magic-link/verify"] = { request ->
            verifier = Regex("\"codeVerifier\":\"([^\"]+)\"").find(w.server.bodyOf(request))?.groupValues?.get(1)
            json(tokensJson())
        }
        w.onModel { flow.submitCloudCode("123456") }
        eventually { w.app.state.value.phase == AppPhase.Signed(acmeOrigin) }
        assertEquals("the redeem carries the verifier of the challenge Control got", cloud.challenges.single(), Pkce.challengeOf(verifier!!))
    }

    @Test
    fun severalCloudWorkspacesShowTheChooserWithNoSecondCode() {
        val cloud = FakeCloud(listOf(acme, beta))
        val w = world { TestWorld(cloud = cloud) }
        w.server.ok("/api/auth/magic-link/verify", tokensJson())
        val flow = w.app.signIn.value!!
        w.onModel { flow.submitCloudEmail("ada@example.com") }
        eventually { flow.state.value.step is SignInStep.CloudCode }
        w.onModel { flow.submitCloudCode("000000") }
        eventually { flow.state.value.error == SignInError.DidNotWork }
        w.onModel { flow.submitCloudCode("123456") }
        eventually { flow.state.value.step is SignInStep.CloudWorkspaces }
        w.onModel { flow.chooseWorkspace(beta) }
        eventually { w.app.state.value.phase == AppPhase.Signed(ServerOrigin.parse("https://beta.liaison.sh")!!) }
        assertEquals("one code only", 1, cloud.challenges.size)
    }

    @Test
    fun createAWorkspaceEndsOnTheNeutralWaitingScreenAndResends() {
        val signup = FakeSignup()
        val w = world { TestWorld(signup = signup) }
        val flow = w.app.signIn.value!!
        assertTrue(flow.offersCreate)
        w.onModel { flow.createWorkspace() }
        assertEquals(SignInStep.Signup, flow.state.value.step)
        w.onModel { flow.submitSignup("Acme", "Ada", "ada@example.com") }
        eventually { flow.state.value.step is SignInStep.SignupCode }
        w.onModel { flow.submitSignupCode("123456") }
        eventually { flow.state.value.step is SignInStep.SignupWaiting }
        w.onModel { flow.resendActivation() }
        eventually { (flow.state.value.step as SignInStep.SignupWaiting).resent }
        assertEquals(1, signup.resends)
    }

    @Test
    fun anExpiredSignupSaysSoAndStartsAgain() {
        val signup = FakeSignup(resendAnswer = SignupState.EXPIRED)
        val w = world { TestWorld(signup = signup) }
        val flow = w.app.signIn.value!!
        w.onModel { flow.createWorkspace() }
        w.onModel { flow.submitSignup("Acme", "Ada", "ada@example.com") }
        eventually { flow.state.value.step is SignInStep.SignupCode }
        w.onModel { flow.submitSignupCode("123456") }
        eventually { flow.state.value.step is SignInStep.SignupWaiting }
        w.onModel { flow.resendActivation() }
        eventually { (flow.state.value.step as SignInStep.SignupWaiting).expired }
        w.onModel { flow.startSignupAgain() }
        assertEquals(SignInStep.Signup, flow.state.value.step)
    }

    @Test
    fun backStepsBackAndStopsAtTheFirstScreen() {
        val w = world()
        val flow = w.app.signIn.value!!
        assertFalse(w.onModel { flow.back() })
        w.onModel { flow.useSelfHosted() }
        assertTrue(w.onModel { flow.back() })
        assertEquals(SignInStep.CloudEmail, flow.state.value.step)
    }

    @Test
    fun emailsAreCheckedLightly() {
        assertTrue(SignInFlow.looksLikeEmail("ada@example.com"))
        assertFalse(SignInFlow.looksLikeEmail("ada@example"))
        assertFalse(SignInFlow.looksLikeEmail("@example.com"))
        assertFalse(SignInFlow.looksLikeEmail("a b@example.com"))
    }

    @Test
    fun pkceIsBase64UrlSha256WithoutPadding() {
        // Computed independently (Python hashlib + urlsafe_b64encode, padding stripped).
        assertEquals("YUouM_36nIVVhOlQIfbtwTBT8_zEw_YhG6HYlPRHdNc", Pkce.challengeOf("dBjftJeZ4CVP-mJ92K9qGNy0fYEj3dI4tSvE7iE7LFc"))
        val pair = Pkce.create()
        assertEquals(43, pair.verifier.length)
        assertEquals(Pkce.challengeOf(pair.verifier), pair.challenge)
    }
}
