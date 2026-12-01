// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox

import java.io.File
import java.security.NoSuchAlgorithmException
import javax.crypto.Cipher
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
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
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto
import sh.liaison.core.mailbox.crypto.KeyringEntryPayload
import sh.liaison.core.mailbox.crypto.LedgerMeta
import sh.liaison.core.mailbox.crypto.MailboxCrypto
import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.core.mailbox.crypto.MailboxUnlockRequest
import sh.liaison.core.mailbox.crypto.SealedMessagePayload
import sh.liaison.core.mailbox.crypto.WrapBlobPayload
import sh.liaison.core.platform.InMemorySecureStore

/**
 * The core fixes of the P4 mail security review (batch 1): MSEC-1 (the MAC
 * ledger catches a read message whose ciphertext the server replaced), MSEC-2
 * (findings survive a restart), MSEC-3 (a lock during an unlock cannot be
 * undone), MSEC-5 (a provider failure is never "wrong password"). Each test
 * fails on the code before the fix.
 */
class MailboxSecurityReviewTest {
    private val v: JsonObject by lazy {
        Json.parseToJsonElement(File(System.getProperty("liaison.mailboxVectors")).readText()).jsonObject
    }
    private val relaxed = Json { ignoreUnknownKeys = true }
    private val passphrase get() = v["passphrase"]!!.jsonPrimitive.content
    private val userId get() = v["userId"]!!.jsonPrimitive.content

