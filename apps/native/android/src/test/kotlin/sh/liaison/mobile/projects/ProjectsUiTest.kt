// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import org.junit.Assert.assertEquals
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.contract.MoveTaskRequest
import sh.liaison.core.projects.ChecklistState
import sh.liaison.core.projects.ProjectPermissions
import sh.liaison.mobile.designsystem.LiaisonTheme

/** The projects screens' behaviour: moves by menu, the Fail note, read only without scopes, the partial export ask. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class ProjectsUiTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun aCardMovesThroughItsMenuNeverByDragAlone() {
        val moves = mutableListOf<Pair<String, MoveTaskRequest>>()
        val actions = ProjectActions({}, {}, {}, {}, { id, m -> moves += id to m }, { _, _ -> }, {}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {})
        compose.setContent { LiaisonTheme(dynamicColor = false) { ProjectScreen(ProjectState(board = Loaded(Px.BOARD, loading = false), permissions = Px.ALL), emptyList(), false, actions) } }
        compose.onNodeWithTag(ProjectTags.cardMenu("2")).performClick()
        compose.onNodeWithTag(ProjectTags.moveTo("doing")).performClick()
        assertEquals(listOf("2" to MoveTaskRequest(statusId = "doing")), moves)
        compose.onNodeWithTag(ProjectTags.cardMenu("2")).performClick()
        compose.onNodeWithTag(ProjectTags.moveTo("up")).performClick()
        assertEquals(MoveTaskRequest(statusId = "todo", beforeTaskId = "1"), moves[1].second)
    }

    /** The view picker is a menu in the top bar: List and Board, the current one checked. */
    @Test
    fun theViewMenuPicksTheListOrTheBoard() {
        val picked = mutableListOf<Boolean>()
        val actions = ProjectActions({}, {}, {}, {}, { _, _ -> }, { _, _ -> }, { picked += it }, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {})
        compose.setContent { LiaisonTheme(dynamicColor = false) { ProjectScreen(ProjectState(board = Loaded(Px.BOARD, loading = false), permissions = Px.ALL), emptyList(), false, actions) } }
        compose.onNodeWithTag(ProjectTags.VIEW_TOGGLE).performClick()
        compose.onNodeWithTag(ProjectTags.VIEW_LIST).performClick()
        assertEquals(listOf(true), picked)
        compose.onNodeWithTag(ProjectTags.VIEW_TOGGLE).performClick()
        compose.onNodeWithTag(ProjectTags.VIEW_BOARD).performClick()
        assertEquals("the board is already shown: nothing to switch", listOf(true), picked)
    }

    /** The description sits behind "About", on a sheet, not in the header. */
    @Test
    fun theDescriptionOpensFromAbout() {
        compose.setContent { LiaisonTheme(dynamicColor = false) { ProjectScreen(ProjectState(board = Loaded(Px.BOARD, loading = false), permissions = Px.ALL), emptyList(), false, NO_PROJECT) } }
        compose.onAllNodesWithText("The new storefront, shipped before the winter sale.", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag(ProjectTags.ABOUT).performClick()
        compose.onNodeWithTag(ProjectTags.ABOUT_SHEET).assertIsDisplayed()
        compose.onNodeWithText("The new storefront, shipped before the winter sale.", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    fun capacityWithNoProjectUsingTimeAndBudgetsSaysSoNotThatProjectsDidNotAnswer() {
        compose.setContent { LiaisonTheme(dynamicColor = false) { CapacityScreen(CapacityState(capacity = Loaded(null, loading = false), off = true), canMove = true, offline = false, actions = CapacityActions({}, {}, {}, {}, {}, { _, _, _ -> })) } }
        compose.onNodeWithTag(ProjectTags.CAPACITY_OFF).assertIsDisplayed()
        compose.onNodeWithText("No project uses time and budgets", useUnmergedTree = true).assertIsDisplayed()
        compose.onAllNodesWithTag(ProjectTags.CAPACITY_FAILED).assertCountEquals(0)
    }

    @Test
    fun withoutTheWriteScopeNothingIsOffered() {
        val readOnly = ProjectPermissions(tasksRead = true, projectsRead = true)
        compose.setContent { LiaisonTheme(dynamicColor = false) { ProjectScreen(ProjectState(board = Loaded(Px.BOARD, loading = false), permissions = readOnly), emptyList(), false, NO_PROJECT) } }
        compose.onAllNodesWithTag(ProjectTags.cardMenu("2")).assertCountEquals(0)
        compose.onAllNodesWithTag(ProjectTags.NEW_TASK).assertCountEquals(0)
    }

    @Test
    fun aFieldIsEditedOnItsOwnScreenAndOnlyItsKeyIsSent() {
        val sent = mutableListOf<Pair<String, kotlinx.serialization.json.JsonElement>>()
        val actions = TaskActions({}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, { _, _, _, _, _ -> }, {}, onSetField = { k, v -> sent += k to v })
        compose.setContent { LiaisonTheme(dynamicColor = false) { TaskScreen(TaskState(task = Loaded(Px.TASK_SNAPSHOT, loading = false), permissions = Px.ALL), Px.ME, false, actions) } }
        compose.onNodeWithTag(ProjectTags.TASK_LIST).performScrollToNode(hasTestTag("projects.task.field.budget"))
        compose.onNodeWithTag("projects.task.field.budget").performClick()
        compose.onNodeWithTag("projects.task.fieldEditor").assertIsDisplayed()
        // The web's check and words: not a number is refused, nothing sent.
        compose.onNodeWithTag(sh.liaison.mobile.dashboards.DashTags.CELL_INPUT).performTextClearance()
        compose.onNodeWithTag(sh.liaison.mobile.dashboards.DashTags.CELL_INPUT).performTextInput("abc")
        compose.onNodeWithTag(sh.liaison.mobile.dashboards.DashTags.CELL_SAVE).performClick()
        compose.onAllNodes(hasText("Enter a number.")).assertCountEquals(1)
        assertEquals(0, sent.size)
        compose.onNodeWithTag(sh.liaison.mobile.dashboards.DashTags.CELL_INPUT).performTextClearance()
        compose.onNodeWithTag(sh.liaison.mobile.dashboards.DashTags.CELL_INPUT).performTextInput("1 500,5")
        compose.onNodeWithTag(sh.liaison.mobile.dashboards.DashTags.CELL_SAVE).performClick()
        assertEquals(listOf("budget" to kotlinx.serialization.json.JsonPrimitive(1500.5)), sent)
        // Back on the task.
        compose.onNodeWithTag(ProjectTags.TASK_LIST).assertExists()
    }

    @Test
    fun failAsksForTheNotePostedToTheDiscussion() {
        val set = mutableListOf<List<Any?>>()
        var saved: (() -> Unit)? = null
        val actions = TaskActions({}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, { i, l, s, n, done -> set += listOf(i, l, s, n); saved = done }, {})
        compose.setContent { LiaisonTheme(dynamicColor = false) { TaskScreen(TaskState(task = Loaded(Px.TASK_SNAPSHOT, loading = false), permissions = Px.ALL), Px.ME, false, actions) } }
        compose.onNodeWithTag(ProjectTags.TASK_LIST).performScrollToNode(hasTestTag(ProjectTags.checklistCell("i3", "l1")))
        compose.onNodeWithTag(ProjectTags.checklistCell("i3", "l1")).performClick()
        compose.onNodeWithTag("${ProjectTags.checklistCell("i3", "l1")}.fail").performClick()
        // Nothing is sent before the note.
        assertEquals(0, set.size)
        compose.onNodeWithTag(ProjectTags.TASK_LIST).performScrollToNode(hasTestTag("projects.task.checklist.failNote"))
        compose.onNodeWithTag("projects.task.checklist.failNote").performTextInput("Cut on small screens")
        compose.onNodeWithTag(ProjectTags.TASK_LIST).performScrollToNode(hasTestTag("projects.task.checklist.failSubmit"))
        compose.onNodeWithTag("projects.task.checklist.failSubmit").performClick()
        assertEquals(listOf("i3", "l1", ChecklistState.FAIL, "Cut on small screens"), set.single())
        // The note stays until the server took it (a refusal keeps it to send again)...
        compose.onAllNodesWithTag("projects.task.checklist.failNote").assertCountEquals(1)
        // ...and closes once saved.
        compose.runOnIdle { saved!!() }
        compose.onAllNodesWithTag("projects.task.checklist.failNote").assertCountEquals(0)
    }

    @Test
    fun theNewItemTextClearsOnlyOnceSaved() {
        val added = mutableListOf<String>()
        var saved: (() -> Unit)? = null
        val actions = TaskActions({}, {}, {}, {}, {}, {}, {}, {}, { t, done -> added += t; saved = done }, { _, _, _, _, _ -> }, {})
        compose.setContent { LiaisonTheme(dynamicColor = false) { TaskScreen(TaskState(task = Loaded(Px.TASK_SNAPSHOT, loading = false), permissions = Px.ALL), Px.ME, false, actions) } }
        compose.onNodeWithTag(ProjectTags.TASK_LIST).performScrollToNode(hasTestTag(ProjectTags.CHECKLIST_ADD))
        compose.onNodeWithTag(ProjectTags.CHECKLIST_ADD).performTextInput("Check the invoice VAT")
        compose.onNodeWithTag("${ProjectTags.CHECKLIST_ADD}.submit").performClick()
        assertEquals(listOf("Check the invoice VAT"), added)
        compose.onNodeWithTag(ProjectTags.CHECKLIST_ADD).assert(hasText("Check the invoice VAT"))
        compose.runOnIdle { saved!!() }
        compose.onNodeWithTag(ProjectTags.CHECKLIST_ADD).assert(!hasText("Check the invoice VAT"))
    }

    @Test
    fun aChecklistThatDidNotLoadSaysSoWithRetry() {
        var retried = 0
        val actions = TaskActions({}, { retried++ }, {}, {}, {}, {}, {}, {}, { _, _ -> }, { _, _, _, _, _ -> }, {})
        val snap = Px.TASK_SNAPSHOT.copy(checklist = null)
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                TaskScreen(TaskState(task = Loaded(snap, loading = false), checklistProblem = LoadProblem.FAILED, permissions = Px.ALL), Px.ME, false, actions)
            }
        }
        compose.onNodeWithTag(ProjectTags.TASK_LIST).performScrollToNode(hasTestTag(ProjectTags.CHECKLIST_ERROR))
        compose.onNodeWithTag("${ProjectTags.CHECKLIST_ERROR}.retry").performClick()
        assertEquals(1, retried)
    }

    @Test
    fun removingAChecklistItemAsksFirst() {
        val removed = mutableListOf<String>()
        val actions = TaskActions({}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, { _, _, _, _, _ -> }, { removed += it })
        compose.setContent { LiaisonTheme(dynamicColor = false) { TaskScreen(TaskState(task = Loaded(Px.TASK_SNAPSHOT, loading = false), permissions = Px.ALL), Px.ME, false, actions) } }
        compose.onNodeWithTag(ProjectTags.TASK_LIST).performScrollToNode(hasTestTag(ProjectTags.checklistRemove("i3")))
        compose.onNodeWithTag(ProjectTags.checklistRemove("i3")).performClick()
        assertEquals(0, removed.size)
        compose.onNodeWithTag("projects.task.checklist.removeConfirm").performClick()
        assertEquals(listOf("i3"), removed)
    }

    @Test
    fun aPartialMonthAsksBeforeTheExport() {
        val exports = mutableListOf<Pair<String, Boolean>>()
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                TimesheetScreen(
                    TimesheetState("2026-11", sheet = Loaded(Px.SHEET, loading = false), confirm = "pdf" to "Covers 3 of the month's 4 weeks."),
                    false,
                    TimesheetActions({}, {}, {}, { f, a -> exports += f to a }, {}),
                )
            }
        }
        compose.onNodeWithTag(ProjectTags.TIMESHEET_CONFIRM).performClick()
        assertEquals(listOf("pdf" to true), exports)
    }

    @Test
    fun aWorkspaceWithoutTimeAndBudgetsSaysSoOnTheSheet() {
        // The P8 walk: `feature_off` (no project uses time and budgets) read as a load failure on iOS
        // and as "only the lead and finance" here; it says the project has no dated sheet.
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                TimesheetScreen(
                    TimesheetState("2026-12", sheet = Loaded(null, loading = false), refusal = "feature_off"),
                    false,
                    TimesheetActions({}, {}, {}, { _, _ -> }, {}),
                )
            }
        }
        compose.onNodeWithTag(ProjectTags.TIMESHEET_REFUSED).assertTextContains("does not use time and budgets", substring = true)
    }

    @Test
    fun aReconcileCardWithTimeAndBudgetsOffSaysSoWithoutRetry() {
        // The P8 walk: `feature_off` read as "the server did not answer" with Retry.
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                ReconcileScreen(Loaded(null, loading = false, problem = LoadProblem.FAILED), offline = false, onBack = {}, onRetry = {}, off = true)
            }
        }
        compose.onNodeWithTag(ProjectTags.RECONCILE_OFF).assertExists()
        compose.onNodeWithTag(ProjectTags.RECONCILE_FAILED).assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w1280dp-h800dp-xhdpi")
    fun aBoardBesideTheProjectsListHasNoBackAndShowsItsLanesSideBySide() {
        // P8-F31: the board pushed full width over the list; beside it, the list is the way back.
        val actions = ProjectActions(null, {}, {}, {}, { _, _ -> }, { _, _ -> }, {}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {})
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                sh.liaison.mobile.ui.ListDetail(
                    selected = "p1",
                    list = { androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.testTag("projects.list")) },
                    detail = { beside -> ProjectScreen(ProjectState(board = Loaded(Px.BOARD, loading = false), permissions = Px.ALL), emptyList(), false, if (beside) actions else NO_PROJECT) },
                )
            }
        }
        compose.onNodeWithTag("projects.list").assertExists()
        compose.onNodeWithTag(ProjectTags.PROJECT).assertIsDisplayed()
        compose.onNodeWithTag(sh.liaison.mobile.ui.AppTags.BACK).assertDoesNotExist()
        compose.onNodeWithTag(ProjectTags.cardMenu("2")).assertIsDisplayed()
    }

    @Test
    fun onAPhoneTheBoardKeepsItsBack() {
        compose.setContent { LiaisonTheme(dynamicColor = false) { ProjectScreen(ProjectState(board = Loaded(Px.BOARD, loading = false), permissions = Px.ALL), emptyList(), false, NO_PROJECT) } }
        compose.onNodeWithTag(sh.liaison.mobile.ui.AppTags.BACK).assertIsDisplayed()
    }
}
