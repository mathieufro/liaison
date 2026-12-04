// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import io.ktor.http.HttpStatusCode
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.liaison.core.mail.MailClient
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.platform.InMemorySecureStore
import sh.liaison.mobile.PROFILE_JSON
import sh.liaison.mobile.TestWorld
import sh.liaison.mobile.eventually
import sh.liaison.mobile.json
import sh.liaison.mobile.signInWithPassword
import sh.liaison.mobile.threads.PickedFile

/**
 * The mail models against a fake server with the server's shapes and the shared
 * crypto vectors' private mailbox: a sealed row reads "Encrypted message" until
 * the mailbox unlocks, opens in memory, and loses its text again on lock; the
 * composer sends one draft at most once, never a removed file, nothing offline.
 */
class MailModelsTest {
    private val worlds = mutableListOf<TestWorld>()
    private var offline = false
    private val v: JsonObject by lazy {
        Json.parseToJsonElement(File("../core/src/commonTest/resources/mailbox-crypto-vectors.json").readText()).jsonObject
    }

    @After
    fun tearDown() = worlds.forEach { it.close() }

    private fun world(setup: (TestWorld) -> Unit = {}): TestWorld {
        val w = TestWorld().also { worlds += it }
        setup(w)
        w.signInWithPassword()
        return w
    }

    private fun sealedConversationJson(): String {
        val s = v["conversations"]!!.jsonArray[0].jsonObject["sealed"]!!.jsonObject
        return """{"id":${s["id"]},"accountId":"11111111-1111-4111-8111-aaaaaaaaaaaa","encVersion":1,"encKeyId":${s["encKeyId"]},"contentKeyWrapped":${s["contentKeyWrapped"]},"contentKeyEpk":${s["contentKeyEpk"]},"subjectCiphertext":${s["subjectCiphertext"]},"snippetCiphertext":${s["snippetCiphertext"]},"isRead":false,"isStarred":false,"labels":["INBOX"],"messageCount":1,"status":"open","senderName":"Ada","lastMessageAt":"2026-12-01T09:00:00Z"}"""
    }

    private fun keyringJson(): String {
        val att = v["attestation"]!!.jsonObject["signature"]!!.jsonPrimitive.content
        val identities = buildJsonArray {
            for (e in v["keyring"]!!.jsonArray) {
                val o = e.jsonObject
                add(buildJsonObject {
                    put("id", "i1"); put("keyId", o["keyId"]!!); put("status", o["status"]!!)
                    put("ecdhPublicKey", o["ecdhSpki"]!!); put("signPublicKey", o["signSpki"]!!); put("attestation", att)
                    put("createdAt", "2026-12-01T00:00:00Z"); put("wrappedEcdhPrivate", o["wrappedEcdhPrivate"]!!)
                    put("wrappedSignPrivate", o["wrappedSignPrivate"]!!); put("ecdhWrapIv", o["ecdhWrapIv"]!!); put("signWrapIv", o["signWrapIv"]!!)
                })
            }
        }
        return """{"data":{"identities":$identities,"wraps":[{"id":"wrap-passphrase","type":"passphrase","createdAt":"2026-12-01T00:00:00Z"}]}}"""
    }

    /** The person's own private mailbox, as GET /api/mail/accounts lists it: what makes the unlock offered (P8-F40). */
    private fun ownPrivateAccountsJson(): String {
        val user = v["userId"]!!.jsonPrimitive.content
        return """{"data":[{"id":"11111111-1111-4111-8111-aaaaaaaaaaaa","emailAddress":"ada@acme.example","provider":"gmail","ownerType":"user","ownerId":"$user","syncStatus":"idle","unreadCount":0,"messagesSynced":1,"allowedImageSenderDomains":[],"encryptionState":"ready"}]}"""
    }

