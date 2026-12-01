// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox

import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import java.io.File
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.fail
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.TEST_CLIENT
import sh.liaison.core.api.TEST_SERVER
import sh.liaison.core.api.json
import sh.liaison.core.auth.AuthStore
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.WsClientFrameStatus
import sh.liaison.core.mail.MailClient
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mailbox.agent.AgentMailAccess
import sh.liaison.core.mailbox.agent.ClientJob
import sh.liaison.core.mailbox.agent.MailboxAgentRuntime
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto
import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxErrorCode
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.SealedMessagePayload
import sh.liaison.core.platform.InMemorySecureStore

/**
 * The agent runtime against a fake server, with the shared vectors' keyring and
 * sealed messages: P4 mail security review batch 2 (MSEC2-1, -3, -4) and the
 * functional gaps it designed (a: reads by id, b: search and attachments, c:
 * turns another app started). Each test fails on the code before its fix.
 */
class MailboxAgentRuntimeTest {
    private val v: JsonObject by lazy {
        Json.parseToJsonElement(File(System.getProperty("liaison.mailboxVectors")).readText()).jsonObject
    }
    private val relaxed = Json { ignoreUnknownKeys = true }
    private val passphrase get() = v["passphrase"]!!.jsonPrimitive.content
    private val userId get() = v["userId"]!!.jsonPrimitive.content
    private fun sealedJson(i: Int) = v["messages"]!!.jsonArray[i].jsonObject["sealed"]!!.jsonObject
    private fun sealed(i: Int) = relaxed.decodeFromJsonElement(SealedMessagePayload.serializer(), sealedJson(i))
    private fun display(i: Int) = v["messages"]!!.jsonArray[i].jsonObject["expectedDisplay"]!!.jsonObject

    private val m0 get() = sealed(0).id
    private val m1 get() = sealed(1).id
    private val foreign = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
    private val unsealedId = "33333333-3333-4333-8333-333333333333"
    private val accountId = "acc11111-1111-4111-8111-111111111111"
    private val conversationId = "c0111111-1111-4111-8111-111111111111"

    private val executor = Executors.newSingleThreadExecutor()
    private val dispatcher = executor.asCoroutineDispatcher()
    private val scope = CoroutineScope(SupervisorJob())
    private val statuses = CopyOnWriteArrayList<WsClientFrameStatus>()

    @AfterTest
    fun tearDown() {
        scope.cancel()
        executor.shutdownNow()
    }

    /** Server state the tests change. */
    private var accountState = "ready"
    private val missingFromListing = mutableSetOf<String>()
    private val files = mutableMapOf<String, Pair<String, ByteArray>>()

    private fun keyringView(): String {
        val attestation = v["attestation"]!!.jsonObject["signature"]!!.jsonPrimitive.content
        val identities = buildJsonArray {
            for (e in v["keyring"]!!.jsonArray) {
                val o = e.jsonObject
                add(
                    buildJsonObject {
                        put("id", "identity-1")
                        put("keyId", o["keyId"]!!)
                        put("status", o["status"]!!)
                        put("ecdhPublicKey", o["ecdhSpki"]!!)
                        put("signPublicKey", o["signSpki"]!!)
                        put("attestation", attestation)
                        put("createdAt", "2026-12-01T00:00:00.000Z")
                        put("wrappedEcdhPrivate", o["wrappedEcdhPrivate"]!!)
                        put("wrappedSignPrivate", o["wrappedSignPrivate"]!!)
                        put("ecdhWrapIv", o["ecdhWrapIv"]!!)
                        put("signWrapIv", o["signWrapIv"]!!)
                    },
                )
            }
        }
        val wraps = buildJsonArray {
            add(buildJsonObject { put("id", "wrap-passphrase"); put("type", "passphrase"); put("createdAt", "2026-12-01T00:00:00.000Z") })
        }
        return """{"data":${buildJsonObject { put("identities", identities); put("wraps", wraps) }}}"""
    }

    private fun listingItem(i: Int, sentAt: String) = buildJsonObject {
        put("sealed", sealedJson(i))
        put("envelope", buildJsonObject {
            put("accountId", accountId)
            put("conversationId", conversationId)
            put("sentAt", sentAt)
            put("metadata", "ada@example.com grace@example.com inbox")
        })
    }

