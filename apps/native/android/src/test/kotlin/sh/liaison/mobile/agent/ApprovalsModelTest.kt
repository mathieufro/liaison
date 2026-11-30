// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import io.ktor.http.HttpStatusCode
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionLabel
import sh.liaison.core.approvals.DecisionQueue
import sh.liaison.mobile.R
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json

/**
 * The approvals queue against a fake server: what is listed, that Approve carries the hash
 * of the version the person saw, the Undo window, failures with the server's reason, the
 * flush when the app leaves, and an edit rebinding the card.
 */
class ApprovalsModelTest {
    private val worlds = mutableListOf<DeskWorld>()

    private fun world(windowMs: Long = 300, approvals: List<String> = listOf(AgentFixtures.approvalJson("ap1"))): DeskWorld {
        val w = DeskWorld(windowMs = windowMs)
        w.server.ok("/api/approvals", """{"data":[${approvals.joinToString(",")}]}""")
        w.server.ok("/api/scope-requests", """{"data":[${AgentFixtures.accessJson("sr1")}]}""")
        worlds += w
        return w
    }

    @After
    fun tearDown() = worlds.forEach { it.close() }

    private fun DeskWorld.loaded() {
        onDesk { desk.approvals.refresh() }
        eventually(message = "approvals listed") { desk.approvals.state.value.approvals != null }
    }

    @Test
    fun listsTheDecidableApprovalsAndTheAccessRequestsTheyMayGrant() {
        val w = world()
        w.loaded()
        val s = w.desk.approvals.state.value
        assertEquals(listOf("ap1"), s.approvals!!.map { it.id })
        assertEquals(listOf("sr1"), s.access.map { it.id })
        assertTrue("the list asks for decidable-by-me", w.server.seen.contains("/api/approvals"))
    }

    @Test
    fun aPersonWhoMayNotGrantAccessSeesNoAccessRequest() {
        val w = world()
        w.server.fail("/api/scope-requests", HttpStatusCode.Forbidden, "forbidden")
        w.loaded()
        assertTrue(w.desk.approvals.state.value.access.isEmpty())
        assertFalse(w.desk.approvals.state.value.failed)
    }

    @Test
    fun approveSendsTheHashOfTheVersionThePersonSawNotTheNewerOne() {
        val w = world(approvals = listOf(AgentFixtures.approvalJson("ap1", hash = "v2")))
        w.record("/api/approvals/ap1/decide", """{"data":{"status":"approved","id":"ap1","decidedAt":"2026-11-30T10:00:00Z","decidedBy":"u1"}}""")
        w.loaded()
        // The card first drew v1; the request changed to v2 since and the person has not acknowledged it.
        w.onDesk { w.desk.seen.noteShown("ap1", "v1") }
        val item = w.desk.approvals.state.value.approvals!!.single()
        w.onDesk { w.desk.approvals.approve(item, DecisionLabel("Reply")) }
        eventually(message = "decision posted") { w.posted.isNotEmpty() }
        val body = DeskWorld.json.parseToJsonElement(w.posted.single().second).jsonObject
        assertEquals("approve", body["decision"]!!.jsonPrimitive.content)
        assertEquals("v1", body["payloadHash"]!!.jsonPrimitive.content)
    }

    @Test
    fun acknowledgingTheNewVersionBindsApproveToIt() {
        val w = world(approvals = listOf(AgentFixtures.approvalJson("ap1", hash = "v2")))
        w.record("/api/approvals/ap1/decide", """{"data":{"status":"approved","id":"ap1","decidedAt":"2026-11-30T10:00:00Z","decidedBy":"u1"}}""")
        w.loaded()
        w.onDesk {
            w.desk.seen.noteShown("ap1", "v1")
            w.desk.seen.acknowledge("ap1", "v2")
        }
        w.onDesk { w.desk.approvals.approve(w.desk.approvals.state.value.approvals!!.single(), null) }
        eventually(message = "decision posted") { w.posted.isNotEmpty() }
        assertEquals("v2", DeskWorld.json.parseToJsonElement(w.posted.single().second).jsonObject["payloadHash"]!!.jsonPrimitive.content)
    }

