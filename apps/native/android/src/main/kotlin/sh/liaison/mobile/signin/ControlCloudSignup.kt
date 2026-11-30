// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.signin

import io.ktor.client.HttpClient
import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.content.TextContent
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/** A device proof the site worker checks before a code or a mail goes out (S13). */
sealed interface DeviceProof {
    fun json(): JsonObject

    data class PlayIntegrity(val token: String) : DeviceProof {
        override fun json() = buildJsonObject {
            put("kind", "play_integrity")
            put("token", token)
        }
    }

    data class Turnstile(val token: String) : DeviceProof {
        override fun json() = buildJsonObject {
            put("kind", "turnstile")
            put("token", token)
        }
    }
}

/** Play Integrity's standard request for a hash; null when the device or Play cannot answer. */
fun interface IntegrityTokens {
    suspend fun token(requestHashHex: String): String?
}

/** The spam check in a system web session (Custom Tab); null when it did not finish. */
fun interface HumanCheck {
    suspend fun token(locale: String): String?
}

/**
 * The Android app's Cloud signup against the site worker on the Cloud site host
 * (`POST /api/native/signup/start|verify|resend|status|cancel`), which forwards to
 * Control. The calls that send a code or a mail (`start`, `resend`) carry
 * `{payload: "<JSON text>", attestation}`: the payload names its op, a ts within five
 * minutes, this install's id and `platform: "android"`; the proof is a Play Integrity
 * token whose requestHash is the hex SHA-256 of that exact text, or, when Play cannot
 * give one or the worker refuses it, a Turnstile token from [HumanCheck] (the lower,
 * unattested budget). The other calls are plain JSON, bound by the signup's secret.
 *
 * Nothing in an answer is shown as is: the app maps states to its own neutral copy (S14).
 */
