// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.RouteResult
import sh.liaison.core.routing.Router
import sh.liaison.core.routing.RouterContext
import sh.liaison.core.server.ServerOrigin
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull

/** 4.7.2 guard, rules 4 and 5: the paths a frame may reach or open, on the shared vectors. */
class FramePathsTest {
    @Test
    fun everySharedVectorGetsTheWebAnswer() {
        val root = Json.parseToJsonElement(File("../parity/frame-path-vectors.json").readText()) as JsonObject
        val app = root["app"]!!.jsonPrimitive.content
        val cases = root["cases"] as JsonArray
        check(cases.size > 20)
        for (case in cases) {
            case as JsonObject
            val own = case["own"]
            val expected = if (own == null || own is JsonNull) null else own.jsonPrimitive.content
            assertEquals(expected, FramePaths.appOwnRoute(app, case["path"]!!.jsonPrimitive.content), case["name"]!!.jsonPrimitive.content)
        }
    }

    @Test
    fun climbingOutOfTheAppRoutesIsRefused() {
        assertNull(FramePaths.appOwnRoute("parity-fixture", "/api/apps/parity-fixture/../../auth/refresh"))
        assertNull(FramePaths.appOwnRoute("parity-fixture", "/api/apps/tickets/teams"))
        assertNull(FramePaths.appOwnRoute("parity-fixture", "/api/auth/refresh"))
    }

    @Test
    fun navigationStaysOnTheAppsOwnPages() {
        val nav = { p: String -> FramePaths.navigationTarget("fixture", p) }
        assertEquals("/fixture/calls?x=1", nav("/fixture/calls?x=1"))
        assertEquals("/detail/fixture/item/1", nav("/detail/fixture/item/1#h"))
        assertEquals("/settings/apps/fixture", nav("/settings/apps"))
        assertEquals("/settings/apps/fixture", nav("/settings/apps/fixture?evil=1"))
        assertEquals("/settings/connectors", nav("/settings/connectors"))
        for (refused in listOf("/settings/apps/other", "/other/x", "/login/magic", "//evil.example", "https://evil.example/fixture", "/fixture/../login", "/approvals")) {
            assertNull(nav(refused), refused)
        }
        // An app named after a Liaison page never owns it.
        assertNull(FramePaths.navigationTarget("login", "/login/magic"))
        // A tab type of the app's own declared outside /<app>.
        assertEquals("/catalogue/x", FramePaths.navigationTarget("fixture", "/catalogue/x") { it.startsWith("/catalogue/") })
    }

    @Test
    fun aDetailLinkWithAnEncodedIdOpensItsPage() {
        // An app's row opens `/detail/<app>/<entity>/<encodeURIComponent(id)>`; a GID's
        // encoded slashes were refused as a separator, so the row opened nothing.
        val server = ServerOrigin.parse("https://acme.liaison.sh")!!
        val ctx = RouterContext(server, setOf(server))
        // Market and customer list rows; product and return rows on the app's Home (F108).
        for ((entity, gid) in listOf(
            "market" to "gid://shopify/Market/9200000",
            "customer" to "gid://shopify/Customer/24929631043750",
            "product" to "gid://shopify/Product/8",
            "return" to "gid://shopify/Return/3",
        )) {
            val path = "/detail/shopify/$entity/${gid.replace(":", "%3A").replace("/", "%2F")}"
            val target = FramePaths.navigationTarget("shopify", "$path?tab=1#h")
            assertEquals("$path?tab=1", target, entity)
            val open = assertIs<RouteResult.Open>(Router.route(server.origin + target!!.substringBefore('?'), ctx), entity)
            assertEquals(Destination.Detail("shopify", entity, gid), open.destination)
        }
        assertEquals("/detail/shopify/order/7", FramePaths.navigationTarget("shopify", "/detail/shopify/order/7"))
        // The id is the only place an encoded separator may sit, and decoded it never climbs.
        for (refused in listOf(
            "/detail/shopify%2Fmarket/1",
            "/detail/shopify/market%2Fx/1",
            "/detail/shopify/market/..%2F..%2Flogin",
            "/detail/shopify/market/%2E%2E",
            "/detail/shopify/market/a%5Cb",
            "/detail/shopify/market/a/b%2Fc",
            "/detail/shopify/market/%E0%A4%A",
            "/detail/shopify/market/a%0Ab",
            "/detail/other/market/gid%3A%2F%2Fx",
            "/fixture/a%2Fb",
        )) {
            assertNull(FramePaths.navigationTarget("shopify", refused), refused)
        }
    }

    @Test
    fun externalLinksAreHttpsOnADeclaredHost() {
        val hosts = listOf("fixture.example", "*.docs.example")
        val server = "https://liaison.example.com"
        assertEquals("https://fixture.example/docs", FramePaths.externalTarget("https://fixture.example/docs", hosts, server))
        assertEquals("https://a.docs.example/", FramePaths.externalTarget("https://a.docs.example", hosts, server))
        for (refused in listOf(
            "http://fixture.example", "https://elsewhere.example", "https://user:pw@fixture.example/", "javascript:alert(1)",
            "https://docs.example/", "https://liaison.example.com/x", "intent://fixture.example", "https://fixture.example.evil.test/",
        )) {
            assertNull(FramePaths.externalTarget(refused, hosts + "liaison.example.com", server), refused)
        }
    }

    @Test
    fun aLinkTargetIsAnyHttpsHostButNeverCredentialsOrTheServer() {
        val server = "https://liaison.example.com"
        assertEquals("https://alerts.elsewhere.example/a?b=1", FramePaths.linkTarget("https://alerts.elsewhere.example/a?b=1", server))
        assertEquals("alerts.elsewhere.example", FramePaths.hostOf("https://alerts.elsewhere.example:8443/a"))
        for (refused in listOf(
            "http://elsewhere.example", "https://user:pw@elsewhere.example/", "javascript:alert(1)",
            "https://liaison.example.com/x", "intent://elsewhere.example", "https://bad host.example/",
        )) {
            assertNull(FramePaths.linkTarget(refused, server), refused)
        }
    }
}
