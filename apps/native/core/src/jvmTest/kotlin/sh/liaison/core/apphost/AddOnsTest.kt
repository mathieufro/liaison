// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.apphost

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json
import sh.liaison.core.appsettings.AppSettingsClient
import sh.liaison.core.appsettings.AppSettingsSession
import sh.liaison.core.appsettings.SettingsBlock
import sh.liaison.core.appsettings.SettingsCompat
import sh.liaison.core.appsettings.SettingsPage
import sh.liaison.core.appsettings.ToolOutcome
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.ListAddonManifestsResponse
import sh.liaison.core.contract.ListSlotPanelsDataPanelsItem
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** T6.3: links, detail views, slots and the Apps index against real manifests (S3, S30, S32). */
class AddOnsTest {
    private val fixtureDir = File("../parity/fixture-app")
    private val fixture = ContractJson.parseToJsonElement(File(fixtureDir, "app.manifest.json").readText()).jsonObject

    private fun variant(name: String): JsonObject {
        val overlay = ContractJson.parseToJsonElement(File(fixtureDir, "variants/$name.json").readText()).jsonObject
        return JsonObject(fixture + overlay.filterKeys { it != "\$comment" })
    }

    /** One manifests entry as `GET /api/app-catalog/manifests` builds it from [manifest]. */
    private fun entry(manifest: JsonObject, bundle: Boolean = true, firstParty: Boolean = false): JsonObject = buildJsonObject {
        val name = (manifest["name"] as JsonPrimitive).content
        put("name", name)
        if (firstParty) put("firstParty", true)
        put(
            "manifest",
            JsonObject(manifest.filterKeys { it in MANIFEST_KEYS }),
        )
        put("uiBundleUrl", if (bundle) JsonPrimitive("/api/apps/$name/1.0.0/ui.js?t=tok") else kotlinx.serialization.json.JsonNull)
        put("externalHosts", JsonArray(listOf(JsonPrimitive("fixture.example"))))
    }

    private fun directory(vararg entries: JsonObject, unavailable: List<String> = emptyList()): AddOnDirectory =
        AddOnDirectory.of(
            ContractJson.decodeFromJsonElement(
                ListAddonManifestsResponse.serializer(),
                buildJsonObject {
                    put("data", JsonArray(entries.toList()))
                    put("unavailableApps", JsonArray(unavailable.map(::JsonPrimitive)))
                },
            ),
        )

    private val dir = directory(entry(fixture))

    @Test
    fun anAppWhoseSettingsPageIsNativeIsNotListedTwice() {
        assertEquals(listOf("parity-fixture"), dir.withSettings().map { it.name })
        assertEquals(emptyList(), dir.withSettings(except = listOf("parity-fixture", "calendar")).map { it.name })
    }

    @Test
    fun aLinkOpensTheTabTypeItsUrlPatternNames() {
        val calls = assertNotNull(dir.resolve("/parity-fixture/calls"))
        assertEquals("FixtureCalls", calls.exportName)
        assertEquals("Host calls", calls.title)
        assertEquals(JsonPrimitive("parity-fixture/calls"), calls.props["entityId"])
        assertEquals("FixtureHome", dir.resolve("/parity-fixture")?.exportName)
        assertEquals("FixtureHostile", dir.resolve("/parity-fixture/hostile")?.exportName)
        // A static pattern also takes the paths under it (web matchUrlPattern), longest first.
        assertEquals("FixtureCalls", dir.resolve("/parity-fixture/calls/extra")?.exportName)
        assertEquals("FixtureHome", dir.resolve("/parity-fixture/other")?.exportName)
        assertNull(dir.resolve("/tickets/t-1"), "not an add-on's")
        assertNull(dir.resolve("/parity-fixture-other"), "a longer name is another app")
    }

    @Test
    fun anAppsOwnPageQueryKeepsItsViewAndReachesTheFrame() {
        // P8-F93: a filter the app sets in the page URL (`?status=in-transit`) found no view, so the
        // native host dropped the app's navigate and the filter never applied.
        val filtered = assertNotNull(dir.resolve("/parity-fixture/calls?status=in-transit&page=2"))
        assertEquals("FixtureCalls", filtered.exportName)
        assertEquals("/parity-fixture/calls?status=in-transit&page=2", filtered.path, "the frame reads the query")
        assertEquals(JsonPrimitive("parity-fixture/calls"), filtered.props["entityId"])
        assertNull(dir.resolve("/parity-fixture/calls?x=<script>"), "a query outside URL-safe characters")
        assertNull(dir.resolve("/parity-fixture/calls#top"))
    }