    @Test
    fun theCardHidesAtOnceAndNothingIsPostedBeforeTheUndoWindowEnds() {
        val w = world(windowMs = 1_500)
        w.record("/api/approvals/ap1/decide", """{"data":{"status":"denied","id":"ap1","decidedAt":"2026-11-30T10:00:00Z","decidedBy":"u1"}}""")
        w.loaded()
        val item = w.desk.approvals.state.value.approvals!!.single()
        w.onDesk { w.desk.approvals.deny(item, "Not this customer", null) }
        assertTrue(w.desk.queue.isInFlight(DecisionKind.APPROVAL, "ap1"))
        Thread.sleep(500)
        assertTrue("posted inside the Undo window", w.posted.isEmpty())
        eventually(message = "posted after the window") { w.posted.isNotEmpty() }
        val body = DeskWorld.json.parseToJsonElement(w.posted.single().second).jsonObject
        assertEquals("deny", body["decision"]!!.jsonPrimitive.content)
        assertEquals("Not this customer", body["reason"]!!.jsonPrimitive.content)
    }

    @Test
    fun undoPutsTheCardBackAndSendsNothing() {
        val w = world(windowMs = 1_000)
        w.record("/api/approvals/ap1/decide", "{}")
        w.loaded()
        val item = w.desk.approvals.state.value.approvals!!.single()
        w.onDesk { w.desk.approvals.approve(item, null) }
        assertTrue(w.onDesk { w.desk.queue.undo(DecisionKind.APPROVAL, "ap1") })
        assertFalse(w.desk.queue.isInFlight(DecisionKind.APPROVAL, "ap1"))
        Thread.sleep(1_500)
        assertTrue(w.posted.isEmpty())
    }

    @Test
    fun aDecisionStillInsideItsWindowIsSentAtOnceWhenTheAppGoesToTheBackground() {
        val w = world(windowMs = 60_000)
        w.record("/api/approvals/ap1/decide", """{"data":{"status":"approved","id":"ap1","decidedAt":"2026-11-30T10:00:00Z","decidedBy":"u1"}}""")
        w.loaded()
        w.onDesk { w.desk.approvals.approve(w.desk.approvals.state.value.approvals!!.single(), null) }
        Thread.sleep(200)
        assertTrue(w.posted.isEmpty())
        w.onDesk { w.desk.onBackground() }
        eventually(message = "flushed") { w.posted.isNotEmpty() }
    }

    @Test
    fun aRefusedDecisionBringsTheCardBackWithTheServersReason() {
        val w = world(windowMs = 50)
        w.server.fail("/api/approvals/ap1/decide", HttpStatusCode.Conflict, "payload_changed")
        w.loaded()
        w.onDesk { w.desk.approvals.approve(w.desk.approvals.state.value.approvals!!.single(), null) }
        eventually(message = "failure shown") { w.desk.approvals.state.value.failures["ap1"] != null }
        assertEquals(Say.Res(R.string.kernel_approvalsUi_err_payloadChanged), w.desk.approvals.state.value.failures["ap1"])
        assertFalse(w.desk.queue.isInFlight(DecisionKind.APPROVAL, "ap1"))
    }

    @Test
    fun grantGoesThroughTheSameWindowToTheScopeRequestRoute() {
        val w = world(windowMs = 50)
        w.record(
            "/api/scope-requests/sr1/decide",
            """{"data":{"id":"sr1","status":"approved","decidedBy":"u1","requestedByType":"agent","requestedScopes":[],"grantedScopes":[],
              "agentGrantedScopes":[],"userGrantedScopes":[],"targetUserId":"u2"}}""",
        )
        w.loaded()
        w.onDesk { w.desk.approvals.grant(w.desk.approvals.state.value.access.single(), null) }
        assertTrue(w.desk.queue.isInFlight(DecisionKind.SCOPE_REQUEST, "sr1"))
        eventually(message = "grant posted") { w.posted.isNotEmpty() }
        assertEquals("approve", DeskWorld.json.parseToJsonElement(w.posted.single().second).jsonObject["decision"]!!.jsonPrimitive.content)
    }

