// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.WorkspaceDeletionTiming
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json

class SignInTest {
    private fun parse(text: String) = parseSignIn(Json.parseToJsonElement(text))

    @Test
    fun parsesASession() {
        assertEquals(ParsedSignIn.Tokens("A", "R"), parse("""{"accessToken":"A","refreshToken":"R"}"""))
        assertEquals(ParsedSignIn.Tokens("A", null), parse("""{"accessToken":"A"}"""))
    }

    @Test
    fun parsesTotpRequired() {
        assertEquals(ParsedSignIn.Step(SignInResult.TotpRequired("ch")), parse("""{"totpRequired":true,"challengeToken":"ch"}"""))
    }

    @Test
    fun parsesConfirmRequired() {
        val parsed = parse("""{"confirmRequired":true,"workspace":{"name":"Acme","slug":"acme"},"account":{"email":"a@acme.test","name":"Ada"}}""")
        assertEquals(ParsedSignIn.Step(SignInResult.ConfirmRequired("Acme", "acme", "a@acme.test", "Ada")), parsed)
    }

    @Test
    fun refusesAnythingElse() {
        for (text in listOf("""{}""", """[]""", """"x"""", """{"totpRequired":true}""", """{"confirmRequired":true,"workspace":{"name":"A"}}""", """{"accessToken":""}""")) {
            assertNull(parse(text), text)
        }
    }

    private fun signInServer(verify: String) =
        FakeServer { seen ->
            when (seen.path) {
                "/api/auth/magic-link/verify", "/api/auth/login" -> json(verify)
                "/api/auth/totp/verify" -> json("""{"data":{"accessToken":"A2","refreshToken":"R2"}}""")
                "/api/auth/logout" -> json("""{"data":{"message":"ok"}}""")
                else -> json("""{"data":{"challengeId":"c1","message":"sent"}}""")
            }
        }

    @Test
    fun theCodeFlowStoresTheSession() = runTest {
        val server = signInServer("""{"data":{"accessToken":"A1","refreshToken":"R1"}}""")
        val api = server.api(this)
        val signIn = SignIn(api, api.auth)
        val challenge = signIn.requestCode("a@example.com", orgSlug = "acme")
        assertEquals("acme", server.seen.first().bodyString("orgSlug"))
        assertEquals(SignInResult.Session, signIn.verifyCode(challenge.challengeId, "123456"))
        val verify = server.seen("/api/auth/magic-link/verify").single()
        assertEquals("123456", verify.bodyString("code"))
        assertNull(verify.json["confirm"], "confirm is left out unless asked")
        assertEquals("R1", api.auth.storedRefreshToken())
        assertEquals(AuthState.SignedIn, api.auth.state.value)
    }

    @Test
    fun theTotpStepEndsInASession() = runTest {
        val server = signInServer("""{"data":{"totpRequired":true,"challengeToken":"ch"}}""")
        val api = server.api(this)
        val signIn = SignIn(api, api.auth)
        val step = signIn.password("a@example.com", "pw")
        assertIs<SignInResult.TotpRequired>(step)
        assertNull(api.auth.storedRefreshToken(), "no session before the TOTP code")
        assertEquals(SignInResult.Session, signIn.verifyTotp(step.challengeToken, code = "654321"))
        assertEquals("ch", server.seen("/api/auth/totp/verify").single().bodyString("challengeToken"))
        assertEquals("R2", api.auth.storedRefreshToken())
    }

    @Test
    fun aConfirmStepIsRepeatedWithConfirm() = runTest {
        val server = signInServer("""{"data":{"confirmRequired":true,"workspace":{"name":"Acme","slug":"acme"},"account":{"email":"a@acme.test","name":"Ada"}}}""")
        val api = server.api(this)
        val signIn = SignIn(api, api.auth)
        assertIs<SignInResult.ConfirmRequired>(signIn.verifyLinkToken("c1", "tok"))
        signIn.verifyLinkToken("c1", "tok", confirm = true)
        assertEquals("true", server.seen("/api/auth/magic-link/verify").last().bodyString("confirm"))
    }

    @Test
    fun aSessionWithoutARefreshTokenIsAServerTooOld() = runTest {
        val server = signInServer("""{"data":{"accessToken":"A1"}}""")
        val api = server.api(this)
        assertFailsWith<ApiError.ServerUpdateRequired> { SignIn(api, api.auth).verifyCode("c1", "123456") }
        assertNull(api.auth.storedRefreshToken())
    }

    @Test
    fun anUnknownAnswerIsADecodeError() = runTest {
        val server = signInServer("""{"data":{"surprise":1}}""")
        val api = server.api(this)
        assertFailsWith<ApiError.Decode> { SignIn(api, api.auth).verifyCode("c1", "123456") }
    }

    @Test
    fun logoutSendsTheTokenAndDeviceThenClearsTheSession() = runTest {
        val server = signInServer("")
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        SignIn(api, api.auth).logout(deviceId = "dev-1")
        val call = server.seen("/api/auth/logout").single()
        assertEquals("R0", call.bodyString("refreshToken"))
        assertEquals("dev-1", call.bodyString("deviceId"))
        assertNull(api.auth.storedRefreshToken())
        assertNull(server.store.get(api.auth.storageKey))
        assertEquals(AuthState.SignedOut(SignOutReason.USER), api.auth.state.value)
    }

    @Test
    fun logoutClearsTheSessionEvenWhenTheServerIsUnreachable() = runTest {
        val server = FakeServer { throw IllegalStateException("offline") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        SignIn(api, api.auth).logout(deviceId = "dev-1")
        assertNull(api.auth.storedRefreshToken())
        assertEquals(AuthState.SignedOut(SignOutReason.USER), api.auth.state.value)
    }

    @Test
    fun a429OnTheCodeSendSurfacesItsWait() = runTest {
        val server = FakeServer { json("""{"error":{"message":"Too many"}}""", HttpStatusCode.TooManyRequests, "Retry-After" to "900") }
        val api = server.api(this)
        val e = assertFailsWith<ApiError.RateLimited> { SignIn(api, api.auth).requestCode("a@example.com") }
        assertEquals(900, e.retryAfterSeconds)
    }

    @Test
    fun aCloudTokenIsRedeemedWithItsPkceVerifier() = runTest {
        val server = signInServer("""{"data":{"accessToken":"A1","refreshToken":"R1"}}""")
        val api = server.api(this)
        val pkce = Pkce.create()
        assertEquals(SignInResult.Session, SignIn(api, api.auth).verifyCloudToken("c1", "tok", pkce.verifier))
        val verify = server.seen("/api/auth/magic-link/verify").single()
        assertEquals("c1", verify.bodyString("challengeId"))
        assertEquals("tok", verify.bodyString("token"))
        assertEquals(pkce.verifier, verify.bodyString("codeVerifier"))
        assertNull(verify.json["code"])
        assertEquals("R1", api.auth.storedRefreshToken())
    }

    @Test
    fun anEmailedLinkTokenSendsNoVerifier() = runTest {
        val server = signInServer("""{"data":{"accessToken":"A1","refreshToken":"R1"}}""")
        val api = server.api(this)
        SignIn(api, api.auth).verifyLinkToken("c1", "tok")
        assertNull(server.seen("/api/auth/magic-link/verify").single().json["codeVerifier"])
    }

    private fun deletionServer(deleteAnswer: io.ktor.client.engine.mock.MockRequestHandleScope.() -> io.ktor.client.request.HttpResponseData) = FakeServer { seen ->
        when (seen.path) {
            "/api/auth/totp/step-up" -> json("""{"data":{"sent":true}}""")
            else -> deleteAnswer()
        }
    }

    @Test
    fun theDeletionCodeIsAskedForTheAccountDeletePurpose() = runTest {
        val server = deletionServer { json("{}") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertEquals(true, SignIn(api, api.auth).requestDeletionCode().sent)
        val call = server.seen("/api/auth/totp/step-up").single()
        assertEquals("account_delete", call.bodyString("purpose"))
        assertEquals("Bearer A0", call.header("Authorization"))
    }

    @Test
    fun deletingTheAccountSendsTheCodeThenEndsTheSessionHere() = runTest {
        val server = deletionServer { json("""{"data":{"deleted":true,"approvalsCancelled":2}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertEquals(AccountDeletion.AccountDeleted, SignIn(api, api.auth).deleteAccount("123456"))
        assertEquals("123456", server.seen("/api/auth/account/delete").single().bodyString("stepUpCode"))
        assertNull(api.auth.storedRefreshToken())
        assertEquals(AuthState.SignedOut(SignOutReason.ACCOUNT_DELETED), api.auth.state.value)
    }

    @Test
    fun theAccountPasswordConfirmsTheDeletionInsteadOfTheCode() = runTest {
        val server = deletionServer { json("""{"data":{"deleted":true,"approvalsCancelled":0}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertEquals(AccountDeletion.AccountDeleted, SignIn(api, api.auth).deleteAccountWithPassword("s3cret pass"))
        val call = server.seen("/api/auth/account/delete").single()
        assertEquals("s3cret pass", call.bodyString("currentPassword"))
        assertNull(call.bodyString("stepUpCode"))
        assertTrue(server.seen("/api/auth/totp/step-up").isEmpty())
        assertEquals(AuthState.SignedOut(SignOutReason.ACCOUNT_DELETED), api.auth.state.value)
    }

    @Test
    fun aWrongPasswordKeepsTheSession() = runTest {
        val server = FakeServer { error(HttpStatusCode.UnprocessableEntity, null, "Invalid password") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.Http> { SignIn(api, api.auth).deleteWorkspaceAndAccountWithPassword("nope") }
        assertEquals(422, e.status)
        assertEquals("nope", server.seen("/api/auth/account/delete-workspace").single().bodyString("currentPassword"))
        assertEquals("R0", api.auth.storedRefreshToken())
    }

    @Test
    fun theLastAdminIsRefusedAndKeepsTheSession() = runTest {
        val server = FakeServer { error(HttpStatusCode.Conflict, "LAST_ADMIN", "Make another member an admin first") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.Http> { SignIn(api, api.auth).deleteAccount("123456") }
        assertEquals(409, e.status)
        assertEquals("LAST_ADMIN", e.code)
        assertEquals("R0", api.auth.storedRefreshToken())
        assertEquals(AuthState.SignedIn, api.auth.state.value)
    }

    @Test
    fun aCloudWorkspaceIsClosedWithTheDateItIsDeleted() = runTest {
        val server = FakeServer { json("""{"data":{"deleted":true,"workspace":"closed","deleteAfter":"2026-12-29T10:00:00Z"}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val result = SignIn(api, api.auth).deleteWorkspaceAndAccount("654321")
        assertEquals(AccountDeletion.WorkspaceClosed("2026-12-29T10:00:00Z"), result)
        val call = server.seen("/api/auth/account/delete-workspace").single()
        assertEquals("654321", call.bodyString("stepUpCode"))
        assertEquals(AuthState.SignedOut(SignOutReason.ACCOUNT_DELETED), api.auth.state.value)
    }

    @Test
    fun aSelfHostedWorkspaceStartsDeletingNow() = runTest {
        val server = FakeServer { json("""{"data":{"deleted":true,"workspace":"deleting"}}""") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        assertEquals(AccountDeletion.WorkspaceDeleting, SignIn(api, api.auth).deleteWorkspaceAndAccount("654321"))
        assertNull(api.auth.storedRefreshToken())
    }

    @Test
    fun aWorkspaceWithOtherMembersIsRefusedAndKeepsTheSession() = runTest {
        val server = FakeServer { error(HttpStatusCode.Conflict, "NOT_SOLE_MEMBER") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.Http> { SignIn(api, api.auth).deleteWorkspaceAndAccount("654321") }
        assertEquals("NOT_SOLE_MEMBER", e.code)
        assertEquals(AuthState.SignedIn, api.auth.state.value)
    }

    @Test
    fun theSoleMemberRefusalCarriesTheServersWorkspaceTiming() = runTest {
        val deferred = FakeServer {
            error(HttpStatusCode.Conflict, "SOLE_MEMBER", extra = ""","workspaceDeletion":{"timing":"deferred","afterDays":30}""")
        }
        val api = deferred.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.Http> { SignIn(api, api.auth).deleteAccount("123456") }
        assertEquals("SOLE_MEMBER", e.code)
        assertEquals(WorkspaceDeletionTiming.Deferred(30), e.workspaceDeletion)

        val immediate = FakeServer {
            error(HttpStatusCode.Conflict, "SOLE_MEMBER", extra = ""","workspaceDeletion":{"timing":"immediate"}""")
        }
        val api2 = immediate.api(this)
        api2.auth.saveSession("A0", "R0")
        val e2 = assertFailsWith<ApiError.Http> { SignIn(api2, api2.auth).deleteAccount("123456") }
        assertEquals(WorkspaceDeletionTiming.Immediate, e2.workspaceDeletion)
    }

    @Test
    fun aTimingThisBuildDoesNotKnowKeepsTheRefusalCode() = runTest {
        val server = FakeServer {
            error(HttpStatusCode.Conflict, "SOLE_MEMBER", extra = ""","workspaceDeletion":{"timing":"someday"}""")
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.Http> { SignIn(api, api.auth).deleteAccount("123456") }
        assertEquals("SOLE_MEMBER", e.code)
        assertNull(e.workspaceDeletion)
    }

    @Test
    fun theDaysWrongCodeCeilingIsARateLimitWithItsCode() = runTest {
        val server = FakeServer { error(HttpStatusCode.TooManyRequests, "STEP_UP_CODES_EXHAUSTED", "Too many wrong codes today.") }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val e = assertFailsWith<ApiError.RateLimited> { SignIn(api, api.auth).deleteAccount("123456") }
        assertEquals("STEP_UP_CODES_EXHAUSTED", e.code)
    }
}
