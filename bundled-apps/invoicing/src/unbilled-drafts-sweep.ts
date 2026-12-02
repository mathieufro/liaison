// SPDX-License-Identifier: FSL-1.1-ALv2
//
// unbilled-drafts-sweep (hourly): billed work never goes silently unbilled. A draft of a billing
// project (a planned vs done card's, a retainer month's, a milestone's) waits for a person's issue
// approval, and that approval has a deadline. When it runs out with no decision the draft is
// offered again on a fresh card, until it is issued, discarded, or a person turns its card down.
// A card still waiting whose words went stale (it was raised while the period was running, or
// before the draft's latest issue day passed) is replaced by one that says how things stand now:
// card lines are written when the card is raised, so the sweep rewrites them when a date passes.
//
// Nothing is issued here and nothing is decided: the sweep only raises the same issue approval a
// card raises, decided by the tool's own deciders. A draft held behind another draft of its
// project (prepaid retainers, `issue_held`) is left to the hold, which raises it in turn.

import { formatMoneyMinor } from "./money"
import { raiseIssueApproval } from "./mutations/billing-plan"
import { notOverLine } from "./mutations/from-reconcile"

type Row = Record<string, unknown>

export interface UnbilledDraftsSweepCtx {
  db: {
    findMany(
      table: string,
      q: { where?: Row; limit?: number; offset?: number; orderBy?: Record<string, "asc" | "desc"> },
    ): Promise<unknown>
    findOne(table: string, id: string): Promise<unknown>
  }
  approvals?: {
    latestFor?(key: string, ids: string[], tools?: string[]): Promise<unknown>
    withdraw?(approvalId: string, reason?: string): Promise<unknown>
  }
  time: { civil(o: { timezone: string }): Promise<{ date: string }> }
  logger?: { warn?: (m: string, d?: Row) => void }
}

export interface UnbilledDraftsSweepResult {
  /** Drafts whose card ran out with no decision, offered again. */
  reoffered: number
  /** Waiting cards whose words went stale, replaced. */
  refreshed: number
}

const ISSUE_TOOL = "invoicing:invoice_issue"
/** The kernel's most rows per read. */
const PAGE = 1000

const asJson = (v: unknown): unknown => {
  if (typeof v !== "string") return v
  try {
    return JSON.parse(v)
  } catch {
    return null
  }
}

const dayOf = (v: unknown): string | null => {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10)
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  return null
}

const refsOf = (doc: Row): Row => {
  const refs = asJson(doc.external_refs)
  return refs && typeof refs === "object" && !Array.isArray(refs) ? (refs as Row) : {}
}

interface Latest {
  id: string
  status: string
  created_at: string
}

/** The newest issue approval of each of these drafts, whatever its status. */
async function latestByDraft(
  ctx: UnbilledDraftsSweepCtx,
  draftIds: string[],
): Promise<Map<string, Latest> | null> {
  if (!ctx.approvals?.latestFor) return null
  const raw = asJson(await ctx.approvals.latestFor("draft_id", draftIds, [ISSUE_TOOL]))
  const rows = (Array.isArray(raw) ? raw : []) as Array<Row>
  const out = new Map<string, Latest>()
  for (const r of rows) {
    if (typeof r.target_id !== "string" || typeof r.id !== "string") continue
    out.set(r.target_id, {
      id: r.id,
      status: String(r.status ?? ""),
      created_at: String(r.created_at ?? ""),
    })
  }
  return out
}

/**
 * Whether a waiting card's words no longer say how things stand: it was raised on or before the
 * end of the draft's period (it says the period is not over) or before the latest issue day (it
 * does not say the draft is late), and that day has passed.
 */
export function cardIsStale(raisedOn: string, doc: Row, today: string): boolean {
  const periodEnd = dayOf(doc.service_period_end)
  const latest = dayOf(doc.latest_issue_on)
  const passed = (day: string | null) => day !== null && raisedOn <= day && today > day
  return passed(periodEnd) || passed(latest)
}

