// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.cloud

import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.content.TextContent
import kotlin.coroutines.cancellation.CancellationException
import kotlin.time.Clock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import sh.liaison.core.auth.SignIn
import sh.liaison.core.auth.SignInResult
import sh.liaison.core.log.TraceId
import sh.liaison.core.platform.ClientPlatform
import sh.liaison.core.platform.platformHttpEngine
import sh.liaison.core.server.ServerOrigin

/** One Liaison Cloud workspace the verified email belongs to. */
data class CloudWorkspace(val slug: String, val host: String, val name: String)

/** The code went out (the answer is the same whether or not the email has an account). */
data class CloudCodeSent(val requestId: String, val resendAfterSeconds: Int)

/** The code was right: the email's workspaces (only now) and what selects one of them. */
data class CloudVerified(val workspaces: List<CloudWorkspace>, val selectToken: String)

/**
 * A one-time sign-in token for one user on one workspace (S12): redeemed on [host]'s own
 * `magic-link/verify` with the PKCE verifier whose challenge went with the code request.
 */
data class CloudSignInToken(val host: String, val challengeId: String, val token: String, val expiresAt: String)

/** Why a Cloud sign-in step did not go through. */
sealed class CloudSignInException(message: String, cause: Throwable? = null) : Exception(message, cause) {
    /** No answer from Liaison Cloud (no network, DNS, TLS, timeout). */
    class Offline(cause: Throwable?) : CloudSignInException("Liaison Cloud is unreachable", cause)

    /** Liaison Cloud answered that it cannot do this now (5xx, a workspace that did not answer). */
    class Unavailable : CloudSignInException("Liaison Cloud sign-in is unavailable")

    /** The code is wrong; [attemptsLeft] when Control said. */
    class WrongCode(val attemptsLeft: Int?) : CloudSignInException("Wrong code")

    /** This code or request is spent (expired, used, locked, unknown): send a new code. */
    class NewCodeNeeded : CloudSignInException("Send a new code")

    class RateLimited(val retryAfterSeconds: Long?) : CloudSignInException("Too many attempts")

    /** No device proof was accepted and the spam check did not finish: try again. */
    class CheckNotFinished : CloudSignInException("The device check did not finish")

    /** Any other refusal (a malformed or stale request, a host that is not Liaison Cloud). */
    class Refused(val code: String?) : CloudSignInException("Liaison Cloud refused the step${code?.let { " ($it)" } ?: ""}")
}

/**
 * A device proof the site checks before a code or a mail goes out (S12, S13). Each covers
 * the exact payload text the request carries: App Attest's clientDataHash and Play
 * Integrity's requestHash are the SHA-256 of its UTF-8 bytes.
 */
sealed class DeviceProof {
    internal abstract fun json(): JsonObject

    /** iOS, the first use of a key: its attestation (base64). */
    data class AppAttestKey(val keyId: String, val attestation: String) : DeviceProof() {
        override fun json() = buildJsonObject {
            put("kind", "app_attest")
            put("keyId", keyId)
            put("attestation", attestation)
        }
    }

    /** iOS, a key the site already holds: an assertion (base64). */
    data class AppAttestAssertion(val keyId: String, val assertion: String) : DeviceProof() {
        override fun json() = buildJsonObject {
            put("kind", "app_attest")
            put("keyId", keyId)
            put("assertion", assertion)
        }
    }

    /** Android: a Play Integrity standard token whose requestHash is the payload's hex SHA-256. */
    data class PlayIntegrity(val token: String) : DeviceProof() {
        override fun json() = buildJsonObject {
            put("kind", "play_integrity")
            put("token", token)
        }
    }

    /** The unattested fallback: a Turnstile token from a system web session (lower budget). */
    data class Turnstile(val token: String) : DeviceProof() {
        override fun json() = buildJsonObject {
            put("kind", "turnstile")
            put("token", token)
        }
    }
}

