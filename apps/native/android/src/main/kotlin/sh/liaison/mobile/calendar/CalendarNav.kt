// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calendar

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import sh.liaison.core.calendar.CalendarChange
import sh.liaison.core.calendar.CalendarClient
import sh.liaison.core.calendar.CalendarEvent
import sh.liaison.core.calendar.CivilDate
import sh.liaison.core.calendar.EventForm
import sh.liaison.core.calendar.EventInput
import sh.liaison.core.calendar.EventLink
import sh.liaison.core.calendar.SeriesEdit
import sh.liaison.core.calendar.TimeZones
import sh.liaison.core.api.RequestKeys
import sh.liaison.mobile.R
import sh.liaison.mobile.app.WorkspaceModel
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.ListRow
import sh.liaison.mobile.platform.BrowserPages
import sh.liaison.mobile.shell.CalendarEditRoute
import sh.liaison.mobile.shell.CalendarEventRoute
import sh.liaison.mobile.shell.CalendarRoute
import sh.liaison.mobile.shell.CalendarsRoute
import sh.liaison.mobile.shell.TabPage

/**
 * The calendar of one workspace: one client, the calendar model, the open events' models
 * (at most [OPEN_EVENTS]), Home's Today, the realtime frames fanned out to them. Times are
 * shown in [zone] (the device's), read once per workspace.
 */
class CalendarDeps(
    val workspace: WorkspaceModel,
    private val scope: CoroutineScope,
    private val offline: () -> Boolean,
    val zone: String = TimeZones.device(),
    val now: () -> Long = { System.currentTimeMillis() },
    client: CalendarClient? = null,
) {
    val client: CalendarClient = client ?: CalendarClient(workspace.connection.api)
    private val cache = workspace.connection.cache?.let { c -> CalendarCache(c, { workspace.connection.sessionScope.value }) }
    val calendar = CalendarModel(this.client, scope, offline, cache, zone, now, onError = workspace::handle)
    val today = TodayModel(this.client, scope, zone, now)
    private val open = LinkedHashMap<String, EventModel>()
    private val undoKeys = RequestKeys()

    fun event(linkId: String): EventModel = synchronized(open) {
        val model = open.remove(linkId) ?: EventModel(linkId, client, scope, offline, cache, onChanged = { calendar.reload(lists = false); today.load() }, onError = workspace::handle)
        open[linkId] = model
        while (open.size > OPEN_EVENTS) open.remove(open.keys.first())
        model
    }

    fun onChange(change: CalendarChange) {
        calendar.onChange(change)
        today.load()
        synchronized(open) { open.values.toList() }.forEach { it.onChange(change) }
    }

    /**
     * A new editor: the event at [linkId] (its series for an occurrence), or a new one when
     * [linkId] is null. Null while the event at [linkId] is not loaded (after process death
     * the route comes back without it): an edit never turns into a new event.
     */
    fun editor(linkId: String?, startMs: Long?, allDayOn: CivilDate?, onSaved: () -> Unit): EditModel? {
        val existing = linkId?.let { id -> synchronized(open) { open[id] }?.state?.value }
        val row = existing?.row
        if (linkId != null && row == null) return null
        val occurrence = linkId?.let { EventLink.parse(it).second }
        val calendars = calendar.state.value.calendars.orEmpty()
        val form = if (row != null) EventForm.of(if (row.isRecurringMaster && occurrence != null) SeriesEdit.occurrenceView(row, occurrence) else row, zone)
        else EventForm.blank(calendars, zone, now(), startMs = startMs, allDayOn = allDayOn)
        return EditModel(row, occurrence, form, client, scope, offline, now, onSaved = {
            calendar.reload(lists = false)
            today.load()
            linkId?.let { id -> synchronized(open) { open[id] }?.let { m -> scope.launch { m.reload() } } }
            onSaved()
        })
    }

    /** Undo of a deleted one-off event: it is created again as it was. */
    fun restore(event: CalendarEvent) {
        val form = EventForm.of(event, zone)
        val input = EventInput(title = form.title, description = form.description, location = form.location, times = form.times(), attendees = event.attendees.map { it.email }.takeIf { it.isNotEmpty() })
        val key = undoKeys.key("undo:${event.eventId}", input.toString())
        scope.launch {
            try {
                client.create(event.calendarId, input, key)
                undoKeys.answered("undo:${event.eventId}")
                calendar.reload(lists = false)
            } catch (e: kotlin.coroutines.cancellation.CancellationException) {
                throw e
            } catch (e: sh.liaison.core.api.ApiError) {
                undoKeys.failed("undo:${event.eventId}", e)
                calendar.notify(CalendarNotice(CalendarNotice.Kind.FAILED, messageOf(e)))
            }
        }
    }

    companion object {
        const val OPEN_EVENTS: Int = 3
    }
}