function titleOf(doc: Row): string {
  const name = typeof doc.counterparty_name === "string" ? doc.counterparty_name.trim() : ""
  const from = dayOf(doc.service_period_start)
  const to = dayOf(doc.service_period_end)
  const period = from && to ? `, ${from} to ${to}` : ""
  return `invoice draft${name ? ` for ${name}` : ""}${period}`
}

function linesOf(doc: Row, today: string, why: string): string[] {
  const currency = typeof doc.currency === "string" ? doc.currency : "EUR"
  const incl = BigInt(String(doc.grand_total_minor ?? 0))
  const excl = BigInt(String(doc.subtotal_minor ?? 0))
  const periodEnd = dayOf(doc.service_period_end)
  return [
    why,
    ...(periodEnd ? notOverLine(periodEnd, today) : []),
    `To pay ${formatMoneyMinor(incl, currency)} incl. VAT (${formatMoneyMinor(excl, currency)} excl. VAT)`,
  ]
}

export async function unbilledDraftsSweep(
  ctx: UnbilledDraftsSweepCtx,
): Promise<UnbilledDraftsSweepResult> {
  const result = { reoffered: 0, refreshed: 0 }
  const today = (await ctx.time.civil({ timezone: "UTC" })).date
  // Every draft, a page at a time: a read returns at most PAGE rows, so a fixed cap would leave
  // the drafts past it unswept with no line.
  for (let offset = 0; ; offset += PAGE) {
    const page = (await ctx.db.findMany("documents", {
      where: { status: "draft", type: "invoice" },
      orderBy: { id: "asc" },
      limit: PAGE,
      offset,
    })) as Row[]
    const drafts = page.filter(
      (d) => typeof d.billing_project_id === "string" && refsOf(d).issue_held !== true,
    )
    if (drafts.length > 0 && !(await sweepPage(ctx, drafts, today, result))) break
    if (page.length < PAGE) break
  }
  return result
}

/** One page of drafts; false when this kernel cannot read approvals (nothing to sweep). */
async function sweepPage(
  ctx: UnbilledDraftsSweepCtx,
  drafts: Row[],
  today: string,
  result: UnbilledDraftsSweepResult,
): Promise<boolean> {
  const latest = await latestByDraft(
    ctx,
    drafts.map((d) => String(d.id)),
  )
  if (!latest) return false
  for (const doc of drafts) {
    const id = String(doc.id)
    const card = latest.get(id)
    // Never carded (its card could not park): it is issued from the drafts list, as it said.
    // Turned down, withdrawn or decided: a person or the app closed it, so it is left alone.
    if (!card) continue
    const latestOn = dayOf(doc.latest_issue_on)
    if (card.status === "expired") {
      const approvalId = await raiseIssueApproval(
        ctx as never,
        id,
        titleOf(doc),
        linesOf(doc, today, "Offered again: its earlier card ran out with no decision"),
        latestOn,
      )
      if (approvalId) result.reoffered += 1
      continue
    }
    const raisedOn = dayOf(card.created_at)
    if (card.status !== "pending" || !raisedOn || !cardIsStale(raisedOn, doc, today)) continue
    const out = asJson(
      await ctx.approvals?.withdraw?.(
        card.id,
        "Replaced by a card that says how the draft stands today",
      ),
    ) as { ok?: boolean } | null
    // Being decided right now, or gone: the card stands as it is.
    if (!out?.ok) continue
    const approvalId = await raiseIssueApproval(
      ctx as never,
      id,
      titleOf(doc),
      linesOf(doc, today, "Updated: this card replaces one raised before these dates passed"),
      latestOn,
    )
    if (approvalId) result.refreshed += 1
  }
  return true
}

/** Manifest `jobs.unbilled-drafts-sweep` handler: the kernel calls job handlers as `(payload, ctx)`. */
export async function unbilledDraftsSweepJobHandler(
  _payload: unknown,
  ctx: UnbilledDraftsSweepCtx,
): Promise<UnbilledDraftsSweepResult> {
  return unbilledDraftsSweep(ctx)
}
