// SPDX-License-Identifier: FSL-1.1-ALv2
package sh.liaison.core.calendar

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull

/** The editor's form, its validation and payload, and the recurring-meeting scopes. */
class EventEditingTest {
    private val paris = "Europe/Paris"
    private fun ms(iso: String) = TimeZones.parseInstant(iso)!!

    @Test
    fun aTimedFormSendsInstantsInTheDevicesZone() {
        val f = EventForm.blank(emptyList(), paris, nowMs = ms("2026-03-29T07:10:00Z"))
        // 09:10 CEST: the next half hour is 09:30 local.
        assertEquals(WallTime(2026, 3, 29, 9, 30), f.start)
        val titled = f.copy(title = "Plan")
        assertEquals(EventTimes("2026-03-29T07:30:00.000Z", "2026-03-29T08:00:00.000Z", false), titled.times())
        assertEquals(EventFormError.TITLE_REQUIRED, f.validate())
        assertEquals(EventFormError.END_BEFORE_START, titled.copy(end = titled.start).validate())
        assertNull(titled.validate())
        // Moving the start keeps the length.
        assertEquals(WallTime(2026, 3, 29, 15, 30), titled.withStart(WallTime(2026, 3, 29, 15, 0)).end)
    }

    @Test
    fun allDayIsDatesWithAnExclusiveEnd() {
        val event = CalendarEvent(eventId = "e", calendarId = "c", title = "Trip", allDay = true, start = CalendarPoint(date = "2026-03-27"), end = CalendarPoint(date = "2026-03-30"))
        val f = EventForm.of(event, "America/Los_Angeles")
        assertEquals(CivilDate(2026, 3, 27) to CivilDate(2026, 3, 29), f.startDate to f.endDate)
        assertEquals(EventTimes("2026-03-27", "2026-03-30", true), f.times())
        val timed = f.withAllDay(false)
        assertEquals(CivilDate(2026, 3, 27), timed.start.date)
        assertEquals(timed.copy(allDay = true, startDate = CivilDate(2026, 3, 27), endDate = CivilDate(2026, 3, 27)), timed.withAllDay(true))
    }

    @Test
    fun aSeriesScopeSendsTheOccurrence() {
        val master = CalendarEvent(eventId = "s", calendarId = "c", title = "Standup", start = CalendarPoint(dateTime = "2026-03-23T08:00:00Z", timeZone = paris), end = CalendarPoint(dateTime = "2026-03-23T08:15:00Z", timeZone = paris), recurrence = listOf("RRULE:FREQ=DAILY"))
        val at = CalendarPoint(dateTime = "2026-03-30T07:00:00.000Z")
        val ctx = assertIs<SeriesContext.Master>(SeriesContext.of(master, at))
        assertEquals(ScopeTarget("s", SeriesScope.OCCURRENCE, "2026-03-30T07:00:00.000Z"), SeriesEdit.scopeTarget(master, ctx, SeriesScope.OCCURRENCE))
        assertEquals(ScopeTarget("s", SeriesScope.SERIES, null), SeriesEdit.scopeTarget(master, ctx, SeriesScope.SERIES))
        assertEquals("2026-03-30T07:15:00.000Z", SeriesEdit.occurrenceView(master, at).end?.dateTime)
        // The whole series moves its first occurrence by what the form moved the shown one (+1 h).
        val moved = SeriesEdit.seriesTimes(master, at, EventTimes("2026-03-30T08:00:00.000Z", "2026-03-30T08:15:00.000Z", false))
        assertEquals(EventTimes("2026-03-23T09:00:00.000Z", "2026-03-23T09:15:00.000Z", false), moved)
        assertNull(SeriesEdit.seriesTimes(master, at, EventTimes("2026-03-30T07:00:00.000Z", "2026-03-30T07:15:00.000Z", false)))
        assertEquals(SeriesContext.Exception, SeriesContext.of(master.copy(recurringEventId = "g", recurrence = null), null))
        assertNull(SeriesContext.of(master.copy(recurrence = null), null))
        assertEquals("2026-11-16", SeriesEdit.occurrenceStartParam(CalendarPoint(date = "2026-11-16")))
    }

    @Test
    fun attendeesAreAddressesOnly() {
        assertEquals(listOf("a@x.io", "B@y.io") to null, Attendees.add(listOf("a@x.io"), "B@y.io; A@X.io"))
        assertEquals(listOf("a@x.io") to "nope", Attendees.add(listOf("a@x.io"), "c@z.io, nope"))
    }

    @Test
    fun guestsAreTheOrganizersToEdit() {
        val invited = CalendarEvent(eventId = "e", attendees = listOf(CalendarAttendee("o@x.io", organizer = true), CalendarAttendee("me@x.io", self = true)))
        assertEquals(false, invited.guestsEditable)
        assertEquals("me@x.io", invited.ownInvite?.email)
        val mine = CalendarEvent(eventId = "e", attendees = listOf(CalendarAttendee("me@x.io", self = true, organizer = true), CalendarAttendee("g@x.io")))
        assertEquals(true, mine.guestsEditable)
        assertNull(mine.ownInvite)
    }

