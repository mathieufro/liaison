// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import sh.liaison.core.mailbox.agent.AgentDecryptRequest
import sh.liaison.core.mailbox.agent.AgentMailAccess
import sh.liaison.core.mailbox.agent.AgentPlaintextResponder
import sh.liaison.core.mailbox.agent.ClientJob
import sh.liaison.core.mailbox.agent.buildJobPrompt
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto
import sh.liaison.core.mailbox.crypto.KeyringEntryPayload
import sh.liaison.core.mailbox.crypto.LedgerRow
import sh.liaison.core.mailbox.crypto.MailboxBytes
import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxLedger
import sh.liaison.core.mailbox.crypto.MailboxLedgerFormat
import sh.liaison.core.mailbox.crypto.MailboxLedgerStore
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.core.mailbox.crypto.MailboxUnlockRequest
import sh.liaison.core.mailbox.crypto.OpenedMessage
import sh.liaison.core.mailbox.crypto.SealedMessagePayload
import sh.liaison.core.platform.InMemorySecureStore

/**
 * The client-job half of the port against the WEB code's vectors
 * (apps/web/scripts/native-mailbox-vectors.ts): the sealed result (D7 under
 * `client-job:<jobId>`), byte for byte with the web's IV, and its refusals; the
 * envelope-only job prompt; the plaintext responder's every check, refusal and
 * posted body (access parity with agent-plaintext-responder.ts); the downgrade
 * MAC ledger (D8, MSEC-1) and the relayed agent-mail-access MAC.
 */
class MailboxJobVectorsTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val vectors: JsonObject by lazy {
        val path = requireNotNull(System.getProperty("liaison.mailboxVectors")) { "run through Gradle" }
        json.parseToJsonElement(File(path).readText()).jsonObject
    }
    private val crypto = JcaMailboxCrypto()

    private fun str(element: JsonElement?, key: String) = requireNotNull(element?.jsonObject?.get(key)).jsonPrimitive.content
    private inline fun <reified T> decode(element: JsonElement?): T = json.decodeFromJsonElement(requireNotNull(element))
    private val userId: String by lazy { vectors["userId"]!!.jsonPrimitive.content }

    private fun unlocked(): MailboxSession = runBlocking {
        MailboxSession(crypto, Dispatchers.Unconfined).also {
            it.unlock(
                MailboxUnlockRequest(
                    userId,
                    MailboxUnlockMethod.PASSPHRASE,
                    vectors["passphrase"]!!.jsonPrimitive.content,
                    decode(vectors["wraps"]!!.jsonObject["passphrase"]),
                    decode<List<KeyringEntryPayload>>(vectors["keyring"]),
                ),
            )
        }
    }

    private suspend fun code(run: suspend () -> Unit): String =
        try {
            run()
            "NONE"
        } catch (error: MailboxCryptoException) {
            error.code.name
        } catch (_: Exception) {
            "OPEN_FAILED"
        }

    @Test
    fun sealsAJobResultExactlyAsTheWebAndOpensTheWebsSeal() = runBlocking {
        val session = unlocked()
        for (case in vectors["sealedResults"]!!.jsonArray) {
            val blob = str(case, "blob")
            val plaintext = str(case, "plaintext")
            val shardId = str(case, "shardId")
            assertEquals("client-job:${str(case, "jobId")}", shardId)
            assertEquals(plaintext, session.openIndexShard(shardId, blob), "opens the web's sealed result")
            // Same key, AAD, header and the web's own IV: the very same bytes.
            val iv = MailboxBytes.fromBase64(blob).copyOfRange(2, 14)
            assertEquals(blob, session.sealIndexShard(shardId, plaintext, iv), "seals byte for byte")
            // A fresh IV every time in production, and the result still opens.
            val fresh = session.sealIndexShard(shardId, plaintext)
            assertNotEquals(blob, fresh)
            assertEquals(plaintext, session.openIndexShard(shardId, fresh))
        }
        session.lock()
    }

    @Test
    fun refusesEverySealedResultTheWebRefuses() = runBlocking {
        val session = unlocked()
        for (case in vectors["sealedResultRefusals"]!!.jsonArray) {
            if ((case.jsonObject["otherAccount"] as? JsonPrimitive)?.booleanOrNull == true) continue
            val got = code { session.openIndexShard(str(case, "shardId"), str(case, "blob")) }
            assertEquals(str(case, "expect"), got, "sealed result ${str(case, "name")}")
            assertNotEquals("NONE", got)
        }
        session.lock()
        assertEquals("MAILBOX_LOCKED", code { session.sealIndexShard("client-job:x", "y") })
    }

    @Test
    fun buildsTheWebsEnvelopeOnlyPrompt() {
        for (case in vectors["jobPrompts"]!!.jsonArray) {
            val job = case.jsonObject["job"]!!.jsonObject
            val view = ClientJob(str(job, "id"), str(job, "kind"), str(job, "status"), job["payload"]!!.jsonObject, null)
            assertEquals(str(case, "prompt"), buildJobPrompt(view), "prompt ${view.kind}")
        }
    }

    @Test
    fun answersEveryTurnRequestExactlyAsTheWebResponder() = runBlocking {
        val opened = listOf(decode<OpenedMessage>(vectors["messages"]!!.jsonArray[0].jsonObject["expectedDisplay"]))
        for (case in vectors["jobTurnResponder"]!!.jsonArray) {
            val name = str(case, "name")
            val config = case.jsonObject["config"]!!.jsonObject
            fun flag(key: String) = (config[key] as? JsonPrimitive)?.booleanOrNull
            val openTurns = config["openTurns"]!!.jsonArray.map { it.jsonPrimitive.content }
            val scope = config["scopeIds"]!!.jsonArray.map { it.jsonPrimitive.content }
            val confirm = config["confirm"].let { if (it == null || it is JsonNull) null else it.jsonPrimitive.booleanOrNull }
            val posts = mutableListOf<JsonObject>()
            val byId = opened.associateBy { it.id }
            val responder = AgentPlaintextResponder(
                AgentPlaintextResponder.Deps(
                    isOpenTurn = { it in openTurns },
                    isUnlocked = { flag("unlocked") == true },
                    isIdInTurnScope = { id, _ -> id in scope },
                    agentMailAccessEnabled = { flag("accessEnabled") == true },
                    openMessages = { ids, _ -> ids.mapNotNull { byId[it] } },
                    post = { requestId, body -> posts += JsonObject(mapOf("requestId" to JsonPrimitive(requestId), "body" to body)) },
                    confirmDisclosure = confirm?.let { answer -> { _, _ -> answer } },
                    answerWithToken = flag("answerWithToken") == true,
                ),
            )
            (config["releasedThisSession"] as? JsonPrimitive)?.intOrNull?.let(responder::setReleasedForTest)
            val requests = case.jsonObject["requests"]!!.jsonArray
            val expected = case.jsonObject["expect"]!!.jsonArray
            for ((i, r) in requests.withIndex()) {
                val o = r.jsonObject
                fun opt(key: String) = (o[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
                val before = posts.size
                val outcome = responder.handle(
                    AgentDecryptRequest(
                        requestId = str(r, "requestId"),
                        turnNonce = str(r, "turnNonce"),
                        requestKind = str(r, "requestKind"),
                        messageIds = o["messageIds"]!!.jsonArray.map { it.jsonPrimitive.content },
                        purpose = opt("purpose") ?: "",
                        expiresAt = opt("expiresAt") ?: "",
                        disclosure = opt("disclosure"),
                        answerToken = opt("answerToken"),
                    ),
                )
                val want = expected[i].jsonObject
                val wantOutcome = want["outcome"]!!.jsonObject
                assertEquals((wantOutcome["accepted"] as JsonPrimitive).booleanOrNull, outcome.accepted, "$name #$i accepted")
                assertEquals((wantOutcome["reason"] as? JsonPrimitive)?.content, outcome.reason, "$name #$i reason")
                assertEquals((wantOutcome["released"] as? JsonPrimitive)?.intOrNull, outcome.released, "$name #$i released")
                assertEquals(want["posts"]!!.jsonArray.toList(), posts.subList(before, posts.size).toList(), "$name #$i posted bodies")
            }
        }
    }

    private class MemoryLedgerStore(initial: Map<String, String>) : MailboxLedgerStore {
        val values = initial.toMutableMap()
        override fun get(key: String): String? = values[key]
        override fun put(key: String, value: String) {
            values[key] = value
        }
    }

    @Test
    fun keepsTheWebsMacLedgerByteForByte() = runBlocking {
        val session = unlocked()
        val ledger = vectors["ledger"]!!.jsonObject
        for (row in ledger["rows"]!!.jsonArray) {
            val sealed = decode<SealedMessagePayload>(row.jsonObject["sealed"])
            assertEquals(str(row, "canonical"), MailboxLedgerFormat.canonical(sealed))
            assertEquals(decode<LedgerRow>(row.jsonObject["ledgerRow"]).ciphertextDigest, MailboxLedgerFormat.ciphertextDigest(crypto, sealed))
        }
        val entries = ledger["entries"]!!.jsonArray
        val statements = ledger["statements"]!!.jsonArray.map { it.jsonPrimitive.content }
        for ((i, e) in entries.withIndex()) {
            val row = decode<LedgerRow>(e)
            val previous = if (i == 0) "" else str(entries[i - 1], "mac")
            assertEquals(statements[i], MailboxLedgerFormat.statement(row, i.toLong(), previous))
        }
        assertEquals(entries.map { str(it, "mac") }, session.ledgerMac(statements), "D8 MACs")
        // Appending the same rows to an empty ledger writes the web's chain.
        val store = MemoryLedgerStore(emptyMap())
        val fresh = MailboxLedger.open(crypto, store, userId, "t") { session.ledgerMac(it) }
        fresh.append(ledger["rows"]!!.jsonArray.map { decode<LedgerRow>(it.jsonObject["ledgerRow"]) })
        assertEquals(entries.map { str(it, "mac") }, fresh.entries().map { it.mac })
        val written = json.parseToJsonElement(store.values.getValue("mailbox-ledger:$userId")).jsonObject
        assertEquals(json.parseToJsonElement(ledger["stored"]!!.jsonPrimitive.content), written, "the web's blob format")

        for (case in ledger["cases"]!!.jsonArray) {
            val o = case.jsonObject
            val stored = (o["stored"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            val caseStore = MemoryLedgerStore(if (stored == null) emptyMap() else mapOf("mailbox-ledger:$userId" to stored))
            val opened = MailboxLedger.open(crypto, caseStore, userId, "t") { session.ledgerMac(it) }
            val found = opened.openFindings.toMutableList()
            found += when (str(case, "op")) {
                "verifyChain" -> opened.verifyChain("t")
                "verifyAgainstServer" -> opened.verifyAgainstServer(
                    decode<List<SealedMessagePayload>>(o["serverRows"]),
                    (o["authoritative"] as JsonPrimitive).booleanOrNull == true,
                    "t",
                )
                else -> emptyList()
            }
            val expect = o["expect"]!!.jsonObject
            assertEquals(
                expect["kinds"]!!.jsonArray.map { str(it, "kind") to str(it, "subject") },
                found.map { it.kind to it.subject },
                "ledger ${str(case, "name")}",
            )
            assertEquals(expect["entries"]!!.jsonPrimitive.intOrNull, opened.entries().size, "ledger ${str(case, "name")} entries")
        }
        session.lock()
    }

    @Test
    fun appliesTheRelayedAgentMailAccessSwitchAsTheWeb() = runBlocking {
        val session = unlocked()
        val v = vectors["agentMailAccess"]!!.jsonObject
        val at = v["at"]!!.jsonPrimitive.long
        assertEquals(str(v, "statement"), AgentMailAccess.statement(str(v, "userId"), true, at))
        assertEquals(listOf(str(v, "mac")), session.ledgerMac(listOf(str(v, "statement"))))
        val mac: suspend (List<String>) -> List<String> = { session.ledgerMac(it) }

        val access = AgentMailAccess(InMemorySecureStore(), "k")
        assertTrue(access.enabled(), "default on, like the web")
        assertTrue(access.applyRemote(false, at, null, userId, null), "an OFF applies unsigned")
        assertFalse(access.enabled())
        assertFalse(access.applyRemote(true, at + 1, "forged", userId, mac), "a forged ON is refused")
        assertFalse(access.applyRemote(true, at + 1, str(v, "mac"), userId, mac), "a MAC for another time is refused")
        assertFalse(access.applyRemote(true, at + 1, str(v, "mac"), userId, null), "a locked phone cannot verify an ON")
        assertFalse(access.enabled())
        val signed = AgentMailAccess(InMemorySecureStore(), "k")
        assertTrue(signed.applyRemote(false, at - 1, null, userId, null))
        assertTrue(signed.applyRemote(true, at, str(v, "mac"), userId, mac), "the web's signed ON applies")
        assertTrue(signed.enabled())
        assertFalse(signed.applyRemote(false, at - 5, null, userId, null), "an older OFF cannot undo a newer ON")
        session.lock()
    }
}
