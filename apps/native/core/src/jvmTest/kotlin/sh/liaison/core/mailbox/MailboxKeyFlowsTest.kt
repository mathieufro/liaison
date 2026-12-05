// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox

import io.ktor.http.HttpMethod
import io.ktor.http.content.ByteArrayContent
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mail.MailboxEnrollmentProblem
import sh.liaison.core.mail.MailboxEnrollmentRefusal
import sh.liaison.core.mail.MailboxKeyChange
import sh.liaison.core.mail.MailboxPasskeyCeremonyResult
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.core.mail.MailboxTransparentMove
import sh.liaison.core.mail.MakeTransparentOutcome
import sh.liaison.core.mailbox.crypto.AttestedIdentity
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto
import sh.liaison.core.mailbox.crypto.KeyringEntryPayload
import sh.liaison.core.mailbox.crypto.MailboxBytes
import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxErrorCode
import sh.liaison.core.mailbox.crypto.MailboxProtocol
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.core.mailbox.crypto.MailboxUnlockRequest
import sh.liaison.core.mailbox.crypto.MintWrapRequest
import sh.liaison.core.mailbox.crypto.WrapBlobPayload
import sh.liaison.core.mailbox.crypto.WrapKdfParamsPayload
import sh.liaison.core.platform.InMemorySecureStore

/**
 * The setup, unlock-method and make-transparent flows of the controller against a
 * server that keeps what it is sent: what the phone posts is then opened again by
 * the protocol (as a browser would open it), the order of the writes is the web's,
 * and every minting window closes.
 */
class MailboxKeyFlowsTest {
    private val v: JsonObject by lazy { Json.parseToJsonElement(File(System.getProperty("liaison.mailboxVectors")).readText()).jsonObject }
    private val relaxed = Json { ignoreUnknownKeys = true }
    private val crypto = JcaMailboxCrypto()
    private val userId get() = v["userId"]!!.jsonPrimitive.content
    private val passphrase get() = v["passphrase"]!!.jsonPrimitive.content
    private val now = "2026-12-05T00:00:00.000Z"

    private suspend fun controller(server: FakeServer, scope: kotlinx.coroutines.test.TestScope, pins: InMemorySecureStore = InMemorySecureStore()) =
        MailboxController(server.api(scope).also { it.auth.saveSession("A0", "R0") }, crypto, userId, pins, { now }, MailboxSession(crypto, Dispatchers.Unconfined))

