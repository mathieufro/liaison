// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.bugreport

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.LiaisonApi
import sh.liaison.core.contract.FileBugReportDataForwarded
import sh.liaison.core.contract.FileBugReportRequest
import sh.liaison.core.contract.FileBugReportRequestAttachmentsItem
import sh.liaison.core.contract.FileBugReportRequestContext
import sh.liaison.core.contract.FileBugReportRequestForward
import sh.liaison.core.contract.ListBugReportDraftsDataItem
import sh.liaison.core.contract.PreviewBugReportForwardData
import sh.liaison.core.contract.PreviewBugReportForwardRequest
import sh.liaison.core.contract.SendBugReportDraftRequest

/** Everything about the device a report carries, shown to the user line by line before Send. */
data class DeviceDetails(val appVersion: String, val coreVersion: String, val osVersion: String, val deviceModel: String, val serverHost: String) {
    /** The one context line the server stores as the report's user agent. */
    val userAgent: String get() = "Liaison Android $appVersion (core $coreVersion; Android $osVersion; $deviceModel)"
}

data class Attachment(val name: String, val mimeType: String, val bytes: ByteArray) {
    override fun equals(other: Any?): Boolean = other is Attachment && other.name == name && other.bytes.contentEquals(bytes)

    override fun hashCode(): Int = name.hashCode() * 31 + bytes.contentHashCode()
}

/** What the sheet says after Send, or why it could not. */
sealed interface ReportOutcome {
    data object Sent : ReportOutcome

    data object SentAndQueued : ReportOutcome

    data class SentToTeam(val reference: String) : ReportOutcome

    data object SentSomeSkipped : ReportOutcome

    /** The typed text stays: the user sends again. */
    data object Failed : ReportOutcome

    /** The server holds a newer preview than the one shown: a fresh one loads. */
    data object Changed : ReportOutcome

    data object ForwardUnavailable : ReportOutcome
}

/** Why an attachment was refused before it was added. */
enum class AttachRefusal { TOO_MANY, FILE_TOO_LARGE, TOTAL_TOO_LARGE }

data class BugReportState(
    val description: String = "",
    val attachments: List<Attachment> = emptyList(),
    val forwardingAvailable: Boolean = false,
    val teamOnly: Boolean = false,
    val forward: Boolean = false,
    val includeEmail: Boolean = false,
    val forwardIndexes: Set<Int> = emptySet(),
    val preview: PreviewBugReportForwardData? = null,
    val previewLoading: Boolean = false,
    val previewFailed: Boolean = false,
    val sending: Boolean = false,
    val outcome: ReportOutcome? = null,
    val refusal: AttachRefusal? = null,
    val drafts: List<ListBugReportDraftsDataItem> = emptyList(),
    /** Prepared reports whose Send is on its way (their Send is off: a double tap sends once). */
    val sendingDrafts: Set<String> = emptySet(),
) {
    /** The preview is part of what is sent (forward ticked, or a team-only server). */
    val previewed: Boolean get() = forward || teamOnly

    /** Send is off while there is nothing to send, a send runs, or the preview it carries is not ready. */
    val canSend: Boolean get() = description.isNotBlank() && !sending && (!previewed || (preview != null && !previewLoading))

    val totalBytes: Long get() = attachments.sumOf { it.bytes.size.toLong() }
}

/**
 * The bug report sheet (web BugReportDialog): the report, its attachments within the
 * limits, the recent app logs and the device details the user reads before sending,
 * and, when the server forwards reports, the exact preview the Liaison team gets (the
 * submit carries its digest). Nothing is queued offline: a send that fails says so and
 * keeps the text.
 */
