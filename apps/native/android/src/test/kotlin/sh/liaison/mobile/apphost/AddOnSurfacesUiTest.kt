// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.apphost.AddOnView
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.appsettings.AppSettingsActions
import sh.liaison.mobile.appsettings.AppSettingsScreen
import sh.liaison.mobile.appsettings.SettingsTags
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.signInWithPassword

/** The Apps index, the App store and the N+1 rows: what each control does (T6.3). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h2400dp-xhdpi")
class AddOnSurfacesUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val dir = AddOnFixtures.directory()

    @Test
    fun theIndexOpensAndSharesEachViewAndOffersTheStoreToAdmins() {
        val opened = mutableListOf<AddOnView>()
        val shared = mutableListOf<AddOnView>()
        var store = 0
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                AppsIndexScreen(ListState(listOf(dir), loading = false), false, true, { opened += it }, { shared += it }, { store++ }, {}, {})
            }
        }
        compose.onNodeWithTag(AddOnTags.app("parity-fixture")).assertExists()
        compose.onNodeWithTag(AddOnTags.app("no-ui")).assertDoesNotExist()
        compose.onNodeWithTag(AddOnTags.view("/parity-fixture/calls")).performClick()
        assertEquals("FixtureCalls", opened.single().exportName)
        compose.onNodeWithTag(AddOnTags.share("/parity-fixture/hostile")).performClick()
        assertEquals("/parity-fixture/hostile", shared.single().path)
        compose.onNodeWithTag(AddOnTags.STORE_ROW).performClick()
        assertEquals(1, store)
    }

    /** A pushed page's list scrolls under its back bar: the rows below the first screen are reachable (walk finding P8-F8). */
    @Test
    @Config(qualifiers = "w400dp-h320dp-xhdpi")
    fun theIndexScrollsToItsLastRow() {
        compose.setContent { LiaisonTheme(dynamicColor = false) { AppsIndexScreen(ListState(listOf(dir), loading = false), false, true, {}, {}, {}, {}, {}) } }
        val storeShown = { runCatching { compose.onNodeWithTag(AddOnTags.STORE_ROW).assertIsDisplayed() }.isSuccess }
        assertFalse("the store row starts below the screen", storeShown())
        repeat(6) { compose.onNodeWithTag(AddOnTags.INDEX).performTouchInput { swipeUp() } }
        assertTrue("a swipe scrolls the list", storeShown())
    }

    /** The frame's web view gets the page's whole height, never its content's (a 100%-tall page is 0 tall then: P8-F8). */
    @Test
    fun theFrameWebViewFillsThePage() {
        val context = androidx.test.core.app.ApplicationProvider.getApplicationContext<android.content.Context>()
        val heightModes = mutableListOf<Int>()
        val made = mutableListOf<android.webkit.WebView>()
        val pool = WebViewPool({
            object : android.webkit.WebView(context) {
                override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                    heightModes += android.view.View.MeasureSpec.getMode(heightMeasureSpec)
                    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
                }
            }.also { made += it }
        }, { it.run() })
        compose.setContent {
            androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.size(300.dp, 500.dp)) { FrameWebView(pool) {} }
        }
        compose.waitForIdle()
        assertTrue(heightModes.isNotEmpty())
        assertTrue("measured exactly, not at its content height", heightModes.all { it == android.view.View.MeasureSpec.EXACTLY })
        assertEquals(made.single().width * 5 / 3, made.single().height)
        assertEquals(android.view.ViewGroup.LayoutParams.MATCH_PARENT, made.single().layoutParams.height)
    }

    /**
     * An inline frame (a settings block drawn by an add-on) is as tall as the frame reports and its
     * web view fills that box exactly; at its content height the page was 0 tall and the block
     * stayed blank (walk finding P8-F50).
     */
    @Test
    fun theInlineFrameWebViewFillsItsReportedHeight() {
        val context = androidx.test.core.app.ApplicationProvider.getApplicationContext<android.content.Context>()
        val heightModes = mutableListOf<Int>()
        val heights = mutableListOf<Int>()
        val widths = mutableListOf<Int>()
        val made = mutableListOf<android.webkit.WebView>()
        val started = mutableListOf<android.webkit.WebView>()
        val pool = WebViewPool({
            object : android.webkit.WebView(context) {
                override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                    heightModes += android.view.View.MeasureSpec.getMode(heightMeasureSpec)
                    heights += android.view.View.MeasureSpec.getSize(heightMeasureSpec)
                    widths += android.view.View.MeasureSpec.getSize(widthMeasureSpec)
                    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
                }
            }.also { made += it }
        }, { it.run() })
        var reported by mutableStateOf(0.0)
        compose.setContent {
            androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.size(300.dp, 900.dp)) {
                InlineFrameBox(pool, reported, loading = false, tag = "inline") { started += it }
            }
        }
        compose.waitForIdle()
        val density = context.resources.displayMetrics.density
        assertEquals("48 dp until the frame reports", (48 * density).toInt(), heights.last())
        reported = 240.0
        compose.waitForIdle()
        assertEquals("then the reported height", (240 * density).toInt(), heights.last())
        assertEquals("inset 16 dp on each side, like the section text", ((300 - 32) * density).toInt(), widths.last())
        assertTrue(heightModes.isNotEmpty())
        assertTrue("measured exactly, not at its content height", heightModes.all { it == android.view.View.MeasureSpec.EXACTLY })
        assertEquals(android.view.ViewGroup.LayoutParams.MATCH_PARENT, made.single().layoutParams.height)
        assertEquals("started once, on the view it shows", made, started)
    }

    @Test
    fun noStoreRowForSomeoneWhoIsNotAnAdmin() {
        compose.setContent { LiaisonTheme(dynamicColor = false) { AppsIndexScreen(ListState(listOf(dir), loading = false), false, false, {}, {}, {}, {}, {}) } }
        compose.onNodeWithTag(AddOnTags.STORE_ROW).assertDoesNotExist()
    }

    @Test
    fun theStoreAsksBeforeInstallingUpdatingOrGoingBack() {
        val asked = mutableListOf<StoreAsk>()
        val confirmed = mutableListOf<StoreAsk>()
        var ask: StoreAsk? by mutableStateOf(null)
        var checked = 0
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                AppStoreScreen(
                    StoreFixtures.state, false, ask,
                    onInstall = { ask = StoreAsk.Install(it).also(asked::add) },
                    onCheckUpdate = { checked++ },
                    onRollback = { ask = StoreAsk.Rollback(it).also(asked::add) },
                    onConfirm = { confirmed += it; ask = null },
                    onDismiss = { ask = null },
                    onRetry = {},
                    onBack = {},
                )
            }
        }
        compose.onNodeWithTag(StoreTags.install("invoicing")).performClick()
        compose.onNodeWithTag(StoreTags.GRANT).assertExists()
        compose.onNodeWithTag(StoreTags.GRANT_CONFIRM).performClick()
        assertEquals("invoicing", (confirmed.single() as StoreAsk.Install).entry.name)
        compose.onNodeWithTag(StoreTags.update("parity-fixture")).performClick()
        assertEquals(1, checked)
        compose.onNodeWithTag(StoreTags.rollback("parity-fixture")).performClick()
        compose.onNodeWithTag(StoreTags.GRANT_CANCEL).performClick()
        assertEquals(1, confirmed.size)
        compose.onNodeWithTag(StoreTags.rollback("monitoring")).assertDoesNotExist()
    }

    @Test
    fun withoutTheInstallRightEveryStoreButtonIsOff() {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) { AppStoreScreen(StoreFixtures.state.copy(canManage = false), false, null, {}, {}, {}, {}, {}, {}, {}) }
        }
        compose.onNodeWithTag(StoreTags.NO_PERMISSION).assertExists()
        compose.onNodeWithTag(StoreTags.install("invoicing")).assertIsNotEnabled()
        compose.onNodeWithTag(StoreTags.update("parity-fixture")).assertIsNotEnabled()
    }

    @Test
    fun anUpdatePreviewIsReadAndGrantsWhatWasGrantedPlusWhatIsNew() {
        fun list(vararg s: String) = JsonArray(s.map(::JsonPrimitive))
        val answer = mapOf<String, JsonElement>(
            "upToDate" to JsonPrimitive(false),
            "version" to JsonPrimitive("0.2.0"),
            "newScopes" to list("parity-fixture:items:write"),
            "newDomains" to list("fixture.example"),
            "removedScopes" to list(),
            "previouslyGranted" to list("parity-fixture:items:read"),
        )
        val u = StoreUpgrade.of("parity-fixture", answer)!!
        assertFalse(u.asksNothingNew)
        val grants = u.grants()
        assertEquals(listOf("parity-fixture:items:read", "parity-fixture:items:write"), grants.grantedScopes)
        assertEquals(listOf("fixture.example"), grants.grantedDomains)
        assertEquals(false, grants.approveUiFullAccess)
        assertNull(StoreUpgrade.of("x", mapOf("upToDate" to JsonPrimitive(true), "version" to JsonPrimitive("1.0.0"))))
    }

    @Test
    fun aSettingsPageNeedingANewerAppShowsOneUpdateRowAndWhatItKnows() {
        val noop = AppSettingsActions({}, {}, { _, _, _ -> }, { _, _ -> }, {}, {}, {})
        val next = AddOnFixtures.variant("requires-settings-schema-next")
        val state = AddOnFixtures.settingsState(next)
        val needs = sh.liaison.core.appsettings.SettingsCompat.needsUpdate(state.page!!, AddOnFixtures.directory(next).addOn("parity-fixture")!!.settingsSchema)
        assertTrue(needs)
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                MaterialTheme { AppSettingsScreen("parity-fixture", state, false, null, null, noop, title = "Parity fixture", updateRow = needs) }
            }
        }
        compose.onNodeWithTag(AddOnTags.UPDATE_ROW).assertExists()
        compose.onNodeWithTag(SettingsTags.section("preferences")).assertExists()
    }

    @Test
    fun aViewOfAnAppNeedingANewerHostStillOpensWithTheRow() {
        val next = AddOnFixtures.directory(AddOnFixtures.variant("host-range-next"))
        val view = next.resolve("/parity-fixture/calls")!!
        assertTrue(view.app.needsNewerHost)
        assertFalse(dir.resolve("/parity-fixture/calls")!!.app.needsNewerHost)
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                AppHostScreen(view.title, AppHostPhase.SHOWN, null, onBack = {}, onRetry = {}, notice = { AddOnUpdateRow("Update the app to use everything in this view") })
            }
        }
        compose.onNodeWithTag(AddOnTags.UPDATE_ROW).assertExists()
        compose.onNodeWithTag(AppHostTags.SCREEN).assertExists()
    }

    @Test
    fun aViewThatDrewNothingSaysSoInsteadOfABlankScreen() {
        var empty by mutableStateOf(true)
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                AppHostScreen("Agreements", AppHostPhase.SHOWN, null, onBack = {}, onRetry = {}, empty = empty)
            }
        }
        compose.onNodeWithTag(AppHostTags.EMPTY).assertExists()
        empty = false
        compose.waitForIdle()
        compose.onNodeWithTag(AppHostTags.EMPTY).assertDoesNotExist()
    }

    @Test
    fun slotCardsOpenTheContributionAndShowNothingWhenThereIsNone() {
        val panel = sh.liaison.core.contract.ListSlotPanelsDataPanelsItem(app = "parity-fixture", component = "FixtureTicketPanel", id = "FixtureTicketPanel", label = "Fixture")
        val opened = mutableListOf<String>()
        compose.setContent { LiaisonTheme(dynamicColor = false) { SlotCardList(dir.slotCards(listOf(panel))) { opened += it.component } } }
        compose.onNodeWithTag(AddOnTags.slot("parity-fixture", "FixtureTicketPanel")).performClick()
        assertEquals(listOf("FixtureTicketPanel"), opened)
    }

    @Test
    fun collapsedSlotCardsAreOneRowThatUnfolds() {
        val panel = sh.liaison.core.contract.ListSlotPanelsDataPanelsItem(app = "parity-fixture", component = "FixtureTicketPanel", id = "FixtureTicketPanel", label = "Fixture")
        val opened = mutableListOf<String>()
        compose.setContent { LiaisonTheme(dynamicColor = false) { SlotCardList(dir.slotCards(listOf(panel)), collapsed = true) { opened += it.component } } }
        compose.onNodeWithText("1 app").assertExists()
        compose.onNodeWithTag(AddOnTags.slot("parity-fixture", "FixtureTicketPanel")).assertDoesNotExist()
        compose.onNodeWithTag(AddOnTags.SLOTS_DISCLOSURE).performClick()
        compose.onNodeWithTag(AddOnTags.slot("parity-fixture", "FixtureTicketPanel")).performClick()
        assertEquals(listOf("FixtureTicketPanel"), opened)
    }

    @Test
    fun noCardsNoSection() {
        compose.setContent { LiaisonTheme(dynamicColor = false) { SlotCardList(emptyList()) {} } }
        compose.onNodeWithTag(AddOnTags.SLOTS).assertDoesNotExist()
    }

    /**
     * A store action says what happened: Check for an update on an app that is up to date shows
     * "<name> is up to date". The toast was consumed before it was shown, which cancelled it, so no
     * store action ever said anything (P8 walk).
     */
    @Test
    fun checkForAnUpdateSaysTheAppIsUpToDate() {
        val world = TestWorld()
        try {
            world.server.ok("/api/app-catalog/catalog", """{"data":{"apps":[{"name":"acme","displayName":"Acme","version":"1.2.0","installed":true}]}}""")
            world.server.ok("/api/app-catalog/install-permission", """{"data":{"canManageInstalls":true}}""")
            world.server.ok(
                "/api/app-catalog",
                """{"data":[{"name":"acme","version":"1.2.0","source":"installed","status":"active","core":false,"orgStatus":"active","updateUrl":"https://apps.example/acme.liaisonapp"}]}""",
            )
            world.server.ok("/api/app-catalog/acme/upgrade/preview", """{"data":{"upToDate":true,"version":"1.2.0"}}""")
            world.signInWithPassword()
            val api = world.app.workspace.value!!.connection.api
            compose.setContent { LiaisonTheme(dynamicColor = false) { AppStoreHost(api, offline = false, onBack = {}) } }
            compose.waitUntil(10_000) { compose.onAllNodesWithTag(StoreTags.update("acme")).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag(StoreTags.update("acme")).performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Acme is up to date").fetchSemanticsNodes().isNotEmpty() }
        } finally {
            world.close()
        }
    }
}