    @Test
    fun aSetupMadeOnThePhoneOpensAsTheWebWouldOpenIt() = runTest {
        var enrolled: JsonObject? = null
        val server = FakeServer { seen ->
            when (seen.path) {
                "/api/mailbox-keys/me" -> {
                    val e = enrolled
                    if (e == null) {
                        json("""{"data":{"identities":[],"wraps":[]}}""")
                    } else {
                        val identity = buildJsonObject {
                            put("id", "i1"); put("keyId", e["keyId"]!!); put("status", "active"); put("createdAt", now)
                            put("ecdhPublicKey", e["ecdhPublicKey"]!!); put("signPublicKey", e["signPublicKey"]!!); put("attestation", e["attestation"]!!)
                            put("wrappedEcdhPrivate", e["wrappedEcdhPrivate"]!!); put("wrappedSignPrivate", e["wrappedSignPrivate"]!!)
                            put("ecdhWrapIv", e["ecdhWrapIv"]!!); put("signWrapIv", e["signWrapIv"]!!)
                        }
                        val wraps = buildJsonArray {
                            e["wraps"]!!.jsonArray.forEachIndexed { i, w ->
                                add(buildJsonObject { put("id", "w$i"); put("type", w.jsonObject["wrapType"]!!); put("createdAt", now) })
                            }
                        }
                        json("""{"data":${buildJsonObject { put("identities", buildJsonArray { add(identity) }); put("wraps", wraps) }}}""")
                    }
                }
                "/api/mailbox-keys/enroll" -> {
                    enrolled = seen.json
                    json("""{"data":{"identities":[],"identityId":"i1","keyId":1,"wraps":[]},"meta":{"importDeferredAccountIds":[]}}""", io.ktor.http.HttpStatusCode.Created)
                }
                else -> json("{}")
            }
        }
        val pins = InMemorySecureStore()
        val c = controller(server, this, pins)
        c.load()
        assertEquals(MailboxStatus.NOT_ENROLLED, c.state.value.status)
        assertEquals(MailboxEnrollmentProblem.TOO_SHORT, assertFailsWith<MailboxEnrollmentRefusal> { c.beginEnrollment("too short") }.problem)
        assertEquals(MailboxEnrollmentProblem.TOO_COMMON, assertFailsWith<MailboxEnrollmentRefusal> { c.beginEnrollment("Password-1234!") }.problem)

        val draft = c.beginEnrollment(passphrase)
        assertTrue(server.seen("/api/mailbox-keys/enroll").isEmpty(), "nothing is sent before the end")
        val prf = v["prfSecret"]!!.jsonPrimitive.content
        val credentialId = v["credentialId"]!!.jsonPrimitive.content
        val salt = MailboxBytes.toBase64(ByteArray(32) { 9 })
        assertTrue(c.addPasskeyToDraft(draft, prf, credentialId, salt))
        assertTrue(c.finishEnrollment(draft))
        assertEquals(MailboxStatus.UNLOCKED, c.state.value.status, "open after setup, no second prompt")
        assertEquals(MailboxErrorCode.MAILBOX_LOCKED, assertFailsWith<MailboxCryptoException> { c.session.mintWrap(MintWrapRequest.Passphrase("x")) }.code)

        val body = assertNotNull(enrolled)
        assertEquals(1, body["keyId"]!!.jsonPrimitive.int)
        val wraps = body["wraps"]!!.jsonArray.map { it.jsonObject }
        assertEquals(listOf("passphrase", "passkey_prf"), wraps.map { it["wrapType"]!!.jsonPrimitive.content })
        assertEquals(listOf("Mailbox password", "Passkey"), wraps.map { it["label"]!!.jsonPrimitive.content })
        val pw = wraps[0]["kdfParams"]!!.jsonObject
        assertEquals("pbkdf2-sha256", pw["kdf"]!!.jsonPrimitive.content)
        assertEquals(600_000, pw["iterations"]!!.jsonPrimitive.int)
        assertEquals(credentialId, wraps[1]["credentialId"]!!.jsonPrimitive.content)
        assertEquals(body["signPublicKey"]!!.jsonPrimitive.content, pins.get("mailbox.signPin|https://liaison.example.com|$userId"))

        // What was posted opens, from scratch, with the password and with the passkey.
        val entry = KeyringEntryPayload(
            1, "active", body["ecdhPublicKey"]!!.jsonPrimitive.content, body["signPublicKey"]!!.jsonPrimitive.content,
            body["wrappedEcdhPrivate"]!!.jsonPrimitive.content, body["wrappedSignPrivate"]!!.jsonPrimitive.content,
            body["ecdhWrapIv"]!!.jsonPrimitive.content, body["signWrapIv"]!!.jsonPrimitive.content,
        )
        fun blob(w: JsonObject): WrapBlobPayload {
            val p = w["kdfParams"]!!.jsonObject
            return WrapBlobPayload(
                "w", w["wrapType"]!!.jsonPrimitive.content, w["wrappedAccountKey"]!!.jsonPrimitive.content,
                WrapKdfParamsPayload(p["salt"]?.jsonPrimitive?.content, p["credentialId"]?.jsonPrimitive?.content, p["kdf"]?.jsonPrimitive?.content, p["iterations"]?.jsonPrimitive?.content?.toLong()),
            )
        }
        val fresh = MailboxSession(crypto, Dispatchers.Unconfined)
        fresh.unlock(MailboxUnlockRequest(userId, MailboxUnlockMethod.PASSPHRASE, passphrase, blob(wraps[0]), listOf(entry)))
        assertTrue(fresh.isUnlocked())
        fresh.lock()
        fresh.unlock(MailboxUnlockRequest(userId, MailboxUnlockMethod.PASSKEY_PRF, prf, blob(wraps[1]), listOf(entry)))
        assertTrue(fresh.isUnlocked())
        assertTrue(
            MailboxProtocol(crypto).verifyKeyringAttestation(
                MailboxBytes.fromBase64(entry.signSpki), userId,
                listOf(AttestedIdentity(1, "active", MailboxBytes.fromBase64(entry.ecdhSpki), MailboxBytes.fromBase64(entry.signSpki))),
                MailboxBytes.fromBase64(body["attestation"]!!.jsonPrimitive.content),
            ),
        )
        // A second setup is refused: the keyring exists.
        assertEquals(MailboxEnrollmentProblem.ALREADY_SET_UP, assertFailsWith<MailboxEnrollmentRefusal> { c.beginEnrollment(passphrase) }.problem)
    }