/**
 * What proves this install to Liaison Cloud (implemented by each app): App Attest on iOS,
 * Play Integrity on Android, and the Turnstile check in a system web session (an
 * `ASWebAuthenticationSession` or a Custom Tab) where the platform gives no proof. There is
 * never "no check": a device with neither gets nothing sent.
 */
interface DeviceAttestation {
    /**
     * The platform's proof over [payload]; null when this device cannot give one (simulator,
     * no Play services, an uncertified device). [afterRefusal]: the site refused the last
     * one (App Attest: attest a fresh key once).
     */
    @Throws(CancellationException::class)
    suspend fun platformProof(payload: String, afterRefusal: Boolean): DeviceProof?

    /** The Turnstile check's token, bound to the check it opened; null when it did not finish. */
    @Throws(CancellationException::class)
    suspend fun humanCheck(locale: String): String?

    /** The site accepted [proof] (App Attest: the key is now known) or refused it. */
    fun proofSettled(proof: DeviceProof, accepted: Boolean)
}

/**
 * Liaison Cloud's email-first sign-in (S12): one emailed code, the email's workspaces only
 * once that code is verified, then a one-time token for the chosen workspace, redeemed on
 * that workspace with the PKCE verifier ([redeem]). Both apps run this one client.
 */
interface CloudSignIn {
    /** [codeChallenge]: base64url SHA-256 of this sign-in's PKCE verifier ([sh.liaison.core.auth.Pkce]). */
    @Throws(CloudSignInException::class, CancellationException::class)
    suspend fun requestCode(email: String, codeChallenge: String, locale: String): CloudCodeSent

    @Throws(CloudSignInException::class, CancellationException::class)
    suspend fun verifyCode(requestId: String, email: String, code: String): CloudVerified

    @Throws(CloudSignInException::class, CancellationException::class)
    suspend fun select(requestId: String, selectToken: String, slug: String): CloudSignInToken
}

/**
 * [CloudSignIn.select] for [workspace], the one the user picked: a token for any other host
 * (a Control bug, a mixed-up cell) is refused as `wrong_workspace`, never redeemed (P2S-7).
 */
@Throws(CloudSignInException::class, CancellationException::class)
suspend fun CloudSignIn.select(requestId: String, selectToken: String, workspace: CloudWorkspace): CloudSignInToken {
    val token = select(requestId, selectToken, workspace.slug)
    if (token.host != workspace.host) throw CloudSignInException.Refused("wrong_workspace")
    return token
}

/**
 * The token's last step: the workspace's own `magic-link/verify` with [codeVerifier]. The
 * session lands in that workspace's store; a TOTP account answers
 * [SignInResult.TotpRequired], finished with [SignIn.verifyTotp].
 */
@Throws(sh.liaison.core.api.ApiError::class, CancellationException::class)
suspend fun CloudSignInToken.redeem(signIn: SignIn, codeVerifier: String, traceId: String = TraceId.next()): SignInResult =
    signIn.verifyCloudToken(challengeId, token, codeVerifier, traceId)

/**
 * [CloudSignIn] against the Cloud site (`POST <site>/api/native/signin/request|verify|select`,
 * which forwards to Control). `request` sends a code, so it carries
 * `{payload: "<JSON text>", attestation}`: the payload names `op`, a `ts` within five
 * minutes, this install's `deviceId` and the platform; the proof comes from [attestation],
 * Turnstile when the platform has none or it is refused. `verify` and `select` are plain
 * JSON bound by the request's code and select token.
 */
