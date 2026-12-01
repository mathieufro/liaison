// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.p3

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.ktor.http.HttpStatusCode
import java.io.File
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.ListNodeSessionEventsDataEventsItem
import sh.liaison.core.log.LogLevel
import sh.liaison.core.routing.Destination
import sh.liaison.mobile.SERVER
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.app.AttentionDecision
import sh.liaison.mobile.app.AttentionRow
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.assist.AudioCapture
import sh.liaison.mobile.assist.DictationController
import sh.liaison.mobile.assist.DictationError
import sh.liaison.mobile.assist.DictationInsert
import sh.liaison.mobile.assist.DictationState
import sh.liaison.mobile.assist.Proofreader
import sh.liaison.mobile.bugreport.BugReportModel
import sh.liaison.mobile.bugreport.DeviceDetails
import sh.liaison.mobile.bugreport.RecentLogs
import sh.liaison.mobile.eventually
import sh.liaison.mobile.home.HomeNotice
import sh.liaison.mobile.home.HomeSections
import sh.liaison.mobile.json
import sh.liaison.mobile.search.SearchResults
import sh.liaison.mobile.sessions.SessionModel
import sh.liaison.mobile.sessions.Transcript
import sh.liaison.mobile.sessions.TranscriptItem
import sh.liaison.mobile.shell.ElsewhereRoute
import sh.liaison.mobile.shell.Routes
import sh.liaison.mobile.signInWithPassword

/** The P3 review's fixes (P3H-*), each against the real core and a MockEngine server. */
class P3FixTest {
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

    private fun tempDir(): File = Files.createTempDirectory("dictation").toFile().also { temp += it }

    // ---- P3H-1: the magic wand never overwrites what was typed while it ran -----------------

    @Test
    fun theWandResultMergesTextTypedWhileItRanAndRefusesAnEditInsideTheRegion() {
        val (_, ws) = signedIn { world ->
            world.server.routes["/api/assist/proofread"] = {
                Thread.sleep(200)
                json("""{"data":{"text":"the cat"}}""")
            }
        }
        val fix = kotlinx.coroutines.runBlocking { Proofreader(ws.connection.api).proofread("I saw teh cat today", 6, 13) }!!
        // Typed after the region while the call ran: kept, and the region is fixed.
        assertEquals("I saw the cat today, really", fix.applyTo("I saw teh cat today, really")!!.first)
        // Typed before the region: kept, the fix lands where the region moved to.
        val before = fix.applyTo("Oh, I saw teh cat today")!!
        assertEquals("Oh, I saw the cat today", before.first)
        assertEquals(10 until 17, before.second)
        // The region itself changed: nothing is replaced (the user is told instead).
        assertNull(fix.applyTo("I saw teh dog today"))
        // Unchanged field: exactly the region.
        assertEquals("I saw the cat today", fix.applyTo("I saw teh cat today")!!.first)
    }

    @Test
    fun theComposerAppliesTheWandOnlyToWhatItSent() {
        val fix = Proofreader.Fix(original = "teh plan", from = 0, to = 8, fixed = "the plan")
        val typed = TextFieldValue("teh plan is ready", TextRange(17))
        val out = Proofreader.applyToField(typed, fix)!!
        assertEquals("the plan is ready", out.text)
        assertNull("an edit inside the region: refused, the typed text stays", Proofreader.applyToField(TextFieldValue("teh plans"), fix))
    }

    // ---- P3H-2: losing the mic at a segment boundary never crashes ---------------------------

    private class LosingCapture(private val failOnStart: Int = 2, private val failLevel: Boolean = false) : AudioCapture {
        val starts = AtomicInteger(0)
        var stops = 0

        override fun start(file: File) {
            if (starts.incrementAndGet() >= failOnStart) {
                file.writeBytes(byteArrayOf(9)) // a partial file the failed start left behind
                throw IllegalStateException("prepare failed: the mic is held by a call")
            }
            file.writeBytes(byteArrayOf(1, 2, 3, 4))
        }

        override fun level(): Float = if (failLevel && starts.get() >= 1 && stops > 0) throw IllegalStateException("recorder released") else 0.5f

        override fun stop() {
            stops++
        }

        override fun cancel() {
            stops++
        }
    }

