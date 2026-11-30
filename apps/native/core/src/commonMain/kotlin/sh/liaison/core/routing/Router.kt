// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.routing

import sh.liaison.core.server.ServerOrigin

/**
 * Links and push taps to a [RouteResult] (spec S12, S18, A3). A port of the Capacitor
 * app's `apps/mobile/src/deep-link.ts` (same grammar, same fail-closed rules) plus the
 * `https://<workspace>.liaison.sh/...` universal links of Cloud hosts and the
 * `liaison://connect?server=` link the Capacitor app answered in onboarding.
 *
 * FAIL CLOSED: a link is attacker reachable (any page can navigate to one), so only the
 * exact shapes below route, read off the RAW text (a URL parser would normalize
 * `thread/../../x` into a well-formed path); everything else is [RouteResult.Ignored].
 *
 * - `liaison://thread/<id>`, `liaison://session/<id>`; id `[A-Za-z0-9_-]{1,64}`, no
 *   query, no fragment.
 * - `liaison://attention/<app>/<type>/<id>[?thread=<id>&message=<id>]`: the web's
 *   notification route grammar; the entity id is percent-decoded exactly once and must
 *   then be identifier-safe. `kernel/approval_request/<id>` is an [Destination.Approval].
 * - `liaison://connect?server=<origin>`: always [RouteResult.ConfirmServerSwitch].
 * - `https://<label>.liaison.sh/<web path>` (A3): `/threads/<id>`, `/sessions[/<id>]`,
 *   `/chats`, `/approvals`, `/work`, `/settings`, `/search`, `/help`, `/` and
 *   `/?route=attention/...`, an invitation `/register?token=<token>` as
 *   [Destination.Join], and any other view path as [Destination.AppView]. The paths the
 *   server keeps in the browser (API, socket, sign-in, signup, payment, assets) are
 *   refused, as its app link files exclude them. A host
 *   other than the current server's asks first ([RouteResult.ConfirmServerSwitch]).
 *   An https link to any other host is not this app's (self-hosted servers bounce through
 *   `liaison://`).
 *
 * Custom-scheme links name no server: they open on the current one.
 */
object Router {
    fun route(link: String, context: RouterContext): RouteResult {
        if (link.startsWith(CONNECT_PREFIX)) return routeConnect(link, context)
        if (link.startsWith(SCHEME)) {
            val destination = parseCustomScheme(link) ?: return RouteResult.Ignored
            return open(context.currentServer, destination)
        }
        if (link.length >= HTTPS.length && link.regionMatches(0, HTTPS, 0, HTTPS.length, ignoreCase = true)) {
            return routeUniversal(link, context)
        }
        return RouteResult.Ignored
    }

    /**
     * A notification tap (APNs userInfo or FCM data, values as strings; grounding §4):
     * `deepLink` names the screen, `server` the origin that sent it, `replyRootId` and
     * `messageId` the reply thread and message. A push from the current server opens
     * there; from another server this device is signed in to, it switches first (the
     * user tapped that server's notification); from a server it does not know, nothing.
     * A payload without `server` (an older server) is the current server's.
     */
    fun routePush(payload: Map<String, String>, context: RouterContext): RouteResult {
        val link = payload["deepLink"] ?: return RouteResult.Ignored
        if (!link.startsWith(SCHEME) || link.startsWith(CONNECT_PREFIX)) return RouteResult.Ignored
        var destination = parseCustomScheme(link) ?: return RouteResult.Ignored
        if (destination is Destination.Thread) {
            val replyRootId = payload["replyRootId"]?.takeIf { LINK_ID.matches(it) }
            val messageId = payload["messageId"]?.takeIf { LINK_ID.matches(it) }
            destination = destination.copy(replyRootId = replyRootId, focusMessageId = messageId)
        }
        val named = payload["server"]
        val server =
            if (named == null) {
                context.currentServer
            } else {
                parseServer(named, context.allowEmulatorHost) ?: return RouteResult.Ignored
            }
        return when {
            server == null || server == context.currentServer -> open(server, destination)
            server in context.signedInServers -> open(server, destination, switchesServer = true)
            else -> RouteResult.Ignored
        }
    }

    /** The back stack a destination opens with: root first, the destination last. */
    fun backStackFor(destination: Destination): List<Destination> =
        when (destination) {
            Destination.Home, Destination.ThreadsList, Destination.Work, Destination.Settings, is Destination.Join -> listOf(destination)
            is Destination.Thread -> listOf(Destination.ThreadsList, destination)
            is Destination.Session -> listOf(Destination.SessionsList, destination)
            else -> listOf(Destination.Home, destination)
        }

    // ---- liaison:// ----------------------------------------------------------------------

