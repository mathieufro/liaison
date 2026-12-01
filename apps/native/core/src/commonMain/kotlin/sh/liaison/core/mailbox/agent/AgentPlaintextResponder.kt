// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.mailbox.agent

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import sh.liaison.core.mailbox.crypto.OpenedMessage

/**
 * The phone's half of the two-phase agent read: a port of the web's
 * agent-plaintext-responder.ts, check for check and refusal for refusal (the
 * shared vectors' `jobTurnResponder` cases hold it to the web's posted bodies).
 *
 * The consent bound lives where the key is, so every check runs here on this
 * app's own evidence, in the web's order:
 *  - the TURN NONCE: only a turn this app started and still has open (another
 *    app's turn is answered by a second responder, [answerWithToken], with the
 *    request's answer token, never as the owner and never for a conversion);
 *  - the SWITCH (agent mail access off: nothing, ever), then the LOCK;
 *  - the CAPS per request, per turn and per session ([Caps]);
 *  - `mail.convert` only: every id in the turn's scope, and the person's yes;
 *    this app has no way to ask, so a conversion is always refused here.
 *
 * A read (`mail.read`, `mail.quote`) is served for any message of this mailbox
 * the turn names: the key opens nothing but this person's own mail, and the
 * phone never widens what the web serves. A refusal is POSTED, never silence.
 */
class AgentPlaintextResponder(private val deps: Deps) {
    class Deps(
        val isOpenTurn: (String) -> Boolean,
        val isUnlocked: () -> Boolean,
        val isIdInTurnScope: (messageId: String, turnNonce: String) -> Boolean,
        val agentMailAccessEnabled: () -> Boolean,
        val openMessages: suspend (ids: List<String>, turnNonce: String) -> List<OpenedMessage>,
        val post: suspend (requestId: String, body: JsonObject) -> Unit,
        val recordDisclosure: (DisclosureEntry) -> Unit = {},
        /** `mail.convert` only. Absent means refuse: a client that cannot ask has not asked. */
        val confirmDisclosure: (suspend (disclosure: String, ids: List<String>) -> Boolean)? = null,
        /** `mail.attachment` only. Absent means refuse. */
        val openAttachments: (suspend (List<String>) -> List<Pair<String, String>>)? = null,
        val now: () -> Long = { 0L },
        val answerWithToken: Boolean = false,
    )

    private var releasedThisSession = 0
    private var turnNonce: String? = null
    private var turnRequests = 0
    private var turnReleased = 0

    fun releasedThisSession(): Int = releasedThisSession

    /** Called on lock and on session end. */
    fun reset() {
        releasedThisSession = 0
        turnNonce = null
        turnRequests = 0
        turnReleased = 0
    }

    /** Test seam for the 2000-message session budget. */
    fun setReleasedForTest(count: Int) {
        releasedThisSession = count
    }

    private fun proofOf(request: AgentDecryptRequest): Map<String, JsonElement> =
        if (deps.answerWithToken) {
            mapOf("answerToken" to (request.answerToken?.let(::JsonPrimitive) ?: JsonNull))
        } else {
            mapOf("turnNonce" to JsonPrimitive(request.turnNonce), "turnOwner" to JsonPrimitive(true))
        }

    private fun startTurnIfNew(nonce: String) {
        if (turnNonce == nonce) return
        turnNonce = nonce
        turnRequests = 0
        turnReleased = 0
    }

    private suspend fun refuse(
        request: AgentDecryptRequest,
        reason: String,
        locked: Boolean = false,
        turnOwner: Boolean = true,
    ): AgentPlaintextOutcome {
        val proof = if (!turnOwner) mapOf("turnNonce" to JsonPrimitive(request.turnNonce)) else proofOf(request)
        val denied = buildMap<String, JsonElement> {
            put("reason", JsonPrimitive(reason))
            if (locked) put("code", JsonPrimitive("locked"))
        }
        try {
            deps.post(request.requestId, JsonObject(proof + ("denied" to JsonObject(denied))))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // A refusal that cannot be delivered still stands locally.
        }
        return AgentPlaintextOutcome(accepted = false, reason = reason)
    }