    @Test
    fun aSealedRowOpensOnlyWhileUnlocked() {
        val w = world { w ->
            w.server.ok("/api/mail/conversations", """{"data":[${sealedConversationJson()}],"meta":{"limit":25,"total":1}}""")
            w.server.ok("/api/mail/accounts", ownPrivateAccountsJson())
            w.server.ok("/api/mailbox-keys/me", keyringJson())
            val wrap = v["wraps"]!!.jsonObject["passphrase"]!!.jsonObject
            w.server.ok("/api/mailbox-keys/wraps/wrap-passphrase/blob", """{"data":{"wrappedAccountKey":${wrap["wrappedAccountKey"]},"kdfParams":${wrap["kdfParams"]}}}""")
        }
        val api = w.app.workspace.value!!.connection.api
        val controller = MailboxController(api, JcaMailboxCrypto(), v["userId"]!!.jsonPrimitive.content, InMemorySecureStore(), { "2026-12-01T00:00:00Z" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.IO))
        val model = MailListModel(MailClient(api), controller, w.scope, { offline }, null, { "u1" })
        w.onModel { model.open() }
        eventually(message = "rows") { model.state.value.rows?.size == 1 && controller.state.value.status == MailboxStatus.LOCKED }
        val row = model.state.value.rows!!.single()
        assertTrue(row.isSealed)
        assertNull("the server's ciphertext is never shown as a subject", row.subject)
        assertTrue(model.state.value.opened.isEmpty())
        val unlocked = runBlocking { controller.unlock(controller.state.value.options.single()) { v["passphrase"]!!.jsonPrimitive.content } }
        assertTrue(unlocked)
        eventually(message = "opened in memory") { model.state.value.opened[row.id]?.subject == "Conversation subject" }
        runBlocking { controller.lock() }
        eventually(message = "dropped on lock") { model.state.value.opened.isEmpty() }
        assertFalse(controller.session.isUnlocked())
    }

    /** P8-F40: a mode switch made elsewhere (a mail:account event) moves the unlock banner at once. */
    @Test
    fun anAccountEventMovesTheUnlockWithTheMailboxMode() {
        val w = world { w ->
            w.server.ok("/api/mail/conversations", """{"data":[],"meta":{"limit":25,"total":0}}""")
            w.server.ok("/api/mail/accounts", ownPrivateAccountsJson())
            w.server.ok("/api/mailbox-keys/me", keyringJson())
        }
        val api = w.app.workspace.value!!.connection.api
        val controller = MailboxController(api, JcaMailboxCrypto(), v["userId"]!!.jsonPrimitive.content, InMemorySecureStore(), { "2026-12-01T00:00:00Z" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.IO))
        val model = MailListModel(MailClient(api), controller, w.scope, { offline }, null, { "u1" })
        w.onModel { model.open() }
        eventually(message = "private: the unlock is offered") { controller.state.value.status == MailboxStatus.LOCKED }
        w.server.ok("/api/mail/accounts", ownPrivateAccountsJson().replace("\"encryptionState\":\"ready\"", "\"encryptionState\":\"managed\""))
        w.onModel { model.onMailEvent("account") }
        eventually(message = "made transparent elsewhere: nothing to unlock") { controller.state.value.status == MailboxStatus.NOT_ENROLLED }
    }

    private fun mailboxWorld(extra: (TestWorld) -> Unit = {}): TestWorld = world { w ->
        w.server.ok("/api/mail/conversations", """{"data":[${sealedConversationJson()}],"meta":{"limit":25,"total":1}}""")
        w.server.ok("/api/mailbox-keys/me", keyringJson())
        val wrap = v["wraps"]!!.jsonObject["passphrase"]!!.jsonObject
        w.server.ok("/api/mailbox-keys/wraps/wrap-passphrase/blob", """{"data":{"wrappedAccountKey":${wrap["wrappedAccountKey"]},"kdfParams":${wrap["kdfParams"]}}}""")
        extra(w)
    }

