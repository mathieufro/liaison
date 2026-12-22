// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

/**
 * The paths a frame may name, port of the web host's `appOwnRoute`, `frameNavigationTarget` and
 * `externalTarget` (apps/web/src/framework/isolated-app.tsx, host-app-calls.ts). The shared
 * vectors (apps/native/parity/frame-path-vectors.json) hold both sides to one answer.
 */
object FramePaths {
    private val ENCODED_SEPARATOR = Regex("%(2f|5c|2e)", RegexOption.IGNORE_CASE)
    private val APP_NAME = Regex("^[a-z][a-z0-9-]*$")
    private val FILE_ID = Regex("^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$")

    /** Characters a browser's URL parser leaves as they are in a path (WHATWG path percent-encode set, inverted). */
    private fun keepsInPath(c: Char): Boolean =
        c.code in 0x21..0x7E && c != '"' && c != '#' && c != '<' && c != '>' && c != '?' && c != '`' && c != '{' && c != '}'

    /** Characters kept as they are in a query (WHATWG query percent-encode set, inverted; `'` kept: not special). */
    private fun keepsInQuery(c: Char): Boolean =
        c.code in 0x21..0x7E && c != '"' && c != '#' && c != '<' && c != '>'

    private fun encode(text: String, keep: (Char) -> Boolean): String = buildString {
        for (byte in text.encodeToByteArray()) {
            val c = (byte.toInt() and 0xFF).toChar()
            if (byte >= 0 && keep(c)) append(c) else {
                append('%')
                append(HEX[(byte.toInt() shr 4) and 0xF])
                append(HEX[byte.toInt() and 0xF])
            }
        }
    }

    private const val HEX = "0123456789ABCDEF"

    /** A parsed plain path: its pathname and `?query` (empty when none), the fragment dropped. */
    data class PlainPath(val pathname: String, val search: String, val hash: String)

    /**
     * The path, normalised the way a browser sends it, when it is a plain path on the page's
     * own origin: an absolute URL, another host, a backslash, a dot segment or an encoded slash,
     * backslash or dot is refused.
     */
    fun plainPath(path: String): PlainPath? {
        if (!path.startsWith("/") || path.startsWith("//") || path.contains('\\')) return null
        if (ENCODED_SEPARATOR.containsMatchIn(path)) return null
        // A browser drops tabs and newlines inside a URL and trims C0 controls and spaces at its
        // ends; a path that relies on either is not a plain one.
        if (path.any { it.code < 0x20 || it.code == 0x7F }) return null
        val hashAt = path.indexOf('#')
        val beforeHash = if (hashAt >= 0) path.substring(0, hashAt) else path
        val hash = if (hashAt >= 0) path.substring(hashAt) else ""
        val queryAt = beforeHash.indexOf('?')
        val rawPath = if (queryAt >= 0) beforeHash.substring(0, queryAt) else beforeHash
        val rawQuery = if (queryAt >= 0) beforeHash.substring(queryAt + 1) else null
        if (rawPath.split('/').any { it == "." || it == ".." }) return null
        val pathname = encode(rawPath, ::keepsInPath)
        val search = when {
            rawQuery == null || rawQuery.isEmpty() -> ""
            else -> "?" + encode(rawQuery, ::keepsInQuery)
        }
        return PlainPath(pathname, search, if (hash == "#") "" else encode(hash.drop(1), ::keepsInPath).let { if (it.isEmpty()) "" else "#$it" })
    }

    private fun isAtOrUnder(pathname: String, base: String): Boolean = pathname == base || pathname.startsWith("$base/")

    /** `/api/apps/<app>` and below, normalised; null for anything else (refused before any request). */
    fun appOwnRoute(app: String, path: String): String? {
        val url = plainPath(path) ?: return null
        val own = "/api/apps/" + encode(app) { it.isLetterOrDigit() || it == '-' || it == '_' || it == '.' || it == '!' || it == '~' || it == '*' || it == '\'' || it == '(' || it == ')' }
        if (!isAtOrUnder(url.pathname, own)) return null
        return url.pathname + url.search
    }

    /**
     * The file a frame's `fetchBlob` names by its own route (`/api/files/<id>/inline`), normalised,
     * or null for any other path (web `frameFileRoute`). Whether the frame may read it is the caller's.
     */
    fun fileRouteId(path: String): String? {
        val url = plainPath(path) ?: return null
        val segments = url.pathname.split('/')
        if (segments.size != 5 || segments[0] != "" || segments[1] != "api" || segments[2] != "files" || segments[4] != "inline") return null
        return segments[3].takeIf { FILE_ID.matches(it) }
    }

    /** The bytes path of a file the host may fetch for this frame (`/api/files/<id>/inline`), or null. */
    fun fileInlinePath(fileId: String): String? = if (FILE_ID.matches(fileId)) "/api/files/$fileId/inline" else null

    /** A file id as the kernel mints them. */
    fun isFileId(value: String): Boolean = FILE_ID.matches(value)

