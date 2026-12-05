// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.projects.AutomationStatus
import sh.liaison.core.projects.Project
import sh.liaison.core.projects.ProjectAutomations
import sh.liaison.mobile.designsystem.LiaisonTheme

/** app-tab:projects:automations on Android: the list, its switches, and New automation. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class AutomationsUiTest {
    @get:Rule
    val compose = createComposeRule()

    private fun content(block: @Composable () -> Unit) = compose.setContent {
        LiaisonTheme(dynamicColor = false) { Surface(color = MaterialTheme.colorScheme.background) { block() } }
    }

    private val project: Project = Json { ignoreUnknownKeys = true }.decodeFromString(Project.serializer(), Px.project())

    private fun row(id: String, enabled: Boolean, lastRun: Boolean) = ProjectAutomations.rowOfJson(
        """{"id":"$id","name":"assign-$id","title":"Assign the reviewer $id","approver":"owner","canWrite":true,"createdAt":"2026-12-01T09:00:00Z",
            "createdByActorType":"user","description":"d","enabled":$enabled,"followUp":false,"kind":"event","orgId":"o1","ownerUserId":"u1","prompt":"p",
            "runsOn":"server","scopes":[],"sourceKind":"user","status":"active","updatedAt":"2026-12-01T09:00:00Z","visibility":"shared",
            "eventFilter":{"projectId":"p1"}${if (lastRun) ""","lastRun":{"id":"run1","ranAt":"2026-12-04T10:00:00Z","status":"succeeded"}""" else ""}}""",
    )

    private val template = ProjectAutomations.templateOfJson(
        """{"appName":"projects","description":"Assign someone when a task reaches a status.","enabled":false,"event":"projects:task:status_changed",
            "kind":"event","templateKey":"assign-on-status","flow":{"steps":[]},"eventFilter":{"projectId":"{{projectId}}","toStatusId":"{{status:Ready for QA}}"}}""",
    )

    @Test
    fun eachAutomationHasItsSwitchAndLastRun() {
        val toggled = mutableListOf<Pair<String, Boolean>>()
        val rows = listOf(row("a", true, lastRun = true), row("b", false, lastRun = false))
        content { AutomationsScreen(AutomationsState(project = project, rows = rows), false, { r, on -> toggled += r.id to on }, {}, {}, {}, {}) }
        compose.onNodeWithText("Atlas redesign").assertExists()
        compose.onNodeWithTag(AutomationTags.switch("a")).assertIsOn()
        compose.onNodeWithTag(AutomationTags.switch("b")).assertIsOff().performClick()
        assertEquals(listOf("b" to true), toggled)
        compose.onNodeWithText("Has not run yet").assertExists()
    }

    @Test
    fun noneIsSaidAndAFailedLoadIsNotTheEmptyState() {
        content { AutomationsScreen(AutomationsState(project = project, rows = emptyList()), false, { _, _ -> }, {}, {}, {}, {}) }
        compose.onNodeWithTag(AutomationTags.EMPTY).assertExists()
    }

    @Test
    fun aFailedLoadOffersRetry() {
        content { AutomationsScreen(AutomationsState(project = project, failed = true), false, { _, _ -> }, {}, {}, {}, {}) }
        compose.onNodeWithTag(AutomationTags.FAILED).assertExists()
        compose.onNodeWithTag(AutomationTags.EMPTY).assertDoesNotExist()
    }

    @Test
    fun aStatusTheProjectLacksIsChosenBeforeCreate() {
        val draft = ProjectAutomations.draft(template, "p1", project.name, project.statuses.map { AutomationStatus(it.id, it.label) }, "When a status is reached, assign", 0)
        var state = AutomationsState(project = project, rows = emptyList(), draft = draft)
        content { NewAutomationScreen(state, false, { _, _ -> }, { state = state.copy(draft = state.draft?.let(it)) }, {}, {}) }
        compose.onNodeWithTag(AutomationTags.MISSING).assertExists()
        compose.onNodeWithTag(AutomationTags.SAVE).assertIsNotEnabled()
        val chosen = ProjectAutomations.choose(draft, "Ready for QA", "doing")
        assertEquals(emptyList<String>(), ProjectAutomations.missingStatuses(chosen))
    }

    @Test
    fun aCompleteDraftCanBeCreated() {
        val draft = ProjectAutomations.draft(template, "p1", project.name, project.statuses.map { AutomationStatus(it.id, it.label) }, "T", 0)
        val ready = ProjectAutomations.choose(draft, "Ready for QA", "doing")
        var saved = 0
        content { NewAutomationScreen(AutomationsState(project = project, draft = ready), false, { _, _ -> }, {}, { saved++ }, {}) }
        compose.onNodeWithTag(AutomationTags.SAVE).assertIsEnabled().performClick()
        assertEquals(1, saved)
    }
}
