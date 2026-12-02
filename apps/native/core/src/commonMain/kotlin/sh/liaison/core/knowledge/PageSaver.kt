// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.knowledge

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys

/** A page as the server stored it after a save or a read. */
@Serializable
data class SavedPage(
    val id: String,
    val title: String,
    val body: String,
    val revision: Long,
    val updatedAt: String? = null,
    val updatedBy: String? = null,
) {
    val text: PageText get() = PageText(title, body)
}

/** Where the autosave is (web `SaveState`); the status line words each one. */
enum class SaveState { IDLE, DIRTY, SAVING, SAVED, OFFLINE, ERROR, CONFLICT, TOO_LARGE, TITLE_TOO_LONG, NO_ACCESS, REJECTED }

/** The autosave's status: [size] for the two "too long" states, [message] for a refusal, [theirs] for a conflict. */
data class SaverStatus(
    val state: SaveState,
    val size: Int? = null,
    val message: String? = null,
    val theirs: SavedPage? = null,
)

/** The page routes the saver uses (`LiaisonApi` in the apps, a fake in tests). */
interface PageSaveApi {
    /** `PATCH /api/knowledge/documents/:id?autosave=1&session=…[&fresh=1]` with the revision the text was written on. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun save(docId: String, text: PageText, revision: Long, session: String, fresh: Boolean): SavedPage

    /** `GET /api/knowledge/documents/:id`: the stored page, after a 409. */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun read(docId: String): SavedPage

    /** `POST /api/knowledge/documents/:id/versions`: this text kept aside in Page history ("Not applied, kept aside"). */
    @Throws(ApiError::class, CancellationException::class)
    suspend fun keepAside(docId: String, text: PageText, baseRevision: Long, session: String)
}

/**
 * Unsaved text of a page, kept on the device per server and person (wiped at sign-out):
 * it survives an app kill and comes back when the page is opened again. It is never sent
 * by itself: only a [PageSaver] of the page open in front of the person sends text.
 */
@Serializable
data class PageDraft(
    val docId: String,
    val title: String,
    val body: String,
    /** The revision the text was written on. */
    val baseRevision: Long,
    val atMillis: Long,
)

/** Where drafts live (the core cache in the apps, a map in tests). */
interface PageDrafts {
    fun get(docId: String): PageDraft?

    fun put(draft: PageDraft)

    fun remove(docId: String)

    /** Every draft kept (the sign-out check). */
    fun all(): List<PageDraft>
}

/** What a draft found when a page opens means (web `openDrafts`). */
sealed interface DraftOutcome {
    /** No draft, or one equal to the stored page (dropped). */
    data object None : DraftOutcome

    /** Written on the page as it is now: back in the editor and saved ("Your unsaved text from earlier is back."). */
    data class Restore(val draft: PageDraft) : DraftOutcome

    /** Written on an older text: the editor gets it back, and the person chooses what to keep. */
    data class Conflict(val draft: PageDraft) : DraftOutcome

    companion object {
        fun of(draft: PageDraft?, stored: SavedPage): DraftOutcome = when {
            draft == null -> None
            draft.title == stored.title && draft.body == stored.body -> None
            draft.baseRevision == stored.revision -> Restore(draft)
            else -> Conflict(draft)
        }
    }
}

/**
 * The page autosave (web `createPageSaver`, ported): every edit marks the page dirty and
 * saves after [DEBOUNCE_MS] of quiet, or at most [MAX_WAIT_MS] after the first unsaved
 * edit; each save carries the revision the text was written on. A failure without an answer
 * retries after 1, 2, 4, 8, 16, then every 30 seconds. A 409 reads the stored page: the same
 * text is a save; an unchanged stored text (or only its title changed) is resent on the new
 * revision; edits to different blocks are merged ([onMerged], toast "Both changes are
 * kept"); anything else is a conflict and nothing more is sent until the person chooses
 * ([keepMine], [takeTheirs]). Nothing is ever resolved silently, and the text the person
 * did not touch is sent exactly as stored.
 *
 * Each edit also keeps the text in [drafts] (after [DRAFT_MS]) until a save lands, so an
 * app kill loses nothing; the saver exists only while the page is open, so a draft is never
 * sent in the background. Calls come from one thread (the main thread in the apps).
 */
