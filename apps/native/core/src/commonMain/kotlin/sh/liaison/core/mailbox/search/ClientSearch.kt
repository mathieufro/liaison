// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.search

import sh.liaison.core.mailbox.crypto.MailboxCryptoException
import sh.liaison.core.mailbox.crypto.MailboxErrorCode

/** client-search-responder.ts `ClientSearchRequest`. */
data class ClientSearchRequest(
    val requestId: String,
    val turnNonce: String,
    val query: String,
    val accountIds: List<String>? = null,
    val limit: Int? = null,
)

/** What goes on the wire: ids and the completeness flag, never any text. */
data class ClientSearchAnswer(val messageIds: List<String>, val indexComplete: Boolean, val appliedLimit: Int)

/**
 * client-search-responder.ts `answerClientSearch`: the free-text half of
 * `mail__search`, answered from the phone's own index. The query never leaves
 * the phone; the answer is message ids, at most [CLIENT_SEARCH_MAX_RESULTS].
 * Checks in the web's order: the turn nonce before the lock (a stale turn cannot
 * learn the lock state from which refusal it gets), then the lock, then the
 * accounts. A refusal throws MAILBOX_LOCKED, as on the web.
 */
suspend fun answerClientSearch(
    index: MailboxSearchIndex,
    isUnlocked: () -> Boolean,
    turnNonce: () -> String,
    indexComplete: () -> Boolean,
    request: ClientSearchRequest,
    post: suspend (requestId: String, answer: ClientSearchAnswer) -> Unit,
    allowedAccountIds: List<String>? = null,
): ClientSearchAnswer {
    if (request.turnNonce != turnNonce()) {
        throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED, "this search belongs to a turn that is no longer in flight")
    }
    if (!isUnlocked()) {
        throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED, "the mailbox is locked, so it cannot be searched")
    }
    var accountIds = request.accountIds
    if (!accountIds.isNullOrEmpty() && allowedAccountIds != null) {
        val permitted = accountIds.filter { it in allowedAccountIds }
        if (permitted.isEmpty()) {
            // Widening to "every account" would answer a question the caller may not ask.
            throw MailboxCryptoException(MailboxErrorCode.MAILBOX_LOCKED, "this search named an account that is out of scope for this turn")
        }
        accountIds = permitted
    } else if (allowedAccountIds != null) {
        accountIds = allowedAccountIds
    }
    val appliedLimit = minOf(CLIENT_SEARCH_MAX_RESULTS, MailboxSearchIndex.clampSearchLimit(request.limit))
    val ids = index.search(request.query, appliedLimit, accountIds).take(appliedLimit)
    val answer = ClientSearchAnswer(ids, indexComplete(), appliedLimit)
    post(request.requestId, answer)
    return answer
}

/** client-search-responder.ts `CLIENT_SEARCH_MAX_RESULTS`: applied to the result as well as the ask. */
const val CLIENT_SEARCH_MAX_RESULTS: Int = 100
