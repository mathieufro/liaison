// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Scheduled calls (D26, S16): a Liaison calendar event with a Liaison call
// (`conference: "liaison_call"`, apps/calendar) is a `kernel.calls` row with
// status `scheduled`, `scheduled_at` and `calendar_event_ref`, bound to a
// thread: the one given, else a new group thread of the organiser and the
// attendees who are members here, titled after the event. The thread shows
// the call's card from now on; a member's first join makes the call active and
// opens its media room (service.ts `activateScheduled`); a guest before that
// waits. Deleting the event ends the call and withdraws its guest links;
// moving it moves the call (cancelEventCalls, moveEventCalls).
//
// People outside the org get no thread and no link here: each gets a client
// link to this call (kind join) through the normal, gated client-action path,
// so an agent's invite waits for a person's approval like any outside mail.
import { randomUUID } from "node:crypto"
import { instantOfWallClock } from "@liaison/shared"
import { and, sql as drizzleSql, eq, inArray, isNull, type SQL } from "drizzle-orm"
import { extractRows } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { withRlsContext } from "~/db/rls"
import { calls, clientActions, threads, users } from "~/db/schema/kernel"
import { schemaRef } from "~/db/schema-ref"
import { rootLogger } from "~/lib/logger"
import { orgAppBaseUrl } from "~/lib/org-public-url"
import {
  assertAvailable,
  CallError,
  type CallsDeps,
  callsDeps,
  cardMetadata,
  loadThread,
  memberOf,
  refreshCard,
} from "~/modules/calls/service"
import { serverT } from "~/modules/i18n/server-i18n"
import { loadEffectivePermissions } from "~/modules/permissions/permissions"
import { postThreadSystemMessage } from "~/modules/threads/message"
import { createThread } from "~/modules/threads/thread"

const log = rootLogger.child({ module: "calls-schedule" })

export interface ScheduleCallInput {
  orgId: string
  /** The organiser: an active member of the thread (given or made). */
  userId: string
  title: string
  scheduledAt: Date
  /** Every invited address; members among them join the thread, the rest are outside. */
  attendeeEmails: string[]
  threadId?: string | null
  calendarEventRef?: string | null
}

export interface ScheduledCall {
  callId: string
  threadId: string
  /** The conversation the call lives in: members open it there. */
  link: string
  /** Invited addresses of no member here: each needs a join link (client action, kind join). */
  outsideAttendees: string[]
  /** The thread was made for this meeting (it goes with the call if the event is not made). */
  createdThread: boolean
}

/**
 * The instant an event's start names (m1): an ISO string with an offset or `Z` is that instant;
 * a wall-clock one (`2026-12-03T10:00:00`, the form the calendar stores with the calendar's
 * zone) is read in that zone, never in the server's.
 */
export function meetingInstant(iso: string, timeZone: string | null | undefined): Date | null {
  const m =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(
      iso.trim(),
    )
  if (!m) return null
  if (m[6]) {
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? null : d
  }
  return instantOfWallClock(
    {
      year: Number(m[1]),
      month: Number(m[2]),
      day: Number(m[3]),
      hour: Number(m[4]),
      minute: Number(m[5]),
    },
    timeZone,
  )
}

