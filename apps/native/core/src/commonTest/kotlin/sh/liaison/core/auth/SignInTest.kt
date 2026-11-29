// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.FakeServer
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
}