    private fun request(): MailboxUnlockRequest = MailboxUnlockRequest(
        userId,
        MailboxUnlockMethod.PASSPHRASE,
        passphrase,
        relaxed.decodeFromJsonElement(WrapBlobPayload.serializer(), v["wraps"]!!.jsonObject["passphrase"]!!),
        relaxed.decodeFromJsonElement(kotlinx.serialization.builtins.ListSerializer(KeyringEntryPayload.serializer()), v["keyring"]!!),
    )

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
            add(buildJsonObject { put("id", "wrap-passphrase"); put("type", "passphrase"); put("createdAt", "2026-12-01T00:00:00.000Z") })
        }
        return """{"data":${buildJsonObject { put("identities", identities); put("wraps", wraps) }}}"""
    }

    private fun server() = FakeServer { seen ->
        when (seen.path) {
            "/api/mailbox-keys/me" -> json(keyringView())
            "/api/mailbox-keys/wraps/wrap-passphrase/blob" -> {
                val w = v["wraps"]!!.jsonObject["passphrase"]!!.jsonObject
                json("""{"data":{"wrappedAccountKey":${w["wrappedAccountKey"]},"kdfParams":${w["kdfParams"]}}}""")
            }
            else -> json("{}")
        }
    }

    /** MSEC-5: a platform without AES-KW reports a runtime failure, never a wrong secret. */
    @Test
    fun aProviderFailureIsNotAWrongPassword() = runBlocking {
        val noKeyWrap = JcaMailboxCrypto(keyWrapCipher = { throw NoSuchAlgorithmException("no AES-KW here") })
        val session = MailboxSession(noKeyWrap, Dispatchers.Unconfined)
        val code = try {
            session.unlock(request())
            "NONE"
        } catch (e: MailboxCryptoException) {
            e.code.name
        }
        assertEquals("MAILBOX_RUNTIME_FAILED", code)
        // The wrong password is still a refusal on a working provider.
        val wrong = try {
            MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined).unlock(request().let { MailboxUnlockRequest(it.userId, it.method, "nope", it.wrap, it.keyring) })
            "NONE"
        } catch (e: MailboxCryptoException) {
            e.code.name
        }
        assertEquals("MAILBOX_UNLOCK_REFUSED", wrong)
        // And the default cipher still unwraps (both names, AESWrap first).
        assertTrue(Cipher.getInstance("AESWrap") != null)
    }

    /** MSEC-3: sign-out while the secret is being derived; the keys are never re-installed. */
    @Test
    fun aLockDuringTheUnlockIsNotUndone() = runBlocking {
        val gate = CompletableDeferred<Unit>()
        val entered = CompletableDeferred<Unit>()
        val real = JcaMailboxCrypto()
        // Holds the unlock inside its derivation until the test has locked the session.
        val slow = object : MailboxCrypto by real {
            override fun pbkdf2Sha256(password: ByteArray, salt: ByteArray, iterations: Int, lengthBytes: Int): ByteArray {
                entered.complete(Unit)
                runBlocking { gate.await() }
                return real.pbkdf2Sha256(password, salt, iterations, lengthBytes)
            }
        }
        val session = MailboxSession(slow, Dispatchers.IO)
        val unlocking = async(Dispatchers.IO) {
            try {
                session.unlock(request())
                "NONE"
            } catch (e: MailboxCryptoException) {
                e.code.name
            }
        }
        entered.await()
        session.lockNow()
        gate.complete(Unit)
        assertEquals("MAILBOX_LOCKED", unlocking.await())
        assertFalse(session.isUnlocked(), "the keys the unlock derived were dropped, not installed")
        assertEquals("MAILBOX_LOCKED", try {
            session.ledgerMac(listOf("x"))
            "NONE"
        } catch (e: MailboxCryptoException) {
            e.code.name
        })
    }

    /** MSEC-3 at the controller: a wipe during the unlock writes no pin and no UNLOCKED state back. */
    @Test
    fun aWipeDuringTheUnlockWritesNothingBack() = runTest {
        val gate = CompletableDeferred<Unit>()
        val pins = InMemorySecureStore()
        val c = MailboxController(server().api(this).also { it.auth.saveSession("A0", "R0") }, JcaMailboxCrypto(), userId, pins, { "t" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined))
        c.load()
        val option = c.state.value.options.single()
        val unlocking = async {
            c.unlock(option) {
                gate.await()
                passphrase
            }
        }
        testScheduler.advanceUntilIdle()
        c.wipe()
        gate.complete(Unit)
        assertFalse(unlocking.await())
        assertFalse(c.session.isUnlocked(), "no keys survive the wipe")
        assertTrue(pins.keys().isEmpty(), "no pin written back after the wipe")
        assertEquals(MailboxStatus.UNKNOWN, c.state.value.status)
    }

    private suspend fun controller(scope: kotlinx.coroutines.test.TestScope, pins: InMemorySecureStore) =
        MailboxController(server().api(scope).also { it.auth.saveSession("A0", "R0") }, JcaMailboxCrypto(), userId, pins, { "2026-12-01T00:00:00.000Z" }, MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined))

    /**
     * MSEC-1: the server swaps an already-read message's ciphertext for other text
     * sealed to the person's public key. The seal still opens; the ledger says so.
     * MSEC-2: the finding survives a new controller (a restart) until cleared with proof.
     */
    @Test
    fun theLedgerCatchesAReplacedMessageAndTheAlarmSurvivesARestart() = runTest {
        val pins = InMemorySecureStore()
        val c = controller(this, pins)
        c.load()
        assertTrue(c.unlock(c.state.value.options.single()) { passphrase })
        val good = relaxed.decodeFromJsonElement(SealedMessagePayload.serializer(), v["messages"]!!.jsonArray[0].jsonObject["sealed"]!!)
        val meta = mapOf(good.id to LedgerMeta("<q4@example.com>", "2026-11-30T10:00:00.000Z"))
        c.verify(listOf(good), meta)
        assertTrue(c.state.value.findings.isEmpty(), "first sight: recorded, nothing raised")
        c.verify(listOf(good), meta)
        assertTrue(c.state.value.findings.isEmpty(), "unchanged on a re-read")
        // Another message's ciphertext, under the same id: it is sealed to this keyring, so it opens.
        val other = relaxed.decodeFromJsonElement(SealedMessagePayload.serializer(), v["messages"]!!.jsonArray[1].jsonObject["sealed"]!!)
        val replaced = good.copy(contentKeyWrapped = other.contentKeyWrapped, contentKeyEpk = other.contentKeyEpk, subjectCiphertext = other.subjectCiphertext)
        c.verify(listOf(replaced), meta)
        assertEquals(listOf("ledger-ciphertext-changed" to good.id), c.state.value.findings.map { it.kind to it.subject })

        // A restart: a new controller over the same private store shows the alarm before anything is read.
        val restarted = controller(this, pins)
        restarted.load()
        assertEquals(listOf("ledger-ciphertext-changed" to good.id), restarted.state.value.findings.map { it.kind to it.subject })
        // A server-ended session (wipe) does not silence it either.
        restarted.wipe()
        val again = controller(this, pins)
        again.load()
        assertEquals(1, again.state.value.findings.size)
    }

    /** MSEC-1: an edited ledger entry on the device is a broken chain, persisted with the alarm. */
    @Test
    fun anEditedLedgerIsABrokenChain() = runTest {
        val pins = InMemorySecureStore()
        val c = controller(this, pins)
        c.load()
        assertTrue(c.unlock(c.state.value.options.single()) { passphrase })
        val rows = v["messages"]!!.jsonArray.map { relaxed.decodeFromJsonElement(SealedMessagePayload.serializer(), it.jsonObject["sealed"]!!) }
        c.verify(rows)
        val key = "mailbox-ledger:$userId|https://liaison.example.com"
        val stored = pins.get(key)!!
        pins.set(key, stored.replaceFirst("\"receivedAt\":\"\"", "\"receivedAt\":\"2020-01-01T00:00:00.000Z\""))
        val fresh = controller(this, pins)
        fresh.load()
        assertTrue(fresh.unlock(fresh.state.value.options.single()) { passphrase })
        fresh.verify(rows)
        assertTrue(fresh.state.value.findings.any { it.kind == "ledger-chain-broken" }, "found: ${fresh.state.value.findings}")
    }
}
