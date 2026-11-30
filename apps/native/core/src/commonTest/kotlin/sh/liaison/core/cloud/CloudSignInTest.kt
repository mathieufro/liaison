// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cloud

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.Seen
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.api.tokens
import sh.liaison.core.auth.AuthState
import sh.liaison.core.auth.Pkce
import sh.liaison.core.auth.SignIn
import sh.liaison.core.auth.SignInResult
import sh.liaison.core.platform.ClientPlatform

/** A fake device: a queue of platform proofs, a Turnstile token, and what it was told. */
private class FakeAttestation(
    var proofs: MutableList<DeviceProof?> = mutableListOf(),
    var turnstile: String? = "ts-token",
) : DeviceAttestation {
    val payloads = mutableListOf<Pair<String, Boolean>>()
    val settled = mutableListOf<Pair<DeviceProof, Boolean>>()
    var humanChecks = 0

    override suspend fun platformProof(payload: String, afterRefusal: Boolean): DeviceProof? {
        payloads += payload to afterRefusal
        return if (proofs.isEmpty()) null else proofs.removeAt(0)
    }

    override suspend fun humanCheck(locale: String): String? {
        humanChecks++
        return turnstile
    }

    override fun proofSettled(proof: DeviceProof, accepted: Boolean) {
        settled += proof to accepted
    }
}

/** The Cloud site (worker + Control) as the apps see it. */
private class FakeControl(val handler: suspend MockRequestHandleScope.(Seen) -> HttpResponseData) {
    val seen = mutableListOf<Seen>()
    val engine = MockEngine { request ->
        val s = Seen(request)
        seen += s
        handler(s)
    }

    fun client(attestation: DeviceAttestation, platform: ClientPlatform = ClientPlatform.ANDROID) =
        ControlCloudSignIn(engine, "https://liaison.sh", platform, attestation, { "install-123456" }, { 1_800_000_000L })
}

private fun MockRequestHandleScope.reply(body: String, status: HttpStatusCode = HttpStatusCode.OK, retryAfter: String? = null): HttpResponseData =
    respond(
        body,
        status,
        headersOf(*listOfNotNull(HttpHeaders.ContentType to listOf("application/json"), retryAfter?.let { "Retry-After" to listOf(it) }).toTypedArray()),
    )

private fun Seen.payload(): JsonObject = Json.parseToJsonElement(json["payload"]!!.jsonPrimitive.content).jsonObject

private fun Seen.attestation(): JsonObject = json["attestation"]!!.jsonObject

private const val SENT = """{"ok":true,"requestId":"req-1","resendAfterSeconds":45}"""
private const val ONE_ORG = """{"ok":true,"selectToken":"sel-1","orgs":[{"slug":"acme","host":"acme.liaison.sh","name":"Acme"}]}"""

class CloudSignInTest {
    @Test
    fun theCodeRequestCarriesThePayloadAndThePlatformProofOverIt() = runTest {
        val device = FakeAttestation(mutableListOf(DeviceProof.PlayIntegrity("pi-token")))
        val control = FakeControl { reply(SENT) }
        val sent = control.client(device).requestCode("ada@acme.test", "c".repeat(43), "fr")

        assertEquals(CloudCodeSent("req-1", 45), sent)
        val request = control.seen.single()
        assertEquals("/api/native/signin/request", request.path)
        // The proof covers the exact text that was sent.
        assertEquals(device.payloads.single().first, request.json["payload"]!!.jsonPrimitive.content)
        val payload = request.payload()
        assertEquals("signin.request", payload["op"]!!.jsonPrimitive.content)
        assertEquals("1800000000", payload["ts"]!!.jsonPrimitive.content)
        assertEquals("install-123456", payload["deviceId"]!!.jsonPrimitive.content)
        assertEquals("android", payload["platform"]!!.jsonPrimitive.content)
        assertEquals("ada@acme.test", payload["email"]!!.jsonPrimitive.content)
        assertEquals("c".repeat(43), payload["codeChallenge"]!!.jsonPrimitive.content)
        assertEquals("fr", payload["locale"]!!.jsonPrimitive.content)
        assertEquals("play_integrity", request.attestation()["kind"]!!.jsonPrimitive.content)
        assertEquals("pi-token", request.attestation()["token"]!!.jsonPrimitive.content)
        assertEquals(listOf<Pair<DeviceProof, Boolean>>(DeviceProof.PlayIntegrity("pi-token") to true), device.settled)
        assertEquals(0, device.humanChecks)
    }

