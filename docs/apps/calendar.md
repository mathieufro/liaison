---
title: Calendar
description: "Connect Google Calendar, choose which calendars to sync, and view, create and edit events in Liaison or through an agent."
screenshot: "assets/screens/calendar.webp"
screenshotAlt: "The Calendar in month view with a mini month, the team calendar and events such as a team offsite and daily stand-ups."
---

Calendar brings your Google calendars into Liaison. You see your events by day, week or month, create and edit them here, and agents can check your schedule and book meetings for you.

## Connect Google Calendar

1. Open **Settings › Apps › Calendar**, section **Calendar accounts**. From an empty calendar you can also click **Connect Google Calendar**.
2. Click **Connect**. You are sent to Google's consent screen.
3. Approve calendar access. Liaison stores only the tokens Google returns, never your password.
4. Under **Calendars to sync**, tick the calendars to import. Only selected calendars are synced and show events. Your primary calendar and the calendars you can edit start ticked; calendars you can only read (holidays, birthdays, a colleague's calendar) start unticked. Unticking a calendar hides its events at once; Liaison keeps them for 30 days, so ticking it again brings the same events back (links and open event tabs still work) with Google's changes applied. After 30 days they are removed.

Liaison reads your list of calendars again once a day: a calendar you add in Google appears (ticked if you can edit it), a renamed or recoloured one is updated, and one you remove from Google is removed from Liaison with its events.

Calendar uses the workspace's Google OAuth client, shared with Gmail (see [Mail](mail.md#connect-gmail)). Calendar access is a Google-sensitive scope, so the Google app must be an Internal Google Workspace app or a verified External app.

Finding a free time with guests also needs Google's free/busy permission (`calendar.freebusy`). Liaison asks for it only the first time someone uses it, so existing connections keep working and only that person sees Google's consent screen again. A self-hosted server whose Google app is External must list this scope on its consent screen too: `liaison guide google --feature calendar` prints it with the other Calendar scopes.

A calendar admin (`calendar:accounts:admin`) manages org-wide calendar connections that everyone in the organization can see.

If an import fails, the account shows **Retry**. If access was revoked, reconnect the account. Disconnecting deletes the calendars and events imported from that account from Liaison. Your events stay in Google Calendar.

## Import an iCalendar file

You can bring events from another calendar tool as an `.ics` file. Upload the file, then start an import of **Calendar events** (`calendar.event`) with the format `ics` (`POST /api/imports`, which needs `kernel:imports:run`). The import itself needs `calendar:accounts:admin` and `calendar:events:write`.

- The events go into a calendar named **Imported** that belongs to the person who ran the import. Only they can see it: people who join later and others who import do not.
- An imported calendar is never synced with Google: Liaison does not poll it, watch it or push changes from it.
- Time zones, all-day events and recurring events are kept. A changed occurrence of a recurring event becomes its own event.
- Importing the same file again skips the events already there.
- The run appears under **Settings › Organization › Imports**, where you can undo it.

## View your calendar

1. Click **Calendar** in the activity bar.
2. Switch between **Day**, **Week** and **Month**. Use **Today**, **Previous** and **Next** to move around.
3. Your calendars are listed under **My calendars** in the sidebar.

The view keeps itself up to date: an event that changes in Google, or that an agent or a teammate adds, appears in the open week or month without reloading. Weeks you already looked at show at once when you go back to them. If events cannot be loaded, a note under the header says so, with **Retry**.

- Times are shown in your browser's time zone, named above the hour column. To see a second zone beside it (a colleague abroad), pick it under **Second time zone** in the sidebar; Liaison remembers it in this browser. An event whose own zone differs from yours says so in its tab.
- An event with its own colour in Google shows in that colour; the others take their calendar's. A meeting you declined is faded and struck through.
- A day with more all-day events than fit in the band shows **+N more**: click it to open that day.
- An event that crosses midnight but lasts less than a day is drawn in the hours of both days.
- On a phone the calendar is an agenda, one heading per day, and it opens at today.
- The mini month follows the day you are looking at and marks every day that has an event, recurring ones included. "Today" moves on by itself at midnight.

### Keyboard shortcuts

Press **?** to see them. **t** goes to today, **j** and **k** to the next and previous day, week or month, **d**, **w** and **m** switch to the day, week and month views, and **c** opens a new event. **Esc** closes the new event card, and **Del** in an open event asks to delete it. Shortcuts do nothing while you type in a field.

## Create or edit an event

1. Click an empty slot in the **Day** or **Week** view (or a day in **Month**). A small card opens at that spot with the time already chosen.
2. Type a title and press Enter. Pick another **Calendar** or tick **Add a Google Meet video call** first if you need to. On a new event, **Add a Liaison call** makes a Liaison call for the meeting instead ([Schedule a call](chat-calls.md#schedule-a-call)); it shows when your organization can call.
3. For everything else, click **More options**: the event opens in its own tab with **Title**, **Start** and **End** (or **All day**), **Calendar**, **Recurrence** (**Does not repeat**, **Daily**, **Weekly**, **Monthly**, **Yearly**, then **Every** so many days or weeks, the weekdays, and **Ends** **Never**, **On** a date or **After (times)**), **Location**, **Description** and **Attendees**.
4. Click an existing event to open it in its tab. **Save**, **Cancel** and **Delete** sit at the top. **Delete** asks first, and **Undo** in the note that follows puts the event back.

**New event** opens the tab directly, starting at the next half hour. Only calendars you can write to are offered. An all-day event keeps its days when you edit it: the end you see is its last day.

An event with a Meet link shows **Join with Google Meet**.

### Guests and invitations

Type a name or an address under **Attendees**: teammates and contacts are suggested, those whose first name, last name or address starts with what you typed first, and any email address works. Only the organizer can change an event's guest list.

Guests are emailed only when **Send invitations: Google emails the guests** is ticked. It is ticked for you when you add guests; untick it to save without emailing anyone. When you delete an event with guests, **Email the guests that it is cancelled** sends Google's cancellation.

When someone invited you, **Going?** shows **Yes**, **Maybe** and **No**, also on a shared calendar where you are one of the guests. Your answer goes to Google, which tells the organizer. Events you declined show struck through and faded in the calendar.

### Recurring events

Clicking an occurrence of a recurring event opens it at that occurrence. **Save** and **Delete** then ask which occurrences they apply to: **This event**, **This and following events** or **All events**. **This and following events** ends the series before that occurrence and starts a new one with your change, as in Google Calendar. A change to the repeat rule applies to **This and following events** or **All events** only. A repeat rule this editor cannot show (for example "the last Friday of the month") is kept as it is. An **Ends** **On** date includes that whole day in the event's own time zone.

To make a one-off event repeat, open it and choose a **Recurrence**: it becomes a recurring event (**Weekly** starts on its own weekday). One occurrence can be moved or changed even before the series has reached Google, or on a calendar with no Google account: Liaison keeps the change and sends it to Google after the series.

### Find a time with your guests

Once an event has attendees, click **Find a time** in its tab. Liaison lists free times of the event's length over the next week, inside working hours, when you and every guest are free. Click one to set the event's **Start** and **End**.

The first time, the times only count your own calendar, and Liaison asks you to **Allow** it to see your guests' free/busy. Allow takes you to Google's consent screen once; after that your guests' busy times are included. A guest whose calendar Google does not show you is named under the times. For guests who are your teammates, the events Liaison already holds that they attend count as busy too (only the busy times, from calendars you can see), with or without Google's free/busy.

### When the event also changed in Google

Liaison sends only what you changed. If someone edited the event in Google meanwhile (a new description while you moved the time here), both changes are kept. If the same field changed on both sides, the newer change wins: the event then shows a notice naming the field and the value that was replaced, and you get a quiet item on Home.

Times are sent with the calendar's time zone, so a weekly meeting at 09:00 stays at 09:00 when the clocks change. Calendars you can only read (a holidays calendar, a calendar shared with you to view) cannot take new events or edits: Liaison refuses the change instead of keeping an event Google would reject.

## Drag events

- **Create:** in the **Day** or **Week** view, drag over empty time. The card opens with that range.
- **Move:** drag an event to another time or another day. In **Month**, drag it onto another day; it keeps its time.
- **Resize:** drag the bottom edge of an event.
- Press Esc while dragging to cancel. After a move, **Undo** in the note puts the event back.

Drags snap to a quarter hour. An all-day event moves to another day in **Month** (drag its band) and keeps its length in days. Dropping an occurrence of a recurring event asks which occurrences move: **This event**, **This and following events** or **All events**. With **All events**, the whole series moves by as much as you moved that occurrence, also when it was already edited on its own. For an edited occurrence whose series is not loaded in the view, **All events** is not offered.

## Away days from your calendar

This is off until you turn it on: open **Settings › Apps › Calendar** and switch on **Read my away days from my calendar** under **Away days** (the per-person setting `awayFromCalendar`). Off, your calendar marks no away day and asks nothing. Once on, your own primary calendar, connected as your personal account, tells Liaison when you are away. Calendars shared with you, a colleague's included, and organization accounts never do.

- An **out-of-office** event you made that covers at least one whole working day (from your work hours) marks you away for those days at once. Home says so with the dates and who is next in line. Part of a day counts for nothing.
- An all-day event you organise or accepted whose title looks like leave (for example "Congés", "RTT", "Holiday", "PTO") is asked about once on Home and under **Away** on your profile: **Yes** counts it, **No** sets it aside for good. At most three questions are open at once; the others wait.
- Moving the event moves your away days, with a line on Home. If someone else moves an event you only accepted, it is asked about again. A range longer than 30 days is always asked about.
- Cancelling the event removes the days, unless you ended them early. A recurring event counts once per occurrence over the next 60 days, kept up to date every day.
- Disconnecting the account removes the days it added and keeps the ones you said yourself. Event titles are never stored with your away days: Home reads a question's title from your calendar when it shows it.

## Ask an agent

Ask, for example, "What is on my calendar tomorrow?" or "Book a 30 minute call with orders@resonantaudiolabs.example on Thursday at 10 with a Meet link". The agent can create a real Google Meet link. It cannot create Teams or Zoom links. When an agent should email the guests (an invitation, an update) or deletes an event, the change waits for your approval first; other calendar changes need none, unless your organization adds an approval policy (see [Approve what agents do](../agents/approvals.md)).

### Find a time with an agent

Ask, for example, "Find 30 minutes with amina@resonantaudiolabs.example and lucas@resonantaudiolabs.example next week". The agent looks for times when you and your guests are all free, inside working hours (Monday to Friday, 09:00 to 18:00 in your time zone unless you say otherwise), and offers you a few. Once you pick one, it creates the event with the guests.

- Your own busy times come from your synced calendars. An event marked free in Google, a meeting you declined and an all-day event that is not marked busy never block a slot.
- Your guests' busy times come from Google's free/busy, read with your Google account. Until you allow free/busy once, the slots only account for your own calendar and the agent says so.
- A guest whose calendar Google does not share with your account (often someone outside your organization) is reported as unknown.

Ask "Open the quarter review" and the agent opens the calendar on that event's day, with the event open.

## Roles and scopes

| Role | Scopes |
|---|---|
| `member` | `calendar:events:read`, `calendar:events:write`, `calendar:calendars:read`, `calendar:accounts:read` |
| `admin` | `member` plus `calendar:accounts:admin` |

`calendar:approve` decides any Calendar approvals. See the [scope reference](../reference/scopes.md) and [roles](../admin/roles.md).

## What agents can do

| Tool | What it does | Scope |
|---|---|---|
| `list_accounts` | List connected Google Calendar accounts | `calendar:events:read` |
| `list_calendars` | List calendars and whether each is selected for sync | `calendar:events:read` |
| `list_events` | List events in a time window. A recurring series comes once, with each of its occurrences in the window | `calendar:events:read` |
| `search_events` | Search events by title, description and location | `calendar:events:read` |
| `find_free_slots` | Find free times of a given length for you and your guests, inside working hours | `calendar:events:read` |
| `create_event` | Create an event, optionally with a Google Meet link or a Liaison call | `calendar:events:write` |
| `update_event` | Change time, title, description, location, guests or the Meet link, for one occurrence, this and the following occurrences, or the series | `calendar:events:write` |
| `delete_event` | Delete an event, one occurrence, this and the following occurrences, or the series. Waits for your approval | `calendar:events:write` |
| `respond_to_invitation` | Answer an invitation you received: yes, no or maybe | `calendar:events:write` |
| `set_selected` | Turn sync on or off for a calendar | `calendar:events:write` |
| `retry_import` | Re-run a failed account import | `calendar:events:write` |

For this and the following occurrences, the series is split as in Google Calendar: the old series ends before that occurrence, and a new series with the change starts there. Cancelled occurrences after it stay cancelled; edited ones take the change.

### Invitations and deletes from agents

An agent's writes email nobody unless you ask it to invite or notify the guests. Then, and for every event an agent deletes, the change waits for your approval first: nothing reaches Google or the guests before you approve it. Your answer to an invitation (yes, no or maybe) goes to Google, which tells the organizer.

To invite people, the agent makes one request with every guest, so one approval sends every invitation. The approval card names the event, its time and its calendar, and says who Google will email.

An agent that only looked at your calendar can create, move or edit events in it without an approval, when nobody is emailed. Once it has also read other data, such as your mail or a ticket, a change it makes to your calendar waits for your approval, so that data does not reach the calendar, and the people who see it, unless you agree. Adding a guest nobody in your organization knows also waits, since Google shows them the event.

After each change the agent says whether the guests were emailed. A calendar whose Google account is not connected keeps its events in Liaison only: nothing reaches Google or the guests, and the agent says so.

See the [agent tool reference](../reference/agent-tools.md).
