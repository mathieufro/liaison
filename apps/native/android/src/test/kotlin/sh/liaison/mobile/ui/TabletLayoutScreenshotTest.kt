// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import java.time.Instant
import java.time.ZoneOffset
import java.util.TimeZone
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.dashboards.DashboardBlocks
import sh.liaison.core.dashboards.DashboardsClient
import sh.liaison.core.dashboards.FilterOptions
import sh.liaison.core.dashboards.FilterState
import sh.liaison.core.dashboards.OpenDashboard
import sh.liaison.core.knowledge.SaveState
import sh.liaison.core.knowledge.SaverStatus
import sh.liaison.core.knowledge.SearchState
import sh.liaison.mobile.dashboards.BlockActions
import sh.liaison.mobile.dashboards.BlockSlot
import sh.liaison.mobile.dashboards.DashLoaded
import sh.liaison.mobile.dashboards.DashTags
import sh.liaison.mobile.dashboards.DashboardActions
import sh.liaison.mobile.dashboards.DashboardScreen
import sh.liaison.mobile.dashboards.DashboardState
import sh.liaison.mobile.dashboards.Dx
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.knowledge.DocumentActions
import sh.liaison.mobile.knowledge.DocumentState
import sh.liaison.mobile.knowledge.KnowledgeDocumentScreen
import sh.liaison.mobile.knowledge.KnowledgeFixtures
import sh.liaison.mobile.knowledge.KnowledgeHomeActions
import sh.liaison.mobile.knowledge.KnowledgeHomeScreen
import sh.liaison.mobile.knowledge.KnowledgeHomeState
import sh.liaison.mobile.knowledge.KnowledgeTags
import sh.liaison.mobile.knowledge.Load
import sh.liaison.mobile.projects.Loaded
import sh.liaison.mobile.projects.NO_HOME
import sh.liaison.mobile.projects.ProjectActions
import sh.liaison.mobile.projects.ProjectScreen
import sh.liaison.mobile.projects.ProjectState
import sh.liaison.mobile.projects.ProjectTags
import sh.liaison.mobile.projects.ProjectsHomeScreen
import sh.liaison.mobile.projects.ProjectsHomeState
import sh.liaison.mobile.projects.Px
import sh.liaison.mobile.shared.MarkdownEditorState
import sh.liaison.mobile.shared.MarkdownLinks
import sh.liaison.mobile.shell.LocalNow
import sh.liaison.mobile.shell.LocalZone

/**
 * Tablet layouts (P8 F30, F31) on a 1280 x 800 dp landscape window, light and dark: a dashboard
 * on the web's block grid, a project board and a knowledge page beside their list (the board
 * without a back of its own, the page at the reading width). Goldens: src/test/screenshots/tablet_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "en-rUS-w1280dp-h800dp-xhdpi")
class TabletLayoutScreenshotTest(private val variant: KitVariant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = listOf(KitVariant.Light1, KitVariant.Dark1).map { arrayOf(it) }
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
            CompositionLocalProvider(LocalNow provides Instant.parse("2026-12-01T12:00:00Z"), LocalZone provides ZoneOffset.UTC) {
                LiaisonTheme(dynamicColor = false) {
                    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                        Box(Modifier.fillMaxSize()) { content() }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/tablet_${name}_${variant.id}.png")
    }

    @Test
    fun dashboardGrid() = shot("dashboard_grid", DashTags.grid(3)) {
        val base = Dx.dashboard()
        val view = base.copy(spec = base.spec.copy(blocks = base.spec.blocks.map { if (it.id == "orders") it.copy(width = JsonPrimitive(2)) else it }))
        val open = OpenDashboard(view, DashboardsClient.choiceOf(view.range.timeRange, view.range.compare)!!, FilterState.of(view.spec.filters, view.filters.values, view.defaultFilters))
        val data = mapOf("rev" to Dx.METRIC, "orders" to Dx.BARS, "pipe" to Dx.PIPELINE, "funnel" to Dx.FUNNEL, "top" to Dx.TABLE, "note" to Dx.TEXT, "spend" to Dx.NO_ACCESS)
        val blocks = view.spec.blocks.associate { b -> b.id to BlockSlot(data[b.id]?.let { DashboardBlocks.view(b, Dx.data(it)) }, loading = false) }
        val noBlock = BlockActions({ _, _ -> }, {}, { _, _ -> }, {})
        val actions = DashboardActions({}, {}, {}, {}, {}, { _, _ -> FilterOptions(emptyList(), false, false) }, noBlock, {}, {}, {}, {}, {}, {}, {})
        DashboardScreen(DashboardState(DashLoaded(open, loading = false), blocks), false, actions)
    }

    @Test
    fun projectBesideTheList() = shot("project_beside_list", ProjectTags.lane("todo")) {
        val board = ProjectActions(null, {}, {}, {}, { _, _ -> }, { _, _ -> }, {}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {})
        ListDetail(
            selected = "p1",
            list = {
                ProjectsHomeScreen(
                    ProjectsHomeState(projects = Loaded(Px.ROWS, loading = false), involved = Loaded(Px.INVOLVED, loading = false), permissions = Px.ALL),
                    offline = false,
                    actions = NO_HOME,
                )
            },
            detail = { ProjectScreen(ProjectState(board = Loaded(Px.BOARD, loading = false), permissions = Px.ALL), emptyList(), offline = false, actions = board) },
        )
    }

    @Test
    fun knowledgePageBesideTheList() = shot("knowledge_beside_list", KnowledgeTags.DOC_BODY) {
        val doc = KnowledgeFixtures.document()
        ListDetail(
            selected = doc.id,
            list = {
                KnowledgeHomeScreen(
                    KnowledgeHomeState(home = Load(KnowledgeFixtures.snapshot, loading = false), permissions = KnowledgeFixtures.ALL, open = setOf(KnowledgeFixtures.FOLDER)),
                    SearchState(),
                    KnowledgeFixtures.ME,
                    offline = false,
                    actions = KnowledgeHomeActions({}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {}, {}, {}, {}, {}, {}, {}, {}),
                )
            },
            detail = { beside ->
                KnowledgeDocumentScreen(
                    DocumentState(doc = Load(doc, loading = false), permissions = KnowledgeFixtures.ALL, title = doc.title, status = SaverStatus(SaveState.SAVED), backlinks = Load(emptyList(), loading = false)),
                    remember { MarkdownEditorState(doc.body) },
                    MarkdownLinks(pageTitle = { "Carrier claims" }),
                    sources = null,
                    editorName = { "Grace Hopper" },
                    selfId = KnowledgeFixtures.ME,
                    offline = false,
                    actions = DocumentActions({}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, { _, _ -> }, {}),
                    showBack = !beside,
                )
            },
        )
    }
}
