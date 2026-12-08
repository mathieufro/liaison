// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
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