    @Test
    fun micLostAtASegmentBoundaryInsertsWhatWasRecordedAndSaysSo() {
        val uploads = AtomicInteger(0)
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/assist/transcribe"] = {
                uploads.incrementAndGet()
                json("""{"data":{"raw":"first part","cleaned":"First part.","model":"m","cleanModel":null,"durationSeconds":45}}""")
            }
        }
        val dir = tempDir()
        val d = DictationController(ws.connection.api, w.scope, { LosingCapture() }, dir, segmentMs = 120, tickMs = 20)
        var inserted: String? = null
        w.onModel { d.start { inserted = it } }
        eventually(message = "the take ends on its own: ${d.state.value}") { d.state.value is DictationState.Failed }
        assertEquals(DictationState.Failed(DictationError.MicLost), d.state.value)
        assertEquals("the segment taken before the loss is inserted", "First part.", inserted)
        assertEquals(1, uploads.get())
        assertEquals("no recording file left", 0, dir.listFiles()?.size ?: 0)
        assertTrue("the app's scope survived", w.scope.coroutineContext[kotlinx.coroutines.Job]!!.isActive)
    }

    @Test
    fun micLostOnTheFirstSegmentFailsInWordsAndLeavesNoFile() {
        val (w, ws) = signedIn()
        val dir = tempDir()
        val d = DictationController(ws.connection.api, w.scope, { LosingCapture(failOnStart = 1) }, dir, tickMs = 20)
        w.onModel { d.start {} }
        assertEquals(DictationState.Failed(DictationError.NoDevice), d.state.value)
        assertEquals(0, dir.listFiles()?.size ?: 0)
    }

    // ---- P3H-18: discard while transcribing stops the uploads; the caret follows edits --------

    @Test
    fun discardWhileTranscribingStopsTheUploadsAndInsertsNothing() {
        val uploads = AtomicInteger(0)
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/assist/transcribe"] = {
                uploads.incrementAndGet()
                Thread.sleep(250)
                json("""{"data":{"raw":"part","cleaned":"part","model":"m","cleanModel":null,"durationSeconds":1}}""")
            }
        }
        val dir = tempDir()
        val capture = object : AudioCapture {
            override fun start(file: File) = file.writeBytes(byteArrayOf(1, 2, 3))

            override fun level() = 0.5f

            override fun stop() = Unit

            override fun cancel() = Unit
        }
        val d = DictationController(ws.connection.api, w.scope, { capture }, dir, segmentMs = 100, tickMs = 20)
        var inserted: String? = null
        w.onModel { d.start { inserted = it } }
        Thread.sleep(350)
        w.onModel { d.stop() }
        eventually(message = "first upload on its way") { uploads.get() == 1 }
        w.onModel { d.discard() }
        assertEquals(DictationState.Idle, d.state.value)
        Thread.sleep(700)
        assertEquals("no upload after the discard", 1, uploads.get())
        assertNull(inserted)
        assertEquals(DictationState.Idle, d.state.value)
        assertEquals(0, dir.listFiles()?.size ?: 0)
    }

    @Test
    fun dictatedTextGoesToTheHeldCaretOrToTheCurrentOneWhenTheTextChanged() {
        val held = "Hello world"
        // Unchanged: at the caret held when the take began (after "Hello").
        assertEquals("Hello there world", DictationInsert.into(TextFieldValue(held, TextRange(11)), heldCaret = 5, heldText = held, text = "there").text)
        // Text before the held caret was edited meanwhile: at the current caret instead.
        val edited = TextFieldValue("Hi world", TextRange(8))
        val out = DictationInsert.into(edited, heldCaret = 5, heldText = held, text = "again")
        assertEquals("Hi world again", out.text)
        assertEquals(TextRange(14), out.selection)
    }

    // ---- P3H-3, P3H-16, P3H-17: sessions -----------------------------------------------------

    private fun ev(seq: Long, type: String, payload: String) =
        ListNodeSessionEventsDataEventsItem(at = "2026-11-28T09:00:00Z", payload = Json.parseToJsonElement(payload), receivedAt = "2026-11-28T09:00:00Z", seq = seq, type = type)

    @Test
    fun aQuestionKeepsMultiSelectAndADecisionKeepsItsOutcome() {
        val t = Transcript()
        t.apply(
            ev(
                1,
                "question",
                """{"requestId":"q1","questions":[
                  {"question":"Which suites?","header":"Tests","multiSelect":true,"options":[{"label":"unit","description":"fast"},{"label":"e2e","description":"slow"}]},
                  {"question":"Anything else?","header":"Notes","multiSelect":false,"options":[]}
                ]}""",
            ),
        )
        val q = t.items().single() as TranscriptItem.Request
        assertTrue(q.questions[0].multiSelect)
        assertFalse(q.questions[1].multiSelect)
        assertEquals(emptyList<String>(), q.questions[1].options)
        t.apply(ev(2, "permission_request", """{"requestId":"r1","tool":"Bash","input":{"command":"bun test"}}"""))
        t.apply(ev(3, "decision", """{"requestId":"r1","outcome":"allow_session"}"""))
        assertEquals("allow_session", (t.items()[1] as TranscriptItem.Request).outcome)
    }

    private val sessionJson =
        """{"data":{"agentId":"a","autonomy":"guided","configKind":"x","createdAt":"2026-11-28T09:00:00Z","following":false,"id":"s1","lastSeq":0,"level":"standard","model":"opus","muted":false,"ownerUserId":"u1","pendingCount":0,"prompt":"p","pushed":false,"source":"chat","state":"running","status":"running","title":"Fix the test","tokensCacheRead":0,"tokensCacheWrite1h":0,"tokensCacheWrite5m":0,"tokensIn":0,"tokensOut":0,"updatedAt":"2026-11-28T09:00:00Z"}}"""

    @Test
    fun aFailedCommandReachesTheWorkspaceAndMarkDoneIsSentOnce() {
        val commands = AtomicInteger(0)
        val (w, ws) = signedIn { world ->
            world.server.ok("/api/me/node-sessions/s1", sessionJson)
            world.server.ok("/api/me/node-sessions/s1/events", """{"data":{"events":[],"lastSeq":0}}""")
            world.server.routes["/api/me/node-sessions/s1/commands"] = {
                commands.incrementAndGet()
                Thread.sleep(150)
                json("""{"error":{"code":"SERVICE_UNAVAILABLE","message":"The server is restarting"}}""", HttpStatusCode.ServiceUnavailable)
            }
        }
        val errors = mutableListOf<ApiError>()
        val model = SessionModel("s1", ws.connection.api, w.scope, auth = { sh.liaison.mobile.UnlockResult.PASSED }, onError = { errors += it })
        w.onModel { model.open() }
        eventually(message = "open") { model.state.value.session != null && !model.state.value.loading }
        w.onModel {
            model.markDone()
            model.markDone()
        }
        eventually(message = "answered") { errors.isNotEmpty() && !model.state.value.markingDone }
        assertEquals("a second tap while it is on its way sends nothing", 1, commands.get())
        assertTrue(errors.single() is ApiError.Http)
    }

    // ---- P3H-5, P3H-19: bug report -----------------------------------------------------------

    private val device = DeviceDetails("2.0.0", "0.1.0", "16", "Google Pixel 9", "liaison.example.com")

    private val draftJson =
        """{"data":[{"attachmentsNotSent":[],"createdAt":"2026-11-28T09:00:00Z","digest":"dd1","draftId":"d1","data":{"edition":"self_hosted","version":"1","reporter":{"email":"ada@example.com"},"report":{"attachments":[{"filename":"screen.png","index":0,"mimeType":"image/png","sha256":"abc","sizeBytes":2048}],"description":"Invoice PDF is blank","logs":["09:00 ERROR pdf render failed"],"logsTruncated":false,"page":"/invoicing","userAgent":"Liaison web"}}}]}"""

    @Test
    fun aPreparedReportIsSentOnceEvenOnADoubleTap() {
        val sends = AtomicInteger(0)
        val (w, ws) = signedIn { world ->
            world.server.ok("/api/bug-reports/forwarding", """{"data":{"available":true,"teamOnly":true}}""")
            world.server.ok("/api/bug-reports/drafts", draftJson)
            world.server.ok(
                "/api/bug-reports/forward-preview",
                """{"data":{"attachments":[],"digest":"dg1","snapshotId":"sn1","data":{"edition":"self_hosted","version":"1","report":{"attachments":[],"description":"x","logs":[],"logsTruncated":false,"page":"","userAgent":""}}}}""",
            )
            world.server.routes["/api/bug-reports/drafts/d1/send"] = {
                sends.incrementAndGet()
                Thread.sleep(150)
                json("""{"data":{"messageId":"msg-1"}}""")
            }
        }
        val m = BugReportModel(ws.connection.api, w.scope, device, logs = { emptyList() }, previewDebounceMs = 0)
        w.onModel { m.open() }
        eventually(message = "drafts") { m.state.value.drafts.isNotEmpty() }
        val draft = m.state.value.drafts.single()
        w.onModel {
            m.sendDraft(draft)
            m.sendDraft(draft)
        }
        assertTrue("the card's Send is off while it sends", "d1" in m.state.value.sendingDrafts)
        eventually(message = "sent") { "d1" !in m.state.value.sendingDrafts }
        assertEquals(1, sends.get())
    }

    @Test
    fun aFailedPreviewRefreshTurnsSendOff() {
        val previews = AtomicInteger(0)
        val (w, ws) = signedIn { world ->
            world.server.ok("/api/bug-reports/forwarding", """{"data":{"available":true,"teamOnly":false}}""")
            world.server.routes["/api/bug-reports/forward-preview"] = {
                if (previews.incrementAndGet() == 1) {
                    json("""{"data":{"attachments":[],"digest":"dg1","snapshotId":"sn1","data":{"edition":"self_hosted","version":"1","report":{"attachments":[],"description":"Crash","logs":[],"logsTruncated":false,"page":"","userAgent":""}}}}""")
                } else {
                    json("""{"error":{"code":"INTERNAL","message":"preview failed"}}""", HttpStatusCode.InternalServerError)
                }
            }
        }
        val m = BugReportModel(ws.connection.api, w.scope, device, logs = { emptyList() }, previewDebounceMs = 0)
        w.onModel { m.open() }
        eventually(message = "forwarding known") { m.state.value.forwardingAvailable }
        w.onModel {
            m.describe("Crash")
            m.setForward(true)
        }
        eventually(message = "first preview") { m.state.value.preview != null && !m.state.value.previewLoading }
        assertTrue(m.state.value.canSend)
        w.onModel { m.describe("Crash on send, every time") }
        eventually(message = "refresh failed") { m.state.value.previewFailed }
        assertNull("the stale preview is dropped", m.state.value.preview)
        assertFalse("Send stays off until a preview matches the report", m.state.value.canSend)
    }

    // ---- P3H-6: app logs are kept per server and cleared on sign-out --------------------------

    @Test
    fun aReportCarriesOnlyItsServersLogsAndSignOutClearsThem() {
        val other = "https://other.example.org"
        RecentLogs.forServer(other).log(LogLevel.INFO, "auth: refreshed other.example.org", null)
        RecentLogs.forServer(SERVER.origin).log(LogLevel.INFO, "GET /api/attention-items 200", null)
        val ours = RecentLogs.snapshot(SERVER.origin)
        assertTrue(ours.any { it.contains("/api/attention-items") })
        assertFalse("another server's line never rides along: $ours", ours.any { it.contains("other.example.org") })
        val (w, ws) = signedIn()
        RecentLogs.forServer(SERVER.origin).log(LogLevel.INFO, "GET /api/threads 200", null)
        w.onModel { ws.forget() }
        assertEquals("signing out of this server clears its lines", emptyList<String>(), RecentLogs.snapshot(SERVER.origin))
        assertEquals(1, RecentLogs.snapshot(other).size)
        RecentLogs.clear(other)
    }

    // ---- P3H-10: undo restores only what it undoes; a second mark keeps the first undo --------

    @Test
    fun undoBringsBackOnlyTheRowsItUndoesAndKeepsAnEarlierMark() {
        val bodies = mutableListOf<String>()
        val serial = AtomicInteger(0)
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/attention-items/mark-read-bulk"] = { req ->
                bodies += world.server.bodyOf(req)
                val n = serial.incrementAndGet()
                json("""{"data":{"eventIds":["ev$n"],"marked":1}}""")
            }
            world.server.routes["/api/attention-items/mark-unread"] = { req ->
                bodies += world.server.bodyOf(req)
                json("""{"data":{"restored":2}}""")
            }
            world.server.ok("/api/approvals/ap7/decide", """{"data":{"status":"approved","id":"ap7","decidedAt":"2026-11-28T09:01:00Z","decidedBy":"u1"}}""")
        }
        val home = ws.homeFeed
        val decided = AttentionRow("d7", "Approve refund", "kernel", "2026-11-28T09:00:00Z", Destination.Home, "approval_pending", "approval_request", "ap7", 90.0, AttentionDecision("ap7", "h7"))
        val r1 = AttentionRow("r1", "Ticket 1", "tickets", "2026-11-28T09:00:00Z", Destination.Home, "assigned", "ticket", "t1", 10.0)
        val r2 = AttentionRow("r2", "Ticket 2", "tickets", "2026-11-28T09:00:00Z", Destination.Home, "assigned", "ticket", "t2", 10.0)
        w.onModel { home.decide(decided, approve = true) }
        eventually(message = "decided") { "d7" in home.ui.value.hidden }
        w.onModel { home.markRead(r1) }
        eventually(message = "first mark") { home.ui.value.notice?.undoEventIds == listOf("ev1") }
        w.onModel { home.markRead(r2) }
        eventually(message = "second mark merged") { home.ui.value.notice?.undoEventIds?.toSet() == setOf("ev1", "ev2") }
        assertEquals(2, home.ui.value.notice!!.count)
        w.onModel { home.undo() }
        eventually(message = "undo sent") { bodies.size == 3 }
        assertTrue(bodies[2], bodies[2].contains("ev1") && bodies[2].contains("ev2"))
        eventually(message = "rows back") { "r1" !in home.ui.value.hidden && "r2" !in home.ui.value.hidden }
        assertTrue("the decided card does not flash back", "d7" in home.ui.value.hidden)
    }

    // ---- P3H-12: an approval run is one row ---------------------------------------------------

    @Test
    fun theCardsOfOneRunAreGroupedUnderTheirFirstCard() {
        val feed = """{"data":{"errors":[],"items":[
          {"action":{"type":"decide_approval","approvalId":"ap1","payloadHash":"h1"},"app":"kernel","entity":"approval_request","entityId":"ap1","id":"i1","kind":"approval_pending","occurredAt":"2026-11-28T09:00:00Z","summary":"Issue invoice to Acme","urgency":90,"metadata":{"runGroup":{"key":"run-9","count":3,"basis":"run","label":"Monthly billing"}}},
          {"action":{"type":"decide_approval","approvalId":"ap2","payloadHash":"h2"},"app":"kernel","entity":"approval_request","entityId":"ap2","id":"i2","kind":"approval_pending","occurredAt":"2026-11-28T09:00:00Z","summary":"Issue invoice to Beta","urgency":90,"metadata":{"runGroup":{"key":"run-9","count":3,"basis":"run","label":"Monthly billing"}}},
          {"action":{"type":"decide_approval","approvalId":"ap3","payloadHash":"h3"},"app":"kernel","entity":"approval_request","entityId":"ap3","id":"i3","kind":"approval_pending","occurredAt":"2026-11-28T09:00:00Z","summary":"Issue invoice to Gamma","urgency":90,"metadata":{"runGroup":{"key":"run-9","count":3,"basis":"run","label":"Monthly billing"}}},
          {"action":{"type":"decide_approval","approvalId":"ap4","payloadHash":"h4"},"app":"kernel","entity":"approval_request","entityId":"ap4","id":"i4","kind":"approval_pending","occurredAt":"2026-11-28T08:00:00Z","summary":"Refund order 1042","urgency":80}
        ]}}"""
        val (_, ws) = signedIn { it.server.ok("/api/attention-items", feed) }
        eventually(message = "feed") { ws.home.value.items?.size == 4 }
        val rows = ws.home.value.items!!
        assertEquals("run-9", rows.first { it.id == "i1" }.runGroup?.key)
        assertEquals("Monthly billing", rows.first { it.id == "i1" }.runGroup?.label)
        val runs = HomeSections.of(rows).decisionRuns()
        assertEquals(listOf(3, 1), runs.map { it.rows.size })
        assertEquals("the run sits where its first card is", "i1", runs.first().rows.first().id)
    }

    // ---- P3H-14: a new query rebuilds the chips --------------------------------------------

    @Test
    fun aNewQueryWithAChipOnRebuildsTheChipsFromItsOwnResults() {
        val (w, ws) = signedIn { world ->
            world.server.routes["/api/search/page"] = { req ->
                val q = req.url.parameters["q"]
                val app = req.url.parameters["app"]
                val hits = when (q) {
                    "refund" -> listOf("tickets" to "ticket", "mail" to "message")
                    else -> listOf("invoicing" to "invoice", "projects" to "project")
                }.filter { app == null || it.first == app }
                val data = hits.mapIndexed { i, (a, t) -> """{"app":"$a","entity_type":"$t","entity_id":"$q-$i","id":"$q-$i","title":"$q $i"}""" }
                json("""{"data":[${data.joinToString(",")}],"meta":{"externalCursors":{},"limit":20,"offset":0,"total":${hits.size}}}""")
            }
        }
        val model = ws.search
        w.onModel { model.submit("refund") }
        eventually(message = "refund chips") { model.state.value.chips.apps == listOf("mail", "tickets") }
        w.onModel { model.toggleApp("tickets") }
        eventually(message = "filtered") { (model.state.value.results as? SearchResults.Page)?.hits?.size == 1 }
        w.onModel { model.submit("invoice") }
        eventually(message = "invoice chips: ${model.state.value.chips}") { model.state.value.chips.apps.containsAll(listOf("invoicing", "projects")) }
        assertFalse("the old query's apps are gone", model.state.value.chips.apps.contains("mail"))
        assertTrue("the chip still on stays shown", model.state.value.chips.apps.contains("tickets"))
    }

    // ---- P3H-15: a hit the app cannot show opens on the web, never a dead end ----------------

    @Test
    fun aHitTheAppCannotShowOpensTheWebSearchForIt() {
        val route = Routes.searchHitRoute(Destination.AttentionEntity("tickets", "ticket", "t-42"), "refund 1042")
        assertTrue(route is ElsewhereRoute)
        assertEquals("/search?q=refund+1042", (route as ElsewhereRoute).webPath)
        val home = Routes.routeOf(Destination.AttentionEntity("tickets", "ticket", "t-42")) as ElsewhereRoute
        assertEquals("a Home row opens the web's Home, where it is listed", "/", home.webPath)
        assertEquals(Routes.routeOf(Destination.Thread("t1")), Routes.searchHitRoute(Destination.Thread("t1"), "x"))
    }

    // ---- P3H-4: Home's Approve and Deny wait in the decision queue's Undo window -------------

    @Test
    fun homeDecisionsGoThroughTheDecisionQueueWithUndo() {
        val sent = java.util.Collections.synchronizedList(mutableListOf<String>())
        val (w, ws) = signedIn()
        val sender = sh.liaison.core.approvals.DecisionSender { kind, id, body -> sent += "$kind:$id:${body.decision}:${body.payloadHash}" }
        val queue = sh.liaison.core.approvals.DecisionQueue(
            sender = sender,
            store = w.store,
            scope = w.scope,
            clock = sh.liaison.core.realtime.Clock { System.currentTimeMillis() },
            owner = { sh.liaison.core.approvals.DecisionOwner("u1", SERVER.origin) },
            windowMs = 300,
        )
        val home = ws.homeFeed
        home.queue = queue
        val row = AttentionRow("d9", "Refund order 1042", "kernel", "2026-11-28T09:00:00Z", Destination.Approval("ap9"), "approval_pending", "approval_request", "ap9", 90.0, AttentionDecision("ap9", "h9"))
        w.onModel { home.decide(row, approve = true) }
        assertTrue("the card leaves Home while its Undo window runs", "d9" in home.ui.value.hidden)
        assertTrue(queue.isInFlight(sh.liaison.core.approvals.DecisionKind.APPROVAL, "ap9"))
        w.onModel { queue.undo(sh.liaison.core.approvals.DecisionKind.APPROVAL, "ap9") }
        eventually(message = "undone: the card is back") { "d9" !in home.ui.value.hidden }
        Thread.sleep(500)
        assertEquals("Undo sent nothing", emptyList<String>(), sent.toList())
        w.onModel { home.decide(row, approve = false) }
        eventually(message = "sent after the window") { sent.isNotEmpty() }
        assertTrue(sent.single(), sent.single().startsWith("APPROVAL:ap9:DENY"))
        assertFalse("never decided straight through the API", w.server.seen.contains("/api/approvals/ap9/decide"))
    }
}
