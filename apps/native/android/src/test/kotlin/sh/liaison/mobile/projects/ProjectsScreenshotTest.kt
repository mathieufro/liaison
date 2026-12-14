// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.projects

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.projects.BoardSnapshot
import sh.liaison.core.projects.ProjectPermissions
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics
import sh.liaison.mobile.shell.LocalNow

private val TODAY: java.time.Instant = java.time.Instant.parse("2026-12-10T12:00:00Z")

internal val NO_HOME = ProjectsHomeActions({}, {}, {}, {}, {}, {}, {}, {})
internal val NO_PROJECT = ProjectActions({}, {}, {}, {}, { _, _ -> }, { _, _ -> }, {}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {})
internal val NO_TASK = TaskActions({}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, { _, _, _, _, _ -> }, {})

/**
 * The projects screens (home, board, list, deal board, task with its checklist, capacity,
 * dated hours, planned vs done, their failures) in light/dark at font scale 1.0 and 2.0,
 * with the kit's semantics contract. Dates are date-only (no zone). Goldens:
 * src/test/screenshots/p4_projects_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class ProjectsScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() = variant.apply()

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    // A fixed today: a due date before it is drawn red (overdue), whatever the clock says.
                    CompositionLocalProvider(LocalNow provides TODAY) {
                        Box(Modifier.fillMaxSize()) { content() }
                    }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p4_projects_${name}_${variant.id}.png")
    }

    private val homeState = ProjectsHomeState(
        projects = Loaded(Px.ROWS, loading = false),
        involved = Loaded(Px.INVOLVED, loading = false),
        permissions = Px.ALL,
    )

    @Test
    fun home() = shot("home", ProjectTags.project("p1")) { ProjectsHomeScreen(homeState, offline = false, actions = NO_HOME) }

    @Test
    fun homeFailed() = shot("homeFailed", ProjectTags.HOME_FAILED) {
        ProjectsHomeScreen(ProjectsHomeState(projects = Loaded(null, loading = false, problem = LoadProblem.FAILED)), offline = true, actions = NO_HOME)
    }

    @Test
    fun board() = shot("board", ProjectTags.lane("todo")) {
        ProjectScreen(ProjectState(board = Loaded(Px.BOARD, loading = false), permissions = Px.ALL), listOf("2.1"), offline = false, actions = NO_PROJECT)
    }

    @Test
    fun list() = shot("list", ProjectTags.row("5")) {
        ProjectScreen(ProjectState(board = Loaded(Px.BOARD, loading = false), showList = true, permissions = Px.ALL), emptyList(), offline = false, actions = NO_PROJECT)
    }

    @Test
    fun archived() = shot("archived", ProjectTags.ARCHIVED_NOTE) {
        val archived = BoardSnapshot(sh.liaison.core.contract.ContractJson.decodeFromString(Px.project(archived = true)), Px.TASK_ROWS)
        ProjectScreen(ProjectState(board = Loaded(archived, loading = false, stale = true), permissions = Px.ALL), emptyList(), offline = true, actions = NO_PROJECT)
    }

    @Test
    fun deals() = shot("deals", ProjectTags.deal("d1")) {
        val pipeline = BoardSnapshot(sh.liaison.core.contract.ContractJson.decodeFromString(Px.project(kind = "pipeline")), emptyList())
        ProjectScreen(ProjectState(board = Loaded(pipeline, loading = false), deals = Loaded(Px.DEALS, loading = false), permissions = Px.ALL), emptyList(), offline = false, actions = NO_PROJECT)
    }

    @Test
    fun projectGone() = shot("projectGone", ProjectTags.PROJECT_GONE) {
        ProjectScreen(ProjectState(board = Loaded(null, loading = false, problem = LoadProblem.GONE)), emptyList(), offline = false, actions = NO_PROJECT)
    }

    @Test
    fun task() = shot("task", ProjectTags.TASK_STATUS) {
        TaskScreen(TaskState(task = Loaded(Px.TASK_SNAPSHOT, loading = false), permissions = Px.ALL), Px.ME, offline = false, actions = NO_TASK)
    }

    @Test
    fun taskReadOnly() = shot("taskReadOnly", ProjectTags.TASK_STATUS) {
        TaskScreen(TaskState(task = Loaded(Px.TASK_SNAPSHOT, loading = false), permissions = ProjectPermissions(tasksRead = true)), Px.ME, offline = false, actions = NO_TASK)
    }

    @Test
    fun capacity() = shot("capacity", ProjectTags.person("u1")) {
        CapacityScreen(CapacityState(capacity = Loaded(Px.CAPACITY, loading = false)), canMove = true, offline = false, actions = CapacityActions({}, {}, {}, {}, {}, { _, _, _ -> }))
    }

    @Test
    fun capacityFailed() = shot("capacityFailed", ProjectTags.CAPACITY_FAILED) {
        CapacityScreen(CapacityState(capacity = Loaded(null, loading = false, problem = LoadProblem.FAILED)), canMove = true, offline = false, actions = CapacityActions({}, {}, {}, {}, {}, { _, _, _ -> }))
    }

    @Test
    fun timesheet() = shot("timesheet", ProjectTags.TIMESHEET_PDF) {
        TimesheetScreen(TimesheetState("2026-11", sheet = Loaded(Px.SHEET, loading = false)), offline = false, actions = TimesheetActions({}, {}, {}, { _, _ -> }, {}))
    }

    @Test
    fun timesheetRefused() = shot("timesheetRefused", ProjectTags.TIMESHEET_REFUSED) {
        TimesheetScreen(TimesheetState("2026-11", sheet = Loaded(null, loading = false), refusal = "not_allowed"), offline = false, actions = TimesheetActions({}, {}, {}, { _, _ -> }, {}))
    }

    @Test
    fun reconcile() = shot("reconcile", ProjectTags.RECONCILE) { ReconcileScreen(Loaded(Px.CARD, loading = false), offline = false, onBack = {}, onRetry = {}) }
}
