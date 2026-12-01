// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.contract.CheckMailComposeData
import sh.liaison.core.mail.MailAccount
import sh.liaison.core.mail.MailAddress
import sh.liaison.core.mail.MailClient
import sh.liaison.core.mail.MailSendResult
import sh.liaison.mobile.threads.PickedFile

/** What the composer starts from. */
@Serializable
enum class ComposeMode { NEW, REPLY, REPLY_ALL, FORWARD }

/** One file on the draft: uploading, on the draft ([fileId]), failed, or being removed. */
data class ComposeFile(val localId: String, val name: String, val sizeBytes: Long, val fileId: String? = null, val failed: Boolean = false, val removing: Boolean = false) {
    val uploading: Boolean get() = fileId == null && !failed
}

enum class ComposeError { NO_RECIPIENT, BAD_ADDRESS, NO_ACCOUNT, OFFLINE, FAILED, IN_PROGRESS, REMOVE_FAILED, UPLOAD_FAILED, LOCKED_ORIGINAL }

data class ComposeState(
    val mode: ComposeMode = ComposeMode.NEW,
    val accounts: List<MailAccount> = emptyList(),
    val accountId: String? = null,
    val to: String = "",
    val cc: String = "",
    val bcc: String = "",
    val subject: String = "",
    val body: String = "",
    val files: List<ComposeFile> = emptyList(),
    val sending: Boolean = false,
    val sent: Boolean = false,
    /** The provider did not confirm the last send: it may have been delivered. */
    val maybeSent: Boolean = false,
    val error: ComposeError? = null,
    val check: CheckMailComposeData? = null,
) {
    val busy: Boolean get() = sending || files.any { it.uploading || it.removing }
}

/**
 * The composer (new message, reply, reply all, forward). The text stays in this
 * model's memory: a private mailbox refuses plaintext drafts, so nothing is saved
 * to the server before the send, and nothing to the device.
 *
 * Sending is idempotent: the draft (recipients only) is created once and kept;
 * the send names it, and the server sends a draft at most once. Both carry an
 * Idempotency-Key ([RequestKeys], one per content): a press after a lost answer
 * gets the first draft and the first send's answer back, never a second draft or
 * a second message; a 409 "may have been delivered" asks the person before
 * [sendAgain] confirms a resend. One send at a time.
 *
 * What is sent is what the screen shows: a removed file is deleted from the draft
 * before the send may go, and the send waits for every upload.
 */
