// SPDX-License-Identifier: FSL-1.1-ALv2
// Host-side agent tool logic for the calendar app (Task 7). Runs under the caller's RLS-scoped
// `RlsClient` so `list_calendars`/`list_events`/`search_events` automatically respect the
// `calendar:calaccess` membership dimension — personal calendars are visible only to their
// connecting user, org calendars to every org member. No manual visibility filtering here: RLS
// is the enforcement mechanism (Amendment 5).
import { calendarPointToDate, expandRecurrence } from "@liaison/shared"
import type { RlsClient } from "~/db"
import { schemaRef } from "~/db/schema-ref"

const CALENDAR_SCHEMA = () => schemaRef("app_calendar")

export interface CalendarListItem {
  id: string
  name: string
  color: string | null
  accessRole: string | null
  selected: boolean
}

/**
 * listCalendarsForCaller — every calendar of the caller's connected accounts, selected or not,
 * with its `selected` flag: the settings checkboxes are built from it, so an unticked calendar
 * must stay listed to be ticked again. Views that show events keep the selected ones. A
 * disconnected account's calendars are deleted with it (`onAccountDisconnected`), so they are
 * not here to filter out.
 */
export async function listCalendarsForCaller(
  db: RlsClient,
  orgId: string,
): Promise<CalendarListItem[]> {
  const { sql } = await import("drizzle-orm")
  const schema = CALENDAR_SCHEMA()
  const rows = (await db.execute(sql`
    SELECT id, name, color, access_role, selected
    FROM ${sql.raw(schema)}.calendars
    WHERE org_id = ${orgId}::uuid
    ORDER BY name
  `)) as unknown as { rows?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>
  const list = Array.isArray(rows) ? rows : (rows.rows ?? [])
  return list.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    color: (r.color as string | null) ?? null,
    accessRole: (r.access_role as string | null) ?? null,
    selected: r.selected as boolean,
  }))
}

export interface CalendarAccountDto {
  id: string
  /** The kernel connection (`kernel.connected_accounts.id`) this account belongs to: what the
   * generic `DELETE /connections/:id` disconnect takes. `id` is the calendar app's own row. */
  connectedAccountId: string
  identifier: string
  displayName: string | null
  ownerType: string
  status: string
  /** Why the last import/sync failed (set with status 'error'), else null. */
  lastSyncError: string | null
  createdAt: string
}

/**
 * listAccountsForCaller — Settings-page account/connection listing. The generic kernel
 * connections list (`GET /connections/:appName`) deliberately excludes org-owned non-kernel
 * connections (they're meant to be read through the app's own sandboxed tools instead — see
 * `listConnections` in `modules/apps/connections/service.ts`), so calendar exposes this
 * app-specific tool for its Settings UI (mirrors mail's `listAccounts`). RLS (via `db`) already
 * scopes visibility: personal accounts to their owner, org accounts to every org member holding
 * the `calendar:calaccess` grant for that account id — no manual filtering needed here.
 */
