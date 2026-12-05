// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.auth

import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import sh.liaison.core.contract.ContractJson

/**
 * The scopes an access token grants, read from its payload (the web's `hasScope`,
 * apps/web/src/modules/auth/auth-store.ts). For showing or hiding an affordance only:
 * the server checks every request itself.
 */
object TokenScopes {
    /**
     * The token's `scopes`, empty for a token that is not a readable JWT, or whose `exp`
     * (seconds) is at or before [nowEpochSec] when given (the web's `hasScope` checks it too).
     */
    @OptIn(ExperimentalEncodingApi::class)
    fun of(token: String?, nowEpochSec: Long? = null): List<String> {
        val part = token?.split('.')?.takeIf { it.size == 3 }?.get(1) ?: return emptyList()
        return try {
            val bytes = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT_OPTIONAL).decode(part)
            val payload = ContractJson.parseToJsonElement(bytes.decodeToString()).jsonObject
            val exp = (payload["exp"] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDoubleOrNull()
            if (nowEpochSec != null && exp != null && exp <= nowEpochSec) return emptyList()
            (payload["scopes"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
        } catch (_: IllegalArgumentException) {
            emptyList()
        }
    }

    /**
     * Whether the token is a session that must set up two-step verification before anything
     * else (`secondFactorRequired`: the org requires it of administrators; apps/api
     * admin-second-factor.ts). Such a session carries no scopes; only the enrollment works.
     */
    @OptIn(ExperimentalEncodingApi::class)
    fun secondFactorRequired(token: String?): Boolean {
        val part = token?.split('.')?.takeIf { it.size == 3 }?.get(1) ?: return false
        return try {
            val bytes = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT_OPTIONAL).decode(part)
            val payload = ContractJson.parseToJsonElement(bytes.decodeToString()).jsonObject
            (payload["secondFactorRequired"] as? JsonPrimitive)?.takeIf { !it.isString }?.content == "true"
        } catch (_: IllegalArgumentException) {
            false
        }
    }

    /** Whether [granted] holds [scope]: the wildcard, the scope itself or a parent of it. */
    fun granted(scope: String, granted: List<String>): Boolean =
        granted.any { s -> s == "*" || s == scope || scope.startsWith("$s:") }
}

/** Whether the session's current access token grants [scope] (false with none in memory, or expired). */
suspend fun AuthStore.grants(scope: String): Boolean =
    TokenScopes.granted(scope, TokenScopes.of(currentAccessToken(), kotlin.time.Clock.System.now().epochSeconds))

/** Whether this session must set up two-step verification first ([TokenScopes.secondFactorRequired]). */
suspend fun AuthStore.secondFactorRequired(): Boolean = TokenScopes.secondFactorRequired(currentAccessToken())
