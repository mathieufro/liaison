// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.mobile.shell.Routes
import sh.liaison.core.routing.RouterContext
import sh.liaison.core.server.ServerOrigin

/**
 * The app link filter, the server's app link files and the core Router agree (P2F-3):
 * the manifest leaves out exactly the paths the server excludes, every path the server
 * includes routes in the app, and every excluded path is refused by the Router (so a link
 * that still reaches the app below Android 15 goes back to the browser).
 */
class AppLinksManifestTest {
    private val ns = "http://schemas.android.com/apk/res/android"
    private val manifest = File("src/main/AndroidManifest.xml")
    private val wellKnown = File("../../../apps/api/src/modules/native-links/well-known-routes.ts")
    private val current = ServerOrigin.parse("https://acme.liaison.sh")!!
    private val context = RouterContext(current)

    private fun appLinkFilter(): Element {
        val doc = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }.newDocumentBuilder().parse(manifest)
        val filters = doc.getElementsByTagName("intent-filter")
        return (0 until filters.length).map { filters.item(it) as Element }.single { it.getAttributeNS(ns, "autoVerify") == "true" }
    }

    private fun Element.children(tag: String): List<Element> =
        (0 until childNodes.length).mapNotNull { childNodes.item(it) as? Element }.filter { it.tagName == tag }

    /** The quoted strings of one exported array in well-known-routes.ts. */
    private fun serverList(name: String): List<String> {
        val text = wellKnown.readText()
        val start = text.indexOf("export const $name")
        assertTrue("$name in ${wellKnown.path}", start >= 0)
        val body = text.substring(start, text.indexOf("\n]", start))
        return Regex("path: \"([^\"]*)\"|^\\s*\"([^\"]*)\",", RegexOption.MULTILINE).findAll(body).map { m ->
            m.groupValues[1].ifEmpty { m.groupValues[2] }
        }.toList()
    }

    @Test
    fun theFilterLeavesOutExactlyWhatTheServerExcludes() {
        val filter = appLinkFilter()
        val data = filter.children("data")
        assertEquals(listOf("https"), data.mapNotNull { it.getAttributeNS(ns, "scheme").ifEmpty { null } })
        assertEquals(listOf("*.liaison.sh"), data.mapNotNull { it.getAttributeNS(ns, "host").ifEmpty { null } })
        assertEquals("every other path opens the app", listOf("/"), data.mapNotNull { it.getAttributeNS(ns, "pathPrefix").ifEmpty { null } })
        val excluded = filter.children("uri-relative-filter-group").map { group ->
            assertEquals("false", group.getAttributeNS(ns, "allow"))
            group.children("data").single().getAttributeNS(ns, "pathPrefix")
        }
        val server = serverList("APP_LINK_EXCLUDED_PATHS").map { it.removeSuffix("*") }
        assertTrue(server.isNotEmpty())
        assertEquals(server.sorted(), excluded.sorted())
    }

    @Test
    fun everyPathTheServerIncludesRoutesInTheApp() {
        val token = "invite_" + "0".repeat(36)
        val samples = mapOf(
            "/threads/*" to "/threads/t1",
            "/sessions/*" to "/sessions/s1",
            "/register" to "/register?token=$token",
            "/" to "/?route=attention%2Fprojects%2Ftask%2Ftask-1",
            "/*" to "/invoicing/run/r1",
        )
        val paths = serverList("APP_LINK_INCLUDED_PATHS")
        assertTrue("invites, notification routes and add-on views are included", paths.containsAll(listOf("/register", "/", "/*")))
        for (path in paths) {
            val link = "https://acme.liaison.sh" + (samples[path] ?: path)
            val result = Router.route(link, context)
            assertTrue("$link routes (got $result)", result is RouteResult.Open)
        }
    }

    @Test
    fun everyAddOnViewPathIsAnAppLinkThatOpensTheContainer() {
        val excluded = serverList("APP_LINK_EXCLUDED_PATHS").map { it.removeSuffix("*") }
        val manifests = java.io.File("../../../bundled-apps").listFiles().orEmpty().map { java.io.File(it, "app.manifest.json") } +
            java.io.File("../parity/fixture-app/app.manifest.json")
        val patterns = manifests.filter { it.isFile }.flatMap { f ->
            Regex("\"urlPattern\":\\s*\"([^\"]+)\"").findAll(f.readText()).map { it.groupValues[1] }.toList()
        }
        assertTrue("the bundled apps' and the fixture's view patterns (${patterns.size})", patterns.size >= 40)
        for (pattern in patterns) {
            val path = pattern.replace(Regex(":[A-Za-z_][A-Za-z0-9_]*"), "x-1")
            assertTrue("$path is not an excluded path", excluded.none { path.startsWith(it) })
            val open = Router.route("https://acme.liaison.sh$path", context) as? RouteResult.Open
            assertEquals(path, sh.liaison.mobile.apphost.AddOnViewRoute(path), open?.let { Routes.routeOf(it.destination) })
        }
    }

    @Test
    fun everyExcludedPathIsRefusedByTheRouter() {
        for (prefix in serverList("APP_LINK_EXCLUDED_PATHS").map { it.removeSuffix("*") }) {
            val link = "https://acme.liaison.sh${prefix}x"
            assertEquals(link, RouteResult.Ignored, Router.route(link, context))
        }
        assertNotEquals(RouteResult.Ignored, Router.route("https://acme.liaison.sh/work", context))
    }
}