class ControlCloudSignup(
    engine: HttpClientEngine,
    /** The Cloud site host, e.g. `https://liaison.sh`, without a trailing slash. */
    private val site: String,
    private val integrity: IntegrityTokens,
    private val humanCheck: HumanCheck,
    /** This install's id (`[A-Za-z0-9_-]{8,128}`): Control's per-device budget. */
    private val installId: () -> String,
    private val nowSeconds: () -> Long = { System.currentTimeMillis() / 1000 },
    private val random: SecureRandom = SecureRandom(),
) : CloudSignup {
    private val http = HttpClient(engine) {
        expectSuccess = false
        followRedirects = false
        install(HttpTimeout) {
            requestTimeoutMillis = 20_000
            connectTimeoutMillis = 10_000
        }
    }

    override suspend fun start(company: String, name: String, email: String, locale: String): PendingSignup {
        val secret = newSecret()
        val reply = proven("/api/native/signup/start", "signup.start", locale) {
            put("company", company)
            put("name", name)
            put("email", email)
            put("secret", secret)
            put("locale", locale)
        }
        val id = reply.string("signupId") ?: throw CloudUnavailableException()
        return PendingSignup(id, secret, email, reply.int("resendAfterSeconds") ?: DEFAULT_RESEND_SECONDS)
    }

    override suspend fun verify(signup: PendingSignup, code: String): SignupState =
        stateOf(plain("/api/native/signup/verify", signup) { put("code", code) })

    override suspend fun resend(signup: PendingSignup, locale: String): SignupState =
        try {
            stateOf(
                proven("/api/native/signup/resend", "signup.resend", locale) {
                    put("signupId", signup.signupId)
                    put("secret", signup.secret)
                },
            )
        } catch (_: SignupGone) {
            SignupState.EXPIRED
        }

    override suspend fun status(signup: PendingSignup): SignupState = stateOf(plain("/api/native/signup/status", signup) {})

    override suspend fun cancel(signup: PendingSignup) {
        try {
            plain("/api/native/signup/cancel", signup) {}
        } catch (_: SignupGone) {
            // Already gone: nothing left to end.
        }
    }

    // ---- wire -------------------------------------------------------------------------------

    /** A plain call bound by the signup's secret; an unknown signup reads as expired. */
    private suspend fun plain(path: String, signup: PendingSignup, fields: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit): JsonObject {
        val body = buildJsonObject {
            put("signupId", signup.signupId)
            put("secret", signup.secret)
            fields()
        }
        return try {
            post(path, body)
        } catch (_: SignupGone) {
            buildJsonObject { put("ok", true); put("state", "expired") }
        }
    }

    /**
     * A code- or mail-sending call: Play Integrity first; a device without it, or a token
     * the worker refuses, gets the Turnstile check, with a fresh payload (its own ts).
     */
    private suspend fun proven(
        path: String,
        op: String,
        locale: String,
        fields: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit,
    ): JsonObject {
        val first = payloadText(op, fields)
        val token = try {
            integrity.token(sha256Hex(first))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        if (token != null) {
            try {
                return post(path, envelope(first, DeviceProof.PlayIntegrity(token)))
            } catch (_: AttestationRefused) {
                // Not recognized by Play (sideloaded, uncertified): the spam check instead.
            }
        }
        val check = humanCheck.token(locale) ?: throw HumanCheckNotFinishedException()
        return try {
            post(path, envelope(payloadText(op, fields), DeviceProof.Turnstile(check)))
        } catch (_: AttestationRefused) {
            throw HumanCheckNotFinishedException()
        }
    }

    private fun payloadText(op: String, fields: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit): String =
        buildJsonObject {
            put("op", op)
            put("ts", nowSeconds())
            put("deviceId", installId())
            put("platform", "android")
            fields()
        }.toString()

    private fun envelope(payload: String, proof: DeviceProof) = buildJsonObject {
        put("payload", payload)
        put("attestation", proof.json())
    }

    private suspend fun post(path: String, body: JsonObject): JsonObject {
        val response = try {
            http.post(site + path) { setBody(TextContent(body.toString(), ContentType.Application.Json)) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: IOException) {
            throw CloudUnavailableException(e)
        } catch (e: Exception) {
            throw CloudUnavailableException(e)
        }
        val reply = runCatching { Json.parseToJsonElement(response.bodyAsText()).jsonObject }.getOrNull()
        val code = reply?.string("code")
        val status = response.status.value
        if (status in 200..299 && reply?.get("ok") == JsonPrimitive(true)) return reply
        throw when {
            status == 404 || code == "not_found" -> SignupGone()
            code == "attestation_required" || code == "attestation_failed" -> AttestationRefused()
            status == 429 || code == "rate_limited" -> CloudRefusedException(reply?.int("retryAfterSeconds")?.toLong() ?: 60)
            status >= 500 || reply == null -> CloudUnavailableException()
            // A wrong, expired or locked code, a refused field: the step did not go through.
            else -> CloudRefusedException()
        }
    }

    private fun stateOf(reply: JsonObject): SignupState =
        when (reply.string("state")) {
            "awaiting_code" -> SignupState.AWAITING_CODE
            "verified", "waiting_activation" -> SignupState.WAITING_ACTIVATION
            "activated" -> SignupState.ACTIVATED
            "expired" -> SignupState.EXPIRED
            else -> throw CloudUnavailableException()
        }

    private fun newSecret(): String {
        val bytes = ByteArray(32).also(random::nextBytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }

    private class SignupGone : Exception()

    private class AttestationRefused : Exception()

    companion object {
        const val DEFAULT_SITE = "https://liaison.sh"

        private const val DEFAULT_RESEND_SECONDS = 30

        fun sha256Hex(text: String): String =
            MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

        private fun JsonObject.string(key: String): String? = (get(key) as? JsonPrimitive)?.contentOrNull

        private fun JsonObject.int(key: String): Int? = (get(key) as? JsonPrimitive)?.intOrNull
    }
}
