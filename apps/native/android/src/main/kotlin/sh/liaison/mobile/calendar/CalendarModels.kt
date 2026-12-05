// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calendar

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import sh.liaison.core.api.ApiError
import sh.liaison.core.api.RequestKeys
import sh.liaison.core.cache.LiaisonCache
import sh.liaison.core.calendar.Attendees
import sh.liaison.core.calendar.CalendarAccount
import sh.liaison.core.calendar.CalendarChange
import sh.liaison.core.calendar.CalendarClient
import sh.liaison.core.calendar.CalendarEvent
import sh.liaison.core.calendar.CalendarInfo
import sh.liaison.core.calendar.CalendarPermissions
import sh.liaison.core.calendar.CalendarPoint
import sh.liaison.core.calendar.CalendarViews
import sh.liaison.core.calendar.CalendarWrite
import sh.liaison.core.calendar.CivilDate
import sh.liaison.core.calendar.EventForm
import sh.liaison.core.calendar.EventFormError
import sh.liaison.core.calendar.EventInput
import sh.liaison.core.calendar.EventLink
import sh.liaison.core.calendar.FreeSlotsResult
import sh.liaison.core.calendar.GuestUpdates
import sh.liaison.core.calendar.Occurrence
import sh.liaison.core.calendar.RepeatRule
import sh.liaison.core.calendar.RsvpResponse
import sh.liaison.core.calendar.SeriesContext
import sh.liaison.core.calendar.SeriesEdit
import sh.liaison.core.calendar.SeriesScope
import sh.liaison.core.calendar.TimeZones
import sh.liaison.core.calendar.TodayItem
import sh.liaison.core.server.SessionScope

/** How the calendar shows: the phone agenda, or the tablet grids. */
enum class CalendarView { AGENDA, MONTH, WEEK, DAY }

/** A short line after an action: what happened; never "saved" for a write waiting on approval. */
data class CalendarNotice(val kind: Kind, val message: String? = null, val undo: (() -> Unit)? = null) {
    enum class Kind { OFFLINE, PENDING, FAILED, GOOGLE_REFUSED, MOVED, CHANGED, MOVE_FAILED, DELETED, RETRY_QUEUED }
}

/** The calendar rows kept on the device (S17): per window, per calendar list, per event. */
class CalendarCache(private val cache: LiaisonCache, private val scope: () -> SessionScope?, private val io: CoroutineDispatcher = Dispatchers.IO) {
    private val events = ListSerializer(CalendarEvent.serializer())

    suspend fun window(key: String): List<CalendarEvent>? = read { s -> cache.entityList(s, EVENTS, key, CalendarEvent.serializer()).value.takeIf { it.isNotEmpty() } }

    suspend fun putWindow(key: String, rows: List<CalendarEvent>) = write { s -> cache.putEntityList(s, EVENTS, key, rows, CalendarEvent.serializer()) { it.eventId } }

    suspend fun calendars(): List<CalendarInfo>? = read { s -> cache.entityList(s, CALENDARS, "", CalendarInfo.serializer()).value.takeIf { it.isNotEmpty() } }

    suspend fun putCalendars(rows: List<CalendarInfo>) = write { s -> cache.putEntityList(s, CALENDARS, "", rows, CalendarInfo.serializer()) { it.id } }

    suspend fun event(id: String): CalendarEvent? = read { s -> cache.entity(s, EVENT, id, CalendarEvent.serializer()) }

    suspend fun putEvent(event: CalendarEvent) = write { s -> cache.putEntity(s, EVENT, event.eventId, event, CalendarEvent.serializer()) }

    suspend fun removeEvent(id: String) = write { s -> cache.removeEntity(s, EVENT, id) }

    private suspend fun <T> read(block: (SessionScope) -> T?): T? {
        val s = scope() ?: return null
        return withContext(io) { runCatching { block(s) }.getOrNull() }
    }

    private suspend fun write(block: (SessionScope) -> Unit) {
        val s = scope() ?: return
        withContext(io) { runCatching { block(s) } }
    }

    companion object {
        const val EVENTS = "calendar_event_window"
        const val EVENT = "calendar_event"
        const val CALENDARS = "calendar"
    }
}

/** What the calendar screen shows. */
/** A calendar switch's last write, shown beside it (charter app-settings:calendar:accounts). */
sealed interface SelectState {
    data object Saving : SelectState
    data object Saved : SelectState
    data object Pending : SelectState
    data class Failed(val message: String) : SelectState
}

