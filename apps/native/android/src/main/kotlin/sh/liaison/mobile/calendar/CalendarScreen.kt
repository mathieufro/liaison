// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calendar

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import sh.liaison.mobile.designsystem.LiaisonDropdownMenu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlin.math.roundToInt
import sh.liaison.core.calendar.CalendarViews
import sh.liaison.core.calendar.CivilDate
import sh.liaison.core.calendar.Occurrence
import sh.liaison.core.calendar.SeriesScope
import sh.liaison.core.calendar.TimeZones
import sh.liaison.core.calendar.WallTime
import sh.liaison.mobile.R
import sh.liaison.mobile.designsystem.EmptyState
import sh.liaison.mobile.designsystem.ErrorState
import sh.liaison.mobile.designsystem.LiaisonAlertDialog
import sh.liaison.mobile.designsystem.LiaisonIcons
import sh.liaison.mobile.designsystem.Toast
import sh.liaison.mobile.shell.TabPage

/** Everything the calendar screen does, wired by its host. */
class CalendarActions(
    val onBack: (() -> Unit)?,
    val onOpen: (Occurrence) -> Unit,
    val onNew: (startMs: Long?, allDayOn: CivilDate?) -> Unit,
    val onFocus: (CivilDate) -> Unit,
    val onStep: (Boolean) -> Unit,
    val onToday: () -> Unit,
    val onView: (CalendarView) -> Unit,
    val onRetry: () -> Unit,
    val onRetryImport: (String) -> Unit,
    val onConnect: () -> Unit,
    val onSettings: () -> Unit,
    val onMove: (Occurrence, Long, Long, SeriesScope?, Boolean) -> Unit,
    val canMove: (Occurrence) -> Boolean,
    /** The scopes a drag of an occurrence asks for (empty: not part of a recurring meeting). */
    val moveScopes: (Occurrence) -> List<SeriesScope>,
    val onDismissNotice: () -> Unit,
)

