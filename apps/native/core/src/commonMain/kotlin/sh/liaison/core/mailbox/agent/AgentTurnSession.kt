// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.agent

import sh.liaison.core.mailbox.crypto.OpenedMessage

/**
 * What this app knows about the turns IT started: a port of the web's
 * agent-turn-session.ts. The responder's three client-side questions resolve
 * here: is this a turn I started and still have open (`isOpenTurn`), was this id
 * surfaced in it (`isIdInTurnScope`, binding a conversion only), and do I already
 * hold the plaintext it wants (`preOpened`: a drained client job opened its mail
 * before submitting the turn). Plaintext lives here for the turn only, in memory:
 * [end], [reset] and the 15 minute sweep drop it.
 */
class AgentTurnSession(
    private val now: () -> Long,
    private val mintNonce: () -> String,
) {
    private class OpenTurn(val allowedIds: MutableSet<String>, val preOpened: Map<String, OpenedMessage>, val openedAt: Long)

    private val turns = LinkedHashMap<String, OpenTurn>()

    private fun sweep() {
        val cutoff = now() - TURN_STALE_AFTER_MS
        turns.entries.removeAll { it.value.openedAt < cutoff }
    }

    /** Mint a nonce and open a turn scope for it. */
    fun begin(allowedIds: List<String> = emptyList(), preOpened: List<OpenedMessage> = emptyList()): String = synchronizedTurns {
        sweep()
        val nonce = mintNonce()
        val opened = LinkedHashMap<String, OpenedMessage>()
        for (m in preOpened) opened[m.id] = m
        val allowed = LinkedHashSet(allowedIds)
        allowed += opened.keys
        turns[nonce] = OpenTurn(allowed, opened, now())
        nonce
    }

    /** Widen an open turn's scope as its own results name new ids. */
    fun addIds(turnNonce: String, ids: List<String>) = synchronizedTurns {
        turns[turnNonce]?.allowedIds?.addAll(ids)
        Unit
    }

    fun end(turnNonce: String) = synchronizedTurns {
        turns.remove(turnNonce)
        Unit
    }

    fun openTurnNonces(): List<String> = synchronizedTurns {
        sweep()
        turns.keys.toList()
    }

    fun isOpenTurn(turnNonce: String): Boolean = synchronizedTurns {
        sweep()
        turnNonce in turns
    }

    fun isIdInTurnScope(messageId: String, turnNonce: String): Boolean = synchronizedTurns {
        turns[turnNonce]?.allowedIds?.contains(messageId) ?: false
    }

    fun preOpened(turnNonce: String, ids: List<String>): List<OpenedMessage> = synchronizedTurns {
        val turn = turns[turnNonce] ?: return@synchronizedTurns emptyList()
        ids.mapNotNull { turn.preOpened[it] }
    }

    fun openTurnCount(): Int = synchronizedTurns { turns.size }

    fun reset() = synchronizedTurns {
        turns.clear()
    }

    // Confined: the runtime calls this from its single-threaded dispatcher only
    // (MailboxAgentRuntime), so the map needs no lock of its own.
    private inline fun <T> synchronizedTurns(body: () -> T): T = body()

    companion object {
        /** A turn nobody closed must not keep its scope open forever. */
        const val TURN_STALE_AFTER_MS = 15L * 60 * 1000
    }
}

/**
 * agent-turn-session.ts `openMessagesForTurn`: plaintext already held for the
 * turn is served from it, only the rest reaches the mailbox session.
 */
fun openMessagesForTurn(
    session: AgentTurnSession,
    fallback: suspend (List<String>) -> List<OpenedMessage>,
): suspend (List<String>, String) -> List<OpenedMessage> = { ids, turnNonce ->
    val have = session.preOpened(turnNonce, ids)
    val haveIds = have.map { it.id }.toSet()
    val missing = ids.filter { it !in haveIds }
    if (missing.isEmpty()) have else have + fallback(missing)
}
