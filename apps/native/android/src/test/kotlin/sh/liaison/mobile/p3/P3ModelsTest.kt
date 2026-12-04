// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.p3

import io.ktor.http.HttpStatusCode
import java.io.File
import java.nio.file.Files
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.contract.ListNodeSessionEventsDataEventsItem
import sh.liaison.core.contract.SearchPageDataItem
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.routing.Destination
import sh.liaison.mobile.SERVER
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.app.AttentionDecision
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.assist.AudioCapture
import sh.liaison.mobile.assist.DictationController
import sh.liaison.mobile.assist.DictationError
import sh.liaison.mobile.assist.DictationState
import sh.liaison.mobile.assist.Proofreader
import sh.liaison.mobile.bugreport.Attachment
import sh.liaison.mobile.bugreport.AttachRefusal
import sh.liaison.mobile.bugreport.BugReportModel
import sh.liaison.mobile.bugreport.DeviceDetails
import sh.liaison.mobile.bugreport.RecentLogs
import sh.liaison.mobile.bugreport.ReportOutcome
import sh.liaison.mobile.eventually
import sh.liaison.mobile.home.HomeModel
import sh.liaison.mobile.home.HomeNotice
import sh.liaison.mobile.home.HomeSections
import sh.liaison.mobile.home.HomeSlice
import sh.liaison.mobile.json
import sh.liaison.mobile.search.RecentSearches
import sh.liaison.mobile.search.SearchModel
import sh.liaison.mobile.search.SearchResults
import sh.liaison.mobile.sessions.SessionRow
import sh.liaison.mobile.sessions.Transcript
import sh.liaison.mobile.sessions.TranscriptItem
import sh.liaison.mobile.sessions.WaitingReason
import sh.liaison.mobile.signInWithPassword

/** Home, Search, Sessions, dictation and bug reports against the real core and a MockEngine server. */
class P3ModelsTest {
    private val worlds = mutableListOf<TestWorld>()
    private val temp = mutableListOf<File>()

    @After
    fun tearDown() {
        worlds.forEach { it.close() }
        temp.forEach { it.deleteRecursively() }
    }

    private fun signedIn(setup: (TestWorld) -> Unit = {}): Pair<TestWorld, WorkspaceModel> {
        val w = TestWorld().also { worlds += it }
        setup(w)
        w.signInWithPassword()
        return w to w.app.workspace.value!!
    }

    private fun row(id: String, kind: String = "x", app: String = "tickets", urgency: Double = 10.0, decision: AttentionDecision? = null, entity: String = "ticket") =
        AttentionRow(id, "row $id", app, "2026-11-28T09:00:00Z", Destination.Home, kind, entity, "e-$id", urgency, decision)

    // ---- Home ------------------------------------------------------------------------------

    @Test
    fun sectionsPutDecisionsAndUrgentAlertsInNeedsYouAndQueueTheRestByApp() {
        val s = HomeSections.of(
            listOf(
                row("ap", kind = "approval_pending", app = "kernel", entity = "approval_request", decision = AttentionDecision("ap1", "h1")),
                row("m", kind = "mention", app = "kernel", urgency = 30.0),
                row("hot", urgency = 80.0),
                row("t1", urgency = 20.0),
                row("t2", app = "mail", urgency = 40.0),
                row("r", kind = "routine_failed", app = "kernel"),
            ),
        )
        assertEquals(listOf("ap"), s.decisions.map { it.id })
        assertEquals(listOf("hot"), s.alerts.map { it.id })
        assertEquals(listOf("m"), s.mentions.map { it.id })
        assertEquals(listOf("mail", "tickets"), s.queues.map { it.app })
        assertEquals(listOf("r"), s.agents.map { it.id })
        assertEquals("the badge count: decisions and alerts", 2, s.needsCount)
        assertFalse("Mark all as read never reads a decision", s.readable(null).any(HomeSections::isDecision))
        assertEquals(listOf("hot"), s.readable(HomeSlice.NEEDS_YOU).map { it.id })
    }

