// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.appsettings

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.appsettings.AppSettingsState
import sh.liaison.core.appsettings.SettingsField
import sh.liaison.core.appsettings.SettingsSection
import sh.liaison.mobile.designsystem.LiaisonTheme

/** The renderer's behaviour: what each control sends, the S30 fallback, offline, the bespoke tickets blocks. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h2400dp-xhdpi")
class AppSettingsUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val commits = mutableListOf<Triple<String, String, JsonElement>>()
    private val opened = mutableListOf<String>()

    private fun actions() = AppSettingsActions(
        onBack = {},
        onRetry = {},
        onCommit = { s: SettingsSection, f: SettingsField, v: JsonElement -> commits += Triple(s.id, f.key, v) },
        onRetryField = { _, _ -> },
        onSaveUnit = {},
        onDiscardUnit = {},
        onOpenWeb = { opened += it },
    )

    private fun show(app: String, state: AppSettingsState, backend: FakeBackend, offline: Boolean = false, section: String? = null) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background) { AppSettingsScreen(app, state, offline, backend, section, actions()) }
            }
        }
        compose.waitForIdle()
    }

    private fun scrollTo(tag: String) {
        compose.onNodeWithTag(tag).performScrollTo()
    }

    @Test
    fun aToggleSavesOnChangeAndAFieldShowsItsStates() {
        show("calendar", SettingsStates.calendarUser, FakeBackend("calendar"))
        compose.onNodeWithTag(SettingsTags.input("awayFromCalendar")).performClick()
        assertEquals(Triple("away", "awayFromCalendar", JsonPrimitive(true) as JsonElement), commits.single())
        // The calendar's own account chooser is a web block: never a guessed control.
        compose.onNodeWithTag(SettingsTags.openWeb("accounts", 1)).performClick()
        assertEquals(listOf("/settings/apps/calendar?section=accounts"), opened)
    }

    @Test
    fun savedWaitingAndNotSavedWithRetry() {
        show("tickets", SettingsStates.ticketsAdmin, FakeBackend("tickets", ToolAnswers.tickets))
        compose.onNodeWithTag(SettingsTags.status("signature.text")).assertTextContains("Saved")
        scrollTo(SettingsTags.status("sla.targets.high"))
        compose.onNodeWithTag(SettingsTags.status("sla.targets.high")).assertTextContains("The target must be at most a week.", substring = true)
        compose.onNodeWithTag(SettingsTags.retry("sla.targets.high")).assertIsDisplayed()
        scrollTo(SettingsTags.status("emailTemplate.accentColor"))
        compose.onNodeWithTag(SettingsTags.status("emailTemplate.accentColor")).assertTextContains("Waiting for approval")
        // A tool-backed value still waiting for approval: its switch is off limits.
        scrollTo(SettingsTags.input("enabled"))
        compose.onNodeWithTag(SettingsTags.input("enabled")).assertIsNotEnabled()
    }

    @Test
    fun aDurationIsTypedInItsUnitAndSavedInSeconds() {
        show("tickets", SettingsStates.ticketsAdmin, FakeBackend("tickets", ToolAnswers.tickets), section = "response-times")
        val tag = SettingsTags.input("sla.targets.urgent")
        compose.onNodeWithTag(tag).assertTextContains("30")
        compose.onNodeWithTag(tag).performClick()
        compose.onNodeWithTag(tag).performTextReplacement("45")
        compose.onNodeWithTag(tag).performImeAction() // Done saves it
        assertEquals(JsonPrimitive(2700L), commits.last { it.second == "sla.targets.urgent" }.third)
    }

    @Test
    fun offlineEveryControlIsOff() {
        show("calendar", SettingsStates.calendarUser, FakeBackend("calendar"), offline = true)
        compose.onNodeWithText("You're offline. Changes can't be saved until you're back online.").assertIsDisplayed()
        compose.onNodeWithTag(SettingsTags.input("awayFromCalendar")).assertIsNotEnabled()
        assertTrue(commits.isEmpty())
    }

    @Test
    fun anUnknownBlockShowsItsFallbackNeverAControl() {
        val state = SettingsStates.loaded(
            "tickets",
            """{"sections":[{"id":"a","title":"A","scope":"user","blocks":[
              {"block":"wizard","fallback":{"text":"Finish this on the web.","href":"/settings/apps/tickets#a"}},
              {"block":"field","key":"c","type":"color","label":"Colour"}]}]}""",
        )
        show("tickets", state, FakeBackend("tickets"))
        compose.onNodeWithText("Finish this on the web.").assertIsDisplayed()
        compose.onNodeWithTag(SettingsTags.openWeb("a", 0)).performClick()
        assertEquals("/settings/apps/tickets#a", opened.single())
        compose.onNodeWithText("This setting needs a newer version of Liaison. Update Liaison to change it.").assertIsDisplayed()
        assertEquals(0, compose.onAllNodesWithTag(SettingsTags.input("c")).fetchSemanticsNodes().size)
    }

    @Test
    fun aLinkedSectionStaysAtTheTopWhileTheSectionsAboveItGrow() {
        val base = SettingsStates.ticketsAdmin
        val page = requireNotNull(base.page)
        var state by mutableStateOf(base)
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background) {
                    AppSettingsScreen("tickets", state, false, FakeBackend("tickets", ToolAnswers.tickets), "api-keys", actions())
                }
            }
        }
        compose.waitForIdle()
        val before = compose.onNodeWithTag(SettingsTags.section("api-keys")).fetchSemanticsNode().boundsInRoot.top
        // The first section grows after the scroll, as an add-on frame does once it draws.
        val first = page.sections.first()
        state = base.copy(page = page.copy(sections = listOf(first.copy(blocks = first.blocks + first.blocks + first.blocks)) + page.sections.drop(1)))
        compose.waitForIdle()
        val after = compose.onNodeWithTag(SettingsTags.section("api-keys")).fetchSemanticsNode().boundsInRoot.top
        assertEquals("the linked section did not move", before, after, 1f)
    }

    @Test
    fun aNewApiKeyIsShownOnceAndCreatedWithOneKeyPerPress() {
        val backend = FakeBackend("tickets", ToolAnswers.tickets)
        show("tickets", SettingsStates.ticketsAdmin, backend, section = "api-keys")
        scrollTo(SettingsTags.listAdd("api-keys"))
        compose.onNodeWithTag(SettingsTags.listAdd("api-keys")).performClick()
        compose.onNodeWithTag("settings-list-field-label").performTextReplacement("Kiosk")
        compose.onNodeWithTag("settings-list-submit").performClick()
        compose.waitForIdle()
        assertTrue("staged until Save", backend.calls.none { it.first == "apiKeys.create" })
        compose.onNodeWithTag("settings-list-save-api-keys").performScrollTo().performClick()
        compose.waitForIdle()
        val create = backend.calls.single { it.first == "apiKeys.create" }
        assertEquals("Kiosk", create.second["label"]!!.jsonPrimitive.content)
        assertTrue("a create is a write: it carries a request key", create.third)
        compose.onNodeWithTag(SettingsTags.REVEAL_SECRET).assertTextContains("sample-key-shown-once")
        compose.onNodeWithTag(SettingsTags.REVEAL_DONE).performClick()
        assertEquals(0, compose.onAllNodesWithTag(SettingsTags.REVEAL).fetchSemanticsNodes().size)
    }

    @Test
    fun treeEditsAreStagedThenSavedAsOneReorder() {
        val backend = FakeBackend("tickets", ToolAnswers.tickets)
        show("tickets", SettingsStates.ticketsAdmin, backend, section = "categories")
        compose.onNodeWithTag(SettingsTags.treeMenu("c3")).performClick()
        compose.onNodeWithTag("settings-tree-up-c3").performClick()
        assertTrue(backend.calls.none { it.first == "categories.reorder" })
        compose.onNodeWithTag(SettingsTags.TREE_SAVE).performClick()
        compose.waitForIdle()
        val reorder = backend.calls.single { it.first == "categories.reorder" }
        assertEquals("v3", reorder.second["baseVersion"]!!.jsonPrimitive.content)
        val first = reorder.second["nodes"]!!.jsonArray.first().jsonObject
        assertEquals("c3", first["id"]!!.jsonPrimitive.content)
    }

    @Test
    fun idSegmentCodesPreviewAndSave() {
        val backend = FakeBackend("tickets", ToolAnswers.tickets)
        val only = SettingsStates.ticketsAdmin.let { st -> st.copy(page = st.page!!.copy(sections = st.page!!.sections.filter { it.id == "id-segments" })) }
        show("tickets", only, backend)
        compose.onNodeWithTag(SettingsTags.ID_SEGMENTS_PREVIEW).assertTextContains("ticket-B2B-123")
        compose.onNodeWithTag(SettingsTags.idSegmentCode("b2c")).performTextReplacement("b2b")
        compose.onNodeWithText("Each code can be used for one value only.").assertIsDisplayed()
        compose.onNodeWithTag(SettingsTags.ID_SEGMENTS_SAVE).assertIsNotEnabled()
        compose.onNodeWithTag(SettingsTags.idSegmentCode("b2c")).performTextReplacement("cx")
        compose.onNodeWithTag(SettingsTags.ID_SEGMENTS_SAVE).performClick()
        compose.waitForIdle()
        val set = backend.calls.single { it.first == "idSegment.set" }
        assertEquals("CX", set.second["codes"]!!.jsonObject["b2c"]!!.jsonPrimitive.content)
    }

    @Test
    /** A field below a section taller than the screen scrolls into view and the page settles (one lazy item per block). */
    fun typingACodeOnTheWholePageSettles() {
        show("tickets", SettingsStates.ticketsAdmin, FakeBackend("tickets", ToolAnswers.tickets), section = "id-segments")
        compose.onNodeWithTag(SettingsTags.ID_SEGMENTS_PREVIEW).assertTextContains("ticket-B2B-123")
        compose.onNodeWithTag(SettingsTags.idSegmentCode("b2c")).performTextReplacement("cx")
        compose.onNodeWithTag(SettingsTags.ID_SEGMENTS_PREVIEW).assertTextContains("ticket-B2B-123")
    }

    @Test
    fun inboxRoutingReconnectsInTheBrowserAndSavesTheForm() {
        val backend = FakeBackend("tickets", ToolAnswers.tickets)
        show("tickets", SettingsStates.ticketsAdmin, backend, section = "inboxes")
        compose.onNodeWithTag(SettingsTags.inboxReconnect("i1")).performClick()
        assertEquals("/settings/apps/tickets?section=inboxes", opened.single())
        compose.onNodeWithTag(SettingsTags.inboxConfigure("i2")).performClick()
        compose.onNodeWithTag("tickets-inboxes-team-i2").performTextReplacement("QA")
        compose.onNodeWithTag(SettingsTags.INBOX_SAVE).performClick()
        compose.waitForIdle()
        val update = backend.calls.single { it.first == "inboxes.update" }
        assertEquals("QA", update.second["defaultTeam"]!!.jsonPrimitive.content)
        assertEquals("an API inbox keeps its reply route", "i1", update.second["replyViaInboxId"]!!.jsonPrimitive.content)
        assertNotNull(update.second["closeSilentEnabled"])
    }

    @Test
    fun theIndexListsTheFourApps() {
        var picked by mutableStateOf<String?>(null)
        compose.setContent { LiaisonTheme(dynamicColor = false) { AppSettingsIndexScreen(false, onOpen = { picked = it }, onBack = {}) } }
        for (app in SETTINGS_APPS) compose.onNodeWithTag(SettingsTags.indexRow(app)).assertIsDisplayed()
        compose.onNodeWithTag(SettingsTags.indexRow("projects")).performClick()
        assertEquals("projects", picked)
    }

    @Test
    fun theIndexScrollsToTheLastAddOn() {
        // P8 walk: with a dozen add-ons the index stopped at the screen edge and the last rows could not be reached.
        var picked by mutableStateOf<String?>(null)
        val addOns = (1..14).map { "addon-$it" to "Add-on $it" }
        compose.setContent { LiaisonTheme(dynamicColor = false) { AppSettingsIndexScreen(false, onOpen = { picked = it }, onBack = {}, addOns = addOns) } }
        compose.onNodeWithTag(SettingsTags.indexRow("addon-14")).performScrollTo().assertIsDisplayed().performClick()
        assertEquals("addon-14", picked)
    }

    @Test
    fun aYearlyDayOffIsAddedWithATypedSwitchAndPickedDates() {
        val backend = FakeBackend("projects", ToolAnswers.projects)
        show("projects", SettingsStates.projectsAdmin, backend, section = "time")
        scrollTo(SettingsTags.listAdd("time"))
        compose.onNodeWithTag(SettingsTags.listAdd("time")).performClick()
        // "Every year" is a switch and From / To open the calendar: never a text box.
        compose.onNodeWithTag("settings-list-field-yearly").performClick()
        for (key in listOf("from", "to")) {
            compose.onNodeWithTag("settings-list-field-$key").performScrollTo().performClick()
            compose.onNodeWithTag("settings-list-field-$key-picker.confirm").performClick()
        }
        compose.onNodeWithTag("settings-list-submit").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("settings-list-save-time").performScrollTo().performClick()
        compose.waitForIdle()
        val params = backend.calls.single { it.first == "days_off_set" }.second
        assertEquals(JsonPrimitive(true), params["yearly"])
        assertTrue(params["from"]!!.jsonPrimitive.content.matches(Regex("""\d{4}-\d{2}-\d{2}""")))
        assertTrue("an empty label is left out", "label" !in params)
    }

    @Test
    fun aRequiredDateLeftEmptyIsSaidNotSent() {
        val backend = FakeBackend("projects", ToolAnswers.projects)
        show("projects", SettingsStates.projectsAdmin, backend, section = "time")
        scrollTo(SettingsTags.listAdd("time"))
        compose.onNodeWithTag(SettingsTags.listAdd("time")).performClick()
        compose.onNodeWithTag("settings-list-submit").performScrollTo().performClick()
        compose.onNodeWithTag("settings-list-problem-from").assertTextContains("This is required.")
        assertTrue(backend.calls.none { it.first == "days_off_set" })
    }

    @Test
    fun aRefusedCreateStaysStagedWithTheServersWords() {
        val backend = FakeBackend("tickets", ToolAnswers.tickets)
        show("tickets", SettingsStates.ticketsAdmin, backend, section = "api-keys")
        scrollTo(SettingsTags.listAdd("api-keys"))
        compose.onNodeWithTag(SettingsTags.listAdd("api-keys")).performClick()
        compose.onNodeWithTag("settings-list-field-label").performTextReplacement("Kiosk")
        compose.onNodeWithTag("settings-list-submit").performClick()
        backend.failWith = sh.liaison.core.appsettings.ToolOutcome.Failed(422, "invalid", "That label is taken.")
        compose.onNodeWithTag("settings-list-save-api-keys").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("settings-list-staged-n0").assertIsDisplayed()
        // On the staged row, and in the block's notice line.
        assertEquals(2, compose.onAllNodesWithText("That label is taken.", substring = true).fetchSemanticsNodes().size)
        compose.onNodeWithTag("settings-list-save-api-keys").assertIsDisplayed()
    }

    @Test
    fun aCreateAnsweredWithoutItsKeySaysItCanNotBeShown() {
        val backend = FakeBackend("tickets", ToolAnswers.tickets + ("apiKeys.create" to """{"id":"k2"}"""))
        show("tickets", SettingsStates.ticketsAdmin, backend, section = "api-keys")
        scrollTo(SettingsTags.listAdd("api-keys"))
        compose.onNodeWithTag(SettingsTags.listAdd("api-keys")).performClick()
        compose.onNodeWithTag("settings-list-field-label").performTextReplacement("Zapier")
        compose.onNodeWithTag("settings-list-submit").performClick()
        compose.onNodeWithTag("settings-list-save-api-keys").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(0, compose.onAllNodesWithTag(SettingsTags.REVEAL).fetchSemanticsNodes().size)
        compose.onNodeWithText("This key was created, but it can't be shown again. Revoke it and create a new one.").assertIsDisplayed()
    }

    @Test
    fun anArchiveIsStagedAndLeavingAsksFirst() {
        val backend = FakeBackend("tickets", ToolAnswers.tickets)
        var left = 0
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background) {
                    AppSettingsScreen(
                        "tickets", SettingsStates.ticketsAdmin, false, backend, "api-keys",
                        AppSettingsActions({ left++ }, {}, { _, _, _ -> }, { _, _ -> }, {}, {}, {}),
                    )
                }
            }
        }
        compose.waitForIdle()
        scrollTo(SettingsTags.listArchive("k1"))
        compose.onNodeWithTag(SettingsTags.listArchive("k1")).performClick()
        assertTrue("staged until Save", backend.calls.none { it.first == "apiKeys.revoke" })
        compose.onNodeWithTag("settings-list-staged-removal-k1").assertIsDisplayed()
        compose.onNodeWithTag(sh.liaison.mobile.ui.AppTags.BACK).performClick()
        compose.onNodeWithTag("settings-leave-confirm").assertIsDisplayed()
        assertEquals(0, left)
        compose.onNodeWithTag("settings-leave-confirm.confirm").performClick()
        assertEquals(1, left)
    }
}