    /** The screen a `liaison://` link names, or null (fail closed). */
    fun parseCustomScheme(link: String): Destination? {
        if (link.startsWith(ATTENTION_PREFIX)) return parseAttention(link.substring(ATTENTION_PREFIX.length))
        for ((prefix, make) in ID_ROUTES) {
            if (!link.startsWith(prefix)) continue
            val id = link.substring(prefix.length)
            return if (LINK_ID.matches(id)) make(id) else null
        }
        return null
    }

    /** `<app>/<type>/<id>[?thread=<id>&message=<id>]`, the web resolver's grammar. */
    private fun parseAttention(rest: String): Destination? {
        val queryAt = rest.indexOf('?')
        val path = if (queryAt == -1) rest else rest.substring(0, queryAt)
        val query = if (queryAt == -1) "" else rest.substring(queryAt)
        var threadId: String? = null
        var messageId: String? = null
        if (query.isNotEmpty()) {
            val focus = FOCUS_QUERY.matchEntire(query) ?: return null
            threadId = focus.groupValues[1].takeIf { LINK_ID.matches(it) } ?: return null
            messageId = focus.groupValues[2].takeIf { LINK_ID.matches(it) } ?: return null
        }
        if (path.contains('#')) return null
        val match = ATTENTION_PATH.matchEntire(path) ?: return null
        val (app, type, rawId) = match.destructured
        val entityId = safeEntityId(rawId) ?: return null
        if (app == "kernel" && type == "approval_request" && threadId == null) return Destination.Approval(entityId)
        return Destination.AttentionEntity(app, type, entityId, threadId, messageId)
    }

    /** The entity id percent-decoded exactly once, when it is then identifier characters only. */
    private fun safeEntityId(segment: String): String? {
        val id = percentDecode(segment) ?: return null
        if (!SAFE_ENTITY_ID.matches(id) || id == "." || id.contains("..")) return null
        return id
    }

    // ---- liaison://connect -----------------------------------------------------------------

    private fun routeConnect(link: String, context: RouterContext): RouteResult {
        val query = link.substring(CONNECT_PREFIX.length)
        if (query.contains('#') || query.contains('&')) return RouteResult.Ignored
        val eq = query.indexOf('=')
        if (eq == -1 || query.substring(0, eq) != "server") return RouteResult.Ignored
        val value = percentDecode(query.substring(eq + 1).replace('+', ' ')) ?: return RouteResult.Ignored
        val target = parseServer(value, context.allowEmulatorHost) ?: return RouteResult.Ignored
        return RouteResult.ConfirmServerSwitch(target, target.isLiaisonCloud, target in context.signedInServers, then = null)
    }

    /** An explicit http(s) server address (a link never gets the typed-address leniency). */
    private fun parseServer(value: String, allowEmulatorHost: Boolean): ServerOrigin? {
        val lower = value.lowercase()
        if (!lower.startsWith("https://") && !lower.startsWith("http://")) return null
        val origin = ServerOrigin.parse(value, allowEmulatorHost) ?: return null
        val host = origin.host
        if (!host.contains('.') && !host.contains(':') && host != "localhost") return null
        return origin
    }

    // ---- https://<workspace>.liaison.sh ----------------------------------------------------

    private fun routeUniversal(link: String, context: RouterContext): RouteResult {
        val afterScheme = link.substring(HTTPS.length)
        val end = afterScheme.indexOfFirst { it == '/' || it == '?' || it == '#' }.let { if (it == -1) afterScheme.length else it }
        val host = afterScheme.substring(0, end).lowercase()
        if (!CLOUD_HOST.matches(host) || host.substringBefore('.') in RESERVED_CLOUD_LABELS) return RouteResult.Ignored
        val server = ServerOrigin.parse("https://$host") ?: return RouteResult.Ignored
        val destination = parseWebPath(afterScheme.substring(end)) ?: return RouteResult.Ignored
        if (server == context.currentServer) return open(server, destination)
        val then = open(server, destination)
        return RouteResult.ConfirmServerSwitch(server, isLiaisonCloud = true, known = server in context.signedInServers, then = then)
    }

