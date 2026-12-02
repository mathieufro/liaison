// SPDX-License-Identifier: FSL-1.1-ALv2
//
// WHAT COVER TAKES, IT GIVES BACK. While a person is away, the colleague next in line may take
// on their work: a ticket or a task assigned from the person to them, or a ticket of a client the
// person manages (the company's account manager) taken by them. Each such move is noted on the
// person's running range (`away_ranges.handovers`: ids and times only). When the range ends
// (End early, the tool's `end`, or its last day passing: the daily sweep), every item still with
// that colleague goes back to the person, the colleague gets a Home line naming what went back,
// and the person's own answer names it too. An item the colleague passed on to someone else, or
// closed, stays where it is.

import { sql as drizzleSql } from "drizzle-orm"
import { projectsRel } from "~/apps/projects/schema-refs"
import { formatTaskKey } from "~/apps/projects/service/task-key"
import { ticketsRel } from "~/apps/tickets/schema-refs"
import { extractRows, type PrivilegedDb } from "~/db"
import { withPrivilegedDb, withSystemDb } from "~/db/privileged"
import type { AwayHandover } from "~/db/schema/kernel/away-ranges"
import { schemaRef } from "~/db/schema-ref"
import { appsLogger as log } from "~/lib/logger"
import { updateItemRoutePerson } from "~/modules/approvals/route-world"
import { sweepSkippingMoving } from "~/modules/org/transfer-state/skip-moving"
import { coverToday } from "~/modules/users/away"

const K = drizzleSql.raw(schemaRef("kernel"))

export interface CoverItem {
  app: AwayHandover["app"]
  entityType: AwayHandover["entityType"]
  entityId: string
}

/** One item handed back, as people read it. */
export interface HandedBack extends CoverItem {
  /** `ticket-215`, `SALES-2`. */
  label: string
  standInId: string
}

/**
 * An item changed hands to `toUserId`. When it came from (or, for a ticket, belongs to a client
 * of) a person away today who names `toUserId` next in line, it is noted on that person's
 * running range, once. Its own transaction, after the write: a failure is logged and the
 * assignment stands.
 */
export async function recordCoverHandover(args: {
  orgId: string
  item: CoverItem
  toUserId: string | null
  /** Who had it before (null: nobody). */
  fromUserId: string | null
  now?: Date
}): Promise<void> {
  const { orgId, item, toUserId } = args
  if (!toUserId) return
  try {
    const owners = new Set<string>()
    if (args.fromUserId) owners.add(args.fromUserId)
    const manager = await COVER_APPS[item.app]?.accountManager?.(orgId, item.entityId)
    if (manager) owners.add(manager)
    owners.delete(toUserId)
    for (const personId of owners) {
      const cover = await coverToday(orgId, personId, args.now)
      if (!cover || cover.nextInLineId !== toUserId) continue
      const entry: AwayHandover = {
        ...item,
        standInId: toUserId,
        at: (args.now ?? new Date()).toISOString(),
        returnedAt: null,
      }
      await withPrivilegedDb(orgId, "away-handover-record", async (tx) => {
        await tx.execute(drizzleSql`
          UPDATE ${K}.away_ranges
             SET handovers = COALESCE(handovers, '[]'::jsonb) || jsonb_build_array(${JSON.stringify(entry)}::jsonb),
                 updated_at = now()
           WHERE id = ${cover.rangeId}::uuid AND org_id = ${orgId}::uuid
             AND NOT EXISTS (
               SELECT 1 FROM jsonb_array_elements(COALESCE(handovers, '[]'::jsonb)) h
                WHERE h->>'app' = ${item.app} AND h->>'entityId' = ${item.entityId}
                  AND h->>'returnedAt' IS NULL)`)
      })
      return
    }
  } catch (err) {
    log.warn(
      { err, orgId, app: item.app, entityId: item.entityId },
      "could not note what the next in line took on; the assignment stands",
    )
  }
}

/** What cover needs of each app whose items it hands over, per the stored item's app. */
interface CoverApp {
  /** The person a client's item also belongs to (its company's account manager), if any. */
  accountManager?: (orgId: string, entityId: string) => Promise<string | null>
  /** Gives one item back when it is still with the stand-in; its label, or null when it moved on. */
  giveBack: (
    tx: PrivilegedDb,
    orgId: string,
    personId: string,
    h: AwayHandover,
    actorId: string,
  ) => Promise<string | null>
}