/**
 * The calendar (charters app-tab:calendar:month / week). A phone shows the web's phone
 * agenda: a day strip, then one header per day that holds something; a tablet shows the
 * month grid and the week / day time grid with tap to create and drag to move. Times are in
 * [zone]; the calendar's own states (no account, importing, failed import, nothing selected,
 * a failed load) are said in words, never as an empty calendar.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CalendarScreen(state: CalendarState, zone: String, tablet: Boolean, offline: Boolean, nowMs: Long, actions: CalendarActions) {
    TabPage(stringResource(R.string.native_calendar_title), offline, CalendarTags.SCREEN, onBack = actions.onBack) {
        Column(Modifier.fillMaxSize()) {
            Header(state, tablet, actions)
            States(state, actions)
            PullToRefreshBox(isRefreshing = state.loading && state.rows != null, onRefresh = actions.onRetry, modifier = Modifier.fillMaxSize()) {
                val view = if (tablet) state.view.takeIf { it != CalendarView.AGENDA } ?: CalendarView.MONTH else CalendarView.AGENDA
                when (view) {
                    CalendarView.AGENDA -> Agenda(state, zone, nowMs, actions)
                    CalendarView.MONTH -> MonthGrid(state, zone, nowMs, actions)
                    CalendarView.WEEK -> TimeGrid(state, CalendarViews.weekOf(state.focus), zone, nowMs, actions)
                    CalendarView.DAY -> TimeGrid(state, listOf(state.focus), zone, nowMs, actions)
                }
                state.notice?.let { n ->
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.BottomCenter) {
                        Toast(
                            message = noticeText(n),
                            actionLabel = if (n.undo != null) stringResource(R.string.calendar_undo) else null,
                            onAction = n.undo,
                            onDismiss = actions.onDismissNotice,
                            testTag = CalendarTags.NOTICE,
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun noticeText(n: CalendarNotice): String = when (n.kind) {
    CalendarNotice.Kind.OFFLINE -> stringResource(R.string.native_calendar_offline)
    CalendarNotice.Kind.PENDING -> stringResource(R.string.native_calendar_pending)
    CalendarNotice.Kind.FAILED -> stringResource(R.string.native_calendar_saveFailed, n.message.orEmpty())
    CalendarNotice.Kind.GOOGLE_REFUSED -> stringResource(R.string.calendar_pushRejected, n.message.orEmpty())
    CalendarNotice.Kind.MOVED -> stringResource(R.string.calendar_eventMoved)
    CalendarNotice.Kind.CHANGED -> stringResource(R.string.calendar_eventResized)
    CalendarNotice.Kind.MOVE_FAILED -> stringResource(R.string.calendar_moveFailed, n.message.orEmpty())
    CalendarNotice.Kind.DELETED -> stringResource(R.string.calendar_eventDeleted)
    CalendarNotice.Kind.RETRY_QUEUED -> stringResource(R.string.calendar_retryQueued)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Header(state: CalendarState, tablet: Boolean, actions: CalendarActions) {
    val locale = calendarLocale()
    var menu by remember { mutableStateOf(false) }
    val previousLabel = stringResource(if (tablet && state.view != CalendarView.MONTH) R.string.calendar_previous else R.string.calendar_prevMonth)
    val nextLabel = stringResource(if (tablet && state.view != CalendarView.MONTH) R.string.calendar_next else R.string.calendar_nextMonth)
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        // A tablet has no week strip to swipe: previous and next stay one tap away.
        if (tablet) {
            IconButton(onClick = { actions.onStep(false) }, modifier = Modifier.testTag(CalendarTags.PREV)) {
                Icon(CalendarIcons.ChevronLeft, contentDescription = previousLabel)
            }
        }
        Text(
            monthLabel(state.focus, locale),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.weight(1f).semantics { heading() },
        )
        if (tablet) {
            IconButton(onClick = { actions.onStep(true) }, modifier = Modifier.testTag(CalendarTags.NEXT)) {
                Icon(CalendarIcons.ChevronRight, contentDescription = nextLabel)
            }
        }
        TextButton(onClick = actions.onToday, modifier = Modifier.testTag(CalendarTags.TODAY)) { Text(stringResource(R.string.calendar_today)) }
        if (state.permissions.write) {
            IconButton(onClick = { actions.onNew(null, null) }, modifier = Modifier.testTag(CalendarTags.NEW)) {
                Icon(LiaisonIcons.Add, contentDescription = stringResource(R.string.calendar_newEvent))
            }
        }
        // Settings (and on a phone previous / next month; the strip swipes by week) in the
        // bar's menu, as Apple Calendar keeps them.
        Box {
            IconButton(onClick = { menu = true }, modifier = Modifier.testTag(CalendarTags.ACTIONS)) {
                Icon(CalendarIcons.MoreVert, contentDescription = stringResource(R.string.native_calendar_actions))
            }
            LiaisonDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                if (!tablet) {
                    DropdownMenuItem(
                        text = { Text(previousLabel) },
                        leadingIcon = { Icon(CalendarIcons.ChevronLeft, contentDescription = null) },
                        onClick = {
                            menu = false
                            actions.onStep(false)
                        },
                        modifier = Modifier.testTag(CalendarTags.PREV),
                    )
                    DropdownMenuItem(
                        text = { Text(nextLabel) },
                        leadingIcon = { Icon(CalendarIcons.ChevronRight, contentDescription = null) },
                        onClick = {
                            menu = false
                            actions.onStep(true)
                        },
                        modifier = Modifier.testTag(CalendarTags.NEXT),
                    )
                }
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.native_calendar_calendars)) },
                    leadingIcon = { Icon(CalendarIcons.Tune, contentDescription = null) },
                    onClick = {
                        menu = false
                        actions.onSettings()
                    },
                    modifier = Modifier.testTag(CalendarTags.SETTINGS),
                )
            }
        }
    }
    if (tablet) {
        val views = listOf(CalendarView.MONTH, CalendarView.WEEK, CalendarView.DAY)
        val current = state.view.takeIf { it != CalendarView.AGENDA } ?: CalendarView.MONTH
        SingleChoiceSegmentedButtonRow(Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
            views.forEachIndexed { i, v ->
                SegmentedButton(
                    selected = current == v,
                    onClick = { actions.onView(v) },
                    shape = SegmentedButtonDefaults.itemShape(i, views.size),
                    modifier = Modifier.testTag(CalendarTags.view(v)),
                ) {
                    Text(
                        stringResource(
                            when (v) {
                                CalendarView.WEEK -> R.string.native_calendar_viewWeek
                                CalendarView.DAY -> R.string.native_calendar_viewDay
                                else -> R.string.native_calendar_viewMonth
                            },
                        ),
                    )
                }
            }
        }
    }
}

/** The calendar's own states, above whatever is shown. */
@Composable
private fun States(state: CalendarState, actions: CalendarActions) {
    val line = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)
    when {
        state.accountsError != null -> Text(
            stringResource(R.string.calendar_accountsLoadFailed, state.accountsError),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = line.testTag(CalendarTags.ACCOUNTS_FAILED),
        )
        state.noAccount -> EmptyState(
            stringResource(R.string.calendar_noCalendarsYet),
            actionLabel = stringResource(R.string.calendar_connectCta),
            onAction = actions.onConnect,
            testTag = CalendarTags.NO_ACCOUNT,
        )
    }
    for (account in state.failedAccounts) {
        Row(line.testTag(CalendarTags.accountFailed(account.id)), verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (account.needsReconnect) stringResource(R.string.calendar_reauthRequired) else stringResource(R.string.calendar_importFailed, account.identifier),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f),
            )
            if (account.needsReconnect) {
                TextButton(onClick = actions.onConnect, modifier = Modifier.testTag(CalendarTags.accountFailed(account.id) + ".reconnect")) { Text(stringResource(R.string.native_calendar_reconnect)) }
            } else {
                TextButton(onClick = { actions.onRetryImport(account.id) }, modifier = Modifier.testTag(CalendarTags.accountFailed(account.id) + ".retry")) { Text(stringResource(R.string.calendar_retryImport)) }
            }
        }
    }
    if (state.importing) {
        Text(stringResource(R.string.calendar_importInProgress), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = line.testTag(CalendarTags.IMPORTING))
    }
    if (state.noneSelected) {
        Row(line.testTag(CalendarTags.NONE_SELECTED), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.calendar_noCalendarSelected), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
            TextButton(onClick = actions.onSettings, modifier = Modifier.testTag(CalendarTags.NONE_SELECTED + ".open")) { Text(stringResource(R.string.calendar_openSettings)) }
        }
    }
    if (state.failed) {
        Row(line.testTag(CalendarTags.LOAD_FAILED), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.calendar_eventsLoadFailed), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
            TextButton(onClick = actions.onRetry, modifier = Modifier.testTag(CalendarTags.RETRY)) { Text(stringResource(R.string.calendar_retry)) }
        }
    }
}

