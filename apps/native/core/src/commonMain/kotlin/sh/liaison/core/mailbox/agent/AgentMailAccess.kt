// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.agent

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull
import sh.liaison.core.platform.SecureStore

/**
 * The agent-mail-access switch on the phone: a port of the web's
 * agent-mail-access.ts relay rules. The phone has no switch of its own; it
 * follows the person's choice made on the web or desktop, and every read the
 * responder serves consults [enabled] first.
 *
 *  - A change applies only when newer (`at`) than the one held, so a replayed old
 *    record cannot undo a newer choice.
 *  - An OFF applies as is (the safe direction).
 *  - An ON applies only when its MAC verifies: HMAC under D8 of
 *    `liaison.agent-mail-access.v1\n<userId>\non\n<at>` (`MailboxSession.ledgerMac`),
 *    which the server cannot forge. A locked phone cannot check it and keeps its
 *    value; it re-reads on unlock and before each drain.
 *
 * Default ON with `at = 0` (never synced), exactly as the web: it is a refusal
 * preference, never a grant, and an OFF anywhere reaches this phone through
 * [applyRemote].
 */
class AgentMailAccess(private val store: SecureStore?, private val storeKey: String) {
    private var enabled: Boolean
    private var at: Long

    init {
        val raw = try {
            store?.get(storeKey)
        } catch (_: Exception) {
            null
        }
        val parsed = raw?.let {
            try {
                Json.parseToJsonElement(it) as? JsonObject
            } catch (_: Exception) {
                null
            }
        }
        enabled = (parsed?.get("enabled") as? JsonPrimitive)?.booleanOrNull != false
        at = (parsed?.get("at") as? JsonPrimitive)?.longOrNull ?: 0L
    }

    fun enabled(): Boolean = enabled

    private fun write(nextEnabled: Boolean, nextAt: Long) {
        enabled = nextEnabled
        at = nextAt
        try {
            store?.set(storeKey, """{"enabled":$nextEnabled,"at":$nextAt}""")
        } catch (_: Exception) {
            // The in-memory value still reflects the choice for this process.
        }
    }

    /**
     * Apply a relayed record. Returns whether this device's value moved; never throws.
     * [mac] is the unlocked session's D8 MAC, or null while locked.
     */
    suspend fun applyRemote(
        remoteEnabled: Boolean?,
        remoteAt: Long?,
        remoteMac: String?,
        userId: String?,
        mac: (suspend (List<String>) -> List<String>)?,
    ): Boolean {
        if (remoteEnabled == null || remoteAt == null) return false
        if (remoteAt <= at) return false
        if (!remoteEnabled) {
            write(false, remoteAt)
            return true
        }
        if (remoteMac == null || userId == null || mac == null) return false
        val expected = try {
            mac(listOf(statement(userId, true, remoteAt))).firstOrNull()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return false
        }
        if (expected == null || expected != remoteMac) return false
        if (remoteAt <= at) return false
        write(true, remoteAt)
        return true
    }

    companion object {
        const val STATEMENT_LABEL = "liaison.agent-mail-access.v1"

        /** agent-mail-access.ts `agentMailAccessStatement`. */
        fun statement(userId: String, enabled: Boolean, at: Long): String =
            listOf(STATEMENT_LABEL, userId, if (enabled) "on" else "off", at.toString()).joinToString("\n")
    }
}