class PageSaver(
    val docId: String,
    base: SavedPage,
    private val read: () -> PageText,
    private val api: PageSaveApi,
    private val scope: CoroutineScope,
    private val drafts: PageDrafts?,
    /** The title stored for an empty one ("Untitled", localized). */
    private val untitled: () -> String,
    private val now: () -> Long,
    val session: String = RequestKeys.newKey(),
    private val onSaved: (SavedPage) -> Unit = {},
    /** The stored title replaced the one shown (someone renamed the page): the host shows it. */
    private val onTitleAdopted: (String) -> Unit = {},
    /** Both edits kept: the host puts [merged] in the editor and returns true (false: a conflict instead). */
    private val onMerged: (merged: PageText, theirs: SavedPage) -> Boolean = { _, _ -> false },
) {
    private val _status = MutableStateFlow(SaverStatus(SaveState.IDLE))
    val status: StateFlow<SaverStatus> = _status.asStateFlow()

    var revision: Long = base.revision
        private set
    private var acked = PageText(base.title, base.body)
    private var dirty = false
    private var fresh = false
    private var closed = false
    private var retryStep = 0
    private var again = false
    private var inFlight: Job? = null
    private var debounceJob: Job? = null
    private var maxJob: Job? = null
    private var retryJob: Job? = null
    private var draftJob: Job? = null

    val hasUnsaved: Boolean get() = dirty

    private fun set(next: SaverStatus) {
        _status.value = next
    }

    private fun normalized(t: PageText) = PageText(t.title.trim().ifEmpty { untitled() }, t.body)

    private fun blocked() = closed || _status.value.state == SaveState.CONFLICT || _status.value.state == SaveState.NO_ACCESS

    /** The person typed (or ticked a box, picked a link): save soon. */
    fun edit() {
        if (closed) return
        dirty = true
        scheduleDraft()
        if (blocked()) return
        if (_status.value.state in EDITABLE_AGAIN) set(SaverStatus(SaveState.DIRTY))
        schedule()
    }

    private fun schedule() {
        if (blocked()) return
        debounceJob?.cancel()
        debounceJob = scope.launch {
            delay(DEBOUNCE_MS)
            run()
        }
        if (maxJob?.isActive != true) {
            maxJob = scope.launch {
                delay(MAX_WAIT_MS)
                run()
            }
        }
    }

    private fun clearSaveTimers() {
        debounceJob?.cancel()
        maxJob?.cancel()
        debounceJob = null
        maxJob = null
    }

    private fun scheduleRetry() {
        retryJob?.cancel()
        val wait = RETRY_STEPS_MS[minOf(retryStep, RETRY_STEPS_MS.size - 1)]
        retryStep += 1
        retryJob = scope.launch {
            delay(wait)
            run()
        }
    }

    private fun scheduleDraft() {
        if (drafts == null) return
        draftJob?.cancel()
        draftJob = scope.launch {
            delay(DRAFT_MS)
            putDraft()
        }
    }

    private fun putDraft() {
        if (!dirty) return
        val text = read()
        runCatching { drafts?.put(PageDraft(docId, text.title, text.body, revision, now())) }
    }

    private fun removeDraft() {
        draftJob?.cancel()
        runCatching { drafts?.remove(docId) }
    }

    private fun markSaved() {
        dirty = false
        retryStep = 0
        retryJob?.cancel()
        set(SaverStatus(SaveState.SAVED))
        removeDraft()
    }

    private fun accept(row: SavedPage) {
        revision = row.revision
        acked = row.text
        fresh = false
        onSaved(row)
        if (normalized(read()) == acked) {
            markSaved()
        } else {
            retryStep = 0
            set(SaverStatus(SaveState.DIRTY))
            schedule()
        }
    }

    /** Saves now (Done, leaving the page); returns the status once the save settled. */
    suspend fun flush(): SaverStatus {
        run()
        inFlight?.join()
        return _status.value
    }

    private suspend fun run() {
        if (closed) return
        val running = inFlight
        if (running != null && running.isActive) {
            again = true
            running.join()
            return
        }
        clearSaveTimers()
        retryJob?.cancel()
        val job = scope.launch {
            send()
            while (again && !closed) {
                again = false
                if (dirty && !blocked()) send()
            }
        }
        inFlight = job
        job.join()
    }

    private suspend fun send() {
        if (blocked() || !dirty) return
        val text = normalized(read())
        if (text.body.length > MAX_BODY_CHARS) {
            set(SaverStatus(SaveState.TOO_LARGE, size = text.body.length))
            return
        }
        if (text.title.length > MAX_TITLE_CHARS) {
            set(SaverStatus(SaveState.TITLE_TOO_LONG, size = text.title.length))
            return
        }
        if (text == acked) {
            markSaved()
            return
        }
        set(SaverStatus(SaveState.SAVING))
        try {
            val row = api.save(docId, text, revision, session, fresh)
            if (closed) return
            accept(row)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (closed) return
            failed(e, text)
        }
    }

    private suspend fun failed(error: Exception, sent: PageText) {
        val code = statusOf(error)
        if (code == 409) {
            val stored = try {
                api.read(docId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val c = statusOf(e)
                if (c == 404 || c == 403) {
                    set(SaverStatus(SaveState.NO_ACCESS))
                    return
                }
                set(SaverStatus(if (c == 0) SaveState.OFFLINE else SaveState.ERROR))
                scheduleRetry()
                return
            }
            if (closed) return
            when {
                // Our save went through (the answer was lost): it is the stored text.
                stored.text == sent -> accept(stored)
                // Saved again on the same text (an echo, an auto-update): resend on the new revision.
                stored.text == acked -> {
                    revision = stored.revision
                    again = true
                }
                // Only the title changed elsewhere and ours did not: take it, resend the body.
                stored.body == acked.body && sent.title == acked.title -> {
                    revision = stored.revision
                    acked = PageText(stored.title, acked.body)
                    onTitleAdopted(stored.title)
                    again = true
                }
                else -> {
                    val merged = PageMerge.mergeTexts(acked, normalized(read()), stored.text)
                    if (merged != null && onMerged(merged, stored)) {
                        revision = stored.revision
                        acked = stored.text
                        again = true
                    } else {
                        clearSaveTimers()
                        set(SaverStatus(SaveState.CONFLICT, theirs = stored))
                        putDraft()
                    }
                }
            }
            return
        }
        when {
            code == 404 || code == 403 -> {
                clearSaveTimers()
                set(SaverStatus(SaveState.NO_ACCESS))
                putDraft()
            }
            code == 413 -> set(SaverStatus(SaveState.TOO_LARGE, size = sent.body.length))
            code == 0 || code == 429 || (code != null && code >= 500) -> {
                set(SaverStatus(if (code == 0) SaveState.OFFLINE else SaveState.ERROR))
                putDraft()
                scheduleRetry()
            }
            code != null && code >= 400 -> set(SaverStatus(SaveState.REJECTED, message = (error as? ApiError.Http)?.serverMessage.orEmpty()))
            else -> {
                set(SaverStatus(SaveState.ERROR))
                scheduleRetry()
            }
        }
    }

    /** The connection is back: an offline or failing save goes now rather than at its next step. */
    fun online() {
        if (closed || !dirty) return
        val s = _status.value.state
        if (s == SaveState.OFFLINE || s == SaveState.ERROR) {
            retryStep = 0
            scope.launch { run() }
        }
    }

    /** "Keep mine": this text becomes the page, written over [theirRevision] (theirs stays in Page history). */
    suspend fun keepMine(theirRevision: Long): SaverStatus {
        if (closed) return _status.value
        revision = theirRevision
        fresh = true
        dirty = true
        set(SaverStatus(SaveState.DIRTY))
        return flush()
    }

    /**
     * "Take theirs": this text goes to Page history first ("Not applied, kept aside"); only
     * once it is there does the page show [theirs]. False: it could not be kept aside, and
     * nothing changed (the conflict stays, the text stays in the editor and the draft).
     */
    suspend fun takeTheirs(theirs: SavedPage): Boolean {
        if (closed) return false
        if (!keepAside()) return false
        revision = theirs.revision
        acked = theirs.text
        dirty = false
        set(SaverStatus(SaveState.SAVED))
        return true
    }

    /** Puts the unsaved text in Page history (true when there was none to keep). */
    suspend fun keepAside(): Boolean {
        if (!dirty) return true
        val text = read()
        try {
            api.keepAside(docId, PageText(normalized(text).title, text.body), revision, session)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return false
        }
        dirty = false
        removeDraft()
        return true
    }

    /**
     * A newer revision arrived by realtime: true when the host should show it (nothing
     * unsaved here). With unsaved text, the next save meets it as a 409 and merges or asks.
     */
    fun adoptRemote(row: SavedPage): Boolean {
        if (closed || row.revision <= revision) return false
        if (dirty || inFlight?.isActive == true) {
            if (!blocked()) scope.launch { run() }
            return false
        }
        revision = row.revision
        acked = row.text
        return true
    }

    /** A draft written on an older text came back: nothing is sent until the person chooses. */
    fun markConflict(theirs: SavedPage) {
        if (closed) return
        dirty = true
        clearSaveTimers()
        set(SaverStatus(SaveState.CONFLICT, theirs = theirs))
        putDraft()
    }

    /** A draft written on this revision came back: it is the editor's text now, saved like an edit. */
    fun restored() = edit()

    /**
     * The page is closed: unsaved text stays as a draft ([discard]: dropped), nothing more is
     * sent. Call [flush] first to try a last save.
     */
    fun close(discard: Boolean = false) {
        if (closed) return
        if (discard) {
            dirty = false
            removeDraft()
        } else {
            draftJob?.cancel()
            putDraft()
        }
        closed = true
        clearSaveTimers()
        retryJob?.cancel()
        inFlight?.cancel()
    }

    companion object {
        const val DEBOUNCE_MS: Long = 1_000
        const val MAX_WAIT_MS: Long = 8_000
        const val DRAFT_MS: Long = 400
        const val MAX_BODY_CHARS: Int = 1_000_000
        const val MAX_TITLE_CHARS: Int = 240
        val RETRY_STEPS_MS: List<Long> = listOf(1_000, 2_000, 4_000, 8_000, 16_000, 30_000)

        private val EDITABLE_AGAIN = setOf(SaveState.SAVED, SaveState.IDLE, SaveState.TOO_LARGE, SaveState.TITLE_TOO_LONG, SaveState.REJECTED)

        /** The HTTP status of a failure (0: no answer at all), null when it is not an HTTP one. */
        fun statusOf(e: Throwable): Int? = when (e) {
            is ApiError.Http -> e.status
            is ApiError.RateLimited -> 429
            is ApiError.Offline -> 0
            else -> null
        }
    }
}