    /** MSEC-4: "Add a server" leaves this workspace through onboarding: its unlocked mailbox's keys are zeroed. */
    @Test
    fun addingAServerZeroesTheUnlockedMailbox() {
        val user = v["userId"]!!.jsonPrimitive.content
        val w = mailboxWorld {
            it.server.ok("/api/mail/accounts", "{\"data\":[]}")
            it.server.ok("/api/users/me", PROFILE_JSON.replace("\"id\":\"u1\"", "\"id\":\"$user\""))
        }
        eventually(message = "profile") { w.app.workspace.value!!.profile.value?.userId == user }
        val controller = w.app.workspace.value!!.mailbox
        runBlocking { controller.load() }
        assertTrue(runBlocking { controller.unlock(controller.state.value.options.single()) { v["passphrase"]!!.jsonPrimitive.content } })
        assertTrue(controller.session.isUnlocked())
        w.onModel { w.app.addServer() }
        assertFalse("the keys go with the workspace", controller.session.isUnlocked())
    }

    /** MSEC-6: an open that finishes after the lock is dropped, never shown under a lock. */
    @Test
    fun anOpenThatFinishesAfterTheLockIsDropped() {
        val w = mailboxWorld { it.server.ok("/api/mail/accounts", ownPrivateAccountsJson()) }
        val api = w.app.workspace.value!!.connection.api
        val real = JcaMailboxCrypto()
        val hit = java.util.concurrent.atomic.AtomicBoolean(false)
        lateinit var session: MailboxSession
        // The lock lands right after the row's key agreement (the first one is the open's:
        // an unlock agrees nothing): the shared secret is already derived, so the open
        // itself still succeeds after the lock.
        val racing = object : sh.liaison.core.mailbox.crypto.MailboxCrypto by real {
            override fun p256Agree(privatePkcs8: ByteArray, publicXy: ByteArray): ByteArray? {
                val shared = real.p256Agree(privatePkcs8, publicXy)
                if (hit.compareAndSet(false, true)) session.lockNow()
                return shared
            }
        }
        session = MailboxSession(racing, Dispatchers.IO)
        val controller = MailboxController(api, JcaMailboxCrypto(), v["userId"]!!.jsonPrimitive.content, InMemorySecureStore(), { "t" }, session)
        val model = MailListModel(MailClient(api), controller, w.scope, { offline }, null, { "u1" })
        w.onModel { model.open() }
        eventually(message = "rows") { model.state.value.rows?.size == 1 && controller.state.value.status == MailboxStatus.LOCKED }
        assertTrue(runBlocking { controller.unlock(controller.state.value.options.single()) { v["passphrase"]!!.jsonPrimitive.content } })
        eventually(message = "the open ran") { hit.get() }
        Thread.sleep(300)
        assertFalse(session.isUnlocked())
        assertTrue("a late open leaves no text behind", model.state.value.opened.isEmpty())
    }

    /** MSEC-7: a conversation opened from a push or a link, before the list loaded its accounts, is still checked. */
    @Test
    fun aDeepLinkedConversationIsCheckedBeforeTheListLoads() {
        val account = """{"id":"11111111-1111-4111-8111-aaaaaaaaaaaa","emailAddress":"ada@acme.example","displayName":"Ada","provider":"gmail","ownerType":"user","syncStatus":"idle","unreadCount":0,"messagesSynced":1,"allowedImageSenderDomains":[],"encryptionState":"ready"}"""
        val message = """{"id":"plain-1","conversationId":"c-1","accountId":"11111111-1111-4111-8111-aaaaaaaaaaaa","direction":"inbound","encVersion":0,"subject":"stripped","textBody":"the server can read this","isRead":true,"isStarred":false,"labels":["INBOX"],"messageReferences":[],"attachments":[],"toAddresses":[],"ccAddresses":[],"bccAddresses":[],"fromAddress":{"email":"x@example.com"},"sentAt":"2026-12-01T09:00:00Z"}"""
        val w = mailboxWorld { w ->
            w.server.ok("/api/mail/accounts", "{\"data\":[$account]}")
            w.server.ok("/api/mail/conversations/c-1", """{"data":{"conversation":{"id":"c-1","accountId":"11111111-1111-4111-8111-aaaaaaaaaaaa","encVersion":0,"isRead":true,"isStarred":false,"labels":["INBOX"],"messageCount":1,"status":"open"},"messages":[$message],"discussionMarkers":[]}}""")
        }
        val api = w.app.workspace.value!!.connection.api
        val controller = MailboxController(api, JcaMailboxCrypto(), v["userId"]!!.jsonPrimitive.content, InMemorySecureStore(), { "2026-12-01T00:00:00Z" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.IO))
        runBlocking { controller.load() }
        assertTrue(runBlocking { controller.unlock(controller.state.value.options.single()) { v["passphrase"]!!.jsonPrimitive.content } })
        // The list never loaded: no accounts known when the conversation answers.
        val model = MailConversationModel("c-1", MailClient(api), controller, w.scope, { offline }, { emptyList() }, {})
        w.onModel { model.open() }
        eventually(message = "the stripped message raises the alarm") {
            controller.state.value.findings.any { it.kind == "unsealed-row" && it.subject == "plain-1" }
        }
    }

