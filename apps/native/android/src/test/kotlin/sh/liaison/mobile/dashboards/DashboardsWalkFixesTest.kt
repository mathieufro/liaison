// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import org.junit.Assert.assertEquals
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.dashboards.DashboardsClient
import sh.liaison.core.dashboards.DashboardBlocks
import sh.liaison.core.dashboards.FilterOptions
import sh.liaison.core.dashboards.FilterState
import sh.liaison.core.dashboards.OpenDashboard
import sh.liaison.core.dashboards.TablePages
import sh.liaison.mobile.designsystem.LiaisonTheme
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width

/** Dashboards and tables findings of the P8 Android walk. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "en-rUS-w400dp-h860dp-xhdpi")
class DashboardsWalkFixesTest {
    @get:Rule
    val compose = createComposeRule()

    private val noTable = TableActions({}, {}, {}, {}, {}, {}, { _, _, _ -> }, { _, _ -> }, {}, {}, {}, {}, {}, {}, {}, {}, { null }, { emptyList() }, { _, _ -> emptyList() })
    private val noBlock = BlockActions({ _, _ -> }, {}, { _, _ -> }, {})
    private val noDashboard = DashboardActions({}, {}, {}, {}, {}, { _, _ -> FilterOptions(emptyList(), false, false) }, noBlock, {}, {}, {}, {}, {}, {}, {})

    @Test
    fun aTableWithNoColumnsSaysColumnsAreAddedOnTheWebInsteadOfAnEmptyAdd() {
        // A table made on the phone has no columns: Add opened a form with only Save.
        val table = Dx.table().copy(columns = emptyList())
        val state = TableState(DashLoaded(table, loading = false), TablePages().loaded(emptyList(), null), rowsLoading = false)
        compose.setContent { LiaisonTheme(dynamicColor = false) { TableScreen(state, false, noTable, now = 0L) } }
        compose.onNodeWithTag(DashTags.EDIT_ON_WEB).assertIsDisplayed()
        compose.onNodeWithTag(DashTags.TABLE_ADD).assertDoesNotExist()
    }

    @Test
    fun aChartReadsItsDaysAsTheAxisDoesNotAsIsoText() {
        val view = Dx.dashboard()
        val open = OpenDashboard(view, DashboardsClient.choiceOf(view.range.timeRange, view.range.compare)!!, FilterState.of(view.spec.filters, view.filters.values, view.defaultFilters))
        val blocks = view.spec.blocks.associate { b -> b.id to BlockSlot(if (b.id == "orders") DashboardBlocks.view(b, Dx.data(Dx.BARS)) else null, loading = false) }
        compose.setContent { LiaisonTheme(dynamicColor = false) { DashboardScreen(DashboardState(DashLoaded(open, loading = false), blocks), false, noDashboard) } }
        val described = compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.ContentDescription), useUnmergedTree = true)
            .fetchSemanticsNodes().flatMap { it.config[SemanticsProperties.ContentDescription] }
        val chart = described.firstOrNull { it.contains("28") && it.contains("30") }
        assertTrue("the chart is described: $described", chart != null)
        assertTrue("no ISO dates in \"$chart\"", !chart!!.contains("2026-11-28"))
    }

    /** "Sales" with "Orders by day" two columns wide (the spec's `width`), as a seeded dashboard has. */
    private fun showWideOrders() {
        val base = Dx.dashboard()
        val view = base.copy(spec = base.spec.copy(blocks = base.spec.blocks.map { if (it.id == "orders") it.copy(width = JsonPrimitive(2)) else it }))
        val open = OpenDashboard(view, DashboardsClient.choiceOf(view.range.timeRange, view.range.compare)!!, FilterState.of(view.spec.filters, view.filters.values, view.defaultFilters))
        val blocks = view.spec.blocks.associate { b -> b.id to BlockSlot(null, loading = false) }
        compose.setContent { LiaisonTheme(dynamicColor = false) { DashboardScreen(DashboardState(DashLoaded(open, loading = false), blocks), false, noDashboard) } }
    }

    private fun bounds(id: String) = compose.onNodeWithTag(DashTags.block(id)).getUnclippedBoundsInRoot()

    @Test
    @Config(qualifiers = "en-rUS-w1280dp-h800dp-xhdpi")
    fun aTabletLaysTheBlocksOnTheWebGridByWidth() {
        // P8-F30: the tablet drew one column of 1200 dp wide metric cards.
        showWideOrders()
        compose.onNodeWithTag(DashTags.grid(3)).assertIsDisplayed()
        val rev = bounds("rev")
        val orders = bounds("orders")
        val pipe = bounds("pipe")
        assertEquals("Revenue and the wide Orders share the first row", rev.top, orders.top)
        assertTrue("Orders sits right of Revenue", orders.left >= rev.right)
        assertTrue("Orders spans two columns: ${orders.width} vs ${rev.width}", orders.width > rev.width * 1.8f)
        assertTrue("Pipeline starts the next row", pipe.top >= rev.bottom)
        assertTrue("a metric card is a column wide, not the window", rev.width < 450.dp)
    }

    @Test
    @Config(qualifiers = "en-rUS-w800dp-h1280dp-xhdpi")
    fun aPortraitTabletDrawsTwoColumnsAndAWideBlockTakesARow() {
        showWideOrders()
        compose.onNodeWithTag(DashTags.grid(2)).assertIsDisplayed()
        val rev = bounds("rev")
        val orders = bounds("orders")
        assertTrue("Orders (width 2) does not fit beside Revenue: it starts the next row", orders.top >= rev.bottom)
        assertTrue("Orders spans the two columns", orders.width > rev.width * 1.8f)
    }

    @Test
    fun aPhoneKeepsOneColumnInSpecOrder() {
        showWideOrders()
        compose.onNodeWithTag(DashTags.grid(1)).assertIsDisplayed()
        val rev = bounds("rev")
        val orders = bounds("orders")
        assertEquals(rev.width, orders.width)
        assertTrue(orders.top >= rev.bottom)
    }
}