/** The phone agenda: a week strip (tap a day to jump to it), then the days that hold something. */
@Composable
private fun Agenda(state: CalendarState, zone: String, nowMs: Long, actions: CalendarActions) {
    val locale = calendarLocale()
    val today = TimeZones.dateOf(nowMs, zone)
    val days = remember(state.occurrences, zone) { CalendarViews.agenda(state.occurrences, zone) }
    val monthDays = days.filter { it.date.year == state.focus.year && it.date.month == state.focus.month }
    val list = rememberLazyListState()
    Column(Modifier.fillMaxSize()) {
        WeekStrip(state.focus, today, locale, actions.onFocus)
        when {
            state.rows == null && state.failed -> ErrorState(stringResource(R.string.calendar_eventsLoadFailed), onRetry = actions.onRetry, testTag = CalendarTags.LOAD_FAILED + ".full")
            state.rows == null -> Box(Modifier.fillMaxSize())
            monthDays.isEmpty() && !state.failed && !state.noAccount -> EmptyState(stringResource(R.string.kernel_calendarAgendaEmpty), testTag = CalendarTags.EMPTY)
            else -> {
                // The index of each day header: the list opens at the focused day (or the next that holds something).
                val headerIndex = remember(monthDays) {
                    var i = 0
                    monthDays.associate { d -> d.date to i.also { i += 1 + d.occurrences.size } }
                }
                LaunchedEffect(state.focus, headerIndex) {
                    val target = monthDays.firstOrNull { it.date >= state.focus } ?: monthDays.lastOrNull()
                    target?.let { headerIndex[it.date] }?.let { list.scrollToItem(it) }
                }
                LazyColumn(Modifier.fillMaxSize().testTag(CalendarTags.AGENDA), state = list) {
                    for (day in monthDays) {
                        item(key = "h-${day.date.iso}") {
                            Text(
                                dayLabel(day.date, locale),
                                style = MaterialTheme.typography.titleSmall,
                                color = if (day.date == today) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 4.dp).semantics { heading() }.testTag(CalendarTags.day(day.date)),
                            )
                        }
                        items(day.occurrences, key = { "o-${day.date.iso}-${it.key}" }) { o -> AgendaRow(o, state.colors[o.calendarId], zone) { actions.onOpen(o) } }
                    }
                }
            }
        }
    }
}

