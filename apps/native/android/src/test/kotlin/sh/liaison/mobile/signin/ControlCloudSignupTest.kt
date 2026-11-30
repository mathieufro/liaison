// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import sh.liaison.mobile.json

/** The signup client against a fake site worker (T2.8; the worker's shapes, Control's replies). */
class ControlCloudSignupTest {
    private class Worker {
        val requests = mutableListOf<Pair<String, JsonObject>>()
        val answers = mutableMapOf<String, MutableList<Pair<HttpStatusCode, String>>>()

        fun answer(path: String, status: HttpStatusCode, body: String) {
            answers.getOrPut(path) { mutableListOf() } += status to body
        }

        val engine = MockEngine { request: HttpRequestData ->
            val path = request.url.encodedPath
            val body = Json.parseToJsonElement((request.body as TextContent).text).jsonObject
            requests += path to body
            val queue = answers[path]
            val (status, text) = if (queue.isNullOrEmpty()) HttpStatusCode.NotFound to """{"ok":false,"code":"not_found"}""" else if (queue.size == 1) queue.first() else queue.removeAt(0)
            json(text, status)
        }
    }

    private val pending = PendingSignup("su_" + "a".repeat(32), "b".repeat(64), "ada@example.com", 30, verified = true)
    private var integrityHashes = mutableListOf<String>()
    private var humanChecks = 0

    private fun client(worker: Worker, integrity: String? = "pi-token", human: String? = "ts-token") = ControlCloudSignup(
        engine = worker.engine,
        site = "https://liaison.example",
        integrity = { hash -> integrityHashes += hash; integrity },
        humanCheck = { _ -> humanChecks++; human },
        installId = { "install_123456" },
        nowSeconds = { 1_800_000_000 },
    )

    private fun JsonObject.str(key: String) = get(key)!!.jsonPrimitive.content

    @Test
    fun startSendsAPlayIntegrityProofOverTheExactPayloadText() = runBlocking {
        val worker = Worker()
        worker.answer("/api/native/signup/start", HttpStatusCode.OK, """{"ok":true,"signupId":"su_1","state":"awaiting_code","slug":"acme","resendAfterSeconds":45}""")
        val signup = client(worker).start("Acme", "Ada", "ada@example.com", "fr")
        assertEquals("su_1", signup.signupId)
        assertEquals(45, signup.resendAfterSeconds)
        assertTrue("a 256-bit secret of this device", Regex("^[0-9a-f]{64}$").matches(signup.secret))
        val (path, body) = worker.requests.single()
        assertEquals("/api/native/signup/start", path)
        val text = body.str("payload")
        assertEquals(ControlCloudSignup.sha256Hex(text), integrityHashes.single())
        val payload = Json.parseToJsonElement(text).jsonObject
        assertEquals("signup.start", payload.str("op"))
        assertEquals("android", payload.str("platform"))
        assertEquals("install_123456", payload.str("deviceId"))
        assertEquals("1800000000", payload.str("ts"))
        assertEquals("Acme", payload.str("company"))
        assertEquals(signup.secret, payload.str("secret"))
        assertEquals("fr", payload.str("locale"))
        assertEquals("play_integrity", body["attestation"]!!.jsonObject.str("kind"))
        assertEquals("pi-token", body["attestation"]!!.jsonObject.str("token"))
        assertEquals(0, humanChecks)
    }

    @Test
    fun withoutPlayIntegrityTheSpamCheckRunsInstead() = runBlocking {
        val worker = Worker()
        worker.answer("/api/native/signup/start", HttpStatusCode.OK, """{"ok":true,"signupId":"su_1","state":"awaiting_code","resendAfterSeconds":30}""")
        client(worker, integrity = null).start("Acme", "Ada", "ada@example.com", "en")
        val attestation = worker.requests.single().second["attestation"]!!.jsonObject
        assertEquals("turnstile", attestation.str("kind"))
        assertEquals("ts-token", attestation.str("token"))
    }

    @Test
    fun aBuildWithoutACloudProjectSkipsPlayIntegrity() = runBlocking {
        // BuildConfig.CLOUD_PROJECT_NUMBER is 0 unless the build sets liaison.cloudProjectNumber.
        val none = integrityFor(0) { fail("Play Integrity built without a project"); NoIntegrity }
        assertNull(none.token("ab"))
        var asked = 0L
        integrityFor(123) { asked = it; NoIntegrity }
        assertEquals(123L, asked)
    }