    @Test
    fun anAppIsNamedByItsActivityBarLabelLikeOnTheWeb() {
        // P8 walk: slot rows and the Apps index read "agreements" (a manifest with no displayName).
        val agreements = ContractJson.parseToJsonElement(File("../../../bundled-apps/agreements/app.manifest.json").readText()).jsonObject
        val named = directory(entry(agreements)).addOns.single { it.name == "agreements" }
        assertEquals("Agreements", named.displayName)
        val bare = buildJsonObject { agreements.filterKeys { it != "views" }.forEach { (k, v) -> put(k, v) } }
        assertEquals("agreements", directory(entry(bare)).addOns.single().displayName)
    }

    @Test
    fun everyBundledAppPatternResolvesToItsOwnView() {
        val manifests = File("../../../bundled-apps").listFiles().orEmpty()
            .map { File(it, "app.manifest.json") }.filter { it.isFile }
            .map { ContractJson.parseToJsonElement(it.readText()).jsonObject }
        val all = directory(*manifests.map { entry(it) }.toTypedArray())
        var checked = 0
        for (m in manifests) {
            val name = (m["name"] as JsonPrimitive).content
            val tabs = ((m["views"] as? JsonObject)?.get("tabTypes") as? JsonObject).orEmpty()
            for ((type, t) in tabs) {
                val pattern = ((t as JsonObject)["urlPattern"] as? JsonPrimitive)?.content ?: continue
                val path = pattern.replace(Regex(":[A-Za-z_][A-Za-z0-9_]*"), "x-1")
                val view = assertNotNull(all.resolve(path), "$name:$type $path")
                assertEquals(name, view.app.name, "$name:$type")
                assertEquals((t["component"] as JsonPrimitive).content, view.exportName, "$name:$type $path")
                if (':' in pattern) assertEquals(JsonPrimitive("x-1"), view.props["entityId"])
                checked++
            }
        }
        assertTrue(checked >= 40, "the bundled apps' tab patterns ($checked)")
    }

    @Test
    fun aPatternWithAParamTakesOneSegmentAndRoundTrips() {
        assertEquals("r-7", AddOnDirectory.match("/invoicing/run/:runId", "/invoicing/run/r-7"))
        assertNull(AddOnDirectory.match("/invoicing/run/:runId", "/invoicing/run/r-7/x"))
        assertNull(AddOnDirectory.match("/invoicing/run/:runId", "/invoicing/run"))
        assertEquals("/invoicing/run/a%2Fb", AddOnDirectory.patternToPath("/invoicing/run/:runId", "a/b"))
        assertEquals("/invoicing", AddOnDirectory.patternToPath("/invoicing", "home"))
    }

    @Test
    fun aDetailLinkOpensTheAppsDetailViewWithTheWebsProps() {
        val v = assertNotNull(dir.detail("parity-fixture", "item", "gid://x/1"))
        assertEquals("FixtureItemDetail", v.exportName)
        assertEquals(mapOf<String, JsonElement>("id" to JsonPrimitive("gid://x/1")), v.props)
        assertEquals("/detail/parity-fixture/item/gid%3A%2F%2Fx%2F1", v.path)
        val refund = assertNotNull(dir.detail("parity-fixture", "item", "r1", orderId = "o1"))
        assertEquals(JsonPrimitive("o1"), refund.props["orderId"])
        assertEquals("/detail/parity-fixture/item/o1:r1", refund.path)
        assertNull(dir.detail("parity-fixture", "nope", "1"))
    }

    @Test
    fun anAppWithoutItsBundleHereOrTurnedOffOpensNothing() {
        assertNull(directory(entry(fixture, bundle = false)).resolve("/parity-fixture/calls"))
        val off = directory(entry(fixture), unavailable = listOf("parity-fixture"))
        assertNull(off.resolve("/parity-fixture/calls"))
        assertNull(off.detail("parity-fixture", "item", "1"))
        assertTrue(off.index().isEmpty())
    }

