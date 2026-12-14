// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.agent

import androidx.annotation.StringRes
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.ApprovalsQuery
import sh.liaison.core.approvals.DecisionBody
import sh.liaison.core.approvals.DecisionKind
import sh.liaison.core.approvals.DecisionLabel
import sh.liaison.core.approvals.DecisionOutcome
import sh.liaison.core.contract.EditApprovalPayloadRequest
import sh.liaison.core.contract.ListApprovalsDataItem
import sh.liaison.core.contract.ListApprovalsDataItemStatus
import sh.liaison.core.contract.ListScopeRequestsDataItem
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.LiaisonHaptics
import sh.liaison.core.approvals.DecisionVerb

/** Copy a screen resolves: a string resource with its arguments, or the server's own words. */
sealed interface Say {
    data class Res(@param:StringRes val id: Int, val args: List<Any> = emptyList()) : Say

    data class Raw(val text: String) : Say
}

/** Why an edit was not saved; [changed]: the request moved on since the editor opened it (reload). */
data class EditFailure(val say: Say, val changed: Boolean = false)

/** What waits on the person: access requests they may grant, then the approvals they may decide. */
data class ApprovalsState(
    val approvals: List<ListApprovalsDataItem>? = null,
    val access: List<ListScopeRequestsDataItem> = emptyList(),
    val loading: Boolean = true,
    /** The last load failed: with no list yet the screen says so (never "Nothing waiting"); else the list is stale. */
    val failed: Boolean = false,
    /** Why a decision on an item failed (by approval or access-request id): its card says it. */
    val failures: Map<String, Say> = emptyMap(),
    /**
     * Each sequence's steps by bundle id, as `GET /api/approvals?bundleId=` serves them: the
     * head `pending`, the later steps `deferred` (the decidable list never holds those).
     */
    val bundles: Map<String, List<ListApprovalsDataItem>> = emptyMap(),
    /** Decisions the server took that the list may still hold until its next load: never shown again. */
    val decided: Set<String> = emptySet(),
) {
    /** The cards a list shows: one per request, a sequence by its first decidable step. */
    fun leads(): List<ListApprovalsDataItem> {
        val shown = approvals.orEmpty().filter { it.id !in decided }
        return shown.filter { a ->
            val bundle = a.bundleId ?: return@filter true
            shown.none { o -> o.bundleId == bundle && (o.bundlePosition ?: 0) < (a.bundlePosition ?: 0) }
        }
    }

    /** A sequence's steps in order (one item when it is not a sequence). */
    fun steps(item: ListApprovalsDataItem): List<ListApprovalsDataItem> {
        val bundle = item.bundleId ?: return listOf(item)
        val loaded = bundles[bundle] ?: return listOf(item)
        // The head as the list has it now (an edit or refresh may be newer than the bundle read).
        return loaded.map { if (it.id == item.id) item else it }
    }

    /** A sequence's steps are loaded: only then can it be approved (each step's seen hash goes with it). */
    fun stepsReady(item: ListApprovalsDataItem): Boolean = item.bundleId == null || bundles.containsKey(item.bundleId)
}

/**
 * The approvals and access requests waiting on this person (web ApprovalsScreen +
 * approvals-store + scope-requests-store): the server's decidable-by-me list, the access
 * requests they may grant (a 403 means they may not: none), kept live from the socket.
 * Every decision goes through the desk's [sh.liaison.core.approvals.DecisionQueue]; a card
 * hides while its decision is queued or sent, and comes back with the reason when it fails.
 */
