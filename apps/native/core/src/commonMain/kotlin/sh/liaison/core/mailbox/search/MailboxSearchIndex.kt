// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.search

/**
 * adapter.ts `MailIndexDocument`: [metadata] is the cleartext half (the server
 * holds it anyway), [content] the decrypted one.
 */
data class MailIndexDocument(
    val id: String,
    val accountId: String,
    val conversationId: String,
    val sentAt: String,
    val metadata: String,
    val content: String,
)

/**
 * The phone's search index over its private mailbox: a port of the web's
 * memory-adapter.ts (same tokenizers, AND of exact tokens, newest first, the
 * same limit clamp), held in MEMORY ONLY for the unlocked session.
 *
 * Nothing here is ever written to storage: the web persists its shards sealed
 * under D7, the phone does not persist them at all, so a lock (or the process
 * ending) drops every token. [search] returns message ids, never text.
 *
 * Not thread-safe: the agent runtime uses it from its one confined dispatcher.
 */
class MailboxSearchIndex(private val maxDocuments: Int = MAX_DOCUMENTS) {
    private class Stored(
        val accountId: String,
        val conversationId: String,
        val sentAt: String,
        val metadataTokens: Set<String>,
        val contentTokens: Set<String>,
    )

    private val docs = LinkedHashMap<String, Stored>()

    /** True when documents were dropped to stay under [maxDocuments]: the index is then partial. */
    var evicted: Boolean = false
        private set

    fun add(doc: MailIndexDocument) {
        docs[doc.id] = Stored(doc.accountId, doc.conversationId, doc.sentAt, tokenizeMailMetadata(doc.metadata).toSet(), tokenizeMailText(doc.content).toSet())
    }

    fun addMany(list: List<MailIndexDocument>) {
        for (doc in list) add(doc)
        if (docs.size > maxDocuments) {
            // Keep the newest: a mailbox search almost always wants the recent one.
            val drop = docs.entries.sortedBy { it.value.sentAt }.take(docs.size - maxDocuments).map { it.key }
            for (id in drop) docs.remove(id)
            evicted = true
        }
    }

    fun remove(id: String) {
        docs.remove(id)
    }

    fun has(id: String): Boolean = id in docs

    fun size(): Int = docs.size

    /** memory-adapter.ts `search`: ids, newest first, capped by [clampSearchLimit]. */
    fun search(text: String, limit: Int? = null, accountIds: List<String>? = null): List<String> {
        val terms = tokenizeMailText(text)
        if (terms.isEmpty()) return emptyList()
        val scope = accountIds?.takeIf { it.isNotEmpty() }?.toSet()
        val hits = docs.entries.filter { (_, stored) ->
            (scope == null || stored.accountId in scope) &&
                terms.all { it in stored.metadataTokens || it in stored.contentTokens }
        }
        return hits.sortedByDescending { it.value.sentAt }.map { it.key }.take(clampSearchLimit(limit))
    }

    fun clear() {
        docs.clear()
        evicted = false
    }

    companion object {
        /** The phone's memory ceiling: past it the oldest documents go and the index says it is partial. */
        const val MAX_DOCUMENTS: Int = 20_000

        /** adapter.ts `SEARCH_RESULT_LIMIT_DEFAULT` / `SEARCH_RESULT_LIMIT_MAX`. */
        const val SEARCH_RESULT_LIMIT_DEFAULT: Int = 50
        const val SEARCH_RESULT_LIMIT_MAX: Int = 200

        private val SEPARATORS = Regex("[^a-z0-9@._-]+")
        private val EDGES = Regex("^[._-]+|[._-]+$")
        private val PARTS = Regex("[@._-]+")

        fun clampSearchLimit(limit: Int?): Int =
            if (limit == null) SEARCH_RESULT_LIMIT_DEFAULT else limit.coerceIn(1, SEARCH_RESULT_LIMIT_MAX)

        /** adapter.ts `tokenizeMailText`: an address stays one token. */
        fun tokenizeMailText(value: String): List<String> =
            value.lowercase().split(SEPARATORS).map { it.replace(EDGES, "") }.filter { it.isNotEmpty() }

        /** adapter.ts `tokenizeMailMetadata`: each token, and an address's parts as their own tokens. */
        fun tokenizeMailMetadata(value: String): List<String> {
            val tokens = LinkedHashSet<String>()
            for (token in tokenizeMailText(value)) {
                tokens += token
                for (part in token.split(PARTS)) if (part.length > 1) tokens += part
            }
            return tokens.toList()
        }
    }
}
