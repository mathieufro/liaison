// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.mail

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import sh.liaison.core.api.ApiError
import sh.liaison.core.contract.ListMailConversationsDataItemStatus
import sh.liaison.core.mail.MailAccount
import sh.liaison.core.mail.MailAttachment
import sh.liaison.core.mail.MailClient
import sh.liaison.core.mail.MailContent
import sh.liaison.core.mail.MailMessage
import sh.liaison.core.mail.MailRow
import sh.liaison.core.mail.MailboxController
import sh.liaison.core.mail.MailboxStatus
import sh.liaison.core.mailbox.crypto.LedgerMeta
import sh.liaison.core.mailbox.crypto.OpenedMessage
import sh.liaison.core.mailbox.crypto.SealedMessagePayload

data class MailConversationState(
    val row: MailRow? = null,
    val account: MailAccount? = null,
    val contactName: String? = null,
    val messages: List<MailMessage>? = null,
    val loading: Boolean = true,
    /** The load failed (never an empty conversation); [forbidden]: not this person's to open. */
    val failed: Boolean = false,
    val forbidden: Boolean = false,
    val olderCursor: String? = null,
    val loadingOlder: Boolean = false,
    /** The opened text of sealed messages, in memory while unlocked. Never cached. */
    val opened: Map<String, OpenedMessage> = emptyMap(),
    /** Sealed messages that did not open under this keyring (shown so, never as empty). */
    val unopenable: Set<String> = emptySet(),
    /** Messages whose remote images the person chose to load. */
    val imagesShown: Set<String> = emptySet(),
    val notice: MailNotice? = null,
    /** Archived or trashed from here: the screen goes back to the list. */
    val closed: Boolean = false,
    val busyAttachment: String? = null,
    val attachmentFailed: Boolean = false,
) {
    /** The subject as the person reads it: the opened one for a private mailbox. */
    fun subject(): String? {
        val last = messages?.lastOrNull()
        return opened[last?.id]?.subject ?: row?.subject ?: last?.subject
    }

    fun text(m: MailMessage): String? = if (m.isSealed) opened[m.id]?.textBody else m.textBody

    fun html(m: MailMessage): String? = if (m.isSealed) opened[m.id]?.htmlBody else m.htmlBody

    fun imagesAllowed(m: MailMessage): Boolean = MailContent.imagesAllowed(m.from, account, m.id in imagesShown)
}

/**
 * One conversation (charter app-tab:mail:conversation): the messages, oldest first,
 * older pages on demand; a sealed message opens in memory once the mailbox is
 * unlocked (and is dropped again on lock); the downgrade checks run over the
 * messages of a private mailbox; read on open, star, archive, trash, restore.
 */
