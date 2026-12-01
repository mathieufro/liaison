// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.crypto

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

/**
 * The downgrade alarm's per-device MAC ledger: a port of downgrade-detector.ts
 * (`openMailboxLedger`, Task 13.2), byte for byte.
 *
 * The seal check ([MailboxIntegrity.verifySyncBatch]) only looks at mail as it
 * arrives. What happens to a row AFTERWARDS is invisible to it: an operator can
 * replace a message this device already read with different text sealed to the
 * person's PUBLIC key (anyone can), and it still "opens". So each row whose seal
 * was verified is recorded here once (its id, Message-ID, date and a SHA-256 of
 * every ciphertext column), each entry chained to the previous one by an
 * HMAC-SHA-256 under D8, which the server never holds. Later reads of the same
 * row are compared against the record:
 *
 *  - `ledger-ciphertext-changed`: a recorded row now carries other ciphertext;
 *  - `ledger-row-missing`: a recorded row is gone from an AUTHORITATIVE listing
 *    (a page is not one: absence from it is not a deletion);
 *  - `ledger-chain-broken`: the record itself was edited (or is unreadable).
 *
 * Rows the ledger never saw are not an anomaly: injection is undetectable by
 * construction (spec section 9.6). The blob is the web's JSON format, kept in the
 * app's private store per server and person ([MailboxLedgerStore]).
 */
@Serializable
data class LedgerRow(
    val messageId: String,
    val externalMessageId: String,
    val receivedAt: String,
    /** Base64 SHA-256 over the row's canonical ciphertext encoding. */
    val ciphertextDigest: String,
)

@Serializable
data class LedgerEntry(
    val messageId: String,
    val externalMessageId: String,
    val receivedAt: String,
    val ciphertextDigest: String,
    /** HMAC-SHA-256 under D8 over the chained statement, base64. */
    val mac: String,
) {
    val row: LedgerRow get() = LedgerRow(messageId, externalMessageId, receivedAt, ciphertextDigest)
}

/** What the ledger keeps per row besides its ciphertext (mail-message-store.ts `DowngradeLedgerMeta`). */
data class LedgerMeta(val externalMessageId: String, val receivedAt: String)

/** Where one person's ledger blob lives. Reads and writes never throw: a failure means "less memory". */
interface MailboxLedgerStore {
    fun get(key: String): String?

    fun put(key: String, value: String)
}

object MailboxLedgerFormat {
    const val STATEMENT_LABEL = "liaison.mailbox.ledger.v1"

    /** downgrade-detector.ts `MAX_LEDGER_VERIFY_PER_SYNC`. */
    const val MAX_VERIFY_PER_SYNC = 500

    /** downgrade-detector.ts `MAX_LEDGER_ENTRIES`. */
    const val MAX_ENTRIES = 5000

    const val CHAIN_BROKEN = "ledger-chain-broken"
    const val CIPHERTEXT_CHANGED = "ledger-ciphertext-changed"
    const val ROW_MISSING = "ledger-row-missing"

    fun storeKey(userId: String) = "mailbox-ledger:$userId"

    /** `encodeCiphertextForDigest`: every ciphertext column plus the wrap, newline joined, no trailing newline. */
    fun canonical(row: SealedMessagePayload): String = listOf(
        row.id,
        row.encVersion.toString(),
        row.encKeyId.toString(),
        row.contentKeyWrapped,
        row.contentKeyEpk,
        row.subjectCiphertext ?: "",
        row.textBodyCiphertext ?: "",
        row.htmlBodyCiphertext ?: "",
        row.snippetCiphertext ?: "",
    ).joinToString("\n")

    fun ciphertextDigest(crypto: MailboxCrypto, row: SealedMessagePayload): String =
        MailboxBytes.toBase64(crypto.sha256(MailboxBytes.utf8(canonical(row))))

    fun rowFromSealed(crypto: MailboxCrypto, row: SealedMessagePayload, meta: LedgerMeta): LedgerRow =
        LedgerRow(row.id, meta.externalMessageId, meta.receivedAt, ciphertextDigest(crypto, row))

    /** `encodeLedgerStatement`: `previousMac` chains it, so removing an entry breaks every later MAC. */
    fun statement(entry: LedgerRow, index: Long, previousMac: String): String = listOf(
        STATEMENT_LABEL,
        index.toString(),
        previousMac,
        entry.messageId,
        entry.externalMessageId,
        entry.receivedAt,
        entry.ciphertextDigest,
    ).joinToString("\n")
}

/**
 * One person's ledger on this device (`openMailboxLedger`). [mac] is the unlocked
 * session's D8 ([MailboxSession.ledgerMac]); [opened] carries the finding a
 * damaged blob raised on open (the caller adds it to the alarm).
 */