    suspend fun handle(request: AgentDecryptRequest): AgentPlaintextOutcome {
        // Order matters: the nonce before the lock, so a forged turn cannot learn the lock state.
        if (deps.answerWithToken && (request.answerToken == null || request.requestKind == AgentDecryptRequest.CONVERT)) {
            return AgentPlaintextOutcome(accepted = false, reason = "this request is for the window that started the turn")
        }
        if (!deps.isOpenTurn(request.turnNonce)) {
            return refuse(
                request,
                "this request names a turn this browser did not start, or one that is no longer open",
                turnOwner = false,
            )
        }
        if (!deps.agentMailAccessEnabled()) {
            return refuse(request, "the agent's access to this mailbox is turned off in the mailbox security settings")
        }
        if (!deps.isUnlocked()) {
            return refuse(request, "this mailbox is locked, so nothing can be decrypted", locked = true)
        }
        startTurnIfNew(request.turnNonce)

        val ids = request.messageIds
        if (ids.isEmpty()) return refuse(request, "this request named no messages")
        if (ids.size > Caps.PER_REQUEST) {
            return refuse(request, "one request may ask for at most ${Caps.PER_REQUEST} messages, and this one asked for ${ids.size}")
        }
        if (turnRequests >= Caps.REQUESTS_PER_TURN) {
            return refuse(request, "this turn has already asked ${Caps.REQUESTS_PER_TURN} times, which is as often as one turn may ask")
        }
        if (turnReleased + ids.size > Caps.PER_TURN) {
            return refuse(request, "this turn has reached the ${Caps.PER_TURN} message limit for a single turn")
        }
        if (releasedThisSession + ids.size > Caps.PER_SESSION) {
            return refuse(request, "this session has reached its ${Caps.PER_SESSION} message budget, so unlock again to continue")
        }
        if (request.requestKind == AgentDecryptRequest.CONVERT) {
            val outOfScope = ids.count { !deps.isIdInTurnScope(it, request.turnNonce) }
            if (outOfScope > 0) {
                return refuse(request, "$outOfScope of the messages asked for are out of scope for this turn, so nothing was released")
            }
        }

        if (request.requestKind == AgentDecryptRequest.ATTACHMENT) {
            val opener = deps.openAttachments
                ?: return refuse(request, "this browser cannot open the encrypted attachments this send needs, so nothing was released")
            val files = try {
                opener(ids)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Said, never swallowed: the agent has to tell the person why (locked, too large, did not decrypt).
                val code = (e as? AttachmentOpenException)?.code
                if (code == AttachmentOpenFailure.MAILBOX_LOCKED) {
                    return refuse(request, "this mailbox is locked, so nothing can be decrypted", locked = true)
                }
                val reason = when {
                    code == AttachmentOpenFailure.TOO_LARGE -> "this attachment is larger than the 25 MB the agent may receive, so nothing was opened"
                    !e.message.isNullOrEmpty() -> e.message!!
                    else -> "the attachment could not be opened, so nothing was released"
                }
                return refuse(request, reason)
            }
            val byFileId = files.toMap()
            val missing = ids.count { byFileId[it].isNullOrEmpty() }
            if (missing > 0) {
                return refuse(request, "$missing of the attachments asked for did not decrypt, so nothing was released")
            }
            val items = JsonArray(ids.map { JsonObject(mapOf("messageId" to JsonPrimitive(it), "bytesBase64" to JsonPrimitive(byFileId.getValue(it)))) })
            deps.post(request.requestId, JsonObject(proofOf(request) + mapOf("items" to items, "undecryptable" to JsonArray(emptyList()))))
            released(request, ids)
            return AgentPlaintextOutcome(accepted = true, released = ids.size)
        }

        var consented: Boolean? = null
        if (request.requestKind == AgentDecryptRequest.CONVERT) {
            val confirm = deps.confirmDisclosure
                ?: return refuse(
                    request,
                    "this browser cannot ask you to confirm making this conversation readable by the team, so nothing was released",
                )
            val disclosure = request.disclosure
                ?: "This will make the message body and subject readable by everyone with access to this inbox."
            consented = confirm(disclosure, ids)
            if (!consented) {
                return refuse(request, "you chose not to make this conversation readable by the team, so nothing was released")
            }
        }

        val opened = deps.openMessages(ids, request.turnNonce)
        val openedIds = opened.map { it.id }.toSet()
        val undecryptable = ids.filter { it !in openedIds }
        val items = opened.map { m ->
            val fields = linkedMapOf<String, JsonElement>(
                "messageId" to JsonPrimitive(m.id),
                "subject" to text(m.subject),
                "textBody" to text(m.textBody),
                "htmlBody" to text(m.htmlBody),
            )
            if (request.requestKind == AgentDecryptRequest.QUOTE) {
                fields["quotedBody"] = text(m.textBody)
                fields["resolvedSubject"] = text(m.subject)
            }
            JsonObject(fields)
        }
        val body = LinkedHashMap(proofOf(request))
        body["items"] = JsonArray(items)
        body["undecryptable"] = JsonArray(undecryptable.map(::JsonPrimitive))
        if (consented == true) body["consented"] = JsonPrimitive(true)
        deps.post(request.requestId, JsonObject(body))
        released(request, opened.map { it.id })
        return AgentPlaintextOutcome(accepted = true, released = items.size)
    }

    private fun released(request: AgentDecryptRequest, ids: List<String>) {
        turnRequests += 1
        turnReleased += ids.size
        releasedThisSession += ids.size
        deps.recordDisclosure(DisclosureEntry(request.requestId, request.turnNonce, request.requestKind, ids, deps.now()))
    }

    private fun text(value: String?): JsonElement = value?.let(::JsonPrimitive) ?: JsonNull

    /** agent-plaintext-responder.ts `AGENT_PLAINTEXT_CAPS`: enforced here, nothing on the server raises them. */
    object Caps {
        const val PER_REQUEST = 25
        const val PER_TURN = 200
        const val REQUESTS_PER_TURN = 8
        const val PER_SESSION = 2000
    }
}

/** The ids-only request as it arrives on the `kernel:agent_stream` event. */
data class AgentDecryptRequest(
    val requestId: String,
    val turnNonce: String,
    val requestKind: String,
    val messageIds: List<String>,
    val purpose: String = "",
    val expiresAt: String = "",
    val disclosure: String? = null,
    val answerToken: String? = null,
) {
    companion object {
        const val READ = "mail.read"
        const val QUOTE = "mail.quote"
        const val ATTACHMENT = "mail.attachment"
        const val CONVERT = "mail.convert"
    }
}

data class AgentPlaintextOutcome(val accepted: Boolean, val reason: String? = null, val released: Int? = null)

data class DisclosureEntry(val requestId: String, val turnNonce: String, val requestKind: String, val messageIds: List<String>, val at: Long)