export async function listAccountsForCaller(
  db: RlsClient,
  orgId: string,
): Promise<CalendarAccountDto[]> {
  const { sql } = await import("drizzle-orm")
  const schema = CALENDAR_SCHEMA()
  const rows = (await db.execute(sql`
    SELECT id, connected_account_id, email_address, display_name, owner_type, sync_status,
           last_sync_error, created_at
    FROM ${sql.raw(schema)}.accounts
    WHERE org_id = ${orgId}::uuid AND disconnected_at IS NULL
    ORDER BY created_at
  `)) as unknown as { rows?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>
  const list = Array.isArray(rows) ? rows : (rows.rows ?? [])
  return list.map((r) => ({
    id: r.id as string,
    connectedAccountId: r.connected_account_id as string,
    identifier: r.email_address as string,
    displayName: (r.display_name as string | null) ?? null,
    ownerType: r.owner_type as string,
    status: r.sync_status as string,
    lastSyncError: (r.last_sync_error as string | null) ?? null,
    createdAt:
      (r.created_at as Date | string) instanceof Date
        ? (r.created_at as Date).toISOString()
        : (r.created_at as string),
  }))
}

export interface EventOccurrence {
  eventId: string
  calendarId: string
  title: string | null
  start: unknown
  end: unknown
  allDay: boolean
  recurrenceComplex: boolean
}

/**
 * CalendarEventDto — the wire shape `list_events`/`search_events` return. Carries the FULL
 * field set (description/location/recurrence/recurringEventId/originalStartTime/status) so the
 * caller (UI client-side expander per Task 8, or an agent) can expand recurrence and populate an
 * edit form. `recurringEventId` is Google's master id (so exceptions join to their master by
 * Google id — the only stable cross-row key: local row UUIDs and Google ids never match). For a
 * recurring MASTER, `eventId` is the master's Google id too, so the client expander's
 * `exception.recurringEventId === master.eventId` join lines up. Non-recurring rows keep the
 * local UUID as `eventId` (used directly by the UI to open/edit them).
 */
export interface CalendarEventDto {
  eventId: string
  /** Google's id of the event (null until a local create reached Google). A recurring master's
   * is the id its exception rows carry in `recurringEventId`. */
  googleEventId: string | null
  calendarId: string
  title: string | null
  description: string | null
  location: string | null
  start: unknown
  end: unknown
  allDay: boolean
  recurrence: string[] | null
  recurringEventId: string | null
  originalStartTime: unknown
  status: string
  hangoutLink: string | null
  /** Who is invited, as Google reports them (absent fields omitted). */
  attendees: CalendarAttendeeDto[]
  /** Whether a guest-list change from this account would be applied by Google: the account
   * organizes the event (or it was created here), or the event lets guests modify it. */
  attendeesEditable: boolean
  /** Google's message when it refused this event's last change from Liaison; else null. */
  pushError: string | null
  /** Why a delete Google refused brought this event back; else null. */
  pushNotice: string | null
  /** Google's per-event colour id ("1".."11"); null when the event uses its calendar's. */
  colorId: string | null
  /** Google's busy/free: "transparent" (free), "opaque" (busy), null when not synced yet. */
  transparency: string | null
  /** Google's eventType (default, outOfOffice, focusTime, workingLocation, ...), else null. */
  eventType: string | null
  /** On a recurring master in `list_events`: every start/end of the series inside the window,
   * edited or cancelled occurrences left out (those come as their own rows), at most
   * MAX_LISTED_OCCURRENCES. What an agent checks clashes against; the web expander ignores it. */
  occurrences?: Array<{ start: unknown; end: unknown }>
  /** True when the window held more occurrences than `occurrences` lists. */
  occurrencesTruncated?: boolean
}

/** How many occurrences of one series `list_events` spells out. */
const MAX_LISTED_OCCURRENCES = 100

export interface CalendarAttendeeDto {
  email: string
  displayName?: string
  /** Google's responseStatus: needsAction | accepted | declined | tentative. */
  responseStatus?: string
  organizer?: boolean
  self?: boolean
  optional?: boolean
}

/** The stored attendee list (Google objects; legacy rows may hold bare emails) as DTOs. */
export function toAttendeeDtos(raw: unknown): CalendarAttendeeDto[] {
  if (!Array.isArray(raw)) return []
  const out: CalendarAttendeeDto[] = []
  for (const item of raw) {
    if (typeof item === "string") {
      if (item) out.push({ email: item })
      continue
    }
    if (!item || typeof item !== "object") continue
    const a = item as Record<string, unknown>
    if (typeof a.email !== "string" || !a.email) continue
    const dto: CalendarAttendeeDto = { email: a.email }
    if (typeof a.displayName === "string") dto.displayName = a.displayName
    if (typeof a.responseStatus === "string") dto.responseStatus = a.responseStatus
    if (typeof a.organizer === "boolean") dto.organizer = a.organizer
    if (typeof a.self === "boolean") dto.self = a.self
    if (typeof a.optional === "boolean") dto.optional = a.optional
    out.push(dto)
  }
  return out
}

export interface RawEventRow {
  id: string
  calendar_id: string
  google_event_id?: string | null
  title: string | null
  description: string | null
  location: string | null
  start: unknown
  end: unknown
  all_day: boolean
  recurrence: string[] | null
  recurring_event_id: string | null
  original_start_time: { date?: string; dateTime?: string } | null
  status: string
  hangout_link?: string | null
  attendees?: unknown
  organizer_self?: boolean | null
  guests_can_modify?: boolean | null
  push_error?: string | null
  push_notice?: string | null
  event_color?: string | null
  transparency?: string | null
  event_type?: string | null
}

function toDate(point: unknown): Date | null {
  return calendarPointToDate(point)
}

function overlapsWindow(row: RawEventRow, windowStart: Date, windowEnd: Date): boolean {
  const start = toDate(row.start)
  const end = toDate(row.end)
  return !!start && !!end && start < windowEnd && end > windowStart
}

function rowOccurrence(row: RawEventRow, recurrenceComplex: boolean): EventOccurrence {
  return {
    eventId: row.id,
    calendarId: row.calendar_id,
    title: row.title,
    start: row.start,
    end: row.end,
    allDay: row.all_day,
    recurrenceComplex,
  }
}

/**
 * expandRecurringEvent — the occurrences of a recurring master within [windowStart, windowEnd],
 * with its exceptions applied: an exception replaces the occurrence at its
 * `original_start_time` (a cancelled one removes it) and shows at its own time when that is in
 * the window. The rule arithmetic is `expandRecurrence` (@liaison/shared), the same the web
 * calendar uses. A complex (unsupported) rule yields the master's own occurrence, flagged.
 */
export function expandRecurringEvent(
  master: RawEventRow,
  exceptions: RawEventRow[],
  windowStart: Date,
  windowEnd: Date,
): EventOccurrence[] {
  const occurrences: EventOccurrence[] = []
  const replaced = new Set<number>()
  for (const ex of exceptions) {
    const original = toDate(ex.original_start_time)
    if (original) replaced.add(original.getTime())
    if (ex.status !== "cancelled" && overlapsWindow(ex, windowStart, windowEnd)) {
      occurrences.push(rowOccurrence(ex, false))
    }
  }
  const { complex, occurrences: series } = expandRecurrence(master, windowStart, windowEnd)
  if (complex) {
    if (overlapsWindow(master, windowStart, windowEnd))
      occurrences.push(rowOccurrence(master, true))
    return occurrences
  }
  for (const occ of series) {
    if (replaced.has(occ.start.getTime())) continue
    occurrences.push({
      eventId: master.id,
      calendarId: master.calendar_id,
      title: master.title,
      start: master.all_day
        ? { date: occ.start.toISOString().slice(0, 10) }
        : { ...(master.start as object), dateTime: occ.start.toISOString() },
      end: master.all_day
        ? { date: occ.end.toISOString().slice(0, 10) }
        : { ...(master.end as object), dateTime: occ.end.toISOString() },
      allDay: master.all_day,
      recurrenceComplex: false,
    })
  }
  return occurrences
}

export interface ListEventsParams {
  calendarId?: string
  timeMin: string
  timeMax: string
  /** Only events one of these addresses attends (one, or up to 50). */
  attendee?: string | string[]
}

/** The attendee filter's addresses, lowercased; null when none was asked for. */
export function attendeeFilter(value: unknown): Set<string> | null {
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : []
  const emails = list
    .filter((v): v is string => typeof v === "string" && v.trim() !== "")
    .slice(0, 50)
    .map((v) => v.trim().toLowerCase())
  return emails.length > 0 ? new Set(emails) : null
}

/**
 * rowToDto — maps a raw events row to the wire DTO. The join key (`recurringEventId`) and a
 * recurring master's `eventId` are BOTH the Google id when present, so exceptions
 * (`recurring_event_id` = Google's master id) line up with their master client-side. A master
 * with no google_event_id yet (local-born, un-pushed) falls back to its local UUID — such a
 * master has no Google-authored exceptions to join against anyway.
 */
/** The key a series' occurrence rows carry in `recurringEventId`: the master's Google id, or for
 * a series not on Google yet its uuid without dashes (the id its create gives it). */
export function seriesKeyOfDto(master: { eventId: string; googleEventId: string | null }): string {
  return master.googleEventId ?? master.eventId.replace(/-/g, "").toLowerCase()
}

function rowToDto(row: RawEventRow): CalendarEventDto {
  const isRecurringMaster =
    row.recurring_event_id === null && Array.isArray(row.recurrence) && row.recurrence.length > 0
  return {
    eventId: isRecurringMaster ? (row.google_event_id ?? row.id) : row.id,
    googleEventId: row.google_event_id ?? null,
    calendarId: row.calendar_id,
    title: row.title,
    description: row.description,
    location: row.location,
    start: row.start,
    end: row.end,
    allDay: row.all_day,
    recurrence: row.recurrence,
    recurringEventId: row.recurring_event_id,
    originalStartTime: row.original_start_time,
    status: row.status,
    hangoutLink: row.hangout_link ?? null,
    attendees: toAttendeeDtos(row.attendees),
    attendeesEditable: row.organizer_self !== false || row.guests_can_modify === true,
    pushError: row.push_error ?? null,
    pushNotice: row.push_notice ?? null,
    colorId: row.event_color ?? null,
    transparency: row.transparency ?? null,
    eventType: row.event_type ?? null,
  }
}

/** How far before the window an exception's original slot may start and its occurrence still
 * overlap the window (the longest series occurrence we expect: a multi-week all-day block). */
const EXCEPTION_ORIGINAL_LOOKBACK = "31 days"

/** The date of an RRULE's UNTIL, as a POSIX regex passed as a bind parameter (a backslash
 * written inside the sql`` template is eaten by the template literal). */
const UNTIL_DATE_PATTERN = "UNTIL=([0-9]{8})"

const EVENT_COLUMNS = `id, calendar_id, google_event_id, title, description, location, start, "end", all_day,
  recurrence, recurring_event_id, original_start_time, status, hangout_link, attendees,
  organizer_self, guests_can_modify, push_error, push_notice, event_color, transparency, event_type`

/**
 * listEventsForCaller — the RAW rows the window needs, with their full field set: plain events
 * overlapping it, the recurring masters with an occurrence in it, and the exception rows whose
 * original slot or own time touches it. Recurrence expansion stays the caller's job (the web
 * `expandEvents`, or an agent reading `recurrence`). Three queries whatever the number of
 * series: the window bounds plain events and exceptions in SQL; masters are cut in SQL by start
 * and by a date UNTIL, then exactly (COUNT, UNTIL, the rule) by `expandRecurrence`. RLS (via
 * `db`) scopes visibility.
 */
export async function listEventsForCaller(
  db: RlsClient,
  orgId: string,
  params: ListEventsParams,
): Promise<CalendarEventDto[]> {
  const { sql } = await import("drizzle-orm")
  const schema = CALENDAR_SCHEMA()
  const windowStart = new Date(params.timeMin)
  const windowEnd = new Date(params.timeMax)
  const timeMin = windowStart.toISOString()
  const timeMax = windowEnd.toISOString()
  // Resolve Google's "primary" alias to a concrete calendar uuid before the
  // calendar_id = $::uuid filter — an agent may address the default calendar as
  // "primary" (Google convention), which would otherwise blow up as a 22P02.
  let calendarIdFilterValue = params.calendarId
  if (calendarIdFilterValue === "primary") {
    const { getCalendarById } = await import("~/apps/calendar/sync")
    const primary = await getCalendarById(db, orgId, "primary")
    calendarIdFilterValue = primary?.id
  }
  const calendarFilter = calendarIdFilterValue
    ? sql`AND calendar_id = ${calendarIdFilterValue}::uuid`
    : sql``
  // Unticked calendars do not show (their events are purged on untick; this also covers rows
  // that outlived it). Written as an exclusion so a caller whose RLS hides calendars still sees
  // its events.
  const selectedOnly = sql`AND calendar_id NOT IN (
    SELECT id FROM ${sql.raw(schema)}.calendars WHERE org_id = ${orgId}::uuid AND selected = false
  )`
  // The points as instants (an all-day date at UTC midnight), kept by the events table's
  // `point_time_columns` trigger and indexed, so the window bounds are index range scans.
  const startTs = sql.raw("start_at")
  const endTs = sql.raw("end_at")
  const originalTs = sql.raw("original_start_at")
  const rowsOf = <T>(result: unknown): T[] =>
    Array.isArray(result) ? (result as T[]) : (((result as { rows?: T[] }).rows ?? []) as T[])

  // Plain (non-recurring, non-exception) events overlapping the window.
  const plain = rowsOf<RawEventRow>(
    await db.execute(sql`
      SELECT ${sql.raw(EVENT_COLUMNS)}
      FROM ${sql.raw(schema)}.events
      WHERE org_id = ${orgId}::uuid AND recurring_event_id IS NULL
        AND (jsonb_typeof(recurrence) IS DISTINCT FROM 'array' OR jsonb_array_length(recurrence) = 0)
        AND status != 'cancelled' AND deleted_at IS NULL ${calendarFilter} ${selectedOnly}
        AND ${startTs} < ${timeMax}::timestamptz AND ${endTs} > ${timeMin}::timestamptz
    `),
  )

  // Recurring masters begun before the window ends and not ended by a date UNTIL before it
  // starts. UNTIL bounds an occurrence's START: the last one may run on for the series'
  // duration, and the UNTIL day is read with two days of margin for the zones.
  // `recurrence <> 'null' AND recurrence <> '[]'` repeats, word for word, the predicate of the
  // series index (`(org_id, start_at, end_at)` over live masters only, calendar manifest), so the
  // planner can prove it and read the few series instead of every event begun before the window.
  const masterCandidates = rowsOf<RawEventRow>(
    await db.execute(sql`
      SELECT ${sql.raw(EVENT_COLUMNS)}
      FROM ${sql.raw(schema)}.events
      WHERE org_id = ${orgId}::uuid AND recurring_event_id IS NULL
        AND recurrence <> 'null'::jsonb AND recurrence <> '[]'::jsonb
        AND jsonb_typeof(recurrence) = 'array' AND jsonb_array_length(recurrence) > 0
        AND deleted_at IS NULL ${calendarFilter} ${selectedOnly}
        AND ${startTs} < ${timeMax}::timestamptz
        AND (
          substring(recurrence::text from ${UNTIL_DATE_PATTERN}) IS NULL
          OR to_date(substring(recurrence::text from ${UNTIL_DATE_PATTERN}), 'YYYYMMDD')::timestamp
               AT TIME ZONE 'UTC' + interval '2 days'
               + COALESCE(${endTs} - ${startTs}, interval '0')
             > ${timeMin}::timestamptz
        )
    `),
  )
  // Exactly: a master stays when the rule gives it an occurrence in the window. A complex rule
  // cannot be walked here, so its master stays (the caller shows what it can of it).
  const masters = masterCandidates.filter((m) => {
    const { complex, occurrences } = expandRecurrence(m, windowStart, windowEnd)
    return complex || occurrences.length > 0
  })

  // Exceptions whose own time overlaps the window (a moved occurrence to show) or whose
  // original slot does (the occurrence it replaces or cancels). One query for every series.
  const exceptions = rowsOf<RawEventRow & { deleted_at?: unknown }>(
    await db.execute(sql`
      SELECT ${sql.raw(EVENT_COLUMNS)}, deleted_at
      FROM ${sql.raw(schema)}.events
      WHERE org_id = ${orgId}::uuid AND recurring_event_id IS NOT NULL ${calendarFilter} ${selectedOnly}
        AND (
          (${originalTs} < ${timeMax}::timestamptz
            AND ${originalTs} > ${timeMin}::timestamptz - ${sql.raw(`interval '${EXCEPTION_ORIGINAL_LOOKBACK}'`)})
          OR (${startTs} < ${timeMax}::timestamptz AND ${endTs} > ${timeMin}::timestamptz)
        )
    `),
  )

  const results: CalendarEventDto[] = plain.map(rowToDto)
  for (const master of masters) {
    // The series' occurrences in the window, its exceptions applied (an edited one shows as its
    // own row, a cancelled one not at all), so an agent sees every slot the series holds.
    const masterGoogleId = master.google_event_id
    const own = exceptions.filter(
      (ex) => typeof masterGoogleId === "string" && ex.recurring_event_id === masterGoogleId,
    )
    const slots = expandRecurringEvent(
      master,
      own.map((ex) => (ex.deleted_at ? { ...ex, status: "cancelled" } : ex)),
      windowStart,
      windowEnd,
    ).filter((o) => o.eventId === master.id && !o.recurrenceComplex)
    const dto = rowToDto(master)
    if (slots.length > 0) {
      dto.occurrences = slots
        .slice(0, MAX_LISTED_OCCURRENCES)
        .map((o) => ({ start: o.start, end: o.end }))
      if (slots.length > MAX_LISTED_OCCURRENCES) dto.occurrencesTruncated = true
    }
    results.push(dto)
  }
  // An occurrence whose delete is still on its way to Google already reads as cancelled, so
  // the series' expansion drops it instead of showing it again.
  for (const ex of exceptions) {
    results.push(rowToDto(ex.deleted_at ? { ...ex, status: "cancelled" } : ex))
  }
  const attending = attendeeFilter(params.attendee)
  if (!attending) return results
  return results.filter((event) =>
    event.attendees.some((a) => attending.has(a.email.trim().toLowerCase())),
  )
}

interface SearchRow {
  id: string
  calendar_id: string
  title: string | null
  start: unknown
  end: unknown
  hangout_link: string | null
  attendees: unknown
}

export async function searchEventsForCaller(
  db: RlsClient,
  orgId: string,
  query: string,
  limit = 20,
): Promise<
  Array<{
    eventId: string
    calendarId: string
    title: string | null
    start: unknown
    end: unknown
    hangoutLink: string | null
    attendees: CalendarAttendeeDto[]
  }>
> {
  const { sql } = await import("drizzle-orm")
  const schema = CALENDAR_SCHEMA()
  const pattern = `%${query}%`
  // Clamp the caller-supplied limit to a sane maximum so an agent passing a huge value can't pull
  // an unbounded result set (mild resource-pressure guard; RLS already scopes visibility).
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 200)
  const rows = (await db.execute(sql`
    SELECT id, calendar_id, title, start, "end", hangout_link, attendees
    FROM ${sql.raw(schema)}.events
    WHERE org_id = ${orgId}::uuid AND status != 'cancelled' AND deleted_at IS NULL
      AND calendar_id NOT IN (
        SELECT id FROM ${sql.raw(schema)}.calendars WHERE org_id = ${orgId}::uuid AND selected = false
      )
      AND (title ILIKE ${pattern} OR description ILIKE ${pattern} OR location ILIKE ${pattern})
    ORDER BY start
    LIMIT ${safeLimit}
  `)) as unknown as { rows?: SearchRow[] } | SearchRow[]
  const list = Array.isArray(rows) ? rows : (rows.rows ?? [])
  // start/end and the video link let the caller tell which meeting it found (e.g. "the 11 AM
  // one") before updating it.
  return list.map((r) => ({
    eventId: r.id,
    calendarId: r.calendar_id,
    title: r.title,
    start: r.start,
    end: r.end,
    hangoutLink: r.hangout_link ?? null,
    attendees: toAttendeeDtos(r.attendees),
  }))
}