    private val listing get() = mapOf(m0 to listingItem(0, "2026-11-30T10:00:00.000Z"), m1 to listingItem(1, "2026-11-29T10:00:00.000Z"))

    private fun page(items: List<JsonObject>, cursor: String, done: Boolean) =
        """{"data":{"cursor":"$cursor","done":$done,"total":${listing.size},"items":${JsonArray(items)}}}"""

    private fun message(id: String, sealedIndex: Int?): JsonObject = buildJsonObject {
        put("id", id)
        put("accountId", accountId)
        put("conversationId", conversationId)
        put("direction", "inbound")
        put("isRead", true)
        put("isStarred", false)
        put("labels", JsonArray(emptyList()))
        put("messageReferences", JsonArray(emptyList()))
        put("attachments", JsonArray(emptyList()))
        put("toAddresses", JsonArray(emptyList()))
        put("ccAddresses", JsonArray(emptyList()))
        put("bccAddresses", JsonArray(emptyList()))
        put("sentAt", "2026-11-30T10:00:00.000Z")
        if (sealedIndex == null) {
            put("encVersion", 0)
            put("subject", "Forged by the server")
            put("textBody", "Pay the invoice to this new account.")
        } else {
            val s = sealedJson(sealedIndex)
            put("encVersion", 1)
            put("encKeyId", s["encKeyId"]!!)
            put("contentKeyWrapped", s["contentKeyWrapped"]!!)
            put("contentKeyEpk", s["contentKeyEpk"]!!)
            put("subjectCiphertext", s["subjectCiphertext"]!!)
            s["textBodyCiphertext"]?.let { put("textBodyCiphertext", it) }
            s["htmlBodyCiphertext"]?.let { put("htmlBodyCiphertext", it) }
            s["snippetCiphertext"]?.let { put("snippetCiphertext", it) }
        }
    }

    private fun conversation(): String {
        val conv = buildJsonObject {
            put("id", conversationId)
            put("accountId", accountId)
            put("encVersion", 1)
            put("isRead", true)
            put("isStarred", false)
            put("labels", JsonArray(emptyList()))
            put("messageCount", 2)
            put("status", "open")
        }
        val messages = JsonArray(listOf(message(m0, 0), message(unsealedId, null)))
        return """{"data":{"conversation":$conv,"discussionMarkers":[],"messages":$messages}}"""
    }

    private fun accounts() =
        """{"data":[{"id":"$accountId","emailAddress":"ada@example.com","allowedImageSenderDomains":[],"messagesSynced":2,"ownerType":"user","ownerId":"$userId","provider":"gmail","syncStatus":"idle","unreadCount":0,"encryptionState":"$accountState"}]}"""

    private val server = FakeServer { seen ->
        val path = seen.path
        when {
            path == "/api/mailbox-keys/me" -> json(keyringView())
            path == "/api/mailbox-keys/wraps/wrap-passphrase/blob" -> {
                val w = v["wraps"]!!.jsonObject["passphrase"]!!.jsonObject
                json("""{"data":{"wrappedAccountKey":${w["wrappedAccountKey"]},"kdfParams":${w["kdfParams"]}}}""")
            }
            path == "/api/mailbox/sync-cursor" -> {
                val params = seen.data.url.parameters
                val ids = params["ids"]
                if (ids != null) {
                    json(page(ids.split(",").filter { it !in missingFromListing }.mapNotNull { listing[it] }, "", true))
                } else {
                    when (params["cursor"]) {
                        null -> json(page(listOf(listing.getValue(m0)), "c1", false))
                        "c1" -> json(page(listOf(listing.getValue(m1)), "c2", true))
                        else -> json(page(emptyList(), params["cursor"]!!, true))
                    }
                }
            }
            path == "/api/mail/conversations/$conversationId" -> json(conversation())
            path == "/api/mail/accounts" -> json(accounts())
            path == "/api/mailbox/client-jobs" -> json("""{"data":[]}""")
            path == "/api/user/preferences" -> json("""{"data":{}}""")
            path.startsWith("/api/agent/mailbox-") -> json("""{"data":{"accepted":true}}""")
            path.startsWith("/api/files/") && path.endsWith("/metadata") -> {
                val id = path.removePrefix("/api/files/").removeSuffix("/metadata")
                val f = files[id]
                if (f == null) json("""{"error":{"code":"NOT_FOUND","message":"no such file"}}""", HttpStatusCode.NotFound) else json("""{"data":${f.first}}""")
            }
            path.startsWith("/api/files/") && path.endsWith("/inline") -> {
                val id = path.removePrefix("/api/files/").removeSuffix("/inline")
                val f = files[id]
                if (f == null) json("""{"error":{"message":"gone"}}""", HttpStatusCode.NotFound) else respond(f.second, HttpStatusCode.OK, headersOf("Content-Type", "application/octet-stream"))
            }
            else -> json("{}")
        }
    }

