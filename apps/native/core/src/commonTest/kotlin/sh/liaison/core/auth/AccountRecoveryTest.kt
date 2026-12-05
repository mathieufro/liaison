// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json

class AccountRecoveryTest {
    private val token = "invite-token-" + "x".repeat(16)

    @Test
    fun joiningSendsTheTokenAndNameAndStoresTheSession() = runTest {
        val server = FakeServer { json("""{"data":{"accessToken":"A1","refreshToken":"R1"}}""") }
        val api = server.api(this)
        val signIn = SignIn(api, api.auth)
        assertEquals(JoinOutcome.Joined, signIn.join(token, "  Ada  "))
        val sent = server.seen("/api/auth/register").single()
        assertEquals(token, sent.bodyString("inviteToken"))
        assertEquals("Ada", sent.bodyString("name"))
        assertNull(sent.json["password"], "passwordless: no password is sent")
        assertEquals("R1", api.auth.storedRefreshToken())
    }

    @Test
    fun joinRefusalsAreNamed() = runTest {
        for ((status, problem) in listOf(HttpStatusCode.BadRequest to JoinProblem.INVITE_INVALID, HttpStatusCode.Conflict to JoinProblem.ACCOUNT_EXISTS)) {
            val server = FakeServer { error(status, null) }
            val api = server.api(this)
            assertEquals(JoinOutcome.Refused(problem), SignIn(api, api.auth).join(token, "Ada"))
        }
        val api = FakeServer { json("{}") }.api(this)
        assertEquals(JoinOutcome.Refused(JoinProblem.NAME_REQUIRED), SignIn(api, api.auth).join(token, "   "))
    }

    @Test
    fun anInviteIsValidOrNot() = runTest {
        val ok = FakeServer { json("""{"data":{"valid":true}}""") }
        val api = ok.api(this)
        assertTrue(SignIn(api, api.auth).inviteIsValid(token))
        assertEquals("/api/auth/invites/$token/validate", ok.seen.single().path)
        val gone = FakeServer { error(HttpStatusCode.NotFound, null) }.api(this)
        assertFalse(SignIn(gone, gone.auth).inviteIsValid(token))
    }

    @Test
    fun aResetRequestSaysOnlyTheMailOutage() = runTest {
        val sent = FakeServer { json("""{"data":{"message":"ok"}}""") }.api(this)
        assertEquals(PasswordResetRequest.Sent, SignIn(sent, sent.auth).requestPasswordReset(" a@acme.test "))
        val down = FakeServer { error(HttpStatusCode.ServiceUnavailable, "EMAIL_PROVIDER_UNAVAILABLE") }.api(this)
        assertEquals(PasswordResetRequest.MailUnavailable, SignIn(down, down.auth).requestPasswordReset("a@acme.test"))
        val unknown = FakeServer { error(HttpStatusCode.BadRequest, null) }.api(this)
        assertEquals(PasswordResetRequest.Sent, SignIn(unknown, unknown.auth).requestPasswordReset("a@acme.test"), "never tells addresses apart")
    }

    @Test
    fun aNewPasswordIsCheckedThenSent() = runTest {
        val server = FakeServer { json("""{"data":{"message":"ok"}}""") }
        val api = server.api(this)
        val signIn = SignIn(api, api.auth)
        assertEquals(PasswordResetOutcome.Refused(PasswordProblem.TOO_SHORT), signIn.confirmPasswordReset(token, "short", "short"))
        assertEquals(PasswordResetOutcome.Refused(PasswordProblem.MISMATCH), signIn.confirmPasswordReset(token, "longenough1", "longenough2"))
        assertTrue(server.seen.isEmpty(), "nothing sent before the rules pass")
        assertEquals(PasswordResetOutcome.Done, signIn.confirmPasswordReset(token, "longenough1", "longenough1"))
        assertEquals(token, server.seen.single().bodyString("token"))
        val used = FakeServer { error(HttpStatusCode.BadRequest, null) }.api(this)
        assertEquals(PasswordResetOutcome.Refused(PasswordProblem.LINK_INVALID), SignIn(used, used.auth).confirmPasswordReset(token, "longenough1", "longenough1"))
    }

    @Test
    fun aResetLinkGivesItsToken() {
        assertEquals(token, PasswordResetLink.token("https://acme.liaison.sh/reset-password/confirm?token=$token"))
        assertEquals(token, PasswordResetLink.token("  $token "))
        assertNull(PasswordResetLink.token("https://acme.liaison.sh/reset-password/confirm?token=short"))
        assertNull(PasswordResetLink.token("https://acme.liaison.sh/login"))
    }

    @Test
    fun twoFactorEnrollmentWalksItsSteps() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/auth/totp/step-up" -> json("""{"data":{"sent":true}}""")
                "/api/auth/totp/setup" -> json("""{"data":{"secret":"S","otpauthUri":"otpauth://totp/x","recoveryCodes":["a","b"]}}""")
                "/api/auth/totp/confirm" -> json("""{"data":{"message":"TOTP enabled"}}""")
                else -> json("""{"data":{"accessToken":"A2","refreshToken":"R2"}}""")
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val flow = TwoFactorEnrollment(api)
        flow.sendCode()
        assertTrue(flow.state.value.codeSent)
        assertNull(server.seen.single().json["purpose"], "a two-step change has no purpose")
        flow.submitEmailCode("12")
        assertEquals(TwoFactorProblem.CODE_FORMAT, flow.state.value.error)
        flow.submitEmailCode("123 456")
        assertEquals(TwoFactorStep.SCAN, flow.state.value.step)
        assertEquals(listOf("a", "b"), flow.state.value.recoveryCodes)
        assertEquals("123456", server.seen("/api/auth/totp/setup").single().bodyString("stepUpCode"))
        flow.codesSaved()
        flow.confirm("654321")
        assertEquals(TwoFactorStep.DONE, flow.state.value.step)
        assertNull(flow.state.value.secret, "the secret is dropped once done")
    }

    @Test
    fun aWrongEmailedCodeIsSaid() = runTest {
        val api = FakeServer { error(HttpStatusCode.UnprocessableEntity, null) }.api(this)
        api.auth.saveSession("A0", "R0")
        val flow = TwoFactorEnrollment(api)
        flow.submitEmailCode("123456")
        assertEquals(TwoFactorProblem.INVALID_CODE, flow.state.value.error)
        assertEquals(TwoFactorStep.VERIFY, flow.state.value.step)
    }

    @OptIn(kotlin.io.encoding.ExperimentalEncodingApi::class)
    @Test
    fun aGatedSessionIsReadFromItsToken() {
        fun jwt(payload: String) = "x." + kotlin.io.encoding.Base64.UrlSafe.encode(payload.encodeToByteArray()).trimEnd('=') + ".y"
        assertTrue(TokenScopes.secondFactorRequired(jwt("""{"secondFactorRequired":true,"scopes":[]}""")))
        assertFalse(TokenScopes.secondFactorRequired(jwt("""{"scopes":["*"]}""")))
        assertFalse(TokenScopes.secondFactorRequired("not a jwt"))
    }
}