    private val drafts = CopyOnWriteArrayList<String>()
    private val sends = CopyOnWriteArrayList<String>()
    private val sendKeys = CopyOnWriteArrayList<String>()
    private val draftKeys = CopyOnWriteArrayList<String>()
    private val deletes = CopyOnWriteArrayList<String>()

    private fun composeWorld(sendAnswers: MutableList<Pair<HttpStatusCode, String>>): TestWorld = world { w ->
        w.server.routes["/api/mail/drafts"] = { req ->
            drafts += w.server.bodyOf(req)
            draftKeys += req.headers["Idempotency-Key"].orEmpty()
            json("""{"data":{"id":"d${drafts.size}","accountId":"a1","orgId":"o1","bcc":[],"cc":[],"to":[],"encVersion":0,"htmlBody":"","subject":"","textBody":"","updatedAt":"2026-12-01T00:00:00Z"}}""")
        }
        w.server.routes["/api/mail/drafts/d1/send"] = { req ->
            sends += w.server.bodyOf(req)
            sendKeys += req.headers["Idempotency-Key"].orEmpty()
            val (status, body) = synchronized(sendAnswers) { if (sendAnswers.size > 1) sendAnswers.removeAt(0) else sendAnswers.first() }
            json(body, status)
        }
    }

    private fun composer(w: TestWorld, sent: MutableList<String?> = mutableListOf()): MailComposeModel {
        val client = MailClient(w.app.workspace.value!!.connection.api)
        return MailComposeModel(
            client = client,
            scope = w.scope,
            offline = { offline },
            upload = { draftId, file, _ -> "file-${file.name}-$draftId" },
            removeFile = { deletes += it },
            initial = ComposeState(accountId = "a1", to = "bob@example.org", subject = "Hello", body = "Text"),
            onSent = { sent += it },
        )
    }

    @Test
    fun aSendAfterAFailureSendsTheSameDraftOnce() {
        val answers = mutableListOf(
            HttpStatusCode.InternalServerError to """{"error":{"message":"down"}}""",
            HttpStatusCode.OK to """{"data":{"conversationId":"c9","messageId":"m9"}}""",
        )
        val w = composeWorld(answers)
        val sent = mutableListOf<String?>()
        val c = composer(w, sent)
        w.onModel { c.send() }
        eventually(message = "failed") { c.state.value.error == ComposeError.FAILED }
        w.onModel { c.send() }
        eventually(message = "sent") { c.state.value.sent }
        assertEquals("one draft, whatever the presses", 1, drafts.size)
        assertEquals(2, sends.size)
        assertEquals(listOf<String?>("c9"), sent)
        assertFalse("the draft carries recipients only", drafts.single().contains("Text"))
        assertEquals("the press after a 5xx reuses the send's Idempotency-Key", 1, sendKeys.toSet().size)
        assertTrue(sendKeys.all { it.isNotBlank() } && draftKeys.single().isNotBlank())
    }