data class CalendarState(
    /** The day in focus (today when it opens): the agenda scrolls to it, the grids show its month / week / day. */
    val focus: CivilDate,
    val view: CalendarView = CalendarView.AGENDA,
    /** The rows of the loaded window; null until something (cache or server) is known. */
    val rows: List<CalendarEvent>? = null,
    val occurrences: List<Occurrence> = emptyList(),
    val loading: Boolean = true,
    /** The last events load failed (never shown as "Nothing scheduled."). */
    val failed: Boolean = false,
    val calendars: List<CalendarInfo>? = null,
    val accounts: List<CalendarAccount>? = null,
    /** Why the accounts could not be loaded (the server's message). */
    val accountsError: String? = null,
    val permissions: CalendarPermissions = CalendarPermissions(),
    val notice: CalendarNotice? = null,
    val busy: Boolean = false,
    /** Per calendar switch: "Saved", "Waiting for approval", or "Not saved" with the server's message. */
    val selectStates: Map<String, SelectState> = emptyMap(),
) {
    /** Calendars shown (selected for sync). */
    val colors: Map<String, String?> get() = calendars.orEmpty().associate { it.id to it.color }

    val noAccount: Boolean get() = accounts?.isEmpty() == true && accountsError == null

    val importing: Boolean get() = accounts.orEmpty().any { it.importing }

    val failedAccounts: List<CalendarAccount> get() = accounts.orEmpty().filter { it.failed || it.needsReconnect }

    val noneSelected: Boolean get() = accounts.orEmpty().isNotEmpty() && calendars != null && calendars.none { it.selected }

    fun writable(calendarId: String): Boolean = calendars.orEmpty().firstOrNull { it.id == calendarId }?.writable ?: false
}

/** The answer of a write as a notice, and whether it ran (for the caller to close or reload). */
internal fun CalendarWrite.ran(): Boolean = this is CalendarWrite.Done

/**
 * The calendar of one workspace: the focused window read from the cache first, then the
 * server (events, calendars, accounts), realtime calendar events refetching it once per
 * burst; drag moves on tablets with the series scope; visibility switches and import
 * retries. Every write keeps its request key until it has an answer.
 */
