// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.apphost

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import java.util.TimeZone
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.mobile.app.ListState
import sh.liaison.mobile.appsettings.AppSettingsActions
import sh.liaison.mobile.appsettings.AppSettingsIndexScreen
import sh.liaison.mobile.appsettings.AppSettingsScreen
import sh.liaison.mobile.appsettings.SettingsTags
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics

/**
 * T6.3's native chrome around add-ons, light/dark at font scale 1.0 and 2.0: the Apps index
 * (S32), the slot cards a kernel screen shows, the App store and its grant screen (Android
 * only, D2), and the calm update rows of an app that needs a newer Liaison (S30). UTC pinned.
 * Goldens: src/test/screenshots/addons_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class AddOnSurfacesScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() {
        variant.apply()
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"))
    }

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) { content() }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/addons_${name}_${variant.id}.png")
    }

    private val dir = AddOnFixtures.directory()

    @Test
    fun appsIndex() = shot("index", AddOnTags.INDEX) {
        AppsIndexScreen(ListState(listOf(dir), loading = false), offline = false, storeRow = true, onOpen = {}, onShare = {}, onStore = {}, onRetry = {}, onBack = {})
    }

    @Test
    fun appsIndexEmpty() = shot("index_empty", AddOnTags.INDEX_EMPTY) {
        AppsIndexScreen(ListState(listOf(sh.liaison.core.apphost.AddOnDirectory(emptyList())), loading = false), false, false, {}, {}, {}, {}, {})
    }

    @Test
    fun appsIndexFailed() = shot("index_failed", AddOnTags.INDEX_FAILED) {
        AppsIndexScreen(ListState(null, loading = false, failed = true), false, false, {}, {}, {}, {}, {})
    }

    @Test
    fun slotCards() = shot("slot_cards", AddOnTags.SLOTS) {
        val panel = sh.liaison.core.contract.ListSlotPanelsDataPanelsItem(app = "parity-fixture", component = "FixtureTicketPanel", id = "FixtureTicketPanel", label = "Fixture")
        // A panel naming a catalog key shows the app's string for it, never the key.
        val keyed = panel.copy(id = "FixtureCalendar", label = "Fixture calendar", labelKey = "kernel.nav.calendar")
        val context = androidx.compose.ui.platform.LocalContext.current
        SlotCardList(dir.slotCards(listOf(panel, keyed)) { sh.liaison.mobile.appsettings.catalogString(context, it) }) {}
    }

    @Test
    fun store() = shot("store", StoreTags.SCREEN) {
        AppStoreScreen(StoreFixtures.state, false, null, {}, {}, {}, {}, {}, {}, {})
    }

    @Test
    fun storeWithoutPermission() = shot("store_no_permission", StoreTags.NO_PERMISSION) {
        AppStoreScreen(StoreFixtures.state.copy(canManage = false, registryDown = true), false, null, {}, {}, {}, {}, {}, {}, {})
    }

    @Test
    fun storeGrantScreen() = shot("store_grant", StoreTags.GRANT) {
        AppStoreScreen(StoreFixtures.state, false, StoreAsk.Upgrade(StoreFixtures.installed, StoreFixtures.upgrade), {}, {}, {}, {}, {}, {}, {})
    }

    @Test
    fun settingsNeedNewerApp() = shot("settings_update_row", AddOnTags.UPDATE_ROW) {
        val noop = AppSettingsActions({}, {}, { _, _, _ -> }, { _, _ -> }, {}, {}, {})
        AppSettingsScreen("parity-fixture", AddOnFixtures.settingsState(), false, null, null, noop, title = "Parity fixture", updateRow = true)
    }

    @Test
    fun settingsIndexListsAddOns() = shot("settings_index", SettingsTags.INDEX) {
        AppSettingsIndexScreen(offline = false, onOpen = {}, onBack = {}, addOns = listOf("parity-fixture" to "Parity fixture"))
    }

    @Test
    fun containerNeedsNewerApp() = shot("container_update_row", AddOnTags.UPDATE_ROW) {
        AppHostScreen("Host calls", AppHostPhase.SHOWN, null, onBack = {}, onRetry = {}, notice = { AddOnUpdateRow("Update the app to use everything in this view") })
    }
}

/** A store of three listings: one to add, one installed with a previous version, one first-party. */
object StoreFixtures {
    val installed = StoreEntry("parity-fixture", "Parity fixture", "Every host call and settings block.", "0.2.0", true, "0.1.0", listOf("parity-fixture:items:read"), "0.0.9", updatable = true)
    val state = StoreState(
        loading = false,
        entries = listOf(
            StoreEntry("invoicing", "Invoicing", "Quotes, invoices and credit notes.", "3.1.0", false, null, listOf("invoicing:documents:read", "invoicing:documents:write"), null),
            installed,
            StoreEntry("monitoring", "Monitoring", null, "1.4.2", true, "1.4.2", emptyList(), null, updatable = true),
        ),
        canManage = true,
    )
    val upgrade = StoreUpgrade(
        name = "parity-fixture",
        version = "0.2.0",
        newScopes = listOf("parity-fixture:items:write"),
        newCapabilities = emptyList(),
        newCrossAppCalls = emptyList(),
        newDomains = listOf("fixture.example"),
        removedScopes = listOf("parity-fixture:legacy:read"),
        previouslyGranted = listOf("parity-fixture:items:read"),
    )
}
