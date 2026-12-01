// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A ROUTED ROW IS NOT LOST.
//
// Home files a pending request under one person (the one it was asked of, or the one on the
// item); the other people who may decide it find it only in their closed "For others" group.
// Someone who is absent without saying so, or a record that changed hands, must not be able to
// hide it there until it expires. So a request routed to a person that has waited 24 hours tells,
// once, the deciders whose Home files it under others, and stays exactly where it was.
//
// Nobody is told again what their own Home already asks of them: the person it is filed under,
// their stand-in, and everyone when it belongs to the usual deciders or to its owner already have
// the card in front of them, so a second line would only come back louder because it was not
// acted on. Placement is read exactly as Home reads it (`homePlacement`, today's away included).
//
// `reminders.ts` is something else (the requester's own agent reminding the requester), so this
// is a sweep of its own. "Once" is `metadata.routedReminderAt`, set by one conditional UPDATE in
// the same transaction as the notification: two workers cannot both send it. A row the sweep read
// and did not remind (routed to the usual deciders or its owner, or with nobody left to tell
// today) gets `metadata.routedReminderCheckedAt`, and each sweep reads the rows checked longest
// ago first, so a pass that stops at its page limit leaves the rows it did not reach first in
// line for the next.
// The notification is an ordinary agent notification event, so it goes through the attention
// pipeline, the router and the person's settings like any other. Deciders are read the way the
// feed reads them (in the notify set, holding the deciding scope, not denied the app), so nobody
// learns of a request they could not already see.

import { decidingScope, homePlacement } from "@liaison/shared"
import { sql as drizzleSql } from "drizzle-orm"
import { extractRows } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import { schemaRef } from "~/db/schema-ref"
import { rootLogger } from "~/lib/logger"
import { authorityFacts } from "~/modules/approvals/authority"
import { approvalActionPhrase, deriveApprovalTitle } from "~/modules/approvals/payload-title"
import {
  type RoutableApprovalRow,
  readApprovalRoutes,
  readPeopleDecide,
  readRoutesIgnoringAway,
} from "~/modules/approvals/route-world"
import { awaitOrgApps } from "~/modules/apps/init"
import {
  SKIPPED_MOVING,
  sweepSkippingMoving,
  writeUnlessMoving,
} from "~/modules/org/transfer-state/skip-moving"

const log = rootLogger.child({ module: "approval-routed-reminders" })
const K = drizzleSql.raw(schemaRef("kernel"))

/** How long a routed request waits before its deciders are told. */
export const ROUTED_REMINDER_HOURS = 24
/** The sweep's schedule: hourly, off the quarter hours. */
export const ROUTED_REMINDER_CRON = "37 * * * *"
const PAGE_SIZE = 200
const MAX_PAGES = 20

interface WaitingRow extends RoutableApprovalRow {
  org_id: string
  /** When the sweep last read it without reminding, `-infinity` when never: the sweep's order. */
  checked_at_key: string
  approve_scope: string | null
  summary: { title?: unknown } | null
  current_payload: unknown
  thread_id: string | null
}

const CHECKED_AT = drizzleSql.raw(
  "COALESCE((ar.metadata->>'routedReminderCheckedAt')::timestamptz, '-infinity'::timestamptz)",
)

/** Where a sweep stands: the check time and id of the last row it read. */
interface Cursor {
  checkedAt: string
  id: string
}

// Every column is read: the route's inputs travel with the row to the routing module, which alone reads them.
// Rows checked longest ago come first, never checked first of all, and a row this sweep checked
// (checked at or after its start) is not read again by it.
async function scan(
  startedAt: string,
  after: Cursor | null,
  orgId?: string,
): Promise<WaitingRow[]> {
  const result: unknown = await sweepSkippingMoving((notMoving) =>
    withSystemDb("approval-routed-reminder-scan", (db) =>
      db.execute(drizzleSql`
        SELECT ar.*, ${CHECKED_AT}::text AS checked_at_key
          FROM ${K}.approval_requests ar
         WHERE ar.status = 'pending'
           AND ar.created_at <= now() - make_interval(hours => ${ROUTED_REMINDER_HOURS})
           AND ar.expires_at > now()
           AND (ar.bundle_id IS NULL OR ar.bundle_id = ar.id)
           AND NOT (ar.metadata ? 'routedReminderAt')
           AND COALESCE(ar.metadata->>'seeded', 'false') <> 'true'
           AND ${CHECKED_AT} < ${startedAt}::timestamptz
           AND ${notMoving(drizzleSql.raw("ar.org_id"))}
           ${orgId ? drizzleSql`AND ar.org_id = ${orgId}::uuid` : drizzleSql``}
           ${after ? drizzleSql`AND (${CHECKED_AT}, ar.id) > (${after.checkedAt}::timestamptz, ${after.id}::uuid)` : drizzleSql``}
         ORDER BY ${CHECKED_AT}, ar.id
         LIMIT ${PAGE_SIZE}`),
    ),
  )
  return extractRows<WaitingRow>(result)
}

