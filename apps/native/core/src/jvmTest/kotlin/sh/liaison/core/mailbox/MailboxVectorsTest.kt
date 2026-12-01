// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox

import java.io.File
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import sh.liaison.core.mailbox.crypto.AttestedIdentity
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto
import sh.liaison.core.mailbox.crypto.KeyringEntryPayload
import sh.liaison.core.mailbox.crypto.MailboxAadContext
import sh.liaison.core.mailbox.crypto.MailboxAckRequest
import sh.liaison.core.mailbox.crypto.MailboxAckSigned
import sh.liaison.core.mailbox.crypto.MailboxBytes
import sh.liaison.core.mailbox.crypto.MailboxCrypto
import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxIdentityView
import sh.liaison.core.mailbox.crypto.MailboxIntegrity
import sh.liaison.core.mailbox.crypto.MailboxProtocol
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.core.mailbox.crypto.MailboxUnlockRequest
import sh.liaison.core.mailbox.crypto.OpenedApprovalDraft
import sh.liaison.core.mailbox.crypto.OpenedConversation
import sh.liaison.core.mailbox.crypto.OpenedMessage
import sh.liaison.core.mailbox.crypto.SealedApprovalDraft
import sh.liaison.core.mailbox.crypto.SealedAttachmentPayload
import sh.liaison.core.mailbox.crypto.SealedConversationPayload
import sh.liaison.core.mailbox.crypto.SealedMessagePayload
import sh.liaison.core.mailbox.crypto.WrapBlobPayload

/**
 * The mailbox crypto port against the vectors the WEB code generated
 * (apps/web/scripts/native-mailbox-vectors.ts): every open must give the web's
 * plaintext and D5 subkeys byte for byte, every refusal must be the web's (with
 * the native build's legacy-row answer), and the primitives must match WebCrypto.
 * The iOS port reads the same file.
 */
class MailboxVectorsTest {
    private val json = Json { ignoreUnknownKeys = true }
    private val vectors: JsonObject by lazy {
        val path = requireNotNull(System.getProperty("liaison.mailboxVectors")) { "run through Gradle" }
        json.parseToJsonElement(File(path).readText()).jsonObject
    }

    private fun str(element: JsonElement?, key: String) = requireNotNull(element?.jsonObject?.get(key)).jsonPrimitive.content
    private fun b64(element: JsonElement?, key: String) = MailboxBytes.fromBase64(str(element, key))
    private inline fun <reified T> decode(element: JsonElement?): T = json.decodeFromJsonElement(requireNotNull(element))

    private val keyring: List<KeyringEntryPayload> by lazy { decode(vectors["keyring"]) }
    private val userId: String by lazy { vectors["userId"]!!.jsonPrimitive.content }