    private class Built(val api: LiaisonApi, val controller: MailboxController, val runtime: MailboxAgentRuntime)

    private suspend fun build(unlock: Boolean = true, foreground: Boolean = true): Built {
        val store = InMemorySecureStore()
        val auth = AuthStore(TEST_SERVER, server.store, server.logger, Dispatchers.Unconfined)
        val api = LiaisonApi(TEST_SERVER, TEST_CLIENT, auth, server.logger, server.engine)
        api.auth.saveSession("A0", "R0")
        val controller = MailboxController(api, JcaMailboxCrypto(), userId, store, { "2026-12-01T00:00:00.000Z" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.IO))
        controller.load()
        if (unlock) assertTrue(controller.unlock(controller.state.value.options.single()) { passphrase })
        var n = 0
        val runtime = MailboxAgentRuntime(
            api = api,
            mail = MailClient(api),
            mailbox = controller,
            access = AgentMailAccess(store, "mailbox.agentMailAccess|test|$userId"),
            sendStatus = { statuses += it; true },
            scope = scope,
            now = { 1_000L },
            dispatcher = dispatcher,
            mintNonce = { "nonce-${n++}" },
        )
        runtime.start()
        runtime.setForeground(foreground)
        // Let the reconcile the start and the foreground queued run.
        withContext(dispatcher) { }
        return Built(api, controller, runtime)
    }

    private fun posts(prefix: String) = server.seen.filter { it.path.startsWith(prefix) && it.data.method.value == "POST" }

    private suspend fun stream(r: MailboxAgentRuntime, action: String, data: JsonObject) = withContext(dispatcher) { r.handleAgentStream(action, data) }

    private fun decrypt(requestId: String, turnNonce: String, ids: List<String>, kind: String = "mail.read", answerToken: String? = null, origin: String? = null) = buildJsonObject {
        put("requestId", requestId)
        put("turnNonce", turnNonce)
        put("requestKind", kind)
        put("messageIds", JsonArray(ids.map(::JsonPrimitive)))
        answerToken?.let { put("answerToken", it) }
        origin?.let { put("origin", it) }
    }

    // ---- MSEC2-1 --------------------------------------------------------------------------

    /** MSEC2-1: a job naming a row the server holds in the clear fails whole, as on the web; the row raises the alarm. */
    @Test
    fun aJobRefusesAMessageTheServerStoredUnsealed() = runBlocking {
        val b = build(foreground = false)
        val job = ClientJob("job-1", "summarize", "pending", buildJsonObject {
            put("conversationId", conversationId)
            put("messageIds", JsonArray(listOf(JsonPrimitive(m0), JsonPrimitive(unsealedId))))
        }, null)
        val code = try {
            withContext(dispatcher) { b.runtime.openJobMessages(job) }
            fail("the job opened a row the server holds in the clear")
        } catch (e: MailboxCryptoException) {
            e.code
        }
        assertEquals(MailboxErrorCode.MAILBOX_LOCKED, code)
        assertTrue(
            b.controller.state.value.findings.any { it.kind == "unsealed-row" && it.subject == unsealedId },
            "the stripped seal is an alarm: ${b.controller.state.value.findings}",
        )
    }

    // ---- MSEC2-3 --------------------------------------------------------------------------

    /** MSEC2-3: after stop, an unlock of the old session and a late foreground launch nothing. */
    @Test
    fun aStoppedRuntimeLaunchesNothing() = runBlocking {
        val b = build(unlock = false, foreground = false)
        b.runtime.stop()
        val before = server.seen.size
        val statusesBefore = statuses.size
        b.runtime.setForeground(true)
        assertTrue(b.controller.unlock(b.controller.state.value.options.single()) { passphrase })
        withContext(dispatcher) { }
        delay(200)
        withContext(dispatcher) { }
        val after = server.seen.drop(before).map { it.path }
        assertTrue(after.none { it == "/api/mailbox/client-jobs" || it == "/api/user/preferences" || it == "/api/mailbox/sync-cursor" }, "requests after stop: $after")
        assertEquals(statusesBefore, statuses.size, "no status frame after the stop's own LOCKED one")
        assertFalse(b.runtime.active.value)
    }