class ControlCloudSignIn internal constructor(
    engine: HttpClientEngine,
    /** The Cloud site, e.g. `https://liaison.sh`, without a trailing slash. */
    private val site: String,
    private val platform: ClientPlatform,
    private val attestation: DeviceAttestation,
    /** This install's id (`[A-Za-z0-9_-]{8,128}`): Control's per-device budget. */
    private val deviceId: () -> String,
    private val nowSeconds: () -> Long,
) : CloudSignIn {
    constructor(
        engine: HttpClientEngine,
        site: String,
        platform: ClientPlatform,
        attestation: DeviceAttestation,
        deviceId: () -> String,
    ) : this(engine, site, platform, attestation, deviceId, { Clock.System.now().epochSeconds })

    /** On this platform's HTTP engine (no cookies). */
    constructor(site: String, platform: ClientPlatform, attestation: DeviceAttestation, deviceId: () -> String) :
        this(platformHttpEngine(), site, platform, attestation, deviceId)

    private val http = HttpClient(engine) {
        expectSuccess = false
        followRedirects = false
        install(HttpTimeout) {
            requestTimeoutMillis = 20_000
            connectTimeoutMillis = 10_000
        }
    }

    override suspend fun requestCode(email: String, codeChallenge: String, locale: String): CloudCodeSent {
        val reply = proven("/api/native/signin/request", "signin.request", locale) {
            put("email", email)
            put("codeChallenge", codeChallenge)
            put("locale", locale)
        }
        val requestId = reply.string("requestId") ?: throw CloudSignInException.Unavailable()
        return CloudCodeSent(requestId, reply.long("resendAfterSeconds")?.toInt()?.coerceIn(0, 3600) ?: DEFAULT_RESEND_SECONDS)
    }

    override suspend fun verifyCode(requestId: String, email: String, code: String): CloudVerified {
        val reply = post(
            "/api/native/signin/verify",
            buildJsonObject {
                put("requestId", requestId)
                put("email", email)
                put("code", code)
            },
        ).orThrow()
        val selectToken = reply.string("selectToken") ?: throw CloudSignInException.Unavailable()
        val workspaces = (reply["orgs"] as? JsonArray).orEmpty().mapNotNull { element ->
            val o = element as? JsonObject ?: return@mapNotNull null
            val slug = o.string("slug") ?: return@mapNotNull null
            val host = o.string("host")?.takeIf(::isCloudHost) ?: return@mapNotNull null
            CloudWorkspace(slug, host, o.string("name") ?: slug)
        }
        return CloudVerified(workspaces, selectToken)
    }

    override suspend fun select(requestId: String, selectToken: String, slug: String): CloudSignInToken {
        val reply = post(
            "/api/native/signin/select",
            buildJsonObject {
                put("requestId", requestId)
                put("selectToken", selectToken)
                put("slug", slug)
            },
        ).orThrow()
        val host = reply.string("host") ?: throw CloudSignInException.Unavailable()
        // A token is only ever redeemed on a Liaison Cloud host.
        if (!isCloudHost(host)) throw CloudSignInException.Refused("not_cloud_host")
        return CloudSignInToken(
            host = host,
            challengeId = reply.string("challengeId") ?: throw CloudSignInException.Unavailable(),
            token = reply.string("token") ?: throw CloudSignInException.Unavailable(),
            expiresAt = reply.string("expiresAt") ?: "",
        )
    }

    // ---- the proof ladder -------------------------------------------------------------------

    /**
     * A code-sending call: the platform proof first (a refused one is retried once with
     * `afterRefusal`, App Attest's fresh key); then the Turnstile check. Each attempt has
     * its own payload text (its own ts), so a proof never covers another attempt's bytes.
     */
    private suspend fun proven(path: String, op: String, locale: String, fields: JsonObjectBuilder.() -> Unit): JsonObject {
        var afterRefusal = false
        for (attempt in 0 until PLATFORM_ATTEMPTS) {
            val payload = payloadText(op, fields)
            val proof = try {
                attestation.platformProof(payload, afterRefusal)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            } ?: break
            when (val answer = post(path, envelope(payload, proof))) {
                is Answer.ProofRefused -> {
                    attestation.proofSettled(proof, accepted = false)
                    afterRefusal = true
                }
                is Answer.Ok -> {
                    attestation.proofSettled(proof, accepted = true)
                    return answer.body
                }
                // A 429, a 5xx or an unavailable step may come before the site checked or
                // stored the proof: the key's state stays as it was (P2S-3).
                is Answer.Failed -> throw answer.error
            }
        }
        val token = try {
            attestation.humanCheck(locale)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        } ?: throw CloudSignInException.CheckNotFinished()
        return when (val answer = post(path, envelope(payloadText(op, fields), DeviceProof.Turnstile(token)))) {
            is Answer.ProofRefused -> throw CloudSignInException.CheckNotFinished()
            else -> answer.orThrow()
        }
    }

    private fun payloadText(op: String, fields: JsonObjectBuilder.() -> Unit): String =
        buildJsonObject {
            put("op", op)
            put("ts", nowSeconds())
            put("deviceId", deviceId())
            put("platform", platform.wire)
            fields()
        }.toString()

    private fun envelope(payload: String, proof: DeviceProof) = buildJsonObject {
        put("payload", payload)
        put("attestation", proof.json())
    }

    // ---- wire -------------------------------------------------------------------------------

    private sealed interface Answer {
        data class Ok(val body: JsonObject) : Answer

        data object ProofRefused : Answer

        data class Failed(val error: CloudSignInException) : Answer
    }

    private fun Answer.orThrow(): JsonObject = when (this) {
        is Answer.Ok -> body
        is Answer.Failed -> throw error
        Answer.ProofRefused -> throw CloudSignInException.CheckNotFinished()
    }

    private suspend fun post(path: String, body: JsonObject): Answer {
        val response = try {
            http.post(site + path) { setBody(TextContent(body.toString(), ContentType.Application.Json)) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return Answer.Failed(CloudSignInException.Offline(e))
        }
        val status = response.status.value
        val text = try {
            response.bodyAsText()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            ""
        }
        val reply = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull()
        val ok = (reply?.get("ok") as? JsonPrimitive)?.booleanOrNull
        if (status in 200..299 && ok == true && reply != null) return Answer.Ok(reply)
        val code = reply?.string("code")
        return when {
            code == "attestation_required" || code == "attestation_failed" -> Answer.ProofRefused
            status == 429 || code == "rate_limited" ->
                Answer.Failed(CloudSignInException.RateLimited(reply?.long("retryAfterSeconds") ?: response.headers["Retry-After"]?.toLongOrNull()))
            code == "wrong_code" || code == "invalid_code" ->
                Answer.Failed(CloudSignInException.WrongCode(reply?.long("attemptsLeft")?.toInt()))
            code in NEW_CODE -> Answer.Failed(CloudSignInException.NewCodeNeeded())
            status >= 500 || reply == null || code in UNAVAILABLE -> Answer.Failed(CloudSignInException.Unavailable())
            else -> Answer.Failed(CloudSignInException.Refused(code))
        }
    }

    private companion object {
        const val DEFAULT_RESEND_SECONDS = sh.liaison.core.auth.DEFAULT_CODE_RESEND_SECONDS
        const val PLATFORM_ATTEMPTS = 2

        /** The request or its code is spent: only a new code helps (`not_found`: unknown or expired request). */
        val NEW_CODE = setOf("code_expired", "code_used", "code_locked", "select_spent", "not_found")

        val UNAVAILABLE = setOf("signin_unavailable", "cell_unavailable", "mail_unavailable", "internal_error", "signin_failed")

        /**
         * One ASCII workspace label under the Cloud domain (P2S-6): never the apex, a deeper
         * name, a Unicode or IDN (`xn--`) label, a port, a path or anything not lower case.
         */
        val WORKSPACE_HOST = Regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.liaison\\.sh$")

        fun isCloudHost(host: String): Boolean =
            WORKSPACE_HOST.matches(host) && !host.startsWith("xn--") &&
                ServerOrigin.parse("https://$host")?.let { it.isLiaisonCloud && it.host == host } == true

        fun JsonObject.string(key: String): String? = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotEmpty() }

        fun JsonObject.long(key: String): Long? = (get(key) as? JsonPrimitive)?.longOrNull
    }
}