/** isWellFormedEmail — minimal validation gate for attendee entries at the tool boundary
 * (Design: "validate attendee entries are well-formed emails before push"). */
export function isWellFormedEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

/** The conferencing values `create_event` / `update_event` accept. Calendar connects Google
 * accounts only, so the one outside video-call product it can attach is Google Meet; a
 * `liaison_call` is Liaison's own call (a scheduled call in a conversation, D26), at creation. */
export const CONFERENCE_OPTIONS = ["google_meet", "liaison_call", "none"] as const

/** A location that only names a video-call product ("Google Meet", "Hangouts"): not a place
 * and not a link. An agent asked for a Meet used to write this instead of creating one. */
const CONFERENCE_PRODUCT_LOCATION_RE =
  /^\s*(google\s*meet|hangouts?\s*meet|google\s*hangouts?|hangouts?|meet)\s*$/i

/**
 * resolveConferenceIntent — maps the tool's `conference` param to the row's conference request:
 * "add" (create a Google Meet), "remove" (drop the event's conference; update only) or
 * undefined (leave the conference alone). A location holding only a Meet product name is turned
 * into a real Meet request and the location dropped (cleared on update), so the event gets a
 * link instead of the words "Google Meet". Any other `conference` value is refused with the
 * accepted ones named.
 */