/**
 * The week strip on a bar surface (Apple Calendar's): today an accent-filled circle, the
 * selected day outlined; a tap jumps the agenda to that day, a horizontal swipe moves a week.
 */
@Composable
private fun WeekStrip(focus: CivilDate, today: CivilDate, locale: java.util.Locale, onFocus: (CivilDate) -> Unit) {
    val week = CalendarViews.weekOf(focus)
    val swipe = with(LocalDensity.current) { 48.dp.toPx() }
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainer)) {
        Row(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 6.dp)
                .pointerInput(focus) {
                    var dx = 0f
                    detectHorizontalDragGestures(
                        onDragStart = { dx = 0f },
                        onHorizontalDrag = { change, amount ->
                            change.consume()
                            dx += amount
                        },
                        onDragEnd = { if (abs(dx) > swipe) onFocus(focus.plusDays(if (dx < 0) 7L else -7L)) },
                    )
                }
                .testTag(CalendarTags.STRIP),
        ) {
            for (d in week) {
                val selected = d == focus
                val isToday = d == today
                val accent = MaterialTheme.colorScheme.primary
                val description = dayLabel(d, locale)
                Column(
                    Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .selectable(selected = selected, role = Role.Tab, onClick = { onFocus(d) })
                        .semantics(mergeDescendants = true) { contentDescription = description }
                        .padding(vertical = 2.dp)
                        .testTag(CalendarTags.strip(d)),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        weekdayNarrow(d, locale),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.clearAndSetSemantics {},
                    )
                    Box(
                        Modifier
                            .defaultMinSize(minWidth = 36.dp, minHeight = 36.dp)
                            .then(
                                when {
                                    isToday -> Modifier.background(accent, CircleShape)
                                    selected -> Modifier.border(1.5.dp, accent, CircleShape)
                                    else -> Modifier
                                },
                            )
                            .then(if (isToday && selected) Modifier.border(2.dp, MaterialTheme.colorScheme.onPrimary, CircleShape) else Modifier)
                            .padding(horizontal = 6.dp, vertical = 4.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            d.day.toString(),
                            style = MaterialTheme.typography.bodyLarge.copy(fontFeatureSettings = "tnum"),
                            fontWeight = if (isToday || selected) FontWeight.SemiBold else FontWeight.Normal,
                            color = when {
                                isToday -> MaterialTheme.colorScheme.onPrimary
                                selected -> accent
                                else -> MaterialTheme.colorScheme.onSurface
                            },
                            modifier = Modifier.clearAndSetSemantics {},
                        )
                    }
                }
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

/**
 * One occurrence (Apple Calendar's list row): a 4 dp bar in its calendar's colour, the time
 * column (start over end, tabular digits), the title. At large font scales the time goes
 * over the title so neither is squeezed.
 */
@Composable
private fun AgendaRow(o: Occurrence, color: String?, zone: String, onClick: () -> Unit) {
    val title = o.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.calendar_untitledEvent)
    val (start, end) = occurrenceTimes(o, zone)
    val stacked = LocalDensity.current.fontScale >= STACK_FONT_SCALE
    val times: @Composable () -> Unit = {
        Column(if (stacked) Modifier else Modifier.widthIn(min = 64.dp)) {
            Text(start, style = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum"), color = MaterialTheme.colorScheme.onSurface)
            if (end != null) Text(end, style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"), color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    val titleText: @Composable (Modifier) -> Unit = { m ->
        Text(title, style = MaterialTheme.typography.bodyLarge, textDecoration = if (o.declined) TextDecoration.LineThrough else null, modifier = m)
    }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .height(IntrinsicSize.Min)
            .alpha(if (o.declined) 0.6f else 1f)
            .testTag(CalendarTags.occurrence(o)),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.width(4.dp).fillMaxHeight().background(calendarColor(color, MaterialTheme.colorScheme.primary), RoundedCornerShape(2.dp)))
        if (stacked) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                times()
                titleText(Modifier)
            }
        } else {
            times()
            titleText(Modifier.weight(1f))
        }
    }
}

