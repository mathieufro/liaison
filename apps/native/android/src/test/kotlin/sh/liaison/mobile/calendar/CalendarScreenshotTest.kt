// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calendar

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import sh.liaison.core.calendar.CalendarAccount
import sh.liaison.core.calendar.CalendarAttendee
import sh.liaison.core.calendar.CalendarClient
import sh.liaison.core.calendar.CalendarEvent
import sh.liaison.core.calendar.CalendarInfo
import sh.liaison.core.calendar.CalendarPermissions
import sh.liaison.core.calendar.CalendarPoint
import sh.liaison.core.calendar.CalendarViews
import sh.liaison.core.calendar.CivilDate
import sh.liaison.core.calendar.EventForm
import sh.liaison.core.calendar.TimeZones
import sh.liaison.mobile.designsystem.KitVariant
import sh.liaison.mobile.designsystem.LiaisonTheme
import sh.liaison.mobile.designsystem.SHOT_TAG
import sh.liaison.mobile.designsystem.assertKitSemantics

/** Sample calendar (test data, not app copy), shaped as the server's rows, in a pinned zone and clock. */
object CalendarSamples {
    const val ZONE = "Europe/Paris"
    val NOW: Long = TimeZones.parseInstant("2026-03-27T10:00:00Z")!!
    val CALENDARS = listOf(
        CalendarInfo("c1", "Work", "#3366ff", "owner", true),
        CalendarInfo("c2", "Team holidays", "#33aa66", "reader", true),
    )
    val ACCOUNTS = listOf(CalendarAccount("a1", "k1", "ada@example.com", status = "active"))
    private val standup = CalendarEvent(
        eventId = "s1", googleEventId = "g1", calendarId = "c1", title = "Standup",
        start = CalendarPoint(dateTime = "2026-03-23T08:00:00.000Z", timeZone = ZONE), end = CalendarPoint(dateTime = "2026-03-23T08:15:00.000Z", timeZone = ZONE),
        recurrence = listOf("RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"),
    )
    val REVIEW = CalendarEvent(
        eventId = "e1", calendarId = "c1", title = "Design review", location = "Room 2", description = "Walk through the new onboarding.",
        start = CalendarPoint(dateTime = "2026-03-27T13:00:00.000Z", timeZone = "America/New_York"), end = CalendarPoint(dateTime = "2026-03-27T14:00:00.000Z", timeZone = "America/New_York"),
        hangoutLink = "https://meet.example.com/abc",
        attendees = listOf(
            CalendarAttendee("lin@example.com", "Lin Park", CalendarAttendee.ACCEPTED, organizer = true),
            CalendarAttendee("ada@example.com", "Ada Lovelace", CalendarAttendee.NEEDS_ACTION, self = true),
            CalendarAttendee("sam@example.com", null, CalendarAttendee.DECLINED),
        ),
    )
    private val offsite = CalendarEvent(eventId = "e2", calendarId = "c2", title = "Offsite", allDay = true, start = CalendarPoint(date = "2026-03-30"), end = CalendarPoint(date = "2026-04-01"))
    private val late = CalendarEvent(eventId = "e3", calendarId = "c1", title = "Release check", start = CalendarPoint(dateTime = "2026-03-29T08:00:00.000Z"), end = CalendarPoint(dateTime = "2026-03-29T09:30:00.000Z"))
    val ROWS = listOf(standup, REVIEW, offsite, late)

    fun state(focus: CivilDate = CivilDate(2026, 3, 27), view: CalendarView = CalendarView.AGENDA): CalendarState {
        val weeks = CalendarViews.monthGrid(focus.firstOfMonth)
        val from = TimeZones.startOfDay(weeks.first().first(), ZONE)
        val to = TimeZones.startOfDay(weeks.last().last().plusDays(1), ZONE)
        return CalendarState(
            focus = focus, view = view, rows = ROWS, occurrences = CalendarViews.expand(ROWS, from, to), loading = false,
            calendars = CALENDARS, accounts = ACCOUNTS, permissions = CalendarPermissions(read = true, write = true),
        )
    }
}

/** A connection to a fake server that answers nothing (the screens under test send nothing). */
internal fun offlineConnection() = sh.liaison.core.server.ServerConnection(
    sh.liaison.mobile.SERVER,
    sh.liaison.core.platform.ClientInfo(sh.liaison.core.platform.ClientPlatform.ANDROID, "2.0.0"),
    sh.liaison.core.platform.InMemorySecureStore(),
    sh.liaison.core.log.NoopLogger,
    sh.liaison.mobile.FakeLiaison().engine,
)

internal fun noActions() = CalendarActions(
    onBack = {}, onOpen = {}, onNew = { _, _ -> }, onFocus = {}, onStep = {}, onToday = {}, onView = {}, onRetry = {}, onRetryImport = {},
    onConnect = {}, onSettings = {}, onMove = { _, _, _, _, _ -> }, canMove = { true }, moveScopes = { emptyList() }, onDismissNotice = {},
)