    @Test
    fun anEditRebindsTheCardToTheNewVersion() {
        val w = world()
        w.record(
            "/api/approvals/ap1/payload",
            """{"data":{"id":"ap1","payloadHash":"v9","currentPayload":{"body":"Edited.","to":["ada.martin@example.com"]}}}""",
        )
        w.loaded()
        val item = w.desk.approvals.state.value.approvals!!.single()
        val failure = kotlinx.coroutines.runBlocking { w.desk.approvals.saveEdit(item, mapOf("body" to JsonPrimitive("Edited."))) }
        assertNull(failure)
        assertEquals("v9", w.desk.seen.hashToApprove("ap1", "v9"))
        assertEquals("v9", w.desk.approvals.state.value.approvals!!.single().payloadHash)
        assertEquals(JsonPrimitive("Edited."), DeskWorld.json.parseToJsonElement(w.posted.single().second).jsonObject["fields"]!!.jsonObject["body"])
    }

    @Test
    fun anEditCarriesTheVersionTheEditorOpened() {
        val w = world()
        w.record(
            "/api/approvals/ap1/payload",
            """{"data":{"id":"ap1","payloadHash":"v9","currentPayload":{"body":"Edited.","to":["ada.martin@example.com"]}}}""",
        )
        w.loaded()
        val item = w.desk.approvals.state.value.approvals!!.single()
        kotlinx.coroutines.runBlocking { w.desk.approvals.saveEdit(item, mapOf("body" to JsonPrimitive("Edited."))) }
        val sent = DeskWorld.json.parseToJsonElement(w.posted.single().second).jsonObject
        assertEquals(item.payloadHash, sent["payloadHash"]!!.jsonPrimitive.content)
    }

    @Test
    fun anEditOfAVersionThatMovedOnSaysSoAndOverwritesNothing() {
        val w = world()
        w.server.fail("/api/approvals/ap1/payload", HttpStatusCode.Conflict, "payload_changed")
        w.loaded()
        val item = w.desk.approvals.state.value.approvals!!.single()
        w.onDesk { w.desk.seen.noteShown("ap1", item.payloadHash) }
        val failure = kotlinx.coroutines.runBlocking { w.desk.approvals.saveEdit(item, mapOf("body" to JsonPrimitive("Edited."))) }
        assertEquals(EditFailure(Say.Res(sh.liaison.mobile.R.string.native_agent_editChanged), changed = true), failure)
        assertEquals("the row is untouched", item, w.desk.approvals.state.value.approvals!!.single())
        assertEquals("approve stays on the seen version", item.payloadHash, w.desk.seen.hashToApprove("ap1", item.payloadHash))
    }

    @Test
    fun reloadReadsTheCurrentVersionFromTheServer() {
        val w = world()
        w.loaded()
        w.server.ok("/api/approvals/ap1", """{"data":${AgentFixtures.approvalJson("ap1", hash = "h-new", body = "Someone else's words.")}}""")
        val fresh = kotlinx.coroutines.runBlocking { w.desk.approvals.reread("ap1") }
        assertEquals("h-new", fresh!!.payloadHash)
        assertEquals("h-new", w.desk.approvals.state.value.approvals!!.single().payloadHash)
    }

    @Test
    fun sessionEndForgetsEveryQueuedDecisionWithoutSendingIt() {
        val w = world(windowMs = 1_000)
        w.record("/api/approvals/ap1/decide", "{}")
        w.loaded()
        w.onDesk { w.desk.approvals.approve(w.desk.approvals.state.value.approvals!!.single(), null) }
        w.onDesk { w.desk.sessionEnded() }
        Thread.sleep(1_500)
        assertTrue(w.posted.isEmpty())
        assertNull(w.storedDecisions())
    }