@Composable
fun rememberCalendarDeps(workspace: WorkspaceModel, offline: () -> Boolean): CalendarDeps {
    val scope = rememberCoroutineScope()
    val deps = remember(workspace) { CalendarDeps(workspace, scope, offline) }
    val session by workspace.realtime.collectAsStateWithLifecycle()
    LaunchedEffect(session) {
        session?.events?.collect { event -> CalendarChange.of(event)?.let(deps::onChange) }
    }
    return deps
}

/** Whether the window is a tablet's (the grids and drag to move); a phone gets the agenda. */
@Composable
fun isTablet(): Boolean = LocalConfiguration.current.smallestScreenWidthDp >= 600

/** The calendar routes: the calendar, one event, the editor, the calendars to show (Work tab). */
fun NavGraphBuilder.calendarGraph(nav: NavController, deps: () -> CalendarDeps, offline: () -> Boolean) {
    composable<CalendarRoute> {
        val d = deps()
        val state by d.calendar.state.collectAsStateWithLifecycle()
        val context = LocalContext.current
        LaunchedEffect(Unit) { d.calendar.open() }
        CalendarScreen(
            state = state,
            zone = d.zone,
            tablet = isTablet(),
            offline = offline(),
            nowMs = d.now(),
            actions = CalendarActions(
                onBack = { nav.popBackStack() },
                onOpen = { o -> nav.navigate(CalendarEventRoute(o.linkId)) },
                onNew = { startMs, allDayOn ->
                    if (offline()) d.calendar.notify(CalendarNotice(CalendarNotice.Kind.OFFLINE))
                    else nav.navigate(CalendarEditRoute(null, startMs, allDayOn?.iso))
                },
                onFocus = d.calendar::focus,
                onStep = d.calendar::step,
                onToday = d.calendar::today,
                onView = d.calendar::setView,
                onRetry = { d.calendar.reload(lists = true) },
                onRetryImport = d.calendar::retryImport,
                // Connecting an account is OAuth: the system browser, never an embedded view (D15).
                onConnect = { BrowserPages.open(context, d.workspace.server.origin + SETTINGS_PATH) },
                onSettings = { nav.navigate(CalendarsRoute) },
                onMove = d.calendar::move,
                canMove = d.calendar::canMove,
                moveScopes = d.calendar::moveScopes,
                onDismissNotice = d.calendar::clearNotice,
            ),
        )
    }
    composable<CalendarEventRoute> { e ->
        val d = deps()
        val route = e.toRoute<CalendarEventRoute>()
        val model = remember(route.eventId) { d.event(route.eventId) }
        val state by model.state.collectAsStateWithLifecycle()
        val calendar by d.calendar.state.collectAsStateWithLifecycle()
        val context = LocalContext.current
        LaunchedEffect(model) {
            model.open()
            d.calendar.open()
        }
        val back = { if (!nav.popBackStack()) nav.navigate(CalendarRoute) }
        LaunchedEffect(state.closed) { if (state.closed) back() }
        EventScreen(
            state = state,
            calendars = calendar.calendars.orEmpty(),
            permissions = calendar.permissions,
            zone = d.zone,
            offline = offline(),
            actions = EventActions(
                onBack = { back() },
                onEdit = {
                    if (offline()) d.calendar.notify(CalendarNotice(CalendarNotice.Kind.OFFLINE))
                    else nav.navigate(CalendarEditRoute(route.eventId, null, null))
                },
                onRespond = model::respond,
                onDelete = { scope, notify ->
                    model.delete(scope, notify) { deleted ->
                        d.calendar.notify(CalendarNotice(CalendarNotice.Kind.DELETED, undo = deleted?.let { ev -> { d.restore(ev) } }))
                    }
                },
                onJoin = { link -> BrowserPages.open(context, link) },
                onRetry = { model.open() },
                onDismissNotice = model::clearNotice,
            ),
        )
    }
    composable<CalendarEditRoute> { e ->
        val d = deps()
        val route = e.toRoute<CalendarEditRoute>()
        val context = LocalContext.current
        val calendar by d.calendar.state.collectAsStateWithLifecycle()
        // An edit reads its event first (cache, then the server) when no event screen has it open.
        val source = remember(route.eventId) { route.eventId?.let(d::event) }
        val sourceState = source?.state?.collectAsStateWithLifecycle()?.value
        LaunchedEffect(source) { if (source != null && source.state.value.row == null) source.open() }
        val model = remember(route, sourceState?.row != null) { d.editor(route.eventId, route.startMs, CivilDate.parse(route.allDayOn)) {} }
        if (model == null) {
            EditLoading(sourceState, offline(), onBack = { nav.popBackStack() }, onRetry = { source?.open() })
            return@composable
        }
        EditEventScreen(
            model = model,
            calendars = calendar.calendars.orEmpty(),
            offline = offline(),
            actions = EditActions(
                onBack = {
                    model.state.value.notice?.let { d.calendar.notify(it) }
                    nav.popBackStack()
                },
                suggest = d.client::suggestAttendees,
                onAllow = { BrowserPages.open(context, d.workspace.server.origin + SETTINGS_PATH) },
            ),
        )
    }
    composable<CalendarsRoute> {
        val d = deps()
        val state by d.calendar.state.collectAsStateWithLifecycle()
        val context = LocalContext.current
        LaunchedEffect(Unit) { d.calendar.open() }
        CalendarsScreen(state, offline(), onBack = { nav.popBackStack() }, onToggle = d.calendar::setSelected, onRetry = d.calendar::retryImport, onConnect = {
            BrowserPages.open(context, d.workspace.server.origin + SETTINGS_PATH)
        })
    }
}

