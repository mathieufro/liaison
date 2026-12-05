// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.auth.Pkce
import sh.liaison.core.auth.RetryDelay
import sh.liaison.core.cloud.CloudSignInException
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

/** A Control stand-in whose code sends answer in turn and whose token may name [tokenHost]. */
class ScriptedCloud(
    private val workspace: CloudWorkspace,
    private val sends: MutableList<() -> CloudCodeSent>,
    private val tokenHost: String = workspace.host,
) : CloudSignIn {
    val challenges = mutableListOf<String>()

    override suspend fun requestCode(email: String, codeChallenge: String, locale: String): CloudCodeSent {
        val answer = sends.removeAt(0)()
        challenges += codeChallenge
        return answer
    }

    override suspend fun verifyCode(requestId: String, email: String, code: String): CloudVerified =
        if (code == "123456") CloudVerified(listOf(workspace), "sel-$requestId") else throw CloudRefusedException()

    override suspend fun select(requestId: String, selectToken: String, slug: String): CloudSignInToken =
        CloudSignInToken(tokenHost, "ch-$requestId", "tok-$requestId", "2026-11-29T12:05:00Z")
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
    fun aPastedInvitationLinkOpensItsJoinScreenOverThatServersSignIn() {
        val w = world()
        val flow = w.app.signIn.value!!
        val token = "invite-token-for-tests-0000"
        w.server.ok("/api/auth/invites/$token/validate", """{"data":{"valid":true}}""")
        w.onModel { flow.useSelfHosted() }
        w.onModel { flow.submitAddress("https://liaison.example.com/register?token=$token") }
        eventually { flow.state.value.step == SignInStep.Join(SERVER, token, valid = true) }
        assertTrue(flow.back())
        assertEquals("back is that server's sign-in", SignInStep.ServerEmail(SERVER), flow.state.value.step)
    }

    @Test
    fun aJoinRefusalIsNamedAndAnAdminWhoMustSetUpTwoStepGetsTheGateFirst() {
        val w = world()
        val flow = w.app.signIn.value!!
        val token = "invite-token-for-tests-0000"
        w.server.ok("/api/auth/invites/$token/validate", """{"data":{"valid":true}}""")
        w.server.fail("/api/auth/register", HttpStatusCode.Conflict, "exists")
        w.onModel { flow.startJoin(SERVER, token) }
        eventually { (flow.state.value.step as? SignInStep.Join)?.valid == true }
        w.onModel { flow.submitJoin("Ada") }
        eventually { flow.state.value.error == SignInError.Problem("native.join.accountExists") }
        val gated = "x." + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString("""{"sub":"u1","secondFactorRequired":true}""".toByteArray()) + ".y"
        w.server.ok("/api/auth/register", tokensJson(access = gated))
        w.onModel { flow.submitJoin("Ada") }
        eventually { w.app.state.value.phase == AppPhase.SecondFactorRequired(SERVER) }
        w.onModel { w.app.secondFactorDone(SERVER) }
        eventually { w.app.state.value.phase == AppPhase.SecondFactorRequired(SERVER) }
        w.onModel { w.app.leaveSecondFactorGate(SERVER) }
        eventually { w.app.state.value.phase == AppPhase.Onboarding }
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
    fun aSelfHostedCodeWaitsTheSameAsOnIosBeforeANewOne() {
        // P2W-16: a self-hosted server names no wait; both apps use the core's (60 s), not 30.
        val w = world()
        w.server.ok("/api/auth/magic-link/request", """{"data":{"challengeId":"c1","message":"sent"}}""")
        val flow = w.app.signIn.value!!
        w.onModel { flow.startAt(SERVER) }
        w.onModel { flow.submitServerEmail("ada@example.com") }
        eventually { flow.state.value.step is SignInStep.ServerCode }
        val step = flow.state.value.step as SignInStep.ServerCode
        assertEquals(60, sh.liaison.core.auth.DEFAULT_CODE_RESEND_SECONDS)
        assertEquals(sh.liaison.core.auth.DEFAULT_CODE_RESEND_SECONDS, step.resendAfterSeconds)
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

    /** A password sign-in at the TOTP step whose verify answers [status] with [code] (P8-F34/F35). */
    private fun atTotpRefused(status: HttpStatusCode, code: String, retryAfter: String? = null): Pair<TestWorld, SignInFlow> {
        val w = world()
        w.server.ok("/api/auth/login", """{"data":{"totpRequired":true,"challengeToken":"tt1"}}""")
        w.server.routes["/api/auth/totp/verify"] = {
            respond(
                """{"error":{"code":"$code","message":"nope"}}""",
                status,
                if (retryAfter == null) headersOf(HttpHeaders.ContentType, "application/json")
                else headersOf(HttpHeaders.ContentType to listOf("application/json"), HttpHeaders.RetryAfter to listOf(retryAfter)),
            )
        }
        val flow = w.app.signIn.value!!
        w.onModel { flow.startAt(SERVER) }
        w.onModel { flow.usePassword("ada@example.com") }
        w.onModel { flow.submitPassword("ada@example.com", "pw") }
        eventually { flow.state.value.step == SignInStep.Totp(SERVER, "tt1") }
        w.onModel { flow.submitTotp("000000") }
        return w to flow
    }

    @Test
    fun aTotpLockoutGoesBackToTheStepBeforeWithTheWaitInMinutes() {
        val (_, flow) = atTotpRefused(HttpStatusCode.TooManyRequests, "TOTP_LOCKED", retryAfter = "3525")
        eventually { flow.state.value.error == SignInError.TooManyAttempts(3525) }
        assertTrue(flow.state.value.step !is SignInStep.Totp)
        assertEquals(RetryDelay("kernel.retryDelay.minutes", 59), RetryDelay.of(3525))
    }

    @Test
    fun aSpentTotpChallengeGoesBackToTheStepBefore() {
        val (_, flow) = atTotpRefused(HttpStatusCode.Unauthorized, "TOTP_CHALLENGE_EXPIRED")
        eventually { flow.state.value.error == SignInError.SignInExpired }
        assertTrue(flow.state.value.step !is SignInStep.Totp)
    }

    @Test
    fun theDaysWrongCodesTurnTheStepToARecoveryCode() {
        val (_, flow) = atTotpRefused(HttpStatusCode.TooManyRequests, "TOTP_CODES_EXHAUSTED", retryAfter = "7200")
        eventually { flow.state.value.error == SignInError.TotpCodesExhausted }
        assertEquals(SignInStep.Totp(SERVER, "tt1", recovery = true), flow.state.value.step)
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
    fun thePasswordIsOneTapFromTheCloudEmailAndSignsInToTheNamedWorkspace() {
        val w = world()
        val flow = w.app.signIn.value!!
        w.server.ok("/api/auth/login", tokensJson())
        w.onModel { flow.useCloudPassword(" ada@example.com ") }
        assertEquals(SignInStep.CloudPassword("ada@example.com"), flow.state.value.step)
        w.onModel { flow.submitCloudPassword("not a slug!", "ada@example.com", "pw") }
        assertEquals(SignInError.InvalidWorkspace, flow.state.value.error)
        w.onModel { flow.submitCloudPassword("https://Acme.liaison.sh/x", "ada@example.com", "pw") }
        val acmeOrigin = ServerOrigin.parse("https://acme.liaison.sh")!!
        eventually { w.app.state.value.phase == AppPhase.Signed(acmeOrigin) }
    }

    @Test
    fun cloudRefusalsShowTheirOwnLines() {
        val answers = listOf(
            sh.liaison.core.cloud.CloudSignInException.NewCodeNeeded() to SignInError.CodeExpired,
            sh.liaison.core.cloud.CloudSignInException.CheckNotFinished() to SignInError.CheckNotFinished,
            sh.liaison.core.cloud.CloudSignInException.RateLimited(30) to SignInError.TooManyAttempts(30),
            sh.liaison.core.cloud.CloudSignInException.WrongCode(2) to SignInError.DidNotWork,
            sh.liaison.core.cloud.CloudSignInException.Unavailable() to SignInError.CloudUnreachable,
        )
        for ((thrown, shown) in answers) {
            val cloud = object : CloudSignIn {
                override suspend fun requestCode(email: String, codeChallenge: String, locale: String): CloudCodeSent = throw thrown
                override suspend fun verifyCode(requestId: String, email: String, code: String): CloudVerified = throw thrown
                override suspend fun select(requestId: String, selectToken: String, slug: String): CloudSignInToken = throw thrown
            }
            val w = world { TestWorld(cloud = cloud) }
            val flow = w.app.signIn.value!!
            w.onModel { flow.submitCloudEmail("ada@example.com") }
            eventually(message = "$thrown") { flow.state.value.error == shown }
        }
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

    /** Records the verifier the workspace's magic-link/verify got. */
    private fun recordVerifier(w: TestWorld, body: String = tokensJson()): () -> String? {
        var verifier: String? = null
        w.server.routes["/api/auth/magic-link/verify"] = { request ->
            verifier = Regex("\"codeVerifier\":\"([^\"]+)\"").find(w.server.bodyOf(request))?.groupValues?.get(1)
            json(body)
        }
        return { verifier }
    }

    @Test
    fun aFailedResendKeepsTheFirstCodesVerifier() {
        // P2S-1: a resend refused (rate limit) must not replace the pair the first code went with.
        val cloud = ScriptedCloud(acme, mutableListOf({ CloudCodeSent("req1", 30) }, { throw CloudSignInException.RateLimited(60) }))
        val w = world { TestWorld(cloud = cloud) }
        val verifier = recordVerifier(w)
        val flow = w.app.signIn.value!!
        w.onModel { flow.submitCloudEmail("ada@example.com") }
        eventually { flow.state.value.step is SignInStep.CloudCode }
        w.onModel { flow.resendCloudCode() }
        eventually { flow.state.value.error == SignInError.TooManyAttempts(60) }
        assertEquals("req1", (flow.state.value.step as SignInStep.CloudCode).requestId)
        w.onModel { flow.submitCloudCode("123456") }
        eventually { w.app.state.value.phase == AppPhase.Signed(ServerOrigin.parse("https://acme.liaison.sh")!!) }
        assertEquals(cloud.challenges.single(), Pkce.challengeOf(verifier()!!))
    }

    @Test
    fun aResentCodeGoesWithAFreshPairAndRedeemsWithIt() {
        val cloud = ScriptedCloud(acme, mutableListOf({ CloudCodeSent("req1", 30) }, { CloudCodeSent("req2", 30) }))
        val w = world { TestWorld(cloud = cloud) }
        val verifier = recordVerifier(w)
        val flow = w.app.signIn.value!!
        w.onModel { flow.submitCloudEmail("ada@example.com") }
        eventually { flow.state.value.step is SignInStep.CloudCode }
        w.onModel { flow.resendCloudCode() }
        eventually { (flow.state.value.step as SignInStep.CloudCode).requestId == "req2" }
        assertEquals(2, cloud.challenges.toSet().size)
        w.onModel { flow.submitCloudCode("123456") }
        eventually { w.app.state.value.phase == AppPhase.Signed(ServerOrigin.parse("https://acme.liaison.sh")!!) }
        assertEquals(cloud.challenges.last(), Pkce.challengeOf(verifier()!!))
    }

    @Test
    fun aTokenForAnotherWorkspaceThanThePickedOneIsNotRedeemed() {
        // P2S-7: Control naming another workspace is a mis-route; nothing is redeemed there.
        val cloud = ScriptedCloud(acme, mutableListOf({ CloudCodeSent("req1", 30) }), tokenHost = "beta.liaison.sh")
        val w = world { TestWorld(cloud = cloud) }
        w.server.ok("/api/auth/magic-link/verify", tokensJson())
        val flow = w.app.signIn.value!!
        w.onModel { flow.submitCloudEmail("ada@example.com") }
        eventually { flow.state.value.step is SignInStep.CloudCode }
        w.onModel { flow.submitCloudCode("123456") }
        eventually { flow.state.value.error == SignInError.DidNotWork }
        assertFalse(w.server.seen.contains("/api/auth/magic-link/verify"))
        assertFalse(w.app.state.value.phase is AppPhase.Signed)
    }

    @Test
    fun aCloudTokenThatAsksToConfirmEndsWithoutAConfirmStep() {
        // P2S-8: the Cloud token's confirm would need the verifier again; it fails closed instead.
        val cloud = ScriptedCloud(acme, mutableListOf({ CloudCodeSent("req1", 30) }))
        val w = world { TestWorld(cloud = cloud) }
        w.server.ok("/api/auth/magic-link/verify", """{"data":{"confirmRequired":true,"workspace":{"name":"Acme","slug":"acme"},"account":{"email":"a@acme.test","name":"Ada"}}}""")
        val flow = w.app.signIn.value!!
        w.onModel { flow.submitCloudEmail("ada@example.com") }
        eventually { flow.state.value.step is SignInStep.CloudCode }
        w.onModel { flow.submitCloudCode("123456") }
        eventually { flow.state.value.error == SignInError.DidNotWork }
        assertTrue(flow.state.value.step is SignInStep.CloudCode)
    }

    @Test
    fun aKnownAndAnUnknownEmailLeadToTheSameScreen() {
        // The flow adds nothing of its own (Control's uniformity is its own API test).
        val cloud = FakeCloud(listOf(acme))
        val steps = listOf("ada@example.com", "nobody@nowhere.test").map { email ->
            val w = world { TestWorld(cloud = cloud) }
            val flow = w.app.signIn.value!!
            w.onModel { flow.submitCloudEmail(email) }
            eventually { flow.state.value.step is SignInStep.CloudCode }
            (flow.state.value.step as SignInStep.CloudCode).copy(email = "") to flow.state.value.error
        }
        assertEquals(steps[0], steps[1])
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
