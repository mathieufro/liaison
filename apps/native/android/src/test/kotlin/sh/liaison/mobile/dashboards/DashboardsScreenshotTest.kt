// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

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
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.ListDashboardsDataItem
import sh.liaison.core.dashboards.DashboardBlocks
import sh.liaison.core.dashboards.DashboardsIndex
import sh.liaison.core.dashboards.DrillPage
import sh.liaison.core.dashboards.FilterOptions
import sh.liaison.core.dashboards.FilterState
import sh.liaison.core.dashboards.OpenDashboard
import sh.liaison.core.dashboards.RangeChoice
import sh.liaison.core.dashboards.TablePages
import sh.liaison.core.dashboards.TableColumnView
import sh.liaison.core.dashboards.DashboardsClient
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics

private val NO_BLOCK = BlockActions({ _, _ -> }, {}, { _, _ -> }, {})
private val NO_INDEX = IndexActions({}, {}, {}, {}, {}, {}, {})
private val NO_DASHBOARD = DashboardActions({}, {}, {}, {}, {}, { _, _ -> FilterOptions(emptyList(), false, false) }, NO_BLOCK, {}, {}, {}, {}, {}, {}, {})
private val NO_TABLE = TableActions({}, {}, {}, {}, {}, {}, { _, _, _ -> }, { _, _ -> }, {}, {}, {}, {}, {}, {}, {}, {}, { if (it == "u1") "Ann Lee" else null }, { listOf("u1" to "Ann Lee") }, { _, _ -> emptyList() })

/** The clock the goldens read "Updated {ago}" against (2026-11-30 10:00 UTC). */
private const val NOW = 1_764_496_800_000L

/**
 * The dashboards screens (index, a dashboard with every block kind, a refused block, gone,
 * failed, the table grid for an editor and a viewer, the drill) in light/dark at font scale
 * 1.0 and 2.0, with the kit's semantics contract. Charts are Compose Canvas (D23); the clock
 * and the zone are pinned. Goldens: src/test/screenshots/p5_dashboards_*.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class DashboardsScreenshotTest(private val variant: KitVariant) {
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
        java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"))
        java.util.Locale.setDefault(java.util.Locale.US)
    }

    private fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CompositionLocalProvider(LocalDashClock provides { NOW }) {
                    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                        Box(Modifier.fillMaxSize()) { content() }
                    }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p5_dashboards_${name}_${variant.id}.png")
    }

    private fun summary(id: String, title: String, owner: String?, shared: Boolean) = ContractJson.decodeFromString(
        ListDashboardsDataItem.serializer(),
        """{"id":"$id","title":"$title","visibility":"${if (shared) "org" else "personal"}","orgAccess":"${if (shared) "viewer" else "none"}","shared":$shared,
            "ownerUserId":"${owner ?: "u1"}","ownerName":"${if (owner == null) "Ann Lee" else "Nico Park"}","blockCount":4,"version":2,"updatedAt":"2026-11-30T08:00:00Z"}""",
    )

    private val index = DashboardsIndex(
        yours = listOf(summary("d1", "Sales", null, false)),
        team = listOf(summary("d2", "Support load", "u2", true)),
        tables = listOf(Dx.table()),
    )

    @Test
    fun index() = shot("index", DashTags.dashboard("d1")) { DashboardsIndexScreen(IndexState(DashLoaded(index, loading = false)), false, NO_INDEX) }

    @Test
    fun indexFailed() = shot("indexFailed", DashTags.INDEX_FAILED) { DashboardsIndexScreen(IndexState(DashLoaded(null, loading = false, problem = DashProblem.FAILED)), true, NO_INDEX) }

    @Test
    fun indexEmpty() = shot("indexEmpty", DashTags.INDEX_EMPTY) { DashboardsIndexScreen(IndexState(DashLoaded(DashboardsIndex(emptyList(), emptyList(), emptyList()), loading = false)), false, NO_INDEX) }

    private fun dashboardState(): DashboardState {
        val view = Dx.dashboard()
        val open = OpenDashboard(view, DashboardsClient.choiceOf(view.range.timeRange, view.range.compare)!!, FilterState.of(view.spec.filters, view.filters.values, view.defaultFilters))
        val data = mapOf("rev" to Dx.METRIC, "orders" to Dx.BARS, "pipe" to Dx.PIPELINE, "funnel" to Dx.FUNNEL, "top" to Dx.TABLE, "note" to Dx.TEXT, "spend" to Dx.NO_ACCESS)
        val blocks = view.spec.blocks.associate { b -> b.id to BlockSlot(data[b.id]?.let { DashboardBlocks.view(b, Dx.data(it)) }, loading = false) }
        return DashboardState(DashLoaded(open, loading = false), blocks)
    }

    @Test
    fun dashboard() = shot("dashboard", DashTags.block("rev")) { DashboardScreen(dashboardState(), false, NO_DASHBOARD) }

    @Test
    fun dashboardGone() = shot("dashboardGone", DashTags.DASHBOARD_GONE) { DashboardScreen(DashboardState(DashLoaded(null, loading = false, problem = DashProblem.GONE)), false, NO_DASHBOARD) }

    @Test
    fun dashboardFailed() = shot("dashboardFailed", DashTags.DASHBOARD_FAILED) { DashboardScreen(DashboardState(DashLoaded(null, loading = false, problem = DashProblem.FAILED)), true, NO_DASHBOARD) }

    private fun tableState(viewer: Boolean): TableState {
        val t = Dx.table().let { if (viewer) it.copy(myRole = sh.liaison.core.contract.ListDashboardTablesDataTablesItemMyRole.VIEWER) else it }
        return TableState(DashLoaded(t, loading = false), TablePages().loaded(listOf(Dx.tableRow("r1", 3, "Bolts", 4), Dx.tableRow("r2", 1, "Nuts", 120)), "c2"), rowsLoading = false)
    }

    @Test
    fun table() = shot("table", DashTags.cell("r1", "item")) { TableScreen(tableState(false), false, NO_TABLE, now = NOW) }

    @Test
    fun tableViewOnly() = shot("tableViewOnly", DashTags.TABLE_VIEW_ONLY) { TableScreen(tableState(true), false, NO_TABLE, now = NOW) }

    @Test
    fun drill() = shot("drill", DashTags.drillRow(0)) {
        val page = DrillPage(
            columns = listOf(TableColumnView("name", "Name", null), TableColumnView("total", "Total", sh.liaison.core.dashboards.ValueFormat.NUMBER)),
            rows = listOf(mapOf("name" to kotlinx.serialization.json.JsonPrimitive("Acme"), "total" to kotlinx.serialization.json.JsonPrimitive(1200.5))),
            links = listOf(sh.liaison.core.dashboards.RecordLink.Entity("kernel", "company", "c1")),
            total = 51, offset = 50, nextOffset = null, truncated = false, failure = null,
        )
        DrillScreen("Top customers", DrillState(DashLoaded(page, loading = false)), false, {}, {}, {}, {}, {})
    }
}