export async function scheduleCall(
  input: ScheduleCallInput,
  deps: CallsDeps = callsDeps(),
): Promise<ScheduledCall> {
  const cap = await assertAvailable(deps, input.orgId)
  const emails = [...new Set(input.attendeeEmails.map((e) => e.trim().toLowerCase()))].filter(
    Boolean,
  )
  const members =
    emails.length === 0
      ? []
      : await withPrivilegedDb(input.orgId, "calls:schedule-attendees", (tx) =>
          tx
            .select({ id: users.id, email: users.email })
            .from(users)
            .where(
              and(
                eq(users.orgId, input.orgId),
                eq(users.userType, "member"),
                eq(users.status, "active"),
                inArray(drizzleSql`lower(${users.email})`, emails),
              ),
            ),
        )
  const memberEmails = new Set(members.map((m) => m.email.toLowerCase()))
  const outsideAttendees = emails.filter((e) => !memberEmails.has(e))

  let threadId = input.threadId ?? null
  const createdThread = !threadId
  if (!threadId) {
    // A new group thread of the organiser and the member attendees, as the organiser.
    const perms = await withPrivilegedDb(input.orgId, "calls:schedule-perms", (tx) =>
      loadEffectivePermissions(tx, input.userId, input.orgId),
    )
    const thread = await withRlsContext(
      {
        actorType: "user",
        userId: input.userId,
        orgId: input.orgId,
        scopes: perms.scopes,
        dimensionGrants: perms.dimensionGrants,
      },
      (tx) =>
        createThread(tx, {
          orgId: input.orgId,
          userId: input.userId,
          participantIds: members.map((m) => m.id).filter((id) => id !== input.userId),
          title: input.title.trim().slice(0, 200) || serverT("en", "calls.scheduledThreadTitle"),
          // A meeting is its own room, even beside an earlier thread of the same people.
          forceCreate: true,
        }),
    )
    threadId = thread.id
  }

  const callId = await withPrivilegedDb(input.orgId, "calls:schedule", async (tx) => {
    const thread = await loadThread(tx, input.orgId, threadId as string)
    const me = memberOf(thread, input.userId)
    const id = randomUUID()
    const [created] = await tx
      .insert(calls)
      .values({
        id,
        orgId: input.orgId,
        threadId: threadId as string,
        room: id,
        startedBy: input.userId,
        status: "scheduled",
        scheduledAt: input.scheduledAt,
        calendarEventRef: input.calendarEventRef ?? null,
        transcription: cap.transcription.available,
      })
      .returning()
    if (!created) throw new CallError(500, "call_not_scheduled", "The call was not scheduled")
    await postThreadSystemMessage(tx, {
      orgId: input.orgId,
      threadId: threadId as string,
      actorUserId: input.userId,
      authorName: me.name,
      content: serverT("en", "calls.cardScheduled", {
        caller: me.name,
        when: input.scheduledAt.toISOString(),
      }),
      metadata: await cardMetadata(tx, created),
    })
    return id
  })
  const base = await orgAppBaseUrl(input.orgId)
  return {
    callId,
    threadId,
    link: `${base}/threads/${encodeURIComponent(threadId)}`,
    outsideAttendees,
    createdThread,
  }
}

/**
 * The event of a scheduled call was not made after all (m8): the call goes, and the thread too
 * when it was made for this meeting; a given thread only loses the call and its card.
 */
export async function discardScheduledCall(orgId: string, made: ScheduledCall): Promise<void> {
  await withPrivilegedDb(orgId, "calls:schedule-discard", async (tx) => {
    if (made.createdThread) {
      await tx.delete(threads).where(and(eq(threads.id, made.threadId), eq(threads.orgId, orgId)))
      return
    }
    await tx.execute(drizzleSql`
      DELETE FROM ${drizzleSql.raw(schemaRef("kernel"))}.messages
       WHERE org_id = ${orgId} AND thread_id = ${made.threadId}
         AND metadata->>'type' = 'call' AND metadata->>'callId' = ${made.callId}
    `)
    await tx
      .delete(calls)
      .where(and(eq(calls.id, made.callId), eq(calls.orgId, orgId), eq(calls.status, "scheduled")))
  })
}

/**
 * The calendar event of scheduled calls was deleted (m2): each call still scheduled ends, and
 * every guest link to it is withdrawn, so no invitation admits anyone any more. A call already
 * live is left to its people.
 */
export async function cancelEventCalls(
  orgId: string,
  calendarEventRef: string,
  byUserId: string | null = null,
): Promise<string[]> {
  return endScheduledCalls(orgId, eq(calls.calendarEventRef, calendarEventRef), byUserId)
}

/** Ends the still-scheduled calls of `orgId` that `which` selects and withdraws their links. */
async function endScheduledCalls(
  orgId: string,
  which: SQL,
  byUserId: string | null,
): Promise<string[]> {
  const ended = await withPrivilegedDb(orgId, "calls:event-cancel", async (tx) => {
    const rows = await tx
      .update(calls)
      .set({ status: "ended", endedAt: drizzleSql`now()` })
      .where(and(eq(calls.orgId, orgId), which, eq(calls.status, "scheduled")))
      .returning()
    for (const call of rows) await refreshCard(tx, call, byUserId)
    return rows.map((r) => r.id)
  })
  if (ended.length === 0) return ended
  const links = await withPrivilegedDb(orgId, "calls:event-cancel-links", (tx) =>
    tx
      .select({ id: clientActions.id })
      .from(clientActions)
      .where(
        and(
          eq(clientActions.orgId, orgId),
          eq(clientActions.kind, "join"),
          eq(clientActions.targetApp, "kernel"),
          eq(clientActions.targetType, "call"),
          inArray(clientActions.targetId, ended),
          isNull(clientActions.revokedAt),
        ),
      ),
  )
  const { revokeClientAction } = await import("~/modules/client-actions/mint")
  for (const l of links)
    await revokeClientAction({ orgId, id: l.id, reason: "withdrawn", byUserId })
  return ended
}

