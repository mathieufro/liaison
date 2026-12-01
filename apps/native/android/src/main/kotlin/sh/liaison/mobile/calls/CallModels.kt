// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calls

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.GetCallSettingsData
import sh.liaison.core.contract.GetCallSummaryData
import sh.liaison.core.contract.GetCallTranscriptDataLinesItem
import sh.liaison.core.contract.InviteCallGuestRequest
import sh.liaison.core.contract.ListCallGuestsDataItem
import sh.liaison.core.contract.ListCallGuestsDataItemState
import sh.liaison.core.contract.RingCallMembersRequest
import sh.liaison.core.contract.StopCallTranscriptionRequest
import sh.liaison.core.contract.UpdateCallSettingsRequest

/** Runs [block], answering the [ApiError] it threw (null when it succeeded). */
private suspend fun attempt(block: suspend () -> Unit): ApiError? = try {
    block()
    null
} catch (e: CancellationException) {
    throw e
} catch (e: ApiError) {
    e
}

private val ApiError.status: Int get() = (this as? ApiError.Http)?.status ?: 0

// ---- tab:kernel:call-transcript ------------------------------------------------------------

sealed interface TranscriptState {
    data object Loading : TranscriptState

    data object Failed : TranscriptState

    /** 403: the reader was not in the call. */
    data object MembersOnly : TranscriptState

    /** 404 or no lines. */
    data object Empty : TranscriptState

    data class Lines(val lines: List<GetCallTranscriptDataLinesItem>) : TranscriptState
}

/** The call's transcript (call members only, D38): read, never kept on the device. */
class TranscriptModel(private val api: LiaisonApi, val callId: String, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow<TranscriptState>(TranscriptState.Loading)
    val state: StateFlow<TranscriptState> = _state.asStateFlow()

    fun load() {
        _state.value = TranscriptState.Loading
        scope.launch {
            var lines: List<GetCallTranscriptDataLinesItem> = emptyList()
            val error = attempt { lines = api.getCallTranscript(callId).lines }
            _state.value = when {
                error == null -> if (lines.isEmpty()) TranscriptState.Empty else TranscriptState.Lines(CallLogic.ordered(lines))
                error.status == 403 -> TranscriptState.MembersOnly
                error.status == 404 -> TranscriptState.Empty
                else -> TranscriptState.Failed
            }
        }
    }
}

// ---- ui:call-card ----------------------------------------------------------------------------

sealed interface SummaryState {
    data object Loading : SummaryState

    data object Failed : SummaryState

    /** 403: the server says this reader was not in the call. */
    data object NotMember : SummaryState

    /** 404: nothing to show. */
    data object None : SummaryState

    data class Ready(val summary: GetCallSummaryData) : SummaryState
}

/** What a call card reads its summary from (the model, or a fixed state in previews). */
interface CallSummarySource {
    val state: StateFlow<SummaryState>
    val sharing: StateFlow<Boolean>

    fun load(force: Boolean = false)

    fun share(onDone: (Boolean) -> Unit)
}

/** The call card's summary for a call member (GET /api/calls/:id/summary), and its share. */
class CallSummaryModel(private val api: LiaisonApi, val callId: String, private val scope: CoroutineScope) : CallSummarySource {
    private val _state = MutableStateFlow<SummaryState>(SummaryState.Loading)
    override val state: StateFlow<SummaryState> = _state.asStateFlow()
    private val _sharing = MutableStateFlow(false)
    override val sharing: StateFlow<Boolean> = _sharing.asStateFlow()
    private var started = false

    override fun load(force: Boolean) {
        if (started && !force) return
        started = true
        _state.value = SummaryState.Loading
        scope.launch {
            var data: GetCallSummaryData? = null
            val error = attempt { data = api.getCallSummary(callId) }
            _state.value = when {
                error == null -> SummaryState.Ready(data!!)
                error.status == 403 -> SummaryState.NotMember
                error.status == 404 -> SummaryState.None
                else -> SummaryState.Failed
            }
        }
    }

    /** "Share summary in thread": one post; false when it failed. */
    override fun share(onDone: (Boolean) -> Unit) {
        if (_sharing.value) return
        _sharing.value = true
        scope.launch {
            val error = attempt { api.shareCallSummary(callId) }
            _sharing.value = false
            onDone(error == null)
        }
    }
}

// ---- ui:call-guests --------------------------------------------------------------------------

/** What an Invite answered, in words the sheet shows. */
sealed interface InviteOutcome {
    data class Sent(val email: String) : InviteOutcome

    data class Already(val email: String) : InviteOutcome

    /** The server's refusal in its own words (or null: no connection). */
    data class Refused(val message: String?) : InviteOutcome
}

