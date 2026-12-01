// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mail

import io.ktor.http.HttpStatusCode
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.error
import sh.liaison.core.api.json

/** Mail over the web's routes: each folder's query, sealed rows never carrying text, sends at most once. */
class MailClientTest {
    private val row = """{"id":"c1","accountId":"a1","encVersion":0,"isRead":false,"isStarred":false,"labels":["INBOX"],"messageCount":2,"status":"open","subject":"Hello","snippet":"Hi","senderName":"Ada","senderEmail":"ada@example.com","lastMessageAt":"2026-12-01T10:00:00Z"}"""
    private val sealedRow = """{"id":"c2","accountId":"a1","encVersion":1,"encKeyId":1,"contentKeyWrapped":"d3JhcA==","contentKeyEpk":"ZXBr","subjectCiphertext":"c3Vi","snippetCiphertext":"c25p","isRead":true,"isStarred":true,"labels":["SENT"],"messageCount":1,"status":"open","subject":"should not show"}"""

    @Test
    fun foldersSendTheWebsQuery() = runTest {
        val server = FakeServer { json("""{"data":[$row,$sealedRow],"meta":{"limit":25,"total":2,"nextCursor":"n2"}}""") }
        val mail = MailClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val page = mail.list(MailFolder.Inbox, "u1")
        assertEquals("25", server.seen[0].data.url.parameters["limit"])
        assertTrue(server.seen[0].data.url.parameters["status"] == "open")
        assertEquals("n2", page.nextCursor)
        assertEquals(2, page.rows.size)
        mail.list(MailFolder.AssignedToMe, "u1")
        assertEquals("u1", server.seen[1].data.url.parameters["assignedTo"])
        mail.list(MailFolder.Trash, "u1", cursor = "n2")
        assertEquals("trashed", server.seen[2].data.url.parameters["status"])
        assertEquals("n2", server.seen[2].data.url.parameters["cursor"])
        val sent = mail.list(MailFolder.Sent, "u1")
        assertEquals(listOf("c2"), sent.rows.map { it.id }, "Sent keeps the rows labelled SENT")
        val starred = mail.list(MailFolder.Starred, "u1")
        assertEquals("true", server.seen[4].data.url.parameters["isStarred"])
        assertEquals(listOf("c2"), starred.rows.map { it.id })
    }

    @Test
    fun aSealedRowCarriesNoTextAndCachesNone() = runTest {
        val server = FakeServer { json("""{"data":[$sealedRow],"meta":{"limit":25,"total":1}}""") }
        val r = MailClient(server.api(this).also { it.auth.saveSession("A0", "R0") }).list(MailFolder.Inbox, "u1").rows.single()
        assertTrue(r.isSealed)
        assertNull(r.subject)
        assertEquals("c3Vi", r.sealed?.subjectCiphertext)
        val cached = r.forCache()
        assertNull(cached.sealed)
        assertNull(cached.subject)
    }

    @Test
    fun aSendIsSaidMaybeDeliveredNeverRetriedAlone() = runTest {
        var sends = 0
        val server = FakeServer { seen ->
            when {
                seen.path == "/api/mail/drafts" -> json("""{"data":{"id":"d1","accountId":"a1","orgId":"o1","bcc":[],"cc":[],"to":[],"encVersion":0,"htmlBody":"","subject":"","textBody":"","updatedAt":"2026-12-01T00:00:00Z"}}""")
                seen.path == "/api/mail/drafts/d1/send" -> {
                    sends++
                    if (sends == 1) error(HttpStatusCode.Conflict, "mail_send_outcome_unknown") else json("""{"data":{"conversationId":"c9","messageId":"m9"}}""")
                }
                else -> json("{}")
            }
        }
        val mail = MailClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val to = MailAddress.parseList("Ada <ada@example.com>, bob@example.org")!!
        val draft = mail.createDraft("a1", to, emptyList(), idempotencyKey = "k-draft")
        assertEquals("d1", draft)
        assertEquals("k-draft", server.seen[0].header("Idempotency-Key"))
        assertTrue(server.seen[0].body.contains("ada@example.com"))
        assertTrue(!server.seen[0].body.contains("subject"), "the draft holds recipients only")
        assertIs<MailSendResult.MaybeSent>(mail.send(draft, "Hi", "Body", to, emptyList(), emptyList(), idempotencyKey = "k1"))
        assertEquals("k1", server.seen.last().header("Idempotency-Key"))
        val sent = mail.send(draft, "Hi", "Body", to, emptyList(), emptyList(), confirmResend = true, idempotencyKey = "k2")
        assertEquals(MailSendResult.Sent("c9", "m9"), sent)
        assertTrue(server.seen.last().body.contains("\"confirmResend\":true"))
        assertEquals("k2", server.seen.last().header("Idempotency-Key"))
    }

