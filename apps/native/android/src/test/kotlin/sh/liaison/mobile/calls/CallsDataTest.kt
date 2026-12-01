// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.calls.ApiResult
import sh.liaison.calls.ChunkHeaders
import sh.liaison.core.contract.WsServerFrameEventPayload
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json
import sh.liaison.mobile.threads.ThreadWorld

/** The calls REST and socket against a fake server answering the real route shapes. */
class CallsDataTest {
    private val w = ThreadWorld()
    private val server = sh.liaison.mobile.SERVER.origin

    @After
    fun tearDown() = w.close()

    private val callJson =
        """{"id":"${CallFx.CALL}","threadId":"t1","status":"ringing","startedBy":"me","startedAt":null,"endedAt":null,"transcription":true,"transcriptionOffAt":null}"""

    private fun grants(): MutableList<CallGrant> = java.util.Collections.synchronizedList(mutableListOf())

    @Test
    fun aStartMapsTheServersGrantForTheEngineAndTheScreen() {
        val seen = grants()
        w.server.routes["/api/threads/t1/calls"] = { req ->
            assertEquals(HttpMethod.Post, req.method)
            assertTrue(w.server.bodyOf(req).contains("\"deviceId\":\"android-1\""))
            assertFalse("a 1:1 start sends no ring list", w.server.bodyOf(req).contains("ring"))
            json("""{"data":{"call":$callJson,"created":true,"identity":"me:android-1","leaveToken":"lt","serverNowMs":5000,"token":"tok","url":"wss://media.example.com"}}""")
        }
        var clock = 1_000L
        val api = CoreCallsApi({ if (it == server) w.connection.api else null }, { server }, { seen += it }, nowMs = { clock.also { clock += 2_000 } })
        val r = runBlocking { api.start("t1", "android-1", emptyList()) } as ApiResult.Ok
        assertEquals(CallFx.CALL, r.value.callId)
        assertEquals("ringing", r.value.callStatus)
        assertEquals("wss://media.example.com", r.value.url)
        assertEquals(5000L, r.value.serverNowMs)
        assertEquals("me:android-1", seen.single().identity)
        assertEquals("server ms minus the request's midpoint", 5000L - 2000L, seen.single().offsetMs)
    }

    @Test
    fun refusalsKeepTheirStatusAndCodeForTheEngine() {
        w.server.fail("/api/calls/${CallFx.CALL}/chunks", HttpStatusCode.Conflict, "transcribing_on_other_device")
        val api = CoreCallsApi({ w.connection.api }, { server })
        val r = runBlocking { api.uploadChunk(CallFx.CALL, ChunkHeaders("android-1", 0, 1, 1000, false), ByteArray(4)) }
        assertEquals(ApiResult.Failure(409, "transcribing_on_other_device", "nope"), r)
        w.server.unreachable = true
        val off = runBlocking { api.decline(CallFx.CALL) } as ApiResult.Failure
        assertEquals("no connection is status 0", 0, off.status)
        val signedOut = runBlocking { CoreCallsApi({ null }, { server }).join(CallFx.CALL, "android-1") } as ApiResult.Failure
        assertEquals(401, signedOut.status)
    }

    @Test
    fun aPinnedCallKeepsItsServer() {
        val api = CoreCallsApi({ o -> if (o == "https://b.example.com") w.connection.api else null }, { server })
        api.pin("https://b.example.com")
        assertEquals("https://b.example.com", api.serverOrigin())
        w.server.ok("/api/calls/${CallFx.CALL}/ring", """{"data":{"state":"answered","callStatus":"active","expiresAt":"2026-11-28T09:00:45.000Z"}}""")
        val poll = runBlocking { api.ringState(CallFx.CALL) } as ApiResult.Ok
        assertEquals("answered", poll.value.state)
        assertEquals("active", poll.value.callStatus)
    }

    @Test
    fun theCallScreensRequestsGoToTheCallsServerNotTheOneShown() {
        // Server A is on screen; the call was answered from B (CAL-2).
        val b = "https://b.example.com"
        val bridge = CoreCallsApi({ o -> if (o == b) w.connection.api else null }, { server })
        val controller = CallsController(FakeEngine(), bridge, w.scope, nowMs = { 0 })
        controller.answer(IncomingRing(b, CallFx.CALL, CallFx.THREAD, "Claire", inAnotherCall = false), "Returns", group = true)
        assertSame(w.connection.api, controller.callApi())
        // Its switch-off reaches B with the call's id.
        w.server.ok("/api/calls/${CallFx.CALL}", """{"data":$callJson}""".replace("\"transcription\":true", "\"transcription\":false"))
        var result: Boolean? = null
        InCallActions(controller.callApi()!!, w.scope, null).stopTranscription(CallFx.CALL) { result = it }
        eventually(message = "sent to the call's server") { result == true }
    }

