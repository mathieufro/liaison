// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.tickets

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json
import sh.liaison.core.realtime.RealtimeEvent
import sh.liaison.core.contract.WsServerFrameEventPayload

/** The tickets client: the web's params per view, paging, the server's answer shapes, keys on writes, events. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class TicketsClientTest {
    private fun params(server: FakeServer, i: Int = 0): JsonObject = server.seen[i].json["params"]!!.jsonObject

    @Test
    fun eachViewSendsTheWebsParams() = runTest {
        val server = FakeServer { json("""{"data":{"items":[],"nextCursor":null,"totalCount":0}}""") }
        val api = server.api(this).also { it.auth.saveSession("A0", "R0") }
        val tickets = TicketsClient(api)
        tickets.search(TicketQuery(TicketView.ALL_OPEN))
        val open = params(server)
        assertEquals("all-open", open["smartFilter"]!!.jsonPrimitive.content)
        assertEquals(listOf("open", "awaiting_customer", "awaiting_followup"), open["status"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals("true", open["excludeMergedSources"]!!.jsonPrimitive.content)
        assertEquals("/api/app-tools/tickets/search", server.seen[0].path)
        tickets.search(TicketQuery(TicketView.CLOSED, inboxId = "in1"), cursor = "c2")
        val closed = params(server, 1)
        assertEquals(listOf("closed"), closed["status"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertTrue(closed.containsKey("closedAfter"))
        assertEquals("in1", closed["inboxId"]!!.jsonPrimitive.content)
        assertEquals("in1", closed["sourceInboxId"]!!.jsonPrimitive.content)
        assertEquals("c2", closed["cursor"]!!.jsonPrimitive.content)
    }

    @Test
    fun aSearchLooksAcrossEveryTicket() = runTest {
        val server = FakeServer { json("""{"data":{"items":[],"nextCursor":null,"totalCount":0}}""") }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        tickets.search(TicketQuery(TicketView.CLOSED, inboxId = "in1", text = "  refund "))
        val p = params(server)
        assertEquals("refund", p["query"]!!.jsonPrimitive.content)
        assertNull(p["smartFilter"])
        assertNull(p["status"])
        assertNull(p["inboxId"])
        assertNull(p["closedAfter"])
    }

    @Test
    fun countsAskForTheTotalOnly() = runTest {
        val server = FakeServer { json("""{"data":{"items":[],"nextCursor":null,"totalCount":42}}""") }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(42, tickets.count(TicketView.NEEDS_ATTENTION))
        assertEquals("true", params(server)["countOnly"]!!.jsonPrimitive.content)
        assertNull(params(server)["limit"])
    }

    @Test
    fun readsTheServersSearchRowAndDetail() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/app-tools/tickets/search" -> json(SEARCH)
                else -> json(DETAIL)
            }
        }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val page = tickets.search(TicketQuery())
        val row = page.items.single()
        assertEquals("ACME-T-12", row.handle)
        assertEquals("Ada Customer", row.party)
        assertTrue(row.unread)
        assertTrue(row.waitingOnUs)
        assertEquals("cur-2", page.nextCursor)
        val detail = tickets.get("t1")
        assertEquals("Shipping", detail.ticket!!.categoryLabel)
        assertEquals(listOf("u2"), detail.ticket!!.readByRecent.map { it.userId })
        val (reply, note) = detail.messages.items
        assertEquals(listOf("ada@example.com"), reply.to)
        assertEquals(listOf("cc@example.com"), reply.cc)
        assertEquals("Lin's agent", reply.authorName)
        assertTrue(note.isNote)
        assertEquals(emptyList(), note.cc)
        assertEquals("invoice.pdf", reply.attachments.single().filename)
        val get = params(server, 1)
        assertEquals("t1", get["ticketId"]!!.jsonPrimitive.content)
        assertEquals("true", get["stripQuoted"]!!.jsonPrimitive.content)
    }

    @Test
    fun aDraftWaitingForApprovalIsRead() = runTest {
        val server = FakeServer { json(DETAIL_WITH_DRAFT) }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val draft = tickets.get("t1").pendingReplyDrafts.single()
        assertEquals("ap-1", draft.approvalId)
        assertEquals("Hello Ada, we found it.", draft.textBody)
        assertEquals("Lin's agent", draft.agent?.name)
        assertEquals("u1", draft.requestedBy?.userId)
    }

    @Test
    fun snakeCaseAdminRowsAreRead() = runTest {
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/app-tools/tickets/inboxes.list" -> json("""{"data":[{"id":"in1","kind":"mailbox","name":"Support","email_address":"help@acme.test","connected_account_id":"ca1","is_default_for_create":true,"archived_at":null}]}""")
                "/api/app-tools/tickets/categories.list" -> json("""{"data":[{"id":"c1","parent_id":null,"name":"Shipping","sort_order":2,"archived_at":null}]}""")
                "/api/app-tools/tickets/templates.list" -> json("""{"data":[{"id":"r1","name":"Thanks","category":null,"body_text":"Thank you!","created_at":"2026-01-01T00:00:00Z"}]}""")
                "/api/app-tools/mail/listAccounts" -> json("""{"data":{"accounts":[{"id":"ma1","provider":"gmail","emailAddress":"lin@acme.test","displayName":"Lin","syncStatus":"active","ownerType":"user"},{"id":"ma2","provider":"imap","emailAddress":"help@acme.test","ownerType":"org"}],"note":"Only what this person can use"}}""")
                else -> json("""{"data":[{"team":"North","openCount":3,"totalCount":9}]}""")
            }
        }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals("ca1", tickets.inboxes().single().connectedAccountId)
        assertEquals(2, tickets.categories().single().sortOrder)
        assertEquals("Thank you!", tickets.templates().single().bodyText)
        assertEquals(3, tickets.teams().single().openCount)
        assertEquals(listOf("ma1"), tickets.ownMailAccounts().map { it.id }, "convert sends from a personal mailbox only")
    }

    @Test
    fun writesCarryTheirRequestKeyAndAParkedReplyIsPending() = runTest {
        val server = FakeServer { seen ->
            if (seen.path.endsWith("/reply")) json("""{"data":{"blocked":{"approvalRequestId":"ap1"}}}""") else json("""{"data":{"ok":true}}""")
        }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val key = TicketsClient.newRequestKey()
        val sent = tickets.reply("t1", "Hello <b>\n\nBye", key, cc = listOf("cc@example.com"), attachmentSessionId = "s1")
        assertEquals("ap1", assertIs<TicketWrite.Pending>(sent).approvalRequestId)
        val seen = server.seen.single()
        assertEquals(key, seen.header("Idempotency-Key"))
        val p = params(server)
        assertEquals("<p>Hello &lt;b&gt;</p><p>Bye</p>", p["htmlBody"]!!.jsonPrimitive.content)
        assertEquals("s1", p["attachmentSessionId"]!!.jsonPrimitive.content)
        assertEquals("cc@example.com", p["cc"]!!.jsonArray.single().jsonPrimitive.content)
        // A retry after a lost answer re-sends the same key.
        tickets.addNote("t1", "note", key)
        assertEquals(key, server.seen[1].header("Idempotency-Key"))
        assertEquals(key, params(server, 1)["idempotencyKey"]!!.jsonPrimitive.content)
        assertIs<TicketWrite.Done>(tickets.assign("t1", null))
        assertEquals(JsonNull, params(server, 2)["assignedTo"])
        tickets.mergeInto("t1", "ACME-T-3", TicketsClient.newRequestKey())
        assertEquals("/api/app-tools/tickets/merge", server.seen[3].path)
        assertEquals(JsonArray(listOf(kotlinx.serialization.json.JsonPrimitive("t1"))), params(server, 3)["sourceTicketIds"])
        tickets.moveToInbox("t1", "in2")
        assertEquals("/api/app-tools/tickets/ticketsMove", server.seen[4].path)
        tickets.setTeam("t1", "North")
        assertEquals("/api/app-tools/tickets/setTeam", server.seen[5].path)
    }

    @Test
    fun aRefusalIsTheServersError() = runTest {
        val server = FakeServer { error(HttpStatusCode.ServiceUnavailable, "SEARCH_UNAVAILABLE") }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val e = assertFailsWith<ApiError> { tickets.search(TicketQuery(text = "x")) }
        assertFalse(e is ApiError.Decode)
    }

    @Test
    fun realtimeFramesOfTheTicketsAppAreRead() {
        fun ev(entity: String, action: String, id: String?, data: String) = RealtimeEvent.Event(
            1,
            WsServerFrameEventPayload(action = action, app = "tickets", entity = entity, entityId = id, data = kotlinx.serialization.json.Json.parseToJsonElement(data)),
        )
        assertEquals(TicketChange.Conversation("t1", "m1", "create"), TicketChange.of(ev("message", "create", "m1", """{"id":"m1","ticketId":"t1"}""")))
        assertEquals(TicketChange.Conversation("t1", "n1", "create"), TicketChange.of(ev("note", "create", "n1", """{"id":"n1","ticketId":"t1"}""")))
        assertEquals("t2", assertIs<TicketChange.TicketChanged>(TicketChange.of(ev("ticket", "update", "t2", """{"status":"closed"}"""))).ticketId)
        assertEquals(TicketChange.Sla("t3"), TicketChange.of(ev("sla", "breach", "t3", """{"ticketId":"t3"}""")))
        assertEquals(TicketChange.Lists("team"), TicketChange.of(ev("team", "rename", null, "{}")))
        assertEquals(TicketChange.Resync, TicketChange.of(RealtimeEvent.ResyncRequired))
        assertNull(TicketChange.of(RealtimeEvent.Event(1, WsServerFrameEventPayload(action = "create", app = "kernel", entity = "message", data = JsonObject(emptyMap())))))
    }

    private fun approval(text: String, status: String = "pending", hash: String = "h-now") =
        """{"data":{"id":"ap1","handle":"A-1","createdAt":"2026-12-01T00:00:00Z","expiresAt":"2026-12-08T00:00:00Z","currentPayload":{"ticketId":"t1","textBody":"$text"},"editableFields":[],"notifyUserIds":[],"originatingThreadId":"th1","threadId":"th1","payloadHash":"$hash","requestedBy":{"id":"u2"},"requester":{"id":"ag1","kind":"agent","name":"Support"},"status":"$status","toolName":"tickets:reply"}}"""

    @Test
    fun aDraftIsApprovedOnlyAsTheCardShowedIt() = runTest {
        var text = "We refund you today."
        val server = FakeServer { seen ->
            if (seen.data.method.value == "GET") json(approval(text))
            else json("""{"data":{"status":"approved","id":"ap1","decidedAt":"2026-12-01T00:00:00Z","decidedBy":"u1"}}""")
        }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(DraftDecision.APPROVED, tickets.approveDraft("ap1", "We refund you today."))
        val decide = server.seen.last()
        assertEquals("/api/approvals/ap1/decide", decide.path)
        assertEquals("h-now", decide.bodyString("payloadHash"), "bound to the version just read")
        // Rewritten in place since the card drew it: nothing is approved.
        text = "We refund you next month."
        val before = server.seen.size
        assertEquals(DraftDecision.CHANGED, tickets.approveDraft("ap1", "We refund you today."))
        assertEquals(before + 1, server.seen.size, "only the read, no decide")
    }

    @Test
    fun aDraftChangedBetweenTheReadAndTheDecideIsNotApproved() = runTest {
        val server = FakeServer { seen ->
            if (seen.data.method.value == "GET") json(approval("Hello"))
            else error(HttpStatusCode.Conflict, "payload_changed")
        }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(DraftDecision.CHANGED, tickets.approveDraft("ap1", "Hello"))
    }

    @Test
    fun aSecondApproverOrADecidedDraft() = runTest {
        var status = "pending"
        val server = FakeServer { seen ->
            if (seen.data.method.value == "GET") json(approval("Hello", status))
            else json("""{"data":{"status":"pending","id":"ap1","approvalsRecorded":1,"approvalsRequired":2,"decidedAt":"2026-12-01T00:00:00Z","decidedBy":"u1"}}""")
        }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        assertEquals(DraftDecision.AWAITING_SECOND, tickets.approveDraft("ap1", "Hello"))
        status = "approved"
        assertEquals(DraftDecision.GONE, tickets.approveDraft("ap1", "Hello"))
    }

    @Test
    fun setAudienceRunsTheToolWithAKey() = runTest {
        val server = FakeServer { json("""{"data":{"ok":true}}""") }
        val tickets = TicketsClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        tickets.setAudience("t1", "b2b", key = "k1")
        tickets.setAudience("t2", null)
        assertEquals("/api/app-tools/tickets/setAudience", server.seen[0].path)
        assertEquals("b2b", params(server)["audience"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, params(server, 1)["audience"])
    }

    companion object {
        // The camelCase projection tickets:search and tickets:get answer (projection.ts).
        const val SEARCH = """{"data":{"items":[{"id":"t1","handle":"ACME-T-12","subject":"Parcel lost","status":"open","priority":"normal","channel":"email","team":null,"audience":"b2c","sensitivity":"normal","categoryId":null,"categoryName":null,"contactId":"c1","assignedTo":null,"replyToken":"rt","sourceAccountId":"ca1","sourceInboxId":"in1","slaTargetSeconds":86400,"slaDeadline":"2026-12-02T10:00:00.000Z","slaElapsedSeconds":10,"slaBreachedAt":null,"lastInboundAt":"2026-12-01T09:00:00.000Z","lastOutboundAt":null,"lastMessageAt":"2026-12-01T09:00:00.000Z","messageCount":1,"summaryStatus":"none","summaryMessageCount":0,"createdAt":"2026-12-01T09:00:00.000Z","updatedAt":"2026-12-01T09:00:00.000Z","unread":true,"readByCount":0,"readByRecent":[],"contact":{"id":"c1","name":"Ada Customer","email":"ada@example.com","avatarUrl":null},"requester":{"name":"Ada","email":"ada@example.com"}}],"nextCursor":"cur-2","totalCount":31}}"""
        const val DETAIL_WITH_DRAFT = """{"data":{"ticket":{"id":"t1","handle":"ACME-T-12"},"messages":{"items":[],"nextCursor":null},"composeSignatureText":null,"totalMessageCount":0,"pendingReplyDrafts":[{"approvalId":"ap-1","textBody":"Hello Ada, we found it.","requestedBy":{"userId":"u1","name":"Lin"},"agent":{"id":"ag-1","name":"Lin's agent"},"createdAt":"2026-12-01T09:40:00.000Z"}]}}"""
        const val DETAIL = """{"data":{"ticket":{"id":"t1","handle":"ACME-T-12","subject":"Parcel lost","status":"awaiting_customer","priority":"high","categoryId":"c9","categoryName":"Shipping","category":{"id":"c9","name":"Shipping"},"assignedTo":"u1","assignee":{"id":"u1","name":"Lin"},"readByCount":1,"readByRecent":[{"userId":"u2","name":"Sam","readAt":"2026-12-01T10:00:00.000Z"}],"summaryStatus":"ready","summaryText":"Lost parcel."},"messages":{"items":[{"id":"m2","ticketId":"t1","kind":"outbound","fromEmail":"help@acme.test","fromName":"Acme","authorName":"Lin's agent","approvedBy":"u1","approverName":"Lin","toEmails":["ada@example.com"],"ccEmails":[{"email":"cc@example.com","name":null}],"textBody":"We are on it.","htmlBody":"<p>We are on it.</p>","sentAt":"2026-12-01T09:30:00.000Z","createdBy":"u1","createdAt":"2026-12-01T09:30:00.000Z","attachments":[{"id":"f1","filename":"invoice.pdf","mimeType":"application/pdf","sizeBytes":2048,"disposition":"attachment"}]},{"id":"n1","ticketId":"t1","kind":"note","authorName":"Lin","toEmails":[],"ccEmails":["x@example.com"],"textBody":"Checked the carrier.","createdAt":"2026-12-01T09:20:00.000Z","createdBy":"u1"}],"nextCursor":null},"composeSignatureText":"-- Acme"}}"""
    }
}

class TicketPermissionsTest {
    @Test
    fun scopesShowOnlyTheAllowedActions() {
        val support = TicketPermissions.of(listOf("tickets:tickets:read", "tickets:tickets:write", "tickets:tickets:reply"))
        assertTrue(support.write && support.reply)
        assertFalse(support.close)
        assertTrue(TicketPermissions.of(listOf("tickets:tickets")).close, "a parent scope grants its actions")
        assertTrue(TicketPermissions.of(listOf("*")).close)
        assertEquals(TicketPermissions.NONE, TicketPermissions.of(emptyList()))
    }
}