    /** The vectors' keyring as GET /api/mailbox-keys/me lists it, plus whatever rows were added. */
    private fun keyringServer(added: MutableList<JsonObject>, deleted: MutableList<String>, withPassword: Boolean = true) = FakeServer { seen ->
        val keyring = v["keyring"]!!.jsonArray
        when {
            seen.path == "/api/mailbox-keys/me" -> {
                val identities = buildJsonArray {
                    for (e in keyring) {
                        val o = e.jsonObject
                        add(
                            buildJsonObject {
                                put("id", "identity-1"); put("keyId", o["keyId"]!!); put("status", o["status"]!!)
                                put("ecdhPublicKey", o["ecdhSpki"]!!); put("signPublicKey", o["signSpki"]!!)
                                put("attestation", v["attestation"]!!.jsonObject["signature"]!!); put("createdAt", now)
                                put("wrappedEcdhPrivate", o["wrappedEcdhPrivate"]!!); put("wrappedSignPrivate", o["wrappedSignPrivate"]!!)
                                put("ecdhWrapIv", o["ecdhWrapIv"]!!); put("signWrapIv", o["signWrapIv"]!!)
                            },
                        )
                    }
                }
                val wraps = buildJsonArray {
                    if (withPassword && "wrap-passphrase" !in deleted) add(buildJsonObject { put("id", "wrap-passphrase"); put("type", "passphrase"); put("createdAt", "2026-12-01T00:00:00.000Z") })
                    if ("wrap-passkey" !in deleted) add(buildJsonObject { put("id", "wrap-passkey"); put("type", "passkey_prf"); put("createdAt", "2026-12-01T00:00:00.000Z") })
                    added.forEachIndexed { i, w -> add(buildJsonObject { put("id", "wrap-new-$i"); put("type", w["wrapType"]!!); put("createdAt", now) }) }
                }
                json("""{"data":${buildJsonObject { put("identities", identities); put("wraps", wraps) }}}""")
            }
            seen.path.startsWith("/api/mailbox-keys/wraps/") && seen.path.endsWith("/blob") -> {
                val name = if (seen.path.contains("passkey")) "passkey" else "passphrase"
                val w = v["wraps"]!!.jsonObject[name]!!.jsonObject
                json("""{"data":{"wrappedAccountKey":${w["wrappedAccountKey"]},"kdfParams":${w["kdfParams"]}}}""")
            }
            seen.path == "/api/mailbox-keys/wraps" -> {
                added += seen.json
                json("""{"data":{"id":"wrap-new-${added.size - 1}","type":${seen.json["wrapType"]},"createdAt":"$now"}}""", io.ktor.http.HttpStatusCode.Created)
            }
            seen.path.startsWith("/api/mailbox-keys/wraps/") && seen.data.method == HttpMethod.Delete -> {
                deleted += seen.path.removePrefix("/api/mailbox-keys/wraps/")
                json("""{"data":{"deleted":true}}""")
            }
            seen.path == "/api/mailbox-keys/integrity-alarm-cleared" ->
                json("""{"data":{"recorded":true,"clearedAt":"$now"}}""")
            else -> json("{}")
        }
    }