    @Test
    fun framesOpenTabsAndOwnTheirPaths() {
        val t = assertNotNull(dir.tab("parity-fixture", "calls", "x", "Calls (2)"))
        assertEquals("/parity-fixture/calls", t.path)
        assertEquals("Calls (2)", t.title)
        assertNull(dir.tab("parity-fixture", "missing", "x"))
        // A frame names the tab type as the web registry does: `<app>:<type>`, its own app only.
        assertEquals("/parity-fixture/calls", dir.frameTab("parity-fixture", "parity-fixture:calls", "x")?.path)
        assertNull(dir.frameTab("parity-fixture", "calls", "x"))
        assertNull(dir.frameTab("parity-fixture", "other:calls", "x"))
        assertTrue(dir.ownsTabPath("parity-fixture", "/parity-fixture/hostile"))
        assertFalse(dir.ownsTabPath("other", "/parity-fixture/hostile"))
    }

    @Test
    fun slotPanelsBecomeCardsOnlyForAppsDrawnHere() {
        fun panel(app: String, component: String) = ListSlotPanelsDataPanelsItem(app = app, component = component, id = component, label = "Fixture")
        val cards = dir.slotCards(listOf(panel("parity-fixture", "FixtureTicketPanel"), panel("tickets", "Kernel"), panel("parity-fixture", "bad name")))
        assertEquals(listOf("FixtureTicketPanel"), cards.map { it.component })
        val v = dir.slotView(cards.single(), "t-1", mapOf("ticketId" to "t-1"))
        assertEquals("FixtureTicketPanel", v.exportName)
        assertEquals(JsonPrimitive("t-1"), v.props["entityId"])
        assertEquals(JsonPrimitive("t-1"), v.props["ticketId"])
    }

    @Test
    fun anApprovalPanelGetsTheRequestAsTheWebGivesIt() {
        val card = dir.slotCards(listOf(ListSlotPanelsDataPanelsItem(app = "parity-fixture", component = "FixtureTicketPanel", id = "p", label = "Run"))).single()
        val props = """{"approvalId":"a-1","status":"pending","payload":{"items":[{"item_id":"i-1"}]},"canDecide":true,"viewerScopes":["*"],"entityId":"spoof"}"""
        val v = dir.slotView(card, "a-1", emptyMap(), props)
        assertEquals(JsonPrimitive("a-1"), v.props["approvalId"])
        assertEquals(JsonPrimitive(true), v.props["canDecide"])
        assertEquals("i-1", ((v.props["payload"] as JsonObject)["items"] as JsonArray)[0].let { (it as JsonObject)["item_id"] }?.let { (it as JsonPrimitive).content })
        assertEquals(JsonPrimitive("a-1"), v.props["entityId"])
        // A panel keeps the host card's side margins, as on the web.
        assertTrue(v.panel)
        // Anything but a JSON object adds nothing.
        assertEquals(setOf("entityId"), dir.slotView(card, "a-1", emptyMap(), "[1]").props.keys)
        assertEquals(setOf("entityId"), dir.slotView(card, "a-1", emptyMap(), "{").props.keys)
    }

    @Test
    fun aViewsStructuredPropsCrossToTheFrameAsOnTheWeb() {
        // P8-F84: primitives only left an approval panel without its payload ("0 invoices").
        val payload = ContractJson.parseToJsonElement("""{"run_id":"r-1","items":[{"item_id":"i-1","total_minor":"34800"}]}""")
        var deep: JsonElement = JsonPrimitive("bottom")
        repeat(10) { deep = JsonArray(listOf(deep)) }
        val crossed = FrameProtocol.frameProps(mapOf("payload" to payload, "viewerScopes" to JsonArray(listOf(JsonPrimitive("*"))), "deep" to deep, "n" to JsonPrimitive(1)))
        assertEquals(payload, crossed["payload"])
        assertEquals(JsonArray(listOf(JsonPrimitive("*"))), crossed["viewerScopes"])
        assertEquals(JsonPrimitive(1), crossed["n"])
        // Past eight levels a value is dropped, as the web's MAX_PROP_DEPTH.
        var level = crossed["deep"]
        var depth = 0
        while (level is JsonArray && level.isNotEmpty()) { level = level[0]; depth++ }
        assertTrue(depth < 10)
    }