    @Test
    fun appAttestSendsTheKeyAttestationThenAnAssertion() = runTest {
        val device = FakeAttestation(mutableListOf(DeviceProof.AppAttestKey("kid", "att"), DeviceProof.AppAttestAssertion("kid", "asr")))
        val control = FakeControl { reply(SENT) }
        val client = control.client(device, ClientPlatform.IOS)
        client.requestCode("ada@acme.test", "c".repeat(43), "en")
        client.requestCode("ada@acme.test", "c".repeat(43), "en")
        val (first, second) = control.seen.map { it.attestation() }
        assertEquals("app_attest", first["kind"]!!.jsonPrimitive.content)
        assertEquals("att", first["attestation"]!!.jsonPrimitive.content)
        assertNull(first["assertion"])
        assertEquals("asr", second["assertion"]!!.jsonPrimitive.content)
        assertEquals("ios", control.seen.first().payload()["platform"]!!.jsonPrimitive.content)
    }

    @Test
    fun aRefusedProofIsRetriedOnceFreshThenTheHumanCheckWithItsOwnPayload() = runTest {
        val device = FakeAttestation(mutableListOf(DeviceProof.AppAttestAssertion("old", "a1"), DeviceProof.AppAttestKey("new", "att")))
        val control = FakeControl { seen ->
            if (seen.attestation()["kind"]!!.jsonPrimitive.content == "turnstile") reply(SENT)
            else reply("""{"ok":false,"code":"attestation_failed"}""", HttpStatusCode.Forbidden)
        }
        control.client(device, ClientPlatform.IOS).requestCode("ada@acme.test", "c".repeat(43), "en")

        assertEquals(listOf(false, true), device.payloads.map { it.second })
        assertEquals(listOf(false, false), device.settled.map { it.second })
        assertEquals(1, device.humanChecks)
        assertEquals(3, control.seen.size)
        assertEquals("ts-token", control.seen.last().attestation()["token"]!!.jsonPrimitive.content)
    }

    @Test
    fun noPlatformProofGoesStraightToTheHumanCheck() = runTest {
        val device = FakeAttestation()
        val control = FakeControl { reply(SENT) }
        control.client(device).requestCode("ada@acme.test", "c".repeat(43), "en")
        assertEquals("turnstile", control.seen.single().attestation()["kind"]!!.jsonPrimitive.content)
    }

    @Test
    fun nothingIsSentWithoutAnyCheck() = runTest {
        val device = FakeAttestation(turnstile = null)
        val control = FakeControl { reply(SENT) }
        assertFailsWith<CloudSignInException.CheckNotFinished> { control.client(device).requestCode("a@b.test", "c".repeat(43), "en") }
        assertTrue(control.seen.isEmpty())
    }

    @Test
    fun aRefusedHumanCheckIsNotFinished() = runTest {
        val control = FakeControl { reply("""{"ok":false,"code":"attestation_failed"}""", HttpStatusCode.Forbidden) }
        assertFailsWith<CloudSignInException.CheckNotFinished> { control.client(FakeAttestation()).requestCode("a@b.test", "c".repeat(43), "en") }
    }

    @Test
    fun aProofIsSettledAcceptedOnlyWhenTheSiteAnsweredOk() = runTest {
        // A 429, a 5xx or `signin_unavailable` may come before the site checked or stored the
        // proof: the key's state stays as it was (P2S-3).
        val answers = listOf(
            Triple("""{"ok":false,"code":"rate_limited"}""", HttpStatusCode.TooManyRequests, CloudSignInException.RateLimited::class),
            Triple("""{"ok":false,"code":"signin_unavailable"}""", HttpStatusCode.ServiceUnavailable, CloudSignInException.Unavailable::class),
            Triple("<html>", HttpStatusCode.BadGateway, CloudSignInException.Unavailable::class),
        )
        for ((body, status, thrown) in answers) {
            val device = FakeAttestation(mutableListOf(DeviceProof.AppAttestKey("kid", "att")))
            val control = FakeControl { reply(body, status) }
            val error = runCatching { control.client(device, ClientPlatform.IOS).requestCode("a@b.test", "c".repeat(43), "en") }.exceptionOrNull()
            assertTrue(thrown.isInstance(error), "$status: $error")
            assertEquals(emptyList(), device.settled, "$status leaves the key unsettled")
            assertEquals(0, device.humanChecks)
        }
    }