function titleOf(r: WaitingRow): string {
  const authored = typeof r.summary?.title === "string" ? r.summary.title.trim() : ""
  if (authored) return authored
  const payload =
    r.current_payload && typeof r.current_payload === "object"
      ? (r.current_payload as Record<string, unknown>)
      : null
  return deriveApprovalTitle(r.tool_name, payload) ?? approvalActionPhrase(r.tool_name)
}

/** Remind the deciders of one org's waiting rows. Returns how many rows were reminded. */
async function remindOrg(orgId: string, rows: readonly WaitingRow[]): Promise<number> {
  // The sweep spans every org, an idle one included: its tools must be registered before the
  // routes are read (route-world asks an app's route tool through the tool registry), or a row
  // routed to a person would read as the usual deciders' and never be reminded.
  await awaitOrgApps(orgId)
  return withPrivilegedDb(orgId, "approval-routed-reminder", async (tx) => {
    // Away changes who stands in, never whether a row is a person's: those are the rows to read.
    // Every privileged read of the routes runs on this transaction (`held`), never nested.
    const kinds = await readRoutesIgnoringAway(tx, orgId, rows, tx)
    const due = rows.filter((r) => kinds.route(r.id).to === "person")
    // Every row read is checked now; one reminded below also gets its marker and leaves the scan.
    await tx.execute(drizzleSql`
      UPDATE ${K}.approval_requests
         SET metadata = (COALESCE(metadata, '{}'::jsonb) - 'routedReminderFailures')
                        || jsonb_build_object('routedReminderCheckedAt', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
       WHERE org_id = ${orgId}::uuid AND status = 'pending'
         AND id IN (${drizzleSql.join(
           rows.map((r) => drizzleSql`${r.id}::uuid`),
           drizzleSql`, `,
         )})`)
    if (due.length === 0) return 0

    // Who decides each row: its notify set holding its deciding scope, active, not denied the app.
    const pairs = new Map<string, { userId: string; scope: string; app: string }>()
    const key = (userId: string, scope: string, app: string) =>
      `${userId}\u0000${scope}\u0000${app}`
    for (const r of due) {
      const scope = decidingScope(authorityFacts(r))
      const app = r.tool_name.split(":")[0] ?? ""
      for (const userId of r.notify_user_ids ?? [])
        pairs.set(key(userId, scope, app), { userId, scope, app })
    }
    const decides = await readPeopleDecide(tx, orgId, pairs)
    const everyone = [...new Set(due.flatMap((r) => r.notify_user_ids ?? []))]
    const active = new Set(
      everyone.length === 0
        ? []
        : extractRows<{ id: string }>(
            await tx.execute(drizzleSql`
              SELECT id FROM ${K}.users
               WHERE org_id = ${orgId}::uuid AND status = 'active'
                 AND id IN (${drizzleSql.join(
                   everyone.map((id) => drizzleSql`${id}::uuid`),
                   drizzleSql`, `,
                 )})`),
          ).map((u) => u.id),
    )
    // Where each row sits on each decider's Home today, away and stand-ins included.
    const placed = await readApprovalRoutes(tx, orgId, due, new Date(), tx)

    let reminded = 0
    for (const r of due) {
      const facts = authorityFacts(r)
      const scope = decidingScope(facts)
      const app = r.tool_name.split(":")[0] ?? ""
      const route = placed.route(r.id)
      // Only those whose Home files it under others: the rest already have the card itself.
      const targets = (r.notify_user_ids ?? []).filter(
        (id) =>
          active.has(id) &&
          decides.has(key(id, scope, app)) &&
          homePlacement(facts, route, { userId: id, hasScope: () => true }) === "others",
      )
      if (targets.length === 0) continue
      // The claim: only the worker whose UPDATE lands sends.
      const claimed = extractRows<{ id: string }>(
        await tx.execute(drizzleSql`
          UPDATE ${K}.approval_requests
             SET metadata = COALESCE(metadata, '{}'::jsonb)
                            || jsonb_build_object('routedReminderAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
           WHERE id = ${r.id}::uuid AND status = 'pending'
             AND NOT (COALESCE(metadata, '{}'::jsonb) ? 'routedReminderAt')
          RETURNING id`),
      )
      if (claimed.length === 0) continue
      await tx.queueEvent({
        app: "kernel",
        entity: "agent_notification",
        action: "create",
        entityId: r.id,
        orgId,
        actorType: "system",
        timestamp: new Date().toISOString(),
        data: {
          summary: `Waiting more than ${ROUTED_REMINDER_HOURS} hours for a decision: ${titleOf(r)}`,
          urgency: 50,
          targetUserIds: [...targets],
          // The row's own conversation, where the request is read and decided.
          ...(r.thread_id ? { link: { tabType: "thread", entityId: r.thread_id } } : {}),
          routedReminder: { approvalId: r.id, hours: ROUTED_REMINDER_HOURS },
        },
      })
      reminded++
    }
    return reminded
  })
}

