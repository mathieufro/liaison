// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import sh.liaison.core.api.FakeServer
import sh.liaison.core.api.json
import sh.liaison.core.mail.AlarmClearOutcome
import sh.liaison.core.mail.MailRow
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto
import sh.liaison.core.mailbox.crypto.MailboxErrorCode
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.SealedConversationPayload
import sh.liaison.core.mailbox.crypto.SealedMessagePayload
import sh.liaison.core.platform.InMemorySecureStore

/**
 * The private mailbox on a phone against realistic server shapes (the vectors'
 * keyring as GET /api/mailbox-keys/me lists it): unlock with the password, open a
 * sealed row, lock (keys gone), a refused password, the pinned signing key and the
 * downgrade alarm with its proof-of-unlock clearing, and sign-out forgetting the pin.
 */
class MailboxControllerTest {
    private val v: JsonObject by lazy {
        Json.parseToJsonElement(File(System.getProperty("liaison.mailboxVectors")).readText()).jsonObject
    }
    private val relaxed = Json { ignoreUnknownKeys = true }

    private fun keyringView(): String {
        val keyring = v["keyring"]!!.jsonArray
        val attestation = v["attestation"]!!.jsonObject["signature"]!!.jsonPrimitive.content
        val identities = buildJsonArray {
            for (e in keyring) {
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
            add(buildJsonObject { put("id", "wrap-passphrase"); put("type", "passphrase"); put("label", "Mailbox password"); put("createdAt", "2026-12-01T00:00:00.000Z") })
            add(buildJsonObject { put("id", "wrap-passkey"); put("type", "passkey_prf"); put("createdAt", "2026-12-01T00:00:00.000Z") })
            add(buildJsonObject { put("id", "wrap-recovery"); put("type", "recovery_phrase"); put("createdAt", "2026-12-01T00:00:00.000Z") })
        }
        return """{"data":${buildJsonObject { put("identities", identities); put("wraps", wraps) }}}"""
    }

    private fun blob(name: String): String {
        val w = v["wraps"]!!.jsonObject[name]!!.jsonObject
        return """{"data":{"wrappedAccountKey":${w["wrappedAccountKey"]},"kdfParams":${w["kdfParams"]}}}"""
    }

    private val passphrase get() = v["passphrase"]!!.jsonPrimitive.content
    private val userId get() = v["userId"]!!.jsonPrimitive.content

    private fun server(cleared: MutableList<String> = mutableListOf()) = FakeServer { seen ->
        when (seen.path) {
            "/api/mailbox-keys/me" -> json(keyringView())
            "/api/mailbox-keys/wraps/wrap-passphrase/blob" -> json(blob("passphrase"))
            "/api/mailbox-keys/wraps/wrap-passkey/blob" -> json(blob("passkey"))
            "/api/mailbox-keys/integrity-alarm-cleared" -> {
                cleared += seen.body
                json("""{"data":{"recorded":true,"clearedAt":"2026-12-01T00:00:00.000Z"}}""")
            }
            else -> json("{}")
        }
    }

    @Test
    fun unlocksOpensAndLocks() = runTest {
        val server = server()
        val pins = InMemorySecureStore()
        val c = MailboxController(server.api(this).also { it.auth.saveSession("A0", "R0") }, JcaMailboxCrypto(), userId, pins, { "2026-12-01T00:00:00.000Z" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined))
        c.load()
        assertEquals(MailboxStatus.LOCKED, c.state.value.status)
        assertEquals(2, c.state.value.options.size, "a recovery phrase is not a phone unlock")
        val conv = relaxed.decodeFromJsonElement(SealedConversationPayload.serializer(), v["conversations"]!!.jsonArray[0].jsonObject["sealed"]!!)
        val row = MailRow(id = conv.id, accountId = "a", isSealed = true, sealed = conv)
        assertNull(c.open(row), "locked: nothing opens")

        assertFalse(c.unlock(c.state.value.options.first { it.wrapId == "wrap-passphrase" }) { "not the password" })
        assertEquals(MailboxErrorCode.MAILBOX_UNLOCK_REFUSED, c.state.value.lastError)
        assertTrue(c.unlock(c.state.value.options.first { it.wrapId == "wrap-passphrase" }) { passphrase })
        assertEquals(MailboxStatus.UNLOCKED, c.state.value.status)
        assertEquals("Conversation subject", c.open(row)?.subject)
        assertNotNull(pins.get("mailbox.signPin|https://liaison.example.com|$userId"))

        c.lock()
        assertEquals(MailboxStatus.LOCKED, c.state.value.status)
        assertFalse(c.session.isUnlocked())
        assertNull(c.open(row))
        c.wipe()
        assertTrue(pins.keys().isEmpty(), "sign-out forgets the pinned key")
    }

    /** P8-F36: a controller made before the app knew its user reads the id from the server. */
    @Test
    fun aControllerMadeBeforeTheProfileStillUnlocks() = runTest {
        val base = server()
        val server = FakeServer { seen ->
            if (seen.path == "/api/users/me") {
                json("""{"data":{"id":"$userId","orgId":"o","name":"Ada","email":"ada@example.com","avatarUrl":null,"totpEnabled":false,"status":"active","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}}""")
            } else {
                base.handler.invoke(this, seen)
            }
        }
        val pins = InMemorySecureStore()
        val c = MailboxController(server.api(this).also { it.auth.saveSession("A0", "R0") }, JcaMailboxCrypto(), "", pins, { "2026-12-01T00:00:00.000Z" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined))
        c.load()
        assertTrue(c.unlock(c.state.value.options.first { it.wrapId == "wrap-passphrase" }) { passphrase })
        assertEquals(MailboxStatus.UNLOCKED, c.state.value.status)
        assertNotNull(pins.get("mailbox.signPin|https://liaison.example.com|$userId"))
    }

    private fun account(owner: String, state: String, conversion: String? = null) =
        """{"id":"acc-$owner-$state","emailAddress":"$owner@example.com","ownerType":"user","ownerId":"$owner",""" +
            """"provider":"gmail","syncStatus":"idle","unreadCount":0,"messagesSynced":0,"allowedImageSenderDomains":[],""" +
            """"encryptionState":"$state","encryptionConversion":${conversion?.let { "\"$it\"" } ?: "null"}}"""

    private suspend fun kotlinx.coroutines.test.TestScope.statusWith(accounts: List<String>?): MailboxStatus {
        val base = server()
        val server = FakeServer { seen ->
            if (seen.path == "/api/mail/accounts" && accounts != null) {
                json("""{"data":[${accounts.joinToString(",")}]}""")
            } else {
                base.handler.invoke(this, seen)
            }
        }
        val c = MailboxController(server.api(this).also { it.auth.saveSession("A0", "R0") }, JcaMailboxCrypto(), userId, InMemorySecureStore(), { "2026-12-01T00:00:00.000Z" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined))
        c.load()
        return c.state.value.status
    }

    /** P8-F40: the keyring outlives "Make transparent"; the unlock follows the mailbox's mode. */
    @Test
    fun theUnlockFollowsTheMailboxMode() = runTest {
        assertEquals(MailboxStatus.LOCKED, statusWith(listOf(account(userId, "ready"))), "a private mailbox offers the unlock")
        assertEquals(MailboxStatus.NOT_ENROLLED, statusWith(listOf(account(userId, "managed"))), "a transparent mailbox has nothing to unlock")
        assertEquals(MailboxStatus.LOCKED, statusWith(listOf(account(userId, "managed", "to_managed"))), "a move still under way needs the keys")
        assertEquals(MailboxStatus.NOT_ENROLLED, statusWith(listOf(account("someone-else", "ready"))), "another person's private mailbox is not mine to unlock")
        assertEquals(MailboxStatus.NOT_ENROLLED, statusWith(emptyList()), "no mailbox, nothing to unlock")
        assertEquals(MailboxStatus.LOCKED, statusWith(null), "the list unreadable: the keyring decides, as before")
    }

    @Test
    fun aPasskeyCeremonyThatFailsIsSaidSo() = runTest {
        val c = MailboxController(server().api(this).also { it.auth.saveSession("A0", "R0") }, JcaMailboxCrypto(), userId, null, { "t" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined))
        c.load()
        assertFalse(c.unlock(c.state.value.options.first { it.wrapId == "wrap-passkey" }) { error("cancelled") })
        assertEquals(MailboxErrorCode.MAILBOX_PASSKEY_CEREMONY_FAILED, c.state.value.lastError)
        assertTrue(c.unlock(c.state.value.options.first { it.wrapId == "wrap-passkey" }) { v["prfSecret"]!!.jsonPrimitive.content })
    }

    @Test
    fun theAlarmRaisesAndClearsOnlyWithProof() = runTest {
        val cleared = mutableListOf<String>()
        val pins = InMemorySecureStore()
        val c = MailboxController(server(cleared).api(this).also { it.auth.saveSession("A0", "R0") }, JcaMailboxCrypto(), userId, pins, { "2026-12-01T00:00:00.000Z" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined))
        c.load()
        val option = c.state.value.options.first { it.wrapId == "wrap-passphrase" }
        assertTrue(c.unlock(option) { passphrase })
        val good = relaxed.decodeFromJsonElement(SealedMessagePayload.serializer(), v["messages"]!!.jsonArray[0].jsonObject["sealed"]!!)
        c.verify(listOf(good))
        assertTrue(c.state.value.findings.isEmpty())
        val stripped = SealedMessagePayload(id = "plain-1", encVersion = 0, encKeyId = 0, contentKeyWrapped = "", contentKeyEpk = "")
        c.verify(listOf(good, stripped))
        assertEquals(listOf("unsealed-row" to "plain-1"), c.state.value.findings.map { it.kind to it.subject })
        assertEquals(AlarmClearOutcome.REFUSED, c.clearAlarm(option) { "wrong" })
        assertEquals(1, c.state.value.findings.size)
        assertEquals(AlarmClearOutcome.CLEARED, c.clearAlarm(option) { passphrase })
        assertTrue(c.state.value.findings.isEmpty())
        assertTrue(cleared.single().contains("plain-1"))
        // A keyring the pinned key never attested (a swapped signing key) raises it.
        pins.set("mailbox.signPin|https://liaison.example.com|$userId", v["primitives"]!!.jsonObject["aesKw"]!!.jsonObject["key"]!!.jsonPrimitive.content)
        c.verify(emptyList())
        assertEquals(listOf("unattested-identity"), c.state.value.findings.map { it.kind })
    }
}