    @Test
    fun anUnknownEmailGetsTheSameAnswerAndItsCodeNeverVerifies() = runTest {
        // Control answers the request uniformly; no code went out, so any code is refused.
        val control = FakeControl { seen ->
            when (seen.path) {
                "/api/native/signin/request" -> reply(SENT)
                else -> reply("""{"ok":false,"code":"wrong_code","attemptsLeft":4}""", HttpStatusCode.BadRequest)
            }
        }
        val client = control.client(FakeAttestation(mutableListOf(DeviceProof.PlayIntegrity("t"), DeviceProof.PlayIntegrity("t"))))
        val known = client.requestCode("ada@acme.test", "c".repeat(43), "en")
        val unknown = client.requestCode("nobody@nowhere.test", "c".repeat(43), "en")
        // The client adds nothing of its own: same result, and the two requests differ only
        // by the email (Control's uniformity and timing are its own API tests).
        assertEquals(known, unknown)
        assertEquals(CloudCodeSent("req-1", 45), unknown)
        val (a, b) = control.seen.map { it.payload() }
        assertEquals(a.keys, b.keys)
        assertEquals(setOf("email"), a.keys.filter { a[it] != b[it] }.toSet())
        assertEquals(control.seen[0].path, control.seen[1].path)
        val wrong = assertFailsWith<CloudSignInException.WrongCode> { client.verifyCode("req-1", "nobody@nowhere.test", "123456") }
        assertEquals(4, wrong.attemptsLeft)
    }

    @Test
    fun spentCodesAndRequestsAskForANewCode() = runTest {
        for (code in listOf("code_expired", "code_used", "code_locked", "not_found")) {
            val control = FakeControl { reply("""{"ok":false,"code":"$code"}""", if (code == "not_found") HttpStatusCode.NotFound else HttpStatusCode.BadRequest) }
            assertFailsWith<CloudSignInException.NewCodeNeeded>(code) { control.client(FakeAttestation()).verifyCode("req-1", "a@b.test", "123456") }
        }
    }

    @Test
    fun theWorkspacesComeOnlyAfterTheCodeAndForeignHostsAreDropped() = runTest {
        val control = FakeControl {
            reply("""{"ok":true,"selectToken":"sel-1","orgs":[{"slug":"acme","host":"acme.liaison.sh","name":"Acme"},{"slug":"evil","host":"evil.example.com","name":"Evil"},{"slug":"apex","host":"liaison.sh"}]}""")
        }
        val verified = control.client(FakeAttestation()).verifyCode("req-1", "ada@acme.test", "123456")
        assertEquals(CloudVerified(listOf(CloudWorkspace("acme", "acme.liaison.sh", "Acme")), "sel-1"), verified)
        assertEquals("123456", control.seen.single().bodyString("code"))
    }

    @Test
    fun onlyOneAsciiLabelUnderTheCloudDomainIsAWorkspaceHost() = runTest {
        // P2S-6: Unicode and IDN labels, deeper names, look-alikes, ports, case, a trailing
        // dot, userinfo and paths are all dropped.
        val refused = listOf(
            "ünï.liaison.sh", "xn--bcher-kva.liaison.sh", "a.b.liaison.sh", "evil-liaison.sh", "liaison.sh.evil.com",
            "acme.liaison.sh:8443", "ACME.liaison.sh", "acme.liaison.sh.", "u@acme.liaison.sh", "acme.liaison.sh/x",
            "-acme.liaison.sh", "acme-.liaison.sh", "${"a".repeat(64)}.liaison.sh", ".liaison.sh", "liaison.sh", "acme_1.liaison.sh",
        )
        val orgs = (refused.map { it to it } + listOf("acme-2" to "acme-2.liaison.sh", "a63" to "${"a".repeat(63)}.liaison.sh"))
            .joinToString(",") { (slug, host) -> """{"slug":${Json.encodeToString(String.serializer(), slug)},"host":${Json.encodeToString(String.serializer(), host)}}""" }
        val control = FakeControl { reply("""{"ok":true,"selectToken":"sel-1","orgs":[$orgs]}""") }
        val verified = control.client(FakeAttestation()).verifyCode("req-1", "ada@acme.test", "123456")
        assertEquals(listOf("acme-2.liaison.sh", "${"a".repeat(63)}.liaison.sh"), verified.workspaces.map { it.host })
        for (host in refused) {
            val select = FakeControl { reply("""{"ok":true,"host":${Json.encodeToString(String.serializer(), host)},"challengeId":"ch","token":"tok"}""") }
            assertFailsWith<CloudSignInException.Refused>(host) { select.client(FakeAttestation()).select("req-1", "sel-1", "acme") }
        }
    }