data class GuestsState(
    val guests: List<ListCallGuestsDataItem> = emptyList(),
    val sending: Boolean = false,
    val outcome: InviteOutcome? = null,
    val withdrawing: Set<String> = emptySet(),
    val failedToLoad: Boolean = false,
)

/**
 * Guests of the live call (GET/POST /api/calls/:id/guests, DELETE …/:linkId). A link is minted
 * and mailed by the server only on Invite; the app never sees, shows or shares its URL.
 */
class GuestsModel(private val api: LiaisonApi, val callId: String, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(GuestsState())
    val state: StateFlow<GuestsState> = _state.asStateFlow()

    fun load() {
        scope.launch {
            var list: List<ListCallGuestsDataItem> = emptyList()
            val error = attempt { list = api.listCallGuests(callId) }
            _state.update { if (error == null) it.copy(guests = list, failedToLoad = false) else it.copy(failedToLoad = true) }
        }
    }

    fun invite(query: String, emailAfterCall: Boolean = false) {
        val q = query.trim()
        if (q.isEmpty() || _state.value.sending) return
        _state.update { it.copy(sending = true, outcome = null) }
        scope.launch {
            var outcome: InviteOutcome = InviteOutcome.Refused(null)
            val error = attempt {
                val r = api.inviteCallGuest(callId, InviteCallGuestRequest(emailAfterCall = emailAfterCall, query = q))
                outcome = if (r.deduped) InviteOutcome.Already(r.email) else InviteOutcome.Sent(r.email)
            }
            if (error != null) outcome = InviteOutcome.Refused((error as? ApiError.Http)?.serverMessage)
            _state.update { it.copy(sending = false, outcome = outcome) }
            if (error == null) load()
        }
    }

    fun withdraw(linkId: String) {
        if (linkId in _state.value.withdrawing) return
        _state.update { it.copy(withdrawing = it.withdrawing + linkId) }
        scope.launch {
            val error = attempt { api.withdrawCallGuest(callId, linkId) }
            _state.update { s ->
                s.copy(
                    withdrawing = s.withdrawing - linkId,
                    guests = if (error == null) s.guests.map { g -> if (g.id == linkId) g.copy(state = ListCallGuestsDataItemState.WITHDRAWN) else g } else s.guests,
                )
            }
        }
    }
}

// ---- in-call actions that are plain requests ----------------------------------------------------

/** Ring people of the conversation into the running call; switch transcription off for everyone. */
class InCallActions(private val api: LiaisonApi, private val scope: CoroutineScope, private val engine: CallEnginePort?) {
    fun ring(callId: String, userIds: List<String>, onDone: (Boolean) -> Unit) {
        if (userIds.isEmpty()) return
        scope.launch { onDone(attempt { api.ringCallMembers(callId, RingCallMembersRequest(userIds)) } == null) }
    }

    /** Off only, never back on: the server stops it for everyone; this device stops recording now. */
    fun stopTranscription(callId: String, onDone: (Boolean) -> Unit) {
        scope.launch {
            val error = attempt { api.stopCallTranscription(callId, StopCallTranscriptionRequest(false)) }
            if (error == null) engine?.stopTranscription(sh.liaison.calls.TranscriptionStop.OFF)
            onDone(error == null)
        }
    }
}

// ---- settings:kernel:calls -----------------------------------------------------------------------

data class CallSettingsState(
    val settings: GetCallSettingsData? = null,
    val loading: Boolean = true,
    val failed: Boolean = false,
    val saving: Boolean = false,
    /** The last change was refused: the switch shows the server's state again. */
    val saveFailed: Boolean = false,
)

/** Workspace > Calls (admins): the switches show only what the server confirmed. */
class CallSettingsModel(private val api: LiaisonApi, private val scope: CoroutineScope) {
    private val _state = MutableStateFlow(CallSettingsState())
    val state: StateFlow<CallSettingsState> = _state.asStateFlow()

    fun load() {
        _state.update { it.copy(loading = true, failed = false) }
        scope.launch {
            var data: GetCallSettingsData? = null
            val error = attempt { data = api.getCallSettings() }
            _state.update { if (error == null) it.copy(settings = data, loading = false) else it.copy(loading = false, failed = true) }
        }
    }

    fun setEnabled(on: Boolean) = save(UpdateCallSettingsRequest(enabled = on))

    fun setTranscriptionDefault(on: Boolean) = save(UpdateCallSettingsRequest(transcriptionDefault = on))

    private fun save(body: UpdateCallSettingsRequest) {
        if (_state.value.saving || _state.value.settings == null) return
        _state.update { it.copy(saving = true, saveFailed = false) }
        scope.launch {
            var data: GetCallSettingsData? = null
            val error = attempt { data = api.updateCallSettings(body) }
            _state.update { if (error == null) it.copy(settings = data, saving = false) else it.copy(saving = false, saveFailed = true) }
        }
    }
}
