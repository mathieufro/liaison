// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import sh.liaison.core.mail.SealedListingPage
import sh.liaison.core.mail.SealedListingRow
import sh.liaison.core.mailbox.crypto.JcaMailboxCrypto
import sh.liaison.core.mailbox.crypto.KeyringEntryPayload
import sh.liaison.core.mailbox.crypto.MailboxCrypto
import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxErrorCode
import sh.liaison.core.mailbox.crypto.MailboxSession
import sh.liaison.core.mailbox.crypto.MailboxUnlockMethod
import sh.liaison.core.mailbox.crypto.MailboxUnlockRequest
import sh.liaison.core.mailbox.crypto.OpenedMessage
import sh.liaison.core.mailbox.crypto.SealedMessagePayload
import sh.liaison.core.mailbox.crypto.WrapBlobPayload
import sh.liaison.core.mailbox.search.ClientSearchRequest
import sh.liaison.core.mailbox.search.IndexSyncStop
import sh.liaison.core.mailbox.search.MailIndexDocument
import sh.liaison.core.mailbox.search.MailboxIndexSync
import sh.liaison.core.mailbox.search.MailboxSearchIndex
import sh.liaison.core.mailbox.search.answerClientSearch

/**
 * P4 mail security review batch 2, the session and search halves: MSEC2-2 (the
 * unlocked flag and a seal racing a lock) and the search port of gap (b). Each
 * test fails on the code before its fix.
 */
class MailboxSecurityReviewBatch2Test {
    private val v: JsonObject by lazy {
        Json.parseToJsonElement(File(System.getProperty("liaison.mailboxVectors")).readText()).jsonObject
    }
    private val relaxed = Json { ignoreUnknownKeys = true }

    private fun request(): MailboxUnlockRequest = MailboxUnlockRequest(
        v["userId"]!!.jsonPrimitive.content,
        MailboxUnlockMethod.PASSPHRASE,
        v["passphrase"]!!.jsonPrimitive.content,
        relaxed.decodeFromJsonElement(WrapBlobPayload.serializer(), v["wraps"]!!.jsonObject["passphrase"]!!),
        relaxed.decodeFromJsonElement(kotlinx.serialization.builtins.ListSerializer(KeyringEntryPayload.serializer()), v["keyring"]!!),
    )

    private fun code(block: suspend () -> Unit): String = runBlocking {
        try {
            block()
            "NONE"
        } catch (e: MailboxCryptoException) {
            e.code.name
        }
    }

    /** MSEC2-2, race 2: a lock that zeroes the keys while a seal is deriving D7 discards the seal. */
    @Test
    fun aLockDuringASealFailsTheSeal() = runBlocking {
        val real = JcaMailboxCrypto()
        var session: MailboxSession? = null
        var armed = false
        val racing = object : MailboxCrypto by real {
            override fun hmacSha256(key: ByteArray, data: ByteArray): ByteArray {
                if (armed) {
                    armed = false
                    session!!.lockNow()
                }
                return real.hmacSha256(key, data)
            }
        }
        val s = MailboxSession(racing, Dispatchers.Unconfined)
        session = s
        s.unlock(request())
        armed = true
        assertEquals("MAILBOX_LOCKED", code { s.sealIndexShard("client-job:job-1", "the answer") })
        assertFalse(s.isUnlocked())
    }

    /** MSEC2-2, race 1: a lock between the unlock's epoch check and its flag never leaves the flag UNLOCKED. */
    @Test
    fun aLockBeforeTheFlagLeavesItLocked() = runBlocking {
        val s = MailboxSession(JcaMailboxCrypto(), Dispatchers.Unconfined)
        s.beforeUnlockedFlag = { s.lockNow() }
        assertEquals("MAILBOX_LOCKED", code { s.unlock(request()) })
        assertFalse(s.unlocked.value, "the flag follows the keys")
        assertFalse(s.isUnlocked())
    }

    // ---- gap (b): the search port --------------------------------------------------------

    private fun doc(id: String, content: String, accountId: String = "acc-1", sentAt: String = "2026-08-01T00:00:00.000Z") =
        MailIndexDocument(id, accountId, "conv-1", sentAt, "ada@example.com grace@example.com inbox", content)