private const val STACK_FONT_SCALE = 1.5f

/** The tablet month grid: day number, a few titles and "+N more"; a day opens its day view. */
@Composable
private fun MonthGrid(state: CalendarState, zone: String, nowMs: Long, actions: CalendarActions) {
    val locale = calendarLocale()
    val today = TimeZones.dateOf(nowMs, zone)
    val weeks = remember(state.focus.firstOfMonth) { CalendarViews.monthGrid(state.focus.firstOfMonth) }
    if (state.rows == null && state.failed) {
        ErrorState(stringResource(R.string.calendar_eventsLoadFailed), onRetry = actions.onRetry, testTag = CalendarTags.LOAD_FAILED + ".full")
        return
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).testTag(CalendarTags.MONTH_GRID)) {
        Row(Modifier.fillMaxWidth()) {
            for (d in weeks.first()) Text(weekdayShort(d, locale), style = MaterialTheme.typography.labelMedium, modifier = Modifier.weight(1f).padding(4.dp))
        }
        for (week in weeks) {
            Row(Modifier.fillMaxWidth().heightIn(min = 112.dp)) {
                for (d in week) {
                    val onDay = CalendarViews.onDay(state.occurrences, d, zone)
                    val inMonth = d.month == state.focus.month
                    Column(
                        Modifier.weight(1f).heightIn(min = 112.dp).border(0.5.dp, MaterialTheme.colorScheme.outlineVariant)
                            .clickable { actions.onFocus(d); actions.onView(CalendarView.DAY) }
                            .padding(4.dp).alpha(if (inMonth) 1f else 0.5f).testTag(CalendarTags.day(d)),
                    ) {
                        Text(
                            d.day.toString(),
                            style = MaterialTheme.typography.labelLarge,
                            color = if (d == today) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                            fontWeight = if (d == today) FontWeight.Bold else FontWeight.Normal,
                        )
                        for (o in onDay.take(MONTH_ROWS)) {
                            Text(
                                (if (o.allDay) "" else occurrenceTime(o, zone) + " ") + (o.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.calendar_untitledEvent)),
                                style = MaterialTheme.typography.labelSmall,
                                textDecoration = if (o.declined) TextDecoration.LineThrough else null,
                                modifier = Modifier.fillMaxWidth().padding(vertical = 1.dp)
                                    .background(calendarColor(state.colors[o.calendarId], MaterialTheme.colorScheme.primary).copy(alpha = 0.18f), RoundedCornerShape(4.dp))
                                    .clickable { actions.onOpen(o) }.padding(horizontal = 4.dp).testTag(CalendarTags.occurrence(o)),
                            )
                        }
                        if (onDay.size > MONTH_ROWS) {
                            Text(stringResource(R.string.calendar_moreEvents, onDay.size - MONTH_ROWS), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                        }
                    }
                }
            }
        }
    }
}

private const val MONTH_ROWS = 3
private val HOUR_HEIGHT: Dp = 56.dp
private const val SNAP_MINUTES = 15

/**
 * The tablet week / day time grid: the all-day lane, hour lines, the now line, blocks
 * placed by wall clock; tap an empty slot to create there; long-press and drag a block to
 * move it (its bottom edge to resize). A recurring event asks which occurrences first; one
 * the person cannot edit is not draggable.
 */
