// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import sh.liaison.core.agents.AppNames
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.eventually
import sh.liaison.mobile.signInWithPassword

/** The store's rows against the real core and a MockEngine server. */
class AppStoreModelTest {
    private val worlds = mutableListOf<TestWorld>()

    @After
    fun tearDown() = worlds.forEach { it.close() }

    @Test
    fun rowsReadTheAppsNameNotItsId() {
        // P8 walk: the store listed "agreements", "boxtal", "shopify" where the web reads the name.
        val w = TestWorld().also { worlds += it }
        w.server.ok(
            "/api/app-catalog/catalog",
            """{"data":{"apps":[
                {"name":"agreements","displayName":"agreements","version":"0.8.14","installed":true},
                {"name":"api-connector","displayName":"API connector","version":"2.1.4","installed":false},
                {"name":"shipping","version":"1.0.0","installed":true}
            ]}}""",
        )
        w.server.ok("/api/app-catalog/install-permission", """{"data":{"canManageInstalls":true}}""")
        w.server.ok("/api/app-catalog", """{"data":[]}""")
        w.signInWithPassword()
        val ws = w.app.workspace.value!!
        val catalog = mapOf("kernel.capabilities.apps.shipping" to "Boxtal")
        val model = AppStoreModel(ws.connection.api, w.scope) { name, displayName ->
            AppNames.addOn(name, displayName, english = true) { catalog[it] }
        }
        w.onModel { model.load() }
        eventually(message = "rows") { model.state.value.entries.size == 3 }
        assertEquals(listOf("Agreements", "API connector", "Boxtal"), model.state.value.entries.map { it.displayName })
    }

    @Test
    fun onlyAnAppWithAnUpdateChannelOffersCheckForAnUpdate() {
        // P8 walk: every installed row offered Check for an update; a bundled app has no update
        // channel, so the tap could only fail. The web shows the button only with `updateUrl`.
        val w = TestWorld().also { worlds += it }
        w.server.ok(
            "/api/app-catalog/catalog",
            """{"data":{"apps":[
                {"name":"stripe","displayName":"Stripe","version":"0.1.54","installed":true},
                {"name":"acme","displayName":"Acme","version":"1.2.0","installed":true}
            ]}}""",
        )
        w.server.ok("/api/app-catalog/install-permission", """{"data":{"canManageInstalls":true}}""")
        w.server.ok(
            "/api/app-catalog",
            """{"data":[
                {"name":"stripe","version":"0.1.54","source":"installed","status":"active","core":false,"orgStatus":"active"},
                {"name":"acme","version":"1.2.0","source":"installed","status":"active","core":false,"orgStatus":"active","updateUrl":"https://apps.example/acme.liaisonapp"}
            ]}""",
        )
        w.signInWithPassword()
        val ws = w.app.workspace.value!!
        val model = AppStoreModel(ws.connection.api, w.scope) { _, displayName -> displayName }
        w.onModel { model.load() }
        eventually(message = "rows") { model.state.value.entries.size == 2 }
        assertEquals(mapOf("stripe" to false, "acme" to true), model.state.value.entries.associate { it.name to it.updatable })
    }
}
