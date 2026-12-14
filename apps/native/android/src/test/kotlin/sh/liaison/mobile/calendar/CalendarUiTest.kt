// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.mobile.calendar

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import sh.liaison.core.calendar.CalendarPermissions
import sh.liaison.core.calendar.CivilDate
import sh.liaison.core.calendar.RsvpResponse
import sh.liaison.core.calendar.SeriesScope
import sh.liaison.mobile.designsystem.LiaisonTheme

/** The calendar screens' taps: open an occurrence, jump to a day, answer an invitation, the series scope. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36], qualifiers = "w400dp-h860dp-xhdpi")
class CalendarUiTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun tappingAnOccurrenceOpensItAtItsStartAndTheStripFocusesADay() {
        val opened = mutableListOf<String>()
        val focused = mutableListOf<CivilDate>()
        val state = CalendarSamples.state()
        val review = state.occurrences.first { it.eventId == "e1" }
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CalendarScreen(state, CalendarSamples.ZONE, tablet = false, offline = false, nowMs = CalendarSamples.NOW, actions = CalendarActions(
                    onBack = {}, onOpen = { opened += it.linkId }, onNew = { _, _ -> }, onFocus = { focused += it }, onStep = {}, onToday = {}, onView = {},
                    onRetry = {}, onRetryImport = {}, onConnect = {}, onSettings = {}, onMove = { _, _, _, _, _ -> }, canMove = { true }, moveScopes = { emptyList() },
                    onDismissNotice = {},
                ))
            }
        }
        compose.onNodeWithTag(CalendarTags.occurrence(review)).performScrollTo().performClick()
        assertEquals(listOf("e1"), opened)
        compose.onNodeWithTag(CalendarTags.strip(CivilDate(2026, 3, 26))).performClick()
        assertEquals(listOf(CivilDate(2026, 3, 26)), focused)
        // A series' occurrence opens with its original start in the link.
        val standup = state.occurrences.first { it.eventId == "s1" && it.startMs > CalendarSamples.NOW }
        compose.onNodeWithTag(CalendarTags.occurrence(standup)).performScrollTo().performClick()
        assertEquals("s1~20260330T070000Z", opened.last())
    }

    @Test
    fun anInvitationToASeriesAsksWhichOccurrences() {
        val answers = mutableListOf<Pair<RsvpResponse, SeriesScope?>>()
        val row = CalendarSamples.REVIEW.copy(recurrence = listOf("RRULE:FREQ=WEEKLY"))
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                EventScreen(
                    EventState(event = row, row = row, occurrence = row.start, loading = false),
                    CalendarSamples.CALENDARS, CalendarPermissions(true, true), CalendarSamples.ZONE, offline = false,
                    actions = EventActions(onBack = {}, onEdit = {}, onRespond = { r, s -> answers += r to s }, onDelete = { _, _ -> }, onJoin = {}, onRetry = {}, onDismissNotice = {}),
                )
            }
        }
        compose.onNodeWithTag(CalendarTags.rsvp("accepted")).performScrollTo().performClick()
        compose.onNodeWithTag(CalendarTags.SCOPE_DIALOG).assertIsDisplayed()
        compose.onNodeWithTag(CalendarTags.scope(SeriesScope.OCCURRENCE)).performClick()
        assertEquals(listOf(RsvpResponse.ACCEPTED to SeriesScope.OCCURRENCE), answers)
    }

    @Test
    fun aRecurringDeleteOffersToEmailTheGuestsOffUntilTicked() {
        val deletes = mutableListOf<Pair<SeriesScope?, Boolean>>()
        val row = CalendarSamples.REVIEW.copy(recurrence = listOf("RRULE:FREQ=WEEKLY"))
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                EventScreen(
                    EventState(event = row, row = row, occurrence = row.start, loading = false),
                    CalendarSamples.CALENDARS, CalendarPermissions(true, true), CalendarSamples.ZONE, offline = false,
                    actions = EventActions(onBack = {}, onEdit = {}, onRespond = { _, _ -> }, onDelete = { s, n -> deletes += s to n }, onJoin = {}, onRetry = {}, onDismissNotice = {}),
                )
            }
        }
        compose.onNodeWithTag(CalendarTags.EVENT_DELETE).performClick()
        compose.onNodeWithTag(CalendarTags.SCOPE_DIALOG).assertIsDisplayed()
        compose.onNodeWithTag(CalendarTags.DELETE_NOTIFY).assertIsOff()
        compose.onNodeWithTag(CalendarTags.scope(SeriesScope.OCCURRENCE)).performClick()
        compose.onNodeWithTag(CalendarTags.EVENT_DELETE).performClick()
        compose.onNodeWithTag(CalendarTags.DELETE_NOTIFY).performClick()
        compose.onNodeWithTag(CalendarTags.scope(SeriesScope.SERIES)).performClick()
        assertEquals(listOf(SeriesScope.OCCURRENCE to false, SeriesScope.SERIES to true), deletes)
    }

    @Test
    fun aFailedLoadOffersRetryNotNothingScheduled() {
        var retried = 0
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CalendarScreen(CalendarSamples.state().copy(rows = null, occurrences = emptyList(), failed = true), CalendarSamples.ZONE, tablet = false, offline = false, nowMs = CalendarSamples.NOW, actions = CalendarActions(
                    onBack = {}, onOpen = {}, onNew = { _, _ -> }, onFocus = {}, onStep = {}, onToday = {}, onView = {},
                    onRetry = { retried++ }, onRetryImport = {}, onConnect = {}, onSettings = {}, onMove = { _, _, _, _, _ -> }, canMove = { true }, moveScopes = { emptyList() },
                    onDismissNotice = {},
                ))
            }
        }
        compose.onNodeWithTag(CalendarTags.EMPTY).assertDoesNotExistCompat()
        compose.onNodeWithTag(CalendarTags.RETRY).performClick()
        assertEquals(1, retried)
    }

    /** d35 #11: no floating previous / settings / next bar; they sit in the top bar's menu. */
    @Test
    fun previousNextAndSettingsAreInTheTopBarMenu() {
        val steps = mutableListOf<Boolean>()
        var settings = 0
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CalendarScreen(CalendarSamples.state(), CalendarSamples.ZONE, tablet = false, offline = false, nowMs = CalendarSamples.NOW, actions = CalendarActions(
                    onBack = {}, onOpen = {}, onNew = { _, _ -> }, onFocus = {}, onStep = { steps += it }, onToday = {}, onView = {},
                    onRetry = {}, onRetryImport = {}, onConnect = {}, onSettings = { settings++ }, onMove = { _, _, _, _, _ -> }, canMove = { true }, moveScopes = { emptyList() },
                    onDismissNotice = {},
                ))
            }
        }
        compose.onNodeWithTag(CalendarTags.PREV).assertDoesNotExistCompat()
        compose.onNodeWithTag(CalendarTags.ACTIONS).performClick()
        compose.onNodeWithTag(CalendarTags.PREV).performClick()
        compose.onNodeWithTag(CalendarTags.ACTIONS).performClick()
        compose.onNodeWithTag(CalendarTags.NEXT).performClick()
        compose.onNodeWithTag(CalendarTags.ACTIONS).performClick()
        compose.onNodeWithTag(CalendarTags.SETTINGS).performClick()
        assertEquals(listOf(false, true), steps)
        assertEquals(1, settings)
    }

    /** Swiping the week strip moves the focus a week, as Apple Calendar's strip does. */
    @Test
    fun swipingTheStripMovesAWeek() {
        val focused = mutableListOf<CivilDate>()
        compose.setContent {
            LiaisonTheme(dynamicColor = false) {
                CalendarScreen(CalendarSamples.state(), CalendarSamples.ZONE, tablet = false, offline = false, nowMs = CalendarSamples.NOW, actions = CalendarActions(
                    onBack = {}, onOpen = {}, onNew = { _, _ -> }, onFocus = { focused += it }, onStep = {}, onToday = {}, onView = {},
                    onRetry = {}, onRetryImport = {}, onConnect = {}, onSettings = {}, onMove = { _, _, _, _, _ -> }, canMove = { true }, moveScopes = { emptyList() },
                    onDismissNotice = {},
                ))
            }
        }
        compose.onNodeWithTag(CalendarTags.STRIP).performTouchInput { swipeLeft() }
        compose.onNodeWithTag(CalendarTags.STRIP).performTouchInput { swipeRight() }
        assertEquals(listOf(CivilDate(2026, 4, 3), CivilDate(2026, 3, 20)), focused)
    }

    private fun androidx.compose.ui.test.SemanticsNodeInteraction.assertDoesNotExistCompat() = assertDoesNotExist()
}