/**
 * An org whose reminders failed: its rows are checked anyway, so they go to the back of the line
 * instead of leading every sweep, and each failure in a row waits longer before the next try
 * (none after the first, then 1, 3, 7, 15 and at most 24 hours). A success clears the count.
 */
async function backOff(orgId: string, rows: readonly WaitingRow[]): Promise<void> {
  const failures = drizzleSql.raw("COALESCE((metadata->>'routedReminderFailures')::int, 0)")
  await withPrivilegedDb(orgId, "approval-routed-reminder-backoff", (tx) =>
    tx.execute(drizzleSql`
      UPDATE ${K}.approval_requests
         SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
               'routedReminderFailures', ${failures} + 1,
               'routedReminderCheckedAt', to_char(
                 (clock_timestamp() + make_interval(hours => LEAST(power(2, ${failures}) - 1, 24)::int))
                   AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
       WHERE org_id = ${orgId}::uuid AND status = 'pending'
         AND id IN (${drizzleSql.join(
           rows.map((r) => drizzleSql`${r.id}::uuid`),
           drizzleSql`, `,
         )})`),
  )
}

/**
 * The scheduled pass: every pending request that is routed to a person and has waited 24 hours
 * tells, once, the deciders whose Home files it under others. `orgId` limits it to one org.
 */
export async function runRoutedReminderSweep(
  opts: { orgId?: string } = {},
): Promise<{ candidates: number; notified: number }> {
  const [start] = await withSystemDb("approval-routed-reminder-start", async (db) =>
    extractRows<{ at: string }>(await db.execute(drizzleSql`SELECT clock_timestamp()::text AS at`)),
  )
  const startedAt = (start as { at: string }).at
  let after: Cursor | null = null
  let candidates = 0
  let notified = 0
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await scan(startedAt, after, opts.orgId)
    if (batch.length === 0) break
    candidates += batch.length
    const byOrg = new Map<string, WaitingRow[]>()
    for (const r of batch) byOrg.set(r.org_id, [...(byOrg.get(r.org_id) ?? []), r])
    for (const [orgId, rows] of byOrg) {
      try {
        const n = await writeUnlessMoving(orgId, () => remindOrg(orgId, rows))
        if (n !== SKIPPED_MOVING) notified += n
      } catch (err) {
        log.warn({ err, orgId }, "routed reminders failed for an org; a later sweep tries again")
        try {
          await writeUnlessMoving(orgId, () => backOff(orgId, rows))
        } catch (stampErr) {
          log.warn({ err: stampErr, orgId }, "routed reminders: could not record the failure")
        }
      }
    }
    const last = batch[batch.length - 1]
    after = last ? { checkedAt: last.checked_at_key, id: last.id } : null
    if (batch.length < PAGE_SIZE) break
  }
  return { candidates, notified }
}