class ApprovalsModel(private val desk: AgentDesk, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(ApprovalsState())
    val state: StateFlow<ApprovalsState> = _state.asStateFlow()
    private var loadJob: Job? = null

    fun refresh() {
        if (desk.connection.sessionScope.value == null) return
        loadJob?.cancel()
        loadJob = scope.launch {
            _state.update { it.copy(loading = true) }
            try {
                // The server lists pending rows and wedged `approving` ones (a decide heals those).
                val approvals = desk.api.listApprovals(ApprovalsQuery.decidableByMe())
                    .filter { it.status == ListApprovalsDataItemStatus.PENDING || it.status == ListApprovalsDataItemStatus.APPROVING }
                val access = try {
                    desk.api.listScopeRequests(status = "pending").data.filter { it.status == "pending" }
                } catch (e: ApiError.Http) {
                    if (e.status == 403) emptyList() else throw e
                }
                val bundles = loadBundles(approvals)
                val ids = approvals.map { it.id }.toSet() + access.map { it.id }
                _state.update {
                    it.copy(
                        approvals = approvals.sortedWith(ORDER),
                        access = access.sortedBy { a -> a.createdAt },
                        loading = false,
                        failed = false,
                        failures = it.failures.filterKeys { k -> k in ids },
                        bundles = bundles,
                        decided = it.decided.filterTo(HashSet()) { k -> k in ids },
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(loading = false, failed = true) }
            }
        }
    }

    /**
     * Each sequence's steps (web `listBundle`): the later steps are `deferred`, served only by
     * the bundle query. A sequence whose read fails is left out: its card cannot be approved yet.
     */
    private suspend fun loadBundles(approvals: List<ListApprovalsDataItem>): Map<String, List<ListApprovalsDataItem>> {
        val out = LinkedHashMap<String, List<ListApprovalsDataItem>>()
        for (bundle in approvals.mapNotNull { it.bundleId }.distinct()) {
            try {
                out[bundle] = desk.api.listApprovals(ApprovalsQuery(bundleId = bundle))
                    .filter { it.status != ListApprovalsDataItemStatus.CANCELLED }
                    .sortedBy { it.bundlePosition ?: 0 }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // Stays unready; the next refresh asks again.
            }
        }
        return out
    }

    /**
     * Approve, bound to the version the person saw: [SeenPayloads][sh.liaison.core.approvals.SeenPayloads]
     * gives that hash (never the newer one they have not read). A sequence also sends the seen
     * hash of every later (`deferred`) step, as the server binds each of them (web `stepHashesFor`);
     * until its steps are loaded it is not sent at all. Null when nothing was queued.
     */
    fun approve(item: ListApprovalsDataItem, label: DecisionLabel?): Job? {
        val s = _state.value
        if (!s.stepsReady(item)) return null
        val stepHashes = s.steps(item)
            .filter { it.id != item.id && it.status == ListApprovalsDataItemStatus.DEFERRED }
            .associate { step -> step.id to (desk.seen.hashToApprove(step.id, step.payloadHash) ?: step.payloadHash) }
        return decide(DecisionKind.APPROVAL, item.id, DecisionBody.approve(desk.seen.hashToApprove(item.id, item.payloadHash), stepHashes), label)
    }

    fun deny(item: ListApprovalsDataItem, reason: String?, label: DecisionLabel?) =
        decide(DecisionKind.APPROVAL, item.id, DecisionBody.deny(reason), label)

    fun grant(request: ListScopeRequestsDataItem, label: DecisionLabel?) =
        decide(DecisionKind.SCOPE_REQUEST, request.id, DecisionBody.approve(null), label)

    fun denyAccess(request: ListScopeRequestsDataItem, label: DecisionLabel?) =
        decide(DecisionKind.SCOPE_REQUEST, request.id, DecisionBody.deny(null), label)

    /** Any surface's decision (inline cards too): queued, then the list follows the outcome. */
    fun decide(kind: DecisionKind, id: String, body: DecisionBody, label: DecisionLabel?): Job? {
        _state.update { it.copy(failures = it.failures - id) }
        desk.queue.forgetNotSent(kind, id)
        val outcome = desk.queue.queue(kind, id, body, label) ?: return null
        LiaisonHaptics.play(if (body.decision == DecisionVerb.APPROVE) LiaisonHaptics.Kind.SUCCESS else LiaisonHaptics.Kind.WARNING)
        return scope.launch {
            when (val o = outcome.await()) {
                DecisionOutcome.Sent -> {
                    // Taken: the card never comes back, even if the next load still lists it.
                    _state.update { it.copy(decided = it.decided + id) }
                    refresh()
                }
                DecisionOutcome.Undone -> Unit
                is DecisionOutcome.Failed -> {
                    LiaisonHaptics.play(LiaisonHaptics.Kind.ERROR)
                    val gone = o.error is ApiError.Http && (o.error as ApiError.Http).status in setOf(404, 409)
                    _state.update { it.copy(failures = it.failures + (id to decideErrorSay(o.error))) }
                    if (gone || (o.error as? ApiError.Http)?.code == "payload_changed") refresh()
                }
            }
        }
    }

    /**
     * The edited fields saved (pushed Edit screen), bound to the version the editor opened
     * (`payloadHash`): when the request moved on since, the server refuses (409
     * `payload_changed`), nothing is overwritten, and the screen offers to reload. Saved: the
     * card binds to the new version, unless the server merged someone else's concurrent change
     * into it (a field outside this edit differs from what the person saw): then the seen
     * version stays, and the card says it changed. The row is replaced only when it still is
     * the version the edit started from (web editedFrom).
     */
    suspend fun saveEdit(item: ListApprovalsDataItem, fields: Map<String, JsonElement>): EditFailure? =
        try {
            val result = desk.api.editApprovalPayload(item.id, EditApprovalPayloadRequest(fields, payloadHash = item.payloadHash))
            val expected = item.currentPayload + fields
            val othersChanged = (expected.keys + result.currentPayload.keys).any { k -> k !in fields && expected[k] != result.currentPayload[k] }
            if (othersChanged) desk.seen.noteShown(item.id, item.payloadHash) else desk.seen.edited(item.id, result.payloadHash)
            _state.update { s ->
                s.copy(
                    approvals = s.approvals?.map { a ->
                        if (a.id == item.id && a.payloadHash == item.payloadHash) {
                            a.copy(currentPayload = result.currentPayload, payloadHash = result.payloadHash, lastEdit = result.lastEdit)
                        } else {
                            a
                        }
                    },
                    failures = s.failures - item.id,
                )
            }
            null
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            if ((e as? ApiError.Http)?.let { it.status == 409 && it.code == "payload_changed" } == true) {
                refresh()
                EditFailure(Say.Res(R.string.native_agent_editChanged), changed = true)
            } else {
                EditFailure(decideErrorSay(e))
            }
        }

    /** The server's current version of one approval (the Edit screen's reload); the list follows it. */
    suspend fun reread(id: String): ListApprovalsDataItem? =
        try {
            desk.api.getApproval(id).also { fresh ->
                _state.update { s -> s.copy(approvals = s.approvals?.map { if (it.id == id) fresh else it }) }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            null
        }

    /** One approval (an inline card, a pushed link): the list's copy, else the server's. */
    suspend fun load(id: String): ListApprovalsDataItem? =
        _state.value.approvals?.firstOrNull { it.id == id } ?: try {
            desk.api.getApproval(id)
        } catch (e: CancellationException) {
            throw e
        } catch (_: ApiError) {
            null
        }

    fun clearFailure(id: String) = _state.update { it.copy(failures = it.failures - id) }

    companion object {
        /** Soonest deadline first, then the oldest request (urgency is order, never colour). */
        val ORDER: Comparator<ListApprovalsDataItem> = compareBy<ListApprovalsDataItem>({ it.expiresAt }, { it.createdAt })
    }
}

/**
 * The calm words for a failed decision or edit (web decide-error.ts `decideErrorToast`):
 * never the opaque top-level code, never a purchase or billing link (S14).
 */
fun decideErrorSay(e: ApiError): Say {
    val http = e as? ApiError.Http
    if (http == null) {
        return when (e) {
            is ApiError.Offline -> Say.Res(R.string.kernel_approvalsUi_err_offline)
            else -> Say.Res(R.string.kernel_approvalsUi_err_serverErrorNoRef)
        }
    }
    val code = http.code
    return when {
        http.status == 400 && code == "invalid_reason" -> Say.Res(R.string.kernel_approvalsUi_err_reasonTooLong)
        http.status == 403 -> Say.Res(R.string.kernel_approvalsUi_err_noPermission)
        http.status == 404 -> Say.Res(R.string.kernel_approvalsUi_err_gone)
        http.status == 409 && code == "execution_outcome_unknown" -> Say.Res(R.string.kernel_approvalsUi_err_outcomeUnknown)
        http.status == 409 && code == "payload_changed" -> Say.Res(R.string.kernel_approvalsUi_err_payloadChanged)
        http.status == 422 && code == "send_guard_not_held" -> Say.Res(R.string.kernel_approvalsUi_err_sendGuardNotHeld)
        http.status == 409 && code == "already_signed_off" -> Say.Res(R.string.kernel_approvalsUi_err_alreadySignedOff)
        http.status == 413 -> Say.Res(R.string.kernel_approvalsUi_err_tooLarge)
        http.status == 409 && code == "mailbox_fulfilment_required" -> Say.Res(R.string.kernel_approvalsUi_err_mailboxSealed)
        http.status == 409 -> Say.Res(R.string.kernel_approvalsUi_err_decidedElsewhere)
        http.status == 422 && code == "handler_failed" ->
            Say.Res(R.string.kernel_approvalsUi_err_toolFailed, listOf(http.serverMessage.trimEnd('.', ' ').ifEmpty { "error" }))
        http.status == 422 && code == "handler_ambiguous" -> Say.Res(R.string.kernel_approvalsUi_err_outcomeUnclear)
        http.status == 422 && code == "mail_draft_removed" -> Say.Res(R.string.kernel_approvalsUi_err_mailDraftRemoved)
        http.status == 422 && code == "requester_lost_scope" -> Say.Res(R.string.kernel_approvalsUi_err_nobodyMayRun)
        http.status in 400..499 -> Say.Res(R.string.kernel_approvalsUi_err_updateFailed, listOf(code ?: "error"))
        http.traceId != null -> Say.Res(R.string.kernel_approvalsUi_err_serverError, listOf(http.traceId!!))
        else -> Say.Res(R.string.kernel_approvalsUi_err_serverErrorNoRef)
    }
}
