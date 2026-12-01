// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.sign

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.longOrNull
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.ClientActionAnswer
import sh.liaison.core.contract.ContractJson
import sh.liaison.core.contract.DecideClientActionRequest
import sh.liaison.core.contract.DecideClientActionRequestDecision
import sh.liaison.core.contract.GetClientActionDocumentRequest
import sh.liaison.core.contract.GetClientActionDocumentRequestFormat
import sh.liaison.core.contract.GetClientActionDocumentResponse
import sh.liaison.core.contract.GetClientActionDocumentResponsePages
import sh.liaison.core.contract.GetClientActionDocumentResponseText
import sh.liaison.core.contract.MarkClientActionSeenRequest
import sh.liaison.core.contract.OpenClientActionResponse
import sh.liaison.core.contract.OpenClientActionResponseOpen
import sh.liaison.core.contract.OpenClientActionResponseOpenKind
import sh.liaison.core.contract.RequestClientActionHelpRequest
import sh.liaison.core.contract.RequestClientActionHelpRequestType
import sh.liaison.core.contract.RouteSpec
import sh.liaison.core.contract.Routes
import sh.liaison.core.contract.SendClientActionCodeRequest
import sh.liaison.core.contract.SendClientActionCodeResponse
import sh.liaison.core.contract.VerifyClientActionCodeRequest

/** Why the member cannot sign here at all (my-link's refusals, web `kernel.staffSign.*`). */
enum class SignRefusal { NOT_YOUR_TURN, SESSION_RESTRICTED, ANSWERED, GONE }

/** A closed page's state (`client-action.page.frame.<state>`), with the sender and the one next step. */
data class SignFrame(val state: String, val senderName: String, val org: String, val next: String)

/** What the identity and sign steps say went wrong, as the web page words it. */
sealed interface SignProblem {
    data class WrongCode(val left: Int) : SignProblem
    data object CodeEnded : SignProblem
    data class Paused(val retryAt: String?) : SignProblem
    data object SendFailed : SignProblem
    data object NoMailOnDemo : SignProblem
    data object NotShown : SignProblem
    data object InvalidText : SignProblem
    data object NameNotDrawable : SignProblem
    data object NameMismatch : SignProblem
    data object PhraseMismatch : SignProblem
    data object ProofEnded : SignProblem
    data object VersionChanged : SignProblem
    /** Storage or the document's app did not answer: try again in a moment. */
    data object Down : SignProblem
    /** The device is offline: nothing was sent (a decision is never queued). */
    data object Offline : SignProblem
    /** The answer to a decision was lost; asking again cannot sign twice. */
    data object Unsure : SignProblem
}

enum class SignStep { READ, IDENTITY, SIGN }

/** The open page: the document, then who you are, then the decision. */
data class SignPage(
    val org: String,
    val senderName: String,
    val kind: OpenClientActionResponseOpenKind,
    val title: String,
    val ref: String,
    val validUntil: String,
    val summary: List<Pair<String, String>>,
    val maskedEmail: String,
    val phrase: String?,
    val step: SignStep = SignStep.READ,
    /** Page numbers (1-based) of the frozen pages, or empty while the text alone is read. */
    val pages: List<Int> = emptyList(),
    /** The document as text (Read as text), when asked. */
    val text: String? = null,
    val documentFailed: Boolean = false,
    /** The end of the document was on screen: only then may Continue be pressed. */
    val reachedEnd: Boolean = false,
    val codeSentTo: String? = null,
    val nextCodeAt: String? = null,
    val words: String? = null,
    val busy: Boolean = false,
    val problem: SignProblem? = null,
)

sealed interface SignState {
    data object Loading : SignState
    data class Refused(val why: SignRefusal) : SignState
    data class Closed(val frame: SignFrame) : SignState
    /** Nothing loaded (offline, server down): Retry. */
    data object LoadFailed : SignState
    data class Open(val page: SignPage) : SignState
    data class Done(val decision: String, val copyTo: String, val senderName: String) : SignState
}

/**
 * The member's own Read and sign (web StaffSignTab + ClientActionPage), as a state machine
 * over the token-bound steps. The link token lives in this object only: never persisted,
 * never logged, never in a URL; [close] forgets it. Verify and decide carry the session
 * too (the transport adds the bearer). A decision is sent at most once at a time, never
 * offline and never queued; a lost answer is resolved by asking again, which the server
 * answers with the decided frame (409) instead of deciding twice.
 */