class BugReportModel(
    private val api: LiaisonApi,
    private val scope: CoroutineScope,
    val device: DeviceDetails,
    /** This server's recent app lines (RecentLogs.snapshot of its origin): never another server's. */
    private val logs: () -> List<String>,
    private val previewDebounceMs: Long = 600,
) {
    private val _state = MutableStateFlow(BugReportState())
    val state: StateFlow<BugReportState> = _state.asStateFlow()
    private var previewJob: Job? = null

    /** The logs as they will be sent (fixed when the sheet opened, so the preview matches). */
    val clientLogs: List<String> = logs()

    fun open() {
        scope.launch {
            try {
                val f = api.getBugReportForwarding().data
                _state.update { it.copy(forwardingAvailable = f.available, teamOnly = f.teamOnly, includeEmail = f.teamOnly || it.includeEmail) }
                if (f.teamOnly) {
                    schedulePreview(0)
                    loadDrafts()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // No forwarding answer: the report stays local to this server.
            }
        }
    }

    fun describe(text: String) {
        _state.update { it.copy(description = text, outcome = if (it.outcome == ReportOutcome.Failed) null else it.outcome) }
        if (_state.value.previewed) schedulePreview(previewDebounceMs)
    }

    fun attach(file: Attachment) {
        val s = _state.value
        val refusal = when {
            s.attachments.size >= MAX_FILES -> AttachRefusal.TOO_MANY
            file.bytes.size > MAX_FILE_BYTES -> AttachRefusal.FILE_TOO_LARGE
            s.totalBytes + file.bytes.size > MAX_TOTAL_BYTES -> AttachRefusal.TOTAL_TOO_LARGE
            else -> null
        }
        if (refusal != null) {
            _state.update { it.copy(refusal = refusal) }
            return
        }
        _state.update { it.copy(attachments = it.attachments + file, refusal = null) }
        if (_state.value.previewed) schedulePreview(0)
    }

    fun refuse(refusal: AttachRefusal) = _state.update { it.copy(refusal = refusal) }

    fun remove(index: Int) {
        _state.update { s ->
            val kept = s.forwardIndexes.filter { it != index }.map { if (it > index) it - 1 else it }.toSet()
            s.copy(attachments = s.attachments.filterIndexed { i, _ -> i != index }, forwardIndexes = kept, refusal = null)
        }
        if (_state.value.previewed) schedulePreview(0)
    }

    fun setForward(on: Boolean) {
        if (_state.value.teamOnly) return
        _state.update { it.copy(forward = on, preview = if (on) it.preview else null) }
        if (on) schedulePreview(0)
    }

    fun setIncludeEmail(on: Boolean) {
        if (_state.value.teamOnly) return
        _state.update { it.copy(includeEmail = on) }
        schedulePreview(0)
    }

    fun setForwardFile(index: Int, on: Boolean) {
        _state.update { it.copy(forwardIndexes = if (on) it.forwardIndexes + index else it.forwardIndexes - index) }
        schedulePreview(0)
    }

    private fun context() = FileBugReportRequestContext(appVersion = device.appVersion, url = device.serverHost, userAgent = device.userAgent)

    private fun wire(a: Attachment) =
        FileBugReportRequestAttachmentsItem(java.util.Base64.getEncoder().encodeToString(a.bytes), a.name, a.mimeType)

    private fun schedulePreview(delayMs: Long) {
        if (!_state.value.previewed) return
        previewJob?.cancel()
        _state.update { it.copy(previewLoading = true, previewFailed = false) }
        previewJob = scope.launch {
            delay(delayMs)
            val s = _state.value
            if (s.description.isBlank()) {
                _state.update { it.copy(previewLoading = false, preview = null) }
                return@launch
            }
            try {
                val preview = api.previewBugReportForward(
                    PreviewBugReportForwardRequest(
                        attachmentIndexes = s.forwardIndexes.sorted().map { it.toLong() },
                        attachments = s.attachments.map(::wire),
                        clientLogs = clientLogs,
                        context = context(),
                        description = s.description,
                        includeEmail = s.includeEmail,
                        snapshotId = s.preview?.snapshotId,
                    ),
                ).data
                _state.update { it.copy(preview = preview, previewLoading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // The old preview no longer matches the report: Send stays off until one does.
                _state.update { it.copy(preview = null, previewLoading = false, previewFailed = true) }
            }
        }
    }

    fun send() {
        val s = _state.value
        if (!s.canSend) return
        _state.update { it.copy(sending = true, outcome = null) }
        scope.launch {
            try {
                val forward = s.preview?.takeIf { s.previewed }?.let { p ->
                    FileBugReportRequestForward(s.forwardIndexes.sorted().map { it.toLong() }, p.digest, s.includeEmail, p.snapshotId, teamOnly = s.teamOnly.takeIf { it })
                }
                val answer = api.fileBugReport(
                    FileBugReportRequest(
                        attachments = s.attachments.map(::wire).ifEmpty { null },
                        clientLogs = clientLogs,
                        context = context(),
                        description = s.description,
                        forward = forward,
                    ),
                ).data
                val outcome = when {
                    answer.teamOnly == true -> ReportOutcome.SentToTeam(answer.messageId ?: answer.ticketHandle ?: "")
                    answer.forwarded == FileBugReportDataForwarded.QUEUED -> ReportOutcome.SentAndQueued
                    answer.attachmentsSkipped.isNotEmpty() -> ReportOutcome.SentSomeSkipped
                    else -> ReportOutcome.Sent
                }
                _state.update { it.copy(sending = false, outcome = outcome) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError.Http) {
                val outcome = when (e.code) {
                    "FORWARD_PAYLOAD_CHANGED" -> ReportOutcome.Changed
                    "FORWARDING_UNAVAILABLE" -> ReportOutcome.ForwardUnavailable
                    else -> ReportOutcome.Failed
                }
                _state.update { it.copy(sending = false, outcome = outcome, forward = if (outcome == ReportOutcome.ForwardUnavailable) false else it.forward) }
                if (outcome == ReportOutcome.Changed) schedulePreview(0)
            } catch (_: ApiError) {
                _state.update { it.copy(sending = false, outcome = ReportOutcome.Failed) }
            }
        }
    }

    private fun loadDrafts() {
        scope.launch {
            try {
                val drafts = api.listBugReportDrafts().data
                _state.update { it.copy(drafts = drafts.filter { d -> d.sentMessageId == null }) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // The drafts list stays out.
            }
        }
    }

    /** Sends one of the agent's prepared reports, with the digest its card showed; once, however often it is tapped. */
    fun sendDraft(draft: ListBugReportDraftsDataItem) {
        if (draft.draftId in _state.value.sendingDrafts) return
        _state.update { it.copy(sendingDrafts = it.sendingDrafts + draft.draftId) }
        scope.launch {
            try {
                api.sendBugReportDraft(draft.draftId, SendBugReportDraftRequest(draft.digest))
                loadDrafts()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(outcome = ReportOutcome.Failed) }
            } finally {
                _state.update { it.copy(sendingDrafts = it.sendingDrafts - draft.draftId) }
            }
        }
    }

    companion object {
        const val MAX_FILES = 5
        const val MAX_FILE_BYTES = 10 * 1024 * 1024
        const val MAX_TOTAL_BYTES = 18L * 1024 * 1024
    }
}