    @Test
    fun aHostFrameIsToldTheContributionsToItsOwnSlots() {
        val contributor = buildJsonObject {
            put("name", "shipper")
            put("views", buildJsonObject { })
            put("slots", Json.parseToJsonElement(
                """{"parity-fixture":{"item_detail":{"tabs":[{"id":"shipment","label":"Shipment","component":"ShipTab"}]}},
                   "other":{"x":{"tabs":[{"id":"no","label":"No","component":"No"}]}}}""",
            ))
        }
        val d = directory(entry(fixture), entry(contributor))
        val slots = d.frameSlots("parity-fixture")
        assertEquals(setOf("parity-fixture.item_detail"), slots.keys)
        assertEquals("""[{"app":"shipper","id":"shipment"}]""", slots.getValue("parity-fixture.item_detail").toString())
        assertEquals(slots, d.resolve("/parity-fixture/calls")?.slots, "a tab view carries them")
        assertEquals(slots, d.detail("parity-fixture", "item", "i-1")?.slots, "a detail view too")
        // A contributor not drawn here contributes nothing the phone could open.
        assertTrue(directory(entry(fixture), entry(contributor, bundle = false)).frameSlots("parity-fixture").isEmpty())
        // The frame names a nested slot `<host>.<slot>`; the server lists it as `.tabs` or `.panels`.
        assertEquals(listOf("a.b.tabs", "a.b.panels"), SlotAnchor("a.b", "x", "y", "z").panelSlots)
        assertEquals(listOf("tickets.detail.tabs"), SlotAnchor("tickets.detail.tabs", "x", "y", "z").panelSlots)
    }

    @Test
    fun aFramesSlotAnchorOpensTheMatchingCardOnly() {
        fun panel(id: String) = ListSlotPanelsDataPanelsItem(app = "parity-fixture", component = "FixtureShipmentTab", id = id, label = "Shipment")
        val cards = dir.slotCards(listOf(panel("shipment"), panel("returns")))
        val anchor = SlotAnchor("invoicing.document_detail.tabs", "parity-fixture", "shipment", "doc-1")
        val card = dir.slotAnchorCard(anchor, cards)
        assertEquals("shipment", card?.id)
        assertEquals("FixtureShipmentTab", card?.component)
        assertEquals(JsonPrimitive("doc-1"), dir.slotView(card!!, anchor.entityId).props["entityId"])
        // Not among the person's panels (no scope, another app): nothing opens.
        assertEquals(null, dir.slotAnchorCard(anchor.copy(contribution = "labels"), cards))
        assertEquals(null, dir.slotAnchorCard(anchor.copy(app = "shipping"), cards))
    }

    @Test
    fun slotCardLabelsAreTheCatalogsInTheReadersLanguageNeverABareKey() {
        val catalogs = mapOf(
            "en" to mapOf("kernel.nav.tickets" to "Tickets"),
            "fr" to mapOf("kernel.nav.tickets" to "Tickets FR", "blank.key" to " "),
        )
        fun panel(id: String, labelKey: String?) = ListSlotPanelsDataPanelsItem(
            app = "parity-fixture", component = "FixtureTicketPanel", id = id, label = "Fixture $id", labelKey = labelKey,
        )
        val panels = listOf(panel("a", "kernel.nav.tickets"), panel("b", "fixture.unknown"), panel("c", null), panel("d", "blank.key"))
        fun labels(lang: String) = dir.slotCards(panels) { key -> catalogs.getValue(lang)[key] }.map { it.label }
        assertEquals(listOf("Tickets", "Fixture b", "Fixture c", "Fixture d"), labels("en"))
        assertEquals(listOf("Tickets FR", "Fixture b", "Fixture c", "Fixture d"), labels("fr"))
        // A catalog that answers the key itself (a missing string) keeps the manifest's label.
        assertEquals(listOf("Fixture a", "Fixture b", "Fixture c", "Fixture d"), dir.slotCards(panels) { it }.map { it.label })
        // No catalog at all: the manifest's labels, still never a key.
        assertEquals(listOf("Fixture a", "Fixture b", "Fixture c", "Fixture d"), dir.slotCards(panels).map { it.label })
        assertEquals("kernel.nav.tickets", dir.slotCards(panels).first().labelKey)
    }

    @Test
    fun theAppsIndexListsTheHomeViewThenEveryStaticOne() {
        val index = directory(entry(fixture, firstParty = true)).index().single()
        assertTrue(index.app.byLiaison)
        assertEquals(listOf("/parity-fixture", "/parity-fixture/calls", "/parity-fixture/hostile"), index.views.map { it.path })
        assertEquals("Parity fixture", index.views.first().title, "the rail entry's label")
    }

