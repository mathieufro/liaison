// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import sh.liaison.core.contract.GetFileMetadataData
import sh.liaison.core.contract.GetFileMetadataDataEncryption
import sh.liaison.core.mailbox.agent.AgentAttachmentOpener
import sh.liaison.core.mailbox.agent.AgentDecryptRequest
import sh.liaison.core.mailbox.agent.AgentPlaintextResponder
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto
import sh.liaison.core.mailbox.crypto.KeyringEntryPayload
import sh.liaison.core.mailbox.crypto.MailboxBytes
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.core.mailbox.crypto.MailboxUnlockRequest
import sh.liaison.core.mailbox.crypto.SealedAttachmentPayload
import sh.liaison.core.mailbox.search.ClientSearchRequest
import sh.liaison.core.mailbox.search.MailIndexDocument
import sh.liaison.core.mailbox.search.MailboxSearchIndex
import sh.liaison.core.mailbox.search.answerClientSearch

/**
 * Gap (b) against the WEB code's vectors (apps/web/scripts/native-mailbox-vectors.ts):
 *  - `attachmentResponder`: the web's attachment-opener.ts behind its responder,
 *    every posted body and refusal (all or nothing, the 25 MiB cap before the
 *    download, a tampered chunk, a missing file, a lock at open, another app's
 *    turn). A refusal's parenthesised detail is the platform's own error text, so
 *    it is compared up to that detail;
 *  - `clientSearch`: the memory adapter + `answerClientSearch`, every posted body
 *    or refusal, for the same documents and queries.
 */
class MailboxAgentReadVectorsTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val vectors: JsonObject by lazy {
        json.parseToJsonElement(File(requireNotNull(System.getProperty("liaison.mailboxVectors"))).readText()).jsonObject
    }

    private fun str(e: JsonElement?, key: String) = requireNotNull(e?.jsonObject?.get(key)).jsonPrimitive.content
    private fun opt(o: JsonObject, key: String) = (o[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

    private fun unlocked(): MailboxSession = runBlocking {
        MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined).also {
            it.unlock(
                MailboxUnlockRequest(
                    vectors["userId"]!!.jsonPrimitive.content,
                    MailboxUnlockMethod.PASSPHRASE,
                    vectors["passphrase"]!!.jsonPrimitive.content,
                    json.decodeFromJsonElement(vectors["wraps"]!!.jsonObject["passphrase"]!!),
                    json.decodeFromJsonElement<List<KeyringEntryPayload>>(vectors["keyring"]!!),
                ),
            )
        }
    }

    private val detail = Regex("\\([^)]*\\)")

    /** The platform's error text inside a refusal's parentheses is not part of the parity. */
    private fun normalize(e: JsonElement): JsonElement = when (e) {
        is JsonObject -> JsonObject(e.mapValues { normalize(it.value) })
        is JsonArray -> JsonArray(e.map(::normalize))
        is JsonPrimitive -> if (e.isString) JsonPrimitive(e.content.replace(detail, "(…)")) else e
    }

    @Test
    fun attachmentsAnswerAsTheWebResponder() = runBlocking {
        val session = unlocked()
        val attachments = vectors["attachments"]!!.jsonArray.map { json.decodeFromJsonElement<SealedAttachmentPayload>(it.jsonObject["sealed"]!!) }
        val cases = vectors["attachmentResponder"]!!.jsonArray
        assertTrue(cases.size >= 7)
        for (case in cases) {
            val c = case.jsonObject
            val name = str(c, "name")
            val config = c["config"]!!.jsonObject
            fun flag(key: String) = (config[key] as? JsonPrimitive)?.booleanOrNull == true
            val openTurns = config["openTurns"]!!.jsonArray.map { it.jsonPrimitive.content }
            val files = c["files"]!!.jsonArray.associate { str(it, "fileId") to it.jsonObject }
            fun sealedOf(spec: JsonObject) = attachments[spec["attachment"]!!.jsonPrimitive.intOrNull!!]
            val opener = AgentAttachmentOpener(
                isUnlocked = { (c["openerUnlocked"] as JsonPrimitive).booleanOrNull == true },
                fetchMetadata = { fileId ->
                    val spec = files[fileId]
                    if (spec == null || spec["missing"] != null) throw IllegalStateException("not found")
                    if (spec["plainBase64"] != null) {
                        GetFileMetadataData("mail", null, "attachment", null, "m", "message", "f", fileId, "text/plain", 1.0)
                    } else {
                        val s = sealedOf(spec)
                        GetFileMetadataData(
                            "mail", null, "attachment",
                            GetFileMetadataDataEncryption(
                                chunkCount = s.chunkCount,
                                chunkSize = s.chunkSize,
                                contentKeyEpkBase64 = s.contentKeyEpk,
                                contentKeyWrappedBase64 = s.contentKeyWrapped,
                                encVersion = s.encVersion.toLong(),
                                keyId = s.encKeyId.toLong(),
                                noncePrefixBase64 = s.noncePrefix,
                                plaintextLength = (spec["declaredLength"] as? JsonPrimitive)?.longOrNull ?: s.plaintextLength,
                            ),
                            "m", "message", "f", fileId, "application/pdf", 1.0,
                        )
                    }
                },
                fetchStored = { fileId ->
                    val spec = files.getValue(fileId)
                    opt(spec, "plainBase64")?.let(MailboxBytes::fromBase64) ?: run {
                        val bytes = MailboxBytes.fromBase64(sealedOf(spec).ciphertext)
                        (spec["flipAt"] as? JsonPrimitive)?.intOrNull?.let { at ->
                            val i = if (at < 0) bytes.size + at else at
                            bytes[i] = (bytes[i].toInt() xor 1).toByte()
                        }
                        bytes
                    }
                },
                openSealed = { session.openAttachment(it).bytes },
            )
            val posts = mutableListOf<JsonObject>()
            val responder = AgentPlaintextResponder(
                AgentPlaintextResponder.Deps(
                    isOpenTurn = { it in openTurns },
                    isUnlocked = { flag("unlocked") },
                    isIdInTurnScope = { _, _ -> true },
                    agentMailAccessEnabled = { flag("accessEnabled") },
                    openMessages = { _, _ -> emptyList() },
                    post = { requestId, body -> posts += JsonObject(mapOf("requestId" to JsonPrimitive(requestId), "body" to body)) },
                    openAttachments = opener::open,
                    answerWithToken = flag("answerWithToken"),
                ),
            )
            val expected = c["expect"]!!.jsonArray
            for ((i, r) in c["requests"]!!.jsonArray.withIndex()) {
                val o = r.jsonObject
                val before = posts.size
                val outcome = responder.handle(
                    AgentDecryptRequest(
                        requestId = str(r, "requestId"),
                        turnNonce = str(r, "turnNonce"),
                        requestKind = str(r, "requestKind"),
                        messageIds = o["messageIds"]!!.jsonArray.map { it.jsonPrimitive.content },
                        answerToken = opt(o, "answerToken"),
                    ),
                )
                val want = expected[i].jsonObject
                val wantOutcome = want["outcome"]!!.jsonObject
                assertEquals((wantOutcome["accepted"] as JsonPrimitive).booleanOrNull, outcome.accepted, "$name #$i accepted")
                assertEquals((wantOutcome["reason"] as? JsonPrimitive)?.content?.replace(detail, "(…)"), outcome.reason?.replace(detail, "(…)"), "$name #$i reason")
                assertEquals((wantOutcome["released"] as? JsonPrimitive)?.intOrNull, outcome.released, "$name #$i released")
                assertEquals(normalize(want["posts"]!!), normalize(JsonArray(posts.subList(before, posts.size).toList())), "$name #$i posted bodies")
            }
        }
    }

    @Test
    fun searchesAnswerAsTheWebIndex() = runBlocking {
        val search = vectors["clientSearch"]!!.jsonObject
        val docs = search["docs"]!!.jsonArray.map {
            val o = it.jsonObject
            MailIndexDocument(str(o, "id"), str(o, "accountId"), str(o, "conversationId"), str(o, "sentAt"), str(o, "metadata"), str(o, "content"))
        }
        val cases = search["cases"]!!.jsonArray
        assertTrue(cases.size >= 18)
        for (case in cases) {
            val c = case.jsonObject
            val name = str(c, "name")
            val index = MailboxSearchIndex().also { it.addMany(docs) }
            val r = c["request"]!!.jsonObject
            val accountIds = (r["filters"] as? JsonObject)?.get("accountIds")?.jsonArray?.map { it.jsonPrimitive.content }
            val allowed = (c["allowedAccountIds"] as? JsonArray)?.map { it.jsonPrimitive.content }
            val posted = mutableListOf<JsonElement>()
            val refused = try {
                answerClientSearch(
                    index = index,
                    isUnlocked = { (c["unlocked"] as JsonPrimitive).booleanOrNull == true },
                    turnNonce = { str(c, "currentNonce") },
                    indexComplete = { true },
                    request = ClientSearchRequest(str(r, "requestId"), str(r, "turnNonce"), str(r, "query"), accountIds, (r["limit"] as? JsonPrimitive)?.intOrNull),
                    post = { _, a ->
                        posted += JsonObject(
                            mapOf(
                                "messageIds" to JsonArray(a.messageIds.map(::JsonPrimitive)),
                                "indexComplete" to JsonPrimitive(a.indexComplete),
                                "indexMode" to JsonPrimitive("full"),
                            ),
                        )
                    },
                    allowedAccountIds = allowed,
                )
                null
            } catch (e: Exception) {
                e.message
            }
            val want = c["expect"]!!.jsonObject
            assertEquals((want["refused"] as? JsonPrimitive)?.takeIf { it.isString }?.content, refused, "$name refusal")
            assertEquals(want["posted"]!!.jsonArray.toList(), posted, "$name posted body")
        }
    }
}