    @Test
    fun aTokenForAnotherWorkspaceThanThePickedOneIsRefused() = runTest {
        // P2S-7: Control answering with another workspace's host is a mis-route, never a switch.
        val acme = CloudWorkspace("acme", "acme.liaison.sh", "Acme")
        val control = FakeControl { reply("""{"ok":true,"host":"beta.liaison.sh","challengeId":"ch","token":"tok"}""") }
        val refused = assertFailsWith<CloudSignInException.Refused> { control.client(FakeAttestation()).select("req-1", "sel-1", acme) }
        assertEquals("wrong_workspace", refused.code)
        assertEquals("acme", control.seen.single().bodyString("slug"))
        val right = FakeControl { reply("""{"ok":true,"host":"acme.liaison.sh","challengeId":"ch","token":"tok"}""") }
        assertEquals("acme.liaison.sh", right.client(FakeAttestation()).select("req-1", "sel-1", acme).host)
    }

    @Test
    fun aTokenForAHostOutsideLiaisonCloudIsRefused() = runTest {
        val control = FakeControl { reply("""{"ok":true,"host":"acme.example.com","challengeId":"ch","token":"tok","expiresAt":"2026-12-01T00:00:00Z"}""") }
        assertFailsWith<CloudSignInException.Refused> { control.client(FakeAttestation()).select("req-1", "sel-1", "acme") }
    }

    @Test
    fun rateLimitsAndOutagesAreTyped() = runTest {
        val limited = FakeControl { reply("""{"ok":false,"code":"rate_limited"}""", HttpStatusCode.TooManyRequests, retryAfter = "90") }
        assertEquals(90L, assertFailsWith<CloudSignInException.RateLimited> { limited.client(FakeAttestation()).verifyCode("r", "a@b.test", "1") }.retryAfterSeconds)
        val down = FakeControl { reply("""{"ok":false,"code":"cell_unavailable"}""", HttpStatusCode.ServiceUnavailable) }
        assertFailsWith<CloudSignInException.Unavailable> { down.client(FakeAttestation()).select("r", "s", "acme") }
        val broken = FakeControl { reply("<html>", HttpStatusCode.BadGateway) }
        assertFailsWith<CloudSignInException.Unavailable> { broken.client(FakeAttestation()).verifyCode("r", "a@b.test", "1") }
        val offline = FakeControl { throw IllegalStateException("no route") }
        assertFailsWith<CloudSignInException.Offline> { offline.client(FakeAttestation()).verifyCode("r", "a@b.test", "1") }
    }

    // ---- the whole chain: Control, then the workspace's magic-link/verify with the verifier --------

    /** A cell that redeems one token once, only with the verifier of the challenge Control stored. */
    private fun cell(challenge: () -> String, totp: Boolean = false, expired: Boolean = false): FakeServer {
        var spent = false
        return FakeServer { seen ->
            when (seen.path) {
                "/api/auth/magic-link/verify" -> {
                    val verifier = seen.bodyString("codeVerifier")
                    when {
                        expired || spent -> error(HttpStatusCode.Unauthorized, "INVALID_TOKEN", "This sign-in link is invalid or has expired.")
                        verifier == null || Pkce.challengeOf(verifier) != challenge() || seen.bodyString("token") != "tok" ->
                            error(HttpStatusCode.Unauthorized, "INVALID_TOKEN", "This sign-in link is invalid or has expired.")
                        totp -> {
                            spent = true
                            json("""{"data":{"totpRequired":true,"challengeToken":"totp-ch"}}""")
                        }
                        else -> {
                            spent = true
                            json(tokens("A1", "R1"))
                        }
                    }
                }
                "/api/auth/totp/verify" -> json(tokens("A2", "R2"))
                else -> error(HttpStatusCode.NotFound, null)
            }
        }
    }