    @Test
    fun aBoundCallKeepsOneApiForEveryRequest() {
        // CAL-4: one server client per call, resolved once, reused by every upload.
        var resolved = 0
        val bridge = CoreCallsApi({ resolved++; w.connection.api }, { server })
        val bound = bridge.bindToCall()
        w.server.ok("/api/calls/${CallFx.CALL}/chunks", """{"data":{"seq":0,"stored":true}}""")
        repeat(3) { i -> runBlocking { bound.uploadChunk(CallFx.CALL, ChunkHeaders("android-1", i, 1, 1000, false), ByteArray(4)) } }
        assertEquals(1, resolved)
        assertEquals(server, bound.serverOrigin())
    }

    @Test
    fun theSocketFeedsRingsAndCallEventsToTheController() {
        val engine = FakeEngine()
        val controller = CallsController(engine, CoreCallsApi({ null }, { server }), w.scope, nowMs = { 0 })
        val calls = WorkspaceCalls(w.connection.api, server, controller, w.scope, me = { "me" })
        calls.onRealtime(RealtimeEvent.Unknown("call_ring", """{"type":"call_ring","callId":"${CallFx.CALL}","threadId":"${CallFx.THREAD}","callerId":"u2","callerName":"Claire","expiresAt":45000,"inCallId":null}"""))
        assertEquals(server, engine.pushes.single()["server"])
        calls.onRealtime(RealtimeEvent.Unknown("call_ring_cancel", """{"type":"call_ring_cancel","callId":"${CallFx.CALL}","reason":"answered"}"""))
        assertEquals("ringCancelled ${CallFx.CALL}", engine.calls.last())
        val payload = WsServerFrameEventPayload(action = "started", app = "kernel", entity = "call", data = Json.parseToJsonElement(CallFx.eventJson(status = "ringing")) as JsonObject, orgId = "o1")
        calls.onRealtime(RealtimeEvent.Event(1, payload))
        assertEquals(CallStatus.RINGING, calls.events.value[CallFx.THREAD]!!.status)
        assertEquals(CallFx.CALL, calls.liveCall(CallFx.THREAD, null)!!.callId)
        calls.onRealtime(RealtimeEvent.ResyncRequired)
        assertTrue(calls.events.value.isEmpty())
    }

    @Test
    fun capabilityIsAskedOnceAndAgainAfterAFailure() {
        w.server.fail("/api/calls/capability", HttpStatusCode.InternalServerError, "boom")
        val calls = WorkspaceCalls(w.connection.api, server, null, w.scope, me = { "me" })
        calls.load()
        eventually(message = "first ask") { w.server.seen.count { it == "/api/calls/capability" } == 1 }
        Thread.sleep(50)
        w.server.ok("/api/calls/capability", """{"data":{"available":true,"reason":null,"transcription":true}}""")
        calls.load()
        eventually(message = "capability") { calls.capability.value?.available == true }
        calls.load()
        Thread.sleep(50)
        assertEquals(2, w.server.seen.count { it == "/api/calls/capability" })
        assertFalse("the test token grants no admin scope", calls.admin.value)
    }

    @Test
    fun theTranscriptSaysWhyItIsNotShown() {
        val path = "/api/calls/${CallFx.CALL}/transcript"
        val model = TranscriptModel(w.connection.api, CallFx.CALL, w.scope)
        w.server.fail(path, HttpStatusCode.Forbidden, "forbidden")
        model.load()
        eventually(message = "members only") { model.state.value == TranscriptState.MembersOnly }
        w.server.fail(path, HttpStatusCode.NotFound, "not_found")
        model.load()
        eventually(message = "empty") { model.state.value == TranscriptState.Empty }
        w.server.fail(path, HttpStatusCode.InternalServerError, "boom")
        model.load()
        eventually(message = "failed") { model.state.value == TranscriptState.Failed }
        w.server.ok(path, """{"data":{"callId":"${CallFx.CALL}","threadId":"t1","startedAt":null,"lines":[
            {"speaker":"B","userId":"u2","at":"2026-11-28T09:00:05.000Z","offsetMs":5000,"text":"two","guest":false},
            {"speaker":"A","userId":"me","at":"2026-11-28T09:00:01.000Z","offsetMs":1000,"text":"one","guest":false}]}}""")
        model.load()
        eventually(message = "lines") { (model.state.value as? TranscriptState.Lines)?.lines?.map { it.text } == listOf("one", "two") }
    }