class MailComposeModel(
    private val client: MailClient,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val upload: suspend (draftId: String, file: PickedFile, ordinal: Long) -> String,
    private val removeFile: suspend (fileId: String) -> Unit,
    initial: ComposeState,
    private val conversationId: String? = null,
    private val replyToMessageId: String? = null,
    private val onSent: (conversationId: String?) -> Unit = {},
    private val keys: RequestKeys = RequestKeys(),
) {
    private val _state = MutableStateFlow(initial)
    val state: StateFlow<ComposeState> = _state.asStateFlow()
    private var draftId: String? = null
    private var draftAccount: String? = null
    private var checkJob: Job? = null
    private var counter = 0L

    fun setTo(v: String) = edit { it.copy(to = v) }.also { recheck() }
    fun setCc(v: String) = edit { it.copy(cc = v) }.also { recheck() }
    fun setBcc(v: String) = edit { it.copy(bcc = v) }.also { recheck() }
    fun setSubject(v: String) = edit { it.copy(subject = v) }
    fun setBody(v: String) = edit { it.copy(body = v) }

    fun setAccount(id: String) {
        // A draft lives on one account: another account starts another draft (files go with the first).
        if (_state.value.files.isNotEmpty() && id != draftAccount) return
        edit { it.copy(accountId = id) }
    }

    private fun edit(change: (ComposeState) -> ComposeState) = _state.update { change(it).copy(error = null, maybeSent = false) }

    /** compose-check: the commercial footer, a refusal, an opted-out line (a moment after typing stops). */
    private fun recheck() {
        checkJob?.cancel()
        checkJob = scope.launch {
            delay(600)
            val s = _state.value
            val to = MailAddress.parseList(s.to) ?: return@launch
            val cc = MailAddress.parseList(s.cc) ?: return@launch
            val bcc = MailAddress.parseList(s.bcc) ?: return@launch
            if (to.isEmpty() || offline()) return@launch
            try {
                val check = client.composeCheck(to, cc, bcc)
                _state.update { it.copy(check = check) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(check = null) }
            }
        }
    }

    private val draftLock = kotlinx.coroutines.sync.Mutex()

    /** One draft per composer, even when the first attach and Send race. */
    private suspend fun ensureDraft(): String? = draftLock.withLock { createDraftOnce() }

    private suspend fun createDraftOnce(): String? {
        draftId?.let { return it }
        val s = _state.value
        val account = s.accountId ?: return null
        val to = MailAddress.parseList(s.to).orEmpty()
        val cc = MailAddress.parseList(s.cc).orEmpty()
        val key = keys.key(DRAFT, listOf(account, to, cc, conversationId, replyToMessageId).toString())
        val id = try {
            client.createDraft(account, to, cc, conversationId, replyToMessageId, idempotencyKey = key)
        } catch (e: Exception) {
            if (e !is CancellationException) keys.failed(DRAFT, e)
            throw e
        }
        keys.answered(DRAFT)
        draftId = id
        draftAccount = account
        return id
    }

    fun attach(file: PickedFile) {
        if (offline()) {
            _state.update { it.copy(error = ComposeError.OFFLINE) }
            return
        }
        val local = "f${counter++}"
        _state.update { it.copy(files = it.files + ComposeFile(local, file.name, file.bytes.size.toLong()), error = null) }
        scope.launch {
            try {
                val draft = ensureDraft() ?: throw IllegalStateException("no account")
                val ordinal = _state.value.files.indexOfFirst { it.localId == local }.toLong()
                val fileId = upload(draft, file, ordinal)
                _state.update { s ->
                    if (s.files.none { it.localId == local }) {
                        // Removed while it uploaded: it goes from the draft too.
                        scope.launch { runCatching { removeFile(fileId) } }
                        s
                    } else {
                        s.copy(files = s.files.map { if (it.localId == local) it.copy(fileId = fileId) else it })
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { s -> s.copy(files = s.files.map { if (it.localId == local) it.copy(failed = true) else it }, error = ComposeError.UPLOAD_FAILED) }
            }
        }
    }

    /** Removes a file: deleted from the draft before it leaves the screen, so it is never sent. */
    fun remove(localId: String) {
        val file = _state.value.files.firstOrNull { it.localId == localId } ?: return
        val fileId = file.fileId
        if (fileId == null) {
            _state.update { s -> s.copy(files = s.files.filterNot { it.localId == localId }) }
            return
        }
        _state.update { s -> s.copy(files = s.files.map { if (it.localId == localId) it.copy(removing = true) else it }) }
        scope.launch {
            try {
                removeFile(fileId)
                _state.update { s -> s.copy(files = s.files.filterNot { it.localId == localId }) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { s -> s.copy(files = s.files.map { if (it.localId == localId) it.copy(removing = false) else it }, error = ComposeError.REMOVE_FAILED) }
            }
        }
    }

    fun send() = doSend(confirmResend = false)

    /** After "may have been delivered": the person chose to send it again. */
    fun sendAgain() = doSend(confirmResend = true)

    private fun doSend(confirmResend: Boolean) {
        val s = _state.value
        if (s.busy || s.sent) return
        val to = MailAddress.parseList(s.to)
        val cc = MailAddress.parseList(s.cc)
        val bcc = MailAddress.parseList(s.bcc)
        val error = when {
            s.accountId == null -> ComposeError.NO_ACCOUNT
            to == null || cc == null || bcc == null -> ComposeError.BAD_ADDRESS
            to.isEmpty() && cc.isEmpty() && bcc.isEmpty() -> ComposeError.NO_RECIPIENT
            offline() -> ComposeError.OFFLINE
            s.files.any { it.failed } -> ComposeError.UPLOAD_FAILED
            else -> null
        }
        if (error != null) {
            _state.update { it.copy(error = error) }
            return
        }
        _state.update { it.copy(sending = true, error = null, maybeSent = false) }
        scope.launch {
            try {
                val draft = ensureDraft() ?: throw IllegalStateException("no account")
                // One key per content: the same press again after a lost answer reuses it.
                val key = keys.key(SEND, listOf(draft, s.subject, s.body, to, cc, bcc, confirmResend).toString())
                val result = try {
                    client.send(draft, s.subject, s.body, to!!, cc!!, bcc!!, confirmResend, idempotencyKey = key)
                } catch (e: Exception) {
                    if (e !is CancellationException) keys.failed(SEND, e)
                    throw e
                }
                keys.answered(SEND)
                when (result) {
                    is MailSendResult.Sent -> {
                        _state.update { it.copy(sending = false, sent = true) }
                        onSent(result.conversationId)
                    }
                    MailSendResult.MaybeSent -> _state.update { it.copy(sending = false, maybeSent = true) }
                    MailSendResult.InProgress -> _state.update { it.copy(sending = false, error = ComposeError.IN_PROGRESS) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The draft id is kept: pressing Send again sends this same draft, never a second one.
                _state.update { it.copy(sending = false, error = ComposeError.FAILED) }
            }
        }
    }

    private companion object {
        const val DRAFT = "mail.draft"
        const val SEND = "mail.send"
    }

    /** Discard: the draft (and its files) go from the server. */
    fun discard() {
        val id = draftId ?: return
        draftId = null
        scope.launch { runCatching { client.discardDraft(id) } }
    }
}