    /** A web app path (as `apps/web` routes it) to the screen it shows, or null. */
    internal fun parseWebPath(rest: String): Destination? {
        if (rest.contains('#')) return null
        val queryAt = rest.indexOf('?')
        val path = (if (queryAt == -1) rest else rest.substring(0, queryAt)).ifEmpty { "/" }
        val query = if (queryAt == -1) "" else rest.substring(queryAt + 1)
        if (path == "/") {
            if (query.isEmpty()) return Destination.Home
            // `/?route=attention/...`: the web's notification route, one parameter, encoded once.
            if (!query.startsWith("route=") || query.contains('&')) return null
            val route = percentDecode(query.substring("route=".length)) ?: return null
            if (!route.startsWith("attention/")) return null
            return parseAttention(route.substring("attention/".length))
        }
        if (path == "/register") {
            // `/register?token=<token>`: an invitation, one parameter, the token as issued.
            if (!query.startsWith("token=") || query.contains('&')) return null
            val token = query.substring("token=".length)
            return if (INVITE_TOKEN.matches(token)) Destination.Join(token) else null
        }
        if (query.isNotEmpty() || !path.startsWith("/")) return null
        val segments = path.substring(1).split('/')
        val first = segments.first()
        if (first in WEB_ROUTES) {
            return when {
                segments.size == 1 -> SINGLE_WEB_ROUTES[first]
                segments.size == 2 && LINK_ID.matches(segments[1]) ->
                    when (first) {
                        "threads" -> Destination.Thread(segments[1])
                        "sessions" -> Destination.Session(segments[1])
                        else -> null
                    }
                else -> null
            }
        }
        if (first in NOT_VIEWS || NOT_VIEW_PREFIXES.any { first.startsWith(it) } || segments.size > MAX_VIEW_SEGMENTS || path.length > MAX_VIEW_PATH) return null
        if (segments.any { !VIEW_SEGMENT.matches(it) || it == "." || it.contains("..") }) return null
        return Destination.AppView(path)
    }

    // ---- shared ----------------------------------------------------------------------------

    private fun open(server: ServerOrigin?, destination: Destination, switchesServer: Boolean = false): RouteResult.Open =
        RouteResult.Open(server, destination, backStackFor(destination), switchesServer)

    /**
     * `decodeURIComponent`: every `%XX` to its byte, the result strict UTF-8; null on a
     * malformed escape or invalid UTF-8.
     */
    internal fun percentDecode(text: String): String? {
        if ('%' !in text) return text
        val out = ArrayList<Byte>(text.length)
        var i = 0
        while (i < text.length) {
            val c = text[i]
            if (c == '%') {
                val hi = text.getOrNull(i + 1)?.digitToIntOrNull(16) ?: return null
                val lo = text.getOrNull(i + 2)?.digitToIntOrNull(16) ?: return null
                out.add(((hi shl 4) or lo).toByte())
                i += 3
            } else {
                c.toString().encodeToByteArray().forEach { out.add(it) }
                i++
            }
        }
        return try {
            out.toByteArray().decodeToString(throwOnInvalidSequence = true)
        } catch (_: CharacterCodingException) {
            null
        }
    }

    private const val SCHEME = "liaison://"
    private const val HTTPS = "https://"
    private const val CONNECT_PREFIX = "liaison://connect?"
    private const val ATTENTION_PREFIX = "liaison://attention/"

    /** An id: what the API's own uuids and short ids are made of. */
    private val LINK_ID = Regex("^[A-Za-z0-9_-]{1,64}$")
    private val ATTENTION_PATH = Regex("^([a-z][a-z0-9_-]{0,63})/([a-z][a-z0-9_-]{0,63})/([A-Za-z0-9_.:@~+=,%-]{1,384})$")
    private val SAFE_ENTITY_ID = Regex("^[A-Za-z0-9_.:@~+=,-]{1,128}$")
    private val FOCUS_QUERY = Regex("^\\?thread=([^&#]*)&message=([^&#]*)$")

    private val ID_ROUTES: List<Pair<String, (String) -> Destination>> =
        listOf(
            "liaison://thread/" to { id -> Destination.Thread(id) },
            "liaison://session/" to { id -> Destination.Session(id) },
        )

    /** One DNS label under liaison.sh: a Cloud workspace host. */
    private val CLOUD_HOST = Regex("^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.liaison\\.sh$")

    /** liaison.sh hosts that are not workspaces (the site and its preview). */
    private val RESERVED_CLOUD_LABELS = setOf("www", "preview")

    private val SINGLE_WEB_ROUTES: Map<String, Destination> =
        mapOf(
            "chats" to Destination.ThreadsList,
            "sessions" to Destination.SessionsList,
            "approvals" to Destination.ApprovalsList,
            "work" to Destination.Work,
            "settings" to Destination.Settings,
            "search" to Destination.Search,
            "help" to Destination.Help,
        )

    /** First segments the native app has its own screen for: an unknown shape under them is refused. */
    private val WEB_ROUTES: Set<String> = SINGLE_WEB_ROUTES.keys + "threads"

    /** Server paths that are not views of the web app (the app link files' exclusions). */
    private val NOT_VIEWS = setOf("api", "auth", "oauth", ".well-known", "assets", "register", "")

    /** First segments excluded by prefix (`/ws*`, `/login*`, `/signup*`, `/pay*`). */
    private val NOT_VIEW_PREFIXES = listOf("ws", "login", "signup", "pay")

    /** An invite token: base64url, as `generateToken` issues it. */
    private val INVITE_TOKEN = Regex("^[A-Za-z0-9_-]{16,256}$")

    private val VIEW_SEGMENT = Regex("^[A-Za-z0-9_.:@~+=,-]{1,128}$")
    private const val MAX_VIEW_SEGMENTS = 8
    private const val MAX_VIEW_PATH = 512
}