/** The editor of an event not read yet: its title, then the event gone or the failed read with Retry. */
@Composable
private fun EditLoading(state: EventState?, offline: Boolean, onBack: () -> Unit, onRetry: () -> Unit) {
    TabPage(stringResource(R.string.calendar_editEvent), offline, CalendarTags.EDIT_LOADING, onBack = onBack) {
        when {
            state?.gone == true -> Text(stringResource(R.string.calendar_eventNotFound), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp).testTag(CalendarTags.EVENT_GONE))
            state?.failed == true -> ErrorState(stringResource(R.string.native_calendar_eventLoadFailed), onRetry = onRetry, testTag = CalendarTags.EVENT_FAILED)
        }
    }
}

/** The web page where calendar accounts connect (OAuth runs in the system browser). */
const val SETTINGS_PATH: String = "/settings/apps/calendar"

/**
 * The calendars to show (charter app-settings:calendar:accounts): the section's title and
 * description with the "Just you" badge, each connected account with whose it is and its
 * state, Retry for a failed import, Reconnect, Disconnect and Connect (personal, and org-wide
 * with the calendar admin scope) in the system browser (D15), and one switch per calendar
 * ("Calendars to sync") with its state beside it: "Saved", "Waiting for approval", or "Not
 * saved" with the server's message and Retry.
 */