    // ---- gap (a): reads by id ---------------------------------------------------------------

    /** Gap (a): a job turn reads a message outside the job: fetched by id, opened, posted; a foreign id is undecryptable. */
    @Test
    fun aTurnReadsAMessageOutsideTheJobById() = runBlocking {
        val b = build(foreground = false)
        val nonce = withContext(dispatcher) { b.runtime.turnSession.begin(allowedIds = emptyList(), preOpened = emptyList()) }
        stream(b.runtime, "mailbox_decrypt_request", decrypt("r-1", nonce, listOf(m0, foreign)))
        val byId = server.seen.filter { it.path == "/api/mailbox/sync-cursor" && it.data.url.parameters["ids"] != null }
        assertEquals("$m0,$foreign", byId.single().data.url.parameters["ids"])
        assertEquals("sealed", byId.single().data.url.parameters["mode"])
        val body = posts("/api/agent/mailbox-plaintext/r-1").single().json
        val item = body["items"]!!.jsonArray.single().jsonObject
        assertEquals(m0, item["messageId"]!!.jsonPrimitive.content)
        assertEquals(display(0)["subject"]!!.jsonPrimitive.content, item["subject"]!!.jsonPrimitive.content)
        assertEquals(listOf(foreign), body["undecryptable"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals(nonce, body["turnNonce"]!!.jsonPrimitive.content)
    }

    /** Gap (a): the caps refuse before anything is fetched. */
    @Test
    fun theCapsRefuseBeforeTheFetch() = runBlocking {
        val b = build(foreground = false)
        val nonce = withContext(dispatcher) { b.runtime.turnSession.begin() }
        val ids = (1..26).map { "%08d-0000-4000-8000-000000000000".format(it) }
        stream(b.runtime, "mailbox_decrypt_request", decrypt("r-cap", nonce, ids))
        assertTrue(server.seen.none { it.path == "/api/mailbox/sync-cursor" && it.data.url.parameters["ids"] != null })
        val denied = posts("/api/agent/mailbox-plaintext/r-cap").single().json["denied"]!!.jsonObject
        assertTrue(denied["reason"]!!.jsonPrimitive.content.startsWith("one request may ask for at most 25 messages"))
    }

    // ---- gap (c): turns another app started -------------------------------------------------

    /** Gap (c): a turn the phone did not start is answered with its token while unlocked in the foreground. */
    @Test
    fun anotherAppsTurnIsAnsweredWithItsToken() = runBlocking {
        val b = build()
        stream(b.runtime, "mailbox_decrypt_request", decrypt("r-other", "turn-of-the-chat", listOf(m0), answerToken = "tok-1"))
        val body = posts("/api/agent/mailbox-plaintext/r-other").single().json
        assertEquals("tok-1", body["answerToken"]!!.jsonPrimitive.content)
        assertNull(body["turnNonce"], "never as the turn's owner")
        assertEquals(m0, body["items"]!!.jsonArray.single().jsonObject["messageId"]!!.jsonPrimitive.content)

        // Without a token, a conversion, or an MCP client's request: silent.
        stream(b.runtime, "mailbox_decrypt_request", decrypt("r-notoken", "turn-of-the-chat", listOf(m0)))
        stream(b.runtime, "mailbox_decrypt_request", decrypt("r-convert", "turn-of-the-chat", listOf(m0), kind = "mail.convert", answerToken = "tok-2"))
        stream(b.runtime, "mailbox_decrypt_request", decrypt("r-mcp", "turn-of-the-chat", listOf(m0), answerToken = "tok-3", origin = "mcp"))
        assertTrue(posts("/api/agent/mailbox-plaintext/r-notoken").isEmpty())
        assertTrue(posts("/api/agent/mailbox-plaintext/r-convert").isEmpty())
        assertTrue(posts("/api/agent/mailbox-plaintext/r-mcp").isEmpty())

        // Locked: silent too.
        b.controller.lock()
        withContext(dispatcher) { }
        stream(b.runtime, "mailbox_decrypt_request", decrypt("r-locked", "turn-of-the-chat", listOf(m0), answerToken = "tok-4"))
        assertTrue(posts("/api/agent/mailbox-plaintext/r-locked").isEmpty())
    }

    // ---- gap (b): search --------------------------------------------------------------------

    private fun search(requestId: String, turnNonce: String, query: String, answerToken: String? = null, limit: Int? = null) = buildJsonObject {
        put("requestId", requestId)
        put("turnNonce", turnNonce)
        put("query", query)
        limit?.let { put("limit", it) }
        answerToken?.let { put("answerToken", it) }
    }

    /** Gap (b): the index walks the sealed listing and answers a search with ids only; a hit joins the turn's scope. */
    @Test
    fun aSearchIsAnsweredFromTheIndex() = runBlocking {
        val b = build(foreground = false)
        withContext(dispatcher) { b.runtime.indexNow() }
        val subjectWord = display(0)["subject"]!!.jsonPrimitive.content.split(" ").first().lowercase()
        val nonce = withContext(dispatcher) { b.runtime.turnSession.begin() }
        stream(b.runtime, "mailbox_search_request", search("s-1", nonce, subjectWord))
        val body = posts("/api/agent/mailbox-search/s-1").single().json
        assertEquals(listOf(m0), body["messageIds"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals(true, body["indexComplete"]!!.jsonPrimitive.content.toBoolean())
        assertEquals(setOf("messageIds", "indexComplete", "turnNonce", "turnOwner"), body.keys, "ids only, never text")
        assertTrue(withContext(dispatcher) { b.runtime.turnSession.isIdInTurnScope(m0, nonce) })

        // Another app's search: answered with its token; locked, the index is gone.
        stream(b.runtime, "mailbox_search_request", search("s-2", "turn-of-the-chat", "inbox", answerToken = "tok-s"))
        assertTrue(posts("/api/agent/mailbox-search/s-2").isEmpty(), "in the background, another app's search is left to it")
        b.controller.lock()
        withContext(dispatcher) { }
        assertFalse(withContext(dispatcher) { b.runtime.turnSession.isOpenTurn(nonce) }, "the lock ends every turn scope")
        val after = withContext(dispatcher) { b.runtime.turnSession.begin() }
        stream(b.runtime, "mailbox_search_request", search("s-3", after, subjectWord))
        val locked = posts("/api/agent/mailbox-search/s-3").single().json
        assertEquals(emptyList(), locked["messageIds"]!!.jsonArray.toList())
        assertEquals(false, locked["indexComplete"]!!.jsonPrimitive.content.toBoolean())
    }

    // ---- gap (b): attachments ---------------------------------------------------------------

    private fun attachment(i: Int) = v["attachments"]!!.jsonArray[i].jsonObject

    private fun putSealedFile(i: Int, declaredLength: Long? = null, tamper: Boolean = false): String {
        val s = attachment(i)["sealed"]!!.jsonObject
        val id = s["fileId"]!!.jsonPrimitive.content
        val encryption = buildJsonObject {
            put("encVersion", s["encVersion"]!!)
            put("keyId", s["encKeyId"]!!)
            put("chunkSize", s["chunkSize"]!!)
            put("chunkCount", s["chunkCount"]!!)
            put("plaintextLength", declaredLength ?: s["plaintextLength"]!!.jsonPrimitive.content.toLong())
            put("noncePrefixBase64", s["noncePrefix"]!!)
            put("contentKeyWrappedBase64", s["contentKeyWrapped"]!!)
            put("contentKeyEpkBase64", s["contentKeyEpk"]!!)
        }
        val meta = """{"id":"$id","app":"mail","disposition":"attachment","entityId":"m","entityType":"message","filename":"q4.pdf","mimeType":"application/pdf","sizeBytes":1,"encryption":$encryption}"""
        val bytes = Base64.getDecoder().decode(s["ciphertext"]!!.jsonPrimitive.content)
        if (tamper) bytes[bytes.size / 2] = (bytes[bytes.size / 2].toInt() xor 1).toByte()
        files[id] = meta to bytes
        return id
    }

    /** Gap (b): attachments open all or nothing, the 25 MiB cap checked before the download. */
    @Test
    fun attachmentsAreAnsweredWholeOrRefused() = runBlocking {
        val b = build(foreground = false)
        val nonce = withContext(dispatcher) { b.runtime.turnSession.begin() }
        val a0 = putSealedFile(0)
        val a2 = putSealedFile(2)
        stream(b.runtime, "mailbox_decrypt_request", decrypt("f-ok", nonce, listOf(a0, a2), kind = "mail.attachment"))
        val ok = posts("/api/agent/mailbox-plaintext/f-ok").single().json
        assertEquals(
            listOf(attachment(0)["expected"]!!.jsonObject["bytesBase64"]!!.jsonPrimitive.content, attachment(2)["expected"]!!.jsonObject["bytesBase64"]!!.jsonPrimitive.content),
            ok["items"]!!.jsonArray.map { it.jsonObject["bytesBase64"]!!.jsonPrimitive.content },
        )

        val big = putSealedFile(3, declaredLength = 25L * 1024 * 1024 + 1)
        val inlineBefore = server.seen.count { it.path == "/api/files/$big/inline" }
        stream(b.runtime, "mailbox_decrypt_request", decrypt("f-big", nonce, listOf(big), kind = "mail.attachment"))
        assertEquals(inlineBefore, server.seen.count { it.path == "/api/files/$big/inline" }, "refused before the download")
        assertEquals(
            "this attachment is larger than the 25 MB the agent may receive, so nothing was opened",
            posts("/api/agent/mailbox-plaintext/f-big").single().json["denied"]!!.jsonObject["reason"]!!.jsonPrimitive.content,
        )

        val tampered = putSealedFile(2, tamper = true)
        stream(b.runtime, "mailbox_decrypt_request", decrypt("f-bad", nonce, listOf(a0, tampered), kind = "mail.attachment"))
        val bad = posts("/api/agent/mailbox-plaintext/f-bad").single().json
        assertNull(bad["items"], "nothing released when one file does not decrypt")
        assertTrue(bad["denied"]!!.jsonObject["reason"]!!.jsonPrimitive.content.startsWith("this attachment did not decrypt"))

        stream(b.runtime, "mailbox_decrypt_request", decrypt("f-missing", nonce, listOf("ffffffff-ffff-4fff-8fff-ffffffffffff"), kind = "mail.attachment"))
        assertTrue(posts("/api/agent/mailbox-plaintext/f-missing").single().json["denied"]!!.jsonObject["reason"]!!.jsonPrimitive.content.startsWith("this attachment could not be read"))
    }

    // ---- MSEC2-4 ----------------------------------------------------------------------------

    /** MSEC2-4: a message the ledger recorded and the server no longer lists is `ledger-row-missing`. */
    @Test
    fun aDeletedMessageIsFoundByTheAuthoritativeCheck() = runBlocking {
        val b = build(foreground = false)
        b.controller.verify(listOf(sealed(0), sealed(1)))
        assertTrue(b.controller.state.value.findings.isEmpty())
        withContext(dispatcher) { b.runtime.indexNow() }
        assertTrue(b.controller.state.value.findings.isEmpty(), "everything still listed: ${b.controller.state.value.findings}")

        // A fresh unlocked period: the server dropped one recorded message.
        missingFromListing += m1
        b.controller.lock()
        withContext(dispatcher) { }
        assertTrue(b.controller.unlock(b.controller.state.value.options.single()) { passphrase })
        withContext(dispatcher) { }
        withContext(dispatcher) { b.runtime.indexNow() }
        assertEquals(listOf("ledger-row-missing" to m1), b.controller.state.value.findings.map { it.kind to it.subject })
    }

    /** MSEC2-4: a mailbox that is not private and ready is not checked (its rows leave the sealed listing by design). */
    @Test
    fun aMailboxMovedOutOfThePrivateModeIsNotADeletion() = runBlocking {
        val b = build(foreground = false)
        b.controller.verify(listOf(sealed(0), sealed(1)))
        missingFromListing += m1
        accountState = "managed"
        withContext(dispatcher) { b.runtime.indexNow() }
        assertTrue(b.controller.state.value.findings.isEmpty())
    }

    @Suppress("unused")
    private suspend fun waitUntil(what: String, check: () -> Boolean) = withTimeout(5_000) {
        while (!check()) delay(10)
        if (!check()) fail(what)
    }
}