export function resolveConferenceIntent(
  params: { conference?: unknown; location?: string },
  mode: "create" | "update",
): { conference: "add" | "remove" | undefined; location: string | undefined } {
  const { conference } = params
  if (
    conference !== undefined &&
    conference !== null &&
    !(CONFERENCE_OPTIONS as readonly unknown[]).includes(conference)
  ) {
    throw new Error(
      `calendar: unsupported conference "${String(conference)}". Use "liaison_call" for a Liaison call or "google_meet" to add a Google Meet video link${
        mode === "update" ? ' or "none" to remove the existing one' : ""
      }. Calendar connects Google accounts only: Zoom or Microsoft Teams links cannot be created here; put a link the user gives you in the description.`,
    )
  }
  let request: "add" | "remove" | undefined =
    conference === "google_meet"
      ? "add"
      : conference === "none" && mode === "update"
        ? "remove"
        : undefined
  let location = params.location
  if (location !== undefined && CONFERENCE_PRODUCT_LOCATION_RE.test(location)) {
    if (request === undefined) request = "add"
    location = mode === "update" ? "" : undefined
  }
  return { conference: request, location }
}

/**
 * True when a new event asks for a Liaison call (`conference: "liaison_call"`): the event gets a
 * scheduled call in a conversation (calls/schedule.ts) and its link. Only at creation: an
 * existing event's call is not added or moved by an update.
 */