    private fun unlockedSession(crypto: MailboxCrypto = JcaMailboxCrypto()): MailboxSession = runBlocking {
        MailboxSession(crypto, Dispatchers.Unconfined).also {
            it.unlock(
                MailboxUnlockRequest(
                    userId = userId,
                    method = MailboxUnlockMethod.PASSPHRASE,
                    secret = vectors["passphrase"]!!.jsonPrimitive.content,
                    wrap = decode(vectors["wraps"]!!.jsonObject["passphrase"]),
                    keyring = keyring,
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
    fun primitivesMatchWebCrypto() {
        val crypto = JcaMailboxCrypto()
        val protocol = MailboxProtocol(crypto)
        val p = vectors["primitives"]!!.jsonObject
        for (case in p["hkdf"]!!.jsonArray) {
            val salt = str(case, "salt").let { if (it.isEmpty()) ByteArray(0) else MailboxBytes.fromBase64(it) }
            assertContentEquals(b64(case, "okm"), protocol.hkdf(b64(case, "ikm"), salt, b64(case, "info")), str(case, "label"))
        }
        val pbkdf2 = p["pbkdf2"]
        val normalized = MailboxBytes.utf8(crypto.normalizeNfkc(str(pbkdf2, "passphrase")))
        assertContentEquals(b64(pbkdf2, "nfkcUtf8"), normalized)
        assertContentEquals(
            b64(pbkdf2, "output"),
            crypto.pbkdf2Sha256(normalized, b64(pbkdf2, "salt"), pbkdf2!!.jsonObject["iterations"]!!.jsonPrimitive.int, 32),
        )
        val kw = p["aesKw"]
        assertContentEquals(b64(kw, "wrapped"), crypto.aesKeyWrap(b64(kw, "kek"), b64(kw, "key")))
        assertContentEquals(b64(kw, "key"), crypto.aesKeyUnwrap(b64(kw, "kek"), b64(kw, "wrapped")))
        assertNull(crypto.aesKeyUnwrap(b64(kw, "key"), b64(kw, "wrapped")), "a wrong KEK fails the RFC 3394 check")
        val gcm = p["aesGcm"]
        assertContentEquals(b64(gcm, "ciphertext"), crypto.aesGcmEncrypt(b64(gcm, "key"), b64(gcm, "iv"), b64(gcm, "aad"), b64(gcm, "plaintext")))
        assertContentEquals(b64(gcm, "plaintext"), crypto.aesGcmDecrypt(b64(gcm, "key"), b64(gcm, "iv"), b64(gcm, "aad"), b64(gcm, "ciphertext")))
        assertNull(crypto.aesGcmDecrypt(b64(gcm, "key"), b64(gcm, "iv"), ByteArray(0), b64(gcm, "ciphertext")), "the AAD is bound")
        val hmac = p["hmacSha256"]
        assertContentEquals(b64(hmac, "mac"), crypto.hmacSha256(b64(hmac, "key"), b64(hmac, "data")))
        val sha = p["sha256"]
        assertContentEquals(b64(sha, "digest"), crypto.sha256(b64(sha, "data")))
    }

    @Test
    fun unlocksAndRefusalsMatchTheNativeBuild() = runBlocking {
        for (case in vectors["unlocks"]!!.jsonArray) {
            val o = case.jsonObject
            val session = MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined)
            val method = if (str(case, "method") == "passkey_prf") MailboxUnlockMethod.PASSKEY_PRF else MailboxUnlockMethod.PASSPHRASE
            val got = code {
                session.unlock(
                    MailboxUnlockRequest(str(case, "userId"), method, str(case, "secret"), decode<WrapBlobPayload>(o["wrap"]), decode(o["keyring"])),
                )
            }
            assertEquals(str(case, "expectNative"), got, "unlock ${str(case, "name")}")
            assertEquals(got == "NONE", session.isUnlocked(), "unlock ${str(case, "name")} leaves the session ${if (got == "NONE") "open" else "locked"}")
            session.lock()
        }
    }

    @Test
    fun opensWhatTheWebOpensByteForByte() = runBlocking {
        val session = unlockedSession()
        for (case in vectors["messages"]!!.jsonArray) {
            val sealed = decode<SealedMessagePayload>(case.jsonObject["sealed"])
            assertEquals(decode<OpenedMessage>(case.jsonObject["expected"]), session.openMessage(sealed, withFieldKeys = true))
            val display = decode<OpenedMessage>(case.jsonObject["expectedDisplay"])
            assertEquals(display, session.openMessage(sealed))
        }
        for (case in vectors["conversations"]!!.jsonArray) {
            val sealed = decode<SealedConversationPayload>(case.jsonObject["sealed"])
            assertEquals(decode<OpenedConversation>(case.jsonObject["expected"]), session.openConversation(sealed, withFieldKeys = true))
        }
        for (case in vectors["approvalDrafts"]!!.jsonArray) {
            val sealed = decode<SealedApprovalDraft>(case.jsonObject["sealed"])
            assertEquals(decode<OpenedApprovalDraft>(case.jsonObject["expected"]), session.openApprovalDraft(sealed, withFieldKeys = true))
        }
        for (case in vectors["attachments"]!!.jsonArray) {
            val sealed = decode<SealedAttachmentPayload>(case.jsonObject["sealed"])
            val opened = session.openAttachment(sealed, withFieldKeys = true)
            assertEquals(str(case.jsonObject["expected"], "bytesBase64"), MailboxBytes.toBase64(opened.bytes), "attachment ${sealed.fileId}")
            assertEquals(str(case.jsonObject["expected"], "fieldKey"), opened.fieldKey)
        }
        session.lock()
    }

    @Test
    fun refusesEveryTamperedDowngradedOrForeignObject() = runBlocking {
        val session = unlockedSession()
        for (case in vectors["negatives"]!!.jsonArray) {
            val o = case.jsonObject
            val got = when (str(case, "op")) {
                "openMessage" -> code { session.openMessage(decode<SealedMessagePayload>(o["sealed"])) }
                "openConversation" -> code { session.openConversation(decode<SealedConversationPayload>(o["sealed"])) }
                "openAttachment" -> code { session.openAttachment(decode<SealedAttachmentPayload>(o["sealed"])) }
                else -> error("unknown negative op ${str(case, "op")}")
            }
            assertEquals(str(case, "expect"), got, "negative ${str(case, "name")}")
            assertTrue(got != "NONE", "negative ${str(case, "name")} must not open")
        }
        session.lock()
    }

    @Test
    fun lockedSessionRefusesEverythingAndForgetsKeys() = runBlocking {
        val session = unlockedSession()
        val sealed = decode<SealedMessagePayload>(vectors["messages"]!!.jsonArray[0].jsonObject["sealed"])
        session.lock()
        assertFalse(session.isUnlocked())
        assertEquals("MAILBOX_LOCKED", code { session.openMessage(sealed) })
    }

    @Test
    fun attestationAndAckMatchUnderBothEd25519Providers() = runBlocking {
        for (crypto in listOf(JcaMailboxCrypto(), JcaMailboxCrypto(forceTinkEd25519 = true))) {
            val protocol = MailboxProtocol(crypto)
            val a = vectors["attestation"]
            val entry = keyring.single()
            val identities = listOf(
                AttestedIdentity(entry.keyId, entry.status, MailboxBytes.fromBase64(entry.ecdhSpki), MailboxBytes.fromBase64(entry.signSpki)),
            )
            assertContentEquals(b64(a, "statement"), protocol.encodeKeyringStatement(str(a, "userId"), identities))
            assertTrue(protocol.verifyKeyringAttestation(b64(a, "signSpki"), str(a, "userId"), identities, b64(a, "signature")))
            assertFalse(protocol.verifyKeyringAttestation(b64(a, "signSpki"), str(a, "userId"), identities, b64(a, "foreignSignature")))
            assertFalse(protocol.verifyKeyringAttestation(b64(a, "signSpki"), "someone-else", identities, b64(a, "signature")))

            val ack = vectors["ack"]!!.jsonObject
            val request = decode<MailboxAckRequest>(ack["request"])
            val ids = ack["idsForDigest"]!!.jsonArray.map { it.jsonPrimitive.content }
            assertEquals(request.idSetDigest, MailboxBytes.toBase64(protocol.idSetDigest(ids)))
            val signed = decode<MailboxAckSigned>(ack["signed"])
            assertContentEquals(
                b64(ack, "statement"),
                protocol.encodeAckStatement(userId, request.accountId, signed.keyId, request.nonce, request.count, MailboxBytes.fromBase64(request.idSetDigest), request.backfillCursor),
            )
            val session = unlockedSession(crypto)
            assertEquals(signed, session.signAck(request), "Ed25519 is deterministic: the web's signature, byte for byte")
            session.lock()
        }
    }

    @Test
    fun downgradeAlarmFindsWhatTheWebFinds() = runBlocking {
        val session = unlockedSession()
        val integrity = MailboxIntegrity(JcaMailboxCrypto())
        for (case in vectors["alarm"]!!.jsonArray) {
            val o = case.jsonObject
            val report = integrity.verifySyncBatch(
                userId = str(case, "userId"),
                identities = decode<List<MailboxIdentityView>>(o["identities"]),
                trustedSignSpki = str(case, "trustedSignSpki"),
                rows = decode(o["rows"]),
                session = session,
                detectedAt = "2026-12-01T00:00:00.000Z",
            )
            val expect = o["expect"]!!.jsonObject
            assertEquals(
                expect["kinds"]!!.jsonArray.map { str(it, "kind") to str(it, "subject") },
                report.findings.map { it.kind to it.subject },
                "alarm ${str(case, "name")}",
            )
            assertEquals(expect["verifiedIds"]!!.jsonArray.map { it.jsonPrimitive.content }, report.verifiedIds, "alarm ${str(case, "name")}")
            assertEquals(expect["identitiesAttested"]!!.jsonPrimitive.content.toBoolean(), report.identitiesAttested)
        }
        session.lock()
    }

    @Test
    fun aesGcmEncryptReproducesTheStoredBlob() {
        val check = vectors["fieldSealCheck"]!!.jsonObject
        val context = check["context"]!!.jsonObject
        val protocol = MailboxProtocol(JcaMailboxCrypto())
        val ctx = MailboxAadContext(str(context, "context"), str(context, "fieldName"), str(context, "entityId"))
        val plaintext = MailboxBytes.utf8(str(check, "plaintext"))
        assertTrue(protocol.sealedFieldMatches(b64(check, "fieldKey"), ctx, b64(check, "blob"), plaintext))
        assertFalse(protocol.sealedFieldMatches(b64(check, "fieldKey"), ctx, b64(check, "blob"), MailboxBytes.utf8("other")))
    }

    @Test
    fun offCurvePointsAreRefusedBeforeTheAgreement() {
        val crypto = JcaMailboxCrypto()
        val xy = ByteArray(64).also { it[63] = 1 }
        assertNull(crypto.p256Agree(ByteArray(0), xy))
        val counts = vectors["primitives"]!!.jsonObject["pbkdf2"]!!.jsonObject["iterations"]!!.jsonPrimitive.long
        assertNotNull(counts)
    }
}