    @Test
    fun aLostAnswerReplaysTheFirstDraftAndSendNeverASecond() = runTest {
        // The server's idempotent replays carry ids only (lib/client-request-key.ts minimalReplay).
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/mail/drafts" -> json("""{"data":{"id":"d1"}}""", HttpStatusCode.OK, "Idempotent-Replay" to "true")
                "/api/mail/drafts/d1/send" -> json("""{"data":{}}""", HttpStatusCode.OK, "Idempotent-Replay" to "true")
                else -> json("{}")
            }
        }
        val mail = MailClient(server.api(this).also { it.auth.saveSession("A0", "R0") })
        val to = MailAddress.parseList("ada@example.com")!!
        assertEquals("d1", mail.createDraft("a1", to, emptyList(), idempotencyKey = "k-draft"))
        assertEquals(MailSendResult.Sent(null, null), mail.send("d1", "Hi", "Body", to, emptyList(), emptyList(), idempotencyKey = "k1"))
    }

    @Test
    fun mailboxJobsCountWhatWaitsAndWhatFailed() = runTest {
        fun job(id: String, status: String) =
            """{"id":"$id","kind":"agent_turn","status":"$status","accountId":null,"payload":{"messageIds":["m1"]},"attempts":0,"claimedBySession":null,"claimedAt":null,"leaseExpiresAt":null,"expiresAt":null,"completedAt":null,"createdAt":"2026-12-01T00:00:00Z","hasResult":false}"""
        val server = FakeServer { json("""{"data":[${job("j1", "pending")},${job("j2", "claimed")},${job("j3", "failed")},${job("j4", "expired")}]}""") }
        val jobs = MailClient(server.api(this).also { it.auth.saveSession("A0", "R0") }).mailboxJobs()
        assertEquals(MailboxJobs(waiting = 2, needsAttention = 2), jobs)
        assertEquals("/api/mailbox/client-jobs", server.seen.single().path)
    }

    @Test
    fun addressesAndContentRules() {
        assertNull(MailAddress.parseList("not an address"))
        assertEquals(listOf("a@b.example"), MailAddress.parseList("a@b.example; A@B.example")!!.map { it.email })
        val atts = listOf(MailAttachment("f1", "x.png", "image/png", 3, "<img1@x>", true))
        assertEquals(MailLoad.Inline("f1"), MailContent.resolve("cid:img1@x", imagesAllowed = false, attachments = atts))
        assertEquals(MailLoad.Block, MailContent.resolve("https://t.example/p.gif", imagesAllowed = false, attachments = atts))
        assertEquals(MailLoad.Proxy("https://t.example/p.gif"), MailContent.resolve("https://t.example/p.gif", imagesAllowed = true, attachments = atts))
        assertEquals(MailLoad.Block, MailContent.resolve("http://t.example/p.gif", imagesAllowed = true, attachments = atts))
        assertEquals(MailLoad.Block, MailContent.resolve("javascript:alert(1)", imagesAllowed = true, attachments = atts))
        assertEquals(2, MailContent.remoteImageCount("<img src='https://a/x'><IMG alt=x SRC=\"http://b/y\"><img src=cid:z>"))
        assertEquals("Re: Hello", MailClient.replySubject("Hello"))
        assertEquals("RE: Hello", MailClient.replySubject("RE: Hello"))
        assertEquals("Fwd: Hello", MailClient.forwardSubject("Hello"))
    }
}