class SignFlow(
    private val actionId: String,
    /** POST /api/client-actions/:id/my-link: the token, or the refusal's ApiError. */
    private val myLink: suspend (String) -> String,
    /** One step (LiaisonApi.clientActionStep). */
    private val step: suspend (RouteSpec, JsonElement) -> ClientActionAnswer,
    /** The device can reach the network now. */
    private val online: () -> Boolean,
    /** The page's language, for the consent words. */
    private val lang: String,
) {
    private val _state = MutableStateFlow<SignState>(SignState.Loading)
    val state: StateFlow<SignState> = _state.asStateFlow()

    private var token: String? = null
    private var proof: String? = null
    private var deciding = false

    suspend fun start() {
        _state.value = SignState.Loading
        val t =
            try {
                myLink(actionId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError.Http) {
                _state.value = SignState.Refused(refusalOf(e.code, e.status))
                return
            } catch (_: ApiError) {
                _state.value = SignState.LoadFailed
                return
            }
        token = t
        open()
    }

    private suspend fun open() {
        val answer = call(Routes.openClientAction, SendClientActionCodeRequest(t = token ?: return)) ?: return loadFailed()
        if (answer.status != 200) return closedOrFailed(answer)
        when (val page = decodeOrNull<OpenClientActionResponse>(answer.json())) {
            is OpenClientActionResponseOpen -> {
                _state.value = SignState.Open(
                    SignPage(
                        org = page.sender.org,
                        senderName = page.sender.name,
                        kind = page.kind,
                        title = page.title,
                        ref = page.ref,
                        validUntil = page.valid_until,
                        summary = page.summary.map { it.k to it.v },
                        maskedEmail = page.invited_email_masked,
                        phrase = page.phrase,
                    ),
                )
                loadDocument()
            }
            null -> loadFailed()
            else -> _state.value = SignState.Closed(frameOf(answer.json()) ?: return loadFailed())
        }
    }

    /** The page list (marks the document shown), falling back to the text when it has no pages. */
    suspend fun loadDocument() {
        val t = token ?: return
        updatePage { it.copy(documentFailed = false) }
        val answer = call(Routes.getClientActionDocument, GetClientActionDocumentRequest(format = GetClientActionDocumentRequestFormat.PAGES, t = t))
        if (answer == null || answer.status != 200) {
            if (answer != null && answer.status == 410) return closedOrFailed(answer)
            updatePage { it.copy(documentFailed = true) }
            return
        }
        val doc = decodeOrNull<GetClientActionDocumentResponse>(answer.json())
        if (doc is GetClientActionDocumentResponsePages) {
            updatePage { it.copy(pages = doc.content.map { p -> p.n.toInt() }) }
        } else {
            updatePage { it.copy(documentFailed = true) }
        }
    }

    /** The bytes of page [n] (a picture) or of the PDF ([n] null), or null when they did not come. */
    suspend fun documentBytes(n: Int?): ByteArray? {
        val t = token ?: return null
        val body =
            if (n == null) {
                GetClientActionDocumentRequest(format = GetClientActionDocumentRequestFormat.PDF, t = t)
            } else {
                GetClientActionDocumentRequest(format = GetClientActionDocumentRequestFormat.PAGE, n = n.toLong(), t = t)
            }
        val answer = call(Routes.getClientActionDocument, body) ?: return null
        return answer.bytes.takeIf { answer.status == 200 && !answer.isJson }
    }

    /** Read as text: what the file says, never what is signed. */
    suspend fun readAsText() {
        val t = token ?: return
        val answer = call(Routes.getClientActionDocument, GetClientActionDocumentRequest(format = GetClientActionDocumentRequestFormat.TEXT, t = t)) ?: return
        val doc = decodeOrNull<GetClientActionDocumentResponse>(answer.json()) as? GetClientActionDocumentResponseText ?: return
        updatePage { it.copy(text = doc.content) }
    }

    /** The last page was on screen: Continue turns on, and the server records it once. */
    suspend fun reachedEnd() {
        val page = (state.value as? SignState.Open)?.page ?: return
        if (page.reachedEnd) return
        updatePage { it.copy(reachedEnd = true) }
        val t = token ?: return
        call(Routes.markClientActionSeen, MarkClientActionSeenRequest(reached_end = true, t = t))
    }

    /** Continue: to who you are, and the code is emailed. */
    suspend fun continueToIdentity() {
        val page = (state.value as? SignState.Open)?.page ?: return
        if (!page.reachedEnd) return
        updatePage { it.copy(step = SignStep.IDENTITY, problem = null) }
        sendCode()
    }

    suspend fun sendCode() {
        val t = token ?: return
        if (!online()) return updatePage { it.copy(problem = SignProblem.Offline) }
        updatePage { it.copy(busy = true, problem = null) }
        val answer = call(Routes.sendClientActionCode, SendClientActionCodeRequest(t = t))
        updatePage { it.copy(busy = false) }
        if (answer == null) return updatePage { it.copy(problem = SignProblem.Offline) }
        if (answer.status == 202) {
            val sent = decodeOrNull<SendClientActionCodeResponse>(answer.json())
            updatePage { it.copy(codeSentTo = sent?.sent_to, nextCodeAt = sent?.next_at) }
            return
        }
        problemOrClosed(answer)
    }

    /** Checks the code with the typed name (and capacity): the proof and the consent words. */
    suspend fun verify(code: String, name: String, capacity: String?) {
        val t = token ?: return
        val page = (state.value as? SignState.Open)?.page ?: return
        if (page.busy) return
        if (!online()) return updatePage { it.copy(problem = SignProblem.Offline) }
        updatePage { it.copy(busy = true, problem = null) }
        val answer = call(
            Routes.verifyClientActionCode,
            VerifyClientActionCodeRequest(code = code.trim(), name = name, capacity = capacity?.takeIf { it.isNotBlank() }, lang = lang, t = t),
        )
        updatePage { it.copy(busy = false) }
        if (answer == null) return updatePage { it.copy(problem = SignProblem.Offline) }
        if (answer.status == 200) {
            val body = answer.json() as? JsonObject
            val p = body?.str("proof")
            if (p == null) return updatePage { it.copy(problem = SignProblem.Down) }
            proof = p
            updatePage { it.copy(step = SignStep.SIGN, words = body.str("words")) }
            return
        }
        problemOrClosed(answer)
    }

    /**
     * Sign / accept / approve ([decline] false), or decline with an optional [reason]. One
     * at a time; offline it is refused, never queued. A lost answer leaves [SignProblem.Unsure]:
     * asking again is safe (the server decides once; a repeat answers the decided frame).
     */
    suspend fun decide(decline: Boolean, typedName: String?, typedPhrase: String?, reason: String?) {
        val t = token ?: return
        val page = (state.value as? SignState.Open)?.page ?: return
        if (deciding) return
        if (!online()) return updatePage { it.copy(problem = SignProblem.Offline) }
        if (!decline && (!page.reachedEnd || proof == null)) return
        deciding = true
        updatePage { it.copy(busy = true, problem = null) }
        val wanted = if (decline) DecideClientActionRequestDecision.DECLINE else decisionOf(page.kind)
        val answer =
            try {
                call(
                    Routes.decideClientAction,
                    DecideClientActionRequest(
                        decision = wanted,
                        proof = if (decline) null else proof,
                        typed_name = if (decline) null else typedName,
                        typed_phrase = if (decline) null else typedPhrase,
                        reason = if (decline) reason?.takeIf { it.isNotBlank() } else null,
                        t = t,
                    ),
                )
            } finally {
                deciding = false
            }
        updatePage { it.copy(busy = false) }
        if (answer == null) return updatePage { it.copy(problem = SignProblem.Unsure) }
        val body = answer.json() as? JsonObject
        val decided = decidedState(wanted)
        when {
            answer.status == 200 -> done(body?.str("state") ?: decided, body?.str("copy_to").orEmpty(), page.senderName)
            // A repeat after a lost answer: the server says it is already decided our way.
            (answer.status == 409 || answer.status == 410) && body?.str("state") == decided ->
                done(decided, page.maskedEmail, page.senderName)
            else -> problemOrClosed(answer)
        }
    }

    /**
     * A closed page's one action (`client-action.page.frame.<state>.action`): the copy again,
     * the new link again, or a word to the sender. The server answers every request the
     * same way and never confirms what was asked; true when it was sent.
     */
    suspend fun requestFor(frame: SignFrame): Boolean {
        val t = token ?: return false
        if (!online()) return false
        val type =
            when {
                frame.next == "email_copy" -> RequestClientActionHelpRequestType.COPY
                frame.next == "resend_link" -> RequestClientActionHelpRequestType.RESEND_LINK
                frame.state == "revoked" || frame.state == "ended" -> RequestClientActionHelpRequestType.QUESTION
                else -> RequestClientActionHelpRequestType.NEW_LINK
            }
        val answer = call(Routes.requestClientActionHelp, RequestClientActionHelpRequest(type = type, t = t)) ?: return false
        return answer.status == 202
    }

    /** Forgets the token and the proof (the screen left). */
    fun close() {
        token = null
        proof = null
    }

    // ---- reading answers -----------------------------------------------------------------

    private fun done(decision: String, copyTo: String, sender: String) {
        proof = null
        token = null
        _state.value = SignState.Done(decision, copyTo, sender)
    }

    private fun problemOrClosed(answer: ClientActionAnswer) {
        val body = answer.json() as? JsonObject
        val frame = frameOf(body)
        if (frame != null) {
            _state.value = SignState.Closed(frame)
            return
        }
        val error = body?.get("error") as? JsonObject
        val problem =
            when (error?.str("code")) {
                "wrong_code" -> SignProblem.WrongCode(((error["left"] as? JsonPrimitive)?.longOrNull ?: 0).toInt())
                "code_ended", "code_required" -> SignProblem.CodeEnded
                "paused", "rate_limited" -> SignProblem.Paused(error.str("retry_at"))
                "send_failed" -> SignProblem.SendFailed
                "NO_MAIL_ON_DEMO" -> SignProblem.NoMailOnDemo
                "DOCUMENT_NOT_SHOWN" -> SignProblem.NotShown
                "invalid_text", "invalid_body" -> SignProblem.InvalidText
                "name_not_drawable" -> SignProblem.NameNotDrawable
                "name_mismatch" -> SignProblem.NameMismatch
                "phrase_mismatch" -> SignProblem.PhraseMismatch
                "bad_proof" -> SignProblem.ProofEnded.also { proof = null }
                "VERSION_CHANGED" -> SignProblem.VersionChanged
                "session_required" -> return run { _state.value = SignState.Refused(SignRefusal.SESSION_RESTRICTED) }
                "not_found" -> return run { _state.value = SignState.Refused(SignRefusal.GONE) }
                else -> SignProblem.Down
            }
        if (problem == SignProblem.ProofEnded) updatePage { it.copy(step = SignStep.IDENTITY) }
        updatePage { it.copy(problem = problem) }
    }

    private fun closedOrFailed(answer: ClientActionAnswer) {
        val frame = frameOf(answer.json())
        _state.value =
            when {
                frame != null -> SignState.Closed(frame)
                answer.status == 404 -> SignState.Refused(SignRefusal.GONE)
                else -> SignState.LoadFailed
            }
    }

    private fun loadFailed() {
        _state.value = SignState.LoadFailed
    }

    private fun updatePage(change: (SignPage) -> SignPage) =
        _state.update { s -> if (s is SignState.Open) s.copy(page = change(s.page)) else s }

    /** One step; null when the network did not answer (offline, cut). */
    private suspend inline fun <reified T> call(route: RouteSpec, body: T): ClientActionAnswer? =
        try {
            step(route, ContractJson.encodeToJsonElement(body))
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            null
        }

    companion object {
        private val CLOSED = setOf("expired", "used", "revoked", "declined", "signed", "attempts", "replaced", "ended")

        fun refusalOf(code: String?, status: Int): SignRefusal =
            when (code) {
                "not_your_turn" -> SignRefusal.NOT_YOUR_TURN
                "session_restricted" -> SignRefusal.SESSION_RESTRICTED
                "answered" -> SignRefusal.ANSWERED
                else -> if (status == 403) SignRefusal.SESSION_RESTRICTED else SignRefusal.GONE
            }

        fun frameOf(body: JsonElement?): SignFrame? {
            val o = body as? JsonObject ?: return null
            val state = o.str("state")?.takeIf { it in CLOSED } ?: return null
            val sender = o["sender"] as? JsonObject
            return SignFrame(state, sender?.str("name").orEmpty(), sender?.str("org").orEmpty(), o.str("next") ?: "ask_sender")
        }

        fun decisionOf(kind: OpenClientActionResponseOpenKind): DecideClientActionRequestDecision =
            when (kind) {
                OpenClientActionResponseOpenKind.ACCEPT -> DecideClientActionRequestDecision.ACCEPT
                OpenClientActionResponseOpenKind.APPROVE -> DecideClientActionRequestDecision.APPROVE
                else -> DecideClientActionRequestDecision.SIGN
            }

        fun decidedState(d: DecideClientActionRequestDecision): String =
            when (d) {
                DecideClientActionRequestDecision.ACCEPT -> "accepted"
                DecideClientActionRequestDecision.APPROVE -> "approved"
                DecideClientActionRequestDecision.DECLINE -> "declined"
                else -> "signed"
            }

        private fun JsonObject.str(key: String): String? = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull

        private inline fun <reified T> decodeOrNull(e: JsonElement?): T? =
            e?.let { runCatching { ContractJson.decodeFromJsonElement<T>(it) }.getOrNull() }
    }
}