export function wantsLiaisonCall(
  params: { conference?: unknown },
  mode: "create" | "update",
): boolean {
  if (params.conference !== "liaison_call") return false
  if (mode === "update") {
    throw new Error(
      'calendar: a Liaison call is added when the event is created (conference: "liaison_call" in create_event), not by update_event.',
    )
  }
  return true
}

/** The video link of a Google event: `hangoutLink` (Meet), else the conference's video entry
 * point (any conferencing solution). */
export function conferenceLinkOf(item: {
  hangoutLink?: string | null
  conferenceData?: unknown
}): string | null {
  if (typeof item.hangoutLink === "string" && item.hangoutLink) return item.hangoutLink
  const entryPoints = (item.conferenceData as { entryPoints?: unknown } | null | undefined)
    ?.entryPoints
  if (!Array.isArray(entryPoints)) return null
  for (const ep of entryPoints) {
    const e = ep as { entryPointType?: unknown; uri?: unknown } | null
    if (e?.entryPointType === "video" && typeof e.uri === "string" && e.uri) return e.uri
  }
  return null
}

/**
 * getEventForCaller — one event as `list_events` returns it, by its local id or, for a recurring
 * series, the Google id `list_events` gives it as `eventId`. Null when it does not exist, was
 * deleted, its calendar is deselected, or the caller cannot see it (RLS). The event tab reads it when the calendar window
 * does not hold the event (a tab reopened after a reload).
 */