@Composable
fun CalendarsScreen(state: CalendarState, offline: Boolean, onBack: () -> Unit, onToggle: (String, Boolean) -> Unit, onRetry: (String) -> Unit, onConnect: () -> Unit) {
    TabPage(stringResource(R.string.native_calendar_calendars), offline, CalendarTags.CALENDARS, onBack = onBack) {
        LazyColumn(Modifier.fillMaxSize()) {
            item(key = "header") {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(stringResource(R.string.calendar_settingsPage_accounts_title), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f, fill = false))
                        Text(
                            stringResource(R.string.kernel_settingsPage_justYou),
                            style = MaterialTheme.typography.labelSmall,
                            modifier = Modifier.background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 2.dp),
                        )
                    }
                    Text(stringResource(R.string.calendar_settingsPage_accounts_description), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            state.accountsError?.let { msg ->
                item(key = "accountsError") { Text(stringResource(R.string.calendar_accountsLoadFailed, msg), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
            }
            if (state.accounts?.isEmpty() == true) {
                item(key = "none") { Text(stringResource(R.string.calendar_noConnections), modifier = Modifier.padding(16.dp)) }
            }
            items(state.accounts.orEmpty(), key = { "a-${it.id}" }) { a ->
                Column {
                    ListRow(
                        title = a.identifier,
                        supporting = stringResource(if (a.isOrg) R.string.calendar_orgWide else R.string.calendar_personal) + " · " + statusLabel(a.status),
                        testTag = CalendarTags.accountFailed(a.id),
                    )
                    Row(Modifier.padding(horizontal = 8.dp)) {
                        if (a.failed && (!a.isOrg || state.permissions.manageOrgAccounts)) {
                            TextButton(onClick = { onRetry(a.id) }, modifier = Modifier.testTag(CalendarTags.accountFailed(a.id) + ".retry")) { Text(stringResource(R.string.calendar_retryImport)) }
                        }
                        if (a.needsReconnect || a.failed) {
                            TextButton(onClick = onConnect, modifier = Modifier.testTag(CalendarTags.accountFailed(a.id) + ".reconnect")) { Text(stringResource(R.string.native_calendar_reconnect)) }
                        }
                        TextButton(onClick = onConnect, modifier = Modifier.testTag(CalendarTags.accountFailed(a.id) + ".disconnect")) { Text(stringResource(R.string.calendar_disconnect)) }
                    }
                }
            }
            item(key = "connect") {
                Column(Modifier.padding(horizontal = 8.dp)) {
                    TextButton(onClick = onConnect, modifier = Modifier.testTag(CalendarTags.CONNECT)) { Text(stringResource(R.string.calendar_connectPersonal)) }
                    if (state.permissions.manageOrgAccounts) {
                        TextButton(onClick = onConnect, modifier = Modifier.testTag(CalendarTags.CONNECT + ".org")) { Text(stringResource(R.string.calendar_connectOrg)) }
                    }
                    Text(stringResource(R.string.native_calendar_connectInBrowser), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 8.dp))
                }
            }
            item(key = "syncHeader") {
                Text(stringResource(R.string.calendar_calendarsToSync), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(16.dp))
            }
            items(state.calendars.orEmpty(), key = { "c-${it.id}" }) { c ->
                Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) { Text(c.name) }
                        Switch(
                            checked = c.selected,
                            onCheckedChange = { onToggle(c.id, it) },
                            enabled = state.selectStates[c.id] != SelectState.Saving,
                            modifier = Modifier.testTag(CalendarTags.calendarSwitch(c.id)).semantics { contentDescription = c.name },
                        )
                    }
                    when (val st = state.selectStates[c.id]) {
                        SelectState.Saved -> Text(stringResource(R.string.kernel_settingsPage_saved), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        SelectState.Pending -> Text(stringResource(R.string.native_agent_waitingForApproval), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        is SelectState.Failed -> Column(Modifier.testTag(CalendarTags.calendarSwitch(c.id) + ".error")) {
                            Text(stringResource(R.string.kernel_settingsPage_notSaved), style = MaterialTheme.typography.labelMedium)
                            if (st.message.isNotBlank()) Text(st.message, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            TextButton(onClick = { onToggle(c.id, !c.selected) }) { Text(stringResource(R.string.calendar_retry)) }
                        }
                        else -> Unit
                    }
                }
            }
        }
    }
}

@Composable
private fun statusLabel(status: String): String = stringResource(
    when (status) {
        "syncing" -> R.string.calendar_connectionStatus_syncing
        "pre-sync" -> R.string.calendar_connectionStatus_pre_sync
        "reauth-required" -> R.string.calendar_connectionStatus_reauth_required
        "error" -> R.string.calendar_connectionStatus_error
        "cancelled" -> R.string.calendar_connectionStatus_cancelled
        else -> R.string.calendar_connectionStatus_active
    },
)