    private fun chainControl(): Pair<FakeControl, () -> String> {
        var stored = ""
        val control = FakeControl { seen ->
            when (seen.path) {
                "/api/native/signin/request" -> {
                    stored = seen.payload()["codeChallenge"]!!.jsonPrimitive.content
                    reply(SENT)
                }
                "/api/native/signin/verify" -> reply(ONE_ORG)
                else -> reply("""{"ok":true,"host":"acme.liaison.sh","challengeId":"ch-1","token":"tok","expiresAt":"2026-12-01T00:00:00Z"}""")
            }
        }
        return control to { stored }
    }

    @Test
    fun emailCodeWorkspaceTokenAndTheVerifierSignIn() = runTest {
        val (control, challenge) = chainControl()
        val cloud = control.client(FakeAttestation(mutableListOf(DeviceProof.PlayIntegrity("t"))))
        val pkce = Pkce.create()
        val sent = cloud.requestCode("ada@acme.test", pkce.challenge, "en")
        val verified = cloud.verifyCode(sent.requestId, "ada@acme.test", "123456")
        val token = cloud.select(sent.requestId, verified.selectToken, verified.workspaces.single().slug)
        assertEquals("acme.liaison.sh", token.host)

        val cell = cell(challenge)
        val api = cell.api(this)
        val signIn = SignIn(api, api.auth)
        assertIs<SignInResult.Session>(token.redeem(signIn, pkce.verifier))
        assertEquals(pkce.verifier, cell.seen("/api/auth/magic-link/verify").single().bodyString("codeVerifier"))
        // Single use: the same token again is refused.
        assertFailsWith<ApiError.Http> { token.redeem(signIn, pkce.verifier) }
    }

    @Test
    fun aWrongVerifierIsRefused() = runTest {
        val (control, challenge) = chainControl()
        val cloud = control.client(FakeAttestation(mutableListOf(DeviceProof.PlayIntegrity("t"))))
        val pkce = Pkce.create()
        val sent = cloud.requestCode("ada@acme.test", pkce.challenge, "en")
        val token = cloud.select(sent.requestId, cloud.verifyCode(sent.requestId, "ada@acme.test", "123456").selectToken, "acme")
        val api = cell(challenge).api(this)
        val refused = assertFailsWith<ApiError.Http> { token.redeem(SignIn(api, api.auth), Pkce.create().verifier) }
        assertEquals(401, refused.status)
    }

    @Test
    fun anExpiredTokenIsRefused() = runTest {
        val (control, challenge) = chainControl()
        val cloud = control.client(FakeAttestation(mutableListOf(DeviceProof.PlayIntegrity("t"))))
        val pkce = Pkce.create()
        val sent = cloud.requestCode("ada@acme.test", pkce.challenge, "en")
        val token = cloud.select(sent.requestId, cloud.verifyCode(sent.requestId, "ada@acme.test", "123456").selectToken, "acme")
        val api = cell(challenge, expired = true).api(this)
        assertFailsWith<ApiError.Http> { token.redeem(SignIn(api, api.auth), pkce.verifier) }
    }

    @Test
    fun aTotpAccountAsksForItsCodeAfterTheToken() = runTest {
        val (control, challenge) = chainControl()
        val cloud = control.client(FakeAttestation(mutableListOf(DeviceProof.PlayIntegrity("t"))))
        val pkce = Pkce.create()
        val sent = cloud.requestCode("ada@acme.test", pkce.challenge, "en")
        val token = cloud.select(sent.requestId, cloud.verifyCode(sent.requestId, "ada@acme.test", "123456").selectToken, "acme")
        val cell = cell(challenge, totp = true)
        val api = cell.api(this)
        val signIn = SignIn(api, api.auth)
        val step = assertIs<SignInResult.TotpRequired>(token.redeem(signIn, pkce.verifier))
        // TOTP cannot be skipped: nothing of a session exists before its code (P2S-12).
        assertNull(api.auth.storedRefreshToken(), "no refresh token before the TOTP code")
        assertNull(api.auth.currentAccessToken(), "no access token before the TOTP code")
        assertNull(cell.store.get(api.auth.storageKey), "nothing stored before the TOTP code")
        assertTrue(api.auth.state.value !is AuthState.SignedIn)
        // The spent token cannot be replayed to get around the TOTP step.
        assertFailsWith<ApiError.Http> { token.redeem(signIn, pkce.verifier) }
        assertNull(api.auth.storedRefreshToken())
        assertIs<SignInResult.Session>(signIn.verifyTotp(step.challengeToken, code = "654321"))
        assertEquals("R2", api.auth.storedRefreshToken())
    }
}