    @Test
    fun aRefusedPlayIntegrityTokenFallsBackToTheSpamCheck() = runBlocking {
        val worker = Worker()
        worker.answer("/api/native/signup/start", HttpStatusCode.Forbidden, """{"ok":false,"code":"attestation_failed"}""")
        worker.answer("/api/native/signup/start", HttpStatusCode.OK, """{"ok":true,"signupId":"su_1","state":"awaiting_code","resendAfterSeconds":30}""")
        client(worker).start("Acme", "Ada", "ada@example.com", "en")
        assertEquals(listOf("play_integrity", "turnstile"), worker.requests.map { it.second["attestation"]!!.jsonObject.str("kind") })
    }

    @Test
    fun aSpamCheckThatDidNotFinishSendsNothing() = runBlocking {
        val worker = Worker()
        try {
            client(worker, integrity = null, human = null).start("Acme", "Ada", "ada@example.com", "en")
            fail("expected the check to be reported")
        } catch (_: HumanCheckNotFinishedException) {
        }
        assertTrue(worker.requests.isEmpty())
    }

    @Test
    fun verifyStatusAndCancelArePlainCallsBoundByTheSecret() = runBlocking {
        val worker = Worker()
        worker.answer("/api/native/signup/verify", HttpStatusCode.OK, """{"ok":true,"state":"waiting_activation","expiresAt":"2026-12-13T00:00:00Z"}""")
        worker.answer("/api/native/signup/status", HttpStatusCode.OK, """{"ok":true,"state":"activated"}""")
        worker.answer("/api/native/signup/cancel", HttpStatusCode.OK, """{"ok":true,"state":"expired"}""")
        val c = client(worker)
        assertEquals(SignupState.WAITING_ACTIVATION, c.verify(pending, "123456"))
        assertEquals(SignupState.ACTIVATED, c.status(pending))
        c.cancel(pending)
        for ((_, body) in worker.requests) {
            assertEquals(pending.signupId, body.str("signupId"))
            assertEquals(pending.secret, body.str("secret"))
            assertNull("no proof on a plain call", body["attestation"])
        }
        assertEquals("123456", worker.requests.first().second.str("code"))
        assertTrue(integrityHashes.isEmpty())
    }

    @Test
    fun aSignupControlNoLongerKnowsReadsAsExpired() = runBlocking {
        val worker = Worker()
        val c = client(worker)
        assertEquals(SignupState.EXPIRED, c.status(pending))
        assertEquals(SignupState.EXPIRED, c.verify(pending, "123456"))
        assertEquals(SignupState.EXPIRED, c.resend(pending, "en"))
        c.cancel(pending)
    }

    @Test
    fun resendIsProvenAndAnswersTheState() = runBlocking {
        val worker = Worker()
        worker.answer("/api/native/signup/resend", HttpStatusCode.OK, """{"ok":true,"state":"waiting_activation","resendAfterSeconds":60}""")
        assertEquals(SignupState.WAITING_ACTIVATION, client(worker).resend(pending, "en"))
        val payload = Json.parseToJsonElement(worker.requests.single().second.str("payload")).jsonObject
        assertEquals("signup.resend", payload.str("op"))
        assertEquals(pending.signupId, payload.str("signupId"))
    }

    @Test
    fun refusalsAndOutagesMapToTheFlowsErrors() = runBlocking {
        val worker = Worker()
        worker.answer("/api/native/signup/verify", HttpStatusCode.BadRequest, """{"ok":false,"code":"wrong_code","attemptsLeft":4}""")
        worker.answer("/api/native/signup/status", HttpStatusCode.ServiceUnavailable, """{"ok":false,"code":"signup_unavailable"}""")
        worker.answer("/api/native/signup/resend", HttpStatusCode.TooManyRequests, """{"ok":false,"code":"rate_limited"}""")
        val c = client(worker)
        try {
            c.verify(pending, "000000"); fail()
        } catch (e: CloudRefusedException) {
            assertNull(e.retryAfterSeconds)
        }
        try {
            c.status(pending); fail()
        } catch (_: CloudUnavailableException) {
        }
        try {
            c.resend(pending, "en"); fail()
        } catch (e: CloudRefusedException) {
            assertTrue(e.retryAfterSeconds != null)
        }
    }
}
