// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsBytes
import sh.liaison.core.platform.platformHttpEngine
import sh.liaison.core.server.ServerOrigin

/**
 * The add-on bundles of one server on disk ([BundleCache]): fetched by their token URL on that
 * server only, with no header of the session (the `?t=` token is the grant), never redirected.
 */
object AddOnBundles {
    /** The bundle cache of [server] under [root] (that server's own folder, purged at sign-out). */
    fun cache(server: ServerOrigin, root: String, clock: () -> Long): BundleCache {
        val http = HttpClient(platformHttpEngine()) {
            expectSuccess = false
            followRedirects = false
        }
        return BundleCache(BundleCache.serverDir(root, server.origin), { url -> fetch(http, server, url) }, clock)
    }

    /** [app]'s bundle source through [cache], checked against the add-on list's digest. */
    fun source(cache: BundleCache, app: AddOn): suspend () -> String = {
        val url = app.bundleUrl ?: throw FrameCallException("bundle: not served here")
        cache.source(app.name, app.version, url, app.bundleSha256)
    }

    /** [url] (a manifest's `uiBundleUrl`, relative or absolute) on [origin], or null when it points elsewhere. */
    fun absolute(origin: String, url: String): String? = when {
        url.startsWith("/") && !url.startsWith("//") && !url.contains('\\') -> origin + url
        url.startsWith("$origin/") -> url
        else -> null
    }

    private suspend fun fetch(http: HttpClient, server: ServerOrigin, url: String): ByteArray {
        val target = absolute(server.origin, url) ?: throw FrameCallException("bundle: not a URL of this server")
        val response = http.get(target)
        if (response.status.value != 200) throw FrameCallException("bundle: HTTP ${response.status.value}")
        return response.bodyAsBytes()
    }
}