/** How long a scheduled call may wait for its calendar event to be there (D54). */
export const ORPHAN_SCHEDULED_GRACE_MS = 30 * 60_000

/**
 * Scheduled calls whose calendar event is not there (D54 residual): the event was never
 * committed (the agent run's transaction rolled back after the tool returned) or went
 * without passing through `cancelEventCalls` (a calendar or account removed with its
 * events). Past the grace each ends like a deleted event's call, links withdrawn.
 * Runs with the minute stale sweep.
 */
export async function sweepOrphanScheduledCalls(now = Date.now()): Promise<number> {
  const k = drizzleSql.raw(schemaRef("kernel"))
  const cutoff = new Date(now - ORPHAN_SCHEDULED_GRACE_MS).toISOString()
  const orphans = await withSystemDb("calls:orphan-scheduled", async (db) => {
    const [reg] = extractRows<{ t: string | null }>(
      await db.execute(
        drizzleSql`SELECT to_regclass(${`${schemaRef("app_calendar")}.events`})::text AS t`,
      ),
    )
    const eventMissing = reg?.t
      ? drizzleSql`NOT EXISTS (SELECT 1 FROM ${drizzleSql.raw(schemaRef("app_calendar"))}.events e
           WHERE e.org_id = c.org_id AND e.id::text = substr(c.calendar_event_ref, 10))`
      : drizzleSql`true`
    return extractRows<{ id: string; org_id: string }>(
      await db.execute(drizzleSql`
        SELECT c.id, c.org_id FROM ${k}.calls c
         WHERE c.status = 'scheduled' AND c.created_at < ${cutoff}::timestamptz
           AND (c.calendar_event_ref IS NULL
                OR (c.calendar_event_ref LIKE 'calendar:%' AND ${eventMissing}))`),
    )
  })
  let ended = 0
  for (const o of orphans) {
    try {
      ended += (await endScheduledCalls(o.org_id, eq(calls.id, o.id), null)).length
    } catch (err) {
      log.error({ err, callId: o.id }, "orphan scheduled call not ended")
    }
  }
  return ended
}

/**
 * The calendar event of scheduled calls moved (m2): each call still scheduled moves with it, and
 * its open guest links are kept alive to the new day (+1 day, at most 30 days from their mint).
 */
export async function moveEventCalls(
  orgId: string,
  calendarEventRef: string,
  scheduledAt: Date,
): Promise<string[]> {
  return withPrivilegedDb(orgId, "calls:event-move", async (tx) => {
    const rows = await tx
      .update(calls)
      .set({ scheduledAt })
      .where(
        and(
          eq(calls.orgId, orgId),
          eq(calls.calendarEventRef, calendarEventRef),
          eq(calls.status, "scheduled"),
        ),
      )
      .returning()
    for (const call of rows) {
      await refreshCard(tx, call, null)
      await tx.execute(drizzleSql`
        UPDATE ${drizzleSql.raw(schemaRef("kernel"))}.client_actions
           SET expires_at = LEAST(
                 GREATEST(expires_at, ${scheduledAt.toISOString()}::timestamptz + interval '1 day'),
                 created_at + interval '30 days')
         WHERE org_id = ${orgId} AND kind = 'join' AND target_app = 'kernel'
           AND target_type = 'call' AND target_id = ${call.id} AND revoked_at IS NULL
      `)
    }
    return rows.map((r) => r.id)
  })
}

/** The calendar event a scheduled call belongs to, once the event exists. */
export async function setCallEventRef(
  orgId: string,
  callId: string,
  calendarEventRef: string,
): Promise<void> {
  await withPrivilegedDb(orgId, "calls:schedule-event-ref", (tx) =>
    tx
      .update(calls)
      .set({ calendarEventRef })
      .where(and(eq(calls.id, callId), eq(calls.orgId, orgId))),
  )
}