export async function getEventForCaller(
  db: RlsClient,
  orgId: string,
  eventId: string,
): Promise<CalendarEventDto | null> {
  const { sql } = await import("drizzle-orm")
  const schema = CALENDAR_SCHEMA()
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eventId)
  const match = isUuid
    ? sql`(id = ${eventId}::uuid OR google_event_id = ${eventId})`
    : sql`google_event_id = ${eventId} AND recurring_event_id IS NULL`
  const result = (await db.execute(sql`
    SELECT ${sql.raw(EVENT_COLUMNS)}
    FROM ${sql.raw(schema)}.events
    WHERE org_id = ${orgId}::uuid AND ${match} AND deleted_at IS NULL AND status != 'cancelled'
      AND calendar_id NOT IN (
        SELECT id FROM ${sql.raw(schema)}.calendars WHERE org_id = ${orgId}::uuid AND selected = false
      )
    ORDER BY (id::text = ${eventId}) DESC
    LIMIT 1
  `)) as unknown as { rows?: RawEventRow[] } | RawEventRow[]
  const rows = Array.isArray(result) ? result : (result.rows ?? [])
  return rows[0] ? rowToDto(rows[0]) : null
}

/**
 * teammateBusyEventsForCaller — for each address, the events Liaison already holds that it
 * attends, among those the caller can see (RLS scopes the read: never a calendar the caller has
 * no access to), with the occurrence rows of those series. `find_free_slots` turns them into busy
 * intervals only; no title or detail leaves the handler.
 */