    /** memory-adapter.ts conformance, the cases the phone's index must answer alike. */
    @Test
    fun theIndexAnswersAsTheWebAdapter() {
        val index = MailboxSearchIndex()
        index.addMany(listOf(doc("m1", "the pangolin invoice is overdue"), doc("m2", "beta shared", "acc-2"), doc("m3", "gamma shared", sentAt = "2026-09-01T00:00:00.000Z")))
        assertEquals(listOf("m1"), index.search("pangolin"))
        assertEquals(emptyList(), index.search("aardvark"))
        assertEquals(listOf("m3", "m2"), index.search("shared"), "newest first")
        assertEquals(listOf("m2"), index.search("shared", accountIds = listOf("acc-2")))
        assertEquals(1, index.search("shared", limit = 1).size)
        assertEquals(3, index.search("ada").size, "an address's parts are tokens of the metadata")
        assertEquals(listOf("m1"), index.search("Pangolin OVERDUE"), "AND of exact tokens, case-folded")
        index.add(doc("m1", "aardvark"))
        assertEquals(emptyList(), index.search("pangolin"))
        assertEquals(3, index.size())
    }

    @Test
    fun aClientSearchChecksTheNonceThenTheLockThenTheAccounts() = runBlocking {
        val index = MailboxSearchIndex()
        index.addMany((1..150).map { doc("m$it", "shared", sentAt = "2026-08-01T00:00:%02d.000Z".format(it % 60)) })
        val posted = mutableListOf<List<String>>()
        suspend fun ask(nonce: String = "t1", unlocked: Boolean = true, accounts: List<String>? = null, allowed: List<String>? = null, limit: Int? = 500) =
            answerClientSearch(index, { unlocked }, { "t1" }, { true }, ClientSearchRequest("r", nonce, "shared", accounts, limit), { _, a -> posted += a.messageIds }, allowed)

        assertEquals("MAILBOX_LOCKED: this search belongs to a turn that is no longer in flight", runCatching { ask(nonce = "t2", unlocked = false) }.exceptionOrNull()?.message)
        assertEquals("MAILBOX_LOCKED: the mailbox is locked, so it cannot be searched", runCatching { ask(unlocked = false) }.exceptionOrNull()?.message)
        assertEquals(
            "MAILBOX_LOCKED: this search named an account that is out of scope for this turn",
            runCatching { ask(accounts = listOf("acc-9"), allowed = listOf("acc-1")) }.exceptionOrNull()?.message,
        )
        assertTrue(posted.isEmpty(), "a refusal posts nothing")
        val answer = ask()
        assertEquals(100, answer.messageIds.size, "at most 100, whatever the ask")
        assertEquals(100, answer.appliedLimit)
    }

    /** index-sync.ts: a lock part way stops the walk, the cursor stays, and the index is not complete. */
    @Test
    fun aLockPartWayLeavesTheIndexIncomplete() = runBlocking {
        val sealed = SealedMessagePayload("m2", 1, 1, "AAAA", "AAAA")
        val rows = listOf(SealedListingRow("m1", sealed.copy(id = "m1"), "acc-1", "c", "2026-01-01T00:00:00.000Z", "ada@example.com"), SealedListingRow("m2", sealed, "acc-1", "c", null, ""))
        val cursors = mutableListOf<String?>()
        var locked = false
        val sync = MailboxIndexSync(
            MailboxSearchIndex(),
            fetchPage = { cursor, _ ->
                cursors += cursor
                if (cursor == null) SealedListingPage(rows, "c1", false, 3) else SealedListingPage(emptyList(), "c1", true, 3)
            },
            open = { s ->
                if (locked || s.id == "m2") {
                    locked = true
                    throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED)
                }
                OpenedMessage(s.id, "Pangolin", null, null, null)
            },
        )
        assertEquals(IndexSyncStop.LOCKED, sync.step(5))
        assertFalse(sync.indexComplete())
        assertEquals(listOf("m1"), sync.index.search("pangolin"), "what opened is kept")
        locked = false
        sync.reset()
        assertEquals(0, sync.index.size())
    }
}