    /** As the server answers: the decidable list holds the head only; the later steps are `deferred`, served by `?bundleId=`. */
    private fun sequenceWorld(stepHash: String = "hs2"): DeskWorld {
        val w = world(approvals = listOf(AgentFixtures.approvalJson("s1", hash = "hs1", bundle = "b1", position = 0)))
        val head = AgentFixtures.approvalJson("s1", hash = "hs1", bundle = "b1", position = 0)
        val decidable = """{"data":[$head]}"""
        w.server.routes["/api/approvals"] = { req ->
            if (req.url.parameters["bundleId"] == "b1") {
                val step2 = AgentFixtures.approvalJson("s2", hash = stepHashNow(), bundle = "b1", position = 1, status = "deferred", title = "Close ticket-1042")
                val step3 = AgentFixtures.approvalJson("s3", hash = "hs3", bundle = "b1", position = 2, status = "deferred", title = "Tag the customer")
                json("""{"data":[$head,$step2,$step3]}""")
            } else {
                json(decidable)
            }
        }
        currentStepHash = stepHash
        return w
    }

    @Volatile private var currentStepHash = "hs2"

    private fun stepHashNow() = currentStepHash

    @Test
    fun aSequenceLoadsItsDeferredStepsAndApproveSendsTheSeenHashOfEachLaterStep() {
        val w = sequenceWorld()
        w.record("/api/approvals/s1/decide", """{"data":{"status":"approved","id":"s1","decidedAt":"2026-11-30T10:00:00Z","decidedBy":"u1"}}""")
        w.loaded()
        eventually(message = "steps loaded") { w.desk.approvals.state.value.bundles.containsKey("b1") }
        val s = w.desk.approvals.state.value
        val head = s.leads().single()
        assertEquals("s1", head.id)
        assertEquals(listOf("s1", "s2", "s3"), s.steps(head).map { it.id })
        assertTrue(s.stepsReady(head))
        // The card drew every step.
        w.onDesk { s.steps(head).forEach { w.desk.seen.noteShown(it.id, it.payloadHash) } }
        w.onDesk { w.desk.approvals.approve(head, null) }
        eventually(message = "posted") { w.posted.isNotEmpty() }
        val body = DeskWorld.json.parseToJsonElement(w.posted.single().second).jsonObject
        assertEquals("hs1", body["payloadHash"]!!.jsonPrimitive.content)
        val steps = body["stepPayloadHashes"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
        assertEquals("every deferred step, as seen, never the head", mapOf("s2" to "hs2", "s3" to "hs3"), steps)
    }

    @Test
    fun aSequenceIsNeverApprovedBeforeItsStepsAreLoaded() {
        val w = sequenceWorld()
        w.server.routes["/api/approvals"] = { req ->
            if (req.url.parameters["bundleId"] != null) {
                json("""{"error":{"message":"down"}}""", HttpStatusCode.ServiceUnavailable)
            } else {
                json("""{"data":[${AgentFixtures.approvalJson("s1", hash = "hs1", bundle = "b1", position = 0)}]}""")
            }
        }
        w.record("/api/approvals/s1/decide", "{}")
        w.loaded()
        val s = w.desk.approvals.state.value
        assertFalse(s.stepsReady(s.leads().single()))
        assertNull(w.onDesk { w.desk.approvals.approve(s.leads().single(), null) })
        Thread.sleep(500)
        assertTrue("nothing sent without the steps' hashes", w.posted.isEmpty())
    }

    @Test
    fun aStepEditedAfterTheCardOpenedIsApprovedOnlyAtTheVersionThePersonRead() {
        val w = sequenceWorld()
        w.record("/api/approvals/s1/decide", """{"data":{"status":"approved","id":"s1","decidedAt":"2026-11-30T10:00:00Z","decidedBy":"u1"}}""")
        w.loaded()
        eventually(message = "steps loaded") { w.desk.approvals.state.value.bundles.containsKey("b1") }
        val first = w.desk.approvals.state.value
        w.onDesk { first.steps(first.leads().single()).forEach { w.desk.seen.noteShown(it.id, it.payloadHash) } }
        // Someone edits step 2; the list reloads.
        currentStepHash = "hs2-edited"
        w.onDesk { w.desk.approvals.refresh() }
        eventually(message = "reloaded") { w.desk.approvals.state.value.bundles["b1"]?.any { it.payloadHash == "hs2-edited" } == true }
        val s = w.desk.approvals.state.value
        val steps = s.steps(s.leads().single())
        assertTrue("the card says it changed", steps.any { w.desk.seen.changedSinceSeen(it.id, it.payloadHash) })
        // "I have read the new version" covers every step.
        w.onDesk { steps.forEach { w.desk.seen.acknowledge(it.id, it.payloadHash) } }
        w.onDesk { w.desk.approvals.approve(s.leads().single(), null) }
        eventually(message = "posted") { w.posted.isNotEmpty() }
        val sent = DeskWorld.json.parseToJsonElement(w.posted.single().second).jsonObject["stepPayloadHashes"]!!.jsonObject
        assertEquals("hs2-edited", sent["s2"]!!.jsonPrimitive.content)
    }

    @Test
    fun aFirstLoadThatFailsIsAFailureNotAnEmptyList() {
        val w = world()
        w.server.fail("/api/approvals", HttpStatusCode.ServiceUnavailable, "unavailable")
        w.onDesk { w.desk.approvals.refresh() }
        eventually(message = "load ended") { !w.desk.approvals.state.value.loading }
        val s = w.desk.approvals.state.value
        assertTrue(s.failed)
        assertNull("never an empty list after a failed load", s.approvals)
    }

    @Test
    fun aSentDecisionsCardStaysGoneWhenTheRefreshAfterItFails() {
        val w = world(windowMs = 0)
        w.record("/api/approvals/ap1/decide", """{"data":{"status":"approved","id":"ap1","decidedAt":"2026-11-30T10:00:00Z","decidedBy":"u1"}}""")
        w.loaded()
        w.server.fail("/api/approvals", HttpStatusCode.ServiceUnavailable, "unavailable")
        w.onDesk { w.desk.approvals.approve(w.desk.approvals.state.value.approvals!!.single(), null) }
        eventually(message = "posted") { w.posted.isNotEmpty() }
        eventually(message = "refresh failed") { w.desk.approvals.state.value.failed }
        Thread.sleep(DecisionQueue.DONE_LINGER_MS + 300)
        assertTrue("the decided card came back undecided", w.desk.approvals.state.value.leads().isEmpty())
    }

    @Test
    fun anEditTheServerMergedWithSomeoneElsesChangeKeepsTheSeenVersion() {
        val w = world()
        // The server merged another person's change to "to" with this person's body edit.
        w.record(
            "/api/approvals/ap1/payload",
            """{"data":{"id":"ap1","payloadHash":"v9","currentPayload":{"body":"Edited.","to":["someone.else@example.com"]}}}""",
        )
        w.loaded()
        val item = w.desk.approvals.state.value.approvals!!.single()
        w.onDesk { w.desk.seen.noteShown("ap1", item.payloadHash) }
        val failure = kotlinx.coroutines.runBlocking { w.desk.approvals.saveEdit(item, mapOf("body" to JsonPrimitive("Edited."))) }
        assertNull(failure)
        assertEquals("approve stays on the version the person saw", item.payloadHash, w.desk.seen.hashToApprove("ap1", "v9"))
        assertTrue(w.desk.seen.changedSinceSeen("ap1", "v9"))
    }

    @Test
    fun payloadFieldsRoundTripAndRefuseInvalidValues() {
        val item = AgentFixtures.approval("ap1")
        val body = item.editableFields.first { it.field == "body" }
        val to = item.editableFields.first { it.field == "to" }
        assertEquals("ada.martin@example.com", PayloadFields.initial(to, item.currentPayload["to"]))
        assertEquals(JsonArray(listOf(JsonPrimitive("a@example.com"), JsonPrimitive("b@example.com"))), PayloadFields.parse(to, "a@example.com, b@example.com"))
        assertNull(PayloadFields.parse(to, "not an address"))
        assertEquals(JsonPrimitive("Hi"), PayloadFields.parse(body, "Hi"))
    }
}