    @Test
    fun theSummaryIsForCallMembersOnly() {
        w.server.fail("/api/calls/${CallFx.CALL}/summary", HttpStatusCode.Forbidden, "forbidden")
        val model = CallSummaryModel(w.connection.api, CallFx.CALL, w.scope)
        model.load()
        eventually(message = "not member") { model.state.value == SummaryState.NotMember }
        w.server.ok(
            "/api/calls/${CallFx.CALL}/summary",
            """{"data":{"callId":"${CallFx.CALL}","threadId":"t1","documentId":null,"summary":{"text":"We agreed.","points":["Ship"],"capped":false}}}""",
        )
        model.load(force = true)
        eventually(message = "ready") { (model.state.value as? SummaryState.Ready)?.summary?.summary?.text == "We agreed." }
    }

    @Test
    fun aGuestInviteSaysWhatTheServerDidAndNeverShowsALink() {
        val path = "/api/calls/${CallFx.CALL}/guests"
        val posted = mutableListOf<String>()
        w.server.routes[path] = { req ->
            if (req.method == HttpMethod.Post) posted += w.server.bodyOf(req)
            if (req.method == HttpMethod.Post) json("""{"data":{"id":"g1","email":"paul@example.com","name":"Paul","deduped":true,"mailed":false}}""")
            else json("""{"data":[{"id":"g1","email":"paul@example.com","name":"Paul","state":"invited"}]}""")
        }
        val model = GuestsModel(w.connection.api, CallFx.CALL, w.scope)
        model.invite("  ")
        assertFalse("an empty field sends nothing", w.server.seen.contains(path))
        model.invite("paul@example.com")
        eventually(message = "outcome") { model.state.value.outcome == InviteOutcome.Already("paul@example.com") }
        assertFalse("the summary e-mail is off unless asked for", posted.single().contains("emailAfterCall\":true"))
        model.invite("paul@example.com", emailAfterCall = true)
        eventually(message = "ticked") { posted.size == 2 }
        assertTrue("ticked, it is sent as true", posted.last().contains("\"emailAfterCall\":true"))
        eventually(message = "list") { model.state.value.guests.singleOrNull()?.id == "g1" }
        w.server.ok("$path/g1", """{"data":{"withdrawn":true}}""")
        model.withdraw("g1")
        eventually(message = "withdrawn") { model.state.value.guests.single().state == sh.liaison.core.contract.ListCallGuestsDataItemState.WITHDRAWN }
        w.server.fail(path, HttpStatusCode.UnprocessableEntity, "no_contact")
        model.invite("Nobody")
        eventually(message = "refused") { model.state.value.outcome == InviteOutcome.Refused("nope") }
    }

    @Test
    fun aSettingsChangeShowsOnlyWhatTheServerConfirmed() {
        val read = """{"data":{"available":false,"reason":"not_configured","healthReason":null,"ringing":{"apns":false,"fcm":true},
            "settings":{"enabled":true,"transcriptionDefault":true},"transcription":{"available":false,"reasons":["no_transcription_model"]}}}"""
        w.server.ok("/api/settings/calls", read)
        val model = CallSettingsModel(w.connection.api, w.scope)
        model.load()
        eventually(message = "loaded") { model.state.value.settings != null }
        w.server.routes["/api/settings/calls"] = { req ->
            if (req.method == HttpMethod.Patch) json("""{"error":{"code":"forbidden","message":"nope"}}""", HttpStatusCode.Forbidden) else json(read)
        }
        model.setEnabled(false)
        eventually(message = "refused") { model.state.value.saveFailed }
        assertTrue("the switch keeps the server's state", model.state.value.settings!!.settings.enabled)
        assertFalse(model.state.value.saving)
    }

    @Test
    fun switchingTranscriptionOffStopsThisRecorderOnlyOnceTheServerAgreed() {
        val engine = FakeEngine()
        val actions = InCallActions(w.connection.api, w.scope, engine)
        w.server.fail("/api/calls/${CallFx.CALL}", HttpStatusCode.Conflict, "ended")
        var result: Boolean? = null
        actions.stopTranscription(CallFx.CALL) { result = it }
        eventually(message = "refused") { result == false }
        assertTrue(engine.calls.isEmpty())
        w.server.ok("/api/calls/${CallFx.CALL}", """{"data":$callJson}""".replace("\"transcription\":true", "\"transcription\":false"))
        actions.stopTranscription(CallFx.CALL) { result = it }
        eventually(message = "stopped") { engine.calls == listOf("stopTranscription transcription_off") }
    }
}
