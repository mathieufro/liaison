// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.projects.EditableStatus
import sh.liaison.core.projects.FieldSummary
import sh.liaison.mobile.designsystem.LiaisonTheme

/** The project settings page: what a tap does (model and routes: core ProjectSettingsTest). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp")
class ProjectSettingsUiTest {
    @get:Rule
    val compose = createComposeRule()

    private val statuses = listOf(EditableStatus("todo", "To do", false, 1.0), EditableStatus("doing", "Doing", false, 2.0), EditableStatus("done", "Done", true, 3.0))
    private val calls = mutableListOf<String>()
    private fun actions() = ProjectSettingsActions(
        onBack = {},
        onRetry = {},
        onEdit = { n, _ -> calls += "edit:$n" },
        onSave = { calls += "save" },
        onAdd = { l, done -> calls += "add:$l"; done() },
        onRelabel = { id, l, done -> calls += "relabel:$id:$l"; done() },
        onTerminal = { id, t -> calls += "terminal:$id:$t" },
        onMove = { id, by -> calls += "move:$id:$by" },
        onDelete = { calls += "delete:${it.id}" },
        onMoveAndDelete = { calls += "moveDelete:$it" },
        onCancelDelete = {},
    )

    @Test
    fun aWriterEditsStatusesAndADeleteAsksFirst() {
        val state = ProjectSettingsState(loading = false, name = "Atlas", statuses = statuses, fields = listOf(FieldSummary("due", "Due", "date", true)))
        compose.setContent { LiaisonTheme(dynamicColor = false) { ProjectSettingsScreen(state, canWrite = true, offline = false, actions = actions()) } }
        compose.onNodeWithTag(ProjectSettingsTags.terminal("doing")).performClick()
        compose.onNodeWithTag(ProjectSettingsTags.menu("todo")).performClick()
        // The first status has no Move up.
        compose.onNodeWithTag(ProjectSettingsTags.action("todo", "up")).assertDoesNotExist()
        compose.onNodeWithTag(ProjectSettingsTags.action("todo", "down")).performClick()
        compose.onNodeWithTag(ProjectSettingsTags.menu("done")).performClick()
        compose.onNodeWithTag(ProjectSettingsTags.action("done", "delete")).performClick()
        compose.onNodeWithText("Delete status").assertExists()
        compose.onNodeWithTag(ProjectSettingsTags.DELETE_CONFIRM).performClick()
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag(ProjectSettingsTags.ADD_STATUS))
        compose.onNodeWithTag(ProjectSettingsTags.NEW_STATUS).performTextInput("Review")
        compose.onNodeWithTag(ProjectSettingsTags.ADD_STATUS).performClick()
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag(ProjectSettingsTags.SAVE))
        compose.onNodeWithTag(ProjectSettingsTags.SAVE).performClick()
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag(ProjectSettingsTags.field("due")))
        compose.onNodeWithTag(ProjectSettingsTags.field("due")).assertExists()
        assertEquals(listOf("terminal:doing:true", "move:todo:1", "delete:done", "add:Review", "save"), calls)
    }

    @Test
    fun tasksStillOnTheStatusMoveBeforeItGoesAndAReaderOnlyReads() {
        var state by mutableStateOf(ProjectSettingsState(loading = false, name = "Atlas", statuses = statuses, inUse = statuses[1] to listOf(statuses[0], statuses[2])))
        var canWrite by mutableStateOf(true)
        compose.setContent { LiaisonTheme(dynamicColor = false) { ProjectSettingsScreen(state, canWrite = canWrite, offline = false, actions = actions()) } }
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasTestTag(ProjectSettingsTags.MOVE_DELETE))
        compose.onNodeWithTag(ProjectSettingsTags.moveTarget("done")).performClick()
        compose.onNodeWithTag(ProjectSettingsTags.MOVE_DELETE).performClick()
        assertEquals(listOf("moveDelete:done"), calls)
        state = state.copy(inUse = null)
        canWrite = false
        compose.onNodeWithTag(ProjectSettingsTags.SAVE).assertDoesNotExist()
        compose.onNodeWithTag(ProjectSettingsTags.menu("todo")).assertDoesNotExist()
        compose.onNodeWithTag(ProjectSettingsTags.NEW_STATUS).assertDoesNotExist()
    }
}