class CalendarModel(
    private val client: CalendarClient,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val cache: CalendarCache?,
    val zone: String,
    private val now: () -> Long,
    private val onError: (ApiError) -> Unit = {},
) {
    private val _state = MutableStateFlow(CalendarState(focus = TimeZones.dateOf(now(), zone)))
    val state: StateFlow<CalendarState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private var load: Job? = null
    private var pending: Job? = null
    private var seq = 0
    private var opened = false

    /** The window the focus needs: the month grid around it (covers its week and day). */
    fun windowOf(focus: CivilDate): Pair<CivilDate, CivilDate> {
        val weeks = CalendarViews.monthGrid(focus.firstOfMonth)
        return weeks.first().first() to weeks.last().last().plusDays(1)
    }

    fun open() {
        if (opened) return
        opened = true
        scope.launch { _state.update { it.copy(permissions = runCatching { client.permissions() }.getOrDefault(CalendarPermissions())) } }
        reload(lists = true)
    }

    fun setView(view: CalendarView) = _state.update { it.copy(view = view) }

    fun focus(day: CivilDate) {
        val before = windowOf(_state.value.focus)
        _state.update { it.copy(focus = day) }
        if (windowOf(day) != before) reload(lists = false)
    }

    fun today() = focus(TimeZones.dateOf(now(), zone))

    /** Previous / next month (agenda, month), week or day. */
    fun step(forward: Boolean) {
        val s = _state.value
        val n = if (forward) 1L else -1L
        focus(
            when (s.view) {
                CalendarView.AGENDA, CalendarView.MONTH -> s.focus.firstOfMonth.plusMonths(n.toInt())
                CalendarView.WEEK -> s.focus.plusDays(7 * n)
                CalendarView.DAY -> s.focus.plusDays(n)
            },
        )
    }

    fun reload(lists: Boolean = true) {
        val mySeq = ++seq
        val focus = _state.value.focus
        val (first, end) = windowOf(focus)
        val key = "w:${first.iso}"
        load?.cancel()
        load = scope.launch {
            _state.update { it.copy(loading = true) }
            if (_state.value.rows == null || lists) {
                cache?.window(key)?.let { cached -> if (mySeq == seq) show(cached, first, end) }
                if (_state.value.calendars == null) cache?.calendars()?.let { c -> _state.update { it.copy(calendars = c) } }
            }
            val from = TimeZones.startOfDay(first, zone)
            val to = TimeZones.startOfDay(end, zone)
            val calendars = if (lists) async { runCatching { client.calendars() } } else null
            val accounts = if (lists) async { runCatching { client.accounts() } } else null
            try {
                val rows = client.events(from, to)
                if (mySeq != seq) return@launch
                show(rows, first, end)
                _state.update { it.copy(failed = false) }
                cache?.putWindow(key, rows)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                if (mySeq == seq) _state.update { it.copy(failed = true) }
                onError(e)
            }
            calendars?.await()?.onSuccess { c ->
                _state.update { it.copy(calendars = c) }
                cache?.putCalendars(c)
            }
            accounts?.await()?.let { r ->
                r.onSuccess { a -> _state.update { it.copy(accounts = a, accountsError = null) } }
                r.onFailure { e -> if (e is CancellationException) throw e else _state.update { it.copy(accountsError = (e as? ApiError.Http)?.serverMessage ?: e.message.orEmpty()) } }
            }
            if (mySeq == seq) _state.update { it.copy(loading = false) }
        }
    }

    private fun show(rows: List<CalendarEvent>, first: CivilDate, end: CivilDate) {
        val occurrences = CalendarViews.expand(rows, TimeZones.startOfDay(first, zone), TimeZones.startOfDay(end, zone))
        _state.update { it.copy(rows = rows, occurrences = occurrences) }
    }

    /** A realtime change: one refetch per burst; a calendar / account change reloads those lists too. */
    fun onChange(change: CalendarChange) {
        val lists = change !is CalendarChange.EventChanged
        pending?.cancel()
        pending = scope.launch {
            delay(DEBOUNCE_MS)
            reload(lists = lists)
        }
    }

    fun clearNotice() = _state.update { it.copy(notice = null) }

    fun notify(notice: CalendarNotice?) = _state.update { it.copy(notice = notice) }

    /** Whether [occurrence] may be dragged (tablets): writable calendar, editable event, not a rule the editor cannot show. */
    fun canMove(occurrence: Occurrence): Boolean {
        val s = _state.value
        if (!s.permissions.write || occurrence.recurrenceComplex || !s.writable(occurrence.calendarId)) return false
        val event = s.rows.orEmpty().firstOrNull { it.eventId == occurrence.eventId } ?: return false
        return event.guestsEditable
    }

    /** The row an occurrence came from (the series for an expanded occurrence). */
    fun eventOf(occurrence: Occurrence): CalendarEvent? = _state.value.rows.orEmpty().firstOrNull { it.eventId == occurrence.eventId }

    /** The series row of an occurrence already changed, when the window has it. */
    private fun masterOf(event: CalendarEvent): CalendarEvent? =
        if (event.recurringEventId != null) SeriesEdit.masterOf(event, _state.value.rows.orEmpty()) else null

    /**
     * The scopes a drag of [occurrence] asks for: none for a one-off event; for an occurrence
     * already changed, All events only when its series is known.
     */
    fun moveScopes(occurrence: Occurrence): List<SeriesScope> {
        val event = eventOf(occurrence) ?: return emptyList()
        return SeriesEdit.moveScopes(event, masterOf(event))
    }

    /**
     * Moves (or resizes) [occurrence] to [startMs, endMs). A recurring event needs [scope]
     * (the caller asks "Move the recurring event" first); a refusal says Google's message.
     */
    fun move(occurrence: Occurrence, startMs: Long, endMs: Long, scope: SeriesScope?, resized: Boolean) {
        val event = eventOf(occurrence) ?: return
        if (offline()) return notify(CalendarNotice(CalendarNotice.Kind.OFFLINE))
        if (_state.value.busy) return
        val ctx = SeriesContext.of(event, if (occurrence.seriesOccurrence) occurrence.start else null)
        val target = if (ctx != null && scope != null) SeriesEdit.scopeTarget(event, ctx, scope) else null
        val times = SeriesEdit.movedTimes(event, occurrence, startMs, endMs, scope, masterOf(event)) ?: return
        val input = EventInput(times = times)
        val action = "move:${occurrence.key}"
        val key = keys.key(action, "$target|$times")
        _state.update { it.copy(busy = true) }
        this.scope.launch {
            try {
                val write = if (target != null) client.update(target, input, key) else client.update(event.eventId, input, key)
                keys.answered(action)
                notify(
                    if (write.ran()) CalendarNotice(if (resized) CalendarNotice.Kind.CHANGED else CalendarNotice.Kind.MOVED)
                    else CalendarNotice(CalendarNotice.Kind.PENDING),
                )
                reload(lists = false)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                keys.failed(action, e)
                notify(CalendarNotice(CalendarNotice.Kind.MOVE_FAILED, messageOf(e)))
                // The block goes back where the server has it.
                reload(lists = false)
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    /** Shows or hides a calendar ("Calendars to sync"); rolled back with Google's message when refused. */
    fun setSelected(calendarId: String, selected: Boolean) {
        if (offline()) return notify(CalendarNotice(CalendarNotice.Kind.OFFLINE))
        if (_state.value.selectStates[calendarId] == SelectState.Saving) return
        val before = _state.value.calendars
        _state.update { s -> s.copy(calendars = s.calendars?.map { if (it.id == calendarId) it.copy(selected = selected) else it }, selectStates = s.selectStates + (calendarId to SelectState.Saving)) }
        val action = "select:$calendarId"
        val key = keys.key(action, selected.toString())
        scope.launch {
            try {
                val write = client.setSelected(calendarId, selected, key)
                keys.answered(action)
                if (!write.ran()) {
                    _state.update { it.copy(calendars = before, selectStates = it.selectStates + (calendarId to SelectState.Pending)) }
                    notify(CalendarNotice(CalendarNotice.Kind.PENDING))
                } else {
                    _state.update { it.copy(selectStates = it.selectStates + (calendarId to SelectState.Saved)) }
                }
                reload(lists = true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                keys.failed(action, e)
                val message = messageOf(e)
                _state.update { it.copy(calendars = before, selectStates = it.selectStates + (calendarId to SelectState.Failed(message.orEmpty()))) }
                notify(CalendarNotice(CalendarNotice.Kind.GOOGLE_REFUSED, message))
            }
        }
    }

    /** Restarts a failed import; the lists are read again a little later (it runs as a job). */
    fun retryImport(accountId: String) {
        if (offline()) return notify(CalendarNotice(CalendarNotice.Kind.OFFLINE))
        val action = "retry:$accountId"
        val key = keys.key(action)
        scope.launch {
            try {
                client.retryImport(accountId, key)
                keys.answered(action)
                notify(CalendarNotice(CalendarNotice.Kind.RETRY_QUEUED))
                delay(RETRY_RELOAD_MS)
                reload(lists = true)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                keys.failed(action, e)
                notify(CalendarNotice(CalendarNotice.Kind.FAILED, messageOf(e)))
            }
        }
    }

    companion object {
        const val DEBOUNCE_MS: Long = 400
        const val RETRY_RELOAD_MS: Long = 5000
    }
}

internal fun messageOf(e: ApiError): String = when (e) {
    is ApiError.Http -> e.serverMessage
    else -> e.message.orEmpty()
}

/** What the event screen shows. */
data class EventState(
    /** The event as shown (a series at the occurrence it was opened at). */
    val event: CalendarEvent? = null,
    /** The row as the server has it (the series itself for an occurrence). */
    val row: CalendarEvent? = null,
    val occurrence: CalendarPoint? = null,
    val loading: Boolean = true,
    val failed: Boolean = false,
    /** Not visible any more (deleted, or no access). */
    val gone: Boolean = false,
    val notice: CalendarNotice? = null,
    val busy: Boolean = false,
    /** The event was deleted: the screen closes. */
    val closed: Boolean = false,
) {
    val series: SeriesContext? get() = row?.let { SeriesContext.of(it, occurrence) }
}

/** One event: read from the cache, then the server; RSVP and delete with their scopes and keys. */
class EventModel(
    val linkId: String,
    private val client: CalendarClient,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val cache: CalendarCache?,
    private val onChanged: () -> Unit,
    private val onError: (ApiError) -> Unit = {},
) {
    private val parsed = EventLink.parse(linkId)
    val eventId: String = parsed.first
    private val _state = MutableStateFlow(EventState(occurrence = parsed.second))
    val state: StateFlow<EventState> = _state.asStateFlow()
    private val keys = RequestKeys()

    private fun shown(row: CalendarEvent): CalendarEvent {
        val occ = _state.value.occurrence
        return if (row.isRecurringMaster && occ != null) SeriesEdit.occurrenceView(row, occ) else row
    }

    fun open() {
        scope.launch {
            if (_state.value.row == null) cache?.event(eventId)?.let { c -> _state.update { it.copy(row = c, event = shown(c)) } }
            reload()
        }
    }

    suspend fun reload() {
        _state.update { it.copy(loading = true) }
        try {
            val row = client.event(eventId)
            if (row == null) {
                cache?.removeEvent(eventId)
                _state.update { it.copy(gone = true, loading = false) }
                return
            }
            cache?.putEvent(row)
            _state.update { it.copy(row = row, event = shown(row), loading = false, failed = false, gone = false) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiError) {
            val gone = e is ApiError.Http && (e.status == 404 || e.status == 403)
            if (gone) cache?.removeEvent(eventId)
            _state.update { it.copy(loading = false, failed = !gone, gone = gone) }
            onError(e)
        }
    }

    fun onChange(change: CalendarChange) {
        if (change is CalendarChange.EventChanged && change.eventId != null && change.eventId != eventId) return
        scope.launch { reload() }
    }

    fun clearNotice() = _state.update { it.copy(notice = null) }

    /** The account's answer. A recurring meeting passes the scope the person chose (occurrence or series). */
    fun respond(response: RsvpResponse, seriesScope: SeriesScope?) {
        val row = _state.value.row ?: return
        if (offline()) return _state.update { it.copy(notice = CalendarNotice(CalendarNotice.Kind.OFFLINE)) }
        if (_state.value.busy) return
        val ctx = _state.value.series
        val target = if (ctx != null && seriesScope != null) SeriesEdit.scopeTarget(row, ctx, seriesScope) else null
        val action = "rsvp"
        val key = keys.key(action, "$target|${response.wire}")
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                val write = client.respond(target, row.eventId, response, key)
                keys.answered(action)
                if (!write.ran()) _state.update { it.copy(notice = CalendarNotice(CalendarNotice.Kind.PENDING)) }
                reload()
                onChanged()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                keys.failed(action, e)
                _state.update { it.copy(notice = CalendarNotice(CalendarNotice.Kind.GOOGLE_REFUSED, messageOf(e))) }
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }

    /**
     * Deletes the event ([seriesScope] for a recurring meeting). A one-off event can be put
     * back with Undo (created again as it was) through [onDeleted].
     */
    fun delete(seriesScope: SeriesScope?, notifyGuests: Boolean, onDeleted: (CalendarEvent?) -> Unit) {
        val row = _state.value.row ?: return
        if (offline()) return _state.update { it.copy(notice = CalendarNotice(CalendarNotice.Kind.OFFLINE)) }
        if (_state.value.busy) return
        val ctx = _state.value.series
        val target = if (ctx != null && seriesScope != null) SeriesEdit.scopeTarget(row, ctx, seriesScope) else null
        val action = "delete"
        val key = keys.key(action, "$target|$notifyGuests")
        _state.update { it.copy(busy = true) }
        scope.launch {
            try {
                val write = client.delete(target, row.eventId, notifyGuests && row.attendees.isNotEmpty(), key)
                keys.answered(action)
                if (write.ran()) {
                    cache?.removeEvent(row.eventId)
                    _state.update { it.copy(closed = true) }
                    onChanged()
                    onDeleted(if (ctx == null) row else null)
                } else {
                    _state.update { it.copy(notice = CalendarNotice(CalendarNotice.Kind.PENDING)) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                keys.failed(action, e)
                _state.update { it.copy(notice = CalendarNotice(CalendarNotice.Kind.GOOGLE_REFUSED, messageOf(e))) }
            } finally {
                _state.update { it.copy(busy = false) }
            }
        }
    }
}

/** What Find a time shows. */
sealed interface FindTimeState {
    data object Idle : FindTimeState

    data object Loading : FindTimeState

    data class Found(val result: FreeSlotsResult) : FindTimeState

    data class Failed(val message: String) : FindTimeState
}

/** The editor's state: the form, the repeat rule, the guests, and what the save is doing. */
data class EditState(
    val form: EventForm,
    val repeat: RepeatRule? = RepeatRule.NONE,
    val repeatChanged: Boolean = false,
    val attendees: List<String> = emptyList(),
    val attendeesChanged: Boolean = false,
    /** null: the default (Google emails the guests when guests were added). */
    val notifyChoice: Boolean? = null,
    val error: EventFormError? = null,
    /** The first typed guest that is not an address. */
    val invalidAttendee: String? = null,
    val saveError: String? = null,
    val saving: Boolean = false,
    val findTime: FindTimeState = FindTimeState.Idle,
    val notice: CalendarNotice? = null,
    /** The save ran (or is waiting for approval): the screen closes. */
    val done: Boolean = false,
) {
    val notify: Boolean get() = GuestUpdates.notify(notifyChoice, attendeesChanged, attendees)
}

/**
 * Create or edit one event: the form in the device's zone, the repeat rule (kept as it is
 * when the editor cannot show it), the guests (only the organizer edits them), Find a
 * time, and the save with the series scope and one request key per payload.
 */
class EditModel(
    /** The event edited (the series row for an occurrence), null to create. */
    private val event: CalendarEvent?,
    private val occurrence: CalendarPoint?,
    initial: EventForm,
    private val client: CalendarClient,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    private val now: () -> Long,
    private val onSaved: () -> Unit,
) {
    /** The zone the series' rule is read and written in (an end date is that day there). */
    private val ruleZone: String = SeriesEdit.ruleZone(event, initial.zone)
    private val initialRepeat: RepeatRule? = RepeatRule.parse(event?.recurrence, ruleZone)
    private val _state = MutableStateFlow(
        EditState(
            form = initial,
            repeat = initialRepeat,
            attendees = event?.attendees.orEmpty().map { it.email },
        ),
    )
    val state: StateFlow<EditState> = _state.asStateFlow()
    private val keys = RequestKeys()
    private var findJob: Job? = null

    val isNew: Boolean get() = event == null
    val series: SeriesContext? = event?.let { SeriesContext.of(it, occurrence) }

    /** A one-off event can get a rule; an edited occurrence cannot; a rule the editor cannot show is kept. */
    val repeatEditable: Boolean get() = isNew || (event?.recurringEventId == null && initialRepeat != null)
    val guestsEditable: Boolean get() = event?.guestsEditable ?: true

    fun edit(change: (EventForm) -> EventForm) = _state.update { it.copy(form = change(it.form), error = null, saveError = null) }

    fun setRepeat(rule: RepeatRule) = _state.update { it.copy(repeat = rule, repeatChanged = true) }

    fun setNotify(on: Boolean) = _state.update { it.copy(notifyChoice = on) }

    /** Adds what is typed (one or more addresses); false with the invalid one named. */
    fun addAttendees(typed: String): Boolean {
        val (list, invalid) = Attendees.add(_state.value.attendees, typed)
        if (invalid != null) {
            _state.update { it.copy(invalidAttendee = invalid) }
            return false
        }
        _state.update { it.copy(attendees = list, attendeesChanged = it.attendeesChanged || list != it.attendees, invalidAttendee = null) }
        return true
    }

    fun removeAttendee(email: String) = _state.update { s -> s.copy(attendees = s.attendees.filterNot { it.equals(email, true) }, attendeesChanged = true) }

    /** Free times for the form's length and guests over the next week in the form's zone. */
    fun findTime() {
        val s = _state.value
        if (offline()) return _state.update { it.copy(notice = CalendarNotice(CalendarNotice.Kind.OFFLINE)) }
        val zone = s.form.zone
        val length = if (s.form.allDay) 30 else ((TimeZones.instantOf(s.form.end, zone) - TimeZones.instantOf(s.form.start, zone)) / 60_000L).toInt().coerceIn(15, 8 * 60)
        val from = maxOf(now(), TimeZones.startOfDay(if (s.form.allDay) s.form.startDate else s.form.start.date, zone))
        findJob?.cancel()
        _state.update { it.copy(findTime = FindTimeState.Loading) }
        findJob = scope.launch {
            try {
                val result = client.freeSlots(length, s.attendees, from, from + 7 * 86_400_000L, zone)
                _state.update { it.copy(findTime = FindTimeState.Found(result)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                _state.update { it.copy(findTime = FindTimeState.Failed(messageOf(e))) }
            }
        }
    }

    /** Takes a free time: the form moves there, keeping its length. */
    fun pick(startMs: Long, endMs: Long) {
        val zone = _state.value.form.zone
        _state.update { s -> s.copy(form = s.form.copy(allDay = false, start = TimeZones.wallClock(startMs, zone), end = TimeZones.wallClock(endMs, zone)), findTime = FindTimeState.Idle) }
    }

    fun clearNotice() = _state.update { it.copy(notice = null) }

    /** Why it cannot be saved yet, else null (a recurring event then asks the scope first). */
    fun check(pendingTyped: String): Boolean {
        val err = _state.value.form.validate()
        if (err != null) {
            _state.update { it.copy(error = err) }
            return false
        }
        if (guestsEditable && pendingTyped.isNotBlank() && !addAttendees(pendingTyped)) return false
        return true
    }

    /** Saves ([seriesScope]: the scope chosen for a recurring meeting). One save at a time. */
    fun save(seriesScope: SeriesScope?) {
        val s = _state.value
        if (s.saving) return
        if (offline()) return _state.update { it.copy(notice = CalendarNotice(CalendarNotice.Kind.OFFLINE)) }
        val form = s.form
        val times = form.times()
        val current = event
        val input: EventInput
        val ctx = series
        val target = if (current != null && ctx != null && seriesScope != null) SeriesEdit.scopeTarget(current, ctx, seriesScope) else null
        if (current == null) {
            input = EventInput(
                title = form.title.trim(),
                description = form.description,
                location = form.location,
                times = times,
                attendees = s.attendees.takeIf { it.isNotEmpty() },
                recurrence = s.repeat?.build(form.allDay, ruleZone),
                conference = when {
                    form.liaisonCall -> "liaison_call"
                    form.meet -> "google_meet"
                    else -> null
                },
                notifyGuests = s.notify,
            )
        } else {
            val timeFields = SeriesEdit.saveTimes(current, ctx, seriesScope, times)
            val rule = if (s.repeatChanged && seriesScope != SeriesScope.OCCURRENCE && s.repeat != null) s.repeat.build(form.allDay, ruleZone) else null
            val hadMeet = current.hangoutLink != null
            input = EventInput(
                title = form.title.trim(),
                description = form.description,
                location = form.location,
                times = timeFields,
                attendees = if (s.attendeesChanged && guestsEditable) s.attendees else null,
                recurrence = if (s.repeatChanged && seriesScope != SeriesScope.OCCURRENCE) RepeatRule.withRule(current.recurrence, rule) else null,
                conference = if (form.meet != hadMeet) (if (form.meet) "google_meet" else "none") else null,
                notifyGuests = s.notify,
            )
        }
        val action = "save"
        val key = keys.key(action, "$target|$input|${form.calendarId}")
        _state.update { it.copy(saving = true, saveError = null) }
        scope.launch {
            try {
                val write = when {
                    current == null -> client.create(form.calendarId, input, key)
                    target != null -> client.update(target, input, key)
                    else -> client.update(current.eventId, input, key)
                }
                keys.answered(action)
                _state.update { it.copy(done = true, notice = if (write.ran()) null else CalendarNotice(CalendarNotice.Kind.PENDING)) }
                onSaved()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                keys.failed(action, e)
                _state.update { it.copy(saveError = messageOf(e)) }
            } finally {
                _state.update { it.copy(saving = false) }
            }
        }
    }
}

/** Home's Today: the next events of today, or null when the calendar is not available to this person. */
class TodayModel(private val client: CalendarClient, private val scope: CoroutineScope, private val zone: String, private val now: () -> Long) {
    private val _items = MutableStateFlow<List<TodayItem>?>(null)
    val items: StateFlow<List<TodayItem>?> = _items.asStateFlow()
    private var job: Job? = null

    fun load() {
        job?.cancel()
        job = scope.launch {
            val at = now()
            val (from, to) = CalendarViews.todayWindow(at, zone)
            try {
                _items.value = CalendarViews.today(CalendarViews.expand(client.events(from, to), from, to), at, zone)
            } catch (e: CancellationException) {
                throw e
            } catch (_: ApiError) {
                // No calendar, no access, or offline: the chip stays as it was (hidden when unknown).
            }
        }
    }
}