export async function teammateBusyEventsForCaller(
  db: RlsClient,
  orgId: string,
  window: { timeMin: string; timeMax: string },
  emails: readonly string[],
): Promise<Array<{ email: string; events: CalendarEventDto[] }>> {
  if (emails.length === 0) return []
  const all = await listEventsForCaller(db, orgId, window)
  return emails.map((raw) => {
    const email = raw.trim().toLowerCase()
    const attends = (e: CalendarEventDto) =>
      e.attendees.some((a) => a.email.trim().toLowerCase() === email)
    const series = new Set(
      all
        .filter((e) => !e.recurringEventId && attends(e))
        .flatMap((e) => [e.eventId, seriesKeyOfDto(e)]),
    )
    // Google's `self` marks the calendar account's entry, not this teammate's: dropped, so the
    // teammate's own answer (declined or not) is what decides.
    const events = all
      .filter((e) =>
        e.recurringEventId ? series.has(e.recurringEventId) || attends(e) : attends(e),
      )
      .map((e) => ({ ...e, attendees: e.attendees.map(({ self: _self, ...a }) => a) }))
    return { email, events }
  })
}

/** What `find_free_slots` reads of the caller's own calendars. */
export interface OwnBusyEvents {
  /** The caller's synced events over the window that may block them (see below). */
  events: CalendarEventDto[]
  /** The caller's personal Google accounts (oldest first): the free/busy query runs as one. */
  personalAccounts: { identifier: string; connectedAccountId: string }[]
  /** The zone of the caller's primary calendar, when known. */
  primaryTimeZone: string | null
}