    @Test
    fun aMaybeDeliveredSendAsksBeforeSendingAgain() {
        val answers = mutableListOf(
            HttpStatusCode.Conflict to """{"error":{"code":"mail_send_outcome_unknown","message":"maybe"}}""",
            HttpStatusCode.OK to """{"data":{"conversationId":"c9","messageId":"m9"}}""",
        )
        val w = composeWorld(answers)
        val c = composer(w)
        w.onModel { c.send() }
        eventually(message = "maybe sent") { c.state.value.maybeSent }
        assertFalse(sends.single().contains("confirmResend"))
        w.onModel { c.sendAgain() }
        eventually(message = "sent") { c.state.value.sent }
        assertTrue(sends.last().contains("\"confirmResend\":true"))
    }

    @Test
    fun aReplayedSendIsSentAndNamesNoConversation() {
        // The first answer was lost; the server's replay of the first 2xx carries ids only.
        val w = composeWorld(mutableListOf(HttpStatusCode.OK to """{"data":{}}"""))
        val sent = mutableListOf<String?>()
        val c = composer(w, sent)
        w.onModel { c.send() }
        eventually(message = "sent") { c.state.value.sent }
        assertEquals(listOf<String?>(null), sent)
    }

    @Test
    fun aRemovedFileIsDeletedBeforeTheSendAndNothingGoesOffline() {
        val w = composeWorld(mutableListOf(HttpStatusCode.OK to """{"data":{"conversationId":"c9","messageId":"m9"}}"""))
        val c = composer(w)
        w.onModel { c.attach(PickedFile("a.pdf", "application/pdf", byteArrayOf(1, 2))) }
        eventually(message = "uploaded") { c.state.value.files.singleOrNull()?.fileId != null }
        val local = c.state.value.files.single().localId
        w.onModel { c.remove(local) }
        eventually(message = "removed") { c.state.value.files.isEmpty() }
        assertEquals(listOf("file-a.pdf-d1"), deletes)
        offline = true
        w.onModel { c.send() }
        eventually(message = "refused offline") { c.state.value.error == ComposeError.OFFLINE }
        assertTrue(sends.isEmpty())
        offline = false
        w.onModel { c.send() }
        eventually(message = "sent") { c.state.value.sent }
        assertEquals(1, drafts.size)
    }

    @Test
    fun repliesGoToTheSenderAndForwardsCarryTheText() {
        val message = sh.liaison.core.mail.MailMessage(
            id = "m1", conversationId = "c1", accountId = "a1", direction = "inbound",
            from = sh.liaison.core.mail.MailAddress("ada@example.com", "Ada"),
            to = listOf(sh.liaison.core.mail.MailAddress("me@acme.example"), sh.liaison.core.mail.MailAddress("lin@example.com")),
            cc = listOf(sh.liaison.core.mail.MailAddress("cc@example.com")),
            sentAt = "2026-12-01T09:00:00Z", subject = "Order", textBody = "Where is it?", htmlBody = null,
            attachments = emptyList(), isRead = true, sentBy = null, isSealed = false, sealed = null,
        )
        val account = sh.liaison.core.mail.MailAccount("a1", "me@acme.example", null, true, 0, "idle", null, false, null, emptyList())
        val source = MailConversationState(row = sh.liaison.core.mail.MailRow("c1", "a1", subject = "Order"), messages = listOf(message))
        val reply = initialCompose(ComposeMode.REPLY, listOf(account), source, message)
        assertEquals("ada@example.com", reply.to)
        assertEquals("Re: Order", reply.subject)
        val all = initialCompose(ComposeMode.REPLY_ALL, listOf(account), source, message)
        assertEquals("ada@example.com, lin@example.com", all.to)
        assertEquals("cc@example.com", all.cc)
        val fwd = initialCompose(ComposeMode.FORWARD, listOf(account), source, message)
        assertEquals("", fwd.to)
        assertTrue(fwd.body.contains("> Where is it?"))
    }
}