    @Test
    fun markAllAsReadReadsTheSliceInOneRequestAndUndoRestoresIt() {
        val bodies = mutableListOf<String>()
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/attention-items/mark-read-bulk"] = { req ->
                bodies += world.server.bodyOf(req)
                json("""{"data":{"eventIds":["ev1","ev2"],"marked":1}}""")
            }
            world.server.routes["/api/attention-items/mark-unread"] = { req ->
                bodies += world.server.bodyOf(req)
                json("""{"data":{"restored":1}}""")
            }
        }
        eventually(message = "feed") { ws.home.value.items?.size == 2 }
        val home = ws.homeFeed
        w.onModel { home.markAllRead(ws.home.value.items!!) }
        eventually(message = "marked") { home.ui.value.notice?.kind == HomeNotice.Kind.MARKED }
        val marked = Json.parseToJsonElement(bodies.first()).jsonObject["items"]!!.jsonArray
        assertEquals("only the mention, never the approval", listOf("t1"), marked.map { it.jsonObject["entityId"]!!.jsonPrimitive.content })
        assertEquals(1, home.ui.value.notice!!.decisionsLeft)
        assertTrue("the read row leaves the feed at once", "a1" in home.ui.value.hidden)
        w.onModel { home.undo() }
        eventually(message = "undo sent") { bodies.size == 2 }
        assertTrue(bodies[1].contains("ev1") && bodies[1].contains("ev2"))
        eventually(message = "rows back") { home.ui.value.hidden.isEmpty() }
    }

    @Test
    fun theUndoWindowIsEightSeconds() = assertEquals(8_000L, HomeModel.UNDO_WINDOW_MS)

    @Test
    fun anApprovalIsDecidedWithThePayloadHashTheFeedGave() {
        val bodies = mutableListOf<String>()
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/approvals/ap1/decide"] = { req ->
                bodies += world.server.bodyOf(req)
                json("""{"data":{"status":"approved"}}""")
            }
        }
        val approval = row("a2", kind = "approval", app = "kernel", entity = "approval_request", decision = AttentionDecision("ap1", "hash-shown"))
        w.onModel { ws.homeFeed.decide(approval, approve = true) }
        eventually(message = "decided") { bodies.isNotEmpty() }
        assertTrue(bodies.single(), bodies.single().contains("\"payloadHash\":\"hash-shown\""))
        val noHash = row("a3", kind = "approval", app = "kernel", entity = "approval_request", decision = AttentionDecision("ap9", null))
        w.onModel { ws.homeFeed.decide(noHash, approve = true) }
        Thread.sleep(200)
        assertEquals("never approved without the hash the card showed", 1, bodies.size)
    }

    @Test
    fun attentionFramesRefetchTheFeedEvenWithACache() {
        val event = RealtimeEvent.Event(1, WsServerFrameEventPayload(action = "create", app = "tickets", entity = "attention_item"))
        assertTrue(HomeModel.touchesAttention(event))
        assertTrue(HomeModel.touchesAttention(RealtimeEvent.ResyncRequired))
        assertFalse(HomeModel.touchesAttention(RealtimeEvent.Event(1, WsServerFrameEventPayload(action = "update", app = "calendar", entity = "event"))))
        val (w, ws) = signedIn()
        eventually(message = "feed") { ws.home.value.items != null }
        val before = w.server.seen.count { it == "/api/attention-items" }
        w.onModel { ws.onRealtime(event) }
        eventually(message = "refetched") { w.server.seen.count { it == "/api/attention-items" } > before }
    }

    // ---- Search ----------------------------------------------------------------------------

    @Test
    fun aSlowAnswerToAnOlderQueryNeverReplacesTheNewerOne() {
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/search/page"] = { req ->
                val q = req.url.parameters["q"]
                if (q == "old") Thread.sleep(400)
                json("""{"data":[{"app":"kernel","entity_type":"thread","id":"$q-1","title":"$q"}],"meta":{"externalCursors":{},"limit":20,"offset":0,"total":1}}""")
            }
        }
        val model = ws.search
        w.onModel { model.submit("old") }
        Thread.sleep(100)
        w.onModel { model.submit("new") }
        val end = System.currentTimeMillis() + 5_000
        while ((model.state.value.results as? SearchResults.Page)?.hits?.firstOrNull()?.id != "new-1") {
            if (System.currentTimeMillis() > end) throw AssertionError("no new results: ${model.state.value}")
            Thread.sleep(10)
        }
        Thread.sleep(600)
        assertEquals("new-1", (model.state.value.results as SearchResults.Page).hits.single().id)
    }

    @Test
    fun anUnavailableIndexSaysSoAndIsNeverNoResults() {
        val (w, ws) = signedIn { it.server.fail("/api/search/page", HttpStatusCode.ServiceUnavailable, "SEARCH_UNAVAILABLE") }
        w.onModel { ws.search.submit("returns") }
        eventually(message = "unavailable") { ws.search.state.value.results == SearchResults.Unavailable }
    }

    @Test
    fun recentSearchesAreKeptPerServerAndUserAndClearedOnSignOut() {
        val (w, ws) = signedIn { it.server.ok("/api/search/page", """{"data":[],"meta":{"externalCursors":{},"limit":20,"offset":0,"total":0}}""") }
        w.onModel { ws.search.submit("refund 1042") }
        eventually(message = "kept") { ws.search.state.value.recent == listOf("refund 1042") }
        assertEquals("another user on this server has none", emptyList<String>(), RecentSearches(w.store, SERVER) { "u2" }.list())
        w.onModel { ws.forget() }
        assertEquals(emptyList<String>(), RecentSearches(w.store, SERVER) { "u1" }.list())
    }

    @Test
    fun aMessageHitOpensItsConversationAndRepliesScreen() {
        val hit = SearchModel.hitOf(SearchPageDataItem(app = "kernel", entity_type = "message", entity_id = "m9", id = "t1:m9", thread_id = "t1", replyRootId = "m1"))
        assertEquals(Destination.Thread("t1", replyRootId = "m1", focusMessageId = "m9"), hit.destination)
        val chips = SearchModel.chipsOf(listOf(hit, hit.copy(id = "p", app = "projects", entityType = "project")), null, null) { if (it == "projects" || it == "project") "Projects" else it }
        assertEquals("an app chip that reads like a type chip is left out", listOf("kernel"), chips.apps)
    }

    @Test
    fun aRecordHitOpensItsOwnScreenAndAnUnknownOneStaysElsewhere() {
        // P8 walk: a ticket hit opened "coming version" though the app has a ticket screen.
        fun dest(app: String, type: String, id: String) = SearchModel.hitOf(SearchPageDataItem(app = app, entity_type = type, entity_id = id, id = id)).destination
        assertEquals(Destination.Ticket("t42"), dest("tickets", "ticket", "t42"))
        assertEquals(Destination.KnowledgeDocument("k1"), dest("knowledge", "document", "k1"))
        assertEquals(Destination.AttentionEntity("social", "finding", "f1"), dest("social", "finding", "f1"))
    }

    // ---- Sessions --------------------------------------------------------------------------

    private fun ev(seq: Long, type: String, payload: String) =
        ListNodeSessionEventsDataEventsItem(at = "2026-11-28T09:00:00Z", payload = Json.parseToJsonElement(payload), receivedAt = "2026-11-28T09:00:00Z", seq = seq, type = type)

    @Test
    fun theTranscriptKeepsEachEventOnceInOrderAndFoldsResultsAndDecisions() {
        val t = Transcript("/Users/ada/src/shop")
        t.apply(ev(3, "tool_result", """{"id":"c1","output":"ok"}"""))
        t.apply(ev(2, "tool_call", """{"id":"c1","name":"Bash","input":{"command":"ls /Users/ada/src/shop/app"}}"""))
        t.apply(ev(1, "assistant_text", """{"text":"Looking"}"""))
        t.apply(ev(2, "tool_call", """{"id":"c1","name":"Bash","input":{"command":"again"}}"""))
        t.apply(ev(4, "permission_request", """{"requestId":"r1","tool":"Write","input":{"file_path":"/Users/ada/src/shop/a.ts"}}"""))
        assertEquals(listOf(1L, 2L, 4L), t.items().map { it.seq })
        val tool = t.items()[1] as TranscriptItem.Tool
        assertEquals("ls app", tool.argument)
        assertEquals("ok", tool.result)
        assertEquals("a.ts", (t.items()[2] as TranscriptItem.Request).argument)
        assertEquals("r1", t.oldestPending()!!.requestId)
        t.apply(ev(5, "decision", """{"requestId":"r1","outcome":"allowed"}"""))
        assertNull("answered on another device: the card closes", t.oldestPending())
        assertEquals("~/x", t.shown("/home/bob/x"))
    }

    @Test
    fun aWaitingRowSaysWhyItWaits() {
        assertEquals(WaitingReason.Permission("Bash"), WaitingReason.of("permission: Bash"))
        assertEquals(WaitingReason.Plan, WaitingReason.of("plan"))
        assertEquals(WaitingReason.Question, WaitingReason.of(null))
        assertTrue(SessionRow("s", "t", "done", null, "m", null, "2026-11-28T09:00:00Z", null, null).ended)
    }

    @Test
    fun stopIsSentOnceWhileItIsOnItsWay() {
        val stops = mutableListOf<String>()
        val session = """{"data":{"agentId":"a","autonomy":"guided","configKind":"x","createdAt":"2026-11-28T09:00:00Z","following":false,"id":"s1","lastSeq":0,"level":"standard","model":"opus","muted":false,"ownerUserId":"u1","pendingCount":0,"prompt":"p","pushed":false,"source":"chat","state":"running","status":"running","title":"Fix the test","tokensCacheRead":0,"tokensCacheWrite1h":0,"tokensCacheWrite5m":0,"tokensIn":0,"tokensOut":0,"updatedAt":"2026-11-28T09:00:00Z"}}"""
        val (w, ws) = signedIn { world ->
            world.server.ok("/api/me/node-sessions/s1", session)
            world.server.ok("/api/me/node-sessions/s1/events", """{"data":{"events":[],"lastSeq":0}}""")
            world.server.routes["/api/me/node-sessions/s1/commands"] = { req ->
                stops += world.server.bodyOf(req)
                Thread.sleep(150)
                json("""{"data":{"commandId":"c","seq":1}}""")
            }
        }
        val model = ws.session("s1")
        w.onModel { model.open() }
        eventually(message = "open") { model.state.value.session != null && !model.state.value.loading }
        w.onModel {
            model.stop()
            model.stop()
        }
        eventually(message = "stop sent") { stops.isNotEmpty() && !model.state.value.stopping }
        assertEquals(1, stops.size)
        assertTrue(stops.single().contains("\"type\":\"stop\""))
    }

    // ---- Dictation -------------------------------------------------------------------------

    private class FakeCapture(private val loud: Boolean = true) : AudioCapture {
        var file: File? = null
        var released = 0
        @Volatile var starts = 0

        override fun start(file: File) {
            this.file = file
            starts++
            file.writeBytes(byteArrayOf(1, 2, 3, 4))
        }

        override fun level(): Float = if (loud) 0.5f else 0f

        override fun stop() {
            released++
        }

        override fun cancel() {
            released++
            file?.delete()
        }
    }

    private fun tempDir(): File = Files.createTempDirectory("dictation").toFile().also { temp += it }

    @Test
    fun aLongTakeIsCutTranscribedInOrderCleanedOnceAndNoAudioIsLeft() {
        val uploads = mutableListOf<String>()
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/assist/transcribe"] = { req ->
                uploads += req.url.parameters["clean"].toString()
                json("""{"data":{"raw":"part${uploads.size}","cleaned":"part${uploads.size}","model":"m","cleanModel":null,"durationSeconds":1}}""")
            }
            world.server.ok("/api/assist/capabilities", """{"data":{"dictation":true,"autoClean":true}}""")
            world.server.ok("/api/assist/clean-dictation", """{"data":{"cleaned":"Part one, part two.","cleanModel":"m"}}""")
        }
        val dir = tempDir()
        val capture = FakeCapture()
        val d = DictationController(ws.connection.api, w.scope, { capture }, dir, segmentMs = 200, tickMs = 20)
        var inserted: String? = null
        w.onModel { d.start { inserted = it } }
        // A long take is one cut at least: the controller counts its own ticks, which a loaded
        // machine slows, so the test waits for the third segment to open rather than a wall time.
        eventually(message = "the take was cut twice") { capture.starts >= 3 }
        w.onModel { d.stop() }
        eventually(message = "inserted") { inserted != null }
        assertEquals("Part one, part two.", inserted)
        assertTrue("several segments, each raw, cleaned once after: $uploads", uploads.size >= 2 && uploads.all { it == "false" })
        assertEquals(DictationState.Idle, d.state.value)
        assertEquals("no recording file left", 0, dir.listFiles()?.size ?: 0)
    }

    @Test
    fun aSilentTakeUploadsNothingAndDiscardLeavesNoFile() {
        val (w, ws) = signedIn()
        val dir = tempDir()
        val d = DictationController(ws.connection.api, w.scope, { FakeCapture(loud = false) }, dir, tickMs = 20)
        w.onModel { d.start {} }
        Thread.sleep(80)
        w.onModel { d.stop() }
        eventually(message = "no speech") { d.state.value == DictationState.Failed(DictationError.NoSpeech) }
        assertFalse(w.server.seen.contains("/api/assist/transcribe"))
        w.onModel { d.start {} }
        Thread.sleep(60)
        w.onModel { d.discard() }
        assertEquals(DictationState.Idle, d.state.value)
        assertEquals(0, dir.listFiles()?.size ?: 0)
    }

    @Test
    fun theMagicWandReplacesExactlyTheSelection() {
        val (w, ws) = signedIn { it.server.ok("/api/assist/proofread", """{"data":{"text":"the cat"}}""") }
        val out = kotlinx.coroutines.runBlocking { Proofreader(ws.connection.api).fix("I saw teh cat today", 6, 13) }!!
        assertEquals("I saw the cat today", out.first)
        assertEquals(6 until 13, out.second)
        w.server.fail("/api/assist/proofread", HttpStatusCode.PaymentRequired, "no_credits")
        val failed = runCatching { kotlinx.coroutines.runBlocking { Proofreader(ws.connection.api).fix("teh", 0, 0) } }.exceptionOrNull()
        assertTrue(failed is Proofreader.ProofreadFailed)
    }

    // ---- Bug report ------------------------------------------------------------------------

    private val device = DeviceDetails("2.0.0", "0.1.0", "16", "Google Pixel 9", "liaison.example.com")

    @Test
    fun theReportCarriesExactlyTheLogsAndDeviceShownAndRespectsTheLimits() {
        val bodies = mutableListOf<String>()
        val (w, ws) = signedIn { world ->
            world.server.ok("/api/bug-reports/forwarding", """{"data":{"available":false,"teamOnly":false}}""")
            world.server.routes["/api/bug-reports"] = { req ->
                bodies += world.server.bodyOf(req)
                json("""{"data":{"attachmentsPersisted":0,"attachmentsSkipped":[]}}""")
            }
        }
        val m = BugReportModel(ws.connection.api, w.scope, device, logs = { listOf("12:00 INFO opened home") })
        w.onModel {
            m.open()
            m.describe("The send button does nothing")
            repeat(6) { i -> m.attach(Attachment("f$i.png", "image/png", ByteArray(10))) }
        }
        assertEquals(AttachRefusal.TOO_MANY, m.state.value.refusal)
        assertEquals(5, m.state.value.attachments.size)
        w.onModel { m.send() }
        eventually(message = "sent") { m.state.value.outcome == ReportOutcome.Sent }
        val body = Json.parseToJsonElement(bodies.single()).jsonObject
        assertEquals(listOf("12:00 INFO opened home"), body["clientLogs"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals(device.userAgent, (body["context"] as JsonObject)["userAgent"]!!.jsonPrimitive.content)
        assertTrue("not forwarded without the tick", body["forward"] == null || body["forward"] is kotlinx.serialization.json.JsonNull)
    }

    @Test
    fun aForwardedReportCarriesThePreviewedDigestAndSendWaitsForThePreview() {
        val bodies = mutableListOf<String>()
        val (w, ws) = signedIn { world ->
            world.server.ok("/api/bug-reports/forwarding", """{"data":{"available":true,"teamOnly":false}}""")
            world.server.ok(
                "/api/bug-reports/forward-preview",
                """{"data":{"attachments":[],"digest":"dg1","snapshotId":"sn1","data":{"edition":"self_hosted","version":"1","report":{"attachments":[],"description":"x","logs":[],"logsTruncated":false,"page":"","userAgent":""}}}}""",
            )
            world.server.routes["/api/bug-reports"] = { req ->
                bodies += world.server.bodyOf(req)
                json("""{"data":{"attachmentsPersisted":0,"attachmentsSkipped":[],"forwarded":"queued"}}""")
            }
        }
        val m = BugReportModel(ws.connection.api, w.scope, device, logs = { emptyList() }, previewDebounceMs = 0)
        w.onModel { m.open() }
        eventually(message = "forwarding known") { m.state.value.forwardingAvailable }
        w.onModel {
            m.describe("Crash on send")
            m.setForward(true)
        }
        assertFalse("Send stays off while the preview loads", m.state.value.canSend)
        eventually(message = "preview") { m.state.value.preview != null && !m.state.value.previewLoading }
        w.onModel { m.send() }
        eventually(message = "queued") { m.state.value.outcome == ReportOutcome.SentAndQueued }
        assertTrue(bodies.single().contains("\"digest\":\"dg1\""))
    }

    @Test
    fun logLinesAreRedactedAsTheyAreKept() {
        val origin = "https://redact.example.com"
        RecentLogs.clear(origin)
        RecentLogs.forServer(origin).log(sh.liaison.core.log.LogLevel.INFO, "GET /api/x?token=abc Authorization: Bearer eyJhbGc ada@example.com", null)
        val line = RecentLogs.snapshot(origin).single()
        assertFalse(line, line.contains("eyJhbGc") || line.contains("ada@example.com") || line.contains("token=abc"))
        RecentLogs.clear(origin)
    }
}