class MailboxLedger private constructor(
    private val crypto: MailboxCrypto,
    private val store: MailboxLedgerStore,
    private val userId: String,
    private val mac: suspend (List<String>) -> List<String>,
    private var entries: List<LedgerEntry>,
    private var baseIndex: Long,
    private var basePrevMac: String,
    val openFindings: List<MailboxFinding>,
) {
    private var rotation = 0

    fun entries(): List<LedgerEntry> = entries

    fun knownIds(): Set<String> = entries.mapTo(HashSet()) { it.messageId }

    private fun save() {
        val blob = buildString {
            append(json.encodeToString(Blob.serializer(), Blob(1, userId, baseIndex, basePrevMac, entries)))
        }
        try {
            store.put(MailboxLedgerFormat.storeKey(userId), blob)
        } catch (_: Exception) {
            // A store that cannot be written means less memory, never an error.
        }
    }

    /** One MAC per new row, in order: each statement covers the previous entry's MAC. */
    suspend fun append(rows: List<LedgerRow>): List<LedgerEntry> {
        if (rows.isEmpty()) return entries
        var previousMac = entries.lastOrNull()?.mac ?: basePrevMac
        val produced = mutableListOf<LedgerEntry>()
        for ((i, row) in rows.withIndex()) {
            val statement = MailboxLedgerFormat.statement(row, baseIndex + entries.size + i, previousMac)
            val entryMac = mac(listOf(statement)).single()
            produced += LedgerEntry(row.messageId, row.externalMessageId, row.receivedAt, row.ciphertextDigest, entryMac)
            previousMac = entryMac
        }
        var next = entries + produced
        if (next.size > MailboxLedgerFormat.MAX_ENTRIES) {
            val dropped = next.size - MailboxLedgerFormat.MAX_ENTRIES
            basePrevMac = next[dropped - 1].mac
            baseIndex += dropped
            next = next.drop(dropped)
        }
        entries = next
        save()
        return entries
    }

    private fun statementAt(i: Int): String =
        MailboxLedgerFormat.statement(entries[i].row, baseIndex + i, if (i == 0) basePrevMac else entries[i - 1].mac)

    /** The tail always (a splice shifts every later index), plus a rotating window over the prefix. */
    suspend fun verifyChain(detectedAt: String, maxEntries: Int = MailboxLedgerFormat.MAX_VERIFY_PER_SYNC): List<MailboxFinding> {
        if (entries.isEmpty()) return emptyList()
        val window = maxOf(1, maxEntries)
        // A plain set, sorted below: sortedSetOf is JVM only and the core builds for iOS too.
        val positions = mutableSetOf<Int>()
        for (i in maxOf(0, entries.size - window) until entries.size) positions += i
        val prefix = maxOf(0, entries.size - window)
        if (prefix > 0) {
            val start = (rotation * window) % prefix
            for (i in start until minOf(start + window, prefix)) positions += i
            rotation += 1
        }
        val ordered = positions.sorted()
        val macs = mac(ordered.map(::statementAt))
        return ordered.indices.filter { macs[it] != entries[ordered[it]].mac }.map {
            MailboxFinding(MailboxLedgerFormat.CHAIN_BROKEN, entries[ordered[it]].messageId, detectedAt)
        }
    }

    /** Has a recorded row been changed or (from an authoritative listing only) removed. */
    fun verifyAgainstServer(rows: List<SealedMessagePayload>, authoritative: Boolean, detectedAt: String): List<MailboxFinding> {
        val byId = rows.associateBy { it.id }
        val found = mutableListOf<MailboxFinding>()
        for (entry in entries) {
            val row = byId[entry.messageId]
            if (row == null) {
                if (authoritative) found += MailboxFinding(MailboxLedgerFormat.ROW_MISSING, entry.messageId, detectedAt)
                continue
            }
            if (MailboxLedgerFormat.ciphertextDigest(crypto, row) != entry.ciphertextDigest) {
                found += MailboxFinding(MailboxLedgerFormat.CIPHERTEXT_CHANGED, entry.messageId, detectedAt)
            }
        }
        return found
    }

    @Serializable
    private class Blob(
        val version: Int,
        val userId: String,
        val baseIndex: Long,
        val basePrevMac: String,
        val entries: List<LedgerEntry>,
    )

    companion object {
        private val json = Json { encodeDefaults = true }

        /**
         * Three states told apart, as on the web: nothing stored (first run, no
         * finding), stored for someone else (ignored), stored but unreadable
         * (`ledger-chain-broken` on subject `ledger`, the damaged bytes kept under
         * `<key>:damaged`).
         */
        fun open(
            crypto: MailboxCrypto,
            store: MailboxLedgerStore,
            userId: String,
            detectedAt: String,
            mac: suspend (List<String>) -> List<String>,
        ): MailboxLedger {
            val key = MailboxLedgerFormat.storeKey(userId)
            val raw = try {
                store.get(key)
            } catch (_: Exception) {
                null
            }
            var entries = emptyList<LedgerEntry>()
            var baseIndex = 0L
            var basePrevMac = ""
            var readable = true
            if (!raw.isNullOrEmpty()) {
                val parsed = try {
                    Json.parseToJsonElement(raw) as? JsonObject
                } catch (_: Exception) {
                    null
                }
                val owner = (parsed?.get("userId") as? JsonPrimitive)?.takeIf { it.isString }?.content
                if (parsed == null) {
                    readable = false
                } else if (owner != null && owner != userId) {
                    entries = emptyList()
                } else {
                    val list = try {
                        parsed["entries"]?.jsonArray?.map { lenient.decodeFromJsonElement<LedgerEntry>(it.jsonObject) }
                    } catch (_: Exception) {
                        null
                    }
                    if (list == null) {
                        readable = false
                    } else {
                        entries = list
                        baseIndex = (parsed["baseIndex"] as? JsonPrimitive)?.intOrNull?.toLong() ?: 0L
                        basePrevMac = (parsed["basePrevMac"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: ""
                    }
                }
            }
            val findings = mutableListOf<MailboxFinding>()
            if (!readable) {
                entries = emptyList()
                try {
                    store.put("$key:damaged", raw ?: "")
                } catch (_: Exception) {
                    // Keeping the damaged copy is best effort; the finding is not.
                }
                findings += MailboxFinding(MailboxLedgerFormat.CHAIN_BROKEN, "ledger", detectedAt)
            }
            return MailboxLedger(crypto, store, userId, mac, entries, baseIndex, basePrevMac, findings)
        }

        private val lenient = Json { ignoreUnknownKeys = true }
    }
}