    @Test
    fun hostRangesCompareLikeSemver() {
        assertTrue(HostCompat.satisfies("^1"))
        assertTrue(HostCompat.satisfies("^1.6.0"))
        assertFalse(HostCompat.satisfies("^1.7.0"))
        assertFalse(HostCompat.satisfies("^2"))
        assertTrue(HostCompat.satisfies(">=1.2.0 <2"))
        assertTrue(HostCompat.satisfies("~1.6"))
        assertFalse(HostCompat.satisfies("~1.5"))
        assertTrue(HostCompat.satisfies("1.x"))
        assertTrue(HostCompat.satisfies("^2 || ^1.4"))
        assertFalse(HostCompat.satisfies("nonsense"), "unreadable: not satisfied (the update row, never a guess)")
        assertFalse(dir.addOn("parity-fixture")!!.needsNewerHost)
        assertTrue(directory(entry(variant("host-range-next"))).addOn("parity-fixture")!!.needsNewerHost)
    }

    private fun settingsPage(manifest: JsonObject, frames: Boolean = true): SettingsPage =
        SettingsPage.parse("parity-fixture", manifest["settings"]!!, frames = frames)

    @Test
    fun aNewerSettingsFormatOrAnUnknownBlockShowsTheUpdateRow() {
        val page = settingsPage(fixture)
        val app = dir.addOn("parity-fixture")!!
        assertFalse(SettingsCompat.needsUpdate(page, app.settingsSchema), "the fixture's own format")
        val next = directory(entry(variant("requires-settings-schema-next"))).addOn("parity-fixture")!!
        assertEquals(2, next.settingsSchema)
        assertTrue(SettingsCompat.needsUpdate(page, next.settingsSchema))
        // An unknown block or field kind: without a fallback the row, with one its line only.
        fun withBlock(block: String) = SettingsPage.parse(
            "parity-fixture",
            ContractJson.parseToJsonElement("""{"sections":[{"id":"s","title":"S","scope":"user","blocks":[$block]}]}"""),
            frames = true,
        )
        assertTrue(SettingsCompat.needsUpdate(withBlock("""{"block":"wizard"}"""), 1))
        assertTrue(SettingsCompat.needsUpdate(withBlock("""{"block":"field","key":"c","type":"color","label":"C"}"""), 1))
        assertFalse(SettingsCompat.needsUpdate(withBlock("""{"block":"wizard","fallback":{"text":"Open on the web."}}"""), 1))
    }

    @Test
    fun anAddOnsCustomBlockDrawsInItsFrameAndItsToolsAreNamed() {
        val custom = settingsPage(fixture).sections.flatMap { it.blocks }.filterIsInstance<SettingsBlock.Frame>().single()
        assertEquals("FixtureCustomSettings", custom.component)
        assertTrue(settingsPage(fixture, frames = false).sections.flatMap { it.blocks }.none { it is SettingsBlock.Frame }, "in-tree: never a frame")
        val tools = SettingsCompat.namedTools(settingsPage(fixture))
        for (t in listOf("kind_options", "profile_get", "profile_set", "items_list", "item_create", "item_archive", "items_get", "folders_tree", "service_status")) {
            assertTrue(t in tools, t)
        }
    }

    @Test
    fun anAddOnsSettingsToolsRunThroughTheOpsRouteOnly() = runTest {
        val sections = ContractJson.encodeToString(JsonObject.serializer(), fixture["settings"]!!.jsonObject)
        val server = FakeServer { seen ->
            when {
                seen.path == "/api/app-settings/parity-fixture/sections" -> json("""{"data":$sections}""")
                seen.path.startsWith("/api/app-settings/parity-fixture/ops/") -> json("""{"data":{"rows":[]}}""")
                else -> json("""{"data":{"values":{}}}""")
            }
        }
        val api = server.api(this)
        api.auth.saveSession("A0", "R0")
        val client = AppSettingsClient(api)
        val session = AppSettingsSession(client, "parity-fixture", addOn = true)
        session.load()
        assertTrue(session.state.value.page!!.sections.flatMap { it.blocks }.any { it is SettingsBlock.Frame })
        assertTrue(client.hasTool("parity-fixture", "items_list"))
        assertFalse(client.hasTool("parity-fixture", "not_named"), "only what the page names")
        assertIs<ToolOutcome.Ok>(client.run("parity-fixture", "items_list"))
        assertEquals("/api/app-settings/parity-fixture/ops/items_list", server.seen.last().path)
        assertIs<ToolOutcome.Failed>(client.run("parity-fixture", "not_named"))
        assertEquals("/api/app-settings/parity-fixture/ops/items_list", server.seen.last().path, "nothing sent for an unnamed tool")
    }

    private companion object {
        val MANIFEST_KEYS = setOf(
            "name", "views", "slots", "contributions", "entities", "settings", "description", "displayName",
            "version", "author", "iconName", "iconSvg", "host", "requires",
        )
    }
}
