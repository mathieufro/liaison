// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.dashboards

import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.dashboards.BlockContent
import sh.liaison.core.dashboards.BlockFailure
import sh.liaison.core.dashboards.CompareMode
import sh.liaison.core.dashboards.LinkChoice
import sh.liaison.core.dashboards.RangeChoice
import sh.liaison.core.dashboards.TableRefusal
import sh.liaison.core.dashboards.TimePreset
import sh.liaison.core.dashboards.TimeRange
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json

/** The dashboards models: one block's failure is its own, ranges re-read and are kept, offline refuses, row writes keep their key, conflicts say who. */
class DashboardsModelsTest {
    private val world = DashWorld()

    @After
    fun tearDown() = world.close()

    private val base = "/api/dashboards/${Dx.DASHBOARD_ID}"

    private fun dashboardRoutes() {
        world.server.ok(base, Dx.DASHBOARD)
        for ((id, body) in listOf("rev" to Dx.METRIC, "orders" to Dx.BARS, "pipe" to Dx.PIPELINE, "funnel" to Dx.FUNNEL, "top" to Dx.TABLE, "note" to Dx.TEXT, "spend" to Dx.NO_ACCESS)) {
            world.server.ok("$base/blocks/$id/data", """{"data":$body}""")
        }
    }

    private fun dashboardModel(link: LinkChoice = LinkChoice()) = DashboardModel(world.deps, Dx.DASHBOARD_ID, link, world.scope, { world.offline }) { world.notices += it }

    @Test
    fun oneBlocksRefusalLeavesTheOthersDrawn() {
        dashboardRoutes()
        val model = dashboardModel()
        model.start()
        eventually { model.state.value.blocks.values.count { !it.loading } == 8 }
        val blocks = model.state.value.blocks
        assertEquals(BlockFailure.NO_ACCESS, blocks["spend"]!!.view!!.failure)
        assertTrue(blocks["rev"]!!.view!!.content is BlockContent.Metric)
        assertTrue(blocks["orders"]!!.view!!.content is BlockContent.Chart)
        // The editable table block draws its own grid: no block read for it.
        assertTrue(world.server.seen.none { it.endsWith("/blocks/stock/data") })
    }

    @Test
    fun aLinkRangeWinsAndANewRangeIsRememberedAndReReads() {
        dashboardRoutes()
        val puts = java.util.Collections.synchronizedList(mutableListOf<String>())
        world.server.routes["$base/viewer-state"] = { req ->
            puts += world.server.bodyOf(req)
            json("""{"data":{"timeRange":{"preset":"ytd"},"compare":"none","filters":{}}}""")
        }
        val model = dashboardModel(LinkChoice(TimeRange(TimePreset.LAST_90D)))
        model.start()
        eventually { model.state.value.open.value != null }
        assertEquals(TimePreset.LAST_90D, model.state.value.open.value!!.choice.timeRange.preset)
        val reads = world.server.seen.count { it.endsWith("/blocks/rev/data") }
        model.setChoice(RangeChoice(TimeRange(TimePreset.YTD), CompareMode.NONE))
        eventually { world.server.seen.count { it.endsWith("/blocks/rev/data") } > reads && puts.isNotEmpty() }
        assertTrue(puts.first().contains("\"ytd\""))
    }

    @Test
    fun offlineRangeChangesAndRefreshesRefuse() {
        dashboardRoutes()
        val model = dashboardModel()
        model.start()
        eventually { model.state.value.open.value != null }
        world.offline = true
        model.setChoice(RangeChoice(TimeRange(TimePreset.YTD), CompareMode.NONE))
        model.refreshAll()
        assertEquals(listOf(DashNotice.Offline, DashNotice.Offline), world.notices.toList())
        assertEquals(TimePreset.LAST_7D, model.state.value.open.value!!.choice.timeRange.preset)
    }

    @Test
    fun aGoneDashboardIsNotAFailure() {
        world.server.fail(base, HttpStatusCode.NotFound, "NOT_FOUND")
        val model = dashboardModel()
        runBlocking { model.load(keepChoice = false) }
        assertEquals(DashProblem.GONE, model.state.value.open.problem)
    }

    private val tbase = "/api/dashboards/tables/${Dx.TABLE_ID}"

    private fun tableModel() = TableModel(world.deps, Dx.TABLE_ID, world.scope, { world.offline }) { world.notices += it }

    @Test
    fun aRowWriteSentAgainAfterNoAnswerKeepsItsKey() {
        world.server.ok(tbase, """{"data":${Dx.TABLE_INFO}}""")
        val keys = java.util.Collections.synchronizedList(mutableListOf<String?>())
        world.server.routes["$tbase/rows"] = { req ->
            if (req.method == HttpMethod.Post) {
                keys += req.headers["Idempotency-Key"]
                json("""{"error":{"message":"busy"}}""", HttpStatusCode.ServiceUnavailable)
            } else {
                json("""{"data":{"rows":[${Dx.row("r1", 3, "Bolts", 4)}],"nextCursor":null}}""")
            }
        }
        val model = tableModel()
        runBlocking { model.load() }
        val row = model.state.value.pages.rows.single()
        model.setCell(row, "qty", JsonPrimitive(5))
        eventually { keys.size == 1 && !model.state.value.saving }
        model.setCell(row, "qty", JsonPrimitive(5))
        eventually { keys.size == 2 && !model.state.value.saving }
        assertNotNull(keys[0])
        assertEquals(keys[0], keys[1])
    }

    @Test
    fun aConflictReReadsAndNamesWhoChangedTheRow() {
        world.server.ok(tbase, """{"data":${Dx.TABLE_INFO}}""")
        var version = 3
        world.server.routes["$tbase/rows"] = { req ->
            if (req.method == HttpMethod.Post) {
                version = 4
                json("""{"error":{"code":"version_conflict","message":"changed"}}""", HttpStatusCode.Conflict)
            } else {
                json("""{"data":{"rows":[${Dx.row("r1", version, "Bolts", 4, by = if (version == 4) "Nico" else "Ann")}],"nextCursor":null}}""")
            }
        }
        val model = tableModel()
        runBlocking { model.load() }
        model.setCell(model.state.value.pages.rows.single(), "qty", JsonPrimitive(9))
        eventually { model.state.value.notice != null }
        val n = model.state.value.notice!!
        assertEquals(TableRefusal.Conflict, n.refusal)
        assertEquals("Nico", n.by)
        // The row shows the other person's version, never ours.
        assertEquals(4L, model.state.value.pages.rows.single().version)
    }

    @Test
    fun offlineTableWritesRefuse() {
        world.server.ok(tbase, """{"data":${Dx.TABLE_INFO}}""")
        world.server.ok("$tbase/rows", """{"data":{"rows":[${Dx.row("r1", 3, "Bolts", 4)}],"nextCursor":null}}""")
        val model = tableModel()
        runBlocking { model.load() }
        world.offline = true
        model.deleteRow(model.state.value.pages.rows.single())
        assertEquals(listOf(DashNotice.Offline), world.notices.toList())
        assertNull(model.state.value.notice)
    }
}