@Composable
private fun TimeGrid(state: CalendarState, days: List<CivilDate>, zone: String, nowMs: Long, actions: CalendarActions) {
    val locale = calendarLocale()
    val density = LocalDensity.current
    val hourPx = with(density) { HOUR_HEIGHT.toPx() }
    val scroll = rememberScrollState()
    LaunchedEffect(Unit) { scroll.scrollTo((hourPx * 8).roundToInt()) }
    var asking by remember { mutableStateOf<PendingMove?>(null) }
    val today = TimeZones.dateOf(nowMs, zone)
    Column(Modifier.fillMaxSize().testTag(CalendarTags.TIME_GRID)) {
        Row(Modifier.fillMaxWidth()) {
            Spacer(Modifier.width(72.dp))
            for (d in days) {
                Column(Modifier.weight(1f).padding(2.dp).clickable { actions.onFocus(d); actions.onView(CalendarView.DAY) }.testTag(CalendarTags.day(d) + ".header")) {
                    Text(shortDayLabel(d, locale), style = MaterialTheme.typography.labelMedium, color = if (d == today) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
                    for (o in CalendarViews.onDay(state.occurrences, d, zone).filter { it.spansDays(zone) }) {
                        Text(
                            o.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.calendar_untitledEvent),
                            style = MaterialTheme.typography.labelSmall,
                            modifier = Modifier.fillMaxWidth().padding(vertical = 1.dp)
                                .background(calendarColor(state.colors[o.calendarId], MaterialTheme.colorScheme.primary).copy(alpha = 0.25f), RoundedCornerShape(4.dp))
                                .clickable { actions.onOpen(o) }.padding(horizontal = 4.dp).testTag(CalendarTags.occurrence(o) + "." + d.iso),
                        )
                    }
                }
            }
        }
        HorizontalDivider()
        Row(Modifier.fillMaxSize().verticalScroll(scroll)) {
            Column(Modifier.width(72.dp)) {
                for (h in 0 until 24) {
                    Box(Modifier.height(HOUR_HEIGHT).padding(end = 4.dp)) {
                        // The label may run taller than its hour at large font sizes: it is never cut.
                        Text(timeLabel(WallTime(2000, 1, 1, h, 0), locale), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.wrapContentHeight(Alignment.Top, unbounded = true))
                    }
                }
            }
            for (d in days) {
                val blocks = CalendarViews.dayColumns(d, state.occurrences, zone)
                Box(
                    Modifier.weight(1f).height(HOUR_HEIGHT * 24).border(0.5.dp, MaterialTheme.colorScheme.outlineVariant)
                        .pointerInput(d, state.permissions.write) {
                            detectTapGestures { pos ->
                                if (!state.permissions.write) return@detectTapGestures
                                val minute = ((pos.y / hourPx) * 60).toInt() / 30 * 30
                                actions.onNew(TimeZones.instantOf(WallTime.of(d, minute / 60, minute % 60), zone), null)
                            }
                        }
                        .testTag(CalendarTags.day(d) + ".grid"),
                ) {
                    for (h in 1 until 24) HorizontalDivider(Modifier.offset(y = HOUR_HEIGHT * h), color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
                    if (d == today) {
                        val m = TimeZones.wallClock(nowMs, zone).minuteOfDay
                        HorizontalDivider(Modifier.offset(y = HOUR_HEIGHT * (m / 60f)), thickness = 2.dp, color = MaterialTheme.colorScheme.primary)
                    }
                    for (b in blocks) {
                        TimeBlock(b, state.colors[b.occurrence.calendarId], zone, hourPx, d, actions) { pending -> asking = pending }
                    }
                }
            }
        }
    }
    asking?.let { p ->
        ScopeDialog(
            title = stringResource(R.string.calendar_scopeMoveTitle),
            scopes = p.scopes,
            onPick = { s ->
                asking = null
                actions.onMove(p.occurrence, p.startMs, p.endMs, s, p.resized)
            },
            onDismiss = { asking = null },
        )
    }
}

private data class PendingMove(val occurrence: Occurrence, val startMs: Long, val endMs: Long, val resized: Boolean, val scopes: List<SeriesScope>)

@Composable
private fun TimeBlock(
    b: sh.liaison.core.calendar.PositionedBlock,
    color: String?,
    zone: String,
    hourPx: Float,
    day: CivilDate,
    actions: CalendarActions,
    ask: (PendingMove) -> Unit,
) {
    val o = b.occurrence
    var dy by remember(o.key) { mutableStateOf(0f) }
    var resize by remember(o.key) { mutableStateOf(0f) }
    val movable = actions.canMove(o)
    val title = o.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.calendar_untitledEvent)
    fun drop(moveMinutes: Int, resizeMinutes: Int) {
        if (moveMinutes == 0 && resizeMinutes == 0) return
        val start = o.startMs + moveMinutes * 60_000L
        val end = o.endMs + (moveMinutes + resizeMinutes) * 60_000L
        if (end <= start) return
        val scopes = actions.moveScopes(o)
        val move = PendingMove(o, start, end, resizeMinutes != 0, scopes)
        if (scopes.isNotEmpty()) ask(move) else actions.onMove(o, start, end, null, move.resized)
    }
    fun snap(px: Float): Int = ((px / hourPx * 60) / SNAP_MINUTES).roundToInt() * SNAP_MINUTES
    androidx.compose.foundation.layout.BoxWithConstraints(Modifier.fillMaxSize()) {
        val colWidth = maxWidth / b.columns
        Column(
            Modifier
                .offset(x = colWidth * b.column, y = HOUR_HEIGHT * (b.startMinute / 60f) + with(LocalDensity.current) { dy.toDp() })
                .width(colWidth)
                .height(HOUR_HEIGHT * ((b.endMinute - b.startMinute) / 60f) + with(LocalDensity.current) { resize.toDp() })
                .padding(1.dp)
                .background(calendarColor(color, MaterialTheme.colorScheme.primary).copy(alpha = 0.3f), RoundedCornerShape(4.dp))
                .clickable { actions.onOpen(o) }
                .then(
                    if (movable) {
                        Modifier.pointerInput(o.key) {
                            detectDragGesturesAfterLongPress(
                                onDrag = { change, amount ->
                                    change.consume()
                                    dy += amount.y
                                },
                                onDragEnd = {
                                    val minutes = snap(dy)
                                    dy = 0f
                                    drop(minutes, 0)
                                },
                                onDragCancel = { dy = 0f },
                            )
                        }
                    } else {
                        Modifier
                    },
                )
                .padding(horizontal = 4.dp)
                .semantics { contentDescription = title }
                .testTag(CalendarTags.occurrence(o) + "." + day.iso),
        ) {
            // A short block keeps its title whole (drawn past the block, never cut); its time shows when there is room.
            Text(title, style = MaterialTheme.typography.labelSmall, textDecoration = if (o.declined) TextDecoration.LineThrough else null, modifier = Modifier.wrapContentHeight(Alignment.Top, unbounded = true))
            if (!o.allDay && b.endMinute - b.startMinute >= 60) Text(occurrenceTime(o, zone), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.wrapContentHeight(Alignment.Top, unbounded = true))
            if (movable) {
                Spacer(Modifier.weight(1f))
                Box(
                    Modifier.fillMaxWidth().height(12.dp).pointerInput(o.key + "resize") {
                        detectDragGesturesAfterLongPress(
                            onDrag = { change, amount ->
                                change.consume()
                                resize += amount.y
                            },
                            onDragEnd = {
                                val minutes = snap(resize)
                                resize = 0f
                                drop(0, minutes)
                            },
                            onDragCancel = { resize = 0f },
                        )
                    },
                )
            }
        }
    }
}

/**
 * "Which occurrences?" for a recurring meeting: one row per scope, a trivial choice (Cancel
 * closes). [above]: what is chosen with it (a delete's "Email the guests"), shown first.
 */
@Composable
fun ScopeDialog(title: String, scopes: List<SeriesScope>, onPick: (SeriesScope) -> Unit, onDismiss: () -> Unit, above: (@Composable () -> Unit)? = null) {
    LiaisonAlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss, modifier = Modifier.testTag(CalendarTags.SCOPE_DIALOG + ".cancel")) { Text(stringResource(R.string.calendar_cancel)) } },
        title = { Text(title) },
        text = {
            Column(Modifier.testTag(CalendarTags.SCOPE_DIALOG)) {
                above?.invoke()
                for (s in scopes) {
                    TextButton(onClick = { onPick(s) }, modifier = Modifier.fillMaxWidth().testTag(CalendarTags.scope(s))) {
                        Text(scopeLabel(s), modifier = Modifier.fillMaxWidth())
                    }
                }
            }
        },
    )
}