const COVER_APPS: Record<AwayHandover["app"], CoverApp> = {
  tickets: {
    accountManager: async (orgId, entityId) => {
      const [row] = await withPrivilegedDb(orgId, "away-handover-ticket-owner", async (tx) =>
        extractRows<{ owner: string | null }>(
          await tx.execute(drizzleSql`
            SELECT co.owner_user_id::text AS owner
              FROM ${ticketsRel("tickets")} t
              JOIN ${K}.companies co ON co.id = t.company_id AND co.org_id = t.org_id
             WHERE t.id = ${entityId}::uuid AND t.org_id = ${orgId}::uuid`),
        ),
      )
      return row?.owner ?? null
    },
    giveBack: async (tx, orgId, personId, h, actorId) => {
      const [row] = extractRows<{ handle: string }>(
        await tx.execute(drizzleSql`
          UPDATE ${ticketsRel("tickets")}
             SET assigned_to = ${personId}::uuid, updated_at = now()
           WHERE id = ${h.entityId}::uuid AND org_id = ${orgId}::uuid
             AND assigned_to = ${h.standInId}::uuid
             AND status <> 'closed' AND merged_into_ticket_id IS NULL
          RETURNING handle`),
      )
      if (!row) return null
      await tx.queueEvent({
        app: "tickets",
        entity: "ticket",
        action: "update",
        entityId: h.entityId,
        data: { ticketId: h.entityId, changes: { assignedTo: personId } },
        actorId,
        actorType: "user",
        orgId,
        timestamp: new Date().toISOString(),
      })
      return row.handle
    },
  },
  projects: {
    giveBack: async (tx, orgId, personId, h, actorId) => {
      const [row] = extractRows<{ key: string; number: number }>(
        await tx.execute(drizzleSql`
          UPDATE ${projectsRel("tasks")} t
             SET assignee_id = ${personId}::uuid, updated_at = now()
            FROM ${projectsRel("projects")} p
           WHERE t.id = ${h.entityId}::uuid AND t.org_id = ${orgId}::uuid
             AND p.id = t.project_id AND p.org_id = t.org_id
             AND t.assignee_id = ${h.standInId}::uuid
             AND t.archived_at IS NULL AND p.archived_at IS NULL
          RETURNING p.key, t.number`),
      )
      if (!row) return null
      await tx.queueEvent({
        app: "projects",
        entity: "task",
        action: "updated",
        entityId: h.entityId,
        data: {
          id: h.entityId,
          changedFields: ["assigneeId"],
          assigneeId: personId,
          previousAssigneeId: h.standInId,
        },
        actorId,
        actorType: "user",
        orgId,
        timestamp: new Date().toISOString(),
      })
      return formatTaskKey(row.key, Number(row.number))
    },
  },
}

/** Gives one item back when it is still with the stand-in; its label, or null when it moved on. */
async function giveBack(
  tx: PrivilegedDb,
  orgId: string,
  personId: string,
  h: AwayHandover,
  actorId: string,
): Promise<string | null> {
  // An app no longer handed over (a stored entry from before it was dropped) moves nothing.
  return (await COVER_APPS[h.app]?.giveBack(tx, orgId, personId, h, actorId)) ?? null
}

/**
 * The range(s) ended: what the next in line took on goes back to the person, each item once.
 * `actorId` is who ended it (the person, a lead, or the person themselves for the sweep).
 */
export async function handBackCover(
  orgId: string,
  personId: string,
  rangeIds: readonly string[],
  actorId: string = personId,
): Promise<HandedBack[]> {
  if (rangeIds.length === 0) return []
  let back: HandedBack[] = []
  try {
    back = await withPrivilegedDb(orgId, "away-handback", async (tx) => {
      const ranges = extractRows<{ id: string; handovers: AwayHandover[] | null }>(
        await tx.execute(drizzleSql`
          SELECT id::text AS id, handovers FROM ${K}.away_ranges
           WHERE org_id = ${orgId}::uuid AND user_id = ${personId}::uuid
             AND id IN (${drizzleSql.join(
               rangeIds.map((id) => drizzleSql`${id}::uuid`),
               drizzleSql`, `,
             )})
             AND handovers IS NOT NULL
           FOR UPDATE`),
      )
      const out: HandedBack[] = []
      const at = new Date().toISOString()
      for (const r of ranges) {
        const list = r.handovers ?? []
        if (!list.some((h) => !h.returnedAt)) continue
        for (const h of list) {
          if (h.returnedAt) continue
          const label = await giveBack(tx, orgId, personId, h, actorId)
          if (label !== null) out.push({ ...h, label })
          h.returnedAt = at
        }
        await tx.execute(drizzleSql`
          UPDATE ${K}.away_ranges SET handovers = ${JSON.stringify(list)}::jsonb, updated_at = now()
           WHERE id = ${r.id}::uuid AND org_id = ${orgId}::uuid`)
      }
      if (out.length > 0) await tellStandIns(tx, orgId, personId, actorId, out)
      return out
    })
  } catch (err) {
    log.warn({ err, orgId, personId }, "could not hand back what the next in line took on")
    return []
  }
  for (const b of back) {
    await updateItemRoutePerson({
      orgId,
      app: b.app,
      entityType: b.entityType,
      entityId: b.entityId,
      personId,
    })
  }
  return back
}