/**
 * ownBusyEventsForCaller — the events that may make the caller busy over a window: every event
 * of a selected calendar of the caller's own (personal) accounts, and on any other calendar the
 * caller sees (an org calendar), only the events they attend or organize (`selfEmails`). Busy or
 * free per event (transparency, declined) is `free-slots.ts`'s rule. RLS scopes what is read.
 */
export async function ownBusyEventsForCaller(
  db: RlsClient,
  orgId: string,
  window: { timeMin: string; timeMax: string },
  selfEmails: ReadonlySet<string>,
): Promise<OwnBusyEvents> {
  const { sql } = await import("drizzle-orm")
  const schema = CALENDAR_SCHEMA()
  const rowsOf = <T>(result: unknown): T[] =>
    Array.isArray(result) ? (result as T[]) : (((result as { rows?: T[] }).rows ?? []) as T[])
  const calendars = rowsOf<{
    id: string
    owner_type: string
    google_calendar_id: string
    time_zone: string | null
    email_address: string
    connected_account_id: string
    account_created: Date | string
  }>(
    await db.execute(sql`
      SELECT c.id, a.owner_type, c.google_calendar_id, c.time_zone, a.email_address,
             a.connected_account_id, a.created_at AS account_created
      FROM ${sql.raw(schema)}.calendars c
      JOIN ${sql.raw(schema)}.accounts a ON a.id = c.account_id
      WHERE c.org_id = ${orgId}::uuid AND a.disconnected_at IS NULL
    `),
  )
  const personalCalendars = new Set(
    calendars.filter((c) => c.owner_type === "user").map((c) => c.id),
  )
  const personalAccounts: OwnBusyEvents["personalAccounts"] = []
  const seen = new Set<string>()
  for (const c of [...calendars]
    .filter((c) => c.owner_type === "user")
    .sort((a, b) => String(a.account_created).localeCompare(String(b.account_created)))) {
    if (seen.has(c.email_address)) continue
    seen.add(c.email_address)
    personalAccounts.push({
      identifier: c.email_address,
      connectedAccountId: c.connected_account_id,
    })
  }
  const primary =
    calendars.find(
      (c) => c.owner_type === "user" && c.google_calendar_id === c.email_address && c.time_zone,
    ) ?? calendars.find((c) => c.owner_type === "user" && c.time_zone)
  const all = await listEventsForCaller(db, orgId, window)
  const mine = (e: CalendarEventDto) =>
    personalCalendars.has(e.calendarId) ||
    e.attendees.some((a) => a.self === true || selfEmails.has(a.email.trim().toLowerCase()))
  // An exception row goes with its series: a cancelled occurrence carries no guest list, and
  // dropping it would bring that occurrence back when the series expands.
  const keptSeries = new Set(
    all
      .filter((e) => !e.recurringEventId && mine(e))
      .flatMap((e) => [e.eventId, seriesKeyOfDto(e)]),
  )
  const events = all.filter((e) =>
    e.recurringEventId ? keptSeries.has(e.recurringEventId) || mine(e) : mine(e),
  )
  return { events, personalAccounts, primaryTimeZone: primary?.time_zone ?? null }
}
