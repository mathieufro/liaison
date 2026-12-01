// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.search

import kotlin.coroutines.cancellation.CancellationException
import sh.liaison.core.mail.SealedListingPage
import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxErrorCode
import sh.liaison.core.mailbox.crypto.OpenedMessage

/** Why a [MailboxIndexSync.step] ended. */
enum class IndexSyncStop { CAUGHT_UP, BUDGET, LOCKED, STALLED }

/**
 * index-sync.ts `syncSearchIndex` on the phone: walk the sealed listing
 * (`GET /api/mailbox/sync-cursor`) over its change cursor, open each row with
 * the session and add its text to the in-memory [index].
 *
 * HONEST, as on the web: a lock part way stops the walk where it is (the cursor
 * does not move past a page that did not fully open), and [indexComplete] is
 * true only once a walk reached the end of the listing and nothing was evicted.
 * A row this keyring cannot open (not the person's, tampered) is left out
 * rather than stalling the walk. The cursor and the index live in memory only:
 * [reset] (lock, sign-out) drops both.
 */
class MailboxIndexSync(
    val index: MailboxSearchIndex,
    private val fetchPage: suspend (cursor: String?, limit: Int) -> SealedListingPage,
    /** Opens one row; throws MAILBOX_LOCKED when the mailbox locked. */
    private val open: suspend (sh.liaison.core.mailbox.crypto.SealedMessagePayload) -> OpenedMessage,
    private val pageSize: Int = PAGE_SIZE,
) {
    private var cursor: String? = null
    private var reachedEnd = false

    fun indexComplete(): Boolean = reachedEnd && !index.evicted

    fun reset() {
        cursor = null
        reachedEnd = false
        index.clear()
    }

    /** Walks at most [maxPages] pages from the cursor. */
    suspend fun step(maxPages: Int): IndexSyncStop {
        repeat(maxPages) {
            val page = fetchPage(cursor, pageSize)
            val documents = mutableListOf<MailIndexDocument>()
            for (row in page.rows) {
                val sealed = row.sealed ?: continue
                val opened = try {
                    open(sealed)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: MailboxCryptoException) {
                    if (e.code == MailboxErrorCode.MAILBOX_LOCKED) {
                        // What opened stays; the cursor stays before this page.
                        index.addMany(documents)
                        return IndexSyncStop.LOCKED
                    }
                    null
                } catch (_: Exception) {
                    null
                } ?: continue
                documents += MailIndexDocument(
                    id = row.id,
                    accountId = row.accountId,
                    conversationId = row.conversationId,
                    sentAt = row.sentAt.orEmpty(),
                    metadata = row.metadata,
                    content = listOfNotNull(opened.subject, opened.textBody, opened.snippet).filter { it.isNotEmpty() }.joinToString(" \n"),
                )
            }
            index.addMany(documents)
            if (page.rows.isNotEmpty() || page.cursor.isNotEmpty()) cursor = page.cursor.ifEmpty { cursor }
            if (page.done) {
                reachedEnd = true
                return IndexSyncStop.CAUGHT_UP
            }
            // A source that returns nothing and is not done would spin forever.
            if (page.rows.isEmpty()) return IndexSyncStop.STALLED
        }
        return IndexSyncStop.BUDGET
    }

    companion object {
        /** Rows per page: one page opens this many messages before the runtime serves anything else. */
        const val PAGE_SIZE: Int = 100
    }
}
