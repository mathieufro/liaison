// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.connections

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import sh.liaison.core.auth.Pkce

/**
 * The provider sign-in of an app connection or an MCP server, the phone's way (web
 * `oauth-connect.ts`, RFC 8252, D15): the app mints a PKCE verifier and a `state`, starts the
 * flow with `client=mobile`, opens the provider's page in the SYSTEM browser (Custom Tabs, the
 * authentication session), never an embedded web view; the server's handoff page ends on
 * `liaison://oauth-complete?code=…&state=…` and only a link whose `state` this app minted is
 * redeemed, with the verifier, which never leaves the app's memory (never cached).
 */
sealed interface OAuthTarget {
    /** An app connection (`/api/connections/<app>/<conn>/authorize`). */
    data class Connection(val app: String, val connection: String) : OAuthTarget

    /** An MCP server (`/api/mcp-manager/connections/<id>/oauth/start`). */
    data class McpServer(val id: String) : OAuthTarget
}

/** One flow waiting for the browser to come back. */
class OAuthFlow internal constructor(
    val target: OAuthTarget,
    val state: String,
    internal val verifier: String,
    val challenge: String,
) {
    override fun toString(): String = "OAuthFlow($target)"
}

/** A `liaison://oauth-complete` link, read strictly: a state and exactly one of code or error. */
data class OAuthLink(val state: String, val code: String?, val error: String?) {
    override fun toString(): String = "OAuthLink(${if (code != null) "code" else "error=$error"})"

    companion object {
        const val PREFIX = "liaison://oauth-complete"

        /** The link's parts, or null when it is not a well-formed handoff link. */
        fun parse(link: String): OAuthLink? {
            if (!link.startsWith("$PREFIX?")) return null
            val params = link.substringAfter('?').split('&').mapNotNull { part ->
                val i = part.indexOf('=')
                if (i <= 0) null else part.substring(0, i) to (decode(part.substring(i + 1)) ?: return null)
            }
            if (params.map { it.first }.toSet().size != params.size) return null
            val map = params.toMap()
            if (map.keys.any { it !in setOf("state", "code", "error") }) return null
            val state = map["state"]?.takeIf { it.isNotEmpty() } ?: return null
            val code = map["code"]
            val error = map["error"]
            if ((code == null) == (error == null)) return null
            return OAuthLink(state, code, error)
        }

        private fun decode(s: String): String? {
            val out = StringBuilder()
            var i = 0
            val bytes = mutableListOf<Byte>()
            fun flush() {
                if (bytes.isNotEmpty()) {
                    out.append(bytes.toByteArray().decodeToString())
                    bytes.clear()
                }
            }
            while (i < s.length) {
                val c = s[i]
                when {
                    c == '%' -> {
                        if (i + 2 >= s.length) return null
                        val b = s.substring(i + 1, i + 3).toIntOrNull(16) ?: return null
                        bytes.add(b.toByte())
                        i += 3
                    }
                    else -> {
                        flush()
                        out.append(if (c == '+') ' ' else c)
                        i++
                    }
                }
            }
            flush()
            return out.toString()
        }
    }
}

/** What a handoff link did. */
sealed interface OAuthCompletion {
    /** The connection is stored ([target] is what was signed in). */
    data class Connected(val target: OAuthTarget) : OAuthCompletion

    /** The provider refused or the person cancelled at the provider ([error] its code). */
    data class Refused(val target: OAuthTarget, val error: String) : OAuthCompletion

    /** The redemption failed (the flow expired, the server said no): [message] says why. */
    data class Failed(val target: OAuthTarget, val message: String) : OAuthCompletion

    /** Not this app's flow (no flow waits, another state, a malformed link): ignored. */
    data object Ignored : OAuthCompletion
}

/**
 * The one flow this app waits for (a newer start replaces it, as the web's `cancelWaiting`).
 * In memory only: a killed app forgets it and the link is ignored, which is the safe answer.
 */
class OAuthHandoffs {
    private val _pending = MutableStateFlow<OAuthFlow?>(null)
    val pending: StateFlow<OAuthFlow?> = _pending.asStateFlow()

    /** A fresh flow for [target]: its PKCE pair and state, replacing any older one. */
    fun begin(target: OAuthTarget): OAuthFlow {
        val pkce = Pkce.create()
        val flow = OAuthFlow(target, randomState(), pkce.verifier, pkce.challenge)
        _pending.value = flow
        return flow
    }

    /** The flow [link] completes (state compared in constant time), taken off the wait; else null. */
    internal fun take(link: OAuthLink): OAuthFlow? {
        val flow = _pending.value ?: return null
        if (!sameState(flow.state, link.state)) return null
        _pending.value = null
        return flow
    }

    /** Stops waiting (the person left the add flow, sign-out). */
    fun cancel() {
        _pending.value = null
    }

    private fun sameState(a: String, b: String): Boolean {
        if (a.length != b.length) return false
        var diff = 0
        for (i in a.indices) diff = diff or (a[i].code xor b[i].code)
        return diff == 0
    }

    /** 32 bytes from the secure random, base64url (a PKCE verifier's alphabet and length). */
    private fun randomState(): String = Pkce.create().verifier
}