    @Test
    fun aPasskeyOnlyKeyringGainsAPasswordRightAfterItsUnlockAndOnlyThen() = runTest {
        val added = mutableListOf<JsonObject>()
        val c = controller(keyringServer(added, mutableListOf(), withPassword = false), this)
        c.load()
        val passkey = c.state.value.options.single()
        val prf = v["prfSecret"]!!.jsonPrimitive.content
        // Clearing the alarm proves ownership but offers no set-password step: no window.
        c.clearAlarm(passkey) { prf }
        assertEquals(MailboxKeyChange.FAILED, c.setPassword("a new mailbox password 2026"))
        assertTrue(added.isEmpty())
        c.lock()
        assertTrue(c.unlock(passkey) { prf })
        assertEquals(MailboxKeyChange.TOO_SHORT, c.setPassword("short"))
        assertTrue(c.unlock(passkey) { prf })
        assertEquals(MailboxKeyChange.DONE, c.setPassword("a new mailbox password 2026"))
        assertEquals("passphrase", added.single()["wrapType"]!!.jsonPrimitive.content)
        assertEquals(MailboxErrorCode.MAILBOX_LOCKED, assertFailsWith<MailboxCryptoException> { c.session.mintWrap(MintWrapRequest.Passphrase("x")) }.code)
    }

    @Test
    fun changingThePasswordAddsTheNewRowBeforeDeletingTheOld() = runTest {
        val added = mutableListOf<JsonObject>()
        val deleted = mutableListOf<String>()
        val server = keyringServer(added, deleted)
        val c = controller(server, this)
        c.load()
        assertEquals(MailboxKeyChange.TOO_SHORT, c.changePassword(passphrase, "short"))
        assertEquals(MailboxKeyChange.CURRENT_WRONG, c.changePassword("not the password", "a new mailbox password 2026"))
        assertTrue(added.isEmpty())
        assertEquals(MailboxKeyChange.DONE, c.changePassword(passphrase, "a new mailbox password 2026"))
        val order = server.seen.map { "${it.data.method.value} ${it.path}" }.filter { "wraps" in it && !it.endsWith("/blob") }
        assertEquals(listOf("POST /api/mailbox-keys/wraps", "DELETE /api/mailbox-keys/wraps/wrap-passphrase"), order)
        assertEquals(MailboxErrorCode.MAILBOX_LOCKED, assertFailsWith<MailboxCryptoException> { c.session.mintWrap(MintWrapRequest.Passphrase("x")) }.code, "the window closed")
        // The new row opens the vectors' keyring with the new password.
        val row = added.single()
        val p = row["kdfParams"]!!.jsonObject
        val fresh = MailboxSession(crypto, Dispatchers.Unconfined)
        fresh.unlock(
            MailboxUnlockRequest(
                userId, MailboxUnlockMethod.PASSPHRASE, "a new mailbox password 2026",
                WrapBlobPayload("n", "passphrase", row["wrappedAccountKey"]!!.jsonPrimitive.content, WrapKdfParamsPayload(p["salt"]!!.jsonPrimitive.content, null, "pbkdf2-sha256", 600_000)),
                relaxed.decodeFromJsonElement(kotlinx.serialization.builtins.ListSerializer(KeyringEntryPayload.serializer()), v["keyring"]!!),
            ),
        )
        assertTrue(fresh.isUnlocked())
    }

    @Test
    fun aPasskeyIsAddedOnlyAfterProofAndRemovedOnlyWhileAPasswordRemains() = runTest {
        val added = mutableListOf<JsonObject>()
        val deleted = mutableListOf<String>()
        val c = controller(keyringServer(added, deleted), this)
        c.load()
        val proof = c.currentPasswordOption()!!
        val prf = v["prfSecret"]!!.jsonPrimitive.content
        val credentialId = v["credentialId"]!!.jsonPrimitive.content
        var ceremonies = 0
        assertEquals(MailboxKeyChange.CURRENT_WRONG, c.addPasskey(proof, { "wrong" }) { ceremonies++; MailboxPasskeyCeremonyResult(credentialId, prf) })
        assertEquals(0, ceremonies, "no ceremony before the proof")
        assertEquals(MailboxKeyChange.PASSKEY_NO_PRF, c.addPasskey(proof, { passphrase }) { null })
        assertEquals(MailboxKeyChange.PASSKEY_CANCELLED, c.addPasskey(proof, { passphrase }) { error("cancelled") })
        assertTrue(added.isEmpty())
        var usedSalt = ""
        assertEquals(MailboxKeyChange.DONE, c.addPasskey(proof, { passphrase }) { salt -> usedSalt = salt; MailboxPasskeyCeremonyResult(credentialId, prf) })
        val row = added.single()
        assertEquals("passkey_prf", row["wrapType"]!!.jsonPrimitive.content)
        assertEquals(usedSalt, row["kdfParams"]!!.jsonObject["salt"]!!.jsonPrimitive.content)
        assertEquals(32, MailboxBytes.fromBase64(usedSalt).size)
        assertEquals(MailboxErrorCode.MAILBOX_LOCKED, assertFailsWith<MailboxCryptoException> { c.session.mintWrap(MintWrapRequest.Passphrase("x")) }.code)

        assertTrue(c.removePasskey("wrap-passkey"))
        assertEquals(listOf("wrap-passkey"), deleted)
        assertFalse(c.removePasskey("wrap-passphrase"), "only a passkey row is removed here")
    }