    /**
     * The Liaison path a frame may navigate to, or null: the app's own routes (`/<app>` and below),
     * the detail pages of its own entities (`/detail/<app>/...`), its own settings page (the apps
     * settings root means that page) and the connectors page. [ownTabPath] answers whether a
     * path outside `/<app>` opens one of this app's own tab types. Native keeps the web's targets.
     */
    fun navigationTarget(app: String, path: String, ownTabPath: (String) -> Boolean = { false }): String? {
        if (!APP_NAME.matches(app)) return null
        if (app !in RESERVED_ROUTE_SEGMENTS) detailTarget(app, path)?.let { return it }
        val url = plainPath(path) ?: return null
        val pathname = url.pathname
        if (app !in RESERVED_ROUTE_SEGMENTS && isAtOrUnder(pathname, "/$app")) return pathname + url.search + url.hash
        val first = pathname.split('/').getOrNull(1).orEmpty()
        if (first.isNotEmpty() && first !in RESERVED_ROUTE_SEGMENTS && ownTabPath(pathname)) return pathname + url.search + url.hash
        val settings = "$SETTINGS_APPS_ROOT/$app"
        if (isAtOrUnder(pathname, settings) || pathname == SETTINGS_CONNECTORS_PATH) return pathname
        if (pathname == SETTINGS_APPS_ROOT) return settings
        return null
    }

    private val DETAIL_ENTITY = Regex("^[A-Za-z][A-Za-z0-9_-]{0,63}$")

    /**
     * The detail page of one of the app's own entities, `/detail/<app>/<entity>/<id>`, query kept
     * and hash dropped, or null. The id is `encodeURIComponent` of the entity's id, so it is the one
     * segment where an encoded separator is the norm (a GID's `%2F`): it may sit there, and only
     * there; decoded once (the router's reading) the id must be valid UTF-8 with no control
     * character, backslash or dot segment. Port of the web's `frameDetailTarget`.
     */
    private fun detailTarget(app: String, path: String): String? {
        val prefix = "/detail/$app/"
        if (!path.startsWith(prefix)) return null
        val end = path.indexOfFirst { it == '?' || it == '#' }.let { if (it < 0) path.length else it }
        val rest = path.substring(prefix.length, end).split('/')
        if (rest.size != 2) return null
        val (entity, rawId) = rest
        if (!DETAIL_ENTITY.matches(entity) || rawId.isEmpty()) return null
        val id = sh.liaison.core.routing.Router.percentDecode(rawId) ?: return null
        if (id.any { it.code < 0x20 || it.code == 0x7F || it == '\\' }) return null
        if (id.split('/').any { it == "." || it == ".." }) return null
        // The rest of the path is held to the plain-path rules with the id set aside.
        val plain = plainPath(prefix + entity + "/id" + path.substring(end)) ?: return null
        return prefix + entity + "/" + encode(rawId, ::keepsInPath) + plain.search
    }

    const val SETTINGS_APPS_ROOT: String = "/settings/apps"
    const val SETTINGS_CONNECTORS_PATH: String = "/settings/connectors"

    /**
     * First path segments that are Liaison's own pages (packages/shared/src/reserved-web-routes.ts; `AppHostDispatchTest` holds the two lists equal): an app
     * named after one never owns it through its prefix.
     */
    val RESERVED_ROUTE_SEGMENTS: Set<String> = setOf(
        "login", "register", "reset-password", "auth", "demo", "connect", "a", "portal",
        "threads", "sessions", "import-sessions", "settings", "work", "chats", "approvals", "search",
        "detail", "agents", "help", "help-docs", "agent", "dashboard", "dashboards", "dashboard-table",
        "apps", "sign", "api",
    )

    /** Whether [host] is one of [declared] (`*.example.com` covers sub-hosts only). */
    fun hostDeclared(host: String, declared: List<String>): Boolean {
        val h = host.lowercase()
        return declared.any { pattern ->
            val p = pattern.lowercase()
            if (p.startsWith("*.")) h.endsWith(p.drop(1)) && h.length > p.length - 1 else h == p
        }
    }

    private val HTTPS_URL = Regex("^https://([^/?#@\\s]+)([/?#][^\\s]*)?$", RegexOption.IGNORE_CASE)

    /**
     * The URL an app may open in the system browser, or null: https only, no credentials, a host
     * its manifest declares, never the bound server's own origin.
     */
    fun externalTarget(url: String, declared: List<String>, serverOrigin: String): String? {
        val target = linkTarget(url, serverOrigin) ?: return null
        return target.takeIf { hostDeclared(hostOf(it), declared) }
    }

    /** The host of a URL [linkTarget] or [externalTarget] returned. */
    fun hostOf(target: String): String = target.removePrefix("https://").substringBefore('/').substringBefore(':')

    /**
     * An https page a person's tap may open after the host's confirm (D31), whatever its host,
     * or null: https only, no credentials, never the bound server's own origin.
     */
    fun linkTarget(url: String, serverOrigin: String): String? {
        if (url.length > 4_096) return null
        val match = HTTPS_URL.matchEntire(url) ?: return null
        val authority = match.groupValues[1]
        val host = authority.substringBefore(':').lowercase()
        val port = authority.substringAfter(':', "")
        if (host.isEmpty() || port.isNotEmpty() && (port.toIntOrNull() == null || port.toInt() !in 1..65535)) return null
        if (host.any { !(it.isLetterOrDigit() || it == '.' || it == '-') }) return null
        val origin = "https://$host" + if (port.isNotEmpty() && port != "443") ":$port" else ""
        if (origin == serverOrigin.lowercase()) return null
        return origin + match.groupValues[2].ifEmpty { "/" }
    }
}
