// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.dashboards

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.routing.Destination
import sh.liaison.core.routing.Router

/** The dashboards core: time range, links, formats, colours, blocks, filters, tables, client calls, events, routes. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class DashboardsCoreTest {
    // ---- time range ----------------------------------------------------------------------

    @Test
    fun presetsResolveAsTheServerDoes() {
        val t = "2026-11-30"
        fun r(p: TimePreset) = DashboardTime.resolve(TimeRange(p), t)
        assertEquals(DayWindow("2026-11-24", "2026-11-30"), r(TimePreset.LAST_7D))
        assertEquals(DayWindow("2026-11-01", "2026-11-30"), r(TimePreset.LAST_30D))
        assertEquals(DayWindow("2026-11-01", "2026-11-30"), r(TimePreset.MTD))
        assertEquals(DayWindow("2026-10-01", "2026-10-31"), r(TimePreset.LAST_MONTH))
        assertEquals(DayWindow("2026-10-01", "2026-11-30"), r(TimePreset.QTD))
        assertEquals(DayWindow("2026-07-01", "2026-09-30"), r(TimePreset.LAST_QUARTER))
        assertEquals(DayWindow("2026-01-01", "2026-11-30"), r(TimePreset.YTD))
        assertEquals(DayWindow("2025-01-01", "2025-12-31"), r(TimePreset.LAST_YEAR))
        // Across a leap day.
        assertEquals(DayWindow("2024-02-24", "2024-03-01"), DashboardTime.resolve(TimeRange(TimePreset.LAST_7D), "2024-03-01"))
    }

    @Test
    fun compareWindowsFollowTheCalendarOrTheLength() {
        val last7 = DayWindow("2026-11-24", "2026-11-30")
        assertEquals(DayWindow("2026-11-17", "2026-11-23"), DashboardTime.compareWindowOf(TimePreset.LAST_7D, last7, CompareMode.PREVIOUS_PERIOD))
        assertEquals(DayWindow("2025-11-24", "2025-11-30"), DashboardTime.compareWindowOf(TimePreset.LAST_7D, last7, CompareMode.LAST_YEAR))
        // A whole month compares with the whole month before, its last day kept.
        assertEquals(DayWindow("2026-09-01", "2026-09-30"), DashboardTime.compareWindowOf(TimePreset.LAST_MONTH, DayWindow("2026-10-01", "2026-10-31"), CompareMode.PREVIOUS_PERIOD))
        assertNull(DashboardTime.compareWindowOf(TimePreset.LAST_7D, last7, CompareMode.NONE))
    }

    @Test
    fun aLinkCarriesOnlyValidPartsAndRefusesOtherKeys() {
        assertEquals(LinkChoice(TimeRange(TimePreset.LAST_30D), CompareMode.PREVIOUS_PERIOD), DashboardTime.linkChoice("range=last30d&compare=previousPeriod"))
        assertEquals(LinkChoice(TimeRange.custom("2026-11-01", "2026-11-10")), DashboardTime.linkChoice("range=custom&from=2026-11-01&to=2026-11-10"))
        // A bad value opens the dashboard's own for that part.
        assertEquals(LinkChoice(null, CompareMode.NONE), DashboardTime.linkChoice("range=forever&compare=none"))
        assertEquals(LinkChoice(), DashboardTime.linkChoice("range=custom&from=2026-11-10&to=2026-11-01"))
        // As the web: a named preset wins over stray days.
        assertEquals(LinkChoice(TimeRange(TimePreset.LAST_7D)), DashboardTime.linkChoice("range=last7d&from=2026-11-01"))
        // Anything else is refused.
        assertNull(DashboardTime.linkChoice("range=last7d&tab=x"))
        assertNull(DashboardTime.linkChoice("range=last7d&range=ytd"))
        assertNull(DashboardTime.linkChoice("range=%2e%2e"))
    }

    @Test
    fun theOpeningChoiceIsTheLinksThenTheRememberedOne() {
        val saved = RangeChoice(TimeRange(TimePreset.LAST_7D), CompareMode.PREVIOUS_PERIOD)
        assertEquals(saved, DashboardTime.initialChoice(LinkChoice(), saved))
        assertEquals(RangeChoice(TimeRange(TimePreset.YTD), CompareMode.PREVIOUS_PERIOD), DashboardTime.initialChoice(LinkChoice(TimeRange(TimePreset.YTD)), saved))
        assertEquals(RangeChoice.DEFAULT, DashboardTime.initialChoice(LinkChoice(), null))
        assertEquals("range=custom&from=2026-11-01&to=2026-11-02&compare=none", RangeChoice(TimeRange.custom("2026-11-01", "2026-11-02"), CompareMode.NONE).toQuery())
    }

    @Test
    fun deltaIsNullWithoutAComparableFigure() {
        assertEquals(0.25, DashboardTime.deltaOf(15.0, 12.0))
        assertEquals(-0.5, DashboardTime.deltaOf(-15.0, -10.0))
        assertNull(DashboardTime.deltaOf(5.0, 0.0))
        assertNull(DashboardTime.deltaOf(null, 3.0))
    }

    // ---- formats and colours ---------------------------------------------------------------

    @Test
    fun valuesReadAsTheWebFormatsThem() {
        assertEquals(ValueText.Money(12.5, "EUR"), DashboardFormat.value(JsonPrimitive(12.5), ValueFormat.CURRENCY, "EUR"))
        assertEquals(ValueText.Number(12.5), DashboardFormat.value(JsonPrimitive(12.5), ValueFormat.CURRENCY, null))
        assertEquals(ValueText.Percent(0.25), DashboardFormat.value(JsonPrimitive(0.25), ValueFormat.PERCENT))
        assertEquals(ValueText.Number(42.0), DashboardFormat.value(JsonPrimitive("42"), ValueFormat.NUMBER))
        // A source's own text is never coerced, and a year bucket is a label.
        assertEquals(ValueText.Text("N/A"), DashboardFormat.value(JsonPrimitive("N/A"), ValueFormat.NUMBER))
        assertEquals(ValueText.Text("2026"), DashboardFormat.value(JsonPrimitive("2026"), null))
        assertEquals(ValueText.Month(2026, 11), DashboardFormat.value(JsonPrimitive("2026-11"), ValueFormat.DATE))
        assertEquals(ValueText.Quarter(2026, 4), DashboardFormat.value(JsonPrimitive("2026-Q4"), ValueFormat.DATE))
        assertEquals(ValueText.Day(CivilDate(2026, 11, 7)), DashboardFormat.value(JsonPrimitive("2026-11-07"), null))
        assertEquals(ValueText.Instant("2026-11-24 22:47:30.548+00"), DashboardFormat.value(JsonPrimitive("2026-11-24 22:47:30.548+00"), null))
        assertEquals(ValueText.Empty, DashboardFormat.value(JsonNull, ValueFormat.NUMBER))
        assertEquals("Q4 2026", DashboardFormat.quarterLabel(2026, 4, "en-GB"))
        assertEquals("T4 2026", DashboardFormat.quarterLabel(2026, 4, "fr"))
    }

    @Test
    fun coloursClearThreeToOneAndKeepOneSlotPerValue() {
        val surface = DashboardColours.DARK_SURFACE
        val dim = "#202040"
        val fixed = DashboardColours.readableOn(dim, surface)
        assertTrue(DashboardColours.contrastRatio(fixed, surface)!! >= 3.0)
        assertEquals("#6f97e8", DashboardColours.readableOn("#6f97e8", surface))
        assertEquals("var(--x)", DashboardColours.readableOn("var(--x)", surface))
        val scope = ColourScope()
        val slots = (1..8).map { scope.slot("status-$it") }
        assertEquals(8, slots.toSet().size)
        assertEquals(slots[2], scope.slot("status-3"))
        // The web's FNV-1a over UTF-16 units.
        assertEquals(2166136261L, DashboardColours.hashOf(""))
        assertEquals(0xe40c292cL, DashboardColours.hashOf("a"))
    }

    // ---- blocks ----------------------------------------------------------------------------

    private val dashboard = DashboardFixtures.dashboard()
    private fun block(id: String) = dashboard.spec.blocks.first { it.id == id }

    @Test
    fun aMetricCarriesItsComparisonAndTarget() {
        val v = DashboardBlocks.view(block("rev"), DashboardFixtures.data(DashboardFixtures.METRIC))
        val m = assertIs<BlockContent.Metric>(v.content).metric
        assertEquals(15000.0, m.value)
        assertEquals(0.25, m.delta)
        assertEquals(0.75, m.progress)
        assertEquals(ValueFormat.CURRENCY, v.info.format)
        assertEquals("EUR", v.info.currency)
        assertEquals(2, v.info.skippedRows)
        assertEquals(DayWindow("2026-11-24", "2026-11-30"), v.info.window)
    }

    @Test
    fun aChartKeepsItsSeriesComparisonAndTodayStillCounting() {
        val v = DashboardBlocks.view(block("orders"), DashboardFixtures.data(DashboardFixtures.BARS))
        val c = assertIs<BlockContent.Chart>(v.content)
        assertEquals(ChartKind.BAR, c.kind)
        assertTrue(c.stacked)
        assertEquals(2, c.inProgressIndex)
        // Shop's comparison holds no value: it is not drawn.
        assertEquals(listOf("Web", "Shop", "Web"), c.series.map { it.name })
        assertEquals(listOf(false, false, true), c.series.map { it.previous })
        assertEquals(15.0, c.total)
        assertEquals(1.5, c.headline.single().delta)
        assertTrue(v.info.truncated)
        assertEquals(DrillTarget(category = "2026-11-29", series = "Shop"), DashboardBlocks.pick(c, 1, 1))
    }

    @Test
    fun aLoneSeriesIsNotNamedInTheLegendSeveralAre() {
        val lone = DashboardFixtures.BARS
            .replace(""",{"name":"Shop","values":[1,null,4]}""", "")
            .replace(""",{"name":"Shop","values":[null,null,null]}""", "")
            .replace(""""name":"Web"""", """"name":"grand_total_minor"""")
        val one = assertIs<BlockContent.Chart>(DashboardBlocks.view(block("orders"), DashboardFixtures.data(lone)).content)
        assertEquals(listOf("grand_total_minor", "grand_total_minor"), one.series.map { it.name })
        assertFalse(DashboardBlocks.namesSeries(one))
        val two = assertIs<BlockContent.Chart>(DashboardBlocks.view(block("orders"), DashboardFixtures.data(DashboardFixtures.BARS)).content)
        assertTrue(DashboardBlocks.namesSeries(two))
    }

    @Test
    fun barRowsFunnelTableTextAndEditableTable() {
        val pipe = assertIs<BlockContent.BarRows>(DashboardBlocks.view(block("pipe"), DashboardFixtures.data(DashboardFixtures.PIPELINE)).content)
        assertTrue(pipe.pipeline)
        assertEquals("#ff0000", pipe.rows[0].ownColour)
        assertEquals(5.0, pipe.total)
        val funnel = assertIs<BlockContent.Funnel>(DashboardBlocks.view(block("funnel"), DashboardFixtures.data(DashboardFixtures.FUNNEL)).content)
        assertEquals(listOf(null, 0.25, 0.0), funnel.stages.map { it.conversion })
        val table = assertIs<BlockContent.Table>(DashboardBlocks.view(block("top"), DashboardFixtures.data(DashboardFixtures.TABLE)).content)
        assertEquals(RecordLink.Entity("kernel", "company", "c1"), table.links[0])
        assertEquals(DrillTarget(row = 1), DashboardBlocks.pick(table, 1))
        assertIs<BlockContent.Text>(DashboardBlocks.view(block("note"), DashboardFixtures.data(DashboardFixtures.TEXT)).content)
        val editable = assertNotNull(DashboardBlocks.editableTableOf(block("stock")))
        assertEquals(DashboardFixtures.TABLE_ID, editable.tableId)
        assertEquals(30, editable.staleAfterDays)
        assertNull(DashboardBlocks.editableTableOf(block("top")))
    }

    @Test
    fun oneBlockFailureIsItsOwnAndOwnPeriodsAreRead() {
        val failed = DashboardBlocks.view(block("spend"), DashboardFixtures.data(DashboardFixtures.NO_ACCESS))
        assertEquals(BlockFailure.NO_ACCESS, failed.failure)
        assertEquals("kernel.dashboards.blockNoAccess", failed.failure!!.textKey)
        assertEquals(BlockFailure.SOURCE_ERROR, BlockFailure.of("something_new"))
        val own = DashboardBlocks.view(block("spend"), DashboardFixtures.data(DashboardFixtures.OWN_PERIOD))
        assertEquals(OwnPeriod("2026-11-01", "2026-11-30"), own.info.ownPeriod)
        assertFalse(DashboardBlocks.followsRange(block("spend"), dashboard.blockTimeRange))
        assertTrue(DashboardBlocks.followsRange(block("rev"), dashboard.blockTimeRange))
    }

    // ---- filters ---------------------------------------------------------------------------

    @Test
    fun filtersSendOnlyChosenValuesAndResetToDefaults() {
        val f = FilterState.of(dashboard.spec.filters, dashboard.filters.values, dashboard.defaultFilters)
        assertEquals(mapOf("region" to listOf("EU")), f.request)
        assertTrue(f.changed)
        val g = f.set("region", listOf("US", "EU")).toggle("tags", "a").toggle("tags", "b").toggle("tags", "a")
        assertEquals(listOf("US"), g.of("region"))
        assertEquals(listOf("b"), g.of("tags"))
        val r = g.reset()
        assertEquals(emptyMap(), r.request)
        assertFalse(r.changed)
        assertEquals(50, f.set("tags", (1..80).map { "v$it" }).of("tags").size)
    }

    // ---- tables ----------------------------------------------------------------------------

    @Test
    fun computedAndViewOnlyCellsAreLockedAndSayWhy() {
        val t = DashboardFixtures.table()
        fun col(k: String) = t.columns.first { it.key == k }
        assertNull(TableCells.lock(t, col("qty")))
        assertEquals(CellLock.FORMULA, TableCells.lock(t, col("total")))
        assertEquals(CellLock.LOOKUP, TableCells.lock(t, col("live")))
        val viewer = t.copy(myRole = sh.liaison.core.contract.ListDashboardTablesDataTablesItemMyRole.VIEWER)
        assertEquals(CellLock.VIEW_ONLY, TableCells.lock(viewer, col("qty")))
        assertFalse(TableCells.canEdit(viewer))
        assertEquals(listOf("item", "qty", "price", "due", "state", "tags", "ok", "who"), TableCells.addFormColumns(t.columns).map { it.key })
    }

    @Test
    fun inputsBecomeTheirColumnsValues() {
        val t = DashboardFixtures.table()
        fun col(k: String) = t.columns.first { it.key == k }
        assertEquals(ParsedCell.Ok(JsonPrimitive(1234.5)), TableCells.parse(col("qty"), CellInput.Text(" 1 234,5 ")))
        assertEquals(ParsedCell.NotANumber, TableCells.parse(col("qty"), CellInput.Text("ten")))
        assertEquals(ParsedCell.Required, TableCells.parse(col("item"), CellInput.Text("  ")))
        assertEquals(ParsedCell.Ok(JsonNull), TableCells.parse(col("qty"), CellInput.Clear))
        assertEquals(ParsedCell.Ok(JsonPrimitive("2026-12-01")), TableCells.parse(col("due"), CellInput.Text("2026-12-01")))
        assertEquals(ParsedCell.Ok(JsonPrimitive(false)), TableCells.parse(col("ok"), CellInput.Check(false)))
        val many = assertIs<ParsedCell.Ok>(TableCells.parse(col("tags"), CellInput.Many(listOf("a", "b"))))
        assertEquals(2, many.value.jsonArray.size)
        assertTrue(TableCells.unchanged(JsonPrimitive(3), JsonPrimitive(3.0)))
        assertTrue(TableCells.unchanged(null, JsonNull))
        val months = kotlinx.serialization.json.JsonObject(mapOf("2026-10" to JsonPrimitive(1)))
        assertEquals(setOf("2026-10", "2026-11"), TableCells.withMonth(months, "2026-11", 4.0).jsonObject.keys)
        assertEquals(emptySet(), TableCells.withMonth(months, "2026-10", null).jsonObject.keys)
    }

    @Test
    fun cellsReadByTheirType() {
        val t = DashboardFixtures.table()
        val row = DashboardFixtures.tableRow("r1", 3, "Bolts", 4)
        fun d(k: String) = TableCells.display(t.columns.first { it.key == k }, row.cells[k])
        assertEquals(CellDisplay.Value(ValueText.Money(2.5, "EUR")), d("price"))
        assertEquals(CellDisplay.Value(ValueText.Day(CivilDate(2026, 12, 3))), d("due"))
        assertEquals(CellDisplay.Check(true), d("ok"))
        assertEquals(CellDisplay.Choices(listOf("a")), d("tags"))
        assertEquals(CellDisplay.Person("u1"), d("who"))
        assertEquals("Bolts", TableCells.rowLabel(t.columns, row.cells))
        assertTrue(TableCells.isStale(0L, 31L * 86_400_000L, 30))
        assertFalse(TableCells.isStale(0L, 29L * 86_400_000L, 30))
    }

    @Test
    fun pagesFollowCursorsAndWritesReplaceInPlace() {
        val t = DashboardFixtures.table()
        var p = TablePages().loaded(listOf(DashboardFixtures.tableRow("r1", 1, "A", 1), DashboardFixtures.tableRow("r2", 1, "B", 2)), "c2")
        assertEquals(1, p.page)
        assertTrue(p.hasNext)
        p = p.next()
        assertEquals(2, p.page)
        assertEquals("c2", p.cursor)
        p = p.previous()
        assertEquals(1, p.page)
        assertNull(p.cursor)
        p = p.loaded(listOf(DashboardFixtures.tableRow("r1", 1, "A", 1)), null)
        val written = sh.liaison.core.contract.UndoDashboardTableChangeData(
            id = "r1", cells = mapOf("item" to JsonPrimitive("A2"), "qty" to JsonPrimitive(9)), version = 2,
            updatedAt = "2026-11-30T10:00:00Z", updatedBy = p.rows[0].updatedBy,
        )
        p = p.written(written, t.columns)
        assertEquals(2, p.rows[0].version)
        // The formula's cell, which a write never answers, is kept until the page is read again.
        assertEquals(JsonPrimitive(2.5), p.rows[0].cells["total"])
        p = p.written(sh.liaison.core.contract.UndoDashboardTableChangeData(id = "r1", deleted = true), t.columns)
        assertTrue(p.rows.isEmpty())
        assertEquals(1, p.search("x").page)
        assertTrue(p.sortBy("qty").sortBy("qty").descending)
    }

    // ---- client ----------------------------------------------------------------------------

    @Test
    fun openReadsTheRememberedRangeAndALinkWins() = runTest {
        val server = FakeServer { json(DashboardFixtures.DASHBOARD) }
        val client = DashboardsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val open = client.open(DashboardFixtures.DASHBOARD_ID)
        assertEquals(RangeChoice(TimeRange(TimePreset.LAST_7D), CompareMode.PREVIOUS_PERIOD), open.choice)
        assertEquals(RangeChoice(TimeRange(TimePreset.LAST_30D), CompareMode.LAST_YEAR), open.defaultChoice)
        assertTrue(open.rangeChanged)
        val linked = client.open(DashboardFixtures.DASHBOARD_ID, DashboardTime.linkChoice("range=ytd")!!)
        assertEquals(RangeChoice(TimeRange(TimePreset.YTD), CompareMode.PREVIOUS_PERIOD), linked.choice)
    }

    @Test
    fun blockReadsCarryRangeAndFilters() = runTest {
        val server = FakeServer { json("""{"data":${DashboardFixtures.METRIC}}""") }
        val client = DashboardsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val f = FilterState.of(dashboard.spec.filters, mapOf("tags" to listOf("a", "b"), "region" to listOf("EU")), emptyMap())
        val choice = RangeChoice(TimeRange.custom("2026-11-01", "2026-11-10"), CompareMode.NONE)
        client.blockData(dashboard, block("rev"), choice, f, refresh = true)
        val url = server.seen.single().data.url
        assertEquals("/api/dashboards/${DashboardFixtures.DASHBOARD_ID}/blocks/rev/data", url.encodedPath)
        assertEquals("custom", url.parameters["range"])
        assertEquals("2026-11-01", url.parameters["from"])
        assertEquals("none", url.parameters["compare"])
        assertEquals("1", url.parameters["refresh"])
        assertEquals(listOf("a", "b"), url.parameters.getAll("f.tags"))
        assertEquals(listOf("EU"), url.parameters.getAll("f.region"))
    }

    @Test
    fun drillPagesByOffsetAndViewerStateIsSetStyle() = runTest {
        val server = FakeServer { seen ->
            when {
                seen.path.endsWith("/rows") -> json(
                    """{"data":{"blockId":"top","columns":[{"field":"name","label":"Name"}],"rows":[{"name":"Acme"}],
                        "links":[{"kind":"path","href":"/contacts/c1"}],"total":51,"offset":50,"limit":50,"nextOffset":null}}""",
                )
                seen.path.endsWith("/viewer-state") && seen.data.method.value == "DELETE" -> json("""{"data":{"cleared":true}}""")
                seen.path.endsWith("/viewer-state") -> json("""{"data":{"timeRange":{"preset":"ytd"},"compare":"none","filters":{"region":["EU"]}}}""")
                else -> error(HttpStatusCode.NotFound, "NOT_FOUND")
            }
        }
        val client = DashboardsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val f = FilterState.of(dashboard.spec.filters, mapOf("region" to listOf("EU")), emptyMap())
        val page = client.drill(DashboardFixtures.DASHBOARD_ID, "top", DrillTarget(row = 0), RangeChoice.DEFAULT, f, offset = 50)
        assertEquals(Triple(51L, 51L, 51L), page.range)
        assertTrue(page.hasPrevious)
        assertEquals(RecordLink.Path("/contacts/c1"), page.links[0])
        assertEquals("0", server.seen[0].data.url.parameters["row"])
        assertEquals("50", server.seen[0].data.url.parameters["offset"])
        client.remember(DashboardFixtures.DASHBOARD_ID, RangeChoice(TimeRange(TimePreset.YTD), CompareMode.NONE), f)
        val body = server.seen[1].json
        assertEquals("ytd", body["timeRange"]!!.jsonObject["preset"]!!.jsonPrimitive.content)
        // Every filter is named: the server replaces the whole map.
        assertEquals(setOf("region", "tags"), body["filters"]!!.jsonObject.keys)
        // Back to the default: a 404 is done.
        client.forget(DashboardFixtures.DASHBOARD_ID)
    }

    @Test
    fun aRowWriteRetriedAfterALostAnswerReusesItsKey() = runTest {
        var calls = 0
        val server = FakeServer { seen ->
            calls++
            if (calls == 1) error(HttpStatusCode.BadGateway, null)
            else json("""{"data":{"rows":[{"id":"r1","cells":{"qty":5},"version":4,"updatedAt":"2026-11-30T10:00:00Z","updatedBy":{"type":"user","id":"u1","label":"Ann"}}]}}""")
        }
        val client = DashboardsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val keys = RequestKeys()
        val row = DashboardFixtures.tableRow("r1", 3, "Bolts", 4)
        val action = "cell:r1:qty"
        val k1 = keys.key(action, "5")
        val first = runCatching { client.setCell(DashboardFixtures.TABLE_ID, row, "qty", JsonPrimitive(5), k1) }
        assertTrue(first.isFailure)
        keys.failed(action, first.exceptionOrNull()!!)
        val k2 = keys.key(action, "5")
        assertEquals(k1, k2)
        val out = client.setCell(DashboardFixtures.TABLE_ID, row, "qty", JsonPrimitive(5), k2)
        assertEquals(4, out.version)
        val sent = server.seen.last()
        assertEquals(k1, sent.header("Idempotency-Key"))
        val op = sent.json["ops"]!!.jsonArray[0].jsonObject
        assertEquals("update", op["op"]!!.jsonPrimitive.content)
        assertEquals(3, op["ifVersion"]!!.jsonPrimitive.content.toInt())
    }

    @Test
    fun refusalsAreClassified() {
        fun http(status: Int, code: String?) = sh.liaison.core.api.ApiError.Http(status, code, "msg", null)
        assertEquals(TableRefusal.Conflict, TableRefusal.of(http(409, "version_conflict")))
        assertEquals(TableRefusal.Forbidden, TableRefusal.of(http(403, "forbidden")))
        assertEquals(TableRefusal.NotFound, TableRefusal.of(http(404, "not_found")))
        assertIs<TableRefusal.Limit>(TableRefusal.of(http(422, "limit")))
        assertIs<TableRefusal.InvalidCell>(TableRefusal.of(http(400, "invalid_cell")))
        assertEquals(TableRefusal.Failed, TableRefusal.of(http(502, null)))
    }

    @Test
    fun indexSplitsYoursFromTheTeams() {
        fun d(id: String, owner: String?, title: String) = sh.liaison.core.contract.ListDashboardsDataItem(
            blockCount = 3, id = id, orgAccess = sh.liaison.core.contract.ListCompaniesDataItemOrgAccess.VIEWER, ownerName = "Ann", ownerUserId = owner,
            shared = true, title = title, updatedAt = "2026-11-30T09:00:00Z", version = 1, visibility = sh.liaison.core.contract.CreateSkillRequestVisibility.entries.first(),
        )
        val idx = DashboardsIndex.of(listOf(d("a", "me", "Sales"), d("b", "u2", "Ops")), listOf(DashboardFixtures.table()), "me")
        assertEquals(listOf("a"), idx.yours.map { it.id })
        assertEquals(listOf("b"), idx.team.map { it.id })
        assertEquals(listOf("b"), idx.filtered("ops").team.map { it.id })
        assertTrue(idx.filtered("zzz").isEmpty)
    }

    // ---- events and links ------------------------------------------------------------------

    @Test
    fun realtimeFramesNameWhatToReadAgain() {
        fun ev(entity: String, data: String, entityId: String? = null) = RealtimeEvent.Event(
            1,
            WsServerFrameEventPayload(
                action = "updated", app = "kernel", data = kotlinx.serialization.json.Json.parseToJsonElement(data), entity = entity, entityId = entityId,
            ),
        )
        val d = DashboardChange.of(ev("dashboard", "{}", "d1"))!!
        assertTrue(d.concernsDashboard("d1") && d.concernsIndex)
        val r = DashboardChange.of(ev("dashboard_table_row", """{"tableId":"t1","rowId":"r1"}""", "r1"))!!
        assertTrue(r.concernsTable("t1"))
        assertFalse(r.concernsIndex)
        assertNull(DashboardChange.of(ev("project", "{}", "p1")))
    }

    @Test
    fun dashboardLinksRouteColdWithTheirBackStack() {
        assertEquals(Destination.Dashboards, Router.parseWebPath("/dashboards"))
        assertEquals(Destination.Dashboard("d1", "range=last30d&compare=previousPeriod"), Router.parseWebPath("/dashboard/d1?range=last30d&compare=previousPeriod"))
        assertEquals(Destination.Dashboard("d1", null), Router.parseWebPath("/dashboard/d1?range=bogus"))
        assertNull(Router.parseWebPath("/dashboard/d1?tab=x"))
        assertNull(Router.parseWebPath("/dashboard/d1/x"))
        assertEquals(Destination.DashboardTable("t1"), Router.parseWebPath("/dashboard-table/t1"))
        assertNull(Router.parseWebPath("/dashboard-table/t1?x=1"))
        assertEquals(Destination.Dashboard("d1"), Router.parseCustomScheme("liaison://attention/kernel/dashboard/d1"))
        assertEquals(Destination.DashboardTable("t1"), Router.parseCustomScheme("liaison://attention/kernel/dashboard_table/t1"))
        assertEquals(listOf(Destination.Work, Destination.Dashboards, Destination.Dashboard("d1")), Router.backStackFor(Destination.Dashboard("d1")))
        assertEquals(listOf(Destination.Work, Destination.Dashboards), Router.backStackFor(Destination.Dashboards))
        val ctx = sh.liaison.core.routing.RouterContext(currentServer = sh.liaison.core.server.ServerOrigin.parse("https://acme.liaison.sh"), signedInServers = emptySet())
        val warm = assertIs<sh.liaison.core.routing.RouteResult.Open>(Router.route("https://acme.liaison.sh/dashboard/d1?range=ytd", ctx))
        assertEquals(Destination.Dashboard("d1", "range=ytd"), warm.destination)
        assertEquals(LinkChoice(TimeRange(TimePreset.YTD)), SwiftDashboards.linkChoice(warm.destination.let { (it as Destination.Dashboard).rangeQuery }))
    }

    @Test
    fun swiftAccessorsReadCellsChangesAndRowsOneAtATime() {
        val t = DashboardFixtures.table()
        val row = DashboardFixtures.tableRow("r1", 1, "Bolts", 40)
        assertEquals("[\"a\"]", SwiftDashboards.jsonText(SwiftDashboards.cellOf(row, "tags")))
        assertEquals("Bolts", SwiftDashboards.rowLabel(t.columns, row))
        assertTrue(SwiftDashboards.rowMatches(row, "BOLT"))
        val edited = SwiftDashboards.rowWith(row, "qty", JsonPrimitive(41), 2, "2026-11-30T10:00:00Z")
        assertEquals(JsonPrimitive(41), edited.cells["qty"])
        assertEquals(2, edited.version)
        val restored = SwiftDashboards.rowWithAll(edited, "{\"qty\":40}", 3)
        assertEquals(JsonPrimitive(40), restored.cells["qty"])
        assertEquals(row.cells.keys, SwiftDashboards.parseJson(SwiftDashboards.cellsJson(row)).jsonObject.keys)
        val page = SwiftDashboards.drillOf(DashboardFixtures.data(DashboardFixtures.TABLE), 0)
        assertEquals(2, SwiftDashboards.drillRowCount(page))
        assertEquals(ValueText.Text("Acme"), SwiftDashboards.drillValue(page, 0, "name", null))
        val table = assertIs<BlockContent.Table>(DashboardBlocks.view(DashboardFixtures.dashboard().spec.blocks.first { it.id == "top" }, DashboardFixtures.data(DashboardFixtures.TABLE)).content)
        assertEquals(2, SwiftDashboards.rowCount(table))
        assertEquals(ValueText.Number(800.0), SwiftDashboards.tableValue(table, 1, "total", ValueFormat.NUMBER, null))
    }

    // ---- tablet grid ---------------------------------------------------------------------

    private fun sized(vararg widths: Int?): List<sh.liaison.core.contract.CreateDashboardDataSpecBlocksItem> = widths.mapIndexed { i, w ->
        val width = if (w == null) "" else ""","width":$w"""
        sh.liaison.core.contract.ContractJson.decodeFromString(
            sh.liaison.core.contract.CreateDashboardDataSpecBlocksItem.serializer(),
            """{"id":"b$i","type":"metric","title":"B$i"$width}""",
        )
    }

    private fun shape(rows: List<List<GridCell>>) = rows.map { r -> r.map { "${it.block.id}:${it.span}" } }

    @Test
    fun gridColumnsFollowTheWebContainerQueries() {
        assertEquals(1, DashboardBlocks.gridColumns(500.0))
        assertEquals(1, DashboardBlocks.gridColumns(671.0))
        assertEquals(2, DashboardBlocks.gridColumns(672.0))
        assertEquals(2, DashboardBlocks.gridColumns(1023.0))
        assertEquals(3, DashboardBlocks.gridColumns(1024.0))
    }

    @Test
    fun wideBlocksSpanTheirColumnsAndStartARowWhenTheyDoNotFit() {
        // Two metrics, then "Invoiced by week" (width 2): the metrics share a row, the wide block takes the next whole row.
        assertEquals(listOf(listOf("b0:1", "b1:1"), listOf("b2:2"), listOf("b3:1")), shape(DashboardBlocks.gridRows(sized(1, null, 2, 1), 2)))
        // One metric then a wide block: the wide block cannot sit beside it, so it starts the next row (as on the web).
        assertEquals(listOf(listOf("b0:1"), listOf("b1:2"), listOf("b2:1", "b3:1")), shape(DashboardBlocks.gridRows(sized(1, 2, 1, 1), 2)))
        // Width 3 spans two of two columns, three of three; a wide block beside a narrow one on three columns.
        assertEquals(listOf(listOf("b0:2"), listOf("b1:1", "b2:1")), shape(DashboardBlocks.gridRows(sized(3, 1, 1), 2)))
        assertEquals(listOf(listOf("b0:3"), listOf("b1:2", "b2:1")), shape(DashboardBlocks.gridRows(sized(3, 2, 1), 3)))
        // One column: every block on its own row, spec order; out-of-range widths clamp to 1..3.
        assertEquals(listOf(listOf("b0:1"), listOf("b1:1")), shape(DashboardBlocks.gridRows(sized(2, 3), 1)))
        assertEquals(listOf(listOf("b0:1", "b1:3")), shape(DashboardBlocks.gridRows(sized(0, 9), 4)))
    }
}