internal fun noEventActions() = EventActions(onBack = {}, onEdit = {}, onRespond = { _, _ -> }, onDelete = { _, _ -> }, onJoin = {}, onRetry = {}, onDismissNotice = {})

abstract class CalendarShots(private val variant: KitVariant) {
    @get:Rule
    val compose = createComposeRule()

    @Before
    fun setUp() = variant.apply()

    protected fun shot(name: String, mainTag: String, content: @Composable () -> Unit) {
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag(SHOT_TAG)) {
                    Box(Modifier.fillMaxSize()) { content() }
                }
            }
        }
        compose.onNodeWithTag(mainTag).assertIsDisplayed()
        compose.assertKitSemantics()
        compose.onNodeWithTag(SHOT_TAG).captureRoboImage("src/test/screenshots/p4c_${name}_${variant.id}.png")
    }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class CalendarPhoneScreenshotTest(variant: KitVariant) : CalendarShots(variant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @Test
    fun agenda() = shot("agenda", CalendarTags.AGENDA) {
        CalendarScreen(CalendarSamples.state(), CalendarSamples.ZONE, tablet = false, offline = false, nowMs = CalendarSamples.NOW, actions = noActions())
    }

    @Test
    fun agendaEmpty() = shot("agendaEmpty", CalendarTags.EMPTY) {
        CalendarScreen(CalendarSamples.state().copy(rows = emptyList(), occurrences = emptyList()), CalendarSamples.ZONE, tablet = false, offline = false, nowMs = CalendarSamples.NOW, actions = noActions())
    }

    @Test
    fun agendaFailedOffline() = shot("agendaFailed", CalendarTags.LOAD_FAILED) {
        CalendarScreen(CalendarSamples.state().copy(failed = true, accounts = CalendarSamples.ACCOUNTS.map { it.copy(status = "error") }), CalendarSamples.ZONE, tablet = false, offline = true, nowMs = CalendarSamples.NOW, actions = noActions())
    }

    @Test
    fun noAccount() = shot("noAccount", CalendarTags.NO_ACCOUNT) {
        CalendarScreen(CalendarState(focus = CivilDate(2026, 3, 27), rows = emptyList(), loading = false, accounts = emptyList(), calendars = emptyList()), CalendarSamples.ZONE, tablet = false, offline = false, nowMs = CalendarSamples.NOW, actions = noActions())
    }

    @Test
    fun event() = shot("event", CalendarTags.EVENT) {
        EventScreen(EventState(event = CalendarSamples.REVIEW, row = CalendarSamples.REVIEW, loading = false), CalendarSamples.CALENDARS, CalendarPermissions(true, true), CalendarSamples.ZONE, offline = false, actions = noEventActions())
    }

    @Test
    fun eventGone() = shot("eventGone", CalendarTags.EVENT_GONE) {
        EventScreen(EventState(loading = false, gone = true), CalendarSamples.CALENDARS, CalendarPermissions(true, true), CalendarSamples.ZONE, offline = false, actions = noEventActions())
    }

    @Test
    fun edit() = shot("edit", CalendarTags.EDIT) {
        val scope = androidx.compose.runtime.rememberCoroutineScope()
        val model = androidx.compose.runtime.remember {
            val client = CalendarClient(offlineConnection().api)
            EditModel(null, null, EventForm.blank(CalendarSamples.CALENDARS, CalendarSamples.ZONE, CalendarSamples.NOW).copy(title = "Planning"), client, scope, { false }, { CalendarSamples.NOW }, {}).also {
                it.setRepeat(sh.liaison.core.calendar.RepeatRule(sh.liaison.core.calendar.RepeatFreq.WEEKLY, 1, listOf("FR")))
                it.addAttendees("lin@example.com")
            }
        }
        EditEventScreen(model, CalendarSamples.CALENDARS, offline = false, actions = EditActions(onBack = {}, suggest = { emptyList() }, onAllow = {}))
    }
}

@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [36], qualifiers = "w1000dp-h760dp-xhdpi")
class CalendarTabletScreenshotTest(variant: KitVariant) : CalendarShots(variant) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun variants(): List<Array<Any>> = KitVariant.entries.map { arrayOf(it) }
    }

    @Test
    fun month() = shot("month", CalendarTags.MONTH_GRID) {
        CalendarScreen(CalendarSamples.state(view = CalendarView.MONTH), CalendarSamples.ZONE, tablet = true, offline = false, nowMs = CalendarSamples.NOW, actions = noActions())
    }

    @Test
    fun weekAcrossDst() = shot("week", CalendarTags.TIME_GRID) {
        CalendarScreen(CalendarSamples.state(focus = CivilDate(2026, 3, 29), view = CalendarView.WEEK), CalendarSamples.ZONE, tablet = true, offline = false, nowMs = CalendarSamples.NOW, actions = noActions())
    }
}