    @Test
    fun makeTransparentOpensEachRowAndHandsOverItsPlaintextAndFieldKeys() = runTest {
        val message = v["messages"]!!.jsonArray[0].jsonObject
        val sealed = message["sealed"]!!.jsonObject
        val expected = message["expected"]!!.jsonObject
        // A row whose subject does not authenticate is never handed over.
        val tampered = buildJsonObject {
            sealed.forEach { (k, value) -> put(k, value) }
            put("id", "22222222-2222-4222-8222-222222222222")
        }
        val batches = mutableListOf<JsonObject>()
        var started: JsonObject? = null
        val added = mutableListOf<JsonObject>()
        val base = keyringServer(added, mutableListOf())
        val server = FakeServer { seen ->
            val p = seen.path
            when {
                p == "/api/mailbox/encryption/accounts/acc/make-transparent" && seen.data.method == HttpMethod.Post -> {
                    started = seen.json
                    json("""{"data":{"remaining":1,"counts":{"messages":1,"drafts":0,"conversations":0,"files":0},"conversion":"to_managed"}}""")
                }
                p == "/api/mailbox/encryption/accounts/acc/make-transparent/pending" -> {
                    val entity = seen.data.url.parameters["entity"]
                    if (entity == "messages" && batches.isEmpty()) json("""{"data":{"items":[$sealed,$tampered],"next":null}}""") else json("""{"data":{"items":[],"next":null}}""")
                }
                p == "/api/mailbox/encryption/accounts/acc/make-transparent/batch" -> {
                    batches += seen.json
                    json("""{"data":{"resealed":1,"skipped":[]}}""")
                }
                p == "/api/mailbox/encryption/accounts/acc/make-transparent/finish" ->
                    json("""{"data":{"done":true,"remaining":0,"counts":{"messages":0,"drafts":0,"conversations":0,"files":0}}}""")
                else -> base.handler(this, seen)
            }
        }
        val c = controller(server, this)
        c.load()
        val move = MailboxTransparentMove(server.api(this).also { it.auth.saveSession("A0", "R0") }, c.session)
        assertEquals(MakeTransparentOutcome.NeedsUnlock, move.run("acc", "123456"))
        assertTrue(c.unlock(c.currentPasswordOption()!!) { passphrase })
        val outcome = move.run("acc", "123456")
        assertEquals("123456", started!!["stepUpCode"]!!.jsonPrimitive.content)
        val result = (outcome as MakeTransparentOutcome.Moved).result
        assertTrue(result.done)
        assertEquals(1L, result.converted)
        val item = batches.single()["messages"]!!.jsonArray.single().jsonObject
        assertEquals(1, batches.single()["messages"]!!.jsonArray.size, "the row that does not open under its own id stays out")
        assertEquals(sealed["id"], item["id"])
        assertEquals(sealed["contentKeyWrapped"], item["contentKeyWrapped"])
        assertEquals(expected["subject"], item["subject"])
        assertEquals(expected["textBody"], item["textBody"])
        assertEquals(expected["fieldKeys"]!!.jsonObject["subject"], item["fieldKeys"]!!.jsonObject["subject"], "the D5 subkey the web derives")
        assertTrue(server.seen.none { it.data.body is ByteArrayContent }, "no attachment in this mailbox")
    }
}