/** Each colleague who stood in gets one Home line naming what went back. */
async function tellStandIns(
  tx: PrivilegedDb,
  orgId: string,
  personId: string,
  actorId: string,
  back: readonly HandedBack[],
): Promise<void> {
  const [person] = extractRows<{ name: string | null; email: string }>(
    await tx.execute(drizzleSql`
      SELECT name, email FROM ${K}.users WHERE id = ${personId}::uuid AND org_id = ${orgId}::uuid`),
  )
  const name = person?.name || person?.email || "Your colleague"
  const byStandIn = new Map<string, string[]>()
  for (const b of back) byStandIn.set(b.standInId, [...(byStandIn.get(b.standInId) ?? []), b.label])
  for (const [standInId, labels] of byStandIn) {
    await tx.queueEvent({
      app: "kernel",
      entity: "agent_notification",
      action: "create",
      entityId: `${personId}:${standInId}:${Date.now()}`,
      data: {
        summary: `${name} is back: ${labels.join(", ")} went back to them`,
        urgency: 30,
        targetUserIds: [standInId],
      },
      actorId,
      actorType: "user",
      orgId,
      timestamp: new Date().toISOString(),
    })
  }
}

/** "ticket-215 and SALES-2 went back to you." for the person's own answer, or nothing. */
export function handedBackSentence(
  back: readonly HandedBack[],
  own: boolean,
  name: string,
): string {
  if (back.length === 0) return ""
  const labels = back.map((b) => b.label)
  const list =
    labels.length === 1
      ? labels[0]
      : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`
  return `${list} went back to ${own ? "you" : name} from the next in line.`
}

/** Ranges the hand-back sweep reads at a time. */
const HANDBACK_PAGE = 500

/**
 * The daily sweep: ranges no longer running whose next in line still holds what they took on
 * (a range that simply reached its last day). Ended ranges only; a running one waits.
 *
 * The SQL leaves out ranges running today in every time zone (a dated, active range that started
 * before yesterday and ends after tomorrow, UTC), so they never crowd an ended one out of a page;
 * what remains is checked on the person's own today and read a page at a time to the end.
 */
export async function handBackEndedCover(): Promise<{ handedBack: number }> {
  return sweepSkippingMoving(async (notMoving) => {
    let handedBack = 0
    let after = "00000000-0000-0000-0000-000000000000"
    for (;;) {
      const ranges = await withSystemDb("away-handback-sweep", async (tx) =>
        extractRows<{ id: string; org_id: string; user_id: string }>(
          await tx.execute(drizzleSql`
            SELECT id::text AS id, org_id::text AS org_id, user_id::text AS user_id
              FROM ${K}.away_ranges
             WHERE handovers IS NOT NULL
               AND jsonb_path_exists(handovers, '$[*] ? (!exists(@.returnedAt) || @.returnedAt == null)')
               AND NOT (status = 'active' AND weekdays IS NULL
                        AND starts_on < (now() AT TIME ZONE 'UTC')::date - 1
                        AND ends_on > (now() AT TIME ZONE 'UTC')::date + 1
                        AND (ended_early_on IS NULL
                             OR ended_early_on > (now() AT TIME ZONE 'UTC')::date + 1))
               AND id > ${after}::uuid
               AND ${notMoving(drizzleSql.raw("org_id"))}
             ORDER BY id
             LIMIT ${HANDBACK_PAGE}`),
        ),
      )
      for (const r of ranges) {
        // Still running for the person today: the cover goes on.
        const cover = await coverToday(r.org_id, r.user_id)
        if (cover?.rangeId === r.id) continue
        handedBack += (await handBackCover(r.org_id, r.user_id, [r.id])).length
      }
      if (ranges.length < HANDBACK_PAGE) break
      after = ranges[ranges.length - 1]!.id
    }
    return { handedBack }
  })
}
