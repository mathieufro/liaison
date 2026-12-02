// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.SemanticsMatcher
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
}
