// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The Home line of a fixed-price project nobody has started billing. A project billed by the day,
// the hour or a retainer has its month-close line and its planned vs done card; a fixed price is
// billed from its quote's billing plan instead, so with no quote, plan or invoice behind it
// nothing ever asked about it, however long the work ran. This line does: one calm row per such
// project, to each person who can bill (`invoicing:documents:write`), under Invoicing on Home,
// opening the project's billing plan page in Invoicing, where billing starts.
//
// A project is on the line while all of these hold: it is a live work project using time and
// budgets with a fixed price, its work started (time entered on it, or a task of it done) or it
// was set up FIXED_PRICE_QUIET_DAYS ago or more, and Invoicing holds nothing for it: no step of a
// billing plan and no document billing it (a draft counts: someone started) other than one
// that ended (rejected, expired, voided, cancelled). Computed on each read, so the line leaves
// as soon as a quote, plan or invoice is linked to the project, or the project is archived.
// Read privileged as project ids, names and dates alone; the price shows only to a reader of
// project money.

import { type AttentionItem, type AttentionKind, addCalendarDays } from "@liaison/shared"
import { sql as drizzleSql } from "drizzle-orm"
import { projectsRel } from "~/apps/projects/schema-refs"
import { extractRows } from "~/db"
import { withPrivilegedDb } from "~/db/privileged"
import { schemaRef } from "~/db/schema-ref"
import { scopeHoldersInTx } from "~/modules/permissions/scope-holders"

/** An Invoicing kind: the row sits under Invoicing on Home, where the biller looks. */
export const FIXED_PRICE_UNBILLED_KIND = "invoicing:billing.fixed_price_unbilled"
/** Who can start a project's billing (a quote, a billing plan, an invoice). */
export const FIXED_PRICE_UNBILLED_SCOPE = "invoicing:documents:write"
/** A fixed-price project with no work on record yet is still on the line once this old. */
export const FIXED_PRICE_QUIET_DAYS = 30
/** Calm: below anything that asks for action today, a little higher each month it waits. */
const BASE_URGENCY = 20
const MAX_URGENCY = 40
/** Documents that ended: they bill nothing, so a project with only these has nothing started. */
const ENDED_STATUSES = ["rejected", "expired", "voided", "cancelled"] as const

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

function plainDay(day: string, today: string): string {
  const month = MONTHS[Number(day.slice(5, 7)) - 1] ?? day.slice(5, 7)
  const text = `${Number(day.slice(8, 10))} ${month}`
  return day.slice(0, 4) === today.slice(0, 4) ? text : `${text} ${day.slice(0, 4)}`
}

function money(minor: number, currency: string | null): string {
  const amount = minor / 100
  try {
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: currency ?? "EUR",
    }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${currency ?? ""}`.trim()
  }
}

/** Whole months from `from` to `to` (both YYYY-MM-DD). */
function monthsBetween(from: string, to: string): number {
  const months =
    (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
    (Number(to.slice(5, 7)) - Number(from.slice(5, 7))) -
    (Number(to.slice(8, 10)) < Number(from.slice(8, 10)) ? 1 : 0)
  return Math.max(0, months)
}

interface UnbilledRow {
  id: string
  name: string
  price: string | number
  currency: string | null
  started_on: string | null
  created_on: string
}

/**
 * The caller's rows: every fixed-price project nothing is billed or planned for, when the caller
 * can bill. None where Invoicing was never installed.
 */
export async function fixedPriceUnbilledItems(
  orgId: string,
  callerUserId: string,
  /** The org's today (`orgToday`), read once by the caller for its whole answer. */
  today: string,
): Promise<AttentionItem[]> {
  return withPrivilegedDb(orgId, "projects-fixed-price-unbilled", async (ptx) => {
    const docs = `${schemaRef("app_invoicing")}.documents`
    const steps = `${schemaRef("app_invoicing")}.billing_steps`
    const present = extractRows<{ docs: boolean; steps: boolean }>(
      await ptx.execute(drizzleSql`
        SELECT to_regclass(${docs}) IS NOT NULL AS docs,
               to_regclass(${steps}) IS NOT NULL AS steps`),
    )[0]
    if (!present?.docs || !present.steps) return []
    // The projects first, the caller's right to bill only when one is on the line: most orgs
    // have no unbilled fixed price, and the holders' read is two round trips per Home read.
    const quietSince = addCalendarDays(today, -FIXED_PRICE_QUIET_DAYS)
    const rows = extractRows<UnbilledRow>(
      await ptx.execute(drizzleSql`
        SELECT p.id::text AS id, p.name, bt.fixed_price_minor AS price, bt.currency,
               (p.created_at)::date::text AS created_on,
               LEAST(
                 (SELECT min(tt.work_date) FROM ${projectsRel("task_time")} tt
                   WHERE tt.org_id = p.org_id AND tt.project_id = p.id),
                 (SELECT min(t.completed_at)::date FROM ${projectsRel("tasks")} t
                   WHERE t.org_id = p.org_id AND t.project_id = p.id
                     AND t.archived_at IS NULL AND t.completed_at IS NOT NULL)
               )::text AS started_on
          FROM ${projectsRel("projects")} p
          JOIN ${projectsRel("project_billing_terms")} bt
            ON bt.project_id = p.id AND bt.org_id = p.org_id
         WHERE p.org_id = ${orgId}::uuid AND p.kind = 'work' AND p.time_budgets_on
           AND p.archived_at IS NULL AND bt.fixed_price_minor IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM ${drizzleSql.raw(steps)} s
              WHERE s.org_id = p.org_id AND s.billing_project_id = p.id)
           AND NOT EXISTS (
             SELECT 1 FROM ${drizzleSql.raw(docs)} d
              WHERE d.org_id = p.org_id AND d.billing_project_id = p.id
                AND d.status NOT IN (${drizzleSql.join(
                  ENDED_STATUSES.map((s) => drizzleSql`${s}`),
                  drizzleSql`, `,
                )}))
         ORDER BY p.name
         LIMIT 200`),
    )
    const live = rows.filter((r) => r.started_on !== null || r.created_on <= quietSince)
    if (live.length === 0) return []
    if (!(await scopeHoldersInTx(ptx, orgId, FIXED_PRICE_UNBILLED_SCOPE)).includes(callerUserId)) {
      return []
    }
    const seesMoney = (await scopeHoldersInTx(ptx, orgId, "projects:money:read")).includes(
      callerUserId,
    )
    return live.map((r) => {
      const since = r.started_on ?? r.created_on
      const price = seesMoney
        ? `a fixed price of ${money(Number(r.price), r.currency)}`
        : "a fixed price"
      const when =
        r.started_on !== null
          ? `work started ${plainDay(r.started_on, today)}`
          : `set up ${plainDay(r.created_on, today)}`
      return {
        id: `invoicing:fixed_price_unbilled:${r.id}`,
        app: "invoicing",
        entity: "billing_plan",
        entityId: r.id,
        kind: FIXED_PRICE_UNBILLED_KIND as AttentionKind,
        summary: `${r.name}: ${price}, ${when}, and nothing is billed or planned yet (no quote, billing plan or invoice). Start its billing when you are ready.`,
        urgency: Math.min(BASE_URGENCY + 5 * monthsBetween(since, today), MAX_URGENCY),
        occurredAt: `${since}T00:00:00.000Z`,
        action: { type: "open_entity", tabType: "invoicing:billing_plan", entityId: r.id },
        metadata: { projectId: r.id, projectName: r.name, since },
      } satisfies AttentionItem
    })
  })
}
