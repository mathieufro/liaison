// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.server

import io.ktor.http.URLProtocol
import io.ktor.http.Url

/**
 * A Liaison server, by origin only (`https://host[:port]`): the key every per-server
 * thing hangs off (tokens, cache rows, push registration). Never shared across servers.
 */
class ServerOrigin private constructor(
    /** `https://liaison.example.com` (lower-case host, default port left out, no path). */
    val origin: String,
    val host: String,
) {
    /**
     * What the screens show for this server: the host, plus its port when it is not the
     * scheme's default (`localhost:3901`), so two servers on one host can be told apart.
     */
    val label: String get() = origin.substringAfter("://")

    /** A managed Liaison Cloud workspace host (`*.liaison.sh`); a link to any other host shows the hint (S12). */
    val isLiaisonCloud: Boolean get() = host == CLOUD_DOMAIN || host.endsWith(".$CLOUD_DOMAIN")

    /** The realtime socket's base: `wss://host[:port]` (`ws://` for a plain-http local server). */
    val wsOrigin: String
        get() = if (origin.startsWith("http://")) "ws://" + origin.removePrefix("http://") else "wss://" + origin.removePrefix("https://")

    override fun equals(other: Any?): Boolean = other is ServerOrigin && other.origin == origin

    override fun hashCode(): Int = origin.hashCode()

    override fun toString(): String = origin

    companion object {
        private const val CLOUD_DOMAIN = "liaison.sh"

        /** Plain http only for a server on this machine. */
        private val LOOPBACK = setOf("localhost", "127.0.0.1", "[::1]", "::1")

        /**
         * The Android emulator's alias for its host machine. On a real device it is an
         * ordinary LAN address, so plain http to it is allowed only when the build says it
         * runs on an emulator or is a debug build ([parse]'s `allowEmulatorHost`).
         */
        const val EMULATOR_HOST: String = "10.0.2.2"

        /**
         * What the user typed or a `liaison://connect?server=` link named, as an origin, or
         * null when it is not one: `example.com` means `https://example.com`; a path, query
         * or fragment is dropped; credentials in the URL, other schemes, and plain http to
         * anything but loopback are refused. [allowEmulatorHost] (debug or emulator builds
         * only) also lets plain http reach [EMULATOR_HOST].
         */
        fun parse(input: String, allowEmulatorHost: Boolean = false): ServerOrigin? {
            val text = input.trim()
            if (text.isEmpty() || text.any { it.isWhitespace() }) return null
            val withScheme = if (text.contains("://")) text else "https://$text"
            val url = runCatching { Url(withScheme) }.getOrNull() ?: return null
            val host = url.host.lowercase()
            if (host.isEmpty() || url.user != null || url.password != null) return null
            if (!host.all { it.isLetterOrDigit() || it in ".-:[]" }) return null
            val scheme = url.protocol
            val allowed = scheme == URLProtocol.HTTPS || (scheme == URLProtocol.HTTP && (host in LOOPBACK || (allowEmulatorHost && host == EMULATOR_HOST)))
            if (!allowed || !withScheme.startsWith(scheme.name + "://", ignoreCase = true)) return null
            val port = if (url.port == scheme.defaultPort) "" else ":${url.port}"
            return ServerOrigin("${scheme.name}://$host$port", host)
        }
    }
}