class MailConversationModel(
    val conversationId: String,
    private val client: MailClient,
    private val mailbox: MailboxController,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val accounts: () -> List<MailAccount>,
    private val onRowChanged: (MailRow) -> Unit,
) {
    private val _state = MutableStateFlow(MailConversationState())
    val state: StateFlow<MailConversationState> = _state.asStateFlow()

    init {
        scope.launch {
            mailbox.state.collect { s ->
                if (s.status == MailboxStatus.UNLOCKED) openSealed() else _state.update { it.copy(opened = emptyMap(), unopenable = emptySet()) }
            }
        }
    }

    fun open() {
        scope.launch {
            _state.update { it.copy(loading = true, failed = false) }
            try {
                val c = client.conversation(conversationId)
                val account = accounts().firstOrNull { it.id == c.row.accountId }
                _state.update {
                    it.copy(row = c.row, account = account, contactName = c.contactName, messages = c.messages, olderCursor = c.olderCursor, loading = false)
                }
                openSealed()
                verify()
                if (!c.row.isRead && !offline()) markRead(true, quiet = true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _state.update {
                    it.copy(loading = false, failed = true, forbidden = e is ApiError.Http && (e.status == 403 || e.status == 404))
                }
            }
        }
    }

    fun loadOlder() {
        val cursor = _state.value.olderCursor ?: return
        if (_state.value.loadingOlder) return
        _state.update { it.copy(loadingOlder = true) }
        scope.launch {
            try {
                val c = client.conversation(conversationId, cursor)
                _state.update { s ->
                    val known = s.messages.orEmpty().map { it.id }.toSet()
                    s.copy(messages = (c.messages.filter { it.id !in known } + s.messages.orEmpty()).sortedBy { it.sentAt ?: "" }, olderCursor = c.olderCursor, loadingOlder = false)
                }
                openSealed()
                verify()
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(loadingOlder = false, notice = MailNotice.FAILED) }
            }
        }
    }

    private suspend fun openSealed() {
        if (!mailbox.session.isUnlocked()) return
        val s = _state.value
        for (m in s.messages.orEmpty()) {
            if (!m.isSealed || m.id in s.opened || m.id in s.unopenable) continue
            val opened = mailbox.open(m)
            // Locked while this open ran: its text is dropped, never shown under a LOCKED status.
            if (!mailbox.session.isUnlocked()) return
            _state.update {
                when {
                    !mailbox.session.isUnlocked() -> it
                    opened != null -> it.copy(opened = it.opened + (m.id to opened))
                    else -> it.copy(unopenable = it.unopenable + m.id)
                }
            }
        }
    }

    /**
     * web `sealedRowsForDowngradeCheck`: only a personal mailbox that is private.
     * The account is AWAITED, never skipped: on a push tap or a deep link the list
     * (and its accounts) may still be loading, and returning then would leave this
     * conversation unchecked for good.
     */
    private suspend fun verify() {
        val s = _state.value
        val row = s.row ?: return
        val account = s.account ?: resolveAccount(row.accountId)?.also { a -> _state.update { it.copy(account = a) } } ?: return
        if (!account.personal || account.encryptionState != "ready") return
        val rows = s.messages.orEmpty().map { m ->
            m.sealed ?: SealedMessagePayload(id = m.id, encVersion = if (m.isSealed) 1 else 0, encKeyId = 0, contentKeyWrapped = "", contentKeyEpk = "")
        }
        mailbox.verify(rows, s.messages.orEmpty().associate { it.id to LedgerMeta(it.externalMessageId ?: "", it.sentAt ?: "") })
    }

    /** The loaded accounts, else the server's list (the check must not depend on the list screen). */
    private suspend fun resolveAccount(accountId: String): MailAccount? =
        accounts().firstOrNull { it.id == accountId }
            ?: try {
                client.accounts().firstOrNull { it.id == accountId }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                null
            }

    private fun write(change: (MailRow) -> MailRow, closes: Boolean = false, quiet: Boolean = false, call: suspend () -> Unit) {
        val before = _state.value.row ?: return
        if (offline()) {
            if (!quiet) _state.update { it.copy(notice = MailNotice.OFFLINE) }
            return
        }
        val after = change(before)
        _state.update { it.copy(row = after) }
        scope.launch {
            try {
                call()
                onRowChanged(after)
                if (closes) _state.update { it.copy(closed = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(row = before, notice = if (quiet) it.notice else MailNotice.FAILED) }
            }
        }
    }

    fun markRead(read: Boolean, quiet: Boolean = false) = write({ it.copy(isRead = read) }, quiet = quiet) { client.markRead(conversationId, read) }

    fun star(starred: Boolean) = write({ it.copy(isStarred = starred) }) { client.star(conversationId, starred) }

    fun archive() = write({ it.copy(status = "archived") }, closes = true) { client.setStatus(conversationId, ListMailConversationsDataItemStatus.ARCHIVED) }

    fun trash() = write({ it.copy(status = "trashed") }, closes = true) { client.setStatus(conversationId, ListMailConversationsDataItemStatus.TRASHED) }

    fun restore() = write({ it.copy(status = "open") }) { client.setStatus(conversationId, ListMailConversationsDataItemStatus.OPEN) }

    fun showImages(messageId: String) = _state.update { it.copy(imagesShown = it.imagesShown + messageId) }

    /** "Always for this sender": the account's allow list, then this message's images. */
    fun alwaysShowImages(message: MailMessage) {
        val domain = MailContent.senderDomain(message.from) ?: return
        val account = _state.value.account ?: return
        showImages(message.id)
        if (offline()) return
        scope.launch {
            try {
                client.allowImagesFrom(account.id, domain)
                _state.update { it.copy(account = it.account?.let { a -> a.copy(allowedImageSenderDomains = a.allowedImageSenderDomains + domain) }) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                _state.update { it.copy(notice = MailNotice.FAILED) }
            }
        }
    }

    /**
     * An attachment's readable bytes, given to [deliver] (the save dialog's target) and
     * zeroed right after: never written to the app's own storage. A sealed attachment
     * needs the mailbox unlocked.
     */
    fun attachment(attachment: MailAttachment, deliver: suspend (ByteArray) -> Unit) {
        if (offline()) {
            _state.update { it.copy(notice = MailNotice.OFFLINE) }
            return
        }
        _state.update { it.copy(busyAttachment = attachment.id, attachmentFailed = false) }
        scope.launch {
            var bytes: ByteArray? = null
            try {
                val metadata = client.fileMetadata(attachment.id)
                bytes = mailbox.attachmentBytes(metadata, client.fileBytes(attachment.id))
                if (bytes == null) {
                    _state.update { it.copy(attachmentFailed = true) }
                } else {
                    deliver(bytes)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { it.copy(attachmentFailed = true) }
            } finally {
                bytes?.fill(0)
                _state.update { it.copy(busyAttachment = null) }
            }
        }
    }

    /** Bytes for the web view: an inline part (opened when sealed), or a proxied remote image. */
    val resources: MailResources = object : MailResources {
        override suspend fun proxied(url: String): Pair<ByteArray, String?>? =
            runCatching { client.proxiedImage(url) }.getOrNull()

        override suspend fun inline(fileId: String): Pair<ByteArray, String?>? = runCatching {
            val metadata = client.fileMetadata(fileId)
            mailbox.attachmentBytes(metadata, client.fileBytes(fileId))?.let { it to metadata.mimeType }
        }.getOrNull()
    }

    fun clearNotice() = _state.update { it.copy(notice = null, attachmentFailed = false) }
}