    // A weekly Monday 09:00 (Paris) series since January; its 2 March occurrence was moved to 10:00 once.
    private val weekly = CalendarEvent(eventId = "s", googleEventId = "gs", calendarId = "c", title = "Review", start = CalendarPoint(dateTime = "2026-01-05T08:00:00Z", timeZone = paris), end = CalendarPoint(dateTime = "2026-01-05T09:00:00Z", timeZone = paris), recurrence = listOf("RRULE:FREQ=WEEKLY"))
    private val changed = CalendarEvent(eventId = "x", calendarId = "c", title = "Review", recurringEventId = "gs", originalStartTime = CalendarPoint(dateTime = "2026-03-02T08:00:00Z"), start = CalendarPoint(dateTime = "2026-03-02T09:00:00Z", timeZone = paris), end = CalendarPoint(dateTime = "2026-03-02T10:00:00Z", timeZone = paris))
    private val changedTimes = EventTimes("2026-03-02T09:00:00.000Z", "2026-03-02T10:00:00.000Z", false)

    @Test
    fun allEventsFromAChangedOccurrenceNeverSendsItsTimesAsTheSeriesStart() {
        // The editor: only the title changed, All events: no times (the series keeps its own).
        assertNull(SeriesEdit.saveTimes(changed, SeriesContext.Exception, SeriesScope.SERIES, changedTimes))
        assertEquals(changedTimes, SeriesEdit.saveTimes(changed, SeriesContext.Exception, SeriesScope.OCCURRENCE, changedTimes))
        assertEquals(changedTimes, SeriesEdit.saveTimes(changed, null, null, changedTimes))
        // From the series itself, the first occurrence moves by what the form moved (+1 h).
        val at = CalendarPoint(dateTime = "2026-02-02T08:00:00.000Z")
        assertEquals(
            EventTimes("2026-01-05T09:00:00.000Z", "2026-01-05T10:00:00.000Z", false),
            SeriesEdit.saveTimes(weekly, SeriesContext.of(weekly, at), SeriesScope.SERIES, EventTimes("2026-02-02T09:00:00.000Z", "2026-02-02T10:00:00.000Z", false)),
        )
    }

    @Test
    fun draggingAChangedOccurrenceWithAllEventsMovesTheSeriesByTheDrag() {
        val occ = Occurrence("x", "c", "Review", changed.start!!, changed.end!!, false, false, null, false)
        val master = SeriesEdit.masterOf(changed, listOf(changed, weekly))
        assertEquals(weekly, master)
        // One hour later, All events: the series' first occurrence (5 Jan) moves one hour too.
        val later = SeriesEdit.movedTimes(changed, occ, ms("2026-03-02T10:00:00Z"), ms("2026-03-02T11:00:00Z"), SeriesScope.SERIES, master)
        assertEquals(EventTimes("2026-01-05T09:00:00.000Z", "2026-01-05T10:00:00.000Z", false), later)
        // Without the series row nothing is sent, and the drag does not offer All events.
        assertNull(SeriesEdit.movedTimes(changed, occ, ms("2026-03-02T10:00:00Z"), ms("2026-03-02T11:00:00Z"), SeriesScope.SERIES, null))
        assertEquals(listOf(SeriesScope.OCCURRENCE, SeriesScope.FOLLOWING), SeriesEdit.moveScopes(changed, null))
        assertEquals(SeriesScope.entries.toList(), SeriesEdit.moveScopes(changed, master))
        assertEquals(SeriesScope.entries.toList(), SeriesEdit.moveScopes(weekly, null))
        assertEquals(emptyList(), SeriesEdit.moveScopes(changed.copy(recurringEventId = null), null))
        // This event only: the occurrence's own new times.
        assertEquals(EventTimes("2026-03-02T10:00:00.000Z", "2026-03-02T11:00:00.000Z", false), SeriesEdit.movedTimes(changed, occ, ms("2026-03-02T10:00:00Z"), ms("2026-03-02T11:00:00Z"), SeriesScope.OCCURRENCE, master))
        // A series not on Google yet: its exceptions name its uuid without dashes.
        val local = weekly.copy(eventId = "0a1b-2c", googleEventId = null)
        assertEquals(local, SeriesEdit.masterOf(changed.copy(recurringEventId = "0a1b2c"), listOf(local)))
    }

    @Test
    fun guestsAreEmailedOnlyWhenTheGuestListChanged() {
        val guests = listOf("a@x.io")
        assertEquals(false, GuestUpdates.initial(attendeesChanged = false, attendees = guests))
        assertEquals(true, GuestUpdates.initial(attendeesChanged = true, attendees = guests))
        assertEquals(false, GuestUpdates.initial(attendeesChanged = true, attendees = emptyList()))
        assertEquals(true, GuestUpdates.notify(true, attendeesChanged = false, attendees = guests))
        assertEquals(false, GuestUpdates.notify(false, attendeesChanged = true, attendees = guests))
        assertEquals(false, GuestUpdates.notify(true, attendeesChanged = false, attendees = emptyList()))
    }

    @Test
    fun aSeriesRuleIsWrittenInItsOwnZone() {
        assertEquals(paris, SeriesEdit.ruleZone(weekly, "UTC"))
        assertEquals("Asia/Tokyo", SeriesEdit.ruleZone(weekly.copy(start = CalendarPoint(dateTime = "2026-01-05T08:00:00Z")), "Asia/Tokyo"))
        assertEquals("Asia/Tokyo", SeriesEdit.ruleZone(null, "Asia/Tokyo"))
    }
}
