// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.appsettings

import androidx.compose.foundation.layout.Box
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
import sh.liaison.core.appsettings.AppSettingsState
import sh.liaison.core.appsettings.PageFailure
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics

/**
 * The app settings pages (the 14 P4 sections, the S30 fallback rows, load failures) in
 * light/dark at font scale 1.0 and 2.0, with the kit's semantics contract (every control
 * tagged and named, no clipped text). UTC pinned. Goldens: src/test/screenshots/p4settings_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class AppSettingsScreenshotTest(private val variant: KitVariant) {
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

    private val noop = AppSettingsActions({}, {}, { _, _, _ -> }, { _, _ -> }, {}, {}, {})

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) { content() }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p4settings_${name}_${variant.id}.png")
    }

    /** [section] named: that section alone (a phone shows one section per screenful). */
    private fun page(name: String, app: String, state: AppSettingsState, section: String?, mainTag: String, offline: Boolean = false, answers: Map<String, String> = emptyMap()) {
        val shown = if (section == null) state else state.copy(page = state.page?.let { p -> p.copy(sections = p.sections.filter { it.id == section }) })
        shot(name, mainTag) { AppSettingsScreen(app, shown, offline, FakeBackend(app, answers), null, noop) }
    }

    @Test
    fun index() = shot("index", SettingsTags.INDEX) { AppSettingsIndexScreen(offline = false, onOpen = {}, onBack = {}) }

    @Test
    fun ticketsSignatureAndInboxes() =
        page("tickets_top", "tickets", SettingsStates.ticketsAdmin, null, SettingsTags.section("signature"), answers = ToolAnswers.tickets)

    @Test
    fun ticketsInboxRouting() =
        page("tickets_inboxes", "tickets", SettingsStates.ticketsAdmin, "inboxes", SettingsTags.INBOXES, answers = ToolAnswers.tickets)

    @Test
    fun ticketsCategories() =
        page("tickets_categories", "tickets", SettingsStates.ticketsAdmin, "categories", SettingsTags.tree("categories"), answers = ToolAnswers.tickets)

    @Test
    fun ticketsResponseTimes() =
        page("tickets_responseTimes", "tickets", SettingsStates.ticketsAdmin, "response-times", SettingsTags.section("response-times"), answers = ToolAnswers.tickets)

    @Test
    fun ticketsIdSegments() =
        page("tickets_idSegments", "tickets", SettingsStates.ticketsAdmin, "id-segments", SettingsTags.ID_SEGMENTS, answers = ToolAnswers.tickets)

    @Test
    fun ticketsApiKeys() =
        page("tickets_apiKeys", "tickets", SettingsStates.ticketsAdmin, "api-keys", SettingsTags.listRow("k1"), answers = ToolAnswers.tickets)

    @Test
    fun mailSections() = page("mail", "mail", SettingsStates.mailAdmin, null, SettingsTags.unsupported("accounts", 0))

    @Test
    fun calendarSections() = page("calendar", "calendar", SettingsStates.calendarUser, null, SettingsTags.CONNECTIONS)

    @Test
    fun projectsTimeUnit() =
        page("projects_time", "projects", SettingsStates.projectsAdmin, "time", SettingsTags.section("time"), answers = ToolAnswers.projects)

    @Test
    fun offlineFailure() = page(
        "offline",
        "tickets",
        AppSettingsState.INITIAL.copy(loading = false, failure = PageFailure.OFFLINE),
        null,
        SettingsTags.FAILED,
        offline = true,
    )

    @Test
    fun appOff() = page("appOff", "projects", AppSettingsState.INITIAL.copy(loading = false, failure = PageFailure.APP_OFF), null, SettingsTags.FAILED)
}
